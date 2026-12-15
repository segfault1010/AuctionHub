import { BlobPreconditionFailedError, BlobStoreSuspendedError, get, put } from '@vercel/blob';
import { randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { catalogAsOf, catalogSources, catalogVersion, players, roomPlayerProfiles, teams } from '../data/catalog.mjs';
import { applyCommand, createRoom, defaultSettings, tick } from '../server/auction.mjs';
import { authenticate, postChat, copyRoomRecord, currentSimulation, inviteAlphabet, json, newMember, readJson, RequestError, roomView, settleBeforeAbort, simulationCommand, simulationCommands, withRoomDeadline } from '../server/room-service.mjs';
import { simulate, suggestLineup } from '../server/simulation.mjs';
import { evaluateWithGemini } from '../server/gemini-simulation.mjs';
import { mergePresence, presenceTiming, readPresence, updatePresence } from '../server/hosted-presence.mjs';
import { isSupabaseRoom, readSupabaseRoom, supabaseConfigured, writeSupabaseRoom } from '../server/hosted-supabase.mjs';

const access = 'private';
const pathFor = (code) => `auctionhub/rooms/${code}.json`;
const catalog = { players, teams };
const pollSnapshots = new Map();
const pendingPolls = new Map();

async function readRoom(code, abortSignal, revalidate = false) {
  const cached = revalidate ? pollSnapshots.get(code) : undefined;
  const state = isSupabaseRoom(code)
    ? await readSupabaseRoom(code, abortSignal, cached)
    : await readBlobRoom(code, abortSignal, cached);
  if (revalidate && state.etag && state.etag !== cached?.etag && !abortSignal.aborted) {
    pollSnapshots.delete(code);
    if (pollSnapshots.size >= 32) pollSnapshots.delete(pollSnapshots.keys().next().value);
    pollSnapshots.set(code, { record: copyRoomRecord(state.record), etag: state.etag });
  }
  return state;
}

async function readBlobRoom(code, abortSignal, cached) {
  const blob = await get(pathFor(code), { access, useCache: false, abortSignal, ifNoneMatch: cached?.etag });
  if (!blob) {
    pollSnapshots.delete(code);
    throw new RequestError(404, 'Room code not found.');
  }
  if (blob.statusCode === 304 && cached) return cached;
  const body = Buffer.from(await new Response(blob.stream).arrayBuffer());
  const jsonBytes = blob.blob.contentType === 'application/gzip' ? gunzipSync(body) : body;
  const record = JSON.parse(jsonBytes.toString('utf8'));
  const { etag } = blob.blob;
  return { record, etag };
}

function transientBlobFailure(error) {
  return /^(.*Failed to fetch blob: (429|5[0-9]{2})|fetch failed)/i.test(error.message ?? '');
}

async function fetchPollRoom(code) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const signal = AbortSignal.timeout(attempt === 0 ? 2_500 : 4_000);
    try {
      return await settleBeforeAbort(signal, () => readRoom(code, signal, true));
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (!signal.aborted && !transientBlobFailure(error)) throw error;
      if (attempt === 1) {
        console.warn('Room poll exhausted two storage read attempts');
        throw new RequestError(503, 'Room storage is briefly unavailable. Reconnecting…');
      }
      console.info('Room poll retrying a slow or unavailable storage read');
    }
  }
}

async function readPollRoom(code, signal) {
  let pending = pendingPolls.get(code);
  if (!pending) {
    pending = fetchPollRoom(code).finally(() => pendingPolls.delete(code));
    pendingPolls.set(code, pending);
  }
  const { record } = await settleBeforeAbort(signal, () => pending);
  // Presence is the only part of the shared storage response that a poll updates.
  return { ...record, presence: { ...record.presence } };
}

async function writeRoom(record, abortSignal, etag) {
  abortSignal.throwIfAborted();
  if (isSupabaseRoom(record.room.code)) return writeSupabaseRoom(record, abortSignal, etag);
  await put(pathFor(record.room.code), gzipSync(JSON.stringify(record), { level: 1 }), {
    access, contentType: 'application/gzip', addRandomSuffix: false, abortSignal,
    ...(etag ? { allowOverwrite: true, ifMatch: etag } : {}),
  });
  return true;
}

async function changeRoom(code, abortSignal, change) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { record, etag } = await readRoom(code, abortSignal);
    if (!etag) throw new RequestError(503, 'The room version could not be verified. Try again.');
    const outcome = await change(record);
    if (!outcome.changed) return outcome.value;
    try {
      if (await writeRoom(record, abortSignal, etag)) return outcome.value;
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError)) throw error;
    }
  }
  throw new RequestError(409, 'The room is busy. Try again at the updated price.');
}

function connected(record, now) {
  const { onlineMs } = presenceTiming(record.room.phase);
  return new Set(Object.entries(record.presence).filter(([, seen]) => now - seen < onlineMs).map(([id]) => id));
}

function snapshot(record, actorId, now) {
  return roomView(record, actorId, connected(record, now));
}

function pollResponse(request, response, record, actorId) {
  const now = Date.now();
  const online = connected(record, now);
  const presence = record.members.map(({ id }) => Number(online.has(id))).join('');
  // This is only compared after authentication. Polls still revalidate storage and handle timers.
  const expiredRun = currentSimulation(record, now) !== record.simulation;
  const version = record.sequence + '-' + presence + (expiredRun ? '-interrupted' : '');
  response.setHeader('X-AuctionHub-Version', version);
  if (request.headers['x-auctionhub-version'] === version) {
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    return response.end();
  }
  return json(response, 200, roomView(record, actorId, online));
}

function advance(record, now, presenceVerified) {
  const { room, presence, standbyHostId } = record;
  if (room.phase !== 'live' && room.phase !== 'nominations') return false;
  if (presenceVerified && !connected(record, now).has(room.hostId)) {
    let changed = false;
    if (!room.paused) {
      const lastSeen = presence[room.hostId] ?? now;
      applyCommand(room, room.hostId, { type: 'pause' }, Math.min(now, lastSeen + presenceTiming(room.phase).onlineMs));
      changed = true;
    }
    if (standbyHostId && standbyHostId !== room.hostId && connected(record, now).has(standbyHostId)) {
      applyCommand(room, room.hostId, { type: 'handover', hostId: standbyHostId }, now);
      record.standbyHostId = null;
      changed = true;
    }
    return changed;
  }
  return tick(room, now);
}

async function requestBody(request) {
  if (request.body === undefined) return readJson(request);
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, 'Send JSON for room actions.');
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) throw new RequestError(400, 'Send a JSON object.');
  if (Buffer.byteLength(JSON.stringify(request.body)) > 48_000) throw new RequestError(413, 'Request is too large.');
  return request.body;
}

async function handle(request, response, abortSignal, route) {
  const method = request.method;
  if (route === 'player-catalog' && method === 'GET') return json(response, 200, { players, catalogAsOf });
  if (route === 'catalog' && method === 'GET') return json(response, 200, { teams, catalogAsOf, catalogSources, catalogVersion, defaultSettings });

  if (route === 'rooms' && method === 'POST') {
    const body = await requestBody(request);
    const { token, value } = newMember(body.name);
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const randomCode = Array.from(randomBytes(6), (byte) => inviteAlphabet[byte & 31]).join('');
      const code = supabaseConfigured() ? 'S' + randomCode : randomCode;
      let room;
      try {
        room = createRoom({ code, mode: body.mode, teamIds: body.teamIds, hostId: value.id, settings: body.settings, catalog }, now);
      } catch (error) { throw new RequestError(400, error.message); }
      const record = { room, members: [value], sequence: 1, dataVersion: catalogVersion, dataAsOf: catalogAsOf, lineups: {}, receipts: {}, presence: { [value.id]: now } };
      try {
        if (await writeRoom(record, abortSignal)) {
          return json(response, 201, { token, code, room: snapshot(record, value.id, now) });
        }
      } catch (error) {
        abortSignal.throwIfAborted();
        if (isSupabaseRoom(code) || error instanceof BlobStoreSuspendedError) throw error;
        const existing = await get(pathFor(code), { access, useCache: false, abortSignal });
        if (!existing) throw error;
        await existing.stream?.cancel();
      }
    }
    throw new RequestError(503, 'Could not allocate a room code. Try again.');
  }

  const match = /^rooms\/([A-Z2-9]{6}|S[A-Z2-9]{6})(?:\/(join|events|commands|players|lineup))?$/.exec(route);
  if (!match) throw new RequestError(404, 'Endpoint not found.');
  const [, code, action] = match;

  if (action === 'join' && method === 'POST') {
    const { token, value } = newMember((await requestBody(request)).name);
    const result = await changeRoom(code, abortSignal, (record) => {
      if (record.members.length >= 40) throw new RequestError(409, 'This room has reached its guest limit.');
      record.members.push(value);
      record.presence[value.id] = Date.now();
      record.sequence += 1;
      return { changed: true, value: { token, code, room: snapshot(record, value.id, Date.now()) } };
    });
    return json(response, 201, result);
  }

  if (method === 'GET' && ['players', 'lineup'].includes(action)) {
    const { record } = await readRoom(code, abortSignal);
    const actorId = authenticate(request, record);
    if (action === 'players') return json(response, 200, roomPlayerProfiles(record.room.players));
    const frozenPlayers = Object.values(record.room.players);
    const team = record.room.teams.find((entry) => entry.managerId === actorId);
    if (!team || record.room.phase !== 'finished') throw new RequestError(409, 'Lineup selection opens after the auction.');
    return json(response, 200, record.lineups[team.id] ?? suggestLineup({ team, players: frozenPlayers }) ?? { xi: [], impact: null });
  }

  if (method === 'GET' && (!action || action === 'events')) {
    const record = await readPollRoom(code, abortSignal);
    const actorId = authenticate(request, record);
    const timing = presenceTiming(record.room.phase);
    const observed = await readPresence(code, timing, abortSignal);
    mergePresence(record, observed);
    await updatePresence(record, actorId, timing, abortSignal);
    const advanceIfDue = current => {
      authenticate(request, current);
      mergePresence(current, observed);
      current.presence[actorId] = Math.max(current.presence[actorId] ?? 0, record.presence[actorId] ?? 0);
      const now = Date.now();
      const changed = advance(current, now, observed.verified && timing === presenceTiming(current.room.phase));
      if (changed) current.sequence += 1;
      return changed;
    };
    const now = Date.now();
    const { room, standbyHostId } = record;
    const online = connected(record, now);
    const hostAway = observed.verified && !online.has(room.hostId);
    const clockDue = !room.paused && room.deadline !== null && now >= room.deadline;
    const transferDue = standbyHostId && standbyHostId !== room.hostId && online.has(standbyHostId);
    const transitionDue = (room.phase === 'live' || room.phase === 'nominations')
      && (hostAway ? !room.paused || transferDue : clockDue);
    if (!transitionDue) return pollResponse(request, response, record, actorId);

    // Only a clock transition writes the shared auction record from a poll.
    const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(2_500)]);
    try {
      const updated = await settleBeforeAbort(signal, () => changeRoom(code, signal, current => ({
        changed: advanceIfDue(current), value: current,
      })));
      return pollResponse(request, response, updated, actorId);
    } catch (error) {
      if (abortSignal.aborted || (!signal.aborted && error.status !== 409 && !transientBlobFailure(error))) throw error;
      console.info('Room poll returned the committed snapshot while a refresh was pending');
      return pollResponse(request, response, record, actorId);
    }
  }

  if (action !== 'commands' || method !== 'POST') throw new RequestError(404, 'Endpoint not found.');
  const command = await requestBody(request);
  if (typeof command.id !== 'string' || !/^[a-zA-Z0-9-]{12,80}$/.test(command.id)) throw new RequestError(400, 'A unique command ID is required.');
  let observed;
  const outcome = await changeRoom(code, abortSignal, async (record) => {
    const actorId = authenticate(request, record);
    if (record.room.phase === 'live' || record.room.phase === 'nominations') {
      observed ??= await readPresence(code, presenceTiming(record.room.phase), abortSignal);
      mergePresence(record, observed);
    }
    const now = Date.now();
    const advanced = advance(record, now, observed?.verified);
    if (advanced) record.sequence += 1;
    const key = actorId + ':' + command.id;
    if (Object.hasOwn(record.receipts, key)) return { changed: advanced, value: { room: snapshot(record, actorId, now) } };
    const candidate = copyRoomRecord(record);
    let evaluation;
    try {
      if (command.type === 'chat') {
        postChat(candidate, actorId, command, now);
      } else if (simulationCommands.has(command.type)) {
        simulationCommand(candidate, actorId, command, now);
        if (command.type === 'simulate') {
          const { mode, seed } = candidate.simulation;
          const input = { teams: candidate.room.teams, players: Object.values(candidate.room.players), lineups: candidate.lineups, seed };
          if (mode === 'gemini') {
            // Commit the claim before calling Gemini. Storage retries never repeat the external request.
            const runId = candidate.sequence + 1;
            Object.assign(candidate.simulation, { runId, expiresAt: now + 30_000 });
            evaluation = { runId, actorId, input };
          } else {
            candidate.simulation = { status: 'complete', mode, seed, result: simulate(input) };
          }
        }
      } else if (command.type === 'standby') {
        if (actorId !== candidate.room.hostId) throw new Error('Only the host can name a replacement host.');
        if (command.hostId !== null && !candidate.members.some((item) => item.id === command.hostId && item.id !== actorId)) throw new Error('Choose another room member.');
        candidate.standbyHostId = command.hostId;
      } else {
        if (command.type === 'handover' && !candidate.members.some((item) => item.id === command.hostId)) throw new Error('Choose a room member.');
        applyCommand(candidate.room, actorId, command, now);
      }
    } catch (error) {
      return { changed: advanced, value: { error: error.message } };
    }
    candidate.receipts[key] = candidate.sequence + 1;
    candidate.presence[actorId] = Date.now();
    candidate.sequence += 1;
    Object.assign(record, candidate);
    return { changed: true, value: { room: snapshot(record, actorId, Date.now()), evaluation } };
  });
  if (outcome.evaluation) {
    const { runId, actorId, input } = outcome.evaluation;
    const simulation = { mode: 'gemini', seed: input.seed };
    try {
      simulation.result = await evaluateWithGemini(input, abortSignal);
      simulation.status = 'complete';
    } catch (error) {
      simulation.status = 'failed';
      simulation.error = error.message;
    }
    outcome.room = await changeRoom(code, abortSignal, (record) => {
      if (record.simulation?.runId !== runId || currentSimulation(record)?.status !== 'running') {
        return { changed: false, value: snapshot(record, actorId, Date.now()) };
      }
      record.simulation = simulation;
      record.sequence += 1;
      return { changed: true, value: snapshot(record, actorId, Date.now()) };
    });
  }
  return json(response, outcome.error ? 409 : 200, outcome.error ? { error: outcome.error } : outcome.room);
}

export default async function handler(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  await withRoomDeadline(response, async (abortSignal) => {
    const url = new URL(request.url, 'http://localhost');
    const route = url.searchParams.get('route') ?? url.pathname.replace(/^\/api\//, '');
    try {
      await handle(request, response, abortSignal, route);
    } catch (error) {
      if (!(error instanceof BlobStoreSuspendedError) && !/Vercel Blob: Failed to fetch blob: 403\b/.test(error.message ?? '')) throw error;
      if (response.writableEnded || response.destroyed) return;
      response.setHeader('Retry-After', '30');
      const creatingRoom = request.method === 'POST' && route === 'rooms';
      const errorMessage = creatingRoom
        ? 'Live room storage is unavailable. Try creating the room after storage access returns.'
        : 'Live room storage is unavailable. The room can reconnect when storage access returns.';
      json(response, 503, { error: errorMessage });
    }
  }, request.method === 'GET' ? 15_000 : 24_000);
}

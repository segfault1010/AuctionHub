import { BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { catalogAsOf, catalogSources, catalogVersion, players, teams } from '../data/catalog.mjs';
import { applyCommand, createRoom, defaultSettings, tick } from '../server/auction.mjs';
import { authenticate, inviteAlphabet, json, newMember, readJson, RequestError, roomView, simulationCommand } from '../server/room-service.mjs';
import { simulate, suggestLineup } from '../server/simulation.mjs';

const access = 'private';
const pathFor = (code) => `auctionhub/rooms/${code}.json`;
const presenceMs = 19_000;
const heartbeatMs = 9_000;
const catalog = { players, teams };

async function readRoom(code, abortSignal, compareAndSwap = false) {
  const pathname = pathFor(code);
  let metadata;
  try {
    if (compareAndSwap) metadata = await head(pathname, { abortSignal });
  } catch (error) {
    if (error.name === 'BlobNotFoundError') throw new RequestError(404, 'Room code not found.');
    throw error;
  }
  const blob = await get(pathname, { access, useCache: false, abortSignal });
  if (!blob || blob.statusCode !== 200) throw new RequestError(404, 'Room code not found.');
  const body = Buffer.from(await new Response(blob.stream).arrayBuffer());
  const jsonBytes = blob.blob.contentType === 'application/gzip' ? gunzipSync(body) : body;
  return { record: JSON.parse(jsonBytes.toString('utf8')), etag: metadata?.etag };
}

async function writeRoom(record, abortSignal, etag) {
  abortSignal.throwIfAborted();
  await put(pathFor(record.room.code), gzipSync(JSON.stringify(record)), {
    access, contentType: 'application/gzip', addRandomSuffix: false, abortSignal,
    ...(etag ? { allowOverwrite: true, ifMatch: etag } : {}),
  });
}

async function changeRoom(code, abortSignal, change) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const { record, etag } = await readRoom(code, abortSignal, true);
    const outcome = change(record);
    if (!outcome.changed) return outcome.value;
    try {
      await writeRoom(record, abortSignal, etag);
      return outcome.value;
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError)) throw error;
    }
  }
  throw new RequestError(409, 'The room is busy. Try again at the updated price.');
}

function connected(record, now) {
  return new Set(Object.entries(record.presence).filter(([, seen]) => now - seen < presenceMs).map(([id]) => id));
}

function snapshot(record, actorId, now) {
  return roomView(record, actorId, connected(record, now));
}

function advance(record, now) {
  const { room, presence, standbyHostId } = record;
  if (room.phase !== 'live' && room.phase !== 'nominations') return false;
  if (!connected(record, now).has(room.hostId)) {
    let changed = false;
    if (!room.paused) {
      const lastSeen = presence[room.hostId] ?? now;
      applyCommand(room, room.hostId, { type: 'pause' }, Math.min(now, lastSeen + presenceMs));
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

async function handle(request, response, abortSignal) {
  const method = request.method;
  const url = new URL(request.url, 'http://localhost');
  const route = url.searchParams.get('route') ?? url.pathname.replace(/^\/api\//, '');
  if (route === 'catalog' && method === 'GET') return json(response, 200, { teams, catalogAsOf, catalogSources, catalogVersion, defaultSettings });

  if (route === 'rooms' && method === 'POST') {
    const body = await requestBody(request);
    const { token, value } = newMember(body.name);
    const now = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = Array.from(randomBytes(6), (byte) => inviteAlphabet[byte & 31]).join('');
      let room;
      try {
        room = createRoom({ code, mode: body.mode, teamIds: body.teamIds, hostId: value.id, settings: body.settings, catalog }, now);
      } catch (error) { throw new RequestError(400, error.message); }
      const record = { room, members: [value], sequence: 1, dataVersion: catalogVersion, dataAsOf: catalogAsOf, lineups: {}, receipts: {}, presence: { [value.id]: now } };
      try {
        await writeRoom(record, abortSignal);
        return json(response, 201, { token, code, room: snapshot(record, value.id, now) });
      } catch (error) {
        abortSignal.throwIfAborted();
        const existing = await get(pathFor(code), { access, useCache: false, abortSignal });
        if (!existing) throw error;
        await existing.stream?.cancel();
      }
    }
    throw new RequestError(503, 'Could not allocate a room code. Try again.');
  }

  const match = /^rooms\/([A-Z2-9]{6})(?:\/(join|events|commands|players|lineup))?$/.exec(route);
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
    const frozenPlayers = Object.values(record.room.players);
    if (action === 'players') return json(response, 200, frozenPlayers);
    const team = record.room.teams.find((entry) => entry.managerId === actorId);
    if (!team || record.room.phase !== 'finished') throw new RequestError(409, 'Lineup selection opens after the auction.');
    return json(response, 200, record.lineups[team.id] ?? suggestLineup({ team, players: frozenPlayers }) ?? { xi: [], impact: null });
  }

  if (method === 'GET' && (!action || action === 'events')) {
    const refresh = (record) => {
      const actorId = authenticate(request, record);
      const now = Date.now();
      const shouldHeartbeat = now - (record.presence[actorId] ?? 0) >= heartbeatMs;
      const advanced = advance(record, now);
      if (shouldHeartbeat) record.presence[actorId] = now;
      if (advanced) record.sequence += 1;
      return { changed: advanced || shouldHeartbeat, value: snapshot(record, actorId, now) };
    };
    // Read-only polls need one Blob fetch. Re-read under ETag protection before writing.
    const { record } = await readRoom(code, abortSignal);
    const preview = refresh(record);
    const state = preview.changed ? await changeRoom(code, abortSignal, refresh) : preview.value;
    return json(response, 200, state);
  }

  if (action !== 'commands' || method !== 'POST') throw new RequestError(404, 'Endpoint not found.');
  const command = await requestBody(request);
  if (typeof command.id !== 'string' || !/^[a-zA-Z0-9-]{12,80}$/.test(command.id)) throw new RequestError(400, 'A unique command ID is required.');
  const simulationSeed = command.type === 'simulate' ? randomBytes(4).readUInt32LE(0) : undefined;
  const outcome = await changeRoom(code, abortSignal, (record) => {
    const actorId = authenticate(request, record);
    const now = Date.now();
    const advanced = advance(record, now);
    if (advanced) record.sequence += 1;
    const key = actorId + ':' + command.id;
    if (Object.hasOwn(record.receipts, key)) return { changed: advanced, value: { room: snapshot(record, actorId, now) } };
    const candidate = structuredClone(record);
    try {
      if (['lineup', 'simulate'].includes(command.type)) {
        simulationCommand(candidate, actorId, command);
        if (command.type === 'simulate') {
          const seed = simulationSeed;
          const result = simulate({ teams: candidate.room.teams, players: Object.values(candidate.room.players), lineups: candidate.lineups, seed });
          candidate.simulation = { status: 'complete', seed, result };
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
    return { changed: true, value: { room: snapshot(record, actorId, Date.now()) } };
  });
  return json(response, outcome.error ? 409 : 200, outcome.error ? { error: outcome.error } : outcome.room);
}

export default async function handler(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const abortSignal = AbortSignal.timeout(12_000);
  try {
    await handle(request, response, abortSignal);
  } catch (error) {
    if (abortSignal.aborted) return json(response, 503, { error: 'The room store took too long to respond. Reconnecting…' });
    if (!error.status) console.error(error);
    json(response, error.status ?? 500, { error: error.status ? error.message : 'The hosted room service is temporarily unavailable.' });
  }
}

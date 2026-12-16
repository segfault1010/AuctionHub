import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { catalogAsOf, catalogSources, catalogVersion, players, roomPlayerProfiles, teams } from '../data/catalog.mjs';
import { applyCommand, createRoom, defaultSettings, tick } from './auction.mjs';
import { suggestLineup } from './simulation.mjs';

import { authenticate, canChat, postChat, copyRoomRecord, inviteAlphabet, json, newMember, readJson, RequestError, roomView, simulationCommand, simulationCommands } from './room-service.mjs';

const catalog = { teams, players };
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const mimeTypes = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg',
};
export function makeServer({ database = process.env.AUCTIONHUB_DB || 'var/auctionhub.sqlite' } = {}) {
  if (database !== ':memory:') mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalogs (version TEXT PRIMARY KEY, players TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS commands (
      code TEXT NOT NULL, actor TEXT NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY (code, actor, id)
    );
  `);
  const rows = db.prepare('SELECT value FROM rooms');
  const loadCatalog = db.prepare('SELECT players FROM catalogs WHERE version = ?');
  const storeCatalog = db.prepare('INSERT OR IGNORE INTO catalogs VALUES (?, ?)');
  const write = db.prepare('INSERT INTO rooms VALUES (?, ?) ON CONFLICT(code) DO UPDATE SET value = excluded.value');
  const received = db.prepare('SELECT 1 FROM commands WHERE code = ? AND actor = ? AND id = ?');
  const receipt = db.prepare('INSERT INTO commands VALUES (?, ?, ?)');
  const records = new Map(rows.all().map(({ value }) => {
    const record = JSON.parse(value);
    record.room.players ??= JSON.parse(loadCatalog.get(record.dataVersion).players);
    return [record.room.code, record];
  }));
  const streams = new Map();
  const hostAbsentSince = new Map();
  const workers = new Map();
  let stopping = false;

  function connections(code) {
    return new Set([...streams.get(code) ?? []].map((stream) => stream.actorId));
  }

  function snapshot(record, actorId) {
    return roomView(record, actorId, connections(record.room.code));
  }

  function publish(record, recipients = streams.get(record.room.code)) {
    if (!recipients?.size) return;
    const online = connections(record.room.code);
    let shared;
    for (const stream of recipients) {
      if (stream.response.writableLength > 512_000) {
        stream.response.destroy();
        continue;
      }
      const personalized = canChat(record.room, stream.actorId) || record.room.phase === 'nominations';
      // Outside nominations, spectators share the same view apart from their member ID.
      const data = personalized ? JSON.stringify(roomView(record, stream.actorId, online))
        : (shared ??= JSON.stringify(roomView(record, undefined, online)).slice(0, -1))
          + ',"me":' + JSON.stringify(stream.actorId) + '}';
      stream.response.write(`id: ${record.sequence}\ndata: ${data}\n\n`);
    }
  }

  function save(record, commandKey) {
    record.sequence += 1;
    db.exec('BEGIN IMMEDIATE');
    try {
      const { players: playerIndex, ...room } = record.room;
      if (record.sequence === 1) storeCatalog.run(record.dataVersion, JSON.stringify(playerIndex));
      write.run(record.room.code, JSON.stringify({ ...record, room }));
      if (commandKey) receipt.run(record.room.code, ...commandKey);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    records.set(record.room.code, record);
    publish(record);
  }

  function launchSimulation(record) {
    const code = record.room.code;
    if (workers.has(code) || record.simulation?.status !== 'running') return;
    const { seed, mode = 'builtin' } = record.simulation;
    const worker = new Worker(new URL('./simulation-worker.mjs', import.meta.url), {
      workerData: {
        players: Object.values(record.room.players),
        teams: record.room.teams,
        lineups: record.lineups,
        seed,
        mode,
      },
    });
    workers.set(code, worker);
    function finish(result, error) {
      if (workers.get(code) !== worker) return;
      workers.delete(code);
      if (stopping) return;
      const current = copyRoomRecord(records.get(code));
      current.simulation = error ? { status: 'failed', mode, seed, error } : { status: 'complete', mode, seed, result };
      save(current);
    }
    worker.once('message', ({ result, error }) => finish(result, error));
    worker.once('error', () => finish(null, 'The simulator failed. Try again.'));
    worker.once('exit', () => finish(null, 'The simulator stopped before returning a result.'));
  }

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const method = request.method;
    if (url.pathname === '/api/catalog/players' && method === 'GET') {
      return json(response, 200, { players, catalogAsOf });
    }
    if (url.pathname === '/api/catalog' && method === 'GET') {
      return json(response, 200, { teams, catalogAsOf, catalogSources, catalogVersion, defaultSettings });
    }

    if (url.pathname === '/api/rooms' && method === 'POST') {
      const body = await readJson(request);
      const { token, value } = newMember(body.name);
      let code;
      do {
        code = Array.from(randomBytes(6), (byte) => inviteAlphabet[byte & 31]).join('');
      } while (records.has(code));
      let room;
      try {
        room = createRoom({ code, mode: body.mode, teamIds: body.teamIds, hostId: value.id, settings: body.settings, catalog }, Date.now());
      } catch (error) {
        throw new RequestError(400, error.message);
      }
      const record = { room, members: [value], sequence: 0, dataVersion: catalogVersion, dataAsOf: catalogAsOf, lineups: {} };
      save(record);
      return json(response, 201, { token, code, room: snapshot(record, value.id) });
    }

    const match = /^\/api\/rooms\/([A-Z2-9]{6})(?:\/(join|events|commands|players|lineup))?$/.exec(url.pathname);
    if (match) {
      const [, code, action] = match;
      let record = records.get(code);
      if (!record) throw new RequestError(404, 'Room code not found.');
      if (action === 'join' && method === 'POST') {
        const body = await readJson(request);
        record = copyRoomRecord(records.get(code));
        if (record.members.length >= 40) throw new RequestError(409, 'This room has reached its guest limit.');
        const { token, value } = newMember(body.name);
        record.members.push(value);
        save(record);
        return json(response, 201, { token, code, room: snapshot(record, value.id) });
      }
      const actorId = authenticate(request, record);
      if (!action && method === 'GET') return json(response, 200, snapshot(record, actorId));
      if (action === 'players' && method === 'GET') return json(response, 200, roomPlayerProfiles(record.room.players));
      if (action === 'lineup' && method === 'GET') {
        const team = record.room.teams.find((item) => item.managerId === actorId);
        if (!team || record.room.phase !== 'finished') throw new RequestError(409, 'Lineup selection opens after the auction.');
        const lineup = record.lineups[team.id] ?? suggestLineup({ team, players: Object.values(record.room.players) });
        return json(response, 200, lineup ?? { xi: [], impact: null });
      }
      if (action === 'events' && method === 'GET') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform',
          Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
        });
        const roomStreams = streams.get(code) ?? new Set();
        streams.set(code, roomStreams);
        const stream = { response, actorId };
        const alreadyOnline = [...roomStreams].some((open) => open.actorId === actorId);
        roomStreams.add(stream);
        publish(record, alreadyOnline ? new Set([stream]) : roomStreams);
        response.once('close', () => {
          roomStreams.delete(stream);
          if (!roomStreams.size) streams.delete(code);
          if (!stopping && ![...roomStreams].some((open) => open.actorId === actorId)) publish(records.get(code));
        });
        return;
      }

      if (action === 'commands' && method === 'POST') {
        const command = await readJson(request);
        record = records.get(code);
        authenticate(request, record);
        if (typeof command.id !== 'string' || !/^[a-zA-Z0-9-]{12,80}$/.test(command.id)) {
          throw new RequestError(400, 'A unique command ID is required.');
        }
        const commandKey = [actorId, command.id];
        if (received.get(code, ...commandKey)) return json(response, 200, snapshot(record, actorId));
        const next = copyRoomRecord(record);
        const now = Date.now();
        if (tick(next.room, now)) {
          save(next);
          record = next;
        }
        const candidate = record === next ? copyRoomRecord(record) : next;
        try {
          if (command.type === 'chat') {
            postChat(candidate, actorId, command, now);
          } else if (simulationCommands.has(command.type)) {
            simulationCommand(candidate, actorId, command, now);
          } else if (command.type === 'standby') {
            if (actorId !== candidate.room.hostId) throw new Error('Only the host can name a replacement host.');
            if (command.hostId !== null && !candidate.members.some((item) => item.id === command.hostId && item.id !== actorId)) {
              throw new Error('Choose another room member.');
            }
            candidate.standbyHostId = command.hostId;
          } else {
            if (command.type === 'handover' && !candidate.members.some((item) => item.id === command.hostId)) {
              throw new Error('Choose a room member.');
            }
            applyCommand(candidate.room, actorId, command, now);
          }
        } catch (error) {
          throw new RequestError(409, error.message);
        }
        save(candidate, commandKey);
        launchSimulation(candidate);
        return json(response, 200, snapshot(candidate, actorId));
      }
    }

    if (url.pathname.startsWith('/api/')) throw new RequestError(404, 'Endpoint not found.');
    if (method !== 'GET' && method !== 'HEAD') throw new RequestError(405, 'Method not allowed.');
    const asset = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (asset !== resolve(root) && !asset.startsWith(root)) throw new RequestError(404, 'File not found.');
    const file = existsSync(asset) && statSync(asset).isFile() ? asset : resolve(root, 'index.html');
    if (!existsSync(file)) throw new RequestError(404, 'Run npm run build to serve the web app.');
    const extension = file.slice(file.lastIndexOf('.'));
    response.writeHead(200, {
      'Content-Type': mimeTypes[extension] ?? 'application/octet-stream',
      'Cache-Control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (method === 'HEAD') return response.end();
    createReadStream(file).pipe(response);
  }

  const server = createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://www.iplt20.com https://static.cricbuzz.com https://a.espncdn.com");
    handle(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (error instanceof RequestError) return json(response, error.status, { error: error.message });
      console.error('Room request failed', error.name);
      json(response, 500, { error: 'Something went wrong on the server.' });
    });
  });

  function advance() {
    const now = Date.now();
    for (const [code, record] of records) {
      const phase = record.room.phase;
      if (phase !== 'live' && phase !== 'nominations') continue;
      const online = connections(code);
      const hostId = record.room.hostId;
      if (online.has(hostId)) hostAbsentSince.delete(code);
      else if (!hostAbsentSince.has(code)) hostAbsentSince.set(code, now);
      const hostAway = now - (hostAbsentSince.get(code) ?? now) >= 5_000;
      const deadlineDue = !record.room.paused && record.room.deadline !== null && now >= record.room.deadline;
      const canTransfer = record.standbyHostId && online.has(record.standbyHostId) && record.standbyHostId !== hostId;
      if (!deadlineDue && !(hostAway && (!record.room.paused || canTransfer))) continue;
      const next = copyRoomRecord(record);
      try {
        if (hostAway) {
          if (!next.room.paused) applyCommand(next.room, next.room.hostId, { type: 'pause' }, now);
          if (next.standbyHostId && online.has(next.standbyHostId) && next.standbyHostId !== next.room.hostId) {
            applyCommand(next.room, next.room.hostId, { type: 'handover', hostId: next.standbyHostId }, now);
            next.standbyHostId = null;
          }
          if (next.room.paused !== record.room.paused || next.room.hostId !== record.room.hostId) save(next);
        } else if (tick(next.room, now)) {
          save(next);
        }
      } catch (error) {
        console.error(`Room timer (${code}): ${error.message}`);
      }
    }
  }

  const timer = setInterval(advance, 250).unref();
  const heartbeat = setInterval(() => {
    for (const roomStreams of streams.values()) {
      for (const { response } of roomStreams) response.write(': heartbeat\n\n');
    }
  }, 15_000).unref();
  for (const record of records.values()) {
    if (record.simulation?.status === 'running' && record.simulation.mode === 'gemini') {
      const { mode, seed } = record.simulation;
      record.simulation = { status: 'failed', mode, seed, error: 'The evaluation was interrupted. Try again.' };
      save(record);
    } else launchSimulation(record);
  }
  async function close() {
    stopping = true;
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const roomStreams of streams.values()) {
      for (const { response } of roomStreams) response.end();
    }
    await Promise.all([...workers.values()].map((worker) => worker.terminate()));
    if (server.listening) await new Promise((done) => server.close(done));
    db.close();
  }
  return { server, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, close } = makeServer();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, process.env.HOST || '0.0.0.0', () => console.info(`AuctionHub is listening on port ${port}`));
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}

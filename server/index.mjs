import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { catalogAsOf, catalogSources, catalogVersion, players, teams } from '../data/catalog.mjs';
import { applyCommand, createRoom, defaultSettings, tick } from './auction.mjs';
import { suggestLineup, validateLineup } from './simulation.mjs';

const catalog = { teams, players };
const root = fileURLToPath(new URL('../dist/', import.meta.url));
const mimeTypes = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
};
const inviteAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send JSON for room actions.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 48_000) throw new RequestError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Invalid JSON falls through to the same response. */ }
  throw new RequestError(400, 'Send a JSON object.');
}

function newMember(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 32) {
    throw new RequestError(400, 'Enter a display name between 1 and 32 characters.');
  }
  const token = randomBytes(32).toString('base64url');
  return { token, value: { id: randomUUID(), name: name.trim(), hash: tokenHash(token) } };
}

function roomView(record, actorId, connectedIds) {
  const { players: _players, sets: _sets, queue: _queue, ...publicState } = record.room;
  const state = structuredClone(publicState);
  const live = state.lot;
  if (live?.sealedOffers) {
    live.sealedSubmitted = Object.keys(live.sealedOffers);
    delete live.sealedOffers;
  }
  if (state.phase === 'nominations') {
    const team = state.teams.find((item) => item.managerId === actorId);
    state.nominations = team ? { [team.id]: state.nominations[team.id] ?? [] } : {};
  }
  const hostOnline = connectedIds.has(state.hostId);
  return {
    ...state, sequence: record.sequence, serverNow: Date.now(),
    catalogVersion: record.dataVersion, catalogAsOf: record.dataAsOf,
    me: actorId,
    members: record.members.map(({ id, name }) => ({ id, name, connected: connectedIds.has(id) })),
    hostOnline, standbyHostId: record.standbyHostId,
    simulation: record.simulation,
    lineups: record.lineups,
  };
}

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

  function publish(record) {
    for (const stream of streams.get(record.room.code) ?? []) {
      const data = JSON.stringify(snapshot(record, stream.actorId));
      if (stream.response.writableLength > 512_000) {
        stream.response.destroy();
        continue;
      }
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
    const { seed } = record.simulation;
    const worker = new Worker(new URL('./simulation-worker.mjs', import.meta.url), {
      workerData: {
        players: Object.values(record.room.players),
        teams: record.room.teams,
        lineups: record.lineups,
        seed,
      },
    });
    workers.set(code, worker);
    function finish(result, error) {
      if (workers.get(code) !== worker) return;
      workers.delete(code);
      if (stopping) return;
      const current = structuredClone(records.get(code));
      current.simulation = error ? { status: 'failed', seed, error } : { status: 'complete', seed, result };
      save(current);
    }
    worker.once('message', ({ result, error }) => finish(result, error));
    worker.once('error', (error) => finish(null, error.message));
    worker.once('exit', () => finish(null, 'The simulator stopped before returning a result.'));
  }

  function authenticate(request, record) {
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const hash = token && tokenHash(token);
    const member = record.members.find((item) => item.hash === hash);
    if (!member) throw new RequestError(401, 'Join this room to continue.');
    return member.id;
  }

  function simulationCommand(next, actorId, command) {
    if (next.room.phase !== 'finished') throw new Error('Finish the auction before setting lineups.');
    if (['running', 'complete'].includes(next.simulation?.status)) throw new Error('Lineups are locked for this simulation.');
    const team = next.room.teams.find((item) => item.managerId === actorId);
    const pool = Object.values(next.room.players);
    if (command.type === 'lineup') {
      if (!team) throw new Error('Claim a franchise to set its lineup.');
      validateLineup({ team, players: pool, lineup: command.lineup });
      next.lineups[team.id] = command.lineup;
      return;
    }
    if (actorId !== next.room.hostId) throw new Error('Only the host can start the simulation.');
    for (const entry of next.room.teams) {
      const lineup = next.lineups[entry.id] ?? suggestLineup({ team: entry, players: pool });
      if (!lineup) throw new Error(`${entry.name} needs a legal XI and enough bowling options.`);
      next.lineups[entry.id] = lineup;
    }
    next.simulation = {
      status: 'running',
      seed: next.simulation?.seed ?? randomBytes(4).readUInt32LE(0),
    };
  }

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const method = request.method;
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
        record = structuredClone(records.get(code));
        if (record.members.length >= 40) throw new RequestError(409, 'This room has reached its guest limit.');
        const { token, value } = newMember(body.name);
        record.members.push(value);
        save(record);
        return json(response, 201, { token, code, room: snapshot(record, value.id) });
      }
      const actorId = authenticate(request, record);
      if (!action && method === 'GET') return json(response, 200, snapshot(record, actorId));
      if (action === 'players' && method === 'GET') return json(response, 200, Object.values(record.room.players));
      if (action === 'lineup' && method === 'GET') {
        const team = record.room.teams.find((item) => item.managerId === actorId);
        if (!team || record.room.phase !== 'finished') throw new RequestError(409, 'Lineup selection opens after the auction.');
        const lineup = record.lineups[team.id] ?? suggestLineup({ team, players: Object.values(record.room.players) });
        return json(response, 200, lineup ?? { xi: [], impact: null });
      }
      if (action === 'events' && method === 'GET') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
        });
        const roomStreams = streams.get(code) ?? new Set();
        streams.set(code, roomStreams);
        const stream = { response, actorId };
        roomStreams.add(stream);
        publish(record);
        response.once('close', () => {
          roomStreams.delete(stream);
          if (!roomStreams.size) streams.delete(code);
          if (!stopping) publish(records.get(code));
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
        const next = structuredClone(record);
        const now = Date.now();
        try {
          if (tick(next.room, now)) {
            save(next);
            record = next;
          }
          const candidate = structuredClone(record);
          if (['lineup', 'simulate'].includes(command.type)) {
            simulationCommand(candidate, actorId, command);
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
          save(candidate, commandKey);
          launchSimulation(candidate);
          return json(response, 200, snapshot(candidate, actorId));
        } catch (error) {
          throw new RequestError(409, error.message);
        }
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
    handle(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (!(error instanceof RequestError)) console.error(error);
      json(response, error.status ?? 500, { error: error.status ? error.message : 'Something went wrong on the server.' });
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
      const next = structuredClone(record);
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
  for (const record of records.values()) launchSimulation(record);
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

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { nextAuctionSet, rtmStatus, upcomingAuctionSets } from './auction.mjs';
import { suggestLineup, validateLineup } from './simulation.mjs';

export const inviteAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function json(response, status, value) {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

export async function settleBeforeAbort(signal, work) {
  signal.throwIfAborted();
  let rejectOnAbort;
  const timeout = new Promise((_, reject) => {
    rejectOnAbort = () => reject(signal.reason);
    signal.addEventListener('abort', rejectOnAbort, { once: true });
  });
  try {
    return await Promise.race([timeout, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    })]);
  } finally {
    signal.removeEventListener('abort', rejectOnAbort);
  }
}

export async function withRoomDeadline(response, work, milliseconds = 12_000) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      json(response, 503, { error: 'The room store took too long to respond. Reconnecting…' });
      resolve();
    }, milliseconds);
  });
  try {
    await Promise.race([deadline, Promise.resolve().then(() => work(controller.signal))]);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (!error.status) console.error(error);
    json(response, error.status ?? 500, { error: error.status ? error.message : 'The hosted room service is temporarily unavailable.' });
  } finally {
    clearTimeout(timer);
  }
}

export async function readJson(request) {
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

export function newMember(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 32) {
    throw new RequestError(400, 'Enter a display name between 1 and 32 characters.');
  }
  const token = randomBytes(32).toString('base64url');
  return { token, value: { id: randomUUID(), name: name.trim(), hash: tokenHash(token) } };
}

export function copyRoomRecord(record) {
  const { players, sets, results, ...mutableRoom } = record.room;
  const copy = structuredClone({ ...record, room: mutableRoom });
  // Catalog entries, set definitions and completed sales are immutable within a room.
  Object.assign(copy.room, { players, sets, results: [...results] });
  return copy;
}

export function roomView(record, actorId, connectedIds) {
  const {
    players: _players, sets: _sets, queue: _queue, setOrder: _order, skippedSets: _skipped,
    lot, nominations, ...state
  } = record.room;
  let publicLot = lot;
  if (lot?.sealedOffers) {
    const { sealedOffers, ...details } = lot;
    publicLot = { ...details, sealedSubmitted: Object.keys(sealedOffers) };
  }
  const team = state.phase === 'nominations' && state.teams.find((item) => item.managerId === actorId);
  const hostOnline = connectedIds.has(state.hostId);
  return {
    ...state, lot: publicLot,
    nominations: state.phase === 'nominations' ? (team ? { [team.id]: nominations[team.id] ?? [] } : {}) : nominations,
    nextSet: nextAuctionSet(record.room), rtm: rtmStatus(record.room),
    sequence: record.sequence, serverNow: Date.now(),
    catalogVersion: record.dataVersion, catalogAsOf: record.dataAsOf,
    me: actorId,
    ...(actorId === state.hostId ? { upcomingSets: upcomingAuctionSets(record.room) } : {}),
    members: record.members.map(({ id, name }) => ({ id, name, connected: connectedIds.has(id) })),
    hostOnline, standbyHostId: record.standbyHostId,
    simulation: record.simulation,
    lineups: record.lineups,
  };
}

export function authenticate(request, record) {
  const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  const hash = token && tokenHash(token);
  const member = record.members.find((item) => item.hash === hash);
  if (!member) throw new RequestError(401, 'Join this room to continue.');
  return member.id;
}

export function simulationCommand(next, actorId, command) {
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


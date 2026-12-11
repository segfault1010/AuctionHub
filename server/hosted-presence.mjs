import { list, put } from '@vercel/blob';
import { settleBeforeAbort } from './room-service.mjs';
import { isSupabaseRoom, readSupabasePresence, writeSupabasePresence } from './hosted-supabase.mjs';

const caches = new Map();
const liveTiming = { heartbeatMs: 20_000, cacheMs: 10_000, onlineMs: 45_000 };
const lobbyTiming = { heartbeatMs: 35_000, cacheMs: 20_000, onlineMs: 75_000 };
const finishedTiming = { heartbeatMs: 60_000, cacheMs: 30_000, onlineMs: 120_000 };
const prefix = code => `auctionhub/presence/${code}/`;

export function presenceTiming(phase) {
  if (phase === 'lobby') return lobbyTiming;
  if (phase === 'finished') return finishedTiming;
  return liveTiming;
}

function cacheFor(code) {
  const cached = caches.get(code);
  if (cached) return cached;
  if (caches.size >= 128) caches.delete(caches.keys().next().value);
  const cache = { seen: new Map(), loadedAt: 0, pending: null, writes: new Map() };
  caches.set(code, cache);
  return cache;
}

function remember(cache, id, seenAt) {
  if (seenAt > (cache.seen.get(id) ?? 0)) cache.seen.set(id, seenAt);
}

async function loadPresence(code, signal) {
  if (isSupabaseRoom(code)) return readSupabasePresence(code, signal);
  const { blobs } = await list({ prefix: prefix(code), limit: 40, abortSignal: signal });
  return blobs.map(blob => [blob.pathname.slice(prefix(code).length), blob.uploadedAt.getTime()]);
}

export async function readPresence(code, timing, parentSignal) {
  const cache = cacheFor(code);
  const { cacheMs } = timing;
  if (!cache.pending && Date.now() - cache.loadedAt >= cacheMs) {
    const signal = AbortSignal.timeout(2_500);
    cache.pending = settleBeforeAbort(signal, () => loadPresence(code, signal))
      .then((entries) => {
        for (const [id, seenAt] of entries) remember(cache, id, seenAt);
        cache.loadedAt = Date.now();
      }).catch(() => {}).finally(() => { cache.pending = null; });
  }
  if (cache.pending) await settleBeforeAbort(parentSignal, () => cache.pending);
  return { seen: cache.seen, verified: Date.now() - cache.loadedAt < cacheMs };
}

export function mergePresence(record, observed) {
  for (const { id } of record.members) {
    const seenAt = observed.seen.get(id) ?? 0;
    if (seenAt > (record.presence[id] ?? 0)) record.presence[id] = seenAt;
  }
}

export async function updatePresence(record, actorId, timing, parentSignal) {
  const code = record.room.code;
  const cache = cacheFor(code);
  const seenAt = Date.now();
  if (seenAt - Math.max(record.presence[actorId] ?? 0, cache.seen.get(actorId) ?? 0) < timing.heartbeatMs) return;
  if (cache.writes.has(actorId)) return;
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(2_500)]);
  const pending = settleBeforeAbort(signal, () => isSupabaseRoom(code)
    ? writeSupabasePresence(code, actorId, seenAt, signal)
    : put(prefix(code) + actorId, 'online', {
      access: 'private', addRandomSuffix: false, allowOverwrite: true, abortSignal: signal, ttlDays: 1,
    }));
  cache.writes.set(actorId, pending);
  try {
    await pending;
    remember(cache, actorId, seenAt);
    record.presence[actorId] = seenAt;
  } catch {
    // A later poll retries the heartbeat without delaying a bid or auction read.
  } finally {
    cache.writes.delete(actorId);
  }
}

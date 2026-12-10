import { list, put } from '@vercel/blob';
import { settleBeforeAbort } from './room-service.mjs';

const caches = new Map();
const heartbeatMs = 9_000;
const cacheMs = 3_000;
const prefix = code => `auctionhub/presence/${code}/`;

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

export async function readPresence(code, parentSignal) {
  const cache = cacheFor(code);
  if (!cache.pending && Date.now() - cache.loadedAt >= cacheMs) {
    const signal = AbortSignal.timeout(2_500);
    cache.pending = settleBeforeAbort(signal, () => list({ prefix: prefix(code), limit: 40, abortSignal: signal }))
      .then(({ blobs }) => {
        for (const blob of blobs) remember(cache, blob.pathname.slice(prefix(code).length), blob.uploadedAt.getTime());
        cache.loadedAt = Date.now();
      }).catch(() => {}).finally(() => { cache.pending = null; });
  }
  if (cache.pending) await settleBeforeAbort(parentSignal, () => cache.pending);
  return { seen: cache.seen, verified: Date.now() - cache.loadedAt <= 2 * cacheMs };
}

export function mergePresence(record, observed) {
  for (const { id } of record.members) {
    const seenAt = observed.seen.get(id) ?? 0;
    if (seenAt > (record.presence[id] ?? 0)) record.presence[id] = seenAt;
  }
}

export async function updatePresence(record, actorId, parentSignal) {
  const code = record.room.code;
  const cache = cacheFor(code);
  const seenAt = Date.now();
  if (seenAt - Math.max(record.presence[actorId] ?? 0, cache.seen.get(actorId) ?? 0) < heartbeatMs) return;
  if (cache.writes.has(actorId)) return;
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(2_500)]);
  const pending = settleBeforeAbort(signal, () => put(prefix(code) + actorId, 'online', {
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

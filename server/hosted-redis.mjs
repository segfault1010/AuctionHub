import { gzipSync, gunzipSync } from 'node:zlib';
import { RequestError } from './room-service.mjs';

const saveRoom = `
local version = redis.call('HGET', KEYS[1], 'version')
if (version or '') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'version', ARGV[2], 'record', ARGV[3])
return 1
`;

const pollRoom = `
local version = redis.call('HGET', KEYS[1], 'version')
if not version or version == ARGV[1] then return {version or false, false} end
return {version, redis.call('HGET', KEYS[1], 'record')}
`;

export const isRedisRoom = code => code.length === 7;
export const redisConfigured = () => Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
const roomKey = code => 'auctionhub:room:' + code;
const presenceKey = code => 'auctionhub:presence:' + code;

async function command(args, signal) {
  signal.throwIfAborted();
  if (!redisConfigured()) throw new RequestError(503, 'Redis room storage is not configured.');
  let response;
  let data;
  try {
    response = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
      method: 'POST', signal, cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + process.env.UPSTASH_REDIS_REST_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    data = await response.json();
  } catch {
    signal.throwIfAborted();
    throw new RequestError(503, 'Redis room storage is unavailable. Try again shortly.');
  }
  if (!response.ok || data.error) {
    console.warn('Redis room storage request failed', { status: response.status, command: args[0] });
    throw new RequestError(503, 'Redis room storage is unavailable. Try again shortly.');
  }
  return data.result;
}

export async function readRedisRoom(code, signal, cached) {
  const key = roomKey(code);
  const [etag, packed] = await command(cached
    ? ['EVAL', pollRoom, 1, key, cached.etag]
    : ['HMGET', key, 'version', 'record'], signal);
  if (cached && etag === cached.etag && !packed) {
    return { etag, record: structuredClone(cached.record) };
  }
  if (!packed) throw new RequestError(404, 'Room code not found.');
  return { etag, record: JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf8')) };
}

export async function writeRedisRoom(record, signal, etag) {
  const packed = gzipSync(JSON.stringify(record)).toString('base64');
  const result = await command(['EVAL', saveRoom, 1, roomKey(record.room.code),
    etag ?? '', String(record.sequence), packed], signal);
  return result === 1;
}

export async function readRedisPresence(code, signal) {
  const rows = await command(['ZRANGE', presenceKey(code), 0, -1, 'WITHSCORES'], signal);
  const seen = new Map();
  for (let i = 0; i < rows.length; i += 2) seen.set(rows[i], Number(rows[i + 1]));
  return seen;
}

export async function writeRedisPresence(code, actorId, seenAt, signal) {
  await command(['ZADD', presenceKey(code), 'GT', seenAt, actorId], signal);
}

import { gzipSync, gunzipSync } from 'node:zlib';
import { RequestError } from './room-service.mjs';

export const isSupabaseRoom = code => /^S[A-Z2-9]{6}$/.test(code);
const serverKey = () => process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
export const supabaseConfigured = () => Boolean(process.env.SUPABASE_URL && serverKey());

async function rpc(name, args, signal) {
  signal.throwIfAborted();
  if (!supabaseConfigured()) throw new RequestError(503, 'Supabase room storage is not configured.');
  const key = serverKey();
  try {
    const response = await fetch(new URL('/rest/v1/rpc/' + name, process.env.SUPABASE_URL), {
      method: 'POST',
      redirect: 'error',
      signal,
      cache: 'no-store',
      headers: {
        apikey: key,
        ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (response.ok) return await response.json();
    console.warn('Supabase room request failed', { status: response.status, function: name });
  } catch {
    signal.throwIfAborted();
  }
  throw new RequestError(503, 'Supabase room storage is unavailable. Try again shortly.');
}

export async function readSupabaseRoom(code, signal, cached) {
  const [row] = await rpc('auctionhub_read_room', { p_code: code, p_known_version: cached?.etag ?? null }, signal);
  if (!row) throw new RequestError(404, 'Room code not found.');
  if (cached && row.version === cached.etag && row.payload === null) {
    return { etag: row.version, record: structuredClone(cached.record) };
  }
  const record = JSON.parse(gunzipSync(Buffer.from(row.payload, 'base64')).toString('utf8'));
  return { etag: row.version, record };
}

export function writeSupabaseRoom(record, signal, etag) {
  return rpc('auctionhub_write_room', {
    p_code: record.room.code,
    p_expected_version: etag ?? null,
    p_version: record.sequence,
    p_payload: gzipSync(JSON.stringify(record)).toString('base64'),
  }, signal);
}

export async function readSupabasePresence(code, signal) {
  const rows = await rpc('auctionhub_read_presence', { p_code: code }, signal);
  return rows.map(({ member_id, seen_at }) => [member_id, seen_at]);
}

export function writeSupabasePresence(code, actorId, seenAt, signal) {
  return rpc('auctionhub_write_presence', { p_code: code, p_member: actorId, p_seen_at: seenAt }, signal);
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import handler from '../api/auction.js';
import { players, teams } from '../data/catalog.mjs';
import { createRoom } from '../server/auction.mjs';
import { newMember } from '../server/room-service.mjs';
import { suggestLineup } from '../server/simulation.mjs';

test('hosted rooms revalidate polls, keep updates conditional, and report Blob suspension', async (t) => {
  // Initialize Node's fetch before replacing the dispatcher shared by the Blob SDK.
  await fetch('data:,');
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  const dispatch = t.mock.method(mock, 'dispatch');
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(dispatcher);
    await mock.close();
  });
  const env = { VERCEL_BLOB_API_URL: 'https://blob-api.example.test', BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_teststore_unused', VERCEL_BLOB_RETRIES: '0' };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }

  const api = mock.get('https://blob-api.example.test');
  const data = mock.get('https://teststore.private.blob.vercel-storage.com');
  const teamIds = teams.slice(0, 2).map(({ id }) => id);
  const code = 'QWERTY';
  const blobPath = '/auctionhub/rooms/' + code + '.json';
  const { token, value } = newMember('Host');
  const now = Date.now();
  let currentTime = now;
  t.mock.method(Date, 'now', () => currentTime);
  const room = createRoom({ code, mode: 'mega', teamIds, hostId: value.id, catalog: { players: [], teams } }, now);
  const stored = { room, sequence: 1, presence: { [value.id]: now }, members: [value], lineups: {}, receipts: {} };
  const blobHeaders = { 'content-type': 'application/json', etag: '"v1"' };

  async function request(method, url, body, extraHeaders) {
    const response = {
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status) { this.status = status; },
      end(raw) { this.body = raw && JSON.parse(raw); this.writableEnded = true; },
    };
    await handler({ method, url, body, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...extraHeaders } }, response);
    return response;
  }

  data.intercept({ path: blobPath + '?cache=0', method: 'GET' }).reply(200, stored, { headers: blobHeaders });
  const presenceList = '/?limit=40&prefix=auctionhub%2Fpresence%2FQWERTY%2F';
  api.intercept({ path: presenceList, method: 'GET' }).reply(200, { blobs: [], hasMore: false });
  const events = '/api/rooms/' + code + '/events';
  const initial = await request('GET', events);
  assert.equal(initial.status, 200);
  assert.equal(initial.body.sequence, 1);

  // Waiting in the lobby neither lists presence nor writes a heartbeat on each poll.
  currentTime += 12_000;
  const beforeLobbyPoll = dispatch.mock.callCount();
  data.intercept({ path: blobPath + '?cache=0', method: 'GET', headers: { 'if-none-match': '"v1"' } })
    .reply(304, '', { headers: { etag: '"v1"' } });
  const unchanged = await request('GET', events);
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.body.me, value.id);
  assert.equal(unchanged.body.hostOnline, true);
  assert.equal(dispatch.mock.callCount() - beforeLobbyPoll, 1);

  const version = initial.headers['X-AuctionHub-Version'];
  assert.ok(version);
  const beforeConcurrentPolls = dispatch.mock.callCount();
  data.intercept({ path: blobPath + '?cache=0', method: 'GET', headers: { 'if-none-match': '"v1"' } })
    .reply(304, '', { headers: { etag: '"v1"' } }).delay(20);
  const [first, second] = await Promise.all([
    request('GET', events, undefined, { 'x-auctionhub-version': version }),
    request('GET', events, undefined, { 'x-auctionhub-version': version }),
  ]);
  assert.equal(first.status, 204);
  assert.equal(second.status, 204);
  assert.equal(first.body, undefined);
  assert.equal(dispatch.mock.callCount() - beforeConcurrentPolls, 1);

  currentTime += 9_000;
  const started = { ...stored, room: { ...room, phase: 'live' }, sequence: 2 };
  data.intercept({ path: blobPath + '?cache=0', method: 'GET' })
    .reply(200, started, { headers: { ...blobHeaders, etag: '"live"' } });
  api.intercept({ path: presenceList, method: 'GET' }).reply(200, { blobs: [], hasMore: false });
  const heartbeat = 'auctionhub/presence/' + code + '/' + value.id;
  api.intercept({ path: '/?pathname=' + encodeURIComponent(heartbeat), method: 'PUT' })
    .reply(200, { pathname: heartbeat });
  const live = await request('GET', events);
  assert.equal(live.body.phase, 'live');
  assert.equal(live.body.hostOnline, true);
  assert.equal(live.body.paused, false);

  data.intercept({ path: blobPath + '?cache=0', method: 'GET' }).reply(200, stored, { headers: blobHeaders });
  api.intercept({ path: '/?pathname=auctionhub%2Frooms%2FQWERTY.json', method: 'PUT', headers: { 'x-if-match': '"v1"' } })
    .reply(200, { pathname: blobPath.slice(1), etag: '"v2"' });
  const joined = await request('POST', '/api/rooms/' + code + '/join', { name: 'Manager' });
  assert.equal(joined.status, 201);
  assert.equal(joined.body.room.sequence, 2);

  api.intercept({ path: /^\/\?pathname=auctionhub%2Frooms%2F[A-Z2-9]{6}\.json$/, method: 'PUT' })
    .reply(403, { error: { code: 'store_suspended' } });
  const suspended = await request('POST', '/api/rooms', { name: 'Host', mode: 'mega', teamIds });
  assert.equal(suspended.status, 503);
  assert.equal(suspended.headers['Retry-After'], '30');
  assert.match(suspended.body.error, /Try creating the room after storage access returns/);
  mock.assertNoPendingInterceptors();
});

test('hosted Gemini evaluation survives a conditional write retry without calling Gemini twice', async t => {
  await fetch('data:,');
  const dispatcher = getGlobalDispatcher();
  const mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  t.after(async () => {
    setGlobalDispatcher(dispatcher);
    await mock.close();
  });
  const env = {
    VERCEL_BLOB_API_URL: 'https://gemini-test-storage.example.test',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_teststore_unused',
    VERCEL_BLOB_RETRIES: '0',
    GEMINI_API_KEY: 'test-key',
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }

  const host = newMember('Host');
  const guest = newMember('Guest');
  const code = 'GEMINI';
  const room = createRoom({ code, mode: 'mini', teamIds: ['MI', 'GT'], hostId: host.value.id, catalog: { players, teams } });
  room.phase = 'finished';
  room.teams[0].managerId = host.value.id;
  room.teams[1].managerId = guest.value.id;
  const lineups = Object.fromEntries(room.teams.map(team => [team.id, suggestLineup({ team, players })]));
  let stored = {
    room, sequence: 1, presence: {}, members: [host.value, guest.value], lineups,
    readyTeams: ['MI'], receipts: {},
  };

  const path = 'auctionhub/rooms/' + code + '.json';
  const data = mock.get('https://teststore.private.blob.vercel-storage.com');
  const api = mock.get(env.VERCEL_BLOB_API_URL);
  data.intercept({ path: '/' + path + '?cache=0', method: 'GET' }).reply(() => ({
    statusCode: 200, data: stored,
    responseOptions: { headers: { 'content-type': 'application/json', etag: '"' + stored.sequence + '"' } },
  })).persist();
  const matchWrite = { path: '/?pathname=' + encodeURIComponent(path), method: 'PUT' };
  function commit({ body }) {
    stored = JSON.parse(gunzipSync(Buffer.from(body)).toString());
    return { statusCode: 200, data: { pathname: path, etag: '"' + stored.sequence + '"' } };
  }
  api.intercept({ ...matchWrite, headers: { 'x-if-match': '"1"' } }).reply(commit);
  api.intercept({ ...matchWrite, headers: { 'x-if-match': '"2"' } }).reply(commit);
  api.intercept({ ...matchWrite, headers: { 'x-if-match': '"3"' } }).reply(412, { error: { code: 'precondition_failed' } });
  api.intercept({ ...matchWrite, headers: { 'x-if-match': '"3"' } }).reply(commit);

  const originalFetch = globalThis.fetch;
  let geminiCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== 'https://generativelanguage.googleapis.com/v1beta/interactions') return originalFetch(url, options);
    geminiCalls++;
    assert.equal(stored.simulation.status, 'running');
    assert.equal(options.headers['x-goog-api-key'], env.GEMINI_API_KEY);
    assert.equal(JSON.parse(options.body).store, false);
    const standings = [
      { teamId: 'MI', score: 73, strength: 'Pace depth.', weakness: 'Spin cover.' },
      { teamId: 'GT', score: 80, strength: 'Top-order form.', weakness: 'Reserve depth.' },
    ];
    return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ standings }) }] }] });
  });

  async function request(member, command) {
    const response = {
      setHeader() {},
      writeHead(status) { this.status = status; },
      end(raw) { this.body = JSON.parse(raw); this.writableEnded = true; },
    };
    await handler({
      method: 'POST', url: '/api/rooms/' + code + '/commands', body: command,
      headers: { authorization: 'Bearer ' + member.token, 'content-type': 'application/json' },
    }, response);
    return response;
  }

  const simulate = { id: 'simulate-hosted-test', type: 'simulate', mode: 'gemini' };
  const early = await request(host, simulate);
  assert.equal(early.status, 409);
  assert.match(early.body.error, /every franchise manager/i);
  assert.equal(geminiCalls, 0);
  const ready = await request(guest, { id: 'ready-hosted-test', type: 'ready', lineup: lineups.GT });
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body.readyTeams, ['MI', 'GT']);
  const completed = await request(host, simulate);
  assert.equal(completed.status, 200);
  assert.equal(geminiCalls, 1, completed.body.simulation.error);
  assert.equal(completed.body.simulation.status, 'complete', completed.body.simulation.error);
  assert.deepEqual(completed.body.simulation.result.winnerIds, ['GT']);
  const repeated = await request(host, simulate);
  assert.equal(repeated.body.simulation.status, 'complete');
  assert.equal(geminiCalls, 1);
  mock.assertNoPendingInterceptors();
});

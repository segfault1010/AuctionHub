import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authenticate, json, RequestError, settleBeforeAbort, withRoomDeadline } from '../server/room-service.mjs';

function testResponse() {
  return {
    writes: [],
    writableEnded: false,
    writeHead(status) { this.writes.push(status); },
    end(body) { this.body = JSON.parse(body); this.writableEnded = true; },
  };
}

test('a missing bearer token cannot match an incomplete member record', () => {
  assert.throws(() => authenticate({ headers: {} }, { members: [{ id: 'host' }] }), { status: 401 });
});

test('only application errors expose their status and message to room clients', async t => {
  t.mock.method(console, 'error', () => {});
  const response = testResponse();
  await withRoomDeadline(response, () => { throw Object.assign(new Error('private storage details'), { status: 403 }); });
  assert.equal(response.writes[0], 500);
  assert.doesNotMatch(response.body.error, /private storage details/);
  const expected = testResponse();
  await withRoomDeadline(expected, () => { throw new RequestError(401, 'Join this room.'); });
  assert.equal(expected.writes[0], 401);
  assert.equal(expected.body.error, 'Join this room.');
});

test('a stalled storage operation ends the HTTP response within the application deadline', async () => {
  const response = testResponse();
  let signal;
  let resumeWork;
  const pending = new Promise(resolve => { resumeWork = resolve; });

  await withRoomDeadline(response, async (currentSignal) => {
    signal = currentSignal;
    await pending;
    json(response, 200, { phase: 'live' });
  }, 10);

  assert.equal(signal.aborted, true);
  assert.deepEqual(response.writes, [503]);
  assert.match(response.body.error, /took too long/);
  resumeWork();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(response.writes, [503]);
});

test('a completed room response is sent once and clears its deadline', async () => {
  const response = testResponse();
  await withRoomDeadline(response, () => json(response, 200, { phase: 'live' }), 100);
  assert.deepEqual(response.writes, [200]);
  assert.deepEqual(response.body, { phase: 'live' });
});

test('a polling operation yields to its budget even when Blob ignores cancellation', async () => {
  const controller = new AbortController();
  const hung = settleBeforeAbort(controller.signal, () => new Promise(() => {}));
  const reason = new Error('Blob request exceeded the polling budget');
  controller.abort(reason);
  await assert.rejects(hung, error => error === reason);
});

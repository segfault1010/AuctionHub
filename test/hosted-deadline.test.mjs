import assert from 'node:assert/strict';
import { test } from 'node:test';
import { json, settleBeforeAbort, withRoomDeadline } from '../server/room-service.mjs';

function testResponse() {
  return {
    writes: [],
    writableEnded: false,
    writeHead(status) { this.writes.push(status); },
    end(body) { this.body = JSON.parse(body); this.writableEnded = true; },
  };
}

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

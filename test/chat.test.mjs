import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { makeServer } from '../server/index.mjs';
import { postChat } from '../server/room-service.mjs';

test('chat validates Unicode length, throttles by sender and retains the latest 100 in order', () => {
  const record = {
    room: { hostId: 'host', teams: [{ id: 'CSK', managerId: 'manager' }] },
    members: [{ id: 'host', name: 'Host' }, { id: 'manager', name: 'Manager' }], sequence: 0,
  };
  function send(text, at, actor = 'host') {
    postChat(record, actor, { text }, at);
    record.sequence++;
  }
  for (const invalid of [' ', null, 42, '🏏'.repeat(301)]) assert.throws(() => send(invalid, 0), /300/);
  for (let i = 0; i < 5; i++) send('🏏'.repeat(300), 0);
  assert.throws(() => send('too fast', 9999), /10 seconds/);
  send('another sender', 9999, 'manager');
  send('allowed', 10000);
  for (let i = 0; i < 100; i++) send(String(i), 20000 + i * 2500);
  assert.deepEqual(record.messages.map(m => m.text), Array.from({ length: 100 }, (_, i) => String(i)));
});

test('chat is private, authenticated, idempotent and follows seat changes', async t => {
  const app = makeServer({ database: ':memory:' });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/rooms';
  async function call(path, token, body, status = 200) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  }
  const host = await call('', '', { name: 'Host', mode: 'mini', teamIds: ['CSK', 'GT'] }, 201);
  const path = '/' + host.code;
  const commands = path + '/commands';
  const message = { id: 'unique-message', type: 'chat', text: 'Hello', name: 'Spoof', teamId: 'GT' };
  const first = await call(commands, host.token, message);
  assert.equal(first.messages[0].name, 'Host');
  assert.equal(first.messages[0].teamId, null);
  assert.equal(first.messages[0].host, true);
  assert.equal((await call(commands, host.token, message)).messages.length, 1);
  const guest = await call(path + '/join', '', { name: 'Guest' }, 201);
  assert.equal('messages' in guest.room, false);
  assert.equal('messages' in await call(path, guest.token), false);
  await call(commands, guest.token, message, 409);
  await call(commands, 'invalid', message, 401);
  await call(commands, guest.token, { type: 'claim', teamId: 'CSK', id: 'claim-team-123' });
  const chat = await call(commands, guest.token, message);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[1].teamId, 'CSK');
  assert.equal(chat.messages[1].host, false);
  const former = await call(commands, host.token, { type: 'handover', hostId: guest.room.me, id: 'handover-12345' });
  assert.equal('messages' in former, false);
  await call(commands, host.token, { ...message, id: 'after-handover' }, 409);
});

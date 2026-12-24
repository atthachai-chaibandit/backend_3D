import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { notifyShop } from '../src/notify.js';

// ดัก fetch ไว้ ไม่มีการส่งข้อความจริง
test('notifyShop: LINE first, then Discord, then console', async () => {
  const calls = [];
  let status = 200;
  mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: status < 300, status };
  });
  mock.method(console, 'log', () => {});

  assert.equal(await notifyShop('hi', { lineToken: 't', lineTo: 'U1', webhookUrl: 'https://d' }), 'line');
  assert.equal(calls[0].url, 'https://api.line.me/v2/bot/message/push');
  assert.equal(calls[0].headers.authorization, 'Bearer t');
  assert.deepEqual(calls[0].body, { to: 'U1', messages: [{ type: 'text', text: 'hi' }] });

  assert.equal(await notifyShop('hi', { lineToken: 't', lineTo: null, webhookUrl: 'https://d' }), 'discord');
  assert.equal(await notifyShop('hi', { lineToken: null, lineTo: null, webhookUrl: null }), 'console');
  assert.equal(calls.length, 2);

  status = 401;
  await assert.rejects(notifyShop('hi', { lineToken: 'bad', lineTo: 'U1' }), /HTTP 401/);
  mock.restoreAll();
});

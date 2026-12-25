import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

const { createApp } = await import('../src/app.js');

// อีเมลปลอม: เทสต์ห้ามส่งจริง
const mails = [];
const schema = fs.readFileSync(new URL('../../database/schema.sqlite.sql', import.meta.url), 'utf8');
let server, base, db;

before(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  server = createApp(db, { sendMail: async (to, otp) => mails.push({ to, otp }) }).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = async (path, body, token) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: res.status === 204 ? null : await res.json() };
};
const tick = () => new Promise((r) => setImmediate(r));
const ageRequests = () => db.exec("UPDATE password_resets SET created_at = datetime(created_at, '-2 minutes')");

test('forgot password: OTP -> reset token -> new password', async () => {
  const email = 'reset@x.co';
  const user = (await post('/auth/register', { name: 'r', email, phone: '0899999999', password: 'oldpassword' })).json;

  const unknown = await post('/auth/forgot-password', { email: 'nobody@x.co' });
  const known = await post('/auth/forgot-password', { email });
  await tick();
  assert.deepEqual(known, unknown); // แยกไม่ออกว่ามีบัญชีไหม
  assert.equal(mails.length, 1);

  await post('/auth/forgot-password', { email }); // ยังไม่ครบ 60 วิ ไม่ส่งซ้ำ
  await tick();
  assert.equal(mails.length, 1);

  const { otp } = mails[0];
  const wrong = otp === '000000' ? '000001' : '000000';
  assert.equal((await post('/auth/verify-otp', { email, otp: wrong })).status, 422);
  assert.equal((await post('/auth/verify-otp', { email: 'nobody@x.co', otp })).status, 422);
  const ok = await post('/auth/verify-otp', { email, otp });
  assert.equal(ok.status, 200);
  assert.equal((await post('/auth/verify-otp', { email, otp })).status, 422); // ใช้ได้ครั้งเดียว

  const reset_token = ok.json.reset_token;
  assert.equal((await post('/auth/reset-password', { reset_token, new_password: 'short' })).status, 400);
  assert.equal((await post('/auth/reset-password', { reset_token, new_password: 'newpassword' })).status, 204);
  assert.equal((await post('/auth/reset-password', { reset_token, new_password: 'another123' })).status, 422);

  assert.equal((await post('/auth/refresh', { refresh_token: user.refresh_token })).status, 401);
  assert.equal((await post('/auth/login', { email, password: 'oldpassword' })).status, 401);
  assert.equal((await post('/auth/login', { email, password: 'newpassword' })).status, 200);
});

test('forgot password: OTP locks after 5 wrong tries and expires', async () => {
  const email = 'lock@x.co';
  await post('/auth/register', { name: 'l', email, phone: '0888888888', password: 'oldpassword' });
  await post('/auth/forgot-password', { email });
  await tick();
  let { otp } = mails.at(-1);
  const wrong = otp === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) await post('/auth/verify-otp', { email, otp: wrong });
  assert.equal((await post('/auth/verify-otp', { email, otp })).status, 422);

  ageRequests();
  await post('/auth/forgot-password', { email });
  await tick();
  ({ otp } = mails.at(-1));
  db.exec("UPDATE password_resets SET expires_at = datetime('now', '-1 second')");
  assert.equal((await post('/auth/verify-otp', { email, otp })).status, 422);
});

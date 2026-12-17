import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';

let server, base;
const schema = fs.readFileSync(new URL('../../database/schema.sqlite.sql', import.meta.url), 'utf8');

before(async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  server = createApp(db).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const call = async (path, { method = 'POST', body, token } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, json: res.status === 204 ? null : await res.json() };
};

const user = { name: 'Somchai', email: 'Somchai@Example.com', phone: '081-234-5678', line_id: 'somchai', password: 'password123' };

test('full auth flow', async () => {
  let r = await call('/auth/register', { body: user });
  assert.equal(r.status, 201);
  assert.equal(r.json.user.email, 'somchai@example.com');
  assert.equal(r.json.user.phone, '0812345678');
  assert.equal(r.json.user.password_hash, undefined);

  assert.equal((await call('/auth/register', { body: user })).status, 409);
  assert.equal((await call('/auth/register', { body: { ...user, password: '123' } })).status, 400);

  assert.equal((await call('/auth/login', { body: { email: user.email, password: 'wrong' } })).status, 401);
  r = await call('/auth/login', { body: { email: user.email, password: user.password } });
  assert.equal(r.status, 200);
  const { access_token, refresh_token } = r.json;

  assert.equal((await call('/auth/me', { method: 'GET' })).status, 401);
  r = await call('/auth/me', { method: 'GET', token: access_token });
  assert.equal(r.json.user.name, 'Somchai');

  // refresh rotation
  r = await call('/auth/refresh', { body: { refresh_token } });
  assert.equal(r.status, 200);
  const next = r.json;
  assert.equal((await call('/auth/me', { method: 'GET', token: access_token })).status, 401); // เก่าถูก revoke

  // reuse เก่า => ยกเลิกทั้งหมด
  assert.equal((await call('/auth/refresh', { body: { refresh_token } })).status, 401);
  assert.equal((await call('/auth/me', { method: 'GET', token: next.access_token })).status, 401);
});

test('logout revokes access token', async () => {
  const r = await call('/auth/login', { body: { email: user.email, password: user.password } });
  assert.equal((await call('/auth/logout', { token: r.json.access_token, body: { refresh_token: r.json.refresh_token } })).status, 204);
  assert.equal((await call('/auth/me', { method: 'GET', token: r.json.access_token })).status, 401);
  assert.equal((await call('/auth/refresh', { body: { refresh_token: r.json.refresh_token } })).status, 401);
});

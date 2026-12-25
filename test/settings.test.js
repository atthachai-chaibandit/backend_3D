import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';

let server, base, db;
const schema = fs.readFileSync(new URL('../../database/schema.sqlite.sql', import.meta.url), 'utf8');

before(() => {
  db = new DatabaseSync(':memory:');
  db.exec(schema);
  server = createApp(db).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const call = async (path, { method = 'GET', body, token } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
};

const register = async (email, phone) =>
  (await call('/auth/register', {
    method: 'POST',
    body: { name: 'T', email, phone, password: 'password123' },
  })).json.access_token;

test('settings: read, role guard, partial update, validation', async () => {
  assert.equal((await call('/settings')).status, 401);

  const customer = await register('c@example.com', '0811111111');
  let r = await call('/settings', { token: customer });
  assert.equal(r.status, 200);
  assert.equal(r.json.settings.margin_pct, undefined); // ลูกค้าไม่เห็นกำไร
  assert.equal(r.json.settings.failure_rate_pct, undefined);
  assert.equal(r.json.settings.id, undefined);

  assert.equal((await call('/settings', { method: 'PUT', token: customer, body: { margin_pct: 10 } })).status, 403);

  const shop = await register('s@example.com', '0822222222');
  db.prepare("UPDATE users SET role = 'shop' WHERE email = 's@example.com'").run();

  r = await call('/settings', { method: 'PUT', token: shop, body: { margin_pct: 25, currency: 'usd' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.settings.margin_pct, 25);
  assert.equal(r.json.settings.currency, 'USD');
  assert.equal(r.json.settings.labor_fee_per_job, 30); // ไม่ถูกแตะ

  for (const body of [{}, { margin_pct: -1 }, { vat_pct: '7' }, { vat_pct: 101 }, { foo: 1 }, { currency: 'BAHT' }])
    assert.equal((await call('/settings', { method: 'PUT', token: shop, body })).status, 400, JSON.stringify(body));
});

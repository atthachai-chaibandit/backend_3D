import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'api3d-'));
const { createApp } = await import('../src/app.js');

const schema = fs.readFileSync(new URL('../../database/schema.sqlite.sql', import.meta.url), 'utf8');
let server, base, db;

before(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  server = createApp(db).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true });
});

const call = async (p, { method = 'GET', body, token, raw, headers } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: {
      ...(raw ? {} : { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: raw ?? (body && JSON.stringify(body)),
  });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, json: type.includes('json') ? await res.json() : null, res };
};

const register = async (email, phone) =>
  (await call('/auth/register', { method: 'POST', body: { name: email, email, phone, password: 'password123' } })).json;

// ลูกบาศก์ 20 mm แบบ binary STL (12 สามเหลี่ยม) ปริมาตร 8 cm3 พื้นที่ผิว 24 cm2
function cubeStl(s = 20, { dropLast = false } = {}) {
  const v = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]].map((p) => p.map((x) => x * s));
  let t = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]];
  if (dropLast) t = t.slice(0, -1);
  const buf = Buffer.alloc(84 + t.length * 50);
  buf.writeUInt32LE(t.length, 80);
  t.forEach((tri, i) => tri.forEach((vi, k) => v[vi].forEach((x, a) => buf.writeFloatLE(x, 84 + i * 50 + 12 + (k * 3 + a) * 4))));
  return buf;
}

test('catalog: printers & materials with role guard', async () => {
  const customer = await register('c1@x.co', '0811111111');
  const staff = await register('s1@x.co', '0822222222');
  db.prepare("UPDATE users SET role = 'shop' WHERE id = ?").run(staff.user.id);

  const printer = { name: 'Printer A', build_x_mm: 256, build_y_mm: 256, build_z_mm: 256, power_watt: 120, machine_rate_per_hr: 20 };
  assert.equal((await call('/printers')).status, 401);
  assert.equal((await call('/printers', { method: 'POST', token: customer.access_token, body: printer })).status, 403);
  let r = await call('/printers', { method: 'POST', token: staff.access_token, body: printer });
  assert.equal(r.status, 201);
  const printerId = r.json.item.id;
  assert.equal((await call('/printers', { method: 'POST', token: staff.access_token, body: { name: 'x' } })).status, 400);

  r = await call('/materials', { method: 'POST', token: staff.access_token, body: { name: 'PLA', density_g_cm3: 1.24, price_per_kg: 550 } });
  assert.equal(r.status, 201);
  const materialId = r.json.item.id;
  await call('/materials', { method: 'POST', token: staff.access_token, body: { name: 'Old', density_g_cm3: 1, price_per_kg: 1, is_active: false } });

  // ลูกค้าเห็นเฉพาะที่เปิดใช้งาน, ร้านดูทั้งหมดได้ด้วย ?all=1
  assert.equal((await call('/materials', { token: customer.access_token })).json.items.length, 1);
  assert.equal((await call('/materials?all=1', { token: staff.access_token })).json.items.length, 2);

  r = await call(`/printers/${printerId}`, { method: 'PUT', token: staff.access_token, body: { machine_rate_per_hr: 30 } });
  assert.equal(r.json.item.machine_rate_per_hr, 30);

  globalThis.ctx = { customer, staff, printerId, materialId };
});

test('upload model -> print job -> quote -> send -> shop responds', async () => {
  const { customer, staff, printerId, materialId } = globalThis.ctx;
  const tokenC = customer.access_token;
  const tokenS = staff.access_token;
  const up = (buf, name = 'cube.stl', token = tokenC) =>
    call('/models', { method: 'POST', token, raw: buf, headers: { 'x-filename': name, 'content-type': 'application/octet-stream' } });

  // ไฟล์เสีย/ชนิดผิด
  assert.equal((await up(cubeStl(), 'cube.txt')).status, 415);
  const holes = await up(cubeStl(20, { dropLast: true }), 'holes.stl');
  assert.equal(holes.json.item.validation_status, 'invalid');

  let r = await up(cubeStl());
  assert.equal(r.status, 201);
  const model = r.json.item;
  assert.equal(model.validation_status, 'valid');
  assert.equal(model.volume_cm3, 8);
  assert.equal(model.size_x_mm, 20);
  assert.equal(model.storage_path, undefined);

  // เห็นเฉพาะของตัวเอง
  const other = await register('c2@x.co', '0833333333');
  assert.equal((await call(`/models/${model.id}`, { token: other.access_token })).status, 404);
  assert.equal((await call(`/models/${model.id}`, { token: tokenS })).status, 200);

  // งานพิมพ์: เครื่องเล็กเกินไปต้องไม่ผ่าน
  const small = (await call('/printers', { method: 'POST', token: tokenS, body: { name: 'Tiny', build_x_mm: 10, build_y_mm: 10, build_z_mm: 10 } })).json.item;
  assert.equal((await call('/print-jobs', { method: 'POST', token: tokenC, body: { model_file_id: model.id, printer_id: small.id, material_id: materialId } })).status, 422);
  assert.equal((await call('/print-jobs', { method: 'POST', token: tokenC, body: { model_file_id: holes.json.item.id, printer_id: printerId, material_id: materialId } })).status, 422);

  r = await call('/print-jobs', { method: 'POST', token: tokenC, body: { model_file_id: model.id, printer_id: printerId, material_id: materialId, infill_percent: 20, quantity: 1 } });
  assert.equal(r.status, 201);
  const job = r.json.item;

  // ประเมินราคาจากรูปทรง: เปลือก 2.88 + ในเนื้อ (8-2.88)*0.2 = 3.904 cm3 -> 4.84 g
  r = await call('/quotes', { method: 'POST', token: tokenC, body: { print_job_id: job.id } });
  assert.equal(r.status, 201);
  const quote = r.json.item;
  assert.equal(quote.source, 'estimate');
  assert.ok(Math.abs(quote.filament_g - 4.84) < 0.01, `filament_g=${quote.filament_g}`);
  assert.ok(quote.total_price > quote.labor_cost);

  // ลูกค้าส่งค่า G-code เองไม่ได้ แต่ร้านส่งได้
  assert.equal((await call('/quotes', { method: 'POST', token: tokenC, body: { print_job_id: job.id, print_time_sec: 1, filament_g: 1 } })).status, 403);
  r = await call('/quotes', { method: 'POST', token: tokenS, body: { print_job_id: job.id, print_time_sec: 3600, filament_g: 10 } });
  assert.equal(r.json.item.source, 'gcode');
  assert.equal(r.json.item.print_time_sec, 3600);

  // ยังไม่มีปลายทาง LINE ของร้าน
  assert.equal((await call(`/quotes/${quote.id}/send`, { method: 'POST', token: tokenC, body: {} })).status, 422);
  db.prepare("UPDATE users SET line_user_id = 'Ushop123' WHERE id = ?").run(staff.user.id);

  r = await call(`/quotes/${quote.id}/send`, { method: 'POST', token: tokenC, body: {} });
  assert.equal(r.status, 201);
  const note = r.json.item;
  assert.equal(note.line_to, 'Ushop123');
  assert.ok(note.file_link.endsWith(`/models/${model.id}/download`));
  assert.equal((await call(`/quotes/${quote.id}`, { token: tokenC })).json.item.status, 'sent_to_shop');

  // ร้านดาวน์โหลดไฟล์ -> สถานะ downloaded
  r = await call(`/models/${model.id}/download`, { token: tokenS });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT status FROM line_notifications WHERE id = ?').get(note.id).status, 'downloaded');

  // ลูกค้าตอบแทนร้านไม่ได้ ร้านตอบรับงาน
  assert.equal((await call(`/line-notifications/${note.id}/response`, { method: 'PUT', token: tokenC, body: { shop_response: 'accepted' } })).status, 403);
  r = await call(`/line-notifications/${note.id}/response`, { method: 'PUT', token: tokenS, body: { shop_response: 'accepted', shop_note: 'รับงาน' } });
  assert.equal(r.json.item.status, 'responded');
  assert.equal((await call(`/quotes/${quote.id}`, { token: tokenC })).json.item.status, 'confirmed');
  assert.equal((await call('/line-notifications', { token: tokenC })).json.items.length, 1);

  // เครื่อง/วัสดุที่ถูกใช้อยู่ ลบไม่ได้
  assert.equal((await call(`/printers/${printerId}`, { method: 'DELETE', token: tokenS })).status, 409);

  // ลบโมเดล -> งาน ใบเสนอราคา และการแจ้งเตือนถูกลบตาม (CASCADE)
  assert.equal((await call(`/models/${model.id}`, { method: 'DELETE', token: tokenC })).status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM line_notifications').get().n, 0);
});

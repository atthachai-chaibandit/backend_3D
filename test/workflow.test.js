import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'api3d-'));
const { createApp } = await import('../src/app.js');
const { SliceError, SlicerUnavailableError } = await import('../src/slicer.js');
const { limitConcurrency } = await import('../src/queue.js');
const { cleanupExpired } = await import('../src/cleanup.js');

// slicer ปลอม: เทสต์นี้ตรวจ workflow ไม่ต้องมี PrusaSlicer
let sliceMode = 'ok';
const fakeSlice = async () => {
  if (sliceMode === 'bad-model') throw new SliceError('no layers were detected');
  if (sliceMode === 'no-slicer') throw new SlicerUnavailableError('PrusaSlicer not found');
  return { print_time_sec: 1163, filament_g: 4.49, filament_mm: 1506.53 };
};

// แจ้งเตือนปลอม: เทสต์ห้ามส่งข้อความจริง
const sent = [];
let notifyFails = false;
const fakeNotify = async (message) => {
  if (notifyFails) throw new Error('down');
  sent.push(message);
  return 'test';
};

const schema = fs.readFileSync(new URL('../../database/schema.sqlite.sql', import.meta.url), 'utf8');
let server, base, db;

before(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  server = createApp(db, { slice: fakeSlice, notify: fakeNotify }).listen(0);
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

  // เครื่องพิมพ์: ลูกค้าขอดูตัวที่ปิดใช้ได้ (หน้าเว็บแสดงแบบเลือกไม่ได้) แต่ค่าเริ่มต้นยังไม่รวม
  await call('/printers', { method: 'POST', token: staff.access_token, body: { name: 'Off', build_x_mm: 1, build_y_mm: 1, build_z_mm: 1, is_active: false } });
  assert.equal((await call('/printers', { token: customer.access_token })).json.items.length, 1);
  assert.equal((await call('/printers?all=1', { token: customer.access_token })).json.items.length, 2);
  assert.equal((await call('/materials?all=1', { token: customer.access_token })).json.items.length, 1);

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
  assert.equal(holes.json.item.validation_status, 'valid'); // สร้างงานได้ แต่คิดราคาจะได้ failed
  assert.match(holes.json.item.validation_message, /watertight/);
  const broken = await up(Buffer.from('not a model'), 'broken.stl');
  assert.equal(broken.json.item.validation_status, 'invalid');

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
  assert.equal((await call('/estimate-jobs', { method: 'POST', token: tokenC, body: { model_file_id: model.id, printer_id: small.id, material_id: materialId } })).status, 422);
  assert.equal((await call('/estimate-jobs', { method: 'POST', token: tokenC, body: { model_file_id: broken.json.item.id, printer_id: printerId, material_id: materialId } })).status, 422);

  r = await call('/estimate-jobs', { method: 'POST', token: tokenC, body: { model_file_id: model.id, printer_id: printerId, material_id: materialId, infill_percent: 20, quantity: 1 } });
  assert.equal(r.status, 201);
  const job = r.json.item;

  // slice ไม่ได้เพราะโมเดล -> failed / ระบบ slicer ล่ม -> 503 และไม่โทษโมเดล
  const status = () => db.prepare('SELECT gcode_status, gcode_error FROM print_jobs WHERE id = ?').get(job.id);
  const ask = () => call('/quotes', { method: 'POST', token: tokenC, body: { print_job_id: job.id } });
  sliceMode = 'bad-model';
  assert.equal((await ask()).status, 422);
  assert.equal(status().gcode_status, 'failed');
  sliceMode = 'no-slicer';
  assert.equal((await ask()).status, 503);
  assert.equal(status().gcode_status, 'pending');
  sliceMode = 'ok';

  r = await ask();
  assert.equal(r.status, 201);
  const quote = r.json.item;
  assert.equal(quote.source, 'gcode');
  assert.equal(quote.filament_g, 4.49);
  // ลูกค้าไม่เห็นกำไรและต้นทุนย่อย ทุก endpoint ส่วน shop เห็นครบ
  const hidden = ['margin_percent', 'material_cost', 'machine_cost', 'electricity_cost'];
  const listed = (await call('/quotes', { token: tokenC })).json.items;
  const single = (await call(`/quotes/${quote.id}`, { token: tokenC })).json.item;
  for (const item of [quote, single, ...listed]) {
    for (const key of hidden) assert.equal(item[key], undefined, key);
    assert.equal(Math.round((item.print_fee + item.labor_cost + item.vat_amount) * 100), Math.round(item.total_price * 100));
  }
  for (const item of listed) assert.equal(item.customer_phone, undefined);
  const staffList = (await call('/quotes', { token: tokenS })).json.items;
  assert.ok(staffList.every((item) => item.customer_name && item.customer_phone));
  const staffView = (await call(`/quotes/${quote.id}`, { token: tokenS })).json.item;
  for (const key of hidden) assert.equal(typeof staffView[key], 'number', key);
  assert.equal(status().gcode_status, 'done');

  // เมชไม่ปิดผิว -> ประเมินไม่ได้ โดยไม่เรียก slicer
  const hj = (await call('/estimate-jobs', { method: 'POST', token: tokenC, body: { model_file_id: holes.json.item.id, printer_id: printerId, material_id: materialId } })).json.item;
  assert.equal((await call('/quotes', { method: 'POST', token: tokenC, body: { print_job_id: hj.id } })).status, 422);
  assert.equal(db.prepare('SELECT gcode_status FROM print_jobs WHERE id = ?').get(hj.id).gcode_status, 'failed');

  // จำนวน 3 ชิ้น = เวลาและน้ำหนัก 3 เท่า
  const three = (await call('/estimate-jobs', { method: 'POST', token: tokenC, body: { model_file_id: model.id, printer_id: printerId, material_id: materialId, quantity: 3 } })).json.item;
  const q3 = (await call('/quotes', { method: 'POST', token: tokenC, body: { print_job_id: three.id } })).json.item;
  assert.equal(q3.print_time_sec, 3489);
  assert.equal(q3.filament_g, 13.47);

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
  assert.equal(db.prepare('SELECT line_to FROM line_notifications WHERE id = ?').get(note.id).line_to, 'Ushop123');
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

test('contact-requests: only the owner of a failed job can notify the shop', async () => {
  const owner = await register('cr1@x.co', '0833333331');
  const other = await register('cr2@x.co', '0833333332');
  const uid = owner.user.id;
  const printer = db.prepare('SELECT id FROM printers LIMIT 1').get().id;
  const material = db.prepare('SELECT id FROM materials LIMIT 1').get().id;
  const model = db
    .prepare(`INSERT INTO model_files (user_id, original_name, storage_path, file_ext, file_size_bytes, checksum_sha256)
              VALUES (?, 'open.stl', 'x', 'stl', 1, 'x') RETURNING id`)
    .get(uid).id;
  const job = db
    .prepare('INSERT INTO print_jobs (model_file_id, printer_id, material_id) VALUES (?, ?, ?) RETURNING id')
    .get(model, printer, material).id;
  const send = (token) =>
    call('/contact-requests', { method: 'POST', token, body: { print_job_id: job, name: 'A\nB', phone: '0800000000' } });

  assert.equal((await send()).status, 401);
  assert.equal((await send(other.access_token)).status, 404);
  assert.equal((await send(owner.access_token)).status, 422);
  const listed = async () => (await call('/estimate-jobs', { token: owner.access_token })).json.items.find((j) => j.id === job);
  assert.equal((await listed()).shop_notified, false);
  db.prepare("UPDATE print_jobs SET gcode_status = 'failed', gcode_error = 'not watertight' WHERE id = ?").run(job);
  notifyFails = true;
  assert.equal((await send(owner.access_token)).status, 502);
  notifyFails = false;
  assert.equal((await send(owner.access_token)).status, 201);
  assert.equal((await send(owner.access_token)).status, 429);
  assert.equal(sent.length, 1);
  assert.equal((await listed()).shop_notified, true);
  assert.equal((await call(`/estimate-jobs/${job}`, { token: owner.access_token })).json.item.shop_notified, true);
  assert.match(sent[0], /ชื่อ: A B\nโทร: 0800000000\nLINE ID: -\nโมเดล: open\.stl\n/);
  assert.match(sent[0], /\nhttps?:\/\/\S+\/th\/shop\/shop-shared\?token=[\w-]+$/);

  const token = sent[0].match(/token=([\w-]+)/)[1];
  // ต้องล็อกอินเป็น shop/admin เท่านั้น ลูกค้าเจ้าของงานเองก็เปิดไม่ได้
  const staff = await register('shared-shop@x.co', '0877000001');
  db.prepare("UPDATE users SET role = 'shop' WHERE id = ?").run(staff.user.id);
  const open = (path) => call(path, { token: staff.access_token });
  for (const path of [`/shared/requests/${token}`, `/shared/requests/${token}/file`]) {
    assert.equal((await call(path)).status, 401);
    assert.equal((await call(path, { token: owner.access_token })).status, 403);
  }
  const shared = await open(`/shared/requests/${token}`);
  assert.equal(shared.status, 200);
  assert.equal(shared.json.item.name, 'A B');
  assert.equal(shared.json.item.phone, '0800000000');
  assert.equal(shared.json.item.original_name, 'open.stl');
  assert.equal(shared.json.item.storage_path, undefined);
  assert.equal((await open('/shared/requests/wrong')).status, 404);
  db.prepare("UPDATE contact_requests SET expires_at = datetime('now', '-1 minute')").run();
  assert.equal((await open(`/shared/requests/${token}`)).status, 404);
});

test('login: first_login is true only on the first login', async () => {
  await register('first@x.co', '0844444441');
  const login = () => call('/auth/login', { method: 'POST', body: { email: 'first@x.co', password: 'password123' } });
  assert.equal((await login()).json.first_login, true);
  assert.equal((await login()).json.first_login, false);
});

test('queue: at most 2 slices run at once, the rest wait in order', async () => {
  let active = 0;
  let peak = 0;
  const order = [];
  const run = limitConcurrency(async (n) => {
    peak = Math.max(peak, ++active);
    order.push(n);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    if (n === 1) throw new Error('boom'); // งานพังต้องคืนช่องให้คิวถัดไป
    return n;
  }, 2);
  const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => run(n)));
  assert.equal(peak, 2);
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
});

test('cleanup: expired quotes lose their G-code, live and confirmed ones keep it', async () => {
  const uid = (await register('cl@x.co', '0855555551')).user.id;
  const printer = db.prepare('SELECT id FROM printers LIMIT 1').get().id;
  const material = db.prepare('SELECT id FROM materials LIMIT 1').get().id;
  const model = db
    .prepare(`INSERT INTO model_files (user_id, original_name, storage_path, file_ext, file_size_bytes, checksum_sha256)
              VALUES (?, 'c.stl', 'x', 'stl', 1, 'x') RETURNING id`)
    .get(uid).id;
  const dir = path.join(process.env.STORAGE_DIR, 'gcode');
  fs.mkdirSync(dir, { recursive: true });
  const old = new Date(Date.now() - 10 * 86_400_000);
  const file = (id) => path.join(dir, `${id}.gcode`);
  const make = (days, status) => {
    const id = db
      .prepare(`INSERT INTO print_jobs (model_file_id, printer_id, material_id, gcode_status) VALUES (?, ?, ?, 'done') RETURNING id`)
      .get(model, printer, material).id;
    db.prepare('UPDATE print_jobs SET gcode_path = ? WHERE id = ?').run(`gcode/${id}.gcode`, id);
    db.prepare(`INSERT INTO quotes (print_job_id, print_time_sec, filament_g, total_price, status, created_at)
                VALUES (?, 1, 1, 1, ?, datetime('now', ?))`).run(id, status, `-${days} days`);
    fs.writeFileSync(file(id), 'G1');
    fs.utimesSync(file(id), old, old);
    return id;
  };
  const expired = make(8, 'quoted');
  const live = make(6, 'quoted');
  const confirmed = make(30, 'confirmed');
  fs.writeFileSync(file('orphan'), 'G1');
  fs.utimesSync(file('orphan'), old, old);

  await cleanupExpired(db, { ttlDays: 7 });

  const job = (id) => db.prepare('SELECT gcode_path FROM print_jobs WHERE id = ?').get(id);
  const quote = (id) => db.prepare('SELECT status FROM quotes WHERE print_job_id = ?').get(id);
  assert.equal(fs.existsSync(file(expired)), false);
  assert.equal(job(expired).gcode_path, null);
  assert.equal(quote(expired).status, 'expired');
  assert.equal(fs.existsSync(file(live)), true);
  assert.equal(quote(live).status, 'quoted');
  assert.equal(fs.existsSync(file(confirmed)), true);
  assert.equal(quote(confirmed).status, 'confirmed');
  assert.equal(fs.existsSync(file('orphan')), false);
});

test('profile: update own name/phone/line_id only', async () => {
  const me = await register('pf1@x.co', '0866666661');
  await register('pf2@x.co', '0866666662');
  const patch = (body, token = me.access_token) => call('/auth/me', { method: 'PATCH', token, body });

  assert.equal((await patch({ name: 'x' }, null)).status, 401);
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ role: 'admin' })).status, 400);
  assert.equal((await patch({ email: 'new@x.co' })).status, 400);
  assert.equal((await patch({ name: ' ' })).status, 400);
  assert.equal((await patch({ phone: 'abc' })).status, 400);
  assert.equal((await patch({ phone: '0866666662' })).status, 409);
  const r = await patch({ name: 'New Name', phone: '086-666-6663', line_id: '' });
  assert.equal(r.status, 200);
  assert.deepEqual(
    [r.json.user.name, r.json.user.phone, r.json.user.line_id, r.json.user.role],
    ['New Name', '0866666663', null, 'customer'],
  );
  assert.equal(r.json.user.password_hash, undefined);
});

test('password: change needs the current one and signs out other sessions', async () => {
  const me = await register('pw@x.co', '0877777771');
  const change = (current_password, new_password) =>
    call('/auth/password', { method: 'POST', token: me.access_token, body: { current_password, new_password } });
  const login = (password) => call('/auth/login', { method: 'POST', body: { email: 'pw@x.co', password } });

  assert.equal((await change('wrong-password', 'newpassword1')).status, 422);
  assert.equal((await change('password123', 'short')).status, 400);
  const r = await change('password123', 'newpassword1');
  assert.equal(r.status, 200);
  assert.equal((await call('/auth/me', { token: me.access_token })).status, 401);
  assert.equal((await call('/auth/me', { token: r.json.access_token })).status, 200);
  assert.equal((await login('password123')).status, 401);
  assert.equal((await login('newpassword1')).status, 200);
});

test('users: only admin lists and changes accounts, never their own', async () => {
  const boss = await register('boss@x.co', '0866000001');
  const member = await register('member@x.co', '0866000002');
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(boss.user.id);
  const patch = (id, body, token = boss.access_token) => call(`/users/${id}`, { method: 'PATCH', token, body });

  assert.equal((await call('/users', { token: member.access_token })).status, 403);
  const list = await call('/users', { token: boss.access_token });
  assert.equal(list.status, 200);
  assert.ok(list.json.items.every((u) => !('password_hash' in u)));

  assert.equal((await patch(boss.user.id, { role: 'customer' })).status, 403);
  assert.equal((await patch(member.user.id, { role: 'root' })).status, 400);
  assert.equal((await patch('nope', { role: 'shop' })).status, 404);
  assert.equal((await patch(member.user.id, { role: 'shop' })).json.item.role, 'shop');

  assert.equal((await patch(member.user.id, { is_active: false })).json.item.is_active, false);
  assert.equal((await call('/auth/me', { token: member.access_token })).status, 401);
  await patch(member.user.id, { is_active: true });
  assert.equal((await call('/auth/me', { token: member.access_token })).status, 401);
});

test('authz: ผู้ใช้อื่นเข้าถึงข้อมูลกันไม่ได้ และเจ้าของแก้ข้อมูลหลังได้ราคาไม่ได้', async () => {
  const owner = await register('az1@x.co', '0899000001');
  const other = await register('az2@x.co', '0899000002');
  const staff = await register('az3@x.co', '0899000003');
  db.prepare("UPDATE users SET role = 'shop', line_user_id = 'Uaz' WHERE id = ?").run(staff.user.id);
  const [o, x, s] = [owner, other, staff].map((u) => u.access_token);
  const printerId = (await call('/printers', { method: 'POST', token: s, body: { name: 'AZ', build_x_mm: 200, build_y_mm: 200, build_z_mm: 200, power_watt: 100, machine_rate_per_hr: 9 } })).json.item.id;
  const materialId = (await call('/materials', { method: 'POST', token: s, body: { name: 'AZ', density_g_cm3: 1, price_per_kg: 100 } })).json.item.id;
  const model = (await call('/models', { method: 'POST', token: o, raw: cubeStl(), headers: { 'x-filename': 'a.stl', 'content-type': 'application/octet-stream' } })).json.item;
  const newJob = async () => (await call('/estimate-jobs', { method: 'POST', token: o, body: { model_file_id: model.id, printer_id: printerId, material_id: materialId } })).json.item;
  const job = await newJob();
  const quote = (await call('/quotes', { method: 'POST', token: o, body: { print_job_id: job.id } })).json.item;
  const sentRes = await call(`/quotes/${quote.id}/send`, { method: 'POST', token: o, body: {} });
  assert.equal(sentRes.status, 201);
  const noteId = sentRes.json.item.id;

  // IDOR: ลูกค้าอีกคนรู้ id ก็เข้าถึงไม่ได้
  const attempts = [
    ['GET', `/models/${model.id}`], ['GET', `/models/${model.id}/download`], ['DELETE', `/models/${model.id}`],
    ['GET', `/estimate-jobs/${job.id}`], ['PUT', `/estimate-jobs/${job.id}`, { quantity: 2 }], ['DELETE', `/estimate-jobs/${job.id}`],
    ['GET', `/quotes/${quote.id}`], ['DELETE', `/quotes/${quote.id}`], ['POST', `/quotes/${quote.id}/send`, {}],
    ['POST', '/quotes', { print_job_id: job.id }], ['GET', `/line-notifications/${noteId}`],
    ['POST', '/estimate-jobs', { model_file_id: model.id, printer_id: printerId, material_id: materialId }],
  ];
  for (const [method, p, body] of attempts)
    assert.equal((await call(p, { method, token: x, body })).status, 404, `${method} ${p}`);
  for (const p of ['/models', '/estimate-jobs', '/quotes', '/line-notifications'])
    assert.equal((await call(p, { token: x })).json.items.length, 0, p);

  // สิทธิ์ตาม role
  for (const [method, p, body] of [
    ['GET', '/users'], ['PUT', '/settings', { vat_pct: 0 }], ['PUT', `/printers/${printerId}`, { name: 'x' }],
    ['DELETE', `/materials/${materialId}`], ['PATCH', `/quotes/${quote.id}/status`, { status: 'confirmed' }],
    ['PUT', `/estimate-jobs/${job.id}/gcode`, { gcode_status: 'done' }],
  ])
    assert.equal((await call(p, { method, token: o, body })).status, 403, `${method} ${p}`);

  // ได้ราคาแล้ว เจ้าของแก้ค่าของงานไม่ได้ (ร้านจะเห็นค่าใหม่คู่กับราคาเก่า)
  assert.equal((await call(`/estimate-jobs/${job.id}`, { method: 'PUT', token: o, body: { quantity: 500 } })).status, 409);

  // ข้อมูลภายในร้านไม่ถูกส่งให้ลูกค้า
  const notes = [sentRes.json.item, (await call(`/line-notifications/${noteId}`, { token: o })).json.item,
    ...(await call('/line-notifications', { token: o })).json.items];
  for (const n of notes) assert.deepEqual([n.line_to, n.shop_user_id], [undefined, undefined]);
  assert.ok((await call(`/line-notifications/${noteId}`, { token: s })).json.item.line_to);
  const printers = [...(await call('/printers?all=1', { token: o })).json.items, (await call(`/printers/${printerId}`, { token: o })).json.item];
  for (const p of printers) assert.deepEqual([p.machine_rate_per_hr, p.power_watt], [undefined, undefined]);
  assert.equal((await call(`/printers/${printerId}`, { token: s })).json.item.machine_rate_per_hr, 9);

  // เครื่องถูกปิดหลังสร้างงาน ลูกค้าคิดราคาต่อไม่ได้
  const waiting = await newJob();
  await call(`/printers/${printerId}`, { method: 'PUT', token: s, body: { is_active: false } });
  assert.equal((await call('/quotes', { method: 'POST', token: o, body: { print_job_id: waiting.id } })).status, 422);
});

test('quota: จำกัดจำนวนและขนาดโมเดลต่อผู้ใช้ ลบแล้วอัปโหลดต่อได้', async () => {
  const { config } = await import('../src/config.js');
  const { maxModelsPerUser, maxStorageMbPerUser } = config;
  const token = (await register('qt@x.co', '0899100001')).access_token;
  const up = () => call('/models', { method: 'POST', token, raw: cubeStl(), headers: { 'x-filename': 'q.stl', 'content-type': 'application/octet-stream' } });
  const quota = async () => (await call('/models/quota', { token })).json;
  const size = cubeStl().length;
  try {
    config.maxModelsPerUser = 2;
    assert.equal((await call('/models/quota')).status, 401);
    // ส่งพร้อมกันเกินโควตา ต้องผ่านแค่ 2
    const results = await Promise.all([up(), up(), up(), up()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 409, 409]);
    assert.deepEqual(await quota(), { files: 2, bytes: size * 2, max_files: 2, max_bytes: maxStorageMbPerUser * 1024 * 1024 });

    const first = results.find((r) => r.status === 201).json.item.id;
    assert.equal((await call('/models/' + first, { method: 'DELETE', token })).status, 204);
    assert.equal((await up()).status, 201);

    config.maxModelsPerUser = 10;
    config.maxStorageMbPerUser = (size * 2) / 1024 / 1024; // เต็มพอดีที่ 2 ไฟล์
    assert.equal((await up()).status, 409);
  } finally {
    Object.assign(config, { maxModelsPerUser, maxStorageMbPerUser });
  }
});

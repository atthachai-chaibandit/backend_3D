import { Router } from 'express';
import { intParam, isStaff, parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError } from '../validate.js';

// ต้นทุนเครื่องของร้าน ลูกค้าเห็นแล้วจะคำนวณกำไรย้อนกลับได้ (ตาราง materials ไม่มีคอลัมน์เหล่านี้)
const present = (row, user) => {
  const out = { ...row, is_active: !!row.is_active };
  if (!isStaff(user)) {
    delete out.machine_rate_per_hr;
    delete out.power_watt;
  }
  return out;
};

// สร้าง CRUD ให้ตารางอ้างอิงที่ร้านเป็นคนดูแล (printers, materials)
// อ่าน: ผู้ใช้ที่ล็อกอิน (ลูกค้าเห็นเฉพาะที่เปิดใช้งาน เว้นแต่ตารางที่ตั้ง listAll) | เขียน: shop/admin
// listAll: ให้ลูกค้าขอ ?all=1 ได้ด้วย เพื่อแสดงรายการที่ปิดใช้แบบเลือกไม่ได้
export function catalogRoutes({ db, auth, table, spec, label, listAll = false }) {
  const r = Router();
  const authed = requireAuth(auth);
  const staff = requireRole('shop', 'admin');
  const byId = db.prepare(`SELECT * FROM ${table} WHERE id = ?`);

  const load = (req) => {
    const row = byId.get(intParam(req.params.id));
    if (!row || (!row.is_active && !isStaff(req.user))) throw new HttpError(404, `${label} not found`);
    return row;
  };

  r.get('/', authed, (req, res) => {
    const all = req.query.all === '1' && (listAll || isStaff(req.user));
    const rows = db.prepare(`SELECT * FROM ${table} ${all ? '' : 'WHERE is_active = 1'} ORDER BY id`).all();
    res.json({ items: rows.map((row) => present(row, req.user)) });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: present(load(req), req.user) }));

  r.post('/', authed, staff, (req, res) => {
    const data = parseFields(req.body, spec);
    const cols = Object.keys(data);
    const row = db
      .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING *`)
      .get(...Object.values(data));
    res.status(201).json({ item: present(row, req.user) });
  });

  r.put('/:id', authed, staff, (req, res) => {
    const id = load(req).id;
    const data = parseFields(req.body, spec, { partial: true });
    const row = db
      .prepare(`UPDATE ${table} SET ${Object.keys(data).map((c) => `${c} = ?`).join(', ')} WHERE id = ? RETURNING *`)
      .get(...Object.values(data), id);
    res.json({ item: present(row, req.user) });
  });

  r.delete('/:id', authed, staff, (req, res) => {
    const id = load(req).id;
    try {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    } catch (err) {
      if (String(err.message).includes('FOREIGN KEY'))
        throw new HttpError(409, `${label} is used by print jobs; set is_active to false instead`);
      throw err;
    }
    res.status(204).end();
  });

  return r;
}

export const PRINTER_SPEC = {
  name: { type: 'string', required: true, max: 100 },
  model: { type: 'string', nullable: true, max: 100 },
  build_x_mm: { type: 'number', required: true, gt: 0, max: 5000 },
  build_y_mm: { type: 'number', required: true, gt: 0, max: 5000 },
  build_z_mm: { type: 'number', required: true, gt: 0, max: 5000 },
  nozzle_mm: { type: 'number', gt: 0, max: 5 },
  power_watt: { type: 'number', nullable: true, min: 0, max: 100000 },
  machine_rate_per_hr: { type: 'number', min: 0, max: 1_000_000 },
  is_active: { type: 'boolean' },
};

export const MATERIAL_SPEC = {
  name: { type: 'string', required: true, max: 80 },
  color: { type: 'string', nullable: true, max: 50 },
  density_g_cm3: { type: 'number', required: true, gt: 0, max: 30 },
  diameter_mm: { type: 'enum', values: [1.75, 2.85] },
  price_per_kg: { type: 'number', required: true, min: 0, max: 1_000_000 },
  is_active: { type: 'boolean' },
};

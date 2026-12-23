import { Router } from 'express';
import { isStaff, parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError } from '../validate.js';

const CONFIG_SPEC = {
  layer_height_mm: { type: 'number', min: 0.05, max: 0.6 },
  infill_percent: { type: 'int', min: 0, max: 100 },
  supports: { type: 'boolean' },
  quantity: { type: 'int', min: 1, max: 1000 },
};
const CREATE_SPEC = {
  model_file_id: { type: 'string', required: true },
  printer_id: { type: 'int', required: true, min: 1 },
  material_id: { type: 'int', required: true, min: 1 },
  ...CONFIG_SPEC,
};
const UPDATE_SPEC = {
  printer_id: { type: 'int', min: 1 },
  material_id: { type: 'int', min: 1 },
  ...CONFIG_SPEC,
};
const GCODE_SPEC = {
  gcode_path: { type: 'string', nullable: true, max: 500 },
  gcode_status: { type: 'enum', values: ['pending', 'generating', 'done', 'failed'] },
  gcode_error: { type: 'string', nullable: true, max: 1000 },
};

const present = ({ owner_id: _o, ...row }) => ({ ...row, supports: !!row.supports });

// งานประเมินราคา (เส้น /estimate-jobs, ตาราง print_jobs): ค่าตั้งค่าพิมพ์ + เครื่อง + วัสดุ + สถานะ G-code
export function estimateJobRoutes(db, auth) {
  const r = Router();
  const authed = requireAuth(auth);

  const jobSql = `SELECT j.*, m.user_id AS owner_id FROM print_jobs j
                  JOIN model_files m ON m.id = j.model_file_id WHERE j.id = ?`;
  const load = (req) => {
    const row = db.prepare(jobSql).get(String(req.params.id));
    if (!row || (row.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'estimate job not found');
    return row;
  };

  // เครื่องต้องใส่โมเดลได้ (เทียบขนาดแบบเรียงจากมากไปน้อย อนุญาตให้หมุนโมเดล)
  const assertFits = (model, printer) => {
    if (model.size_x_mm == null) return;
    const m = [model.size_x_mm, model.size_y_mm, model.size_z_mm].sort((a, b) => b - a);
    const p = [printer.build_x_mm, printer.build_y_mm, printer.build_z_mm].sort((a, b) => b - a);
    if (m.some((v, i) => v > p[i])) throw new HttpError(422, 'model does not fit the selected printer');
  };

  const pickActive = (table, id, label) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND is_active = 1`).get(id);
    if (!row) throw new HttpError(422, `${label} not found or inactive`);
    return row;
  };

  r.post('/', authed, (req, res) => {
    const d = parseFields(req.body, CREATE_SPEC);
    const model = db.prepare('SELECT * FROM model_files WHERE id = ?').get(d.model_file_id);
    if (!model || (model.user_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'model not found');
    if (model.validation_status === 'invalid') throw new HttpError(422, 'model file is invalid');
    assertFits(model, pickActive('printers', d.printer_id, 'printer'));
    pickActive('materials', d.material_id, 'material');

    const cols = Object.keys(d);
    const row = db
      .prepare(`INSERT INTO print_jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING *`)
      .get(...Object.values(d));
    res.status(201).json({ item: present(row) });
  });

  r.get('/', authed, (req, res) => {
    const base = `SELECT j.* FROM print_jobs j JOIN model_files m ON m.id = j.model_file_id`;
    const rows = isStaff(req.user)
      ? db.prepare(`${base} ORDER BY j.created_at DESC`).all()
      : db.prepare(`${base} WHERE m.user_id = ? ORDER BY j.created_at DESC`).all(req.user.id);
    res.json({ items: rows.map(present) });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: present(load(req)) }));

  // แก้ค่าตั้งค่า: G-code เดิมใช้ไม่ได้แล้ว ต้องสร้างใหม่
  r.put('/:id', authed, (req, res) => {
    const job = load(req);
    if (job.gcode_status === 'generating') throw new HttpError(409, 'G-code is being generated');
    const d = parseFields(req.body, UPDATE_SPEC, { partial: true });
    const model = db.prepare('SELECT * FROM model_files WHERE id = ?').get(job.model_file_id);
    const printerId = d.printer_id ?? job.printer_id;
    assertFits(model, pickActive('printers', printerId, 'printer'));
    if (d.material_id) pickActive('materials', d.material_id, 'material');

    const row = db
      .prepare(
        `UPDATE print_jobs SET ${Object.keys(d).map((c) => `${c} = ?`).join(', ')},
           gcode_status = 'pending', gcode_path = NULL, gcode_error = NULL WHERE id = ? RETURNING *`,
      )
      .get(...Object.values(d), job.id);
    res.json({ item: present(row) });
  });

  // ร้าน/ระบบบันทึกผลการสร้าง G-code
  r.put('/:id/gcode', authed, requireRole('shop', 'admin'), (req, res) => {
    const job = load(req);
    const d = parseFields(req.body, GCODE_SPEC, { partial: true });
    const row = db
      .prepare(`UPDATE print_jobs SET ${Object.keys(d).map((c) => `${c} = ?`).join(', ')} WHERE id = ? RETURNING *`)
      .get(...Object.values(d), job.id);
    res.json({ item: present(row) });
  });

  r.delete('/:id', authed, (req, res) => {
    const job = load(req);
    if (job.owner_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    db.prepare('DELETE FROM print_jobs WHERE id = ?').run(job.id);
    res.status(204).end();
  });

  return r;
}

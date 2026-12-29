import path from 'node:path';
import { Router } from 'express';
import { isStaff, parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { calcQuote } from '../pricing.js';
import { HttpError } from '../validate.js';
import { presentNote } from './line-notifications.js';
import { config } from '../config.js';
import { SliceError, SlicerUnavailableError } from '../slicer.js';
import { sqlTime } from '../tokens.js';

const CREATE_SPEC = {
  print_job_id: { type: 'string', required: true },
  // ค่าจริงจาก G-code (เฉพาะ shop/admin) ถ้าไม่ส่ง ระบบประเมินจากรูปทรงโมเดลเอง
  print_time_sec: { type: 'int', min: 1, max: 100_000_000 },
  filament_g: { type: 'number', gt: 0, max: 1_000_000 },
  filament_mm: { type: 'number', gt: 0, max: 1_000_000_000 },
};
const STATUS_SPEC = {
  status: { type: 'enum', required: true, values: ['quoted', 'sent_to_shop', 'confirmed', 'rejected', 'expired'] },
};
const SEND_SPEC = {
  message: { type: 'string', max: 1000 },
};

// กำไรและต้นทุนย่อยให้เห็นเฉพาะ shop/admin ลูกค้าเห็นรวมเป็นค่าพิมพ์ (print_fee)
const present = ({ owner_id: _o, ...row }, user) => {
  const print_fee = Math.round((row.total_price - row.vat_amount - row.labor_cost) * 100) / 100;
  if (isStaff(user)) return { ...row, print_fee };
  const { material_cost: _m, machine_cost: _p, electricity_cost: _e, margin_percent: _g, ...visible } = row;
  return { ...visible, print_fee };
};

// ใบเสนอราคา (quotes) + ส่งให้ร้านทาง LINE (สร้างแถวใน line_notifications)
export function quoteRoutes(db, auth, slice) {
  const r = Router();
  const authed = requireAuth(auth);

  const quoteSql = `SELECT q.*, m.user_id AS owner_id, m.id AS model_file_id
                    FROM quotes q JOIN print_jobs j ON j.id = q.print_job_id
                    JOIN model_files m ON m.id = j.model_file_id WHERE q.id = ?`;
  const load = (req) => {
    const row = db.prepare(quoteSql).get(String(req.params.id));
    if (!row || (row.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'quote not found');
    return row;
  };

  const setGcode = db.prepare('UPDATE print_jobs SET gcode_status = ?, gcode_path = ?, gcode_error = ? WHERE id = ?');

  // slice งานพิมพ์แล้วคืนค่าที่ใช้คิดราคา (ค่ารวมทุกชิ้น)
  const sliceJob = async (job, model, printer, material) => {
    if (model.validation_status === 'invalid') throw new HttpError(422, 'model file is invalid');
    if (job.gcode_status === 'generating') throw new HttpError(409, 'G-code is being generated');
    // ค่าตั้งผิด ไม่ใช่ความผิดของโมเดล จึงไม่บันทึกเป็น failed
    if (job.layer_height_mm > printer.nozzle_mm)
      throw new HttpError(422, `layer height cannot exceed the nozzle size (${printer.nozzle_mm} mm)`);

    // ผิวไม่ปิด: PrusaSlicer ยัง slice ได้โดยไม่ฟ้อง แต่ได้เส้นน้อยผิดปกติ (ราคาถูกเกินจริง) จึงไม่ปล่อยให้คิดราคา
    if (model.validation_message?.includes('not watertight')) {
      setGcode.run('failed', null, model.validation_message, job.id);
      throw new HttpError(422, `cannot estimate this model: ${model.validation_message}`);
    }

    const rel = `gcode/${job.id}.gcode`;
    setGcode.run('generating', null, null, job.id);
    try {
      const g = await slice({
        modelPath: path.join(config.storageDir, model.storage_path),
        outPath: path.join(config.storageDir, rel),
        job, printer, material,
      });
      setGcode.run('done', rel, null, job.id);
      // slice ทีละ 1 ชิ้น แล้วคูณจำนวน
      return {
        print_time_sec: g.print_time_sec * job.quantity,
        filament_g: g.filament_g * job.quantity,
        filament_mm: g.filament_mm == null ? null : g.filament_mm * job.quantity,
      };
    } catch (err) {
      if (err instanceof SliceError) {
        setGcode.run('failed', null, err.message, job.id);
        throw new HttpError(422, `cannot estimate this model: ${err.message}`);
      }
      setGcode.run('pending', null, null, job.id);
      if (err instanceof SlicerUnavailableError) {
        console.error(`slicer unavailable: ${err.message}`);
        throw new HttpError(503, 'price calculation is temporarily unavailable');
      }
      throw err;
    }
  };

  r.post('/', authed, async (req, res) => {
    const d = parseFields(req.body, CREATE_SPEC);
    const hasOverride = d.print_time_sec !== undefined || d.filament_g !== undefined || d.filament_mm !== undefined;
    if (hasOverride) {
      if (!isStaff(req.user)) throw new HttpError(403, 'only shop/admin can supply G-code values');
      if (d.print_time_sec === undefined || d.filament_g === undefined)
        throw new HttpError(400, 'print_time_sec and filament_g are required together');
    }

    const job = db
      .prepare(
        `SELECT j.*, m.user_id AS owner_id FROM print_jobs j JOIN model_files m ON m.id = j.model_file_id WHERE j.id = ?`,
      )
      .get(d.print_job_id);
    if (!job || (job.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'estimate job not found');

    const model = db.prepare('SELECT * FROM model_files WHERE id = ?').get(job.model_file_id);
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(job.printer_id);
    const material = db.prepare('SELECT * FROM materials WHERE id = ?').get(job.material_id);
    const settings = db.prepare('SELECT * FROM shop_settings WHERE id = 1').get();
    // ร้านอาจปิดเครื่อง/วัสดุหลังลูกค้าสร้างงานไว้แล้ว
    if (!isStaff(req.user) && !(printer.is_active && material.is_active))
      throw new HttpError(422, 'printer or material is inactive');

    // ร้านส่งค่าเองได้ ไม่งั้นระบบ slice โมเดลเอง
    const override = hasOverride
      ? { print_time_sec: d.print_time_sec, filament_g: d.filament_g, filament_mm: d.filament_mm }
      : await sliceJob(job, model, printer, material);

    const q = calcQuote({ job, material, printer, settings, override });
    const cols = ['print_job_id', ...Object.keys(q)];
    const row = db
      .prepare(`INSERT INTO quotes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING *`)
      .get(job.id, ...Object.values(q));
    res.status(201).json({ item: present(row, req.user) });
  });

  r.get('/', authed, (req, res) => {
    const where = [];
    const args = [];
    if (!isStaff(req.user)) { where.push('m.user_id = ?'); args.push(req.user.id); }
    if (typeof req.query.status === 'string') { where.push('q.status = ?'); args.push(req.query.status); }
    if (typeof req.query.print_job_id === 'string') { where.push('q.print_job_id = ?'); args.push(req.query.print_job_id); }
    const rows = db
      .prepare(
        // ชื่อและเบอร์ลูกค้าส่งให้เฉพาะ shop/admin
        `SELECT q.*${isStaff(req.user) ? ', u.name AS customer_name, u.phone AS customer_phone' : ''}
         FROM quotes q JOIN print_jobs j ON j.id = q.print_job_id
         JOIN model_files m ON m.id = j.model_file_id JOIN users u ON u.id = m.user_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY q.created_at DESC`,
      )
      .all(...args);
    res.json({ items: rows.map((row) => present(row, req.user)) });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: present(load(req), req.user) }));

  // ร้าน/แอดมินปรับสถานะ (ลูกค้าเปลี่ยนสถานะเองไม่ได้)
  r.patch('/:id/status', authed, requireRole('shop', 'admin'), (req, res) => {
    const q = load(req);
    const { status } = parseFields(req.body, STATUS_SPEC);
    const row = db.prepare('UPDATE quotes SET status = ? WHERE id = ? RETURNING *').get(status, q.id);
    res.json({ item: present(row, req.user) });
  });

  // ส่งใบเสนอราคาให้ร้าน: บันทึกลง line_notifications (สถานะ pending รอตัวส่ง LINE จริง)
  r.post('/:id/send', authed, (req, res) => {
    const q = load(req);
    if (!['quoted', 'sent_to_shop'].includes(q.status)) throw new HttpError(409, `quote is already ${q.status}`);
    const d = parseFields(req.body ?? {}, SEND_SPEC, { partial: false });

    const shop = db
      .prepare(`SELECT id, line_user_id FROM users WHERE role = 'shop' AND is_active = 1 AND line_user_id IS NOT NULL ORDER BY rowid LIMIT 1`)
      .get();
    if (!shop) throw new HttpError(422, 'no shop LINE destination configured');

    const link = `${config.publicUrl}/models/${q.model_file_id}/download`;
    const expires = sqlTime(new Date(Date.now() + 7 * 86_400_000));
    const message = d.message ?? `ใบเสนอราคาใหม่ ${q.total_price} ${q.currency} (quote ${q.id})`;

    db.exec('BEGIN');
    try {
      var note = db
        .prepare(
          `INSERT INTO line_notifications (quote_id, shop_user_id, line_to, message, file_link, link_expires_at)
           VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(q.id, shop.id, shop.line_user_id, message, link, expires);
      db.prepare(`UPDATE quotes SET status = 'sent_to_shop' WHERE id = ?`).run(q.id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.status(201).json({ item: presentNote(note, req.user) });
  });

  r.delete('/:id', authed, (req, res) => {
    const q = load(req);
    if (q.owner_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    db.prepare('DELETE FROM quotes WHERE id = ?').run(q.id);
    res.status(204).end();
  });

  return r;
}

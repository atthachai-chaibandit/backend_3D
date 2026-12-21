import { Router } from 'express';
import { isStaff, parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { calcQuote } from '../pricing.js';
import { HttpError } from '../validate.js';
import { config } from '../config.js';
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

const present = ({ owner_id: _o, ...row }) => row;

// ใบเสนอราคา (quotes) + ส่งให้ร้านทาง LINE (สร้างแถวใน line_notifications)
export function quoteRoutes(db, auth) {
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

  r.post('/', authed, (req, res) => {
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
    if (!job || (job.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'print job not found');

    const model = db.prepare('SELECT * FROM model_files WHERE id = ?').get(job.model_file_id);
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(job.printer_id);
    const material = db.prepare('SELECT * FROM materials WHERE id = ?').get(job.material_id);
    const settings = db.prepare('SELECT * FROM shop_settings WHERE id = 1').get();

    let volumeCm3 = 0;
    let areaCm2 = 0;
    if (!hasOverride) {
      if (model.validation_status !== 'valid' || model.volume_cm3 == null)
        throw new HttpError(422, 'model is not validated, cannot estimate');
      volumeCm3 = model.volume_cm3;
      areaCm2 = model.area_cm2 ?? estimateArea(model);
    }

    const q = calcQuote({
      volumeCm3, areaCm2, job, material, printer, settings,
      override: hasOverride ? { print_time_sec: d.print_time_sec, filament_g: d.filament_g, filament_mm: d.filament_mm } : null,
    });
    const cols = ['print_job_id', ...Object.keys(q)];
    const row = db
      .prepare(`INSERT INTO quotes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING *`)
      .get(job.id, ...Object.values(q));
    res.status(201).json({ item: row });
  });

  r.get('/', authed, (req, res) => {
    const where = [];
    const args = [];
    if (!isStaff(req.user)) { where.push('m.user_id = ?'); args.push(req.user.id); }
    if (typeof req.query.status === 'string') { where.push('q.status = ?'); args.push(req.query.status); }
    if (typeof req.query.print_job_id === 'string') { where.push('q.print_job_id = ?'); args.push(req.query.print_job_id); }
    const rows = db
      .prepare(
        `SELECT q.* FROM quotes q JOIN print_jobs j ON j.id = q.print_job_id
         JOIN model_files m ON m.id = j.model_file_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY q.created_at DESC`,
      )
      .all(...args);
    res.json({ items: rows });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: present(load(req)) }));

  // ร้าน/แอดมินปรับสถานะ (ลูกค้าเปลี่ยนสถานะเองไม่ได้)
  r.patch('/:id/status', authed, requireRole('shop', 'admin'), (req, res) => {
    const q = load(req);
    const { status } = parseFields(req.body, STATUS_SPEC);
    const row = db.prepare('UPDATE quotes SET status = ? WHERE id = ? RETURNING *').get(status, q.id);
    res.json({ item: row });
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
    res.status(201).json({ item: note });
  });

  r.delete('/:id', authed, (req, res) => {
    const q = load(req);
    if (q.owner_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    db.prepare('DELETE FROM quotes WHERE id = ?').run(q.id);
    res.status(204).end();
  });

  return r;
}

// model_files ไม่ได้เก็บพื้นที่ผิว: ถ้าไม่มี ประมาณจากกล่องขนาดของโมเดล
function estimateArea(m) {
  const [x, y, z] = [m.size_x_mm, m.size_y_mm, m.size_z_mm];
  return (2 * (x * y + y * z + x * z)) / 100;
}

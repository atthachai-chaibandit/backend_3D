import { Router } from 'express';
import { isStaff, parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError } from '../validate.js';

const RESPONSE_SPEC = {
  shop_response: { type: 'enum', required: true, values: ['accepted', 'rejected', 'need_change'] },
  shop_note: { type: 'string', nullable: true, max: 1000 },
};

// ปลายทาง LINE และ id ของร้านเป็นข้อมูลภายใน ลูกค้าไม่ต้องเห็น
export const presentNote = ({ owner_id: _o, ...row }, user) => {
  if (isStaff(user)) return row;
  const { line_to: _t, shop_user_id: _s, ...visible } = row;
  return visible;
};

// การแจ้งร้านทาง LINE (line_notifications) และผลตอบกลับจากร้าน
export function lineNotificationRoutes(db, auth) {
  const r = Router();
  const authed = requireAuth(auth);

  const sql = `SELECT n.*, m.user_id AS owner_id FROM line_notifications n
               JOIN quotes q ON q.id = n.quote_id JOIN print_jobs j ON j.id = q.print_job_id
               JOIN model_files m ON m.id = j.model_file_id`;
  const load = (req) => {
    const row = db.prepare(`${sql} WHERE n.id = ?`).get(String(req.params.id));
    if (!row || (row.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'notification not found');
    return row;
  };

  r.get('/', authed, (req, res) => {
    const where = [];
    const args = [];
    if (!isStaff(req.user)) { where.push('m.user_id = ?'); args.push(req.user.id); }
    if (typeof req.query.status === 'string') { where.push('n.status = ?'); args.push(req.query.status); }
    const rows = db
      .prepare(`${sql} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY n.created_at DESC`)
      .all(...args);
    res.json({ items: rows.map((row) => presentNote(row, req.user)) });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: presentNote(load(req), req.user) }));

  // ร้านตอบกลับ: รับงาน / ปฏิเสธ / ขอแก้ แล้วอัปเดตสถานะใบเสนอราคาตาม
  r.put('/:id/response', authed, requireRole('shop', 'admin'), (req, res) => {
    const n = load(req);
    const d = parseFields(req.body, RESPONSE_SPEC);
    const quoteStatus = { accepted: 'confirmed', rejected: 'rejected' }[d.shop_response];

    db.exec('BEGIN');
    try {
      var row = db
        .prepare(
          `UPDATE line_notifications SET status = 'responded', shop_response = ?, shop_note = ?,
             responded_at = datetime('now') WHERE id = ? RETURNING *`,
        )
        .get(d.shop_response, d.shop_note ?? null, n.id);
      if (quoteStatus) db.prepare('UPDATE quotes SET status = ? WHERE id = ?').run(quoteStatus, n.quote_id);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json({ item: row });
  });

  return r;
}

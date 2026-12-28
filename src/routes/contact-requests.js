import { Router } from 'express';
import { isStaff, parseFields } from '../fields.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { hashToken, newToken, sqlTime } from '../tokens.js';
import { HttpError } from '../validate.js';

const SPEC = {
  print_job_id: { type: 'string', required: true, max: 64 },
  name: { type: 'string', required: true, max: 100 },
  phone: { type: 'string', required: true, max: 30 },
  line_id: { type: 'string', max: 50 },
};
const COOLDOWN_MS = 60_000;
const LINK_DAYS = 7;
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();

// ลูกค้าส่งข้อมูลติดต่อให้ร้าน เมื่อโมเดลคำนวณราคาจาก G-code ไม่ได้ (ยังไม่บันทึกลงฐานข้อมูล)
export function contactRequestRoutes(db, auth, notify) {
  const r = Router();
  // สร้างตารางเองถ้ายังไม่มี ฐานข้อมูลเดิมจึงไม่ต้อง migrate
  db.exec(`CREATE TABLE IF NOT EXISTS contact_requests (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    print_job_id  TEXT NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    phone         TEXT NOT NULL,
    line_id       TEXT,
    token_hash    TEXT NOT NULL UNIQUE,
    expires_at    TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const sentAt = new Map(); // job id -> เวลาที่ส่งล่าสุด กันกดรัว

  r.post('/', requireAuth(auth), async (req, res) => {
    const d = parseFields(req.body, SPEC);
    const job = db
      .prepare(
        `SELECT j.id, j.gcode_status, m.user_id AS owner_id, m.original_name
         FROM print_jobs j JOIN model_files m ON m.id = j.model_file_id WHERE j.id = ?`,
      )
      .get(d.print_job_id);
    if (!job || (job.owner_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'estimate job not found');
    if (job.gcode_status !== 'failed') throw new HttpError(422, 'this job does not need shop contact');
    if (Date.now() - (sentAt.get(job.id) ?? 0) < COOLDOWN_MS)
      throw new HttpError(429, 'already sent, please wait a minute');

    // ใน DB เก็บเฉพาะ hash ของ token คนที่อ่าน DB ได้จึงเปิดลิงก์ไม่ได้
    const token = newToken();
    const expires = sqlTime(new Date(Date.now() + LINK_DAYS * 86_400_000));
    const saved = db
      .prepare(
        `INSERT INTO contact_requests (print_job_id, name, phone, line_id, token_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .get(job.id, oneLine(d.name), oneLine(d.phone), d.line_id ? oneLine(d.line_id) : null, hashToken(token), expires);

    const message = [
      'มีลูกค้าต้องการให้ร้านดูโมเดล',
      `ชื่อ: ${oneLine(d.name)}`,
      `โทร: ${oneLine(d.phone)}`,
      `LINE ID: ${d.line_id ? oneLine(d.line_id) : '-'}`,
      `โมเดล: ${oneLine(job.original_name)}`,
      `ลิงก์ใช้ได้ ${LINK_DAYS} วัน:`,
      `${config.webUrl}/th/shop/shop-shared?token=${token}`,
    ].join('\n');

    sentAt.set(job.id, Date.now());
    let channel;
    try {
      channel = await notify(message);
    } catch (err) {
      sentAt.delete(job.id);
      db.prepare('DELETE FROM contact_requests WHERE id = ?').run(saved.id);
      console.error('[notify] ส่งไม่สำเร็จ:', err.message);
      throw new HttpError(502, 'cannot notify the shop, try again later');
    }
    res.status(201).json({ channel });
  });

  return r;
}

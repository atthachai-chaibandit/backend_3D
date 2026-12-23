import path from 'node:path';
import { Router } from 'express';
import { config } from '../config.js';
import { hashToken } from '../tokens.js';
import { HttpError } from '../validate.js';

// เส้นสาธารณะ (ไม่ต้องล็อกอิน) สิทธิ์เข้าถึงคือ token ในลิงก์ที่ยังไม่หมดอายุ
export function sharedRoutes(db) {
  const r = Router();

  const load = (req) => {
    const row = db
      .prepare(
        `SELECT c.name, c.phone, c.line_id, c.expires_at,
                m.original_name, m.file_ext, m.storage_path, m.size_x_mm, m.size_y_mm, m.size_z_mm,
                j.layer_height_mm, j.infill_percent, j.supports, j.quantity, j.gcode_error
         FROM contact_requests c
         JOIN print_jobs j ON j.id = c.print_job_id
         JOIN model_files m ON m.id = j.model_file_id
         WHERE c.token_hash = ? AND c.expires_at > datetime('now')`,
      )
      .get(hashToken(String(req.params.token)));
    if (!row) throw new HttpError(404, 'link is invalid or expired');
    return row;
  };

  r.get('/requests/:token', (req, res) => {
    const { storage_path: _p, ...item } = load(req);
    res.set('Cache-Control', 'no-store').json({ item: { ...item, supports: !!item.supports } });
  });

  r.get('/requests/:token/file', (req, res) => {
    const row = load(req);
    res.download(path.join(config.storageDir, row.storage_path), row.original_name);
  });

  return r;
}

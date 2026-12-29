import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { config } from '../config.js';
import { isStaff } from '../fields.js';
import { meshStats, parseObj, parseStl } from '../mesh.js';
import { requireAuth } from '../middleware/auth.js';
import { HttpError } from '../validate.js';

const EXTS = ['stl', 'obj', '3mf'];

// ไม่ส่ง storage_path ออกไปให้ client
const present = ({ storage_path: _p, ...row }) => row;

// ไฟล์โมเดล 3D (model_files)
// ลูกค้า: เห็นเฉพาะของตัวเอง | shop/admin: เห็นทั้งหมด
export function modelRoutes(db, auth) {
  const r = Router();
  const authed = requireAuth(auth);
  const byId = db.prepare('SELECT * FROM model_files WHERE id = ?');

  const load = (req) => {
    const row = byId.get(String(req.params.id));
    if (!row || (row.user_id !== req.user.id && !isStaff(req.user))) throw new HttpError(404, 'model not found');
    return row;
  };

  const used = db.prepare(
    'SELECT COUNT(*) AS files, COALESCE(SUM(file_size_bytes), 0) AS bytes FROM model_files WHERE user_id = ?',
  );
  const quota = (userId) => ({
    ...used.get(userId),
    max_files: config.maxModelsPerUser,
    max_bytes: config.maxStorageMbPerUser * 1024 * 1024,
  });
  const assertQuota = (userId, size) => {
    const q = quota(userId);
    if (q.files + 1 > q.max_files || q.bytes + size > q.max_bytes)
      throw new HttpError(409, 'upload limit reached: delete old models first');
  };

  // ต้องอยู่ก่อน /:id
  r.get('/quota', authed, (req, res) => res.json(quota(req.user.id)));

  // อัปโหลดเป็น raw binary: header x-filename = ชื่อไฟล์เดิม (มีนามสกุล .stl/.obj/.3mf)
  r.post(
    '/',
    authed,
    express.raw({ type: () => true, limit: `${config.maxUploadMb}mb` }),
    async (req, res) => {
      const rawName = req.get('x-filename');
      if (!rawName) throw new HttpError(400, 'x-filename header is required');
      let name;
      try {
        name = path.basename(decodeURIComponent(rawName)).slice(0, 255);
      } catch {
        throw new HttpError(400, 'invalid x-filename');
      }
      const ext = path.extname(name).slice(1).toLowerCase();
      if (!EXTS.includes(ext)) throw new HttpError(415, `file type must be one of: ${EXTS.join(', ')}`);
      if (!Buffer.isBuffer(req.body) || req.body.length === 0)
        throw new HttpError(400, 'send the file as raw binary body (Content-Type: application/octet-stream)');

      assertQuota(req.user.id, req.body.length);

      let status = 'pending';
      let message = null;
      let stats = null;
      try {
        if (ext === '3mf') message = '.3mf validation is not supported yet';
        else {
          stats = meshStats(ext === 'stl' ? parseStl(req.body) : parseObj(req.body));
          // ผิวไม่ปิดสนิท: ยังสร้างงานพิมพ์ได้ เพื่อให้บันทึกเป็น "ประเมินไม่ได้" ตอนคิดราคา (ดู quotes.js)
          status = 'valid';
          if (!stats.watertight) message = 'mesh is not watertight (has holes or open edges)';
        }
      } catch (err) {
        status = 'invalid';
        message = err.message;
      }

      const id = crypto.randomUUID();
      const rel = path.join('models', `${id}.${ext}`);
      await fs.mkdir(path.join(config.storageDir, 'models'), { recursive: true });
      await fs.writeFile(path.join(config.storageDir, rel), req.body);
      // ตรวจซ้ำก่อนบันทึก: อัปโหลดพร้อมกันหลายไฟล์อาจผ่านการตรวจรอบแรกทุกไฟล์
      try {
        assertQuota(req.user.id, req.body.length);
      } catch (err) {
        await fs.rm(path.join(config.storageDir, rel), { force: true });
        throw err;
      }

      const row = db
        .prepare(
          `INSERT INTO model_files (id, user_id, original_name, storage_path, file_ext, file_size_bytes, checksum_sha256,
             validation_status, validation_message, size_x_mm, size_y_mm, size_z_mm, volume_cm3, area_cm2)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .get(
          id, req.user.id, name, rel, ext, req.body.length,
          crypto.createHash('sha256').update(req.body).digest('hex'),
          status, message, stats?.size_x_mm ?? null, stats?.size_y_mm ?? null, stats?.size_z_mm ?? null,
          stats?.volume_cm3 ?? null, stats?.area_cm2 ?? null,
        );
      res.status(201).json({ item: present(row) });
    },
  );

  r.get('/', authed, (req, res) => {
    const rows = isStaff(req.user)
      ? db.prepare('SELECT * FROM model_files ORDER BY created_at DESC').all()
      : db.prepare('SELECT * FROM model_files WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    res.json({ items: rows.map(present) });
  });

  r.get('/:id', authed, (req, res) => res.json({ item: present(load(req)) }));

  // ดาวน์โหลดไฟล์ต้นฉบับ (ร้านใช้ผ่านลิงก์ที่ส่งทาง LINE)
  r.get('/:id/download', authed, async (req, res) => {
    const row = load(req);
    if (isStaff(req.user))
      db.prepare(
        `UPDATE line_notifications SET status = 'downloaded', downloaded_at = datetime('now')
         WHERE status IN ('pending', 'sent') AND quote_id IN (
           SELECT q.id FROM quotes q JOIN print_jobs j ON j.id = q.print_job_id WHERE j.model_file_id = ?)`,
      ).run(row.id);
    res.download(path.join(config.storageDir, row.storage_path), row.original_name);
  });

  r.delete('/:id', authed, async (req, res) => {
    const row = load(req);
    if (row.user_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    db.prepare('DELETE FROM model_files WHERE id = ?').run(row.id);
    await fs.rm(path.join(config.storageDir, row.storage_path), { force: true });
    res.status(204).end();
  });

  return r;
}

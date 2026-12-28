import { Router } from 'express';
import { transaction } from '../db.js';
import { parseFields } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { HttpError } from '../validate.js';

const UPDATE_SPEC = {
  role: { type: 'enum', values: ['customer', 'shop', 'admin'] },
  is_active: { type: 'boolean' },
};

// ส่งเฉพาะคอลัมน์ที่หน้า admin ใช้ ห้ามมี password_hash
const COLUMNS = 'id, name, email, phone, line_id, role, is_active, last_login_at';
const present = (row) => ({ ...row, is_active: !!row.is_active });

// จัดการผู้ใช้ (admin เท่านั้น)
export function userRoutes(db, auth) {
  const r = Router();
  const admin = [requireAuth(auth), requireRole('admin')];

  r.get('/', admin, (_req, res) => {
    const rows = db.prepare(`SELECT ${COLUMNS} FROM users ORDER BY rowid DESC`).all();
    res.json({ items: rows.map(present) });
  });

  r.patch('/:id', admin, (req, res) => {
    // กันแอดมินลดสิทธิ์หรือระงับตัวเองจนไม่เหลือใครเข้าได้
    if (req.params.id === req.user.id) throw new HttpError(403, 'you cannot change your own account');
    const d = parseFields(req.body, UPDATE_SPEC, { partial: true });
    const cols = Object.keys(d);
    if (!cols.length) throw new HttpError(400, 'role or is_active is required');

    const row = transaction(db, () => {
      const updated = db
        .prepare(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? RETURNING ${COLUMNS}`)
        .get(...Object.values(d), req.params.id);
      // ระงับบัญชีแล้วยกเลิก session ทั้งหมด เปิดใหม่ต้องล็อกอินใหม่
      if (updated && !updated.is_active) {
        for (const table of ['access_tokens', 'refresh_tokens'])
          db.prepare(`UPDATE ${table} SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL`).run(updated.id);
      }
      return updated;
    });
    if (!row) throw new HttpError(404, 'user not found');
    res.json({ item: present(row) });
  });

  return r;
}

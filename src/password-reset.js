import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { transaction } from './db.js';
import { hashToken, newToken, sqlTime } from './tokens.js';
import { HttpError } from './validate.js';

export const OTP_TTL_MIN = 10;
export const RESEND_SEC = 60;
const MAX_ATTEMPTS = 5; // เดา OTP ผิดได้กี่ครั้งต่อรหัส
const MAX_PER_HOUR = 5; // ขอรหัสได้กี่ครั้งต่อชั่วโมง

export function createPasswordReset(db, sendMail) {
  db.exec(`CREATE TABLE IF NOT EXISTS password_resets (
    id          INTEGER PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    otp_hash    TEXT NOT NULL,
    token_hash  TEXT UNIQUE,
    attempts    INTEGER NOT NULL DEFAULT 0,
    expires_at  TEXT NOT NULL,
    used_at     TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const q = {
    user: db.prepare('SELECT * FROM users WHERE email = ? AND is_active = 1'),
    recent: db.prepare(
      `SELECT COUNT(*) AS hour, COUNT(CASE WHEN created_at > datetime('now', ?) THEN 1 END) AS cooling
       FROM password_resets WHERE user_id = ? AND created_at > datetime('now', '-1 hour')`,
    ),
    closeAll: db.prepare("UPDATE password_resets SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL"),
    insert: db.prepare('INSERT INTO password_resets (user_id, otp_hash, expires_at) VALUES (?, ?, ?)'),
    active: db.prepare(
      `SELECT * FROM password_resets WHERE user_id = ? AND used_at IS NULL AND token_hash IS NULL
       AND expires_at > datetime('now') ORDER BY id DESC LIMIT 1`,
    ),
    fail: db.prepare('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?'),
    verified: db.prepare('UPDATE password_resets SET token_hash = ?, expires_at = ? WHERE id = ?'),
    byToken: db.prepare(
      "SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')",
    ),
    setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
    revokeAccess: db.prepare(
      "UPDATE access_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
    ),
    revokeRefresh: db.prepare(
      "UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
    ),
  };

  const expiry = () => sqlTime(new Date(Date.now() + OTP_TTL_MIN * 60_000));
  const hashOtp = (userId, otp) => hashToken(`${userId}:${otp}`);
  const badCode = () => new HttpError(422, 'invalid or expired code');

  return {
    // ตอบเหมือนกันทุกกรณี คนนอกจะได้ไม่รู้ว่าอีเมลไหนมีบัญชี
    request(email) {
      if (!config.smtp && process.env.NODE_ENV === 'production')
        throw new HttpError(503, 'email is not configured');

      const user = q.user.get(email);
      if (user) {
        const { hour, cooling } = q.recent.get(`-${RESEND_SEC} seconds`, user.id);
        if (!cooling && hour < MAX_PER_HOUR) {
          const otp = String(crypto.randomInt(1_000_000)).padStart(6, '0');
          transaction(db, () => {
            q.closeAll.run(user.id); // ใช้ได้เฉพาะรหัสล่าสุด
            q.insert.run(user.id, hashOtp(user.id, otp), expiry());
          });
          // ไม่รอให้ส่งเสร็จ เวลาตอบจะได้ไม่บอกว่ามีบัญชีหรือไม่
          Promise.resolve()
            .then(() => sendMail(user.email, otp, OTP_TTL_MIN))
            .catch((err) => console.error(`[mail] send failed: ${err.message}`));
        }
      }
      return { expires_in: OTP_TTL_MIN * 60, resend_in: RESEND_SEC };
    },

    verify(email, otp) {
      const user = q.user.get(email);
      const row = user && q.active.get(user.id);
      if (!row || row.attempts >= MAX_ATTEMPTS) throw badCode();
      if (row.otp_hash !== hashOtp(user.id, otp)) {
        q.fail.run(row.id);
        throw badCode();
      }
      const token = newToken();
      q.verified.run(hashToken(token), expiry(), row.id);
      return { reset_token: token, expires_in: OTP_TTL_MIN * 60 };
    },

    async reset(token, password) {
      const invalid = () => new HttpError(422, 'reset session is invalid or expired');
      if (!q.byToken.get(hashToken(token))) throw invalid();
      const hash = await bcrypt.hash(password, 12);
      transaction(db, () => {
        const row = q.byToken.get(hashToken(token)); // ตรวจซ้ำ กันใช้ token เดียวกันพร้อมกัน
        if (!row) throw invalid();
        q.setPassword.run(hash, row.user_id);
        q.closeAll.run(row.user_id);
        q.revokeAccess.run(row.user_id);
        q.revokeRefresh.run(row.user_id);
      });
    },
  };
}

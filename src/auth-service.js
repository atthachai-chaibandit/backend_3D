import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { transaction } from './db.js';
import { hashToken, newToken, sqlTime } from './tokens.js';
import { HttpError } from './validate.js';

const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  phone: u.phone,
  line_id: u.line_id,
  email: u.email,
  role: u.role,
});

export function createAuthService(db) {
  // ฐานข้อมูลเดิมยังไม่มีคอลัมน์นี้ จึงเพิ่มให้ครั้งเดียว และถือว่า user เก่าเคยล็อกอินแล้ว
  const hasLastLogin = db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'last_login_at');
  if (!hasLastLogin) {
    transaction(db, () => {
      db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT; UPDATE users SET last_login_at = datetime('now');");
    });
  }

  const q = {
    touchLogin: db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?"),
    userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare(
      'INSERT INTO users (name, phone, line_id, email, password_hash) VALUES (?, ?, ?, ?, ?) RETURNING *',
    ),
    insertAccess: db.prepare(
      'INSERT INTO access_tokens (user_id, token_hash, user_agent, ip_address, expires_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
    ),
    insertRefresh: db.prepare(
      'INSERT INTO refresh_tokens (user_id, access_token_id, token_hash, user_agent, ip_address, expires_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    ),
    accessByHash: db.prepare(
      `SELECT u.* FROM access_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > datetime('now') AND u.is_active = 1`,
    ),
    refreshByHash: db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?'),
    revokeRefresh: db.prepare(
      "UPDATE refresh_tokens SET revoked_at = datetime('now'), replaced_by_id = ? WHERE id = ? AND revoked_at IS NULL",
    ),
    revokeAccess: db.prepare(
      "UPDATE access_tokens SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL",
    ),
    revokeAllAccess: db.prepare(
      "UPDATE access_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
    ),
    revokeAllRefresh: db.prepare(
      "UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
    ),
    accessIdByHash: db.prepare('SELECT id FROM access_tokens WHERE token_hash = ?'),
  };

  // ออก access + refresh token ใหม่ (ต้องเรียกใน transaction)
  function issueTokens(userId, meta) {
    const access = newToken();
    const refresh = newToken();
    const now = Date.now();
    const accessExp = new Date(now + config.accessTtlMin * 60_000);
    const refreshExp = new Date(now + config.refreshTtlMin * 60_000);

    const { id: accessId } = q.insertAccess.get(
      userId, hashToken(access), meta.userAgent, meta.ip, sqlTime(accessExp),
    );
    const { id: refreshId } = q.insertRefresh.get(
      userId, accessId, hashToken(refresh), meta.userAgent, meta.ip, sqlTime(refreshExp),
    );
    return {
      refreshId,
      tokens: {
        token_type: 'Bearer',
        access_token: access,
        access_expires_at: accessExp.toISOString(),
        refresh_token: refresh,
        refresh_expires_at: refreshExp.toISOString(),
      },
    };
  }

  return {
    async register({ name, email, phone, lineId, password }, meta) {
      const hash = await bcrypt.hash(password, 12);
      try {
        return transaction(db, () => {
          const user = q.insertUser.get(name, phone, lineId, email, hash);
          return { user: publicUser(user), ...issueTokens(user.id, meta).tokens };
        });
      } catch (err) {
        if (String(err.message).includes('UNIQUE'))
          throw new HttpError(409, 'email or phone already registered');
        throw err;
      }
    },

    async login(email, password, meta) {
      const user = q.userByEmail.get(String(email ?? '').trim().toLowerCase());
      // เทียบ hash เสมอ แม้ไม่พบ user เพื่อไม่ให้เดา email จากเวลาตอบ
      const ok = await bcrypt.compare(
        String(password ?? ''),
        user?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinva',
      );
      if (!user || !ok || !user.is_active) {
        const reason = !user ? 'email not found' : !ok ? 'wrong password' : 'account disabled';
        if (!process.env.NODE_TEST_CONTEXT) console.warn(`[login] failed: ${reason} (email=${String(email ?? '').trim().toLowerCase()})`);
        throw new HttpError(401, 'invalid email or password');
      }
      if (!process.env.NODE_TEST_CONTEXT) console.log(`[login] ok: ${user.email}`);
      return transaction(db, () => {
        const firstLogin = user.last_login_at === null; // ค่าก่อนอัปเดต
        q.touchLogin.run(user.id);
        return { user: publicUser(user), first_login: firstLogin, ...issueTokens(user.id, meta).tokens };
      });
    },

    updateProfile(userId, fields) {
      // ชื่อคอลัมน์มาจาก parseProfile ซึ่งรับเฉพาะ name, phone, line_id
      const cols = Object.keys(fields);
      try {
        const user = db
          .prepare(`UPDATE users SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? RETURNING *`)
          .get(...Object.values(fields), userId);
        return publicUser(user);
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) throw new HttpError(409, 'phone already registered');
        throw err;
      }
    },

    // เปลี่ยนแล้วออกจากระบบทุกเครื่อง แล้วออก token ชุดใหม่ให้เครื่องที่สั่งเปลี่ยน
    async changePassword(userId, current, next, meta) {
      const user = q.userById.get(userId);
      // ใช้ 422 ไม่ใช่ 401 หน้าเว็บจะได้ไม่เข้าใจว่า token หมดอายุ
      if (!(await bcrypt.compare(current, user.password_hash)))
        throw new HttpError(422, 'current password is incorrect');
      const hash = await bcrypt.hash(next, 12);
      return transaction(db, () => {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
        q.revokeAllAccess.run(userId);
        q.revokeAllRefresh.run(userId);
        return issueTokens(userId, meta).tokens;
      });
    },

    // rotation: refresh token ใช้ได้ครั้งเดียว
    refresh(refreshToken, meta) {
      const row = q.refreshByHash.get(hashToken(String(refreshToken ?? '')));
      if (!row) throw new HttpError(401, 'invalid refresh token');

      if (row.revoked_at) {
        // ถูกนำกลับมาใช้ซ้ำ => สงสัยว่าหลุด ยกเลิกทุก session ของ user
        transaction(db, () => {
          q.revokeAllAccess.run(row.user_id);
          q.revokeAllRefresh.run(row.user_id);
        });
        throw new HttpError(401, 'refresh token reuse detected, please login again');
      }
      if (new Date(row.expires_at.replace(' ', 'T') + 'Z') <= new Date())
        throw new HttpError(401, 'refresh token expired');

      const user = q.userById.get(row.user_id);
      if (!user?.is_active) throw new HttpError(401, 'account disabled');

      return transaction(db, () => {
        const next = issueTokens(row.user_id, meta);
        q.revokeRefresh.run(next.refreshId, row.id);
        if (row.access_token_id) q.revokeAccess.run(row.access_token_id);
        return next.tokens;
      });
    },

    logout(accessToken, refreshToken) {
      transaction(db, () => {
        const a = q.accessIdByHash.get(hashToken(accessToken));
        if (a) q.revokeAccess.run(a.id);
        if (refreshToken) {
          const r = q.refreshByHash.get(hashToken(String(refreshToken)));
          if (r) q.revokeRefresh.run(null, r.id);
        }
      });
    },

    authenticate(accessToken) {
      return q.accessByHash.get(hashToken(accessToken)) ?? null;
    },

    publicUser,
  };
}

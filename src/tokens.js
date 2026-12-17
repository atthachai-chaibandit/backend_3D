import crypto from 'node:crypto';

// token ดิบส่งให้ client, ใน DB เก็บเฉพาะ SHA-256 hash
export function newToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// รูปแบบเดียวกับ datetime('now') ของ SQLite (UTC) เพื่อเปรียบเทียบใน SQL ได้
export function sqlTime(date) {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

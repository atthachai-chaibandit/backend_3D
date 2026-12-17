export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseRegister(body = {}) {
  const name = String(body.name ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  const phone = String(body.phone ?? '').replace(/[\s-]/g, '');
  const lineId = String(body.line_id ?? '').trim() || null;
  const password = String(body.password ?? '');

  if (!name || name.length > 150) throw new HttpError(400, 'name is required (max 150 chars)');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid email');
  if (!/^\+?\d{9,15}$/.test(phone)) throw new HttpError(400, 'invalid phone');
  if (lineId && lineId.length > 100) throw new HttpError(400, 'line_id too long');
  if (password.length < 8 || password.length > 72)
    throw new HttpError(400, 'password must be 8-72 characters');

  return { name, email, phone, lineId, password };
}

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

// แก้โปรไฟล์: ส่งเฉพาะฟิลด์ที่จะแก้ กติกาเดียวกับตอนสมัคร (อีเมลและ role แก้ไม่ได้)
export function parseProfile(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new HttpError(400, 'body must be a JSON object');
  const unknown = Object.keys(body).filter((k) => !['name', 'phone', 'line_id'].includes(k));
  if (unknown.length) throw new HttpError(400, `unknown field: ${unknown.join(', ')}`);

  const out = {};
  if (body.name !== undefined) {
    out.name = String(body.name ?? '').trim();
    if (!out.name || out.name.length > 150) throw new HttpError(400, 'name is required (max 150 chars)');
  }
  if (body.phone !== undefined) {
    out.phone = String(body.phone ?? '').replace(/[\s-]/g, '');
    if (!/^\+?\d{9,15}$/.test(out.phone)) throw new HttpError(400, 'invalid phone');
  }
  if (body.line_id !== undefined) {
    out.line_id = String(body.line_id ?? '').trim() || null;
    if (out.line_id && out.line_id.length > 100) throw new HttpError(400, 'line_id too long');
  }
  if (!Object.keys(out).length) throw new HttpError(400, 'no fields to update');
  return out;
}

export function parsePasswordChange(body = {}) {
  const current = String(body.current_password ?? '');
  const next = String(body.new_password ?? '');
  if (!current) throw new HttpError(400, 'current_password is required');
  if (next.length < 8 || next.length > 72) throw new HttpError(400, 'password must be 8-72 characters');
  if (next === current) throw new HttpError(400, 'new password must be different');
  return { current, next };
}

export function parseEmail(body) {
  const email = String(body?.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid email');
  return email;
}

export function parseOtp(body) {
  const email = parseEmail(body);
  const otp = String(body?.otp ?? '').trim();
  if (!/^\d{6}$/.test(otp)) throw new HttpError(400, 'otp must be 6 digits');
  return { email, otp };
}

export function parsePasswordReset(body) {
  const token = String(body?.reset_token ?? '');
  const password = String(body?.new_password ?? '');
  if (!token) throw new HttpError(400, 'reset_token is required');
  if (password.length < 8 || password.length > 72) throw new HttpError(400, 'password must be 8-72 characters');
  return { token, password };
}

// ชื่อฟิลด์ -> [min, max] ของ shop_settings
const SETTING_RANGES = {
  electricity_per_kwh: [0, 1000],
  failure_rate_pct: [0, 100],
  labor_fee_per_job: [0, 1_000_000],
  margin_pct: [0, 1000],
  vat_pct: [0, 100],
};

// รับเฉพาะฟิลด์ที่ส่งมา (partial update) คืน object ที่ผ่านการตรวจแล้ว
export function parseSettings(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new HttpError(400, 'body must be a JSON object');

  const out = {};
  for (const [key, [min, max]] of Object.entries(SETTING_RANGES)) {
    if (body[key] === undefined) continue;
    const v = body[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
      throw new HttpError(400, `${key} must be a number between ${min} and ${max}`);
    out[key] = v;
  }
  if (body.currency !== undefined) {
    const c = String(body.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw new HttpError(400, 'currency must be a 3-letter code');
    out.currency = c;
  }
  const unknown = Object.keys(body).filter((k) => !(k in SETTING_RANGES) && k !== 'currency');
  if (unknown.length) throw new HttpError(400, `unknown field: ${unknown.join(', ')}`);
  if (!Object.keys(out).length) throw new HttpError(400, 'no fields to update');
  return out;
}

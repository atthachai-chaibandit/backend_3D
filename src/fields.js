import { HttpError } from './validate.js';

// spec: { ชื่อฟิลด์: { type: 'string'|'number'|'int'|'boolean'|'enum', required, nullable, min, max, gt, values } }
// partial = true -> ส่งมาเฉพาะฟิลด์ที่ต้องการแก้ (PUT/PATCH)
export function parseFields(body, spec, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new HttpError(400, 'body must be a JSON object');

  const out = {};
  for (const [key, rule] of Object.entries(spec)) {
    const v = body[key];
    if (v === undefined) {
      if (!partial && rule.required) throw new HttpError(400, `${key} is required`);
      continue;
    }
    if (v === null && rule.nullable) {
      out[key] = null;
      continue;
    }
    const bad = (msg) => new HttpError(400, `${key} ${msg}`);
    switch (rule.type) {
      case 'string': {
        if (typeof v !== 'string') throw bad('must be a string');
        const t = v.trim();
        if (!t) throw bad('must not be empty');
        if (t.length > (rule.max ?? 255)) throw bad(`is too long (max ${rule.max ?? 255})`);
        out[key] = t;
        break;
      }
      case 'number':
      case 'int': {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw bad('must be a number');
        if (rule.type === 'int' && !Number.isInteger(v)) throw bad('must be an integer');
        if (rule.min !== undefined && v < rule.min) throw bad(`must be >= ${rule.min}`);
        if (rule.gt !== undefined && v <= rule.gt) throw bad(`must be > ${rule.gt}`);
        if (rule.max !== undefined && v > rule.max) throw bad(`must be <= ${rule.max}`);
        out[key] = v;
        break;
      }
      case 'boolean':
        if (typeof v !== 'boolean') throw bad('must be true or false');
        out[key] = v ? 1 : 0;
        break;
      case 'enum':
        if (!rule.values.includes(v)) throw bad(`must be one of: ${rule.values.join(', ')}`);
        out[key] = v;
        break;
      default:
        throw new Error(`unknown rule type ${rule.type}`);
    }
  }
  const unknown = Object.keys(body).filter((k) => !(k in spec));
  if (unknown.length) throw new HttpError(400, `unknown field: ${unknown.join(', ')}`);
  if (partial && !Object.keys(out).length) throw new HttpError(400, 'no fields to update');
  return out;
}

export function intParam(value, name = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, `invalid ${name}`);
  return n;
}

export const isStaff = (user) => user.role === 'shop' || user.role === 'admin';

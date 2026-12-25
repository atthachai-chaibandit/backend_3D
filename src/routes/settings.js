import { Router } from 'express';
import { isStaff } from '../fields.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { parseSettings } from '../validate.js';

// ค่าตั้งค่าราคาของร้าน (shop_settings มีแถวเดียว id = 1)
export function settingsRoutes(db, auth) {
  const r = Router();
  const get = db.prepare('SELECT * FROM shop_settings WHERE id = 1');

  const read = () => {
    const { id: _id, ...settings } = get.get();
    return settings;
  };

  // ลูกค้าไม่เห็นกำไรและเปอร์เซ็นต์เผื่อพิมพ์พลาดของร้าน
  r.get('/', requireAuth(auth), (req, res) => {
    const settings = read();
    if (!isStaff(req.user)) {
      delete settings.margin_pct;
      delete settings.failure_rate_pct;
    }
    res.json({ settings });
  });

  r.put('/', requireAuth(auth), requireRole('shop', 'admin'), (req, res) => {
    const changes = parseSettings(req.body);
    const cols = Object.keys(changes);
    db.prepare(`UPDATE shop_settings SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = 1`)
      .run(...Object.values(changes));
    res.json({ settings: read() });
  });

  return r;
}

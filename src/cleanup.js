// ใบเสนอราคาหมดอายุ: เปลี่ยนสถานะเป็น expired แล้วลบไฟล์ G-code ที่ไม่ต้องใช้แล้ว
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { sqlTime } from './tokens.js';

export async function cleanupExpired(db, { ttlDays = config.quoteTtlDays, now = Date.now() } = {}) {
  const cutoffMs = now - ttlDays * 86_400_000;
  const cutoff = sqlTime(new Date(cutoffMs));

  const expired = db
    .prepare(`UPDATE quotes SET status = 'expired' WHERE status IN ('quoted', 'sent_to_shop') AND created_at < ?`)
    .run(cutoff).changes;

  // ยังต้องเก็บ: กำลังสร้างอยู่ / ลูกค้ายืนยันสั่งแล้ว / มีใบเสนอราคาที่ยังไม่หมดอายุ
  const inUse = db.prepare(
    `SELECT 1 FROM print_jobs j WHERE j.id = ? AND (j.gcode_status = 'generating' OR EXISTS(
       SELECT 1 FROM quotes q WHERE q.print_job_id = j.id AND (q.status = 'confirmed' OR q.created_at >= ?)))`,
  );
  const forget = db.prepare('UPDATE print_jobs SET gcode_path = NULL WHERE id = ?');

  const dir = path.join(config.storageDir, 'gcode');
  const names = await fs.readdir(dir).catch((err) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });

  let removed = 0;
  for (const name of names) {
    if (!name.endsWith('.gcode')) continue;
    const id = name.slice(0, -'.gcode'.length);
    if (inUse.get(id, cutoff)) continue;
    const file = path.join(dir, name);
    // ไฟล์ใหม่กว่ากำหนดยังไม่ลบ (รวมไฟล์ค้างของงานที่ถูกลบไปแล้ว)
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.mtimeMs >= cutoffMs) continue;
    await fs.rm(file, { force: true });
    forget.run(id);
    removed++;
  }
  return { expired, removed };
}

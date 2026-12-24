import { createApp } from './app.js';
import { cleanupExpired } from './cleanup.js';
import { config } from './config.js';
import { openDb } from './db.js';

const db = openDb();
const app = createApp(db);

app.listen(config.port, (err) => {
  if (err) {
    console.error(`Cannot listen on port ${config.port}: ${err.message}`);
    process.exit(1);
  }
  console.log(`API_3D listening on http://localhost:${config.port}`);
  console.log(`database: ${config.dbPath}`);

  // ทำหลังจองพอร์ตได้แล้วเท่านั้น จะได้ไม่ไปแก้งานของเซิร์ฟเวอร์ตัวที่ยังรันอยู่
  // งานที่ค้าง generating จากการปิดเซิร์ฟเวอร์กลางคัน (หรือระหว่างรอคิว) ให้คำนวณใหม่ได้
  db.prepare("UPDATE print_jobs SET gcode_status = 'pending' WHERE gcode_status = 'generating'").run();

  // ล้างของหมดอายุตอนเปิด แล้วทุก 1 ชั่วโมง
  const cleanup = () =>
    cleanupExpired(db)
      .then(({ expired, removed }) => {
        if (expired || removed) console.log(`cleanup: ${expired} quotes expired, ${removed} G-code files removed`);
      })
      .catch((err) => console.error(`cleanup failed: ${err.message}`));
  cleanup();
  setInterval(cleanup, 3_600_000).unref();
});

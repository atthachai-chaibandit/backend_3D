import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPriceable, parseDuration, parseGcodeFile, parseGcodeText } from '../src/gcode.js';

const sample = (name) => new URL(`../samples/${name}`, import.meta.url);

test('parseDuration: รูปแบบเวลาของ slicer', () => {
  assert.equal(parseDuration('19m 23s'), 1163);
  assert.equal(parseDuration('1d 2h 3m 4s'), 86400 + 7200 + 180 + 4);
  assert.equal(parseDuration('45s'), 45);
  assert.equal(parseDuration('abc'), null);
});

test('PrusaSlicer 2.9.8: อ่านค่าจากบรรทัดสรุป และตรวจย้อนด้วยค่า E', async () => {
  const r = await parseGcodeFile(sample('cube-20mm.gcode'));
  assert.match(r.slicer, /PrusaSlicer 2\.9\.8/);
  assert.equal(r.print_time_sec, 19 * 60 + 23);
  assert.equal(r.filament_mm, 1506.53);
  assert.equal(r.filament_g, 4.49);
  assert.deepEqual(r.sources, { time: 'summary', filament_mm: 'summary', filament_g: 'summary' });
  // ความยาวที่คำนวณเองจากค่า E ต้องใกล้ค่าที่ slicer สรุป (ไม่นับการดึงกลับ/ดันคืน)
  assert.ok(Math.abs(r.computed_filament_mm - 1506.53) / 1506.53 < 0.005, `computed=${r.computed_filament_mm}`);
  assert.deepEqual(r.warnings, []);
  assertPriceable(r);
});

test('ไฟล์ไม่มีบรรทัดสรุป: คำนวณความยาวเส้นเอง แต่ไม่เดาเวลา', async () => {
  const r = await parseGcodeFile(sample('tiny.gcode'));
  assert.equal(r.filament_mm, 2.68); // E ไต่ถึง 2.68 การดึงกลับ 0.8 ท้ายไฟล์ไม่นับ
  assert.equal(r.print_time_sec, null);
  assert.equal(r.filament_g, null); // ไม่รู้ความหนาแน่น/เส้นผ่านศูนย์กลาง
  const withMat = parseGcodeText(
    ['M82', 'G92 E0', 'G1 X10 E2.68'].join('\n'),
    { density: 1.24, diameter: 1.75 },
  );
  assert.equal(withMat.filament_g, 0.01); // 6.446 mm3 x 1.24 / 1000 = 0.008 g ปัดเป็น 2 ตำแหน่ง
  assert.throws(() => assertPriceable(r), /print time/);
});

test('โหมด E รายคำสั่ง (M83) และการดึงกลับ/ดันคืนไม่นับซ้ำ', () => {
  const r = parseGcodeText(
    ['M83', 'G1 X1 E1', 'G1 E-0.8', 'G1 E0.8', 'G1 X2 E1', 'G1 E-0.8'].join('\n'),
    { density: 1.24, diameter: 1.75 },
  );
  assert.equal(r.filament_mm, 2);
});

test('ข้อความมั่ว: ไม่ throw แต่ไม่มีค่าที่ใช้ตีราคาได้', () => {
  const r = parseGcodeText('hello\nworld\n; filament used [mm] = abc\n');
  assert.equal(r.print_time_sec, null);
  assert.equal(r.filament_g, null);
  assert.throws(() => assertPriceable(r));
});

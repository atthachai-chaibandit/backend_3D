// สั่ง PrusaSlicer (โหมดบรรทัดคำสั่ง ไม่เปิดหน้าจอ) ให้สร้าง G-code จากไฟล์โมเดล แล้วอ่านเวลา/น้ำหนัก
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { assertPriceable, parseGcodeFile } from './gcode.js';

// slice ไม่ได้เพราะตัวโมเดล -> งานเป็น failed
export class SliceError extends Error {}
// slice ไม่ได้เพราะระบบเอง (ไม่พบโปรแกรม / โปรไฟล์ผิด) -> ไม่โทษโมเดล
export class SlicerUnavailableError extends Error {}

// ค่าไหนมาจากไหน แล้วกลายเป็นตัวเลือกอะไรของ PrusaSlicer
export function buildSlicerArgs({ modelPath, outPath, job, printer, material, profile }) {
  const x = printer.build_x_mm;
  const y = printer.build_y_mm;
  const args = [
    '--export-gcode',
    // ---- จาก printers (เครื่องที่ลูกค้าเลือก) ----
    '--nozzle-diameter', String(printer.nozzle_mm),
    '--bed-shape', `0x0,${x}x0,${x}x${y},0x${y}`,
    '--max-print-height', String(printer.build_z_mm),
    '--center', `${x / 2},${y / 2}`,
    // ---- จาก materials (วัสดุที่ลูกค้าเลือก) ----
    '--filament-diameter', String(material.diameter_mm),
    '--filament-density', String(material.density_g_cm3),
    // ---- จากฟอร์มตั้งค่าการพิมพ์ (print_jobs) ----
    '--layer-height', String(job.layer_height_mm),
    '--fill-density', `${job.infill_percent}%`,
    '--perimeters', String(job.wall_count ?? 3),
    '--top-solid-layers', String(job.shell_layers ?? 3),
    '--bottom-solid-layers', String(job.shell_layers ?? 3),
  ];
  // infill 100% ใช้ลายเริ่มต้นไม่ได้ ต้องเป็นเส้นตรง
  if (job.infill_percent >= 100) args.push('--fill-pattern', 'rectilinear');
  if (job.supports) args.push('--support-material', '--support-material-auto');
  // โปรไฟล์ของร้าน (.ini) ถ้ามี: โหลดก่อน แล้วตัวเลือกด้านบนทับค่าในไฟล์
  if (profile) args.unshift('--load', profile);
  args.push('--output', outPath, modelPath);
  return args;
}

const run = (exe, args, timeout) =>
  new Promise((resolve) => {
    execFile(exe, args, { timeout, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) =>
      resolve({ error, output: `${stderr}\n${stdout}` }),
    );
  });

// ข้อความจาก slicer บรรทัดท้ายๆ โดยตัด path ในเครื่อง server ออก
const reason = (output) =>
  output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\d+ => /.test(l))
    .map((l) => l.replace(/\[[^\]]*\]\s*/g, '')) // ตัดเวลา/รหัส thread/ระดับ log
    .slice(-2)
    .join(' ')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<file>')
    .slice(0, 300);

export async function sliceModel({ modelPath, outPath, job, printer, material }) {
  if (config.slicerProfile)
    await fs.access(config.slicerProfile).catch(() => {
      throw new SlicerUnavailableError('slicer profile file not found');
    });
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.rm(outPath, { force: true });

  const args = buildSlicerArgs({ modelPath, outPath, job, printer, material, profile: config.slicerProfile });
  const { error, output } = await run(config.slicerPath, args, config.slicerTimeoutSec * 1000);

  if (error?.code === 'ENOENT' || error?.code === 'EACCES') throw new SlicerUnavailableError('PrusaSlicer not found');
  if (/unknown option|invalid configuration/i.test(output)) throw new SlicerUnavailableError(reason(output));
  if (error?.killed) throw new SliceError('slicing took too long (model too complex)');

  // ไม่เชื่อแค่ exit code: ต้องมีไฟล์ และอ่านเวลา/น้ำหนักได้จริง
  try {
    return assertPriceable(await parseGcodeFile(outPath));
  } catch {
    await fs.rm(outPath, { force: true });
    throw new SliceError(reason(output) || 'the model could not be sliced');
  }
}

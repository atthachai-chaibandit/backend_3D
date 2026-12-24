import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { buildSlicerArgs, sliceModel } from '../src/slicer.js';

const printer = { build_x_mm: 256, build_y_mm: 256, build_z_mm: 256, nozzle_mm: 0.4 };
const material = { diameter_mm: 1.75, density_g_cm3: 1.24 };
const job = { layer_height_mm: 0.2, infill_percent: 20, supports: 0 };
const cube = fileURLToPath(new URL('../samples/cube-20mm.stl', import.meta.url));

test('buildSlicerArgs: ค่าจากเครื่อง วัสดุ และฟอร์ม', () => {
  const a = buildSlicerArgs({ modelPath: 'm.stl', outPath: 'o.gcode', job: { ...job, infill_percent: 100, supports: 1 }, printer, material });
  const after = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(after('--center'), '128,128');
  assert.equal(after('--fill-density'), '100%');
  assert.equal(after('--fill-pattern'), 'rectilinear');
  assert.equal(after('--perimeters'), '3'); // ไม่ส่งมา = ค่าเริ่มต้น
  const b = buildSlicerArgs({ modelPath: 'm.stl', outPath: 'o.gcode', job: { ...job, wall_count: 5, shell_layers: 7 }, printer, material });
  assert.equal(b[b.indexOf('--perimeters') + 1], '5');
  assert.equal(b[b.indexOf('--top-solid-layers') + 1], '7');
  assert.equal(b[b.indexOf('--bottom-solid-layers') + 1], '7');
  assert.ok(a.includes('--support-material'));
  assert.equal(a.at(-1), 'm.stl');
});

test('PrusaSlicer จริง', { skip: !fs.existsSync(config.slicerPath) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slice-'));
  const slice = (over) => sliceModel({ modelPath: cube, outPath: path.join(dir, 'o.gcode'), job: { ...job, ...over }, printer, material });
  try {
    const base = await slice({});
    assert.ok(Math.abs(base.filament_g - 4.49) < 0.1, `g=${base.filament_g}`);
    assert.ok((await slice({ layer_height_mm: 0.1 })).print_time_sec > base.print_time_sec);
    assert.ok((await slice({ infill_percent: 0 })).filament_g < base.filament_g);
    assert.ok((await slice({ infill_percent: 100 })).filament_g > base.filament_g);
    assert.ok((await slice({ wall_count: 1 })).filament_g < base.filament_g);
    assert.ok((await slice({ wall_count: 6 })).filament_g > base.filament_g);
    assert.ok((await slice({ shell_layers: 8 })).filament_g > base.filament_g);
    await assert.rejects(sliceModel({ modelPath: path.join(dir, 'none.stl'), outPath: path.join(dir, 'x.gcode'), job, printer, material }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

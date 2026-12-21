// สร้างไฟล์ STL ตัวอย่างที่เมชปิดสนิท: node samples/make-samples.mjs
import fs from 'node:fs';
import { meshStats, parseStl } from '../src/mesh.js';

function writeStl(name, tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('sample', 0);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const o = 84 + i * 50;
    const [a, b, c] = t;
    const u = [b[0]-a[0], b[1]-a[1], b[2]-a[2]], v = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
    const n = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
    const l = Math.hypot(...n) || 1;
    [n[0]/l, n[1]/l, n[2]/l].forEach((x, k) => buf.writeFloatLE(x, o + k * 4));
    t.forEach((p, k) => p.forEach((x, j) => buf.writeFloatLE(x, o + 12 + (k * 3 + j) * 4)));
  });
  fs.writeFileSync(new URL(name, import.meta.url), buf);
  console.log(name, meshStats(parseStl(buf)));
}

// ลูกบาศก์ 20 mm
const s = 20;
const v = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]].map((p) => p.map((x) => x * s));
const f = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5]];
writeStl('cube-20mm.stl', f.map((t) => t.map((i) => v[i])));

// ทรงกระบอก รัศมี 15 mm สูง 30 mm
const N = 48, R = 15, H = 30, T = [];
const ring = (z, k) => [R * Math.cos((2 * Math.PI * k) / N), R * Math.sin((2 * Math.PI * k) / N), z];
for (let k = 0; k < N; k++) {
  const k2 = (k + 1) % N;
  T.push([ring(0, k), ring(0, k2), ring(H, k2)], [ring(0, k), ring(H, k2), ring(H, k)]);
  T.push([[0, 0, H], ring(H, k), ring(H, k2)]);
  T.push([[0, 0, 0], ring(0, k2), ring(0, k)]);
}
writeStl('cylinder-d30-h30.stl', T);

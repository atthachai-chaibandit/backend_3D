// อ่านไฟล์ 3D (STL/OBJ) แล้วคำนวณขนาด ปริมาตร พื้นที่ผิว และตรวจว่าเมชปิดสนิท (watertight)
// ถือว่าหน่วยของโมเดลคือ mm

// คืน Float64Array ของสามเหลี่ยมต่อกัน (9 ค่าต่อรูป: x1 y1 z1 x2 y2 z2 x3 y3 z3)
export function parseStl(buf) {
  if (buf.length >= 84) {
    const n = buf.readUInt32LE(80);
    if (buf.length === 84 + n * 50) {
      const out = new Float64Array(n * 9);
      for (let i = 0; i < n; i++) {
        const off = 84 + i * 50 + 12; // ข้าม normal 12 ไบต์
        for (let k = 0; k < 9; k++) out[i * 9 + k] = buf.readFloatLE(off + k * 4);
      }
      return out;
    }
  }
  // ASCII STL
  const nums = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  const text = buf.toString('latin1');
  let m;
  while ((m = re.exec(text))) nums.push(+m[1], +m[2], +m[3]);
  if (nums.length === 0 || nums.length % 9 !== 0 || nums.some((x) => !Number.isFinite(x)))
    throw new Error('not a valid STL file');
  return Float64Array.from(nums);
}

export function parseObj(buf) {
  const verts = [];
  const out = [];
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') verts.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') {
      const idx = p.slice(1).map((s) => {
        const i = parseInt(s, 10);
        return i < 0 ? verts.length + i : i - 1;
      });
      for (let k = 1; k + 1 < idx.length; k++) {
        for (const i of [idx[0], idx[k], idx[k + 1]]) {
          const v = verts[i];
          if (!v || v.some((x) => !Number.isFinite(x))) throw new Error('invalid OBJ face');
          out.push(...v);
        }
      }
    }
  }
  if (!out.length) throw new Error('OBJ has no faces');
  return Float64Array.from(out);
}

export function meshStats(tris) {
  const n = tris.length / 9;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let area = 0;
  const ids = new Map();
  const edges = new Map();
  const vid = (x, y, z) => {
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };

  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = tris.subarray(o, o + 9);
    for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]]) {
      if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
      if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
    }
    // ปริมาตรจากทรงสี่หน้า (จุดกำเนิด + สามเหลี่ยม)
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    // พื้นที่ผิว
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    // นับขอบ: เมชปิดสนิทต้องทุกขอบถูกใช้พอดี 2 ครั้ง
    const a = vid(ax, ay, az), b = vid(bx, by, bz), c = vid(cx, cy, cz);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const k = p < q ? `${p}-${q}` : `${q}-${p}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }

  let watertight = n > 0;
  for (const count of edges.values()) if (count !== 2) { watertight = false; break; }

  return {
    triangles: n,
    size_x_mm: round(max[0] - min[0]),
    size_y_mm: round(max[1] - min[1]),
    size_z_mm: round(max[2] - min[2]),
    volume_cm3: round(Math.abs(volume) / 1000, 3),
    area_cm2: round(area / 100, 3),
    watertight,
  };
}

const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

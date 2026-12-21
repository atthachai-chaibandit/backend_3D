// สูตรคำนวณราคา: ประเมินจากรูปทรงโมเดล (เปลือก + infill) หรือรับค่าจริงจาก G-code
const WALL_CM = 0.12;      // ความหนาผนังรวม ~ 3 รอบ x 0.4 mm
const SUPPORT_EXTRA = 0.12;
const WARMUP_SEC = 600;    // เวลาอุ่นเครื่อง/เริ่มงาน
const FLOW_MM3_S = 10;     // อัตราดันเส้น ที่ layer 0.20 mm

const money = (v) => Math.round(v * 100) / 100;

export function calcQuote({ volumeCm3, areaCm2, job, material, printer, settings, override }) {
  let grams, mm, timeSec, source;

  if (override) {
    // ค่าจริงจาก G-code (ถือเป็นค่ารวมของทั้งงาน ทุกชิ้นแล้ว)
    grams = override.filament_g;
    timeSec = Math.round(override.print_time_sec);
    mm = override.filament_mm ?? null;
    source = 'gcode';
  } else {
    const shell = Math.min(volumeCm3, areaCm2 * WALL_CM);
    const inner = Math.max(volumeCm3 - shell, 0) * (job.infill_percent / 100);
    const cm3 = (shell + inner) * (job.supports ? 1 + SUPPORT_EXTRA : 1) * job.quantity;
    grams = cm3 * material.density_g_cm3;
    const flow = FLOW_MM3_S * (job.layer_height_mm / 0.2);
    timeSec = Math.round(WARMUP_SEC + (cm3 * 1000) / flow);
    const r = material.diameter_mm / 2;
    mm = (cm3 * 1000) / (Math.PI * r * r);
    source = 'estimate';
  }

  const hours = timeSec / 3600;
  const f = 1 + settings.failure_rate_pct / 100; // เผื่อพิมพ์พลาด คิดรวมเข้าต้นทุนแต่ละบรรทัด
  const material_cost = (grams / 1000) * material.price_per_kg * f;
  const machine_cost = hours * printer.machine_rate_per_hr * f;
  const electricity_cost = ((printer.power_watt ?? 0) / 1000) * hours * settings.electricity_per_kwh * f;
  const labor_cost = settings.labor_fee_per_job;

  const subtotal =
    (material_cost + machine_cost + electricity_cost) * (1 + settings.margin_pct / 100) + labor_cost;
  const vat_amount = (subtotal * settings.vat_pct) / 100;

  return {
    print_time_sec: timeSec,
    filament_mm: mm === null ? null : money(mm),
    filament_g: money(grams),
    material_cost: money(material_cost),
    machine_cost: money(machine_cost),
    electricity_cost: money(electricity_cost),
    labor_cost: money(labor_cost),
    margin_percent: settings.margin_pct,
    vat_amount: money(vat_amount),
    total_price: money(subtotal + vat_amount),
    currency: settings.currency,
    source,
  };
}

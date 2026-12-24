// จำกัดจำนวนงานที่รันพร้อมกัน งานที่เกินจะรอคิวตามลำดับ
export function limitConcurrency(fn, max) {
  let active = 0;
  const waiting = [];
  return async (...args) => {
    if (active < max) active++;
    else await new Promise((resolve) => waiting.push(resolve)); // คนที่เสร็จจะส่งช่องต่อให้
    try {
      return await fn(...args);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

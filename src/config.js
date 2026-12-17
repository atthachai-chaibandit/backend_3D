import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT ?? 5000),
  dbPath: path.resolve(root, process.env.DB_PATH ?? '../database/gcode_price.db'),
  accessTtlMin: Number(process.env.ACCESS_TTL_MIN ?? 15),
  refreshTtlDays: Number(process.env.REFRESH_TTL_DAYS ?? 30),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
};

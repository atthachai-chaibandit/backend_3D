import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  port: Number(process.env.PORT ?? 5000),
  dbPath: path.resolve(root, process.env.DB_PATH ?? '../database/gcode_price.db'),
  accessTtlMin: Number(process.env.ACCESS_TTL_MIN ?? 5),
  refreshTtlMin: Number(process.env.REFRESH_TTL_MIN ?? 60),
  storageDir: path.resolve(root, process.env.STORAGE_DIR ?? 'storage'),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 100),
  // โควตาอัปโหลดต่อผู้ใช้
  maxModelsPerUser: Number(process.env.MAX_MODELS_PER_USER) || 20,
  maxStorageMbPerUser: Number(process.env.MAX_STORAGE_MB_PER_USER) || 500,
  publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 5000}`,
  slicerPath: process.env.SLICER_PATH ?? 'C:/Program Files/Prusa3D/PrusaSlicer/prusa-slicer-console.exe',
  slicerProfile: process.env.SLICER_PROFILE || null,
  slicerTimeoutSec: Number(process.env.SLICER_TIMEOUT_SEC ?? 180),
  sliceConcurrency: Math.max(1, Math.trunc(Number(process.env.SLICE_CONCURRENCY)) || 2),
  quoteTtlDays: Number(process.env.QUOTE_TTL_DAYS) || 7,
  discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL?.trim() || null,
  webUrl: process.env.WEB_URL || process.env.CORS_ORIGIN || 'http://localhost:3000',
  lineToken: process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() || null,
  lineShopUserId: process.env.LINE_SHOP_USER_ID?.trim() || null,
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
  // ส่ง OTP ทางอีเมล ต้องมีครบทั้ง host, user, pass ไม่งั้นถือว่ายังไม่ตั้งค่า
  smtp:
    process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS
      ? {
          host: process.env.SMTP_HOST.trim(),
          port: Number(process.env.SMTP_PORT) || 587,
          user: process.env.SMTP_USER.trim(),
          pass: process.env.SMTP_PASS,
          from: process.env.SMTP_FROM?.trim() || process.env.SMTP_USER.trim(),
        }
      : null,
};

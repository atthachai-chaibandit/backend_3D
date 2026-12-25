import nodemailer from 'nodemailer';
import { config } from './config.js';

let transport;

// ส่ง OTP ทางอีเมล ถ้ายังไม่ได้ตั้ง SMTP จะพิมพ์ใน console แทน (เฉพาะตอนพัฒนา)
export async function sendOtpMail(to, otp, minutes) {
  if (!config.smtp) {
    console.log(`[mail] SMTP not configured - OTP for ${to}: ${otp}`);
    return 'console';
  }
  transport ??= nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
  });
  await transport.sendMail({
    from: config.smtp.from,
    to,
    subject: 'GCode Price - รหัส OTP สำหรับตั้งรหัสผ่านใหม่',
    text: [
      `รหัส OTP ของคุณคือ ${otp}`,
      `ใช้ได้ภายใน ${minutes} นาที ถ้าคุณไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร`,
      '',
      `Your one-time code is ${otp}. It expires in ${minutes} minutes.`,
    ].join('\n'),
  });
  return 'email';
}

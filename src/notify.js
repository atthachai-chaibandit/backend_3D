import { config } from './config.js';

// ส่งข้อความแจ้งเตือนร้าน คืนชื่อช่องทางที่ใช้
// ตอนนี้รองรับ Discord webhook ถ้าไม่ได้ตั้งค่าไว้จะพิมพ์ออก console แทน (LINE เพิ่มที่ไฟล์นี้ภายหลัง)
export async function notifyShop(message, { webhookUrl = config.discordWebhookUrl } = {}) {
  if (!webhookUrl) {
    console.log(`[notify] ยังไม่ได้ตั้งค่าช่องทาง ข้อความคือ:\n${message}`);
    return 'console';
  }
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // allowed_mentions ว่าง: กันข้อความจากลูกค้าแท็ก @everyone
    body: JSON.stringify({ content: message.slice(0, 2000), allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Discord webhook returned HTTP ${res.status}`);
  return 'discord';
}

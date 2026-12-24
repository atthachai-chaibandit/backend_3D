import { config } from './config.js';

const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';

async function post(url, body, headers, label) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`);
}

// ส่งข้อความแจ้งเตือนร้าน คืนชื่อช่องทางที่ใช้
// ลำดับ: LINE (ต้องมีทั้ง token และ user ID) -> Discord webhook -> พิมพ์ออก console
export async function notifyShop(
  message,
  {
    lineToken = config.lineToken,
    lineTo = config.lineShopUserId,
    webhookUrl = config.discordWebhookUrl,
  } = {},
) {
  if (lineToken && lineTo) {
    await post(
      LINE_PUSH_URL,
      { to: lineTo, messages: [{ type: 'text', text: message.slice(0, 5000) }] },
      { authorization: `Bearer ${lineToken}` },
      'LINE push',
    );
    return 'line';
  }
  if (webhookUrl) {
    // allowed_mentions ว่าง: กันข้อความจากลูกค้าแท็ก @everyone
    await post(webhookUrl, { content: message.slice(0, 2000), allowed_mentions: { parse: [] } }, {}, 'Discord webhook');
    return 'discord';
  }
  console.log(`[notify] ยังไม่ได้ตั้งค่าช่องทาง ข้อความคือ:\n${message}`);
  return 'console';
}

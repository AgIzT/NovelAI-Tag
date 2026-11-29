// 账号验证码邮件的发件 Worker。关掉了 workers.dev 和预览网址，只能经 Pages 的服务绑定调用；
// 发件地址由 send_email 绑定的 allowed_sender_addresses 限定。Pages 侧负责限流和收件人检查。

const MAX_SUBJECT = 200;
const MAX_TEXT = 4000;
const MAX_HTML = 20000;
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
// 收件方或配额问题按 429 / 400 回给 Pages，其余算发信服务故障。
const QUOTA_CODES = new Set(['E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED']);
const RECIPIENT_CODES = new Set(['E_VALIDATION_ERROR', 'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_SUPPRESSED', 'E_DELIVERY_FAILED']);

function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function text(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : '';
}

export function validateMessage(body, allowedFrom) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  const from = typeof body.from === 'string' ? body.from.trim().toLowerCase() : '';
  const fromName = text(body.fromName, 60);
  const subject = text(body.subject, MAX_SUBJECT);
  const plain = text(body.text, MAX_TEXT);
  const html = body.html == null ? '' : text(body.html, MAX_HTML);
  if (!EMAIL_RE.test(to) || !allowedFrom.includes(from) || !subject || !plain) return null;
  if (body.html != null && !html) return null;
  return { to, from: fromName ? { email: from, name: fromName } : from, subject, text: plain, ...(html ? { html } : {}) };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/send') return reply(404, { ok: false, code: 'NOT_FOUND' });
    const allowedFrom = String(env.ALLOWED_FROM || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    let body;
    try { body = await request.json(); } catch { return reply(400, { ok: false, code: 'BAD_JSON' }); }
    const message = validateMessage(body, allowedFrom);
    if (!message) return reply(400, { ok: false, code: 'BAD_MESSAGE' });
    try {
      const result = await env.EMAIL.send(message);
      return reply(200, { ok: true, messageId: result && result.messageId ? String(result.messageId) : '' });
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : 'E_SEND_FAILED';
      console.error(JSON.stringify({ message: 'account mail send failed', code }));
      if (QUOTA_CODES.has(code)) return reply(429, { ok: false, code });
      if (RECIPIENT_CODES.has(code)) return reply(400, { ok: false, code });
      return reply(502, { ok: false, code });
    }
  },
};

import { rateIdentifier } from './_engagements.js';

// 管理专用，不接受用户账号或机审的凭证。Cookie 原值只在浏览器与服务端之间传送。
const NAME = '__Host-nai_admin';
const DEVICE_SECONDS = 30 * 86400;
const SESSION_SECONDS = 12 * 3600;
const MAX_DEVICES = 20;
const FORMAT = /^[a-zA-Z0-9_-]{43}$/;

export function isAdminDeviceRequest(request) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))) return false;
  if (!url.pathname.startsWith('/api/admin/') || request.headers.get('x-nai-admin') !== '1') return false;
  const source = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (source && source !== 'same-origin') return false;
  return origin === url.origin || (origin === null && ['GET','HEAD'].includes(request.method));
}

function deviceToken(request) {
  const prefix = NAME + '=';
  const matches = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).filter(s => s.startsWith(prefix));
  if (matches.length !== 1) return '';
  const token = matches[0].slice(prefix.length);
  return FORMAT.test(token) ? token : '';
}

function cookie(value, maxAge) {
  const lifetime = maxAge === undefined ? '' : '; Max-Age=' + maxAge;
  return NAME + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Strict' + lifetime;
}

function fingerprint({ request, env }, token) {
  const origin = new URL(request.url).origin;
  return rateIdentifier(String(env.ADMIN_TOKEN).trim(), 'admin-device-v1/' + origin, token);
}

export async function readAdminDevice(context, now = Date.now()) {
  if (!isAdminDeviceRequest(context.request) || !String(context.env.ADMIN_TOKEN || '').trim()) return null;
  const value = deviceToken(context.request);
  if (!value) return null;
  return context.env.COMMUNITY_DB.prepare(
    'SELECT remembered,expires_at FROM admin_devices WHERE fingerprint=? AND expires_at>? AND issued_at<=?'
  ).bind(await fingerprint(context, value), now, now + 60000).first();
}

export async function issueAdminDevice(context, remember, now = Date.now()) {
  const db = context.env.COMMUNITY_DB;
  const previous = deviceToken(context.request);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/, '');
  const expiresAt = now + (remember ? DEVICE_SECONDS : SESSION_SECONDS) * 1000;
  const statements = [
    db.prepare('DELETE FROM admin_devices WHERE expires_at<=?').bind(now),
  ];
  if (previous) statements.push(
    db.prepare('DELETE FROM admin_devices WHERE fingerprint=?').bind(await fingerprint(context, previous))
  );
  statements.push(
    db.prepare(`DELETE FROM admin_devices WHERE fingerprint IN
      (SELECT fingerprint FROM admin_devices ORDER BY issued_at DESC, fingerprint LIMIT -1 OFFSET ?)`).bind(MAX_DEVICES - 1),
    db.prepare('INSERT INTO admin_devices(fingerprint,issued_at,expires_at,remembered) VALUES(?,?,?,?)')
      .bind(await fingerprint(context, token), now, expiresAt, Number(remember)),
  );
  await db.batch(statements);
  return { cookie:cookie(token, remember ? DEVICE_SECONDS : undefined), expiresAt };
}

export async function revokeAdminDevice(context) {
  const token = deviceToken(context.request);
  if (token && String(context.env.ADMIN_TOKEN || '').trim()) {
    await context.env.COMMUNITY_DB.prepare('DELETE FROM admin_devices WHERE fingerprint=?')
      .bind(await fingerprint(context, token)).run();
  }
  return cookie('', 0);
}

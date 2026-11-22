import { cleanLine } from './_lib.js';

export function hasNotificationChannel(env) {
  return Boolean((cleanEnv(env.FEEDBACK_RELAY_URL) && cleanEnv(env.FEEDBACK_RELAY_SECRET)) || env.SERVERCHAN_KEY);
}

export function notificationProvider(env) {
  if (cleanEnv(env.FEEDBACK_RELAY_URL) && cleanEnv(env.FEEDBACK_RELAY_SECRET)) return 'relay';
  return 'serverchan';
}

async function pushServerChan(key, notifyPayload) {
  const form = new URLSearchParams();
  form.set('text', notifyPayload.title);
  form.set('desp', notifyPayload.desp);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch(`https://sctapi.ftqq.com/${encodeURIComponent(String(key).trim())}.send`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: form.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  const raw = await readLimitedText(response, 4000);
  let responsePayload = {};
  try { responsePayload = JSON.parse(raw); } catch {}
  const code = Number.isFinite(Number(responsePayload?.code)) ? Number(responsePayload.code) : null;
  const message = cleanLine(responsePayload?.message || responsePayload?.msg || raw || response.statusText, 300);
  if (!response.ok || (code !== null && code !== 0)) {
    const error = new Error(message || `ServerChan HTTP ${response.status}`);
    error.httpStatus = response.status;
    error.serverChanCode = code;
    throw error;
  }
  return {
    httpStatus: response.status,
    code,
    message: message || 'sent',
  };
}

async function pushNotificationRelay(url, secret, payload) {
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const signature = await hmacHex(secret, `${timestamp}.${body}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch(cleanEnv(url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        'x-relay-timestamp': timestamp,
        'x-relay-signature': signature,
      },
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  const raw = await readLimitedText(response, 4000);
  let responsePayload = {};
  try { responsePayload = JSON.parse(raw); } catch {}
  const code = responsePayload?.code == null ? null : Number(responsePayload.code);
  const message = cleanLine(responsePayload?.message || responsePayload?.error || raw || response.statusText, 300);
  if (!response.ok || responsePayload?.ok === false) {
    const error = new Error(message || `Relay HTTP ${response.status}`);
    error.provider = 'relay';
    error.httpStatus = Number(responsePayload?.httpStatus || response.status || 0);
    error.notificationCode = Number.isFinite(code) ? code : null;
    throw error;
  }
  return {
    httpStatus: Number(responsePayload?.httpStatus || response.status || 0),
    code: Number.isFinite(code) ? code : null,
    message: message || 'sent',
  };
}

async function hmacHex(secret, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(cleanEnv(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(sig)].map(v => v.toString(16).padStart(2, '0')).join('');
}

function cleanEnv(value) {
  return String(value || '').trim();
}

async function readLimitedText(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(value.slice(0, take));
      total += take;
      if (total >= maxBytes) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export function sendNotification(env, payload) {
  return notificationProvider(env) === 'relay'
    ? pushNotificationRelay(env.FEEDBACK_RELAY_URL, env.FEEDBACK_RELAY_SECRET, payload)
    : pushServerChan(env.SERVERCHAN_KEY, payload);
}

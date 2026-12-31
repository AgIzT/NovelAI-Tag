// 账号与收藏同步测试共用：真实迁移 SQL 的 SQLite D1、内存 R2、假发信绑定、冻结时钟和登录辅助。
import assert from 'node:assert/strict';

import { SqliteD1, readMigrationsFrom } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { onRequestPost as codePost } from '../functions/api/account/code.js';
import { onRequestPost as loginPost } from '../functions/api/account/login.js';

export const ACCOUNT_MIGRATION = await readMigrationsFrom('migrations-users', '0001_accounts.sql', '0002_favorites_sync.sql',
  '0003_account_numbers.sql', '0004_sync_read_costs.sql', '0005_account_deletions.sql', '0006_account_profiles.sql',
  '0007_account_profile_url.sql', '0008_admin_link.sql', '0009_retired_numbers.sql', '0010_bound_2026.sql');
export const ORIGIN = 'https://accounts.example.test';
export const SECRET = 'test-account-secret-0123456789abcdef0123456789';

const realNow = Date.now;
let clock = Date.UTC(2026, 10, 30, 4, 0, 0);
export function freezeClock(start) {
  if (start != null) clock = start;
  Date.now = () => clock;
}
export function advance(ms) { clock += ms; }
export function now() { return clock; }
export function restoreClock() { Date.now = realNow; }

export function fakeMailer() {
  const sent = [];
  return {
    sent,
    async fetch(url, init) {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, messageId: 'm' + sent.length }), { status: 200 });
    },
  };
}

export function makeAccountEnv(overrides = {}) {
  return {
    ACCOUNTS_ENABLED: 'true',
    ACCOUNT_SECRET: SECRET,
    ACCOUNT_EMAIL_FROM: 'noreply@naitag.com',
    USER_DB: new SqliteD1(ACCOUNT_MIGRATION),
    USER_SNAPSHOTS: new MemoryR2(),
    ACCOUNT_MAILER: fakeMailer(),
    ...overrides,
  };
}

export function accountRequest(path, { method = 'POST', body, cookie, origin = ORIGIN, ip = '203.0.113.7', raw } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (method === 'POST') headers['content-type'] = 'application/json';
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  return new Request(ORIGIN + path, {
    method, headers, body: method === 'POST' ? (raw ?? JSON.stringify(body ?? {})) : undefined,
  });
}

export async function callHandler(handler, env, path, options = {}) {
  const response = await handler({ env, request: accountRequest(path, options), params: options.params || {} });
  return { status: response.status, body: await response.json(), setCookie: response.headers.get('set-cookie') || '', headers: response.headers };
}

// 走真实的发码和登录接口，返回 Cookie。每次登录前把时钟拨过 60 秒的重发间隔。
let ipCounter = 0;
export async function signInAs(env, email) {
  advance(61 * 1000);
  const ip = `198.18.0.${(ipCounter += 1) % 250}`;
  const sent = await callHandler(codePost, env, '/api/account/code', { body: { email, purpose: 'login' }, ip });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const code = /验证码：(\d{6})/.exec(env.ACCOUNT_MAILER.sent.at(-1).text)[1];
  const login = await callHandler(loginPost, env, '/api/account/login', { body: { email, code }, ip });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const cookie = login.setCookie.split(';')[0];
  const userId = env.USER_DB.rows('SELECT user_id FROM sessions ORDER BY created_at DESC LIMIT 1')[0].user_id;
  return { cookie, userId };
}

// 把 fetch 直接接到进程内的 Pages Functions 处理函数上，给浏览器端模块做全链路测试。
export function handlerFetch(env, routes, getCookie) {
  return async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, ORIGIN);
    const route = routes.find(entry => entry.match(url.pathname));
    if (!route) return new Response(JSON.stringify({ ok: false }), { status: 404 });
    const headers = new Headers(init.headers || {});
    headers.set('origin', ORIGIN);
    const cookie = getCookie();
    if (cookie) headers.set('cookie', cookie);
    const request = new Request(url, { method: init.method || 'GET', headers, body: init.body });
    return route.handler({ env, request, params: route.params ? route.params(url.pathname) : {} });
  };
}

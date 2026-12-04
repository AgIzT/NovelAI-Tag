import assert from 'node:assert/strict';

import { SqliteD1, readMigrationsFrom } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { onRequestPost as codePost } from '../functions/api/account/code.js';
import { onRequestPost as loginPost } from '../functions/api/account/login.js';
import { onRequestGet as meGet } from '../functions/api/account/me.js';
import { onRequestPost as logoutPost } from '../functions/api/account/logout.js';
import { onRequestPost as emailPost } from '../functions/api/account/email.js';
import { onRequestPost as deletePost } from '../functions/api/account/delete.js';
import {
  ACCOUNT_COOKIE, CODE_TTL_MS, SESSIONS_PER_USER, SESSION_RENEW_MS, SESSION_TTL_MS, SIGNUP_CLOSED_MESSAGE, codeMail, createSession,
  consumeCode, emailHash, generateCode, maskEmail, normalizeEmail, signupOpen, storeCode, uidRange,
} from '../functions/_account.js';
import { validateMessage } from '../workers/account-mailer/worker.js';

const MIGRATION = await readMigrationsFrom('migrations-users', '0001_accounts.sql', '0002_favorites_sync.sql',
  '0003_account_numbers.sql', '0004_sync_read_costs.sql', '0005_account_deletions.sql', '0006_admin_link.sql');
const ORIGIN = 'https://accounts.example.test';
const SECRET = 'test-account-secret-0123456789abcdef0123456789';

// 冻结时钟：接口内部都用 Date.now()。
const realNow = Date.now;
let clock = Date.UTC(2026, 10, 30, 4, 0, 0);
Date.now = () => clock;
const advance = ms => { clock += ms; };

function fakeMailer({ status = 200, code = '' } = {}) {
  const sent = [];
  return {
    sent,
    async fetch(url, init) {
      const body = JSON.parse(init.body);
      sent.push(body);
      return new Response(JSON.stringify(status === 200 ? { ok: true, messageId: 'm' + sent.length } : { ok: false, code }), { status });
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    ACCOUNTS_ENABLED: 'true',
    ACCOUNT_SECRET: SECRET,
    ACCOUNT_EMAIL_FROM: 'noreply@naitag.com',
    USER_DB: new SqliteD1(MIGRATION),
    USER_SNAPSHOTS: new MemoryR2(),
    STRINGS_BUCKET: new MemoryR2(),
    ACCOUNT_MAILER: fakeMailer(),
    ...overrides,
  };
}

function request(path, { method = 'POST', body, cookie, origin = ORIGIN, ip = '203.0.113.7', renew = false } = {}) {
  const headers = { 'cf-connecting-ip': ip };
  if (method === 'POST') headers['content-type'] = 'application/json';
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  if (renew) headers['x-account-renew'] = '1';
  return new Request(ORIGIN + path, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined });
}

async function call(handler, env, path, options = {}) {
  const response = await handler({ env, request: request(path, options), params: options.params || {} });
  const setCookie = response.headers.get('set-cookie') || '';
  return { status: response.status, body: await response.json(), setCookie, headers: response.headers };
}

const cookieOf = setCookie => setCookie.split(';')[0];
const lastCode = env => /验证码：(\d{6})/.exec(env.ACCOUNT_MAILER.sent.at(-1).text)[1];

async function sendCode(env, email, options = {}) {
  const body = { email, purpose: options.purpose || 'login' };
  if (options.turnstileToken) body.turnstileToken = options.turnstileToken;
  return call(codePost, env, '/api/account/code', { body, ...options });
}

async function signIn(env, email, options = {}) {
  const sent = await sendCode(env, email, options);
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const login = await call(loginPost, env, '/api/account/login', { body: { email, code: lastCode(env) }, ...options });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { cookie: cookieOf(login.setCookie), login };
}

// 纯函数：邮箱规范化、打码、验证码、邮件正文、发件 Worker 的校验。
{
  assert.equal(normalizeEmail('  AbC@Example.COM '), 'abc@example.com');
  for (const bad of ['', 'abc', 'a@b', 'a b@example.com', '<a@example.com>', 'a@example.c', null, 'x'.repeat(250) + '@a.com']) {
    assert.equal(normalizeEmail(bad), '', String(bad));
  }
  assert.equal(maskEmail('abcdef@qq.com'), 'ab***@qq.com');
  assert.equal(maskEmail('ab@qq.com'), 'a***@qq.com');
  for (let index = 0; index < 200; index += 1) assert.match(generateCode(), /^\d{6}$/);
  const mail = codeMail('delete', '012345');
  assert.match(mail.subject, /注销账号验证码 012345$/);
  assert.match(mail.text, /验证码：012345/);
  assert.match(mail.text, /不能恢复/);
  assert.doesNotMatch(codeMail('login', '1').text + codeMail('login', '1').subject, /请|一键|轻松/);
  const allowed = ['noreply@naitag.com'];
  assert.ok(validateMessage({ to: 'a@qq.com', from: 'noreply@naitag.com', subject: 's', text: 't' }, allowed));
  assert.equal(validateMessage({ to: 'a@qq.com', from: 'evil@naitag.com', subject: 's', text: 't' }, allowed), null);
  assert.equal(validateMessage({ to: 'a@qq.com, b@qq.com', from: 'noreply@naitag.com', subject: 's', text: 't' }, allowed), null);
  assert.equal(validateMessage({ to: 'a@qq.com', from: 'noreply@naitag.com', subject: '', text: 't' }, allowed), null);
}

// 开关、缺绑定、同源与格式。
{
  const off = makeEnv({ ACCOUNTS_ENABLED: 'false' });
  assert.equal((await sendCode(off, 'a@example.com')).status, 503);
  assert.equal((await call(meGet, off, '/api/account/me', { method: 'GET' })).status, 503);
  const shortSecret = makeEnv({ ACCOUNT_SECRET: 'short' });
  assert.equal((await call(loginPost, shortSecret, '/api/account/login', { body: { email: 'a@example.com', code: '123456' } })).status, 503);
  // 缺发信绑定只影响发码，登录状态照常可查。
  const noMailer = makeEnv({ ACCOUNT_MAILER: undefined });
  assert.equal((await sendCode(noMailer, 'a@example.com')).body.code, 'UNAVAILABLE');
  assert.equal((await call(meGet, noMailer, '/api/account/me', { method: 'GET' })).status, 401);
  // 名单模式没有名单时一律不发。
  assert.equal((await sendCode(makeEnv({ ACCOUNT_EMAIL_MODE: 'allowlist' }), 'a@example.com')).status, 503);
  const listed = makeEnv({ ACCOUNT_EMAIL_MODE: 'allowlist', ACCOUNT_EMAIL_ALLOWLIST: 'tester@example.com, other@example.com' });
  assert.equal((await sendCode(listed, 'stranger@example.com')).body.code, 'NOT_ALLOWED');
  assert.equal((await sendCode(listed, 'Tester@Example.com')).status, 200);

  const env = makeEnv();
  assert.equal((await sendCode(env, 'a@example.com', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await sendCode(env, 'a@example.com', { origin: null })).status, 403);
  assert.equal((await sendCode(env, 'not-an-email')).body.code, 'BAD_EMAIL');
  assert.equal((await call(codePost, env, '/api/account/code', { body: { email: 'a@example.com', purpose: 'reset' } })).body.code, 'BAD_PURPOSE');
  assert.equal((await call(loginPost, env, '/api/account/login', { body: { email: 'a@example.com', code: '12ab56' } })).body.code, 'BAD_CODE');
  const huge = await loginPost({ env, request: new Request(ORIGIN + '/api/account/login', {
    method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ pad: 'x'.repeat(5000) }),
  }) });
  assert.equal(huge.status, 413);
  assert.equal(env.ACCOUNT_MAILER.sent.length, 0);
}

// 登录：发码、输错、成功、Cookie 属性、一次性、库里没有明文邮箱。
{
  const env = makeEnv();
  const email = 'Alice.Wang@Example.com';
  const sent = await sendCode(env, email);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.resendAfter, 60);
  const mail = env.ACCOUNT_MAILER.sent[0];
  assert.equal(mail.to, 'alice.wang@example.com');
  assert.equal(mail.from, 'noreply@naitag.com');
  assert.equal(mail.fromName, '法典图鉴');
  const code = lastCode(env);
  assert.match(mail.subject, new RegExp(code + '$'));

  const wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await call(loginPost, env, '/api/account/login', { body: { email, code: wrong } })).body.code, 'BAD_CODE');
  const login = await call(loginPost, env, '/api/account/login', { body: { email, code } });
  assert.equal(login.status, 200);
  assert.equal(login.body.created, true);
  assert.equal(login.body.user.emailMasked, 'al***@example.com');
  const attributes = login.setCookie.split(';').map(part => part.trim());
  assert.ok(attributes[0].startsWith(ACCOUNT_COOKIE + '='));
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${SESSION_TTL_MS / 1000}`]) {
    assert.ok(attributes.includes(flag), flag);
  }
  assert.ok(!/domain=/i.test(login.setCookie), '__Host- 不能带 Domain');
  assert.equal(login.headers.get('cache-control'), 'no-store');

  // 同一个码不能再用。
  assert.equal((await call(loginPost, env, '/api/account/login', { body: { email, code } })).body.code, 'BAD_CODE');

  const cookie = cookieOf(login.setCookie);
  const me = await call(meGet, env, '/api/account/me', { method: 'GET', cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.emailMasked, 'al***@example.com');
  assert.equal(me.setCookie, '', '刚登录不续期');

  // 整个库里搜不到邮箱原文、验证码原文和会话原值。
  const token = cookie.split('=')[1];
  const dump = JSON.stringify(['users', 'login_codes', 'sessions', 'account_rate_buckets']
    .flatMap(table => env.USER_DB.rows(`SELECT * FROM ${table}`)));
  for (const secret of ['alice.wang@example.com', 'Alice.Wang', code, token]) assert.ok(!dump.includes(secret), secret);

  // 第二次登录同一邮箱：不新建账号。
  advance(61 * 1000);
  const again = await signIn(env, email);
  assert.equal(again.login.body.created, false);
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM users')[0].n, 1);

  // 401 响应不能误清除另一标签页较新的登录 Cookie。
  const forged = await call(meGet, env, '/api/account/me', { method: 'GET', cookie: `${ACCOUNT_COOKIE}=${'A'.repeat(43)}` });
  assert.equal(forged.status, 401);
  assert.equal(forged.setCookie, '');
}

// 验证码：60 秒内不能重发、错满 5 次作废、过期作废。
{
  const env = makeEnv();
  const email = 'bob@example.com';
  await sendCode(env, email);
  const wait = await sendCode(env, email);
  assert.equal(wait.body.code, 'RESEND_WAIT');
  assert.ok(Number(wait.headers.get('retry-after')) > 0);
  assert.equal(env.ACCOUNT_MAILER.sent.length, 1);

  const code = lastCode(env);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let index = 0; index < 5; index += 1) {
    const miss = await call(loginPost, env, '/api/account/login', { body: { email, code: wrong } });
    assert.equal(miss.body.code, 'BAD_CODE');
    assert.equal(miss.body.attemptsLeft, 4 - index, '告诉用户还能试几次');
    assert.match(miss.body.error, index < 4 ? /还可以试 \d 次/ : /已失效/);
  }
  assert.equal((await call(loginPost, env, '/api/account/login', { body: { email, code } })).body.code, 'BAD_CODE', '错满 5 次后正确的码也作废');

  advance(61 * 1000);
  await sendCode(env, email);
  const fresh = lastCode(env);
  advance(CODE_TTL_MS + 1);
  assert.equal((await call(loginPost, env, '/api/account/login', { body: { email, code: fresh } })).body.code, 'BAD_CODE', '过期');
}

// 限流：每个邮箱 10 分钟 3 次、每个 IP 10 分钟 10 次且每天 20 次、全站每天上限、新注册另有上限；发信失败不留码。
{
  const env = makeEnv();
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await sendCode(env, 'carol@example.com')).status, 200);
    advance(61 * 1000);
  }
  assert.equal((await sendCode(env, 'carol@example.com')).body.code, 'RATE_LIMITED');

  const ipEnv = makeEnv();
  for (let index = 0; index < 10; index += 1) assert.equal((await sendCode(ipEnv, `u${index}@example.com`)).status, 200);
  const blocked = await sendCode(ipEnv, 'u10@example.com');
  assert.equal(blocked.status, 429);
  assert.equal((await sendCode(ipEnv, 'u10@example.com', { ip: '198.51.100.9' })).status, 200, '换 IP 不受影响');

  const dayEnv = makeEnv();
  for (let round = 0; round < 2; round += 1) {
    for (let index = 0; index < 10; index += 1) assert.equal((await sendCode(dayEnv, `day${round}-${index}@example.com`)).status, 200);
    advance(10 * 60 * 1000 + 1000);
  }
  const dayBlocked = await sendCode(dayEnv, 'day-over@example.com');
  assert.equal(dayBlocked.body.code, 'RATE_LIMITED', '同一 IP 一天第 21 次被拒');
  assert.ok(Number(dayBlocked.headers.get('retry-after')) > 600, '要等到北京时间第二天');
  assert.equal((await sendCode(dayEnv, 'day-over@example.com', { ip: '198.51.100.30' })).status, 200, '换 IP 不受影响');

  // 新注册默认最多用全站每日额度的三分之二；超了不占全站额度，老用户登录照常收码，全站用完才一起停。
  const reserve = makeEnv({ ACCOUNT_MAIL_DAILY_CAP: '3' });
  await signIn(reserve, 'old@example.com', { ip: '198.51.100.31' });
  assert.equal((await sendCode(reserve, 'new1@example.com', { ip: '198.51.100.32' })).status, 200);
  const signupOver = await sendCode(reserve, 'new2@example.com', { ip: '198.51.100.33' });
  assert.equal(signupOver.body.code, 'MAIL_QUOTA');
  assert.equal(reserve.USER_DB.rows("SELECT COUNT(*) AS n FROM login_codes WHERE purpose = 'login'")[0].n, 1, '超额那次不留码');
  advance(61 * 1000);
  assert.equal((await sendCode(reserve, 'old@example.com', { ip: '198.51.100.34' })).status, 200, '老用户登录用保留的额度');
  assert.equal(reserve.ACCOUNT_MAILER.sent.length, 3);
  advance(61 * 1000);
  const siteOver = await sendCode(reserve, 'old@example.com', { ip: '198.51.100.35' });
  assert.equal(siteOver.body.code, 'MAIL_QUOTA', '全站额度用完后老用户也停');
  assert.equal(siteOver.body.error, signupOver.body.error, '新注册超额和全站用完说同一句，不透露邮箱是否注册过');

  const capped = makeEnv({ ACCOUNT_MAIL_DAILY_CAP: '2', ACCOUNT_MAIL_SIGNUP_DAILY_CAP: '2' });
  assert.equal((await sendCode(capped, 'd1@example.com')).status, 200);
  assert.equal((await sendCode(capped, 'd2@example.com')).status, 200);
  const over = await sendCode(capped, 'd3@example.com');
  assert.equal(over.body.code, 'MAIL_QUOTA');
  assert.equal(capped.ACCOUNT_MAILER.sent.length, 2);
  assert.equal(capped.USER_DB.rows("SELECT COUNT(*) AS n FROM login_codes")[0].n, 2, '超额那次不留码');

  const rejected = makeEnv({ ACCOUNT_MAILER: fakeMailer({ status: 400, code: 'E_RECIPIENT_SUPPRESSED' }) });
  assert.equal((await sendCode(rejected, 'e@example.com')).body.code, 'MAIL_REJECTED');
  assert.equal(rejected.USER_DB.rows('SELECT COUNT(*) AS n FROM login_codes')[0].n, 0);
  const quota = makeEnv({ ACCOUNT_MAILER: fakeMailer({ status: 429, code: 'E_DAILY_LIMIT_EXCEEDED' }) });
  assert.equal((await sendCode(quota, 'e@example.com')).body.code, 'MAIL_QUOTA');
  const broken = makeEnv({ ACCOUNT_MAILER: { fetch: async () => { throw new Error('down'); } } });
  assert.equal((await sendCode(broken, 'e@example.com')).body.code, 'MAIL_FAILED');
}

// 人机验证：开关打开后登录码要先过 Turnstile；没过的请求不碰数据库；换邮箱这类已登录操作不受影响；开关开着但没配密钥时拒发。
{
  const fetchBefore = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const form = init.body;
    seen.push({ secret: form.get('secret'), token: form.get('response'), ip: form.get('remoteip') });
    if (form.get('response') === 'unreachable') throw new Error('network down');
    if (form.get('response') === 'other-action') return Response.json({ success: true, action: 'login' });
    return Response.json({ success: form.get('response') === 'pass', action: 'account-code' });
  };
  try {
    const env = makeEnv({ ACCOUNT_HUMAN_CHECK: 'true', TURNSTILE_SITE_KEY: 'site-key-public', TURNSTILE_SECRET: 'turnstile-secret' });
    const missing = await sendCode(env, 'human@example.com');
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'HUMAN_CHECK_REQUIRED');
    assert.equal(missing.body.siteKey, 'site-key-public', '告诉浏览器用哪个站点密钥');
    assert.equal(seen.length, 0);
    assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM account_rate_buckets')[0].n, 0, '没过验证不碰数据库');
    assert.equal((await sendCode(env, 'human@example.com', { turnstileToken: 'nope' })).body.code, 'HUMAN_CHECK_FAILED');
    assert.equal((await sendCode(env, 'human@example.com', { turnstileToken: 'other-action' })).body.code, 'HUMAN_CHECK_FAILED', '别的用途的凭证不认');
    assert.equal((await sendCode(env, 'human@example.com', { turnstileToken: 'unreachable' })).body.code, 'HUMAN_CHECK_UNAVAILABLE');
    assert.equal(env.ACCOUNT_MAILER.sent.length, 0);
    assert.equal((await sendCode(env, 'human@example.com', { turnstileToken: 'pass' })).status, 200);
    assert.deepEqual(seen.at(-1), { secret: 'turnstile-secret', token: 'pass', ip: '203.0.113.7' });
    env.ACCOUNT_HUMAN_CHECK = 'false';
    advance(61 * 1000);
    const signed = await signIn(env, 'human2@example.com', { ip: '198.51.100.40' });
    env.ACCOUNT_HUMAN_CHECK = 'true';
    const verifications = seen.length;
    assert.equal((await sendCode(env, 'human3@example.com', { purpose: 'change-email', cookie: signed.cookie, ip: '198.51.100.40' })).status, 200,
      '换邮箱要先登录，不再要人机验证');
    assert.equal(seen.length, verifications);
    const unconfigured = makeEnv({ ACCOUNT_HUMAN_CHECK: 'true' });
    assert.equal((await sendCode(unconfigured, 'human@example.com', { turnstileToken: 'pass' })).body.code, 'HUMAN_CHECK_UNAVAILABLE');
  } finally {
    globalThis.fetch = fetchBefore;
  }
}

// 会话：续期、过期、退出、退出所有设备、每个账号最多 20 个。
{
  const env = makeEnv();
  const first = await signIn(env, 'dave@example.com');
  advance(61 * 1000);
  const second = await signIn(env, 'dave@example.com', { ip: '198.51.100.2' });
  advance(SESSION_RENEW_MS + 1);
  const renewed = await call(meGet, env, '/api/account/me', { method: 'GET', cookie: first.cookie, renew: true });
  assert.equal(renewed.status, 200);
  assert.match(renewed.setCookie, new RegExp(`^${ACCOUNT_COOKIE}=`), '超过一天顺带续期');

  const passive = await call(meGet, env, '/api/account/me', { method: 'GET', cookie: second.cookie });
  assert.equal(passive.status, 200);
  assert.equal(passive.setCookie, '');
  const expectedUserId = first.login.body.user.id;
  const stale = await call(logoutPost, env, '/api/account/logout', {
    cookie: second.cookie, body: { all: true, expectedUserId: 'different-account-id' },
  });
  assert.equal(stale.body.code, 'ACCOUNT_CHANGED');
  assert.equal(stale.setCookie, '');
  assert.equal((await call(logoutPost, env, '/api/account/logout', { cookie: first.cookie })).body.code, 'CLIENT_OUTDATED');
  const out = await call(logoutPost, env, '/api/account/logout', { cookie: first.cookie, body: { expectedUserId } });
  assert.equal(out.status, 200);
  assert.equal(out.setCookie, '', '旧账号的退出回包不改写新登录的 Cookie');
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: first.cookie })).status, 401);
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: first.cookie, renew: true })).setCookie, '');
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: second.cookie })).status, 200);

  advance(61 * 1000);
  const third = await signIn(env, 'dave@example.com', { ip: '198.51.100.3' });
  assert.equal((await call(logoutPost, env, '/api/account/logout', { cookie: third.cookie, body: { all: true, expectedUserId } })).status, 200);
  for (const session of [second, third]) {
    assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: session.cookie })).status, 401);
  }
  assert.equal((await call(logoutPost, env, '/api/account/logout', {})).status, 200, '没登录也能退出');

  advance(61 * 1000);
  const idle = await signIn(env, 'dave@example.com', { ip: '198.51.100.4' });
  advance(SESSION_TTL_MS + 1);
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: idle.cookie })).status, 401, '30 天不用就过期');

  const userId = env.USER_DB.rows('SELECT id FROM users')[0].id;
  for (let index = 0; index < SESSIONS_PER_USER + 3; index += 1) { advance(1); await createSession(env, userId); }
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', userId)[0].n, SESSIONS_PER_USER);
}

// 更换邮箱：要登录；码发到新邮箱且只认发起的账号；新邮箱被占用时 409。
{
  const env = makeEnv();
  const alice = await signIn(env, 'alice@example.com');
  const bob = await signIn(env, 'bob@example.com', { ip: '198.51.100.5' });
  assert.equal((await sendCode(env, 'new@example.com', { purpose: 'change-email' })).status, 401);
  assert.equal((await sendCode(env, 'alice@example.com', { purpose: 'change-email', cookie: alice.cookie })).body.code, 'SAME_EMAIL');

  assert.equal((await sendCode(env, 'new@example.com', { purpose: 'change-email', cookie: alice.cookie })).status, 200);
  const code = lastCode(env);
  assert.equal(env.ACCOUNT_MAILER.sent.at(-1).to, 'new@example.com');
  // 别的账号拿到这个码也用不了。
  assert.equal((await call(emailPost, env, '/api/account/email', { cookie: bob.cookie, body: { email: 'new@example.com', code } })).body.code, 'BAD_CODE');
  advance(61 * 1000);
  assert.equal((await sendCode(env, 'new@example.com', { purpose: 'change-email', cookie: alice.cookie })).status, 200);
  const changed = await call(emailPost, env, '/api/account/email', { cookie: alice.cookie, body: { email: 'new@example.com', code: lastCode(env) } });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.user.emailMasked, 'ne***@example.com');
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: alice.cookie })).body.user.emailMasked, 'ne***@example.com');

  // bob 想换成 alice 现在的邮箱：码照发（不提前透露占用），填对后才 409。
  assert.equal((await sendCode(env, 'new@example.com', { purpose: 'change-email', cookie: bob.cookie, ip: '198.51.100.5' })).status, 200);
  const taken = await call(emailPost, env, '/api/account/email', { cookie: bob.cookie, body: { email: 'new@example.com', code: lastCode(env) } });
  assert.equal(taken.body.code, 'EMAIL_TAKEN');

  // 原邮箱已空出来，用它登录会建一个新账号。
  advance(61 * 1000);
  const reused = await signIn(env, 'alice@example.com', { ip: '198.51.100.6' });
  assert.equal(reused.login.body.created, true);
}

// 注销：要填本账号邮箱和发到该邮箱的码；删干净库里的行和 R2 里的云端历史。
{
  const env = makeEnv();
  const erin = await signIn(env, 'erin@example.com');
  const other = await signIn(env, 'frank@example.com', { ip: '198.51.100.8' });
  const erinId = env.USER_DB.rows("SELECT id FROM users WHERE email_masked = 'er***@example.com'")[0].id;
  env.USER_DB.rows("INSERT INTO sync_state (user_id, seq, updated_at) VALUES (?, 3, 0)", erinId);
  env.USER_DB.rows("INSERT INTO fav_items (user_id, item_key, seq, updated_at) VALUES (?, 'a:1', 1, 0)", erinId);
  env.USER_DB.rows("INSERT INTO fav_folders (user_id, folder_id, name, seq, updated_at) VALUES (?, 'fd_x', 'x', 2, 0)", erinId);
  env.USER_DB.rows("INSERT INTO fav_memberships (user_id, item_key, folder_id, seq, updated_at) VALUES (?, 'a:1', 'fd_x', 3, 0)", erinId);
  env.USER_DB.rows("INSERT INTO submission_owners (submission_id, user_id, linked_at, via) VALUES ('s1', ?, 0, 'submit')", erinId);
  await env.USER_SNAPSHOTS.put(`users/${erinId}/2026-11-29.json.gz`, new Uint8Array([1]));
  await env.USER_SNAPSHOTS.put('users/someone-else/2026-11-29.json.gz', new Uint8Array([1]));

  assert.equal((await sendCode(env, 'frank@example.com', { purpose: 'delete', cookie: erin.cookie })).body.code, 'WRONG_EMAIL');
  assert.equal((await sendCode(env, 'erin@example.com', { purpose: 'delete', cookie: erin.cookie })).status, 200);
  const code = lastCode(env);
  assert.match(env.ACCOUNT_MAILER.sent.at(-1).subject, /注销账号/);
  assert.equal((await call(deletePost, env, '/api/account/delete', { cookie: other.cookie, body: { email: 'erin@example.com', code } })).body.code, 'WRONG_EMAIL');
  // 登录用的码不能拿来注销。
  advance(61 * 1000);
  await sendCode(env, 'erin@example.com');
  assert.equal((await call(deletePost, env, '/api/account/delete', { cookie: erin.cookie, body: { email: 'erin@example.com', code: lastCode(env) } })).body.code, 'BAD_CODE');

  const removed = await call(deletePost, env, '/api/account/delete', { cookie: erin.cookie, body: { email: 'erin@example.com', code } });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.snapshotsRemoved, 1);
  assert.equal(removed.setCookie, '');
  for (const table of ['users', 'sessions', 'sync_state', 'fav_items', 'fav_folders', 'fav_memberships', 'submission_owners']) {
    const column = table === 'users' ? 'id' : 'user_id';
    assert.equal(env.USER_DB.rows(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, erinId)[0].n, 0, table);
  }
  assert.equal(env.USER_DB.rows("SELECT COUNT(*) AS n FROM login_codes")[0].n, 0, '注销后验证码也清掉');
  assert.ok(env.USER_SNAPSHOTS.objects.has('users/someone-else/2026-11-29.json.gz'));
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: erin.cookie })).status, 401);
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: other.cookie })).status, 200, '别的账号不受影响');
}

// UID：从 1 起按注册先后编号；重复登录、换邮箱号码不变；注销后号码作废不复用；老账号按建号先后补号。
{
  const env = makeEnv();
  const first = await signIn(env, 'uid-a@example.com');
  assert.equal(first.login.body.user.uid, 1);
  advance(61 * 1000);
  const second = await signIn(env, 'uid-b@example.com', { ip: '198.51.100.21' });
  assert.equal(second.login.body.user.uid, 2);
  advance(61 * 1000);
  assert.equal((await signIn(env, 'uid-a@example.com', { ip: '198.51.100.22' })).login.body.user.uid, 1, '再次登录号码不变');
  assert.equal(env.USER_DB.rows("SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers'")[0].seq, 2, '再次登录不烧号');
  assert.equal((await call(meGet, env, '/api/account/me', { method: 'GET', cookie: second.cookie })).body.user.uid, 2);

  assert.equal((await sendCode(env, 'uid-b2@example.com', { purpose: 'change-email', cookie: second.cookie, ip: '198.51.100.21' })).status, 200);
  const changed = await call(emailPost, env, '/api/account/email', { cookie: second.cookie, body: { email: 'uid-b2@example.com', code: lastCode(env) }, ip: '198.51.100.21' });
  assert.equal(changed.body.user.uid, 2, '换邮箱号码不变');

  assert.equal((await sendCode(env, 'uid-b2@example.com', { purpose: 'delete', cookie: second.cookie, ip: '198.51.100.23' })).status, 200);
  assert.equal((await call(deletePost, env, '/api/account/delete', { cookie: second.cookie, body: { email: 'uid-b2@example.com', code: lastCode(env) }, ip: '198.51.100.23' })).status, 200);
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM account_numbers WHERE uid = 2')[0].n, 0, '注销后编号行删掉');
  advance(61 * 1000);
  assert.equal((await signIn(env, 'uid-c@example.com', { ip: '198.51.100.24' })).login.body.user.uid, 3, '注销的号不再发给别人');

  // 迁移前已有的账号按建号时间补号
  const legacy = new SqliteD1(await readMigrationsFrom('migrations-users', '0001_accounts.sql', '0002_favorites_sync.sql'));
  legacy.rows("INSERT INTO users (id, email_hash, email_masked, created_at) VALUES ('late', 'h2', 'b***@x.com', 200), ('early', 'h1', 'a***@x.com', 100)");
  legacy.sqlite.exec(await readMigrationsFrom('migrations-users', '0003_account_numbers.sql'));
  assert.deepEqual(legacy.rows('SELECT user_id, uid FROM account_numbers ORDER BY uid'), [{ user_id: 'early', uid: 1 }, { user_id: 'late', uid: 2 }]);
}

// UID 号段：号段前已有的账号不动；新账号从号段起点取号；发完后新邮箱不发码、不建号，已有账号照常登录；注销的号不重发。
{
  assert.equal(uidRange({}), null);
  assert.deepEqual(uidRange({ ACCOUNT_UID_RANGE: ' 1000 - 1999 ' }), { first: 1000, last: 1999 });
  for (const bad of ['1999-1000', '0-5', 'abc', '1000-', '-1999', '1000~1999']) {
    const range = uidRange({ ACCOUNT_UID_RANGE: bad });
    assert.ok(range.last < range.first, `写错的号段按已满处理：${bad}`);
  }

  const env = makeEnv();
  const owner = await signIn(env, 'owner@example.com');
  assert.equal(owner.login.body.user.uid, 1, '号段之前注册的账号');
  env.ACCOUNT_UID_RANGE = '1000-1002';
  advance(61 * 1000);
  assert.equal((await signIn(env, 'owner@example.com', { ip: '198.51.100.40' })).login.body.user.uid, 1, '设号段后老账号号码不变');
  const firstBeta = await signIn(env, 'beta-a@example.com', { ip: '198.51.100.41' });
  assert.equal(firstBeta.login.body.user.uid, 1000);
  assert.equal(firstBeta.login.body.created, true);
  assert.equal((await signIn(env, 'beta-b@example.com', { ip: '198.51.100.42' })).login.body.user.uid, 1001);

  // 发码时还剩一个号，填码前被别人领走：登录失败、不建账号、不发会话
  assert.equal((await sendCode(env, 'beta-late@example.com', { ip: '198.51.100.43' })).status, 200);
  const lateCode = lastCode(env);
  assert.equal((await signIn(env, 'beta-c@example.com', { ip: '198.51.100.44' })).login.body.user.uid, 1002);
  const late = await call(loginPost, env, '/api/account/login', { body: { email: 'beta-late@example.com', code: lateCode }, ip: '198.51.100.43' });
  assert.equal(late.status, 403);
  assert.equal(late.body.code, 'SIGNUP_CLOSED');
  assert.equal(late.body.error, SIGNUP_CLOSED_MESSAGE);
  assert.equal(late.setCookie, '');
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM users')[0].n, 4);

  // 号段发完：新邮箱直接拒绝，不存码、不发信、不占发信额度
  const mailsBefore = env.ACCOUNT_MAILER.sent.length;
  const closed = await sendCode(env, 'beta-d@example.com', { ip: '198.51.100.45' });
  assert.equal(closed.status, 403);
  assert.equal(closed.body.code, 'SIGNUP_CLOSED');
  assert.equal(env.ACCOUNT_MAILER.sent.length, mailsBefore);
  assert.equal(env.USER_DB.rows("SELECT COUNT(*) AS n FROM login_codes WHERE email_hash = ?", await emailHash(env, 'beta-d@example.com'))[0].n, 0);
  const signupBuckets = env.USER_DB.rows("SELECT request_count FROM account_rate_buckets WHERE action = 'mail-signup-day'");
  advance(61 * 1000);
  // 已有账号照常登录（包括号段内的和号段前的）
  assert.equal((await signIn(env, 'beta-a@example.com', { ip: '198.51.100.46' })).login.body.user.uid, 1000);
  assert.equal((await signIn(env, 'owner@example.com', { ip: '198.51.100.47' })).login.body.user.uid, 1);
  assert.deepEqual(env.USER_DB.rows("SELECT request_count FROM account_rate_buckets WHERE action = 'mail-signup-day'"), signupBuckets,
    '名额已满的新邮箱和已有账号登录都不占新注册额度');

  // 注销号段里最大的号，号不重发，号段仍是满的
  const lastBeta = await signIn(env, 'beta-c@example.com', { ip: '198.51.100.48' });
  advance(61 * 1000);
  assert.equal((await sendCode(env, 'beta-c@example.com', { purpose: 'delete', cookie: lastBeta.cookie, ip: '198.51.100.48' })).status, 200);
  assert.equal((await call(deletePost, env, '/api/account/delete', { cookie: lastBeta.cookie, body: { email: 'beta-c@example.com', code: lastCode(env) }, ip: '198.51.100.48' })).status, 200);
  assert.equal(await signupOpen(env), false, '注销不腾出号');
  assert.equal((await sendCode(env, 'beta-e@example.com', { ip: '198.51.100.49' })).body.code, 'SIGNUP_CLOSED');

  // 放宽号段后接着发，不回头补注销的号
  env.ACCOUNT_UID_RANGE = '1000-1999';
  assert.equal(await signupOpen(env), true);
  assert.equal((await signIn(env, 'beta-e@example.com', { ip: '198.51.100.50' })).login.body.user.uid, 1003);
  // 写错的号段不放开注册
  env.ACCOUNT_UID_RANGE = '1999-1000';
  assert.equal((await sendCode(env, 'beta-f@example.com', { ip: '198.51.100.51' })).body.code, 'SIGNUP_CLOSED');

  // 正式站与内测站共用账号库：正式站从 10001 起发号，内测号段随即算发完，内测账号照常登录
  env.ACCOUNT_UID_RANGE = '10001-99999999';
  assert.equal((await signIn(env, 'site-a@example.com', { ip: '198.51.100.52' })).login.body.user.uid, 10001);
  assert.equal((await signIn(env, 'site-b@example.com', { ip: '198.51.100.53' })).login.body.user.uid, 10002);
  advance(61 * 1000);
  assert.equal((await signIn(env, 'beta-a@example.com', { ip: '198.51.100.54' })).login.body.user.uid, 1000, '内测号不变');
  env.ACCOUNT_UID_RANGE = '1000-1999';
  assert.equal(await signupOpen(env), false, '正式站发过号后内测号段不再注册');
  assert.equal((await signIn(env, 'owner@example.com', { ip: '198.51.100.55' })).login.body.user.uid, 1);
}

{
  const env = makeEnv();
  const email = 'concurrent-code@example.com';
  const replies = await Promise.all([
    sendCode(env, email, { ip: '198.51.100.70' }),
    sendCode(env, email, { ip: '198.51.100.71' }),
  ]);
  assert.deepEqual(replies.map(result => result.status).sort(), [200, 429]);
  assert.equal(env.ACCOUNT_MAILER.sent.length, 1, '并发发码只能发出一封');
}

{
  const env = makeEnv();
  const email = 'mail-retry@example.com';
  let finishFirst, mailStarted;
  const pendingMail = new Promise(resolve => { finishFirst = resolve; });
  const seenMail = new Promise(resolve => { mailStarted = resolve; });
  const send = env.ACCOUNT_MAILER.fetch.bind(env.ACCOUNT_MAILER);
  let calls = 0;
  env.ACCOUNT_MAILER.fetch = async (url, init) => {
    if (++calls !== 1) return send(url, init);
    mailStarted();
    return pendingMail;
  };
  const early = sendCode(env, email);
  await seenMail;
  advance(61000);
  assert.equal((await sendCode(env, email)).status, 200);
  const currentCode = lastCode(env);
  finishFirst(Response.json({ code: 'E_TEST_RETRY' }, { status: 500 }));
  assert.equal((await early).status, 502);
  const login = await call(loginPost, env, '/api/account/login', { body: { email, code: currentCode } });
  assert.equal(login.status, 200, '较早的发信失败不能删掉后发的验证码');

  const hash = await emailHash(env, 'intended-mailbox@example.com');
  const owner = { hash, purpose: 'change-email', userId: login.body.user.id };
  const issued = await storeCode(env, owner);
  const wrongAccount = { ...owner, userId: 'other-account', code: issued.code };
  assert.equal((await consumeCode(env, wrongAccount)).attemptsLeft, 0);
  assert.equal(env.USER_DB.rows('SELECT attempts FROM login_codes WHERE email_hash = ?', hash)[0].attempts, 0);
  assert.equal((await consumeCode(env, { ...owner, code: issued.code })).ok, true);
}

{
  const env = makeEnv();
  const email = 'snapshot-cleanup@example.com';
  const { cookie, login } = await signIn(env, email);
  const userId = login.body.user.id;
  const deletePath = '/api/account/delete';
  const issue = async () => {
    advance(61000);
    assert.equal((await sendCode(env, email, { cookie, purpose: 'delete' })).status, 200);
    return { cookie, body: { email, code: lastCode(env) } };
  };
  const pendingDay = '2026-11-28';
  const pendingKey = `users/${userId}/${pendingDay}.json.gz`;
  const existingKey = `users/${userId}/2026-11-29.json.gz`;
  await env.USER_SNAPSHOTS.put(existingKey, 'existing synthetic snapshot');
  env.USER_DB.sqlite.prepare('INSERT INTO account_snapshot_writes VALUES (?, ?, ?, ?)')
    .run(userId, 'pending', pendingDay, Date.now() + 5 * 60 * 1000);
  const pending = await call(deletePost, env, deletePath, await issue());
  assert.equal(pending.status, 503, '活动中的快照写入要先处理完');
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM users WHERE id = ?', userId)[0].n, 1);
  assert.ok(await env.USER_SNAPSHOTS.head(existingKey));
  advance(5 * 60 * 1000);
  const removeSnapshots = env.USER_SNAPSHOTS.delete.bind(env.USER_SNAPSHOTS);
  env.USER_SNAPSHOTS.delete = async () => { throw new Error('test snapshot delete unavailable'); };
  assert.equal((await call(deletePost, env, deletePath, await issue())).status, 503);
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM users WHERE id = ?', userId)[0].n, 1);
  env.USER_SNAPSHOTS.delete = removeSnapshots;
  assert.equal((await call(deletePost, env, deletePath, await issue())).status, 200);
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM users WHERE id = ?', userId)[0].n, 0);
  assert.equal(await env.USER_SNAPSHOTS.head(existingKey), null);
  const fence = await env.USER_SNAPSHOTS.get(pendingKey);
  assert.equal(await fence.text(), '', '空标记不含用户收藏');
  assert.equal(await env.USER_SNAPSHOTS.put(pendingKey, 'late synthetic snapshot', {
    onlyIf: new Headers({ 'if-none-match': '*' }),
  }), null, '延迟的条件首写不能恢复已清空的快照');
}

Date.now = realNow;
console.log('PASS accounts backend: email code login, hashed storage, cookie attributes, single-use and attempt limits, rate limits and daily cap, allowlist, sessions, email change, account deletion, sequential uid, uid range');

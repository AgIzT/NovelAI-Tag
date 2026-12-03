import assert from 'node:assert/strict';

import { lastSyncedLabel, sizeLabel, snapshotLabel, syncStatusMeta, viewState } from '../site/assets/app/account-ui-state.js';
import { claimAccountSubmissions, currentUser, deleteAccount, listAccountSubmissions, requestCode, signIn, signOut } from '../site/assets/app/account-client.js';
import { loginForSubmissions, submissionAccountState, updateSubmissionAccount } from '../site/assets/app/account-slots.js';

const base = { state: 'idle', pending: 0, lastSyncedAt: 0, error: null };
const user = { id: 'u', emailMasked: 'ab***@qq.com' };

// 引擎状态与界面状态
{
  assert.equal(viewState({ user: null, expired: false, status: base }), 'guest');
  assert.equal(viewState({ user, expired: false, status: base }), 'synced');
  assert.equal(viewState({ user, expired: false, status: { ...base, pending: 3 } }), 'pending');
  const partial = { ...base, error: { code: 'LONG_NOTE', message: '超长备注只保存在本机' } };
  assert.equal(viewState({ user, expired: false, status: partial }), 'partial');
  assert.equal(syncStatusMeta('partial', partial).sub, partial.error.message);
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'syncing' } }), 'syncing');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'unlinked' } }), 'unlinked');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'error', error: { code: 'SERVER' } } }), 'error');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'error', error: { code: 'NETWORK' } } }), 'pending', '断网算待同步');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'signed-out' } }), 'expired');
  assert.equal(viewState({ user: null, expired: true, status: base }), 'expired');
}

// 文案与原型 syncStatusMeta 一致
{
  const now = Date.UTC(2026, 10, 30, 4, 0, 0);
  const meta = (state, extra = {}, options = {}) => syncStatusMeta(state, { ...base, ...extra }, { now, ...options });
  assert.deepEqual(meta('guest'), { led: '', title: '未登录', sub: '收藏仅保存在当前浏览器', pillClass: 'is-guest', pillText: '本地模式 · 未同步' });
  assert.equal(meta('synced', { lastSyncedAt: now - 5000 }).pillText, '已同步 · 刚刚');
  assert.equal(meta('synced', { lastSyncedAt: now - 5 * 60_000 }).sub, '上次同步：5 分钟前');
  assert.equal(meta('syncing').loader, true);
  assert.equal(meta('syncing').pillText, '同步中…');
  assert.equal(meta('pending', { pending: 3 }).pillText, '3 项待同步');
  assert.equal(meta('pending', { pending: 3 }).sub, '本地已保存，几秒后上传');
  assert.equal(meta('pending', { pending: 3 }, { online: false }).sub, '本地已保存，等待上传');
  assert.equal(meta('pending', { pending: 0, error: { code: 'NETWORK' } }).title, '等待联网');
  assert.equal(meta('error', { error: { message: '同步服务暂时出错' } }).pillText, '同步未完成 · 重试');
  assert.equal(meta('error', { error: { message: 'x' } }).sub, 'x');
  assert.equal(meta('expired').pillText, '登录已过期');
  assert.equal(meta('unlinked').pillClass, 'is-pending');
  for (const state of ['guest', 'synced', 'syncing', 'pending', 'error', 'expired', 'unlinked']) {
    const text = Object.values(meta(state, { pending: 2 })).join('');
    assert.doesNotMatch(text, /请|一键|轻松|试试/, state);
  }
}

// 时间、大小与云端历史标签
{
  const now = new Date(2026, 10, 30, 12, 0, 0).getTime();
  assert.equal(lastSyncedLabel(0, now), '刚刚');
  assert.equal(lastSyncedLabel(now - 59_000, now), '刚刚');
  assert.equal(lastSyncedLabel(now - 2 * 3_600_000, now), '今天 10:00');
  assert.equal(lastSyncedLabel(new Date(2026, 10, 28, 9, 0).getTime(), now), '11 月 28 日');
  assert.equal(sizeLabel(0), '');
  assert.equal(sizeLabel(800), '800 B');
  assert.equal(sizeLabel(28 * 1024), '28 KB');
  assert.equal(sizeLabel(3 * 1024 * 1024), '3.0 MB');
  const utc = Date.UTC(2026, 10, 30, 4, 0, 0); // 北京 2026-11-30 12:00
  assert.match(snapshotLabel({ day: '2026-11-30', createdAt: utc }, utc), /^今天 · \d\d:\d\d$/);
  assert.match(snapshotLabel({ day: '2026-11-29', createdAt: utc - 86_400_000 }, utc), /^昨天 · /);
  assert.equal(snapshotLabel({ day: '2026-11-28' }, utc), '11 月 28 日');
  assert.equal(snapshotLabel({ day: '2026-11-01' }, utc), '11 月 1 日');
}

// 分页私有列表。换号、游标重复、网络错误时丢弃未完成的列表。
{
  const json = body => Response.json({ ok: true, ...body });
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.method, 'GET');
    return json(calls.length === 1
      ? { userId: 'u', submissions: [{ id: 'first' }], nextCursor: '2+3' }
      : { userId: 'u', submissions: [{ id: 'next' }], nextCursor: null });
  };
  assert.deepEqual(await listAccountSubmissions({ fetch, expectedUserId: 'u' }), [{ id: 'first' }, { id: 'next' }]);
  assert.deepEqual(calls, ['/api/account/submissions', '/api/account/submissions?cursor=2%2B3']);
  await assert.rejects(listAccountSubmissions({ expectedUserId: 'u', fetch: () => json({ userId: 'other', submissions: [] }) }), { code: 'ACCOUNT_CHANGED' });
  await assert.rejects(listAccountSubmissions({ fetch: () => json({ userId: 'u', submissions: [], nextCursor: 'same' }) }), { code: 'BAD_RESPONSE' });
  await assert.rejects(listAccountSubmissions({ fetch: () => { throw Error(); } }), { code: 'NETWORK' });
}

// 跨标签切换账号时丢弃旧会话的响应。
{
  let saved = JSON.stringify({ id: 'before' });
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; }, removeItem: () => { saved = null; } };
  const otherTabSignsIn = result => () => {
    saved = JSON.stringify({ id: 'after' });
    return result;
  };
  await assert.rejects(currentUser({ storage, fetch: otherTabSignsIn(Response.json({ ok: true, user: { id: 'before' } })) }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(JSON.parse(saved).id, 'after', '旧查询不可换回另一个标签页刚切走的账号');
  saved = JSON.stringify({ id: 'before' });
  await assert.rejects(currentUser({ storage, fetch: otherTabSignsIn(Response.json({ code: 'SIGNED_OUT' }, { status: 401 })) }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(JSON.parse(saved).id, 'after', '旧的 401 不清新账号的标记');
}

{
  let saved = null;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; }, removeItem: () => { saved = null; } };
  const me = renewing => (url, init) => {
    assert.equal(url, '/api/account/me');
    assert.equal(init.headers['x-account-passive'], renewing ? undefined : '1');
    assert.equal(init.headers['x-account-renew'], renewing ? '1' : undefined);
    return Response.json({ ok: true, user: { id: 'first' } });
  };
  await currentUser({ storage, fetch: me(false) });
  await currentUser({ storage, getLocks: () => null, fetch: me(false) });
  const getLocks = () => ({ request: (_name, task) => task() });
  await currentUser({ storage, getLocks, fetch: me(true) });
  await currentUser({ storage, getLocks, passive: true, fetch: me(false) });

  await assert.rejects(signOut({ all: true, expectedUserId: 'first' }, { storage, fetch: (url, init) => {
    assert.equal(url, '/api/account/logout');
    assert.deepEqual(JSON.parse(init.body), { all: true, expectedUserId: 'first' });
    saved = JSON.stringify({ id: 'second' });
    return Response.json({ ok: true });
  } }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(JSON.parse(saved).id, 'second');
  await signOut({}, { storage, fetch: (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), { all: false, expectedUserId: 'second' });
    return Response.json({ ok: true });
  } });
  assert.equal(saved, null);

  for (const continuation of ['', 'next']) {
    saved = JSON.stringify({ id: 'first' });
    let sent = 0;
    await assert.rejects(deleteAccount('one@example.org', '123456', {
      expectedUserId: 'first', storage, fetch: () => {
        sent++;
        saved = JSON.stringify({ id: 'second' });
        return Response.json({ ok: true, continuation });
      },
    }), { code: 'ACCOUNT_CHANGED' });
    assert.equal(sent, 1);
    assert.equal(JSON.parse(saved).id, 'second');
  }
}

// 等待登录的账号查询与退出动作重新核对发起账号。
{
  let saved = JSON.stringify({ id: 'before' });
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  let previous = Promise.resolve();
  const locks = { request(name, callback) {
    assert.equal(name, 'fadian-account-session');
    const applied = previous.then(callback);
    previous = applied.catch(() => {});
    return applied;
  } };
  const getLocks = () => locks;
  let finishLogin;
  let loginStarted;
  const started = new Promise(resolve => { loginStarted = resolve; });
  const login = signIn('new@example.org', '123456', { storage, getLocks, fetch: async () => {
    loginStarted();
    await new Promise(resolve => { finishLogin = resolve; });
    return Response.json({ ok: true, user: { id: 'after' } });
  } });
  await started;
  let lateRequests = 0;
  const fetch = () => { lateRequests++; return Response.json({ ok: true }); };
  const query = assert.rejects(currentUser({ storage, getLocks, fetch }), { code: 'ACCOUNT_CHANGED' });
  const logout = assert.rejects(signOut({ expectedUserId: 'before' }, { storage, getLocks, fetch }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(lateRequests, 0);
  finishLogin();
  await Promise.all([login, query, logout]);
  assert.equal(JSON.parse(saved).id, 'after');
  assert.equal(lateRequests, 0);
}

// 认领只提交显式选择的凭据，注销勾选后才继续批量撤回。
{
  const items = [{ id: 'p', ownerToken: 'test-token' }];
  assert.deepEqual(await claimAccountSubmissions(items, { expectedUserId: 'u', fetch: (url, init) => {
    assert.equal(url, '/api/account/submissions/claim');
    assert.deepEqual(JSON.parse(init.body), { items, expectedUserId: 'u' });
    return Response.json({ ok: true, results: [{ id: 'p', status: 'linked' }] });
  } }), [{ id: 'p', status: 'linked' }]);
  for (const withdraw of [false, true]) {
    const bodies = [];
    let cleared = false;
    await deleteAccount('ONE@example.org', '123456', {
      ...(withdraw ? { withdrawSubmissions: true } : {}),
      storage: { removeItem() { cleared = true; } },
      fetch(url, init) {
        assert.equal(url, '/api/account/delete');
        assert.equal(cleared, false);
        bodies.push(JSON.parse(init.body));
        // 撤回和转匿名都可能分批：首批回 202 续办凭据，浏览器要接着发
        return bodies.length === 1
          ? Response.json({ ok: true, continuation: 'next' }, { status: 202 })
          : Response.json({ ok: true, snapshotsRemoved: 0 });
      },
    });
    assert.deepEqual(bodies[0], { email: 'one@example.org', code: '123456', withdrawSubmissions: withdraw });
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1], { email: 'one@example.org', withdrawSubmissions: withdraw, continuation: 'next' });
    assert.equal(cleared, true);
  }
}

// 投稿中的登录有单独的返回结果，停用、取消及退出均不能继续认领。
{
  globalThis.document = new EventTarget();
  const changes = [];
  document.addEventListener('account:changed', event => changes.push(event.detail));
  assert.equal(await loginForSubmissions(), null);
  updateSubmissionAccount(true, null, () => Promise.resolve(null));
  assert.equal(await loginForSubmissions(), null);
  updateSubmissionAccount(true, user, () => { throw Error('已登录'); });
  assert.equal(await loginForSubmissions(), user);
  updateSubmissionAccount(true, user, null);
  assert.equal(changes.length, 2);
  updateSubmissionAccount(false, null, null);
  assert.deepEqual(submissionAccountState(), { available: false, user: null });
  assert.equal(await loginForSubmissions(), null);
  delete globalThis.document;
}

// 人机验证：服务端要求验证时，错误里带回站点密钥；拿到凭证后随发码请求一起发。
{
  const bodies = [];
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  await assert.rejects(requestCode('Human@Example.org', 'login', { storage, fetch: async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ ok: false, code: 'HUMAN_CHECK_REQUIRED', error: '先完成人机验证', siteKey: 'site-key' }, { status: 400 });
  } }), failure => failure.code === 'HUMAN_CHECK_REQUIRED' && failure.siteKey === 'site-key');
  await requestCode('human@example.org', 'login', { storage, turnstileToken: 'token-1', fetch: async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ ok: true, expiresAt: 1, resendAfter: 60 });
  } });
  assert.deepEqual(bodies, [{ email: 'human@example.org', purpose: 'login' }, { email: 'human@example.org', purpose: 'login', turnstileToken: 'token-1' }]);
}
console.log('PASS account UI: sync states, submission login, account-bound pagination and claims, multi-batch withdrawal or anonymizing');

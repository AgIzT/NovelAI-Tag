import assert from 'node:assert/strict';

import { lastSyncedLabel, sizeLabel, snapshotLabel, syncStatusMeta, viewState } from '../site/assets/app/account-ui-state.js';
import { changeEmail, claimAccountSubmissions, currentUser, deleteAccount, listAccountSubmissions, requestCode, signIn, signOut, updateAccountProfile } from '../site/assets/app/account-client.js';
import {
  AVATAR_PRESETS, PROFILE_LIMITS, avatarEquals, avatarInitial, clampCropState, clearLocalProfile, defaultDisplayName, displayIdentity, effectiveDisplayName, exportCroppedAvatar, isDefaultDisplayName, isSafeAvatarSrc, isSafePublicAvatarSrc, mergeUserProfile, normalizeAvatar, normalizeDisplayName, normalizePublicAvatar, readLocalProfile, validateAuthorUrl, validateDisplayName, writeLocalProfile,
} from '../site/assets/app/account-profile.js';
import { editProfileForSubmissions, loginForSubmissions, submissionAccountState, updateSubmissionAccount } from '../site/assets/app/account-slots.js';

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
  const limited = { ...base, error: { code: 'LIMIT', message: '云端收藏夹已满' } };
  for (const pending of [0, 2]) {
    assert.equal(viewState({ user, status: { ...limited, pending } }), 'error', '超限不能显示已同步或稍后自动上传');
  }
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
  saved = JSON.stringify({ id: 'before' });
  await assert.rejects(changeEmail('new@example.org', '123456', {
    expectedUserId: 'before', storage, fetch: otherTabSignsIn(Response.json({ ok: true, user: { id: 'before' } })),
  }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(JSON.parse(saved).id, 'after', '旧的换邮箱响应不能写回上一账号');
  let requests = 0;
  await assert.rejects(changeEmail('new@example.org', '123456', {
    expectedUserId: 'before', storage, fetch: () => { requests++; },
  }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(requests, 0, '切号后不得再提交旧邮箱变更');
  await assert.rejects(changeEmail('new@example.org', '123456', {
    expectedUserId: 'after', storage, fetch: () => Response.json({ ok: true, user: { id: 'different' } }),
  }), { code: 'ACCOUNT_CHANGED' });
  assert.equal(JSON.parse(saved).id, 'after');
  const updated = await changeEmail('new@example.org', '123456', {
    expectedUserId: 'after', storage, fetch: (url, init) => {
      assert.equal(url, '/api/account/email');
      assert.deepEqual(JSON.parse(init.body), { email: 'new@example.org', code: '123456' });
      return Response.json({ ok: true, user: { id: 'after', emailMasked: 'n***@example.org' } });
    },
  });
  assert.equal(updated.emailMasked, 'n***@example.org');
  assert.equal(JSON.parse(saved).emailMasked, updated.emailMasked);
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
  let openedProfile = 0;
  updateSubmissionAccount(true, user, () => { throw Error('已登录'); }, () => { openedProfile += 1; });
  assert.equal(await loginForSubmissions(), user);
  assert.equal(editProfileForSubmissions(), true);
  assert.equal(openedProfile, 1);
  updateSubmissionAccount(true, user, null);
  assert.equal(editProfileForSubmissions(), false);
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

// 自定义头像与名称：校验、安全白名单、多账号本机隔离、服务端优先合并与远程写入契约。
{
  assert.equal(AVATAR_PRESETS.length, 6);
  assert.equal(normalizeDisplayName('  AgIzT   画师 \n '), 'AgIzT 画师');
  assert.deepEqual(validateDisplayName(''), { ok: true, value: '', length: 0, error: '' });
  assert.equal(validateDisplayName('a'.repeat(PROFILE_LIMITS.maxNameLength)).ok, true);
  assert.equal(validateDisplayName('a'.repeat(PROFILE_LIMITS.maxNameLength + 1)).ok, false);
  assert.equal(validateDisplayName('bad\u0007name').ok, false);
  assert.equal(validateDisplayName('用户 #1042').ok, false, '禁止手动冒用系统默认名称格式');
  assert.equal(validateDisplayName('用户#1').ok, false);
  assert.equal(validateDisplayName('用户 # 999').ok, false);
  assert.equal(validateDisplayName('用户 #10\u200B42').ok, false, '默认名比较忽略不可见字符');
  assert.equal(validateDisplayName('用户 ＃１０４２').ok, false, '默认名比较包含兼容字符');
  assert.equal(validateDisplayName('用户 #小张').ok, true);
  assert.equal(validateDisplayName('画师 👩‍🎨').value, '画师 👩‍🎨', '普通昵称保留原样');

  assert.equal(defaultDisplayName(1042), '用户 #1042');
  assert.equal(defaultDisplayName(null), '');
  assert.equal(effectiveDisplayName('', 1042), '用户 #1042');
  assert.equal(effectiveDisplayName('星尘', 1042), '星尘');
  assert.equal(isDefaultDisplayName('', 1042), true);
  assert.equal(isDefaultDisplayName('用户 #1042', 1042), true);
  assert.equal(isDefaultDisplayName('星尘', 1042), false);

  assert.deepEqual(validateAuthorUrl(''), { ok: true, value: '', error: '' });
  assert.equal(validateAuthorUrl('https://pixiv.net/users/1').value, 'https://pixiv.net/users/1');
  assert.equal(validateAuthorUrl('javascript:alert(1)').ok, false);
  assert.equal(validateAuthorUrl('https://user:pass@example.com').ok, false);
  const homepage = 'https://creator.example/画师';
  const canonical = validateAuthorUrl(homepage);
  assert.equal(canonical.ok, true);
  assert.deepEqual(validateAuthorUrl(canonical.value), canonical);
  const longHomepage = 'https://creator.example/' + '画'.repeat(56);
  assert.ok(longHomepage.length < PROFILE_LIMITS.maxAuthorUrlLength);
  assert.equal(validateAuthorUrl(longHomepage).ok, false, 'URL 编码后的长度也必须符合上限');

  assert.equal(isSafeAvatarSrc('data:image/webp;base64,UklGRh4AAABXRUJQVlA4'), true);
  assert.equal(isSafeAvatarSrc('https://assets.quicktagcloud.com/avatar/1.webp'), true);
  assert.equal(isSafeAvatarSrc('/r2/avatar/1.webp'), true);
  assert.equal(isSafeAvatarSrc('javascript:alert(1)'), false);
  assert.equal(isSafeAvatarSrc('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafeAvatarSrc('http://insecure.example/a.png'), false);

  const sampleUuid = '12345678-1234-4234-8234-1234567890ab';
  assert.equal(isSafePublicAvatarSrc(`/api/community-avatar/1042?v=${sampleUuid}`), true);
  assert.equal(isSafePublicAvatarSrc(`https://novelai.quicktagcloud.com/api/community-avatar/1042?v=${sampleUuid}`), true);
  assert.equal(isSafePublicAvatarSrc('data:image/webp;base64,UklGRh4AAABXRUJQVlA4'), false, '公开头像不得接受内联 data URL');
  assert.deepEqual(normalizePublicAvatar({ kind: 'preset', preset: 'aurora' }), { kind: 'preset', preset: 'aurora' });
  assert.equal(normalizePublicAvatar({ kind: 'image', src: 'https://evil.example/a.webp' }), null);

  assert.deepEqual(normalizeAvatar('preset:aurora'), { kind: 'preset', preset: 'aurora' });
  assert.equal(normalizeAvatar('preset:unknown'), null);
  assert.equal(avatarEquals({ kind: 'preset', preset: 'sage' }, 'preset:sage'), true);
  assert.equal(avatarEquals({ kind: 'preset', preset: 'sage' }, { kind: 'preset', preset: 'ink' }), false);

  assert.equal(avatarInitial('画师小站', 12, 'ab***@qq.com'), '画');
  assert.equal(avatarInitial('alice', 12, 'ab***@qq.com'), 'A');
  assert.equal(avatarInitial('', 12, 'xy***@qq.com'), '用', '有 UID 时与默认名「用户 #UID」一致，不依赖邮箱首字');
  assert.equal(avatarInitial('', null, 'xy***@qq.com'), 'X');
  assert.deepEqual(displayIdentity({ displayName: '画师A', uid: 1042, emailMasked: 'ab***@qq.com' }), {
    primary: '画师A', secondary: 'ab***@qq.com', hasCustomName: true, hasDefaultName: false,
    displayName: '画师A', effectiveName: '画师A', defaultName: '用户 #1042', emailMasked: 'ab***@qq.com',
  });
  assert.deepEqual(displayIdentity({ displayName: '', uid: 1042, emailMasked: 'ab***@qq.com' }), {
    primary: '用户 #1042', secondary: 'ab***@qq.com', hasCustomName: false, hasDefaultName: true,
    displayName: '', effectiveName: '用户 #1042', defaultName: '用户 #1042', emailMasked: 'ab***@qq.com',
  });
  assert.deepEqual(displayIdentity({ displayName: '', emailMasked: 'ab***@qq.com' }), {
    primary: 'ab***@qq.com', secondary: '', hasCustomName: false, hasDefaultName: false,
    displayName: '', effectiveName: '', defaultName: '', emailMasked: 'ab***@qq.com',
  });

  // 裁剪边界钳制：正方形图 1x 缩放不允许拖出空白；2x 允许最大 ±0.5 归一化偏移
  assert.deepEqual(clampCropState(400, 400, { zoom: 1, offsetX: 0.4, offsetY: -0.3 }), { zoom: 1, offsetX: 0, offsetY: 0 });
  assert.deepEqual(clampCropState(400, 400, { zoom: 2, offsetX: 0.8, offsetY: -0.8 }), { zoom: 2, offsetX: 0.5, offsetY: -0.5 });

  // 按 userId 隔离的本机暂存 + 服务端优先合并
  const map = new Map();
  const storage = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
  const savedA = writeLocalProfile('u-a', { displayName: '星尘', avatar: { kind: 'preset', preset: 'aurora' } }, storage);
  assert.equal(savedA.ok, true);
  assert.equal(readLocalProfile('u-b', storage), null, '不同账号之间不得串头像和名称');
  const mergedLocal = mergeUserProfile({ id: 'u-a', uid: 1, emailMasked: 'a***@qq.com' }, storage);
  assert.equal(mergedLocal.displayName, '星尘');
  assert.deepEqual(mergedLocal.avatar, { kind: 'preset', preset: 'aurora' });
  assert.equal(mergedLocal.profileSource, 'local');
  const mergedServer = mergeUserProfile({ id: 'u-a', uid: 1, emailMasked: 'a***@qq.com', displayName: '服务端名', avatar: { kind: 'preset', preset: 'sage' } }, storage);
  assert.equal(mergedServer.displayName, '服务端名');
  assert.deepEqual(mergedServer.avatar, { kind: 'preset', preset: 'sage' });
  assert.equal(mergedServer.profileSource, 'server');
  clearLocalProfile('u-a', storage);
  assert.equal(readLocalProfile('u-a', storage), null);

  // updateAccountProfile：本地模式与远程模式 + 切号防串写
  storage.setItem('fadian-account-hint', JSON.stringify({ id: 'u-1', uid: 10001, emailMasked: 'a***@qq.com' }));
  const localResult = await updateAccountProfile(
    { displayName: '本地昵称', avatar: { kind: 'preset', preset: 'midnight' } },
    { storage, expectedUserId: 'u-1' },
  );
  assert.equal(localResult.savedTo, 'local');
  assert.equal(localResult.user.displayName, '本地昵称');
  assert.deepEqual(localResult.user.avatar, { kind: 'preset', preset: 'midnight' });
  assert.equal(JSON.parse(storage.getItem('fadian-account-hint')).displayName, '本地昵称');

  const remoteBodies = [];
  const remoteResult = await updateAccountProfile(
    { displayName: '云端昵称', avatar: { kind: 'preset', preset: 'sage' } },
    {
      storage, expectedUserId: 'u-1', remote: true,
      fetch: async (url, init) => {
        assert.equal(url, '/api/account/profile');
        remoteBodies.push(JSON.parse(init.body));
        return Response.json({ ok: true, user: { id: 'u-1', uid: 10001, emailMasked: 'a***@qq.com', displayName: '云端昵称', avatar: { kind: 'preset', preset: 'sage' } } });
      },
    },
  );
  assert.equal(remoteResult.savedTo, 'server');
  assert.equal(remoteBodies[0].displayName, '云端昵称');
  assert.equal(readLocalProfile('u-1', storage), null, '云端保存成功后清掉本机临时副本');

  storage.setItem('fadian-account-hint', JSON.stringify({ id: 'u-2', uid: 10002, emailMasked: 'b***@qq.com' }));
  await assert.rejects(
    updateAccountProfile({ displayName: '越权改名' }, { storage, expectedUserId: 'u-1' }),
    { code: 'ACCOUNT_CHANGED' },
  );
}

// 界面传入的是合并过的账号（带 displayName/avatar/profileSource），本机登录标记也带 displayName；
// 保存后必须立刻拿到新资料，另一个标签页重合并也要读到新值。服务端给过的资料仍以服务端为准。
{
  const map = new Map();
  const storage = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
  storage.setItem('fadian-account-hint', JSON.stringify({ id: 'u-9', uid: 10009, emailMasked: 'c***@qq.com' }));
  const me = async () => Response.json({ ok: true, user: { id: 'u-9', uid: 10009, emailMasked: 'c***@qq.com', createdAt: 1 } });
  const signedIn = await currentUser({ storage, fetch: me });
  assert.equal(signedIn.profileSource, 'default');

  const first = await updateAccountProfile(
    { displayName: '星尘', avatar: { kind: 'preset', preset: 'aurora' } },
    { storage, expectedUserId: 'u-9', user: signedIn },
  );
  assert.equal(first.user.displayName, '星尘', '保存后立刻显示新名称');
  assert.deepEqual(first.user.avatar, { kind: 'preset', preset: 'aurora' });

  const second = await updateAccountProfile({ displayName: '月光', avatar: null }, { storage, expectedUserId: 'u-9', user: first.user });
  assert.equal(second.user.displayName, '月光', '在已合并的账号上再改一次');
  assert.equal(second.user.avatar, null);

  const viaHint = await updateAccountProfile({ displayName: '第三次' }, { storage, expectedUserId: 'u-9' });
  assert.equal(viaHint.user.displayName, '第三次', '本机登录标记里的旧名称不能盖过刚保存的值');

  writeLocalProfile('u-9', { displayName: '别的标签页改的' }, storage);
  assert.equal(mergeUserProfile(viaHint.user, storage).displayName, '别的标签页改的', '跨标签页重合并读到新值');

  const serverUser = mergeUserProfile({ id: 'u-9', emailMasked: 'c***@qq.com', displayName: '服务端名', avatar: null }, storage);
  assert.equal(mergeUserProfile(serverUser, storage).displayName, '服务端名', '服务端资料重合并后不被本机覆盖');
}

// 名称上限与投稿署名上限一致，避免自动填进投稿表单后被服务端截断；本机旧的超长名称截短保留。
{
  const { LIMITS } = await import('../site/assets/community/constants.js');
  assert.equal(PROFILE_LIMITS.maxNameLength, LIMITS.submitter);
  const map = new Map([['fadian-account-profile-v1', JSON.stringify({ 'u-long': { displayName: '长'.repeat(24), avatar: null } })]]);
  const storage = { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) };
  assert.equal(readLocalProfile('u-long', storage)?.displayName, '长'.repeat(PROFILE_LIMITS.maxNameLength));
}

// 导出头像时铺的中性底色不能被清掉，否则透明 PNG 回退 JPEG 时透明处发黑。
{
  const ops = [];
  const ctx = {
    set fillStyle(_v) {}, set imageSmoothingEnabled(_v) {}, set imageSmoothingQuality(_v) {},
    fillRect: () => ops.push('fillRect'), clearRect: () => ops.push('clearRect'), drawImage: () => ops.push('drawImage'),
  };
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx, toDataURL: mime => `data:${mime};base64,QUJD` }) },
  });
  try {
    const exported = exportCroppedAvatar({}, 400, 300, { zoom: 1, offsetX: 0, offsetY: 0 });
    assert.equal(exported.mime, 'image/webp');
    const filled = ops.indexOf('fillRect');
    assert.ok(filled >= 0 && !ops.slice(filled).includes('clearRect'), `底色铺上后不得再清空：${ops.join(',')}`);
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
  }
}
console.log('PASS account UI: sync states, profile avatar/name, submission login, account-bound pagination and claims, multi-batch withdrawal or anonymizing');

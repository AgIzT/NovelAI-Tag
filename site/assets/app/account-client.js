import { uiServiceMessage } from './ui-service-message.js';
import { t as uiText } from './ui-language.js';
import {
  clearLocalProfile, mergeUserProfile, normalizeAvatar, readLocalProfile, validateAuthorUrl, validateDisplayName, writeLocalProfile,
} from './account-profile.js';

// 账号：邮箱验证码登录。规则的服务端真相在 functions/_account.js；这里只发请求、整理输入和错误。
// 不含界面。成功返回数据；失败抛出 AccountError，code 与服务端一致（另有 NETWORK、BAD_RESPONSE），
// message 是可直接显示的默认提示，界面可按 code 换成带按钮原名的说法。
export const ACCOUNT_HINT_KEY = 'fadian-account-hint';
export const CODE_PURPOSES = Object.freeze(['login', 'change-email', 'delete']);

const URLS = Object.freeze({
  code: '/api/account/code',
  login: '/api/account/login',
  me: '/api/account/me',
  logout: '/api/account/logout',
  email: '/api/account/email',
  delete: '/api/account/delete',
  profile: '/api/account/profile',
  submissions: '/api/account/submissions',
  claim: '/api/account/submissions/claim',
  bound: '/api/account/bound-2026',
});
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const CODE_RE = /^\d{6}$/;
const SESSION_LOCK = 'fadian-account-session';

export class AccountError extends Error {
  constructor(code, message, { status = 0, retryAfter = 0, siteKey = '' } = {}) {
    super(message);
    this.name = 'AccountError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
    this.siteKey = siteKey; // 服务端要人机验证时带回的 Turnstile 站点密钥
  }
}

// 与服务端 normalizeEmail / normalizeCode 逐字一致；不合法返回空串。
export function normalizeEmail(value) {
  const email = String(value == null ? '' : value).trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : '';
}

export function normalizeCode(value) {
  const code = String(value == null ? '' : value).replace(/[\s-]+/g, '');
  return CODE_RE.test(code) ? code : '';
}

function safeStorage(storage) {
  try { return storage || globalThis.localStorage || null; } catch { return null; }
}

// 本机标记提供断网时的界面线索；真实状态以 /me 为准。
export function readAccountHint(storage) {
  try {
    const value = JSON.parse(safeStorage(storage)?.getItem(ACCOUNT_HINT_KEY) || 'null');
    return value && typeof value.id === 'string' ? value : null;
  } catch { return null; }
}

function writeHint(storage, user) {
  const previous = readAccountHint(storage);
  try {
    const merged = mergeUserProfile(user, storage);
    if (previous?.id === merged.id && previous.profileRevision > merged.profileRevision) return;
    const hint = { id: merged.id, uid: merged.uid ?? null, emailMasked: merged.emailMasked };
    if (merged.displayName) hint.displayName = merged.displayName;
    if (merged.authorUrl) hint.authorUrl = merged.authorUrl;
    if (Number.isSafeInteger(merged.profileRevision)) hint.profileRevision = merged.profileRevision;
    if (merged.profileRevision > 0) {
      hint.avatar = merged.avatar;
      hint.authorUrl = merged.authorUrl || '';
    }
    safeStorage(storage)?.setItem(ACCOUNT_HINT_KEY, JSON.stringify(hint));
  } catch {}
  // 服务端会话已经切换。额度不足或静默拒写时，旧账号标记不再能作为离线身份线索。
  // 仅清理读到的旧值，保留另一页稍后成功写入的新身份。
  if (previous?.id && previous.id !== user.id && readAccountHint(storage)?.id === previous.id) {
    clearAccountHint(storage);
  }
}

export function clearAccountHint(storage) {
  try { safeStorage(storage)?.removeItem(ACCOUNT_HINT_KEY); } catch {}
}

async function send(url, { method = 'POST', body, passive = false, renew = false, fetch: fetchImpl = globalThis.fetch, storage, signal } = {}) {
  const hintId = readAccountHint(storage)?.id;
  const multipart = body instanceof FormData;
  const headers = method === 'POST' && !multipart ? { 'content-type': 'application/json' } : {};
  if (renew) headers['x-account-renew'] = '1';
  if (passive) headers['x-account-passive'] = '1';
  let response;
  try {
    response = await fetchImpl(url, {
      method, signal,
      headers,
      body: method === 'POST' ? (multipart ? body : JSON.stringify(body || {})) : undefined,
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    throw new AccountError('NETWORK', uiText('网络连接失败，检查网络后重试'));
  }
  let data = null;
  try { data = await response.json(); } catch {}
  if (signal?.aborted) throw new AccountError('CANCELLED', uiText('查询已取消'));
  if (response.ok && data?.ok) return data;
  if (response.status === 401) {
    if (readAccountHint(storage)?.id !== hintId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    clearAccountHint(storage);
  }
  const code = typeof data?.code === 'string' ? data.code : (response.status === 404 ? 'UNAVAILABLE' : `HTTP_${response.status}`);
  const message = typeof data?.error === 'string' && data.error ? uiServiceMessage(data.error)
    : code === 'UNAVAILABLE' ? uiText('账号功能暂不可用') : uiText('账号请求失败，过一会儿重试');
  throw new AccountError(code, message, { status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0,
    siteKey: typeof data?.siteKey === 'string' ? data.siteKey : '' });
}

function user(data) {
  if (!data?.user || typeof data.user.id !== 'string') throw new AccountError('BAD_RESPONSE', uiText('账号请求失败，过一会儿重试'));
  return data.user;
}

// 发验证码。返回 { expiresAt, resendAfter }（resendAfter 为秒）。
export async function requestCode(email, purpose = 'login', options = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new AccountError('BAD_EMAIL', uiText('邮箱格式不对'));
  if (!CODE_PURPOSES.includes(purpose)) throw new AccountError('BAD_PURPOSE', uiText('请求内容格式无效'));
  const body = { email: normalized, purpose };
  if (typeof options.turnstileToken === 'string' && options.turnstileToken) body.turnstileToken = options.turnstileToken;
  const data = await send(URLS.code, { ...options, body });
  return { expiresAt: Number(data.expiresAt), resendAfter: Number(data.resendAfter) || 60 };
}

function checkedPair(email, code) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) throw new AccountError('BAD_EMAIL', uiText('邮箱格式不对'));
  const normalizedCode = normalizeCode(code);
  if (!normalizedCode) throw new AccountError('BAD_CODE', uiText('验证码是 6 位数字'));
  return { email: normalizedEmail, code: normalizedCode };
}

// 服务端用 Set-Cookie 返回登录或续期结果。同源页面共用锁，按请求顺序应用这些结果。
function withSessionLock(task, getLocks = () => globalThis.navigator?.locks) {
  const locks = getLocks();
  return locks?.request ? locks.request(SESSION_LOCK, () => task(true)) : task(false);
}

// 填码登录。返回 { user, created }；created 为 true 表示这次新建了账号。
export async function signIn(email, code, options = {}) {
  const body = checkedPair(email, code);
  return withSessionLock(async () => {
    const data = await send(URLS.login, { ...options, body });
    const account = mergeUserProfile(user(data), options.storage);
    writeHint(options.storage, account);
    return { user: account, created: data.created === true };
  }, options.getLocks);
}

// 当前账号；没登录返回 null。账号功能没开时抛出 code 为 UNAVAILABLE 的错误，界面应隐藏入口。
export async function currentUser(options = {}) {
  const initialId = readAccountHint(options.storage)?.id;
  const read = async renew => {
    if (renew && readAccountHint(options.storage)?.id !== initialId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    try {
      const account = mergeUserProfile(user(await send(URLS.me, { ...options, method: 'GET', renew, passive: !renew })), options.storage);
      const latestId = readAccountHint(options.storage)?.id;
      if (latestId !== initialId && latestId !== account.id) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
      writeHint(options.storage, account);
      return account;
    } catch (error) {
      if (error.code === 'SIGNED_OUT') return null;
      throw error;
    }
  };
  return initialId && options.passive !== true ? withSessionLock(read, options.getLocks) : read(false);
}

function assertExpectedAccount(storage, expectedUserId) {
  const hintId = readAccountHint(storage)?.id;
  if (hintId && hintId !== expectedUserId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
}

export async function signOut({ all = false, expectedUserId } = {}, options = {}) {
  const accountId = expectedUserId ?? readAccountHint(options.storage)?.id;
  return withSessionLock(async () => {
    if (options.stillCurrent && !options.stillCurrent()) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    assertExpectedAccount(options.storage, accountId);
    await send(URLS.logout, { ...options, body: { all: all === true, expectedUserId: accountId } });
    assertExpectedAccount(options.storage, accountId);
    clearAccountHint(options.storage);
  }, options.getLocks);
}

export async function changeEmail(email, code, options = {}) {
  const body = checkedPair(email, code);
  const initialId = readAccountHint(options.storage)?.id;
  const accountId = options.expectedUserId ?? initialId;
  const check = () => {
    const latest = readAccountHint(options.storage)?.id;
    if ((initialId && !latest) || (options.stillCurrent && !options.stillCurrent())) {
      throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    }
    assertExpectedAccount(options.storage, accountId);
  };
  return withSessionLock(async () => {
    check();
    const data = await send(URLS.email, { ...options, body });
    check();
    const account = mergeUserProfile(user(data), options.storage);
    if (accountId && account.id !== accountId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    writeHint(options.storage, account);
    return account;
  }, options.getLocks);
}

function cloudProfileBody(data) {
  if (data.avatar?.kind !== 'image') return data;
  const match = /^data:(image\/(?:webp|jpeg));base64,(.+)$/.exec(data.avatar.src);
  if (match) {
    const form = new FormData();
    form.set('profile', JSON.stringify({ ...data, avatar: { kind: 'upload' } }));
    const bytes = Uint8Array.from(atob(match[2]), byte => byte.charCodeAt(0));
    form.set('image', new Blob([bytes], { type: match[1] }), 'avatar');
    return form;
  }
  if (/^\/api\/account\/avatar\?v=[a-f0-9-]{36}$/.test(data.avatar.src)) {
    return { ...data, avatar: { kind: 'keep' } };
  }
  throw new AccountError('BAD_AVATAR', uiText('请重新选择头像图片后再保存'));
}

// 云端返回资料版本时走同步，未启用同步的环境仍保留按账号隔离的本机资料。
export async function updateAccountProfile({ displayName = '', avatar = null, authorUrl } = {}, options = {}) {
  const nameCheck = validateDisplayName(displayName);
  if (!nameCheck.ok) throw new AccountError('BAD_NAME', nameCheck.error);
  const normalizedAvatar = normalizeAvatar(avatar);
  if (avatar && !normalizedAvatar) throw new AccountError('BAD_AVATAR', uiText('头像格式不支持或体积超出上限'));
  const hasAuthorUrl = authorUrl !== undefined;
  const urlCheck = hasAuthorUrl ? validateAuthorUrl(authorUrl) : { ok: true, value: undefined };
  if (!urlCheck.ok) throw new AccountError('BAD_AUTHOR_URL', urlCheck.error);
  const accountId = options.expectedUserId ?? readAccountHint(options.storage)?.id;
  if (!accountId) throw new AccountError('SIGNED_OUT', uiText('登录已过期，重新登录后重试'));

  return withSessionLock(async () => {
    if (options.stillCurrent && !options.stillCurrent()) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
    assertExpectedAccount(options.storage, accountId);
    const revision = options.revision ?? options.user?.profileRevision;
    const useRemote = options.remote ?? Number.isSafeInteger(revision);
    if (useRemote) {
      const payload = {
        displayName: nameCheck.value,
        avatar: normalizedAvatar,
        ...(hasAuthorUrl ? { authorUrl: urlCheck.value } : {}),
        expectedUserId: accountId,
        revision: revision ?? 0,
      };
      const data = await send(URLS.profile, {
        ...options,
        body: cloudProfileBody(payload),
      });
      assertExpectedAccount(options.storage, accountId);
      const account = mergeUserProfile(user(data), options.storage);
      if (account.id !== accountId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
      clearLocalProfile(accountId, options.storage);
      writeHint(options.storage, account);
      return { user: account, savedTo: 'server' };
    }
    const existingLocalUrl = options.user?.authorUrl ?? readLocalProfile(accountId, options.storage)?.authorUrl ?? '';
    const nextAuthorUrl = hasAuthorUrl ? urlCheck.value : existingLocalUrl;
    const stored = writeLocalProfile(accountId, { displayName: nameCheck.value, avatar: normalizedAvatar, authorUrl: nextAuthorUrl }, options.storage);
    if (!stored.ok) throw new AccountError('STORAGE_WRITE_FAILED', stored.error);
    // 本机登录标记和传入的账号都可能带着旧名称；去掉资料字段再合并，才能读到刚存进本机的值。
    const {
      displayName: _name, avatar: _avatar, avatarUrl: _avatarUrl, authorUrl: _url, profileSource: _source, ...baseUser
    } = options.user || readAccountHint(options.storage) || { id: accountId };
    const account = mergeUserProfile({ ...baseUser, id: accountId }, options.storage);
    writeHint(options.storage, account);
    return { user: account, savedTo: 'local' };
  }, options.getLocks);
}

// 本人在 2026 合订本里的位置：{ page 注册页码或 null, works 各篇投稿的编号 }，两样都没有时为 null。
export async function readBoundCard(options = {}) {
  const accountId = options.expectedUserId ?? readAccountHint(options.storage)?.id;
  assertExpectedAccount(options.storage, accountId);
  const data = await send(URLS.bound, { ...options, method: 'GET', passive: true });
  if (data.userId !== accountId) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换'));
  const valid = no => Number.isSafeInteger(no) && no > 0;
  const page = valid(data.card?.page) ? data.card.page : null;
  const works = Array.isArray(data.card?.works) ? data.card.works.filter(valid) : [];
  return page || works.length ? { page, works } : null;
}

export async function deleteAccount(email, code, options = {}) {
  const pair = checkedPair(email, code);
  const withdrawSubmissions = options.withdrawSubmissions === true;
  const accountId = options.expectedUserId ?? readAccountHint(options.storage)?.id;
  assertExpectedAccount(options.storage, accountId);
  let data = await send(URLS.delete, { ...options, body: { ...pair, withdrawSubmissions } });
  // 账号下投稿多时服务端分批撤回或转匿名，按续办凭据接着发，直到注销完成。
  while (data.continuation) {
    assertExpectedAccount(options.storage, accountId);
    data = await send(URLS.delete, { ...options, body: { email: pair.email, withdrawSubmissions, continuation: data.continuation } });
  }
  assertExpectedAccount(options.storage, accountId);
  clearLocalProfile(accountId, options.storage);
  clearAccountHint(options.storage);
  return { snapshotsRemoved: Number(data.snapshotsRemoved) || 0 };
}

// 待认领角标只看归属键。同账号查询进行中又收到回执时，等这轮分页结束再统一补读。
// 面板本身有独立的取消与重试周期，不能复用角标请求。
const claimReads = new Map();
export function listAccountSubmissions(options = {}) {
  const user = options.expectedUserId;
  if (!options.keysOnly || !user || options.signal) return readSubmissionPages(options);
  const active = claimReads.get(user);
  if (active) {
    active.dirty = true;
    return active.promise;
  }
  const entry = { dirty: false };
  claimReads.set(user, entry);
  entry.promise = Promise.resolve().then(async () => {
    try {
      let rows;
      do {
        entry.dirty = false;
        rows = await readSubmissionPages(options);
      } while (entry.dirty);
      return rows;
    } finally { claimReads.delete(user); }
  });
  return entry.promise;
}

async function readSubmissionPages(options) {
  const submissions = [];
  const cursors = new Set();
  let owner = options.expectedUserId;
  let cursor = '';
  do {
    const query = new URLSearchParams();
    if (options.keysOnly) query.set('keys', '1');
    if (cursor) query.set('cursor', cursor);
    const url = URLS.submissions + (query.toString() ? '?' + query : '');
    const page = await send(url, { ...options, method: 'GET' });
    if (typeof page.userId !== 'string' || !Array.isArray(page.submissions)) {
      throw new AccountError('BAD_RESPONSE', uiText('投稿列表读取失败，重新打开「我的投稿」重试'));
    }
    if (owner && page.userId !== owner) throw new AccountError('ACCOUNT_CHANGED', uiText('登录账号已更换，重新打开「我的投稿」'));
    owner = page.userId;
    submissions.push(...page.submissions);
    cursor = page.nextCursor;
    if (cursor && (typeof cursor !== 'string' || cursors.has(cursor))) {
      throw new AccountError('BAD_RESPONSE', uiText('投稿列表读取失败，重新打开「我的投稿」重试'));
    }
    cursors.add(cursor);
  } while (cursor);
  return submissions;
}

export async function claimAccountSubmissions(items, options = {}) {
  const { expectedUserId } = options;
  const data = await send(URLS.claim, { ...options, body: { items, expectedUserId } });
  if (!Array.isArray(data.results)) throw new AccountError('BAD_RESPONSE', uiText('认领结果读取失败，重新打开「我的投稿」查看'));
  return data.results;
}

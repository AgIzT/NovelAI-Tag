// 管理口令只存在当前标签页（sessionStorage），关标签页即退出；键名与旧审核页相同，两个后台之间不用重新登录。

import { checkSubmission, confirmFeedback, matchesMutation, unknownResult } from '@site/admin/save-results.js';

const KEY = 'strings-admin-token';

function storage(name, method, ...args) {
  try { return globalThis[name]?.[method](...args); } catch { return null; }
}

// 旧版本曾把口令写进永久存储，打开新后台时顺手清掉。
storage('localStorage', 'removeItem', KEY);

export const token = () => storage('sessionStorage', 'getItem', KEY) || '';
let session = 0;
export const sessionId = () => session;
export const setToken = value => { session++; storage('sessionStorage', 'setItem', KEY, value || ''); };
export const clearToken = () => { session++; storage('sessionStorage', 'removeItem', KEY); };

function ensureCurrent(id) {
  if (id !== session) throw new DOMException('会话已结束', 'AbortError');
}

let onUnauthorized = () => {};
export function handleUnauthorized(callback) { onUnauthorized = callback; }

export class ApiError extends Error {
  constructor(message, { status = 0, data = {} } = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function adminApi(path, { method = 'GET', body, signal } = {}) {
  const id = session;
  let response;
  try {
    response = await fetch(path, {
      method, signal,
      headers: { authorization: 'Bearer ' + token(), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    ensureCurrent(id);
    if (signal?.aborted) throw error;
    throw Object.assign(new ApiError('网络中断'), { uncertain: method === 'POST' });
  }
  const data = await response.json().catch(() => null) ?? {};
  ensureCurrent(id);
  if (response.status === 401) {
    clearToken();
    onUnauthorized(data.error);
    throw new ApiError(data.error || '管理口令无效，重新填写后点「进入后台」', { status: 401, data });
  }
  if (!response.ok || data.ok === false) throw new ApiError(data.error || '服务器返回 ' + response.status, { status: response.status, data });
  if (path === '/api/admin/birthday-messages' ? typeof data.enabled !== 'boolean' : data.ok !== true) {
    if (method === 'POST') throw unknownResult();
    throw new ApiError('没有收到完整数据，请刷新后重试');
  }
  return data;
}

const query = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== '' && value != null) search.set(key, value);
  const text = search.toString();
  return text ? '?' + text : '';
};

export const v2 = (route, params = {}, options) => adminApi('/api/admin/v2/' + route + query(params), options);
export async function v2Post(route, body = {}) {
  try {
    return await sendV2(route, body);
  } catch (error) {
    if ((route === 'link' || route === 'unlink') && (error.uncertain || error.status >= 500)) {
      throw Object.assign(new ApiError('关联结果未确认，请刷新账号归属再操作', { status: error.status }), { uncertain: true });
    }
    throw error;
  }
}

async function sendV2(route, body) {
  const data = await adminApi('/api/admin/v2/' + route, { method: 'POST', body });
  if (route.startsWith('submissions/')) return checkSubmission(route.split('/')[1], body, data);
  if (route === 'topic') return checkSubmission('topic', body, data);
  const valid = {
    moderation: () => data.moderation?.mode === body.mode,
    'moderation/rerun': () => Array.isArray(data.rerun) && !!data.moderation,
    'amendment-moderation': () => data.amendmentModeration?.mode === body.mode,
    'nsfw-zone': () => data.nsfwZone?.enabled === body.enabled,
    amendments: () => data.id === body.id && Array.isArray(data.items) && Number.isInteger(data.total),
    merge: () => body.ids.includes(data.item?.id) && Array.isArray(data.items) && body.ids.every(id => data.items.some(item => item.id === id)),
    split: () => data.item?.id === body.id && Array.isArray(data.items),
    link: () => Array.isArray(data.linked) && Array.isArray(data.blocked) && data.owners
      && body.ids.every(id => data.linked.includes(id) ? data.owners[id]?.uid === body.uid : data.blocked.some(entry => entry.id === id)),
    unlink: () => data.id === body.id && data.account?.uid === body.uid,
    uid: () => data.from === body.uid && data.to === body.to && data.account?.uid === body.to,
  }[route.startsWith('amendments/') ? 'amendments' : route];
  if (valid && !valid()) throw unknownResult();
  return data;
}

export async function submissionAction(action, body, { retry = false } = {}) {
  if (action === 'batch' && body.expectedReviewVersions && body.action !== 'purge') return reviewBatch(body, retry);
  try {
    return await v2Post('submissions/' + action, body);
  } catch (error) {
    // 公开同步中断时，显式重试会修复投影并返回状态已变化。只认当初提交的那一版及其公开内容。
    const uncertain = error.uncertain || error.status >= 500 || (retry && error.status === 409);
    if ((!uncertain && error.status !== 409) || !['approve', 'publish', 'update', 'params', 'reject', 'unpublish', 'delete', 'restore'].includes(action)) throw error;
    let data;
    try { data = await v2('submission', { id: body.id, checkPublic: 1 }); }
    catch (readError) {
      if (readError.status === 401 || readError.name === 'AbortError') throw readError;
      throw unknownResult();
    }
    if (uncertain && matchesMutation(action, data, body)) return { ...data, action };
    const item = data.item;
    if (item?.id === body.id && item.reviewVersion && item.reviewVersion !== body.expectedReviewVersion
      && Array.isArray(item.images) && data.publicSynced === true) {
      throw Object.assign(new ApiError('稿件已变化，请核对最新内容后再操作', { status: 409 }), { current: item });
    }
    throw error.uncertain ? unknownResult() : error;
  }
}

// 批量操作可能只有部分提交，也可能整批已经提交但公开投影或回执中断。
// 只核对不确定的条目。版本已变时带回当前状态，不能拿调用前的快照覆盖新稿。
async function reviewBatch(body, retry) {
  let data;
  try {
    data = await v2Post('submissions/batch', body);
  } catch (error) {
    if (!error.uncertain && !(error.status >= 500)) throw error;
    data = { succeeded: [], failed: body.ids.map(id => ({ id, error: error.message, uncertain: true })) };
  }
  const check = data.failed.filter(row => row.uncertain || row.status >= 500 || [404, 409].includes(row.status));
  if (!check.length) return data;
  let read;
  try {
    read = await v2('review-results', { ids: check.map(row => row.id).join(',') });
    if (!Array.isArray(read.items) || !Array.isArray(read.missing) || !Array.isArray(read.publicSynced)) throw unknownResult();
  } catch (error) {
    if (error.status === 401 || error.name === 'AbortError') throw error;
    read = { items: [], missing: [], publicSynced: [] };
  }
  const succeeded = data.succeeded.slice();
  const failed = data.failed.filter(row => !check.includes(row));
  for (const row of check) {
    const id = row.id;
    const item = read.items.find(entry => entry?.id === id && entry.reviewVersion && Array.isArray(entry.images));
    const previous = body.expectedReviewVersions[id];
    const actual = { item, publicSynced: read.publicSynced.includes(id) };
    const request = { ...body, id, expectedReviewVersion: previous };
    if (read.missing.includes(id)) {
      failed.push({ id, missing: true, error: '稿件已永久删除' });
    } else if (!item || !actual.publicSynced || (item.reviewVersion === previous && (row.uncertain || row.status >= 500))) {
      failed.push({ id, item, unconfirmed: true, error: '保存或公开同步未确认' });
    } else if ((retry || row.uncertain || row.status >= 500) && matchesMutation(body.action, actual, request)) {
      succeeded.push({ id, item });
    } else {
      failed.push({ id, item, error: item.reviewVersion !== previous ? '稿件已变化，请重新核对' : row.error });
    }
  }
  const result = { succeeded, failed };
  const unresolved = failed.filter(row => row.unconfirmed);
  if (unresolved.length) throw Object.assign(new Error(`${unresolved.length} 篇保存或公开同步未确认，请在「未保存」里重试`),
    { uncertain: true, partial: result });
  return result;
}

export function saveFeedback(item, draft) {
  const body = { id: item.id, action: 'update', sourceStatus: item.status, expectedEditVersion: item.editVersion,
    progressStatus: draft.progress, adminReply: draft.reply, publicVisible: draft.public };
  return confirmFeedback(body, () => adminApi('/api/admin/feedback-decide', { method: 'POST', body }), adminApi);
}
export async function deleteFeedback(item) {
  const data = await adminApi('/api/admin/feedback-delete', { method: 'POST', body: { id: item.id, status: item.status } });
  if (data.id !== item.id || data.status !== item.status) throw unknownResult();
  return data;
}

// 生日留言接口没有 ok 字段，enabled=false 表示这边没开。
export async function birthdayApi(body, signal) {
  const data = await adminApi('/api/admin/birthday-messages', body === undefined ? { signal } : { method: 'POST', body });
  if (data.enabled === false) throw new ApiError('留言墙接口没有开启', { status: 503, data });
  if (body && (body.action === 'wall' ? data.wall !== body.on : data.changed !== true)) throw unknownResult();
  if (!body && (!Array.isArray(data.messages) || !data.counts)) throw new ApiError('没有收到完整的留言数据');
  return data;
}

async function assetResponse(key, signal) {
  const id = session;
  const response = await fetch('/api/admin/community/asset?key=' + encodeURIComponent(key), {
    headers: { authorization: 'Bearer ' + token() }, signal,
  });
  ensureCurrent(id);
  if (response.status === 401) {
    clearToken();
    onUnauthorized();
    throw new ApiError('管理口令无效，重新填写后点「进入后台」', { status: 401 });
  }
  if (!response.ok) throw new ApiError('图片加载失败', { status: response.status });
  return response;
}

export const fetchAsset = async (key, signal) => (await assetResponse(key, signal)).blob();

// 只读文件开头的 bytes 个字节，够看生成参数就停，不把整张原图下完（单张可到 50 MB）。
export async function fetchAssetHead(key, bytes, signal) {
  const reader = (await assetResponse(key, signal)).body.getReader();
  const parts = [];
  for (let size = 0; size < bytes;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
  }
  reader.cancel().catch(() => {});
  return new Blob(parts).arrayBuffer();
}

// 管理口令只存在当前标签页（sessionStorage），关标签页即退出；键名与旧审核页相同，两个后台之间不用重新登录。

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
    throw new ApiError('网络中断', { status: 0 });
  }
  const data = await response.json().catch(() => ({}));
  ensureCurrent(id);
  if (response.status === 401) {
    clearToken();
    onUnauthorized(data.error);
    throw new ApiError(data.error || '管理口令无效，重新填写后点「进入后台」', { status: 401, data });
  }
  if (!response.ok || data.ok === false) throw new ApiError(data.error || '服务器返回 ' + response.status, { status: response.status, data });
  return data;
}

const query = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== '' && value != null) search.set(key, value);
  const text = search.toString();
  return text ? '?' + text : '';
};

export const v2 = (route, params = {}, options) => adminApi('/api/admin/v2/' + route + query(params), options);
export const v2Post = (route, body = {}) => adminApi('/api/admin/v2/' + route, { method: 'POST', body });

export const submissionAction = (action, body) => v2Post('submissions/' + action, body);

export const saveFeedback = (item, draft) => adminApi('/api/admin/feedback-decide', {
  method: 'POST',
  body: { id: item.id, action: 'update', sourceStatus: item.status, progressStatus: draft.progress, adminReply: draft.reply, publicVisible: draft.public },
});
export const deleteFeedback = item => adminApi('/api/admin/feedback-delete', { method: 'POST', body: { id: item.id, status: item.status } });

// 生日留言接口没有 ok 字段，enabled=false 表示这边没开。
export async function birthdayApi(body, signal) {
  const data = await adminApi('/api/admin/birthday-messages', body === undefined ? { signal } : { method: 'POST', body });
  if (data.enabled === false) throw new ApiError('留言墙接口没有开启', { status: 503, data });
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

/* 绘集的译名分片，格式与 tag_zh/<书 id>.json 相同。
   投稿随时在变，不跟数据版本走：由翻译服务整份更新，灯箱、中转站和中文搜索共用这一份。 */
const PATH = '/api/community-zh';
const FRESH_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 8000;

let loaded = null; // { data, at }；data 为 null 表示这个环境没有该接口（离线版）
let pending = null;

export function isCommunityZhFresh() {
  return Boolean(loaded) && Date.now() - loaded.at < FRESH_MS;
}

/* 临时故障抛错，由调用方按各自的重试规则处理；上一份已显示的译名不受影响。 */
export function loadCommunityZh() {
  if (isCommunityZhFresh()) return Promise.resolve(loaded.data);
  pending ??= read().finally(() => { pending = null; });
  return pending;
}

async function read() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(PATH, { credentials: 'same-origin', signal: controller.signal });
    if (!response.ok && response.status !== 404) throw new Error(`绘集译名加载失败 (${response.status})`);
    loaded = { data: response.ok ? await response.json() : null, at: Date.now() };
    return loaded.data;
  } finally {
    clearTimeout(timer);
  }
}

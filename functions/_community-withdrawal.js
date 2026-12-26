// 作者撤回先登记，再条件写权威稿件。公开快照更新前，只复核正在撤回的作品。
// 只登记曾公开的 ID、预期记录版本与本次操作号，不保存作者凭据、图片或正文。
import { readWithdrawalVersions } from './_store.js';

const KEY = 'community/settings/withdrawals-v1.json';
const lastRepair = new WeakMap();

async function readList(bucket, expected = false) {
  const object = await bucket.get(KEY);
  if (!object && expected) throw new Error('撤回同步记录暂时不可读取');
  if (!object) return { etag: '', items: [] };
  const { items, retryAt = 0 } = await object.json();
  if (!Array.isArray(items) || items.some(item => !/^[a-f0-9-]{8,40}$/i.test(item?.id) ||
      !Number.isSafeInteger(item.revision) || item.revision < 1 || typeof item.token !== 'string')) {
    throw new Error('撤回同步记录暂时不可读取');
  }
  return { etag: object.etag, items, retryAt };
}

function writeList(bucket, etag, items, retryAt = 0) {
  return bucket.put(KEY, JSON.stringify({ epoch: crypto.randomUUID(), items, retryAt }), {
    // 元数据只放计数，容量与待同步篇数无关。
    customMetadata: { pending: String(items.length) },
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'no-store' },
    onlyIf: etag ? { etagMatches: etag } : new Headers({ 'if-none-match': '*' }),
  });
}

// 首建、追加和结清共用条件写。结清也保留新版本，别的机房尚未过期的缓存才能辨认旧快照。
async function changeList(bucket, change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { etag, items, retryAt } = await readList(bucket);
    const next = change(items);
    if (next.length === items.length) return;
    const stored = await writeList(bucket, etag, next, next.length ? retryAt : 0);
    if (stored) return;
  }
  throw new Error('撤回同步记录已更新，请重试');
}

export async function beginWithdrawal(env, found) {
  const item = { id: found.record.id, revision: (found.canonical ? found.revision : 0) + 1, token: crypto.randomUUID() };
  try {
    await changeList(env.STRINGS_BUCKET, items => [...items, item]);
    return item;
  } catch (error) {
    // 标记写入成功但响应丢失时，尚未尝试改稿。只清本次操作号，不碰并发撤回。
    await finishWithdrawals(env, [item]);
    throw error;
  }
}

export async function finishWithdrawals(env, settled) {
  if (!settled?.length) return;
  const tokens = new Set(settled.map(item => item.token));
  try { await changeList(env.STRINGS_BUCKET, items => items.filter(item => !tokens.has(item.token))); }
  catch { console.warn('撤回同步标记待下次重建后结清'); }
}

// 常态只读对象头。异常时按稿件核实，读不到某篇只隐藏这一篇。操作仍在写、响应丢失或
// 有更晚的恢复/批准时，绝不重放撤回，只允许在读取权威版本后重建当前公开列表。
export async function withdrawalState(env) {
  const bucket = env.STRINGS_BUCKET;
  const head = await bucket.head(KEY);
  const hidden = new Set(), settled = [];
  if (!head || head.customMetadata?.pending === '0') return { etag: head?.etag || '', pending: false, hidden, settled };
  const { etag, items, retryAt } = await readList(bucket, true);
  const ids = [...new Set(items.map(item => item.id))];
  const versions = new Map();
  for (let i = 0; i < ids.length; i += 20) {
    const batch = await readWithdrawalVersions(env, ids.slice(i, i + 20)).catch(() => []);
    for (const [id, row] of batch) versions.set(id, row);
  }
  for (const item of items) {
    const current = versions.get(item.id);
    // 首次迁入 R2 权威目录的旧稿，登记后、落库前还没有版本。
    if (current === null && item.revision === 1) continue;
    if (!current?.public) hidden.add(item.id);
    if (current?.revision >= item.revision) settled.push(item);
  }
  return { etag, items, retryAt, pending: !!(hidden.size || settled.length), hidden, settled };
}

// 只有已落地的操作可触发补建。各机房用同一版本竞争 30 秒重试窗口，只有一方会扫库。
export function scheduleWithdrawalRepair(context, state, rebuild) {
  if (!state.settled.length || typeof context.waitUntil !== 'function' || Date.now() < state.retryAt) return;
  const bucket = context.env.STRINGS_BUCKET, last = lastRepair.get(bucket);
  if (last?.etag === state.etag && Date.now() - last.at < 30_000) return;
  lastRepair.set(bucket, { etag: state.etag, at: Date.now() });
  const repair = async () => {
    const acquired = await writeList(bucket, state.etag, state.items, Date.now() + 30_000);
    if (acquired) await rebuild(context.env);
  };
  context.waitUntil(repair().catch(() => console.warn('撤回后的公开列表仍待同步')));
}

// 凭据状态和账号列表均可接续中断的同步。普通状态查询不读取标记，也不触发重建。
export async function repairOwnerWithdrawals(env, records, rebuild) {
  const ids = records.filter(record => record.withdrawnAt && (record.previousStatus === 'approved' ||
    record.wasPublished || record.publishedAt || record.firstPublishedAt)).map(record => record.id);
  if (!ids.length) return new Set();
  let pending = new Set(ids);
  try {
    const state = await withdrawalState(env);
    pending = new Set(ids.filter(id => state.hidden.has(id)));
    if (pending.size) await rebuild(env);
    return new Set();
  } catch { return pending; }
}

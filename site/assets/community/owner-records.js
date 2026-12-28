import { uiServiceMessage } from '../app/ui-service-message.js';
import { t as uiText } from '../app/ui-language.js';
import { claimAccountSubmissions } from '../app/account-client.js';
import { submissionAccountState } from '../app/account-slots.js';

const PREFIX = 'fadian-community-owner-v1:';
const memory = new Map();
let lastClaimUser = null;
const claimOutcomes = new Map();

function receiptsChanged() {
  globalThis.document?.dispatchEvent(new Event('community:receipts-changed'));
}

export function saveOwnerRecord(record, { deferNotice } = {}) {
  memory.set(record.id, record);
  try {
    globalThis.localStorage.setItem(PREFIX + record.id, JSON.stringify(record));
    return true;
  } catch {
    if (!record.thumbnail) return false;
    try {
      const {thumbnail, ...receipt} = record;
      globalThis.localStorage.setItem(PREFIX + record.id, JSON.stringify(receipt));
      return true;
    } catch { return false; }
  } finally {
    if (deferNotice) deferNotice(receiptsChanged);
    else receiptsChanged();
  }
}

// 服务器确认已移除或永久删除的稿，清理这篇的本机管理凭据。
export function forgetOwnerRecord(id) {
  memory.delete(id);
  claimOutcomes.delete(id);
  try { globalThis.localStorage.removeItem(PREFIX + id); } catch {}
  receiptsChanged();
}

export function ownerRecords() {
  const records = new Map(memory);
  try {
    const storage = globalThis.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(PREFIX)) continue;
      let row;
      try { row = JSON.parse(storage.getItem(key)); } catch { continue; }
      if (row?.id && key === PREFIX + row.id && typeof row.ownerToken === 'string' && row.ownerToken) records.set(row.id, row);
    }
  } catch {}
  return records;
}

export function pendingClaimRecords(accountRows, receipts = ownerRecords()) {
  const linked = new Set(accountRows.map(row => row.id));
  const userId = submissionAccountState().user?.id;
  return [...receipts.values()].filter(row => !linked.has(row.id)
    && !(userId && lastClaimUser === userId && claimOutcomes.has(row.id)));
}

// 只处理用户刚确认的凭据。跨标签切换账号时，服务端也核对本次确认的账号。
export async function claimOwnerRecords(records, userId, onBatch) {
  const results = [];
  for (let offset = 0; offset < records.length; offset += 50) {
    if (submissionAccountState().user?.id !== userId) throw new Error(uiText('账号已切换，重新打开「我的投稿」后再加入。'));
    const items = records.slice(offset, offset + 50).map(({id, ownerToken}) => ({id, ownerToken}));
    const batch = await claimAccountSubmissions(items, { expectedUserId: userId });
    if (lastClaimUser !== userId) { claimOutcomes.clear(); lastClaimUser = userId; }
    for (const result of batch) claimOutcomes.set(result.id, result.status);
    results.push(...batch);
    onBatch?.(batch);
    receiptsChanged();
  }
  return results;
}

export function claimOutcomeLabel(status) {
  return {linked:uiText('已加入账号'), other_account:uiText('已在另一个账号下'), invalid:uiText('凭据失效')}[status] || uiText('未加入账号');
}

// extra 并进请求体，例如编辑时的 { fields }。
export async function ownerAction(record, action, extra = {}, { signal } = {}) {
  const { uploadKey, ...body } = extra;
  const response = await fetch('/api/community-owner', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', ...(record.ownerToken ? { Authorization: 'Bearer ' + record.ownerToken } : {}),
      ...(uploadKey && { 'Idempotency-Key': uploadKey }) },
    body: JSON.stringify({...body, id: record.id, action}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) {
    const error = new Error(uiServiceMessage(result.error) || uiText('暂时无法查询或更新投稿，请稍后重试。'));
    error.code = typeof result.code === 'string' ? result.code : '';
    throw error;
  }
  return result;
}

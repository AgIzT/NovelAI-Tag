const PREFIX = 'fadian-community-owner-v1:';
const memory = new Map();

export function saveOwnerRecord(record) {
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
  }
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

export async function ownerAction(record, action, comment) {
  const response = await fetch('/api/community-owner', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + record.ownerToken },
    body: JSON.stringify({id: record.id, action, ...(comment === undefined ? {} : {comment})}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok) throw new Error(result.error || '暂时无法查询或更新投稿，请稍后重试。');
  return result;
}

import { isV2Release } from './data-release.js';

export const CARD_BATCH_LIMIT = 16;
export function validCardKey(book, entry) {
  return typeof book === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(book)
    && typeof entry === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(entry);
}

// 一个批次只对应一个数据版本。行内是书、词条、成功复制次数、主动新增收藏次数。
export function parseCardBatch(value) {
  if (!value || value.v !== 1 || Object.keys(value).length !== 3 || !isV2Release(value.r)
    || !Array.isArray(value.a) || !value.a.length || value.a.length > CARD_BATCH_LIMIT) return null;
  const seen = new Set();
  let actions = 0;
  for (const row of value.a) {
    if (!Array.isArray(row) || row.length !== 4) return null;
    const [book, entry, copies, adds] = row;
    if (!validCardKey(book, entry) || !Number.isInteger(copies) || !Number.isInteger(adds)
      || copies < 0 || adds < 0 || copies + adds === 0) return null;
    const key = book + '/' + entry;
    actions += copies + adds;
    if (actions > CARD_BATCH_LIMIT || seen.has(key)) return null;
    seen.add(key);
  }
  return { release: value.r, rows: value.a, actions };
}

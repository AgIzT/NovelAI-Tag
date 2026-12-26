import { stripNaiDefaultTags } from '../app/nai-default-tags.js';

// 返图只来自投稿者明确保存的关系。同串只是提示词相同，不参与返图数、署名或通知。
const indexes = new WeakMap();
const tidy = s => String(s ?? '').trim().replace(/\s+/g, ' ').replace(/\s*[,，]\s*/g, ',').replace(/,+$/, '');
export const returnZone = entry => Boolean(entry.nsfw || ['nsfw', 'r18', 'restricted'].includes(entry.rating));

export function fullPromptKey({ tags, negative, characterPrompts }) {
  const main = tidy(stripNaiDefaultTags(tags));
  const slots = (Array.isArray(characterPrompts) ? characterPrompts : [])
    // NAI 会略过空角色，保留原编号，避免把 char2 当成 char1。
    .map((c, i) => [tidy(typeof c === 'string' ? c : c?.prompt), tidy(c?.negative),
      /^char[1-9]\d*$/i.test(c?.label) ? c.label.toLowerCase() : 'char' + (i + 1)])
    .filter(([pos, neg]) => pos || neg);
  return main || slots.some(([pos]) => pos) ? JSON.stringify([main, tidy(negative), slots]) : '';
}

// 公开快照与归一后的词条均能使用。逐图空值不回填，非首图封面不改变缺省值。
export function workPrompts(entry) {
  const base = entry.communityPromptDefaults || entry;
  return (entry.images?.length ? entry.images : [null]).map(img => ({
    tags: img?.rawTag ?? base.tags,
    negative: img?.negative ?? base.negative,
    characterPrompts: img?.characterPrompts ?? base.characterPrompts,
  }));
}

function byDate(a, b) {
  return (b.firstPublishedAt || b.createdAt || 0) - (a.firstPublishedAt || a.createdAt || 0)
    || String(a.id).localeCompare(String(b.id));
}

function relationIndex(entries) {
  if (indexes.has(entries)) return indexes.get(entries);
  const index = new Map(), groups = new Map();
  for (const item of entries) {
    if (!item?.communityId || item.rating === 'r18g') continue;
    const row = { item, sources: [], returns: [], groups: [] };
    index.set(item.communityId, row);
    // 用原串作键，避免把不同参数的作品因为哈希碰撞并到一起。构建后不保留原串键。
    for (const key of new Set(workPrompts(item).map(fullPromptKey))) {
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      const group = groups.get(key);
      group.push(item);
      row.groups.push(group);
    }
  }
  for (const row of index.values()) {
    for (const id of new Set(row.item.returnSourceIds || [])) {
      const source = index.get(id);
      if (!source || source === row || returnZone(source.item) !== returnZone(row.item)) continue;
      if (row.item.authorUid && row.item.authorUid === source.item.authorUid) continue;
      source.returns.push(row.item);
      row.sources.push(source.item);
    }
  }
  indexes.set(entries, index);
  return index;
}

// 可见范围会随用户的屏蔽、分区开关而变，不缓存过滤后的结果。
// 套图只展示直接重合的作品，A 与 B、B 与 C 有相同图片不代表 A 与 C 相同。
export function relationsFor(entry, entries, visible = () => true) {
  const row = entry?.communityId && entries?.length && relationIndex(entries).get(entry.communityId);
  if (!row || !visible(row.item)) return { sources: [], returns: [], peers: [] };
  const peers = new Set();
  for (const group of row.groups) {
    for (const other of group) {
      if (other !== row.item && returnZone(row.item) === returnZone(other)) peers.add(other);
    }
  }
  return {
    sources: row.sources.filter(visible).sort(byDate),
    returns: row.returns.filter(visible).sort(byDate),
    peers: [...peers].filter(visible).sort(byDate),
  };
}

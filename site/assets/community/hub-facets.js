import { t as uiText } from '../app/ui-language.js';
import { communityAuthorKey } from '../app/community-codex.js';
import { COMMUNITY_CATEGORIES, COMMUNITY_PRESET_TAGS, LOCAL_UNKNOWN, MODEL_GROUPS, isLocalModel } from './constants.js';

function popularAuthors(list) {
  const groups = new Map();
  for (const entry of list) {
    const key = communityAuthorKey(entry);
    if (!key || !entry.author) continue;
    const current = groups.get(key);
    if (current) current.count += 1;
    else {
      const uid = entry.authorUid || null;
      groups.set(key, { key, name: entry.author, uid, note: uid ? '#' + uid : uiText('(历史)'), count: 1 });
    }
  }
  const top = [...groups.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || (a.uid || 0) - (b.uid || 0))
    .slice(0, 8);
  const byName = new Map();
  for (const item of top) {
    const sameName = byName.get(item.name);
    if (sameName) sameName.push(item);
    else byName.set(item.name, [item]);
  }
  const showNote = new Set(top.filter(item => byName.get(item.name).length > 1));
  // 附上身份后仍可能撞到另一人的完整昵称，撞到的项也显示身份。
  for (const item of showNote) {
    for (const match of byName.get(item.name + ' ' + item.note) || []) showNote.add(match);
  }
  return top.map(item => ({ value: item.key, label: item.name, note: showNote.has(item) ? item.note : '' }));
}

function counts(list, listOf) {
  const out = new Map();
  for (const entry of list) for (const value of listOf(entry)) if (value) out.set(value, (out.get(value) || 0) + 1);
  return out;
}
function popularArtists(list, listOf) {
  return [...counts(list, listOf)].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
    .map(([value]) => ({ value, label: value }));
}
// NovelAI 按版本从新到旧，本地模型按篇数、认不出底模的排最后；两个以上的本地家族前面再给一个「本地模型」总项。
function modelFilters(list, models, modelFilterLabel) {
  const found = counts(list, models);
  const chip = value => ({ value, label: modelFilterLabel(value), note: String(found.get(value) || 0) });
  const nai = MODEL_GROUPS[0].models.filter(model => found.has(model));
  const rank = model => (model === LOCAL_UNKNOWN ? 1 : isLocalModel(model) ? 0 : 2);
  const others = [...found.keys()].filter(model => !nai.includes(model))
    .sort((a, b) => rank(a) - rank(b) || found.get(b) - found.get(a) || a.localeCompare(b));
  if (others.filter(isLocalModel).length > 1) {
    found.set('local', list.filter(entry => [...models(entry)].some(isLocalModel)).length);
    others.unshift('local');
  }
  return [...nai, ...others].map(chip);
}
function popularTags(list, excludeTopicTag = '') {
  const tagCounts = counts(list, entry => entry.communityTags || []);
  if (excludeTopicTag) tagCounts.delete(excludeTopicTag);
  const preset = COMMUNITY_PRESET_TAGS.filter(tag => (tagCounts.get(tag) || 0) > 0);
  const rest = [...tagCounts.entries()]
    .filter(([tag]) => !preset.includes(tag))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
  return [...preset, ...rest].slice(0, 8);
}

// 只在分区、可见范围或作品版本变化时统计。选中条件在此之后叠加，计数不随组合筛选缩水。
export function buildHubFacets(list, { models, modelFilterLabel, names, topic }) {
  const categories = counts(list, entry => entry.path.slice(0, 1));
  return {
    categories: COMMUNITY_CATEGORIES.map(value => ({ value, count: categories.get(value) || 0 })),
    models: modelFilters(list, models, modelFilterLabel),
    tags: popularTags(list, topic),
    artists: popularArtists(list, names),
    authors: popularAuthors(list),
  };
}

import { t as uiText } from '../app/ui-language.js';
import { stripNaiDefaultTags } from '../app/nai-default-tags.js';
import { fullPromptKey, returnZone, workPrompts } from './return-relations.js';

export const RETURN_THRESHOLD = 78;
export const RETURN_MIN_WORDS = 40;
const catalogs = new WeakMap();
const published = entry => Number(entry.firstPublishedAt || entry.createdAt) || 0;
const isStyle = entry => entry.communityTags?.includes('纯画师串') === true;

export function returnWords({ tags, characterPrompts }) {
  const text = [stripNaiDefaultTags(tags), ...(characterPrompts || []).map(c =>
    typeof c === 'string' ? c : c?.prompt || '')].join('\n');
  return text.toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fa5]/g) || [];
}

// 连续五词仅用于定位画风区段。在去重前删掉命中的整段，避免误删正文中单独出现的同名词。
export function styleDictionary(sources) {
  const starts = new Map();
  for (const entry of sources) {
    if (!isStyle(entry) || returnZone(entry) || entry.rating === 'r18g') continue;
    for (const image of workPrompts(entry)) {
      const words = returnWords(image);
      for (let i = 0; i + 5 <= words.length; i++) {
        if (!starts.has(words[i])) starts.set(words[i], new Set());
        starts.get(words[i]).add(words.slice(i + 1, i + 5).join(' '));
      }
    }
  }
  return starts;
}

export function wordFeatures(prompt, styles) {
  const words = returnWords(prompt);
  const kept = new Set();
  let end = 0, count = 0;
  for (let i = 0; i < words.length; i++) {
    const start = styles.get(words[i]);
    if (start && i + 5 <= words.length && start.has(words.slice(i + 1, i + 5).join(' '))) end = i + 5;
    if (i >= end) {
      kept.add(words[i]);
      count++;
    }
  }
  return { words: kept, count, key: fullPromptKey(prompt) };
}

export function wordScore(a, b) {
  if (!a.words.size || !b.words.size) return 0;
  if (a.words.size > b.words.size) [a, b] = [b, a];
  let shared = 0;
  for (const word of a.words) if (b.words.has(word)) shared++;
  return 200 * shared / (a.words.size + b.words.size);
}

// 发布列表按快照替换。把每张图的分词留在当前快照内，输入时只重算用户这一侧。
function catalogFor(entries) {
  if (!catalogs.has(entries)) catalogs.set(entries, { styles: styleDictionary(entries), works: new WeakMap() });
  return catalogs.get(entries);
}

export function matchReturnWorks(entries, draft, { uid, owned, visible = () => true, aliases } = {}) {
  if (!entries?.length) return [];
  const index = catalogFor(entries);
  const input = wordFeatures({
    tags: draft.prompt, negative: draft.negative, characterPrompts: draft.characterPrompts,
  }, index.styles);
  const mine = draft.excludeId && entries.find(entry => entry.id === draft.excludeId);
  const before = Number(draft.before) || (mine && published(mine)) || Infinity;
  // 合并后公开 ID 变为套图，编辑稿仍保留被并入的旧 ID，以便拆回。
  // 已标注的来源可能晚于合并后的作品，只为展示已有关系放宽时间条件。
  const linked = new Map();
  for (const id of draft.returnSourceIds || []) {
    const target = aliases?.[id] || id;
    if (!linked.has(target)) linked.set(target, []);
    linked.get(target).push(id);
  }
  const eligible = !draft.pure && input.count >= RETURN_MIN_WORDS;
  const out = [];
  for (const item of entries) {
    if (!item.id || item.id === draft.excludeId || (uid && item.authorUid === uid)
      || owned?.has(item.id) || (published(item) >= before && !linked.has(item.id)) || item.catalogSource === 'production-public'
      || returnZone(item) !== Boolean(draft.nsfw) || item.rating === 'r18g' || !visible(item)) continue;
    let hit = false, score = 0, full = false;
    if (eligible || input.key) {
      let images = index.works.get(item);
      if (!images) {
        images = workPrompts(item).map(prompt => wordFeatures(prompt, index.styles));
        index.works.set(item, images);
      }
      for (const image of images) {
        if (input.key && input.key === image.key) full = true;
        if (eligible && image.count >= RETURN_MIN_WORDS && !isStyle(item)) {
          score = Math.max(score, wordScore(input, image));
        }
      }
      hit = score >= RETURN_THRESHOLD;
    }
    out.push({
      id: item.id, title: item.title, author: item.author || uiText('匿名'), nsfw: returnZone(item),
      ...(linked.has(item.id) && { linkedIds: linked.get(item.id) }),
      img: returnZone(item) ? '' : item.image || '', date: published(item), hit, full, score,
    });
  }
  return out.sort((a, b) => Number(b.hit) - Number(a.hit) || Number(b.full) - Number(a.full)
    || b.score - a.score || b.date - a.date);
}

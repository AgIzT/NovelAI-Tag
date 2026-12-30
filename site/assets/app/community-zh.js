import { communityImagePrompts } from './community-codex.js';
import { stripNaiDefaultTags } from './nai-default-tags.js';

export function communityPromptText(entry, index, slot) {
  const image = entry?.images?.[index];
  if (!image) return '';
  const prompts = communityImagePrompts(entry.communityPromptDefaults || entry, image);
  if (slot === 'positive') return stripNaiDefaultTags(prompts.tags);
  if (slot === 'negative') return prompts.negative || '';
  const character = /^character-(positive|negative)-(\d+)$/.exec(slot);
  return character ? prompts.characterPrompts?.[Number(character[2])]?.[character[1] === 'positive' ? 'prompt' : 'negative'] || '' : '';
}

// 公共列表的范围按 Unicode 码点计。只在界面使用时转成原文的 JS 偏移，按位置保留校对结果。
export function communityField(entry, index, slot, text) {
  if (!Array.isArray(entry?.zh) || typeof text !== 'string') return null;
  const rows = entry.zh.find(r => r?.[1] === slot && Array.isArray(r[0]) && r[0].includes(index))?.[2];
  if (!Array.isArray(rows) || !rows.length) return null;
  let point = 0, offset = 0;
  const ranges = [];
  function advance(target) {
    while (point < target && offset < text.length) {
      offset += text.codePointAt(offset) > 0xffff ? 2 : 1;
      point++;
    }
    return offset;
  }
  for (const row of rows) {
    if (!Array.isArray(row)) return null;
    const [from, to, sentence, source, zh] = row;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < point || to <= from ||
        ![0, 1].includes(sentence) || !['m', 'd', 'a'].includes(source) || typeof zh !== 'string' || (!zh.trim() && !(source === 'm' && zh === ''))) return null;
    const start = advance(from), end = advance(to);
    if (point !== to) return null;
    ranges.push({ start, end, sentence: !!sentence, hit: zh ? { source, zh } : { hidden: true } });
  }
  return { text, ranges };
}

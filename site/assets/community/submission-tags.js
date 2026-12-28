import { t as uiText } from '../app/ui-language.js';
import { LIMITS } from './constants.js';

const cleanTag = value => value.trim().replace(/^[#＃]+/, '').trim().replace(/\s+/g, ' ');

export function parseSubmissionTags(raw) {
  const out = [];
  for (const part of String(raw == null ? '' : raw).split(/[,，]/)) {
    const tag = cleanTag(part).slice(0, 30);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

// 一次粘贴多个话题时整批校验，不悄悄截断，也不把已选的话题反选掉。
export function addSubmissionTags(raw, input) {
  const tags = parseSubmissionTags(raw);
  const parts = input.split(/[,，]|\s+(?=[#＃])/).map(cleanTag).filter(Boolean);
  if (!parts.length) return { error: uiText('请输入话题名称') };
  if (parts.some(tag => tag.length > 30)) return { error: uiText('每个话题最多 30 个字符') };
  const next = [...new Set([...tags, ...parts])];
  if (next.length > LIMITS.tags) return { error: (uiText('最多选') + ' ') + LIMITS.tags + (' ' + uiText('个话题，请先删减')) };
  return { value: next.join(', ') };
}

export function toggleSubmissionTag(raw, tag, max = LIMITS.tags) {
  const clean = cleanTag(String(tag || '')).slice(0, 30);
  const tags = parseSubmissionTags(raw);
  if (!clean) return { tags, value: tags.join(', '), added: false, limitReached: false };
  const index = tags.indexOf(clean);
  if (index >= 0) {
    tags.splice(index, 1);
    return { tags, value: tags.join(', '), added: false, limitReached: false };
  }
  if (tags.length >= max) {
    return { tags, value: tags.join(', '), added: false, limitReached: true };
  }
  tags.push(clean);
  return { tags, value: tags.join(', '), added: true, limitReached: false };
}

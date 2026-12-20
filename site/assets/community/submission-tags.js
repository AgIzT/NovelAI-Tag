import { LIMITS } from './constants.js';

export function parseSubmissionTags(raw) {
  const out = [];
  for (const part of String(raw == null ? '' : raw).split(/[,，]/)) {
    const tag = part.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 30);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export function toggleSubmissionTag(raw, tag, max = LIMITS.tags) {
  const clean = String(tag || '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 30);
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

'use strict';

// 投稿、返图和公开快照共用的字段处理，不读取存储。
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function cleanLine(v, max) {
  return String(v == null ? '' : v).replace(CTRL_RE, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanText(v, max) {
  return String(v == null ? '' : v).replace(CTRL_RE, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

export function validId(id) {
  return /^[0-9a-fA-F-]{8,40}$/.test(id);
}

export function communityHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 2048) return '';
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export const PROTECTED_COMMUNITY_MEDIA_PREFIX = 'community/protected-img/';
export const PROTECTED_COMMUNITY_MEDIA_URL_PREFIX = '/r2/' + PROTECTED_COMMUNITY_MEDIA_PREFIX;
export const COMMUNITY_ASSET_KEY_RE = /^community\/(?:img|protected-img)\/([0-9a-fA-F-]{8,40})\/[\w][\w.-]*$/;

const ABS_URL_RE = /^(?:https?:)?\/\//i;
const HOST_PATH_RE = /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i;

export function normalizeImageFile(file) {
  const s = String(file == null ? '' : file).trim();
  if (!s || ABS_URL_RE.test(s) || s.startsWith('/') || s.startsWith('data:')) return s;
  if (HOST_PATH_RE.test(s)) return 'https://' + s;
  return s;
}

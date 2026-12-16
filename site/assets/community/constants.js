export const COMMUNITY_CATEGORIES = Object.freeze(['随手分享', '画风', '人物', '服装', '动作', '构图', '场景']);
export const DEFAULT_COMMUNITY_CATEGORY = '随手分享';
// 历史投稿既有数字也有字符串 ID；公开列表、收藏与互动都按同一文本键读取。
export function communityEntryId(value) {
  if (typeof value === 'string') return value.trim();
  return Number.isFinite(value) ? String(value) : '';
}

export const SUBMIT_CATEGORIES = Object.freeze([
  DEFAULT_COMMUNITY_CATEGORY,
  ...COMMUNITY_CATEGORIES.filter(category => category !== DEFAULT_COMMUNITY_CATEGORY),
]);

export const SUBMIT_DISABLED = false;
export const SUBMIT_DISABLED_MESSAGE = '投稿功能暂未开放';
// 旧投稿页还在引用；现行的每日篇数在 submission-limits.js。
export const GUEST_HOURLY_SUBMISSION_LIMIT = 3;
// NSFW 区总开关关着时（11-30 起的做法）不收 NSFW 投稿，也不公开已有的 NSFW 作品；开关和公开判定见 functions/_community-hub.js。
export const NSFW_SUBMISSIONS_CLOSED = '请谅解，本站不接收 NSFW 类投稿';
// NSFW 区开着时：只收登录账号的投稿；游客稿被审核判为 NSFW 时退回用后一句。
export const NSFW_ZONE_LOGIN_REQUIRED = 'NSFW 区只收登录账号的投稿，登录后再投';
export const NSFW_ZONE_GUEST_REJECTED = 'NSFW 作品要登录后投到 NSFW 区';

export const LIMITS = Object.freeze({
  title: 60,
  prompt: 8000,
  negative: 8000,
  comment: 500,
  submitter: 20,
  tags: 8,
  // imageCount、origBytes、totalBytes 只管旧投稿页那种一次传完的方式；现行的张数和原图上限在 submission-limits.js。
  imageCount: 6,
  imageBytes: 3 * 1024 * 1024,
  origBytes: 10 * 1024 * 1024,
  totalBytes: 60 * 1024 * 1024,
});

export const STRINGS_R2_BASE = 'https://pub-a66b6b5ffa0d44a89eb7dd6fa1070b58.r2.dev';

export const CATEGORY_ALIASES = new Map([
  ['画风', '画风'],
  ['style', '画风'],
  ['人物', '人物'],
  ['面部', '人物'],
  ['角色', '人物'],
  ['face', '人物'],
  ['服装', '服装'],
  ['穿搭', '服装'],
  ['衣服', '服装'],
  ['outfit', '服装'],
  ['clothing', '服装'],
  ['动作', '动作'],
  ['pose', '动作'],
  ['构图', '构图'],
  ['composition', '构图'],
  ['场景', '场景'],
  ['背景', '场景'],
  ['环境', '场景'],
  ['scene', '场景'],
  ['background', '场景'],
  ['environment', '场景'],
  ['随手分享', '随手分享'],
  ['gallery', '随手分享'],
  ['其他', '随手分享'],
]);

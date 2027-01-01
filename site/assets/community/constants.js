export const COMMUNITY_CATEGORIES = Object.freeze(['整图分享', '画风', '构图动作', '场景氛围', '服装穿搭']);
export const DEFAULT_COMMUNITY_CATEGORY = '整图分享';
export const STYLE_RETURN_BOOKS = Object.freeze(['artist_nai5_personal', 'artist_nai45_personal']);
export const COMMUNITY_PRESET_TAGS = Object.freeze(['同人二创', '纯画师串', '海报分格', '玩梗趣图', '美食静物', 'OC人设']);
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
  ['整图分享', '整图分享'],
  ['随手分享', '整图分享'],
  ['人物', '整图分享'],
  ['面部', '整图分享'],
  ['角色', '整图分享'],
  ['face', '整图分享'],
  ['gallery', '整图分享'],
  ['其他', '整图分享'],
  ['画风', '画风'],
  ['style', '画风'],
  ['构图动作', '构图动作'],
  ['构图', '构图动作'],
  ['动作', '构图动作'],
  ['composition', '构图动作'],
  ['pose', '构图动作'],
  ['场景氛围', '场景氛围'],
  ['场景', '场景氛围'],
  ['背景', '场景氛围'],
  ['环境', '场景氛围'],
  ['scene', '场景氛围'],
  ['background', '场景氛围'],
  ['environment', '场景氛围'],
  ['服装穿搭', '服装穿搭'],
  ['服装', '服装穿搭'],
  ['穿搭', '服装穿搭'],
  ['衣服', '服装穿搭'],
  ['outfit', '服装穿搭'],
  ['clothing', '服装穿搭'],
]);

export function resolveCommunityCategory(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (COMMUNITY_CATEGORIES.includes(raw)) return raw;
  return CATEGORY_ALIASES.get(raw.toLowerCase().replace(/\s+/g, '')) || '';
}

export function normalizeCommunityCategory(value) {
  return resolveCommunityCategory(value) || DEFAULT_COMMUNITY_CATEGORY;
}

/* ---- 生成模型 ---- 家族名存进投稿记录的 image.model，改名要连旧记录一起改。识别规则在 model-taxonomy.js。 */
export const LOCAL_UNKNOWN = '本地模型'; // 有本地生成参数，但认不出底模
export const MODEL_GROUPS = Object.freeze([
  { id: 'nai', label: 'NovelAI', models: Object.freeze(['NAI v5', 'NAI v4.5', 'NAI v4', 'NAI v3', 'NAI v1/v2', 'NAI']) },
  { id: 'local', label: '本地模型', models: Object.freeze(['Anima', 'Krea2', 'Illustrious', 'NoobAI', 'Pony', 'SDXL', 'SD1.5', 'SD3', 'Flux', 'Chroma',
    'Z-Image', 'Qwen-Image', 'MOSS-Image', 'NewBie', 'HiDream', 'HunyuanImage', 'Lumina', 'Wan', LOCAL_UNKNOWN]) },
]);
const GROUP_BY_MODEL = new Map(MODEL_GROUPS.flatMap(group => group.models.map(model => [model, group.id])));

export const isKnownModel = model => GROUP_BY_MODEL.has(model);
export const isLocalModel = model => GROUP_BY_MODEL.get(model) === 'local';
// 下拉和筛选里要和同组其它选项分得开；单独出现时（卡片、详情）直接用家族名。
export const modelChoiceLabel = model => ({ NAI: 'NAI（版本不明）', [LOCAL_UNKNOWN]: '其他本地模型' })[model] || model;

export const CHECKPOINT_MAX = 120;

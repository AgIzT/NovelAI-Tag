import { DEFAULT_COMMUNITY_CATEGORY, LIMITS, isKnownModel } from './constants.js';

const STYLE_BOILERPLATE_RE = /^(?:masterpiece|best quality|amazing quality|great quality|high quality|very aesthetic|aesthetic|absurdres|highres|high resolution|ultra-detailed|ultra detailed|highly detailed|extremely detailed|detailed|no text|newest|recent|mid|old|early|year \d{4}|source anime|official art|official style|digital painting|illustration|2d illustration|high complexity|ultra complexity|medium complexity|location|character|solo|1girl|1boy|2girls|2boys|girl|boy|small breasts|medium breasts|large breasts|safe|sfw|nsfw)$/i;

function promptContentTokens(text) {
  const cleaned = String(text || '')
    .replace(/<\/?(?:artist|style)\s*>/gi, ',')
    .replace(/-?\d+(?:\.\d+)?::/g, ',')
    .replace(/::/g, ',');
  return cleaned.split(/[,，\n]/).map(part => part.replace(/[\{\}\[\]()]+/g, ' ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export function suggestCategory(prompt, characters = []) {
  const text = String(prompt || '').toLowerCase();
  const normalized = text.replace(/_/g, ' ');
  const artistCount = (text.match(/\bartist:/g) || []).length;
  const tokens = promptContentTokens(text);
  const substantive = tokens.filter(token => !/^artist\s*:/.test(token) && !STYLE_BOILERPLATE_RE.test(token));
  // 只有以画师串为主、未夹带大量画面描述和角色栏时才推荐「画风」；
  // 完整成图里带 3+ 画师串属于 NAI v5 常规打底，不自动归进画风，也不因正文顺嘴提到服装/姿势词乱猜窄类。
  if (artistCount >= 3) {
    return !characters.length && substantive.length <= 4 ? '画风' : DEFAULT_COMMUNITY_CATEGORY;
  }
  // 带角色分栏、长段自然语言或完整成图提示词默认交给作者自选（落「整图分享」），不靠零散词误猜。
  const proseHits = (normalized.match(/\b(with|and|from|the|captured|illustration|wearing|standing|holding|against|lighting|in a|on a|she is|her)\b/g) || []).length;
  if (characters.length || substantive.length > 12 || proseHits >= 4) return DEFAULT_COMMUNITY_CATEGORY;
  if (/\b(from above|from below|dutch angle|fisheye|cowboy shot|foreshortening|wide shot|depth of field|running|walking|jumping|sitting|dancing|kneeling|standing on one leg)\b/.test(normalized)) return '构图动作';
  if (/\b(kimono|dress|uniform|jacket|skirt|hoodie|hanfu|sweater|blouse|coat)\b/.test(normalized)) return '服装穿搭';
  if (/\b(cityscape|landscape|forest|architecture|street|scenery|rainy night)\b/.test(normalized)) return '场景氛围';
  return DEFAULT_COMMUNITY_CATEGORY;
}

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

export function sensitiveHint(prompt, characters = []) {
  return [prompt, ...characters.map(item => item.prompt)].some(value =>
    /\b(nsfw|nude|explicit|uncensored|nipples|penis|pussy|sex)\b/i.test(String(value || '')));
}

export function homepage(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    return ['https:', 'http:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export function imageDraft(file, meta, context = {}) {
  const prompt = String(meta?.prompt || context.prompt || '');
  const negative = String(meta?.negative ?? context.negative ?? '');
  const characterPrompts = meta?.characterPrompts ?? context.characterPrompts ?? [];
  return {
    prompt, negative, characterPrompts: structuredClone(characterPrompts),
    title: String(file.name || '').replace(/\.[a-z0-9]+$/i, '').slice(0, LIMITS.title),
    category: suggestCategory(prompt, characterPrompts), nsfw: false,
    model: meta?.model || '', checkpoint: meta?.checkpoint || '', detected: meta, requestKey: crypto.randomUUID(), submitted: false,
  };
}

// 图里读不到模型的，作者可以自己选；读到了就以图为准。
export const canPickModel = item => !item.detected?.model;

export function pickModel(item, value) {
  if (!canPickModel(item)) return;
  item.model = isKnownModel(value) ? value : '';
}

export async function encodeSubmissionPreview(canvas) {
  const encode = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
  const webp = await encode('image/webp', 0.8);
  return webp?.type === 'image/webp' ? webp : encode('image/jpeg', 0.85);
}

export function submissionBody(group, details) {
  const first = group[0];
  const fd = new FormData();
  const fields = {
    title: details.title, prompt: first.prompt, negative: first.negative, characterPrompts: JSON.stringify(first.characterPrompts),
    model: first.model, category: details.category, comment: details.comment, tags: details.tags, submitter: details.submitter,
    authorUrl: homepage(details.authorUrl), anonymous: details.anonymous ? '1' : '0', nsfw: details.nsfw ? '1' : '0', consent: details.consent ? '1' : '',
    requestKey: details.requestKey, refEntry: details.refEntry ? JSON.stringify(details.refEntry) : '',
  };
  for (const [key, value] of Object.entries(fields)) fd.set(key, value || '');
  const imagesMeta = [];
  let bytes = group.reduce((sum, item) => sum + item.blob.size, 0);
  group.forEach((item, index) => {
    const previewExt = item.blob.type === 'image/webp' ? 'webp' : 'jpg';
    fd.append('images', item.blob, (index + 1) + '.' + previewExt);
    const withOriginal = item.file.size <= LIMITS.origBytes && bytes + item.file.size <= LIMITS.totalBytes;
    if (withOriginal) {
      bytes += item.file.size;
      const ext = /\.(png|jpe?g|webp)$/i.exec(item.file.name || '')?.[1] ||
        ({'image/png':'png','image/webp':'webp','image/jpeg':'jpg'}[item.file.type]) || 'png';
      fd.append('originals', item.file, (index + 1) + '.' + ext);
    }
    imagesMeta.push({
      width: item.width, height: item.height, rawTag: item.prompt, negative: item.negative,
      characterPrompts: item.characterPrompts, model: item.model,
      ...(item.checkpoint && { checkpoint: item.checkpoint }),
      ...(item.model && canPickModel(item) && { modelBy: 'author' }),
      params: withOriginal && item.detected ? {
        source: item.detected.source,
        via: item.detected.via,
        ...(item.detected.derived && { derived: item.detected.derived }),
      } : undefined,
    });
  });
  fd.set('imagesMeta', JSON.stringify(imagesMeta));
  return fd;
}

export function titleFor(item) {
  return item.title.trim() || item.prompt.split(/[,，\n]/)[0].trim().slice(0, LIMITS.title) || DEFAULT_COMMUNITY_CATEGORY;
}

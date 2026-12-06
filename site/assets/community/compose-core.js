import { DEFAULT_COMMUNITY_CATEGORY, LIMITS } from './constants.js';

export function suggestCategory(prompt, characters = []) {
  const text = String(prompt || '').toLowerCase();
  if ((text.match(/\bartist:/g) || []).length >= 3) return '画风';
  if (/\b(from above|from below|dutch angle|fisheye|cowboy shot|foreshortening|wide shot|depth of field)\b/.test(text)) return '构图';
  if (/\b(kimono|dress|uniform|jacket|skirt|hoodie|hanfu)\b/.test(text)) return '服装';
  if (/\b(running|walking|jumping|sitting|dancing|kneeling|standing on one leg)\b/.test(text)) return '动作';
  if (/\b(cityscape|landscape|forest|architecture|street|scenery|rainy night)\b/.test(text)) return '场景';
  if (characters.length || /\b(solo|1girl|1boy|2girls|2boys)\b/.test(text)) return '人物';
  return DEFAULT_COMMUNITY_CATEGORY;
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
    model: meta?.model || '', detected: meta, requestKey: crypto.randomUUID(), submitted: false,
  };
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
  return item.title.trim() || item.prompt.split(/[,，\n]/)[0].trim().slice(0, LIMITS.title) || '随手分享';
}

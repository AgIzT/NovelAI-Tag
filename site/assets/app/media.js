import { state } from './state.js';

export function hasEntryImage(e) {
  return Boolean((e.images && e.images.length) || e.image);
}

export function cacheBustUrl(url) {
  if (!url) return url;
  return `${url}${url.includes('?') ? '&' : '?'}retry=${Date.now()}`;
}

export function isLocalOrigin() {
  return ['localhost', '127.0.0.1', '::1'].includes(location.hostname) || location.protocol === 'file:';
}

export function originFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  } catch {}
  return '';
}

function isLoopbackHost(hostname) {
  return ['localhost', '127.0.0.1', '::1'].includes(hostname);
}

function shouldSkipHintOrigin(origin) {
  if (!origin || origin === location.origin) return true;
  try {
    return isLoopbackHost(new URL(origin).hostname);
  } catch {
    return true;
  }
}

function scanResourceHints() {
  const preconnect = new Set();
  const dns = new Set();
  document.querySelectorAll('link[rel="preconnect"]').forEach(link => {
    const origin = originFromUrl(link.href);
    if (!origin) return;
    const mode = link.hasAttribute('crossorigin') ? 'cors' : 'plain';
    preconnect.add(`${origin}|${mode}`);
  });
  document.querySelectorAll('link[rel="dns-prefetch"]').forEach(link => {
    const origin = originFromUrl(link.href);
    if (origin) dns.add(origin);
  });
  return { preconnect, dns };
}

function appendHint(rel, origin, { cors = false } = {}) {
  const link = document.createElement('link');
  link.rel = rel;
  link.href = origin;
  if (cors) link.setAttribute('crossorigin', '');
  document.head.appendChild(link);
}

function ensureDnsPrefetch(origin, hints) {
  if (hints.dns.has(origin)) return;
  appendHint('dns-prefetch', origin);
  hints.dns.add(origin);
}

function ensurePreconnect(origin, mode, hints) {
  const key = `${origin}|${mode}`;
  if (hints.preconnect.has(key)) return;
  appendHint('preconnect', origin, { cors: mode === 'cors' });
  hints.preconnect.add(key);
}

export function primeResourceHints({ media = state.media, codexes = state.codexes } = {}) {
  const hints = scanResourceHints();
  const addImageOrigin = url => {
    const origin = originFromUrl(url);
    if (shouldSkipHintOrigin(origin)) return;
    ensureDnsPrefetch(origin, hints);
    ensurePreconnect(origin, 'plain', hints);
  };
  const addDataOrigin = url => {
    const origin = originFromUrl(url);
    if (shouldSkipHintOrigin(origin)) return;
    ensureDnsPrefetch(origin, hints);
    ensurePreconnect(origin, 'cors', hints);
  };

  addImageOrigin(media?.baseUrl);
  for (const codex of codexes || []) {
    addImageOrigin(codex?.assetBaseUrl);
    addDataOrigin(codex?.dataUrl);
  }
}

/* codex 参数：词条默认属于当前法典；收藏总览等跨法典场景传入词条自己的法典 */
export function mediaPath(kind, e, codex = state.codex) {
  const file = kind === 'original' ? e.original : e.image;
  if (!file) return '';
  if (isAbsoluteUrl(file)) return file;
  if (codex.assetPathMode === 'relative') {
    return encodeAssetPath(file);
  }
  const prefix = kind === 'original' ? state.media.originalPrefix : state.media.imagePrefix;
  const assetCodexId = e.assetCodexId || codex.id;
  return [prefix || (kind === 'original' ? 'originals' : 'images'), assetCodexId, file]
    .map(part => encodeURIComponent(part).replace(/%2F/g, '/'))
    .join('/');
}

export function imageItemPath(kind, e, item) {
  const file = kind === 'original' ? (item.original || item.path) : item.path;
  if (!file) return '';
  if (isAbsoluteUrl(file)) return file;
  if (state.codex.assetPathMode === 'relative') return encodeAssetPath(file);
  return mediaPath(kind, { ...e, image: item.path, original: item.original || item.path });
}

export function entryImages(e) {
  const images = (e.images && e.images.length)
    ? e.images
    : (e.image ? [{ path: e.image, original: e.original || '', _hasOriginal: Boolean(e.original) }] : []);
  return images.map(item => {
    const hasOriginal = item?._hasOriginal === undefined
      ? Boolean(item?.original)
      : Boolean(item._hasOriginal);
    return item?._hasOriginal === hasOriginal ? item : { ...item, _hasOriginal: hasOriginal };
  });
}

/** 词条第 index 张图：文件和宽高换成那张的，编号、标题、版本照旧，取网址和算比例的函数都能直接用。首图就是词条本身。 */
export function imageView(e, index = 0) {
  const item = index ? entryImages(e)[index] : null;
  return item ? { ...e, image: item.path, original: item.original, imageWidth: item.width, imageHeight: item.height } : e;
}

/* imageItemUrl('original') 为兼容旧调用会回退到缩略图路径；需要向用户声明
   “真实原图”时必须看这个显式标记，不能把 fallback 误报成 original。 */
export function imageItemHasOriginal(item, entry = null) {
  if (item?._hasOriginal !== undefined) return Boolean(item._hasOriginal);
  return Boolean(item?.original || (entry?.original && !item));
}

export function isAbsoluteUrl(url) {
  return /^https?:\/\//i.test(String(url || '')) || String(url || '').startsWith('data:');
}

export function encodeAssetPath(path) {
  return String(path).split('/').map(encodeURIComponent).join('/');
}

export function withRev(url, e) {
  if (!url || !e.assetRev) return url;
  return url + (url.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(e.assetRev);
}

export function localAssetUrl(kind, e) {
  if (state.codex.assetPathMode === 'relative') return '';
  return withRev(mediaPath(kind, e), e);
}

export function assetUrl(kind, e, codex = state.codex) {
  const path = mediaPath(kind, e, codex);
  if (!path) return '';
  if (isAbsoluteUrl(path)) return withRev(path, e);
  if (codex.assetPathMode === 'relative') {
    const base = codex.assetBaseUrl;
    return withRev(base ? `${base}/${path}` : path, e);
  }
  if (isLocalOrigin() && state.media.localFallback !== false) return withRev(path, e);
  const base = String(state.media.baseUrl || '').replace(/\/+$/, '');
  return withRev(base ? `${base}/${path}` : path, e);
}

export function imageItemUrl(kind, e, item) {
  const path = imageItemPath(kind, e, item);
  if (!path) return '';
  if (isAbsoluteUrl(path)) return withRev(path, e);
  if (state.codex.assetPathMode === 'relative') {
    const base = state.codex.assetBaseUrl;
    return withRev(base ? `${base}/${path}` : path, e);
  }
  return assetUrl(kind, { ...e, image: item.path, original: item.original || item.path });
}

export function thumbUrl(e, codex = state.codex) {
  return assetUrl('image', e, codex);
}

/* 卡片小图档：tools/card_images.py 从缩略图生成的 WebP，竖图 480 宽、横图 960 宽（缩略图不够宽就不放大），
   放在 <cardPrefix>/<书>/<缩略图去扩展名>.webp。cardPrefix 只在全部小图传上 R2 后才写进 media.json，
   没有它就一律用缩略图。宽度和横图阈值与 card_images.py 对齐，tools/test_card_images.py 守着。 */
export const CARD_PORTRAIT_WIDTH = 480;
export const CARD_LANDSCAPE_WIDTH = 960;
/* 宽高比 ≥ 1.2 的横图在瀑布流里跨两列（masonry.js 的 cardSpan），小图也按两列宽做 */
export const CARD_SPAN_MIN_ASPECT = 1.2;
/* 小图宽度够卡片实际像素的 85% 就用小图：手机两列（约 180 宽 × 3 倍屏）落在小图里，
   手机单列和高分屏上的宽松大卡仍用缩略图 */
export const CARD_MIN_COVERAGE = 0.85;

export function cardTierWidth(e) {
  const width = Number(e?.imageWidth);
  const height = Number(e?.imageHeight);
  if (!(width > 0) || !(height > 0)) return 0;
  return Math.min(width / height >= CARD_SPAN_MIN_ASPECT ? CARD_LANDSCAPE_WIDTH : CARD_PORTRAIT_WIDTH, width);
}

/* 卡片按 cssWidth 显示时该用的小图网址；不该用（没开小图档、外部书、本地版、小图不够大）时返回空串 */
export function cardUrl(e, cssWidth, codex = state.codex) {
  const width = cardTierWidth(e);
  const ratio = Number(globalThis.devicePixelRatio) || 1;
  if (!width || !(cssWidth > 0) || width < cssWidth * ratio * CARD_MIN_COVERAGE) return '';
  return cardAssetUrl(e, codex);
}

/* 横幅最大 84 × 112。编号主图复用词条小图，独立封面仅在书目声明了同版小图时使用。
   换封面后旧声明自动失效，加载失败由调用处退回完整封面。 */
export function bannerCardUrl(cover, codex, scale = 1) {
  const id = cover?.assetCodexId || codex?.id;
  const file = cover?.image;
  if (!id || !codex.cover || !cover?.assetRev || codex.dataUrl || codex.assetBaseUrl) return '';
  if (typeof file !== 'string') return '';
  const numbered = (file.startsWith(id + '_') || file.startsWith(id + '-')) && /\d+\.(?:png|jpe?g|webp)$/i.test(file);
  const declared = file === codex.cover && cover.assetRev === codex.coverRev && cover.assetRev === codex.coverCardRev
    && /^[a-z0-9_-]+\.(?:png|jpe?g|webp)$/i.test(file);
  if (!numbered && !declared) return '';
  if (112 * (globalThis.devicePixelRatio || 1) * scale > CARD_PORTRAIT_WIDTH) return '';
  return cardAssetUrl(cover, codex);
}

function cardAssetUrl(e, codex) {
  const prefix = String(state.media?.cardPrefix || '').replace(/^\/+|\/+$/g, '');
  const file = e?.image;
  if (!prefix || !file || isAbsoluteUrl(file) || codex?.assetPathMode === 'relative') return '';
  if (globalThis.document?.body?.classList.contains('local-edition')) return '';
  const name = String(file).replace(/\.[^./]+$/, '') + '.webp';
  const path = [prefix, e.assetCodexId || codex.id, name]
    .map(part => encodeURIComponent(part).replace(/%2F/g, '/'))
    .join('/');
  if (isLocalOrigin() && state.media.localFallback !== false) return withRev(path, e);
  const base = String(state.media.baseUrl || '').replace(/\/+$/, '');
  return withRev(base ? `${base}/${path}` : path, e);
}

export function originalUrl(e) {
  return assetUrl('original', e);
}

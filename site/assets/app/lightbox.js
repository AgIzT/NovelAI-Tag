import { uiMsg } from './ui-language.js';
import { openUiSection, t as uiText, uiCount } from './ui-language.js';
import { state } from './state.js';
import { recordSiteEvent, beginSiteDetailTiming } from './site-analytics.js';
import { $, clamp, esc, isTouchPrimaryInput, prefersReducedMotion, safeHttpUrl } from './utils.js';
import { cardImageAt, loadedCardUrl, noteCardUrl, notifyImageLoadError } from './masonry.js';
import { renderHighlightedText, currentPromptHighlightTerms } from './search.js';
import { copyText, combinedPrompt, combinedPromptLabel } from './copy.js';
import { clearCopyButton } from './copy-fx.js';
import { toast, dismissToast } from './feedback.js';
import { relayKeyFor, snapshotFragment, snapshotLocked } from './tag-relay-snapshot.js';
import { tokenizePrompt, serializeSelection } from './prompt-fragments.js';
import { lookupTagZh } from './tag-zh-core.js';
import { communityField } from './community-zh.js';
import { naiToSd } from './nai-sd.js';
import { decoratePromptWeights } from './prompt-weights.js';
import { animateUi, cancelUiMotion } from './ui-motion.js';
import { flattenCardDepth } from './card-depth.js';
import { recentClearVersion, recordRecentEntry } from './history.js';
import { viewNavigation } from './view-navigation.js';
import { atlasUrlForRoute, syncUrlState } from './router.js';
import { findCodexMeta } from './data.js';
import { communityImagePrompts, communitySource, isLocalModel } from './community-codex.js';
import { cardUrl, entryImages, hasEntryImage, imageItemUrl, imageView } from './media.js';
import {
  entryImageCanUseOriginal,
  entrySourceAllowsOriginal,
  entrySourceCodexId,
} from './original-capability.js';
import { isEntryAccessBlocked, isR18gBlocked, showNsfwLockedHint, showR18gLockedHint } from './access.js';
import { openReportDialog } from './report.js';
import { blockingRevision, isContentBlocked } from './content-blocking.js';
import { hideCard, promptBlockedEntry } from './content-blocking-ui.js';
import { goBackFrom } from './browser-history.js';
import { bindBackdropDismiss, isGlobalShortcutBlocked, trapFocus } from './modal.js';
import {
  flushDeferredFavoritesViewRefresh,
  isFav,
  openFavoriteOrganize,
  setFavoriteButtonState,
  toggleFav,
} from './favorites.js';
import { subscribeLibrary } from './favorites-library-store.js';
import {
  clearTagZhDetails,
  isTagZhComplete,
  isTagZhEnabled,
  isTagZhUnavailable,
  loadTagZh,
  onTagZhChange,
  peekTagZh,
  renderTagZhPrompt, writeTagLabel,
  setTagZhEnabled,
  toggleTagZhDetail,
} from './tag-zh.js';
import { bindArtistStripControls, closeArtistPeek, renderArtistStrip, resetArtistStrip, stepSamplePeek } from './artist-strip.js';
import { renderArtistProfile, resetArtistProfile, lightboxPathText } from './artist-style-ui.js';
import { sameStyleArtist } from './artist-style.js';
import { entryGroup, isCardBlocked, linkUi, loadLinkUi, memberTitle, namedEntry } from './entry-links.js';

/* ---------------- 灯箱（沉浸浮影 + 原位展开） ---------------- */
let lbSeq = 0;
let lbOriginalTiming = null; // { src, done }，正在计时的那张原图
let lbCloseTimer = 0;
let lbSourceImg = null;
let lbFocusReturn = null;
let lbThumbEntry = null;
let lbThumbImages = null;
let lbThumbState = null;
let lbOriginalStatusTimer = 0;
let lbOriginalVisualTimer = 0;
let lbOriginalFlashTimer = 0;
let lbOriginalVisualShown = false;
let lbRecentTimer = 0;
let lbNoticeTimer = 0;
let lbOriginalState = { status: '', readable: false };
let lbOriginalPreload = null;
const LB_ORIGINAL_VISUAL_DELAY = 250;
const LB_ORIGINAL_FLASH_DURATION = 600;
/* 卡片小图垫底时，后台预载缩略图的那个 Image；换图、关灯箱时撤掉 */
let lbThumbPreload = null;

function dropThumbPreload() {
  if (!lbThumbPreload) return;
  lbThumbPreload.onload = null;
  lbThumbPreload.onerror = null;
  lbThumbPreload.removeAttribute('src');
  lbThumbPreload = null;
}
let lbNegativeFollowUpSeq = 0;
let lbReaderHeight = 0;
let lbReaderTarget = null;
let lbReaderTouching = false;
const lbPreloadCache = new Map();
const LB_PRELOAD_CACHE_LIMIT = 300;

export function setLightboxScrollLocked(locked) {
  document.documentElement?.classList?.toggle('lightbox-open', Boolean(locked));
  document.body?.classList?.toggle('lightbox-open', Boolean(locked));
}

function clearLightboxEntryTimers() {
  clearTimeout(lbOriginalStatusTimer);
  clearTimeout(lbOriginalVisualTimer);
  clearTimeout(lbOriginalFlashTimer);
  clearTimeout(lbRecentTimer);
  lbOriginalStatusTimer = 0;
  lbOriginalVisualTimer = 0;
  lbOriginalFlashTimer = 0;
  lbOriginalVisualShown = false;
  lbRecentTimer = 0;
}

function scheduleRecentEntry(entry) {
  clearTimeout(lbRecentTimer);
  const epoch = recentClearVersion();
  lbRecentTimer = window.setTimeout(() => {
    lbRecentTimer = 0;
    if (state.lightbox.entry === entry) recordRecentEntry(entry, epoch);
  }, 1000);
}

function lightboxEntrySourceId(entry) {
  return entrySourceCodexId(entry);
}

function isLightboxEntryAccessBlocked(entry) {
  if (staleCommunityEntry(entry)) return true;
  const source = findCodexMeta(lightboxEntrySourceId(entry));
  return isEntryAccessBlocked(entry) || (source?.nsfw === true && !state.allowNsfw);
}

function staleCommunityEntry(entry) {
  const stamp = entry?.communityId && state.codex?.communityContentStamp;
  return Boolean(stamp && stamp !== communitySource.peek()?.communityContentStamp);
}

function sameLightboxEntry(a, b) {
  return Boolean(a && b && a.id === b.id && lightboxEntrySourceId(a) === lightboxEntrySourceId(b));
}

// applyFilter 生成新列表，编辑器原地修改时会显式作废屏蔽缓存。
// 只缓存当前浏览列表，调用者传入的临时数组可能还会被原地改写。
const navigationLists = new WeakMap();
function navigableEntries(list) {
  const saved = navigationLists.get(list);
  const { codex, codexes, allowNsfw, allowR18g } = state;
  const revision = blockingRevision();
  // 社区合图会原地更新书目的别名，可能令另一条记录也命中同一屏蔽键。
  const communityAliases = codexes?.find(meta => meta.id === 'community')?.entryAliases;
  if (list === state.list && saved && saved.codex === codex && saved.codexes === codexes
      && saved.allowNsfw === allowNsfw && saved.allowR18g === allowR18g && saved.revision === revision && saved.communityAliases === communityAliases) {
    return saved.entries;
  }
  const entries = list.filter(candidate =>
    hasEntryImage(candidate) && !isEntryAccessBlocked(candidate) && !isCardBlocked(candidate));
  if (list === state.list) navigationLists.set(list, { codex, codexes, allowNsfw, allowR18g, revision, communityAliases, entries });
  return entries;
}

export function lightboxNavigationContext(entry = state.lightbox.entry, list = state.list) {
  if (!entry || !Array.isArray(list)) {
    return { entries: [], index: -1, position: 0, total: 0 };
  }
  const entries = navigableEntries(list);
  let index = entries.indexOf(entry);
  if (index < 0) index = entries.findIndex(candidate => sameLightboxEntry(candidate, entry));
  // 查看同一画师的另一张例图时，翻页仍接着画师卡走。
  if (index < 0) index = entries.findIndex(candidate => sameStyleArtist(candidate, entry));
  // 搜索只命中母条时，从它那里换到的版本不在结果里，翻页接着同组那条走。
  if (index < 0) {
    const members = entryGroup(entry)?.members;
    if (members) index = entries.findIndex(candidate => members.includes(candidate));
  }
  if (index < 0) return { entries: [], index: -1, position: 0, total: 0 };
  // 整本还没到齐：后面还有多少条不知道，也不能从最后一张绕回第一张
  return { entries, index, position: index + 1, total: entries.length, ...(list === state.list && state.codex?._head && { partial: true }) };
}

export function getLightboxStepTarget(
  delta,
  lightbox = state.lightbox,
  list = state.list,
  navigation = null,
) {
  const direction = Math.sign(Number(delta) || 0);
  const entry = lightbox?.entry;
  const images = Array.isArray(lightbox?.images) ? lightbox.images : [];
  if (!direction || !entry || !images.length) return null;
  if (direction > 0 && lightbox.index < images.length - 1) {
    return { entry, images, index: lightbox.index + 1, crossEntry: false };
  }
  if (direction < 0 && lightbox.index > 0) {
    return { entry, images, index: lightbox.index - 1, crossEntry: false };
  }
  const nav = navigation || lightboxNavigationContext(entry, list);
  if (nav.index < 0) {
    if (images.length < 2) return null;
    return {
      entry,
      images,
      index: direction > 0 ? 0 : images.length - 1,
      crossEntry: false,
    };
  }
  if (nav.entries.length < 2) {
    if (images.length < 2) return null;
    return {
      entry,
      images,
      index: direction > 0 ? 0 : images.length - 1,
      crossEntry: false,
    };
  }
  if (nav.partial && !nav.entries[nav.index + direction]) return null;
  const nextIndex = (nav.index + direction + nav.entries.length) % nav.entries.length;
  const nextEntry = nav.entries[nextIndex];
  const nextImages = entryImages(nextEntry);
  if (!nextImages.length) return null;
  return {
    entry: nextEntry,
    images: nextImages,
    index: direction > 0 ? 0 : nextImages.length - 1,
    crossEntry: true,
  };
}

export function canUseNativeShare(
  nav = globalThis.navigator,
  matchMedia = globalThis.window?.matchMedia?.bind(globalThis.window),
) {
  const touchDevice = isTouchPrimaryInput({ navigatorApi: nav, matchMediaApi: matchMedia });
  return touchDevice && typeof nav?.share === 'function';
}

function lightboxItemHasOriginal(entry, item) {
  return entryImageCanUseOriginal(entry, item);
}

/* 原图超过 10 MB 时先看预览图，点了才下载（投稿原图单张可到 50 MB）。
   这次打开网页期间点过的，再翻回来直接显示。 */
const LARGE_ORIGINAL_BYTES = 10 * 1024 * 1024;
const loadedLargeOriginals = new Set();
const originalWaitsForClick = (item, url) => Number(item?.originalBytes) > LARGE_ORIGINAL_BYTES && !loadedLargeOriginals.has(url);


export function applyFlyRect(el, rect, radius) {
  el.style.left = rect.left + 'px';
  el.style.top = rect.top + 'px';
  el.style.width = rect.width + 'px';
  el.style.height = rect.height + 'px';
  el.style.borderRadius = radius + 'px';
}

export function makeFlyClone(src, rect, transform = '') {
  const clone = document.createElement('img');
  clone.className = 'lb-fly';
  clone.alt = '';
  clone.decoding = 'sync';
  clone.loading = 'eager';
  clone.src = src;
  applyFlyRect(clone, rect, 14);
  if (transform) clone.style.transform = transform;
  document.body.appendChild(clone);
  void clone.offsetWidth;
  return clone;
}

export function clearFlyClones() {
  document.querySelectorAll('.lb-fly').forEach(n => n.remove());
}

export function removeFlyCloneAfterPaint(clone, onRemove = null) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!clone.isConnected) return;
      clone.remove();
      onRemove?.();
    });
  });
}

export function fitStageRect(ratio) {
  const stage = $('#lightboxStage');
  const rect = stage.getBoundingClientRect();
  // 宽屏布局给翻页键留了左右内边距，图片只在内容区里居中
  const style = getComputedStyle(stage);
  const padLeft = parseFloat(style.paddingLeft) || 0;
  const padRight = parseFloat(style.paddingRight) || 0;
  const box = { left: rect.left + padLeft, top: rect.top, width: rect.width - padLeft - padRight, height: rect.height };
  if (!box.width || !box.height) return { left: 0, top: 0, width: 0, height: 0 };
  let w = box.width;
  let h = ratio > 0 ? w / ratio : box.height;
  if (h > box.height) {
    h = box.height;
    w = h * ratio;
  }
  return {
    left: box.left + (box.width - w) / 2,
    top: box.top + (box.height - h) / 2,
    width: w,
    height: h,
  };
}

/* 电脑宽屏几何：图片按高度撑满，左右留出翻页键的位置（与 styles.css 舞台内边距一致），横向剩下的全给信息栏。
   有负面或角色词、且能给出 540px 的词条分两列，最宽 1000px；其余单列，最宽 480px。再有剩余就整组居中。
   横图或窄窗口挤到原有栏宽以下时（tight），栏守住 260–340px 原宽度优先保大图，翻页键照旧盖在图片两侧。 */
const LB_EDGE = 18;
const LB_GAP = 18;
const LB_NAV_LEFT = 62;
const LB_NAV_RIGHT = 72;
const LB_THUMBS_HEIGHT = 86;
const LB_INFO_MAX = 1000;
const LB_SINGLE_MAX = 480;
const LB_TWO_COLUMNS = 540;
const LB_COMPACT_MEDIA = '(max-width:600px), (max-width:760px) and (orientation:portrait)';

export function lightboxWideLayout({ width, height, aspect, rich = false, thumbs = false }) {
  const minInfo = Math.min(340, Math.max(260, width * 0.36));
  const imageWidth = (height - LB_EDGE * 2 - (thumbs ? LB_THUMBS_HEIGHT : 0)) * aspect;
  let info = width - LB_EDGE * 2 - LB_NAV_LEFT - LB_NAV_RIGHT - LB_GAP - imageWidth;
  const columns = rich && info >= LB_TWO_COLUMNS ? 2 : 1;
  const max = columns === 2 ? LB_INFO_MAX : LB_SINGLE_MAX;
  let edge = LB_EDGE;
  if (info > max) {
    edge += (info - max) / 2;
    info = max;
  }
  const tight = info < minInfo;
  if (tight) info = minInfo;
  info = Math.round(info);
  edge = Math.round(edge);
  return { edge, info, right: edge + info + LB_GAP, tight, columns };
}

/* 无图词条没有图片区：信息栏按同样的栏宽规则（两列最宽 1000、单列最宽 480）放到屏幕正中，
   左右各让出一个翻页键的位置。 */
export function lightboxSoloLayout({ width, rich = false }) {
  const room = width - (LB_EDGE + LB_NAV_LEFT) * 2;
  const columns = rich && room >= LB_TWO_COLUMNS ? 2 : 1;
  const info = Math.round(Math.max(260, Math.min(room, columns === 2 ? LB_INFO_MAX : LB_SINGLE_MAX)));
  const edge = Math.round((width - info) / 2);
  return { edge, info, right: edge + info + LB_GAP, tight: false, columns };
}

/* 每张图按自己的比例排版：套图翻到横图时图片区放宽、信息栏让位，翻回竖图再收回（位置过渡在 styles.css）。
   比例依次取逐图 width/height、封面用词条的 imageWidth/imageHeight、这张图加载过时记下的比例；
   都没有返回 0，调用方先沿用主图上一张的比例，主图加载完成后 layoutLightboxFrame 再排一次。
   （2026-10-13 起曾按各图最宽的那张定框，但 images[] 没有逐图宽高，实际一直按封面竖图，横图被压成一条。） */
export function lightboxImageAspect(entry, item, knownAspect = 0) {
  const ratio = (w, h) => (Number(w) > 0 && Number(h) > 0 ? Number(w) / Number(h) : 0);
  const own = ratio(item?.width, item?.height);
  if (own) return own;
  if (!item || (entry?.image && item.path === entry.image)) {
    const cover = ratio(entry?.imageWidth, entry?.imageHeight);
    if (cover) return cover;
  }
  return Number(knownAspect) > 0 ? Number(knownAspect) : 0;
}

/* 缩略条和主图加载后按图片地址记下比例，翻到还没加载完的那张时也能直接排对；只留最近一批。 */
const LB_ASPECT_CACHE_MAX = 400;
const lbAspectCache = new Map();

function lightboxAspectKey(entry, item) {
  return item ? (imageItemUrl('image', entry, item) || imageItemUrl('original', entry, item) || '') : '';
}

function rememberLightboxAspect(key, image) {
  if (!key || !(image?.naturalWidth > 0) || !(image.naturalHeight > 0)) return;
  lbAspectCache.delete(key);
  lbAspectCache.set(key, image.naturalWidth / image.naturalHeight);
  if (lbAspectCache.size > LB_ASPECT_CACHE_MAX) lbAspectCache.delete(lbAspectCache.keys().next().value);
}

/* 套图到这个张数，缩略条最前面多一个「全部 N」。总览按需取，条子一画出来就先下好，点的时候不用等。 */
export const OVERVIEW_MIN = 10;
let overview = null;
let overviewLoading = null;
const loadOverview = () => overviewLoading ||= import('./image-overview.js').then(module => (overview = module), () => (overviewLoading = null));

function overviewButton(count) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'lightbox-all ui-press';
  button.setAttribute('aria-expanded', 'false');
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/></svg>';
  button.append(uiMsg('全部 {0}', count));
  button.onclick = ev => {
    ev.stopPropagation();
    void loadOverview().then(ready => ready?.openOverview());
  };
  void loadOverview();
  return button;
}

/* 总览开着时，Esc、关闭键和点背景先收总览 */
const dismissLightbox = () => { if (!overview?.closeOverview()) closeLightbox(); };

const hasThumbStrip = lb => lb.images.length > 1 || Boolean(lb.group);

export function layoutLightboxFrame() {
  const lbEl = $('#lightbox');
  const lb = state.lightbox;
  const item = lb?.images?.[lb.index];
  const img = $('#lightboxImg');
  const members = lb?.group?.members;
  // 一组里有横有竖时按最宽的那张留位置，换版本时右边的词不会挪来挪去
  const aspect = members ? Math.max(...members.map(entry => lightboxImageAspect(entry, entryImages(entry)[0], 0))) : lb?.entry
    ? (lightboxImageAspect(lb.entry, item, lbAspectCache.get(lightboxAspectKey(lb.entry, item)))
      || (img?.naturalHeight ? img.naturalWidth / img.naturalHeight : 0))
    : 0;
  if (!lbEl || lbEl.hidden) return;
  syncLightboxReaderLayout(lbEl);
  const compact = window.matchMedia?.(LB_COMPACT_MEDIA).matches;
  // 量灯箱自身：根元素的 scrollbar-gutter 会让它比 innerWidth 窄一条滚动条槽
  const width = lbEl.clientWidth;
  const height = lbEl.clientHeight;
  // 本地编辑器在舞台上画「暂无图片」占位、在栏里补图，无图词条保留原来的靠右布局
  const empty = item?._editPlaceholder === true;
  const solo = empty && !document.getElementById('editModeCss');
  if (compact || !width || !height || (empty ? !solo : !aspect)) {
    lbEl.classList.remove('lb-wide', 'lb-wide-tight', 'lb-two-columns');
    return;
  }
  const prompts = lightboxImagePrompts(lb.entry, lb.images, lb.index);
  const hasSide = item => Boolean(String(item.negative || '').trim() || item.characterPrompts?.length);
  const rich = members ? members.some(hasSide) : hasSide(prompts);
  const layout = solo
    ? lightboxSoloLayout({ width, rich })
    : lightboxWideLayout({ width, height, aspect, rich, thumbs: hasThumbStrip(lb) });
  lbEl.style.setProperty('--lb-wide-left', `${layout.edge}px`);
  lbEl.style.setProperty('--lb-wide-info', `${layout.info}px`);
  lbEl.style.setProperty('--lb-wide-right', `${layout.right}px`);
  lbEl.classList.add('lb-wide');
  lbEl.classList.toggle('lb-wide-tight', layout.tight);
  lbEl.classList.toggle('lb-two-columns', layout.columns === 2);
}

export function resolvedUrl(url) {
  if (!url) return '';
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    return String(url);
  }
}

function canonicalShareEntryId(entry) {
  const entryId = String(entry?.id || '').trim();
  // 合并册故意保留旧来源前缀（如 community_ai_misc-0001）的 entry id；
  // 分享分片也按这个真实 id 建键。法典 alias 只用于书级归一，不能改写词条 id。
  return entryId;
}

export function shareUrlForEntry(entry) {
  if (!entry?.id) return '';
  const isVirtual = state.favoritesView || state.siteSearchView;
  const sourceId = isVirtual ? entry._srcCodexId : (entry._srcCodexId || state.codex?.id);
  if (!sourceId) return '';
  const meta = findCodexMeta(sourceId);
  if (!meta?.id) return '';
  const entryId = canonicalShareEntryId(entry);
  if (!entryId) return '';
  const imageIndex = state.lightbox.entry?.id === entry.id ? state.lightbox.index : 0;
  return new URL(atlasUrlForRoute({ codex: meta.id, entry: entryId, imageIndex }), location.href).href;
}

// 手机缩略图居中 contain 时，元素外框含留白；FLIP 的两端必须取真实图片矩形。
function sourceImageRect(image) {
  const rect = image.getBoundingClientRect();
  if (!rect.width || !rect.height || !image.naturalWidth || !image.naturalHeight
      || getComputedStyle(image).objectFit !== 'contain') return rect;
  const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const left = rect.left + (rect.width - width) / 2;
  const top = rect.top + (rect.height - height) / 2;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

export function flyIn(sourceEl) {
  const lb = $('#lightbox');
  // 悬停中的卡片带着倾斜和图片平移，先摆正再量，飞入才从卡片端正时的位置起飞
  flattenCardDepth(sourceEl);
  const from = sourceImageRect(sourceEl);
  if (!from.width || !from.height) return;
  const ratio = sourceEl.naturalWidth / sourceEl.naturalHeight;
  const targetEl = $('#lightboxImg');
  const renderedTarget = targetEl?.getBoundingClientRect();
  const target = renderedTarget?.width && renderedTarget?.height ? renderedTarget : fitStageRect(ratio);
  if (!target.width || !target.height) return;
  const scaleX = from.width / target.width;
  const scaleY = from.height / target.height;
  // 同比例时直接在终点排版，再用 transform 还原起点；裁切比例不同的图片沿用原过渡，避免拉伸。
  const transform = Math.abs(scaleX / scaleY - 1) <= 0.01
    ? `translate(${from.left - target.left}px, ${from.top - target.top}px) scale(${scaleX}, ${scaleY})`
    : '';
  lb.classList.add('flying');
  const clone = makeFlyClone(sourceEl.currentSrc || sourceEl.src, transform ? target : from, transform);
  requestAnimationFrame(() => {
    if (transform) clone.style.transform = 'none';
    else applyFlyRect(clone, target, 14);
  });
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    // 克隆移除与主图显现同帧完成，交接时只绘制一份阴影。
    removeFlyCloneAfterPaint(clone, () => {
      lb.classList.remove('flying');
      placeOriginalStatus();
    });
  };
  clone.addEventListener('transitionend', finish, { once: true });
  window.setTimeout(finish, 480);
}

/* 用户「收起信息栏」的偏好只对有图词条生效：无图词条只有信息栏可看，收起就只剩一层遮罩。
   无图时强制展开并藏起收起按钮，偏好本身不改，下次打开有图词条照旧。 */
function lightboxInfoFoldedPreference() {
  try { return localStorage.getItem('fadian-lbinfo') === 'folded'; } catch { return false; }
}

function syncLightboxInfoFold(lbEl, emptyImage) {
  lbEl.classList.toggle('no-image', emptyImage);
  lbEl.classList.toggle('folded', !emptyImage && lightboxInfoFoldedPreference());
  syncLightboxReaderLayout(lbEl);
  setLightboxDetailsExpanded(false);
}

function syncLightboxReaderLayout(lb = $('#lightbox')) {
  const compact = Boolean(window.matchMedia?.(LB_COMPACT_MEDIA).matches);
  lb.classList.toggle('no-image-reader', lb.classList.contains('no-image')
    && compact && !document.getElementById('editModeCss'));
  const wasNative = lb.classList.contains('native-reader');
  const native = compact && !lb.classList.contains('no-image') && !lb.classList.contains('folded');
  lb.classList.toggle('native-reader', native);
  if (wasNative !== native) {
    // 样张预览在两种排版里挂的位置不同，换排版前先收起
    closeArtistPeek();
    stopLightboxReaderScroll();
    $('#lightboxScroll').scrollTop = 0;
    $('#lightboxInfo').scrollTop = 0;
    placeLightboxActions();
  }
  const height = native ? $('#lightboxMedia').offsetHeight : 0;
  if (native && wasNative && height && lbReaderHeight && height !== lbReaderHeight) {
    const scroll = $('#lightboxScroll');
    const top = scroll.scrollTop >= lbReaderHeight - 1
      ? height + Math.max(0, scroll.scrollTop - lbReaderHeight)
      : height * scroll.scrollTop / lbReaderHeight;
    stopLightboxReaderScroll();
    scroll.scrollTo({ top, behavior: 'instant' });
  }
  lbReaderHeight = height;
  syncLightboxReaderPosition();
  syncLightboxMediaVisibility(lb);
}

function syncLightboxMediaVisibility(lb = $('#lightbox')) {
  const hidden = lb.classList.contains('details-expanded') || lb.classList.contains('no-image-reader');
  const media = $('#lightboxMedia');
  media.inert = hidden;
  if (hidden) media.setAttribute('aria-hidden', 'true');
  else media.removeAttribute('aria-hidden');
  for (const id of ['lightboxStage', 'lightboxThumbs', 'lightboxPrev', 'lightboxNext', 'lightboxFold']) {
    const element = $('#' + id);
    element.inert = hidden;
    if (hidden) element.setAttribute('aria-hidden', 'true');
    else element.removeAttribute('aria-hidden');
  }
}

function syncLightboxReaderPosition() {
  const lb = $('#lightbox');
  const top = lb.classList.contains('native-reader') ? $('#lightboxScroll').scrollTop : 0;
  const expanded = lbReaderHeight > 0 && top >= lbReaderHeight - 1;
  if (lb.classList.contains('details-expanded') !== expanded) {
    lb.classList.toggle('details-expanded', expanded);
    syncLightboxMediaVisibility(lb);
  }
  const toggle = $('#lightboxImageToggle');
  const visible = top <= 1;
  const label = uiText(visible ? '收起图片' : '显示图片');
  if (toggle.textContent !== label) toggle.textContent = label;
  if (toggle.getAttribute('aria-expanded') !== String(visible)) {
    toggle.setAttribute('aria-expanded', String(visible));
  }
  if (lbReaderTarget !== null && Math.abs(top - lbReaderTarget) <= 1) lbReaderTarget = null;
}

function stopLightboxReaderScroll() {
  const scroll = $('#lightboxScroll');
  lbReaderTarget = null;
  scroll.scrollTo({ top: scroll.scrollTop, behavior: 'instant' });
}

// 图片与正文是同一条原生滚动轴；只有按钮发起平滑滚动，触摸不经过二值手势开关。
function setLightboxDetailsExpanded(expanded, { animate = false } = {}) {
  const lb = $('#lightbox');
  let scroll = $('#lightboxScroll');
  if (!animate) {
    // 原生滚动锁定在滚动节点上：换条时更换节点，让旧接触/惯性留在旧节点结束。
    // 保留内容节点和焦点，新的手势无需等 touchend 或临时开关 overflow。
    if (lbReaderTouching || lbReaderTarget !== null || scroll.scrollTop > 0) {
      const next = scroll.cloneNode(false);
      const focused = document.activeElement;
      next.append(...scroll.childNodes);
      scroll.replaceWith(next);
      if (next.contains(focused)) focused.focus({ preventScroll: true });
      scroll = next;
    }
    $('#lightboxInfo').scrollTop = 0;
  }
  const top = expanded && lb.classList.contains('native-reader') ? lbReaderHeight : 0;
  lbReaderTarget = animate ? top : null;
  scroll.scrollTo({ top, behavior: animate && !prefersReducedMotion()
    && !document.documentElement.classList.contains('motion-off') ? 'smooth' : 'instant' });
  syncLightboxReaderPosition();
}

export function openLightbox(entry, index = 0, sourceEl = null, options = {}) {
  const parentScrollY = Math.max(0, window.scrollY || 0);
  if (entry?.communityId && state.codex?.communityContentStamp) {
    const installed = state.codex.entries.find(row => row.communityId === entry.communityId);
    if (!installed || staleCommunityEntry(entry)) { toast(uiText('绘集内容已变化，请重新选择'), '!'); return; }
    entry = installed;
  }
  if (isR18gBlocked(entry)) { showR18gLockedHint(); return; }  // 深链/最近记录等绕过路径的兜底拦截
  if (isLightboxEntryAccessBlocked(entry)) { showNsfwLockedHint(); return; }
  if (!options.allowContentBlocked && isContentBlocked(entry)) {
    syncUrlState({ entry: '', historyMode: 'replace' });
    promptBlockedEntry(entry, target => openLightbox(target, index, null, {
      ...options, allowContentBlocked: true, consumeLayer: true, historyMode: 'push',
    }));
    return;
  }
  const sourceImages = entryImages(entry);
  const images = sourceImages.length
    ? sourceImages
    : (options.allowEmpty ? [{ _editPlaceholder: true }] : []);
  if (!images.length) return;
  if ((options.historyMode || 'push') === 'push') viewNavigation.stay();
  clearLightboxEntryTimers();
  openUiSection($('#lightbox'));
  if (options.recordRecent !== false) recordRecentEntry(entry);
  state.lightbox = {
    entry,
    images,
    index: clamp(index, 0, images.length - 1),
  };
  /* Commit before rendering: thumbnail scrollIntoView/focus work inside the fixed
     overlay and may move the document, but the parent list record must retain
     the exact pre-detail scroll position. */
  syncUrlState({
    entry: entry.id,
    historyMode: options.historyMode || 'push',
    transition: 'detail',
    consumeLayer: Boolean(options.consumeLayer),
    parentScrollY,
  });
  lbSourceImg = sourceEl && sourceEl.tagName === 'IMG' ? cardImageAt(sourceEl, state.lightbox.index) : null;
  const lb = $('#lightbox');
  clearTimeout(lbCloseTimer);
  clearFlyClones();
  lb.classList.remove('flying');
  syncLightboxInfoFold(lb, images.every(item => item._editPlaceholder === true));
  lb.classList.toggle('has-thumbs', images.length > 1 || Boolean(entryGroup(entry)));
  lb.classList.toggle('page-zoomed', isPageZoomed());
  // 首帧直接落在宽屏几何上：排版期间停掉图片区与信息栏的位置过渡，is-open 那一刻再恢复
  lb.classList.add('lb-settling');
  lb.hidden = false;
  try {
    renderLightbox();
  } catch (err) {
    console.error('[lightbox] 渲染失败，回退关闭以免整页卡死', err);
    lb.classList.remove('lb-settling');
    closeLightbox();
    return;
  }
  setLightboxScrollLocked(true);
  void lb.offsetWidth;
  lb.classList.remove('lb-settling');
  lb.classList.add('is-open');
  // 关闭动画尚未结束就前进重开时，焦点还在灯箱内；保留最初的卡片入口。
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && !lb.contains(focused)) lbFocusReturn = focused;
  window.setTimeout(() => $('#lightboxClose')?.focus({ preventScroll: true }), 0);
  if (lbSourceImg && lbSourceImg.naturalWidth && !prefersReducedMotion()) flyIn(lbSourceImg);
}

/* 权限开关改的是共享内存 state；已打开的灯箱不会自动重渲染，因此由 ui.js 在
   开关变化时调用这里，立刻撤掉明文、图片和复制入口。 */
export function refreshLightboxAccess(entry = state.lightbox?.entry, { scrub = false } = {}) {
  const blocked = Boolean(entry) && isLightboxEntryAccessBlocked(entry);
  if (scrub) {
    // 当前词条仍可看时保留它的原图下载，否则状态会停在「加载中」；邻图预载不分来源，一律撤掉。
    cancelLightboxPreloads({ keepOriginal: Boolean(entry) && !blocked });
    if (!entry) clearLightboxContent();
  }
  if (blocked && state.lightbox?.entry) closeLightbox({ historyMode: 'none', immediate: true });
  // 灯箱上方还可能开着「我的投稿」或逐图编辑器，撤权通知不能随灯箱一起消失。
  if (scrub) document.dispatchEvent(new CustomEvent('community:detail-access'));
  return !blocked;
}

export function refreshLightboxNavigation(navigation = null) {
  const lb = state.lightbox;
  const entry = lb?.entry;
  if (!entry || $('#lightbox').hidden || isLightboxEntryAccessBlocked(entry)) return;
  const nav = navigation || lightboxNavigationContext(entry, state.list);
  const emptyImage = lb.images[lb.index]?._editPlaceholder === true;
  // 序号轻缀标题右侧，普通法典目录路径放进顶栏左侧身份行；单图不显示图号，只剩这一条时不显示条数
  const position = emptyImage ? uiText('暂无图片') : [
    lb.images.length > 1 ? uiCount('第 {count} 张', `${lb.index + 1} / ${lb.images.length}`) : '',
    nav.index >= 0 && nav.total > 1 ? (nav.partial ? uiCount('第 {count} 条', nav.position) : uiCount('第 {count} 条', `${nav.position} / ${nav.total}`)) : '',
  ].filter(Boolean).join(' · ');
  $('#lightboxMeta').textContent = position;
  const pathLine = $('#lightboxPathLine');
  if (pathLine) {
    const rawPath = entry.communityId ? '' : lightboxPathText(entry);
    const titleStr = String(entry.title || '').trim();
    const codexMeta = !entry.communityId ? findCodexMeta(lightboxEntrySourceId(entry)) : null;
    const codexTitle = String(codexMeta?.selectorTitle || codexMeta?.title || state.codex?.title || '').trim();
    // 单级目录与标题重名时（如「泳装 / 泳装」），顶栏改为展示所属法典名，避免上下两行复读
    const pathText = !entry.communityId && (!rawPath || rawPath.trim() === titleStr)
      ? (codexTitle && codexTitle !== titleStr ? codexTitle : '')
      : rawPath;
    pathLine.textContent = pathText;
    if (pathText) pathLine.title = pathText;
    else pathLine.removeAttribute?.('title');
    pathLine.hidden = !pathText;
  }
  const configureNavButton = (button, target, direction) => {
    button.hidden = !target;
    if (!target) {
      button.removeAttribute('data-nav-label');
      button.removeAttribute('title');
      button.removeAttribute('aria-label');
      return;
    }
    const word = direction < 0 ? '上一' : '下一';
    const crossCard = target.crossEntry && !lb.group?.members.includes(target.entry);
    const label = crossCard ? uiText(word + '条') + '：' + memberTitle(target.entry) : uiText(word + '张');
    button.setAttribute('aria-label', label);
    button.title = label;
    if (crossCard) button.dataset.navLabel = label;
    else button.removeAttribute('data-nav-label');
  };
  configureNavButton($('#lightboxPrev'), getLightboxStepTarget(-1, lb, state.list, nav), -1);
  configureNavButton($('#lightboxNext'), getLightboxStepTarget(1, lb, state.list, nav), 1);
}

function cancelLightboxPreloads({ keepOriginal = false } = {}) {
  for (const token of lbPreloadCache.values()) {
    if (!token.image) continue;
    token.image.onload = null;
    token.image.onerror = null;
    token.image.removeAttribute('src');
  }
  lbPreloadCache.clear();
  if (lbOriginalPreload && !keepOriginal) {
    lbOriginalPreload.onload = null;
    lbOriginalPreload.onerror = null;
    lbOriginalPreload.removeAttribute('src');
    lbOriginalPreload = null;
  }
  if (!keepOriginal) dropThumbPreload();
}

function clearLightboxContent() {
  document.dispatchEvent(new CustomEvent('community:clear-detail'));
  $('[data-community-like-host]')?.replaceChildren();
  $('#lightbox').classList.remove('no-image-reader');
  lbNegativeFollowUpSeq = 0;
  setLightboxDetailsExpanded(false);
  closeLightboxMore();
  cancelUiMotion($('#copyPositiveDock'));
  dockSelection = null;
  copyWholeSet = null;
  linkUi()?.renderDetailLinks(null);
  syncLightboxFollowUp();
  resetArtistStrip();
  resetArtistProfile();
  clearTagZhDetails($('#lightboxInfo'));
  for (const pre of document.querySelectorAll('#lightboxInfo pre')) forgetPromptBlock(pre, '');
  for (const id of ['lightboxTitle', 'lightboxMeta', 'communityMetaLine', 'lightboxPathLine', 'lightboxOrigBadge', 'lightboxCharacterPrompts', 'lightboxThumbs',
    'artistStrip', 'artistStripMissing', 'artistStripCount', 'artistPeekName', 'artistPeekSource', 'artistPeekMeta', 'artistProfile']) {
    const element = $(`#${id}`);
    if (element) element.replaceChildren();
  }
  for (const id of ['lightboxThumbs', 'communityMetaLine', 'lightboxPathLine', 'lightboxOrigBadge', 'lightboxOrigStrip', 'artistStripBlock', 'artistPeekMeta', 'characterPromptsBlock', 'artistProfile']) {
    const element = $(`#${id}`);
    if (element) element.hidden = true;
  }
  const origFrame = $('#lightboxOrigFrame');
  if (origFrame?.dataset) delete origFrame.dataset.ready;
  const origStrip = $('#lightboxOrigStrip');
  if (origStrip?.dataset) delete origStrip.dataset.state;
  for (const id of ['copyPositive', 'copyPositiveDock', 'copyNegative', 'copyNegativeDock', 'copyAll', 'copyRawTag', 'copyImageLightbox', 'viewOriginal',
    'shareLightbox', 'favoriteLightbox', 'organizeLightbox', 'reportLightbox', 'hideLightbox', 'sdPositivePreview', 'sdNegativePreview', 'artistPeekCopy', 'artistPeekOpen']) {
    const button = $(`#${id}`);
    if (button) button.onclick = null;
  }
  for (const id of ['lightboxPrev', 'lightboxNext', 'artistPeekPrev', 'artistPeekNext']) {
    const button = $(`#${id}`);
    button?.removeAttribute('data-nav-label');
    button?.removeAttribute('title');
    button?.removeAttribute('aria-label');
  }
  const credit = $('#lightboxCredit');
  if (credit) {
    credit.replaceChildren();
    credit.removeAttribute('href');
    credit.hidden = true;
  }
  lbThumbEntry = null;
  lbThumbImages = null;
  lbThumbState = null;
}

export function closeLightbox(options = {}) {
  const lb = $('#lightbox');
  stopLightboxReaderScroll();
  if (lb.hidden) {
    lbSeq += 1;
    timeOriginal('');
    clearTimeout(lbCloseTimer);
    clearLightboxEntryTimers();
    clearFlyClones();
    const img = $('#lightboxImg');
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
    state.lightbox = { entry: null, images: [], index: 0 };
    cancelLightboxPreloads();
    clearLightboxContent();
    lbSourceImg = null;
    lbFocusReturn = null;
    lbOriginalState = { status: '', readable: false };
    hideLightboxNotice({ immediate: true });
    lb.dataset.original = '';
    delete lb.dataset.origVisual;
    lb.classList.remove('is-orig-loading', 'is-orig-just-ready');
    setLightboxScrollLocked(false);
    flushDeferredFavoritesViewRefresh();
    return;
  }
  const historyMode = options.historyMode || 'back';
  if (historyMode === 'back' && overview?.closeOverview(() => closeLightbox(options))) return;
  resetArtistStrip();
  if (historyMode === 'back' && goBackFrom('detail')) {
    clearTimeout(lbRecentTimer);
    lbRecentTimer = 0;
    return;
  }
  syncUrlState({ entry: '', historyMode: historyMode === 'none' ? 'none' : 'replace' });
  const closeSeq = ++lbSeq;
  timeOriginal('');
  clearTimeout(lbCloseTimer);
  clearLightboxEntryTimers();
  const done = () => {
    if (closeSeq !== lbSeq) return;
    lb.hidden = true;
    lb.classList.remove('is-open', 'flying');
    clearFlyClones();
    const img = $('#lightboxImg');
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
    state.lightbox = { entry: null, images: [], index: 0 };
    cancelLightboxPreloads();
    clearLightboxContent();
    lbSourceImg = null;
    lbOriginalState = { status: '', readable: false };
    hideLightboxNotice({ immediate: true });
    lb.dataset.original = '';
    delete lb.dataset.origVisual;
    lb.classList.remove('is-orig-loading', 'is-orig-just-ready');
    setLightboxScrollLocked(false);
    flushDeferredFavoritesViewRefresh();
    if (lbFocusReturn?.isConnected) lbFocusReturn.focus({ preventScroll: true });
    lbFocusReturn = null;
  };
  if (options.immediate) {
    lb.classList.remove('is-open');
    done();
    return;
  }
  if (prefersReducedMotion()) {
    lb.classList.remove('is-open');
    done();
    return;
  }
  const img = $('#lightboxImg');
  const src = cardImageAt(lbSourceImg, state.lightbox.index);
  const flying = lb.classList.contains('flying');
  lb.classList.remove('is-open');
  const imageAtRest = !lb.classList.contains('native-reader') || $('#lightboxScroll').scrollTop <= 1;
  if (!flying && imageAtRest && src && src.isConnected && img.naturalWidth) {
    const from = img.getBoundingClientRect();
    const to = sourceImageRect(src);
    if (from.width && to.width && to.bottom > -40 && to.top < window.innerHeight + 40) {
      const clone = makeFlyClone(img.currentSrc || img.src, from);
      lb.classList.add('flying');
      requestAnimationFrame(() => applyFlyRect(clone, to, 12));
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        done();
      };
      clone.addEventListener('transitionend', finish, { once: true });
      lbCloseTimer = window.setTimeout(finish, 460);
      return;
    }
  }
  lbCloseTimer = window.setTimeout(done, 270);
}

export function stepLightbox(delta) {
  const previous = state.lightbox;
  const previousIndex = previous.index;
  const target = getLightboxStepTarget(delta, previous, state.list);
  if (!target) return false;
  if (target.crossEntry && (isEntryAccessBlocked(target.entry) || isCardBlocked(target.entry))) return false;
  const previousSource = lbSourceImg;
  if (target.crossEntry) {
    clearTimeout(lbRecentTimer);
    lbRecentTimer = 0;
    state.lightbox = { entry: target.entry, images: target.images, index: target.index, link: previous.link };
    lbSourceImg = null;  // 已离开首张卡片，关闭时不能再飞回错误来源。
    clearFlyClones();
    $('#lightbox').classList.remove('flying');
  } else {
    previous.index = target.index;
  }
  try {
    renderLightbox();
  } catch (err) {
    console.error('[lightbox] 切换失败，保留当前图片', err);
    if (target.crossEntry) {
      state.lightbox = previous;
      lbSourceImg = previousSource;
    } else {
      previous.index = previousIndex;
    }
    try { renderLightbox(); } catch {}
    return false;
  }
  const current = state.lightbox.entry;
  syncUrlState({ entry: current.id, historyMode: 'replace', transition: 'detail' });
  if (target.crossEntry) scheduleRecentEntry(current);
  return true;
}

/* 画师详情里换同一位画师的另一张例图、附属词条里换版本：像「下一条」那样换词条，不重开灯箱。
   anchor() 返回被点的那个元素；重画后把它放回点击前的位置，读到哪里还在哪里。 */
export function switchLightboxEntry(entry, { anchor = null, index = 0 } = {}) {
  const lb = $('#lightbox');
  const previous = state.lightbox;
  const images = entryImages(entry);
  if (lb.hidden || !previous?.entry || !images.length) return false;
  const links = previous.link?.group.members.includes(entry) ? linkUi() : null;
  links?.holdPanel(true);
  const before = anchor?.()?.getBoundingClientRect().top;
  const previousSource = lbSourceImg;
  clearTimeout(lbRecentTimer);
  lbRecentTimer = 0;
  state.lightbox = { entry, images, index: Math.min(index, images.length - 1), link: previous.link };
  lbSourceImg = null;  // 卡片上是另一张例图，关闭时不能飞回去
  clearFlyClones();
  lb.classList.remove('flying');
  try {
    renderLightbox();
  } catch (err) {
    console.error('[lightbox] 切换例图失败，保留当前词条', err);
    state.lightbox = previous;
    lbSourceImg = previousSource;
    try { renderLightbox(); } catch {}
    return false;
  }
  if (Number.isFinite(before)) keepLightboxAnchor(anchor(), before);
  links?.fadeSwitch(state.lightbox.link?.base !== previous.link.base);
  syncUrlState({ entry: entry.id, historyMode: 'replace', transition: 'detail' });
  scheduleRecentEntry(entry);
  return true;
}

/* 重画会把信息栏 / 手机阅读区滚回顶部；按元素前后位置差把它的滚动容器拨回去 */
function keepLightboxAnchor(element, top) {
  if (!element) return;
  const delta = element.getBoundingClientRect().top - top;
  if (Math.abs(delta) < 1) return;
  let scroller = element.parentElement;
  while (scroller && scroller.id !== 'lightbox') {
    const overflow = getComputedStyle(scroller).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break;
    scroller = scroller.parentElement;
  }
  if (!scroller || scroller.id === 'lightbox') return;
  scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: 'instant' });
  if (scroller.id === 'lightboxScroll') syncLightboxReaderPosition();
}

export function preloadImage(url) {
  if (!url) return;
  if (lbPreloadCache.has(url)) {
    // Map 的插入顺序兼作轻量 LRU；命中时挪到队尾。
    const token = lbPreloadCache.get(url);
    lbPreloadCache.delete(url);
    lbPreloadCache.set(url, token);
    return;
  }
  while (lbPreloadCache.size >= LB_PRELOAD_CACHE_LIMIT) {
    lbPreloadCache.delete(lbPreloadCache.keys().next().value);
  }
  const img = new Image();
  const token = { image: img };
  lbPreloadCache.set(url, token);
  img.decoding = 'async';
  img.onload = () => {
    token.image = null;
    img.onload = null;
    img.onerror = null;
  };
  img.onerror = () => {
    // 失败不留永久命中；下次成为邻图时可以重新预热。
    if (lbPreloadCache.get(url) === token) lbPreloadCache.delete(url);
    img.onload = null;
    img.onerror = null;
  };
  try {
    img.src = url;
  } catch {
    if (lbPreloadCache.get(url) === token) lbPreloadCache.delete(url);
    img.onload = null;
    img.onerror = null;
  }
}

/* 原图常见 1–2MB。触屏设备多半走流量、开了省流量也一样：邻图只预热缩略图，
   原图等真翻到那张再加载（当前这张照旧在缩略图之后换上原图）。 */
function shouldWarmNeighborOriginals() {
  return !isTouchPrimaryInput() && !globalThis.navigator?.connection?.saveData;
}

export function preloadLightboxNeighbors(navigation = null) {
  const lb = state.lightbox;
  const e = lb.entry;
  if (!e || isLightboxEntryAccessBlocked(e)) return;
  const targets = [-1, 1]
    .map(delta => getLightboxStepTarget(delta, lb, state.list, navigation))
    .filter(Boolean);
  const warmOriginals = shouldWarmNeighborOriginals();
  const seen = new Set();
  for (const target of targets) {
    if (isLightboxEntryAccessBlocked(target.entry)) continue;
    const item = target.images[target.index];
    const thumb = imageItemUrl('image', target.entry, item);
    const ownOriginal = lightboxItemHasOriginal(target.entry, item) ? imageItemUrl('original', target.entry, item) : '';
    const originalUrl = originalWaitsForClick(item, ownOriginal) ? '' : ownOriginal;
    // 卡片小图已下好又有原图时，翻过去是小图直接接原图（renderLightbox），缩略图用不上，不预热
    const cardFirst = Boolean(originalUrl) && originalUrl !== thumb
      && Boolean(loadedCardUrl(target.entry, item.path));
    const original = warmOriginals ? originalUrl : '';
    for (const url of [cardFirst ? '' : thumb, original]) {
      if (!url || seen.has(url)) continue;
      seen.add(url);
      preloadImage(url);
    }
  }
}

export function isLightboxKeydownBlocked(ev) {
  const target = ev.target instanceof HTMLElement ? ev.target : document.activeElement;
  const tag = target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
  return Boolean(typing || isGlobalShortcutBlocked(ev, $('#lightbox')));
}

/* 灯箱里每个提示词框记住自己的原文：开关中文对照、对照表晚到或 SD 预览切换时都从这里重画，
   不从 DOM 反推（DOM 里已经混进了中文小字）。 */
const promptBlocks = new WeakMap();
const promptSelections = new WeakMap();

/* 只给用户主动切换加高度过渡；排版、换词条和异步译名仍直接落到终态。
   起点取正在显示的高度，连点时接住上一轮；动画结束由 ui-motion 交还普通样式。 */
function animatePromptChange(pre, update) {
  const height = pre.getBoundingClientRect().height;
  const bar = promptSelections.get(pre)?.bar;
  const collapsed = { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px',
    marginBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' };
  const barFrame = () => {
    if (bar.hidden) return collapsed;
    const style = getComputedStyle(bar);
    return { ...Object.fromEntries(Object.keys(collapsed).map(key => [key, style[key]])),
      height: `${bar.getBoundingClientRect().height}px` };
  };
  const beforeBar = bar && barFrame();
  cancelUiMotion(pre);
  cancelUiMotion(bar);
  update();
  const nextHeight = pre.getBoundingClientRect().height;
  const animation = Math.abs(height - nextHeight) > 1 ? animateUi(pre, [
    { height: `${height}px`, maxHeight: 'none', overflow: 'clip' },
    { height: `${nextHeight}px`, maxHeight: 'none', overflow: 'clip' },
  ], { duration: 260 }) : null;
  if (bar) {
    const hidden = bar.hidden;
    const afterBar = barFrame();
    bar.inert = hidden;
    if (beforeBar.height !== afterBar.height) {
      bar.hidden = false;
      const motion = animateUi(bar, [beforeBar, afterBar].map(frame => ({ ...frame, overflow: 'clip' })));
      if (motion) motion.finished.then(() => { if (bar.inert) bar.hidden = true; }, () => {});
      else bar.hidden = hidden;
    }
  }
  return animation;
}

function updateSelectionControls(selection) {
  const count = selection.ids.size;
  // 计数并进复制按钮：两栏窄列里操作栏才排得下一行；单独的计数只留给读屏
  selection.count.textContent = uiCount('已选 {count} 项', count);
  selection.copy.textContent = selectionCopyLabel(selection);
  selection.copy.disabled = !count;
  selection.add.disabled = !count || selection.channel === 'character-negative';
  selection.all.textContent = uiText(count === selection.pieces.length ? '清空选择' : '全选');
  if (selection === dockSelection) syncSelectionDock();
}

function selectionCopyLabel(selection) {
  return selection.ids.size ? uiCount('复制 {count} 项', selection.ids.size) : uiText('复制所选');
}

/* 手机底栏的主按钮平时是「复制正向」。有框在选 tag 时改成复制那一框的所选（没选时不可点），
   免得选完顺手点底栏把全文复制走；退出选择或换词条后恢复。几个框同时在选时，最近打开或点过 tag 的框
   接管底栏；它退出就交给另一个还在选的框，全都退出才恢复。 */
let dockSelection = null;
/* 带上了服装时，底栏和部件条的主按钮都复制整套 */
let copyWholeSet = null;

function liveSelection(selection) {
  return Boolean(selection?.active && selection.bar.isConnected);
}

function syncSelectionDock() {
  const dock = $('#copyPositiveDock');
  if (!dock) return;
  const previousLabel = dock.textContent;
  if (!liveSelection(dockSelection)) {
    dockSelection = [...document.querySelectorAll('#lightboxInfo pre')]
      .map(pre => promptSelections.get(pre))
      .find(liveSelection) || null;
  }
  const selection = dockSelection;
  if (selection) {
    dock.hidden = false;
    dock.disabled = !selection.ids.size;
    dock.textContent = selectionCopyLabel(selection);
    dock.onclick = event => {
      event.stopPropagation();
      selection.copySelected(dock);
    };
  } else {
    const copyPositive = $('#copyPositive');
    dock.hidden = !copyWholeSet && Boolean(copyPositive?.hidden);
    dock.disabled = false;
    dock.textContent = uiText(copyWholeSet ? '复制整套' : '复制正向');
    dock.onclick = copyWholeSet ? event => { event.stopPropagation(); copyWholeSet(dock); } : copyPositive?.onclick || null;
  }
  if (dock.textContent !== previousLabel && dock.getClientRects().length) {
    cancelUiMotion(dock);
    const opacity = Number(getComputedStyle(dock).opacity);
    animateUi(dock, [{ opacity: opacity * .6, translate: '0 3px' }, { opacity, translate: '0 0' }], { duration: 160 });
  }
  syncLightboxFollowUp();
}

// 复制正向后，手机底栏保留下一步；换图或重开重置，选词时先把位置交给所选复制。
// 查看原图常驻原图条、复制链接常驻「⋯」、中文对照常驻正向标题栏，不再跨容器来回搬运。
function syncLightboxFollowUp() {
  const dock = $('#copyNegativeDock');
  const actions = $('#lightboxActions');
  if (!dock || !actions) return;
  const compact = Boolean(window.matchMedia?.(LB_COMPACT_MEDIA).matches);
  const negative = $('#copyNegative');
  const active = compact && !$('#lightbox').hidden && lbNegativeFollowUpSeq > 0
    && lbNegativeFollowUpSeq === lbSeq && !liveSelection(dockSelection) && !negative?.hidden;
  dock.hidden = !active;
  dock.onclick = active ? negative?.onclick || null : null;
  dock.title = negative?.title || '';
  actions.classList.toggle('has-negative-followup', active);
  syncLightboxMoreButton();
}

function isMenuButtonVisible(button) {
  if (!button || button.hidden) return false;
  if (typeof getComputedStyle === 'function') {
    try { if (getComputedStyle(button).display === 'none') return false; } catch {}
  }
  return true;
}

function syncLightboxMoreButton() {
  const more = $('#lightboxMore');
  const list = document.querySelector?.('#lightboxActionsMinor .lb-menu-list') || $('#lightboxActionsMinor');
  const buttons = [...(document.querySelectorAll?.('#lightboxActionsMinor button') || [])];
  if (more) more.hidden = !buttons.some(isMenuButtonVisible);
  // 隐藏前后缺少可见菜单项的分组分隔线，避免出现双线或孤立顶/底线
  if (list?.children) {
    const children = [...list.children];
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (!node.classList?.contains('lb-menu-sep')) continue;
      let hasPrev = false;
      for (let p = i - 1; p >= 0; p--) {
        if (children[p].classList?.contains('lb-menu-sep')) break;
        if (children[p].tagName === 'BUTTON' && isMenuButtonVisible(children[p])) { hasPrev = true; break; }
      }
      let hasNext = false;
      for (let n = i + 1; n < children.length; n++) {
        if (children[n].tagName === 'BUTTON' && isMenuButtonVisible(children[n])) { hasNext = true; break; }
      }
      node.hidden = !(hasPrev && hasNext);
    }
  }
}

function syncLightboxFavoriteActions() {
  const lb = $('#lightbox');
  const entry = state.lightbox?.entry;
  const organize = $('#organizeLightbox');
  if (!organize) return;
  const on = Boolean(entry && !lb.hidden && isFav(entry));
  // 桌面与手机都有「⋯」菜单，收藏后两端都能从菜单进入收藏夹整理
  organize.hidden = !on || lb.classList.contains('no-image');
  if (entry && !lb.hidden) setFavoriteButtonState($('#favoriteLightbox'), on);
  syncLightboxMoreButton();
}

/* 选 tag 沿用阅读排版（同 tag-zh.js 的 renderTagZhPrompt）：有中文的 tag 是「英文 + 中文小字」小块，
   没中文的是行内文字、能跨行接着排；逗号、空格、换行照原文，权重照样上色。只是每个 tag 都能点，点中的高亮。
   进出选择模式版面基本不跳。tag 用 span 而不是 button：button 不能行内折行。 */
function renderPromptSelection(pre, selection) {
  const shards = isTagZhEnabled() ? peekTagZh(selection.codexId) : null;
  let translated = false;
  const fragment = document.createDocumentFragment();
  for (const [index, piece] of selection.pieces.entries()) {
    if (index) fragment.append(piece.before.replace(/[,，]/g, '') || (piece.before ? ' ' : ''));
    const hit = isTagZhEnabled() && lookupTagZh(shards, piece.key, piece.hit);
    const token = document.createElement('span');
    token.className = `prompt-selection-token${hit ? ' has-zh' : ''}`;
    token.dataset.fragmentId = piece.id;
    token.tabIndex = 0;
    token.setAttribute('role', 'button');
    token.setAttribute('aria-pressed', String(selection.ids.has(piece.id)));
    const after = selection.pieces[index + 1]?.before || '';
    const label = piece.raw + (after.match(/[,，]/)?.[0] || '');
    const grouped = isTagZhEnabled() && piece.group?.length && renderTagZhPrompt(token, label, {
      shards, field: { text:label, ranges:piece.group },
    });
    if (!grouped) writeTagLabel(token, label, hit, piece.negative);
    translated ||= !!(hit || grouped);
    decoratePromptWeights(token, label);
    token.title = uiMsg('{0}按住 Shift 点选一段', piece.opaque ? uiText('这段语法作为整体选取，以保留原意；') : '');
    const toggle = event => {
      // 连选以最近一次普通点选为起点，只补选这段，保留框里其它已选项。
      if (event.shiftKey && selection.anchor !== null) {
        const start = Math.min(selection.anchor, index);
        const end = Math.max(selection.anchor, index);
        for (let i = start; i <= end; i++) selection.ids.add(selection.pieces[i].id);
        pre.querySelectorAll('.prompt-selection-token').forEach(item => {
          item.setAttribute('aria-pressed', String(selection.ids.has(item.dataset.fragmentId)));
        });
      } else {
        if (selection.ids.has(piece.id)) selection.ids.delete(piece.id);
        else selection.ids.add(piece.id);
        selection.anchor = index;
        token.setAttribute('aria-pressed', String(selection.ids.has(piece.id)));
      }
      dockSelection = selection;   // 点过 tag 的框接管底栏
      updateSelectionControls(selection);
    };
    token.onmousedown = event => {
      // Shift 点击不同时触发浏览器的原生文字扩选。
      if (event.button === 0 && event.shiftKey) event.preventDefault();
    };
    token.onclick = event => {
      event.stopPropagation();
      toggle(event);
      if (event.shiftKey) token.focus({ preventScroll: true });
    };
    token.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      toggle(event);
    };
    fragment.append(token);
  }
  pre.replaceChildren(fragment);
  pre.classList.add('prompt-selecting');
  // 与阅读时同一套行高：有中文小字才是对照排版
  pre.classList.toggle('tag-zh-on', translated);
  updateSelectionControls(selection);
  syncPromptFold(pre);
}

function stopPromptSelection(pre) {
  const selection = promptSelections.get(pre);
  if (!selection) return;
  selection.pieces = [];
  selection.active = false;
  selection.ids.clear();
  selection.anchor = null;
  cancelUiMotion(selection.bar);
  selection.bar.hidden = true;
  selection.bar.inert = true;
  selection.toggle.setAttribute('aria-pressed', 'false');
  pre.classList.remove('prompt-selecting');
  if (selection === dockSelection) syncSelectionDock();
}

export function bindPromptSelection(pre, text, { entry, channel = 'positive', characterIndex, label = '' } = {}) {
  if (!pre) return;
  const previous = promptSelections.get(pre);
  cancelUiMotion(previous?.bar);
  previous?.toggle.remove();
  previous?.bar.remove();
  if (previous && previous === dockSelection) syncSelectionDock();
  promptSelections.delete(pre);
  pre.classList.remove('prompt-selecting');
  if (!String(text || '').trim()) return;
  const head = pre.previousElementSibling;
  if (!head?.classList.contains('section-head')) return;
  const makeButton = (text, className = '') => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `${className} ui-press`.trim();
    button.textContent = uiText(text);
    return button;
  };
  const toggle = makeButton(uiText('选择 tag'), 'prompt-selection-toggle');
  toggle.setAttribute('aria-pressed', 'false');
  toggle.title = uiText('先点起点，再按住 Shift 点击终点，连续选择一段 tag');
  // 和中文对照、SD 预览排在一起，「复制」留在行尾
  const copyButton = [...head.children]
    .find(el => el.tagName === 'BUTTON' && !el.matches('.tag-zh-toggle,.sd-preview-toggle'));
  head.insertBefore(toggle, copyButton || null);
  const bar = document.createElement('div');
  bar.className = 'prompt-selection-bar';
  bar.hidden = true;
  const count = document.createElement('span');
  count.className = 'prompt-selection-count';
  count.setAttribute('role', 'status');
  const all = makeButton(uiText('全选'));
  const copy = makeButton(uiText('复制所选'), 'prompt-selection-copy');
  const add = makeButton(uiText('加入当前方案'));
  // 退出放在行尾的 ×：窄栏折行时不会单独剩一个「取消」掉在第二行
  const cancel = makeButton('', 'prompt-selection-close');
  cancel.setAttribute('aria-label', uiText('退出选择'));
  cancel.title = uiText('退出选择');
  cancel.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"/></svg>';
  bar.append(count, all, copy, add, cancel);
  if (channel === 'character-negative') {
    const note = document.createElement('span');
    note.className = 'prompt-selection-note';
    note.textContent = uiText('角色负面复制后粘贴到对应角色的负面栏；不会加入全局负面。');
    add.title = uiText('角色负面不能加入方案');
    bar.append(note);
  }
  // 放在框上方并吸顶：tag 多时框很长，挂在下面就要滚好几屏才找得到「复制所选」
  pre.before(bar);
  const selection = {
    active: false, ids: new Set(), anchor: null, pieces: [], text: String(text),
    entry, channel, characterIndex, label, codexId: lightboxEntrySourceId(entry),
    toggle, bar, count, all, copy, add,
  };
  promptSelections.set(pre, selection);
  const finish = () => {
    animatePromptChange(pre, () => {
      stopPromptSelection(pre);
      renderPromptBlock(pre, text, { highlighted: true, codexId: selection.codexId });
    });
    toggle.focus();
  };
  toggle.onclick = event => {
    event.stopPropagation();
    if (selection.active) { finish(); return; }
    if (!refreshLightboxAccess(entry)) return;
    animatePromptChange(pre, () => {
      selection.pieces = tokenizePrompt(text, isTagZhEnabled() ? promptBlocks.get(pre)?.field : null);
      selection.active = true;
      bar.hidden = false;
      bar.inert = false;
      toggle.setAttribute('aria-pressed', 'true');
      dockSelection = selection;
      head.querySelector('.sd-preview-toggle')?.setAttribute('aria-pressed', 'false');
      pre.classList.remove('sd-previewing');
      clearTagZhDetails(pre.parentElement);
      renderPromptBlock(pre, text, { highlighted: true, codexId: selection.codexId });
    });
    pre.querySelector('.prompt-selection-token')?.focus({ preventScroll: true });
  };
  all.onclick = event => {
    event.stopPropagation();
    if (selection.ids.size === selection.pieces.length) selection.ids.clear();
    else selection.pieces.forEach(piece => selection.ids.add(piece.id));
    selection.anchor = null;
    dockSelection = selection;
    pre.querySelectorAll('.prompt-selection-token').forEach(token => {
      token.setAttribute('aria-pressed', String(selection.ids.has(token.dataset.fragmentId)));
    });
    updateSelectionControls(selection);
  };
  cancel.onclick = event => { event.stopPropagation(); finish(); };
  const selectedFragment = () => ({
    text: serializeSelection(text, selection.ids,selection.pieces), channel, characterIndex,
    scope: 'selection', label,
    ...(entry.communityId && { imageIndex: state.lightbox.index,
      starts: selection.pieces.filter(p => selection.ids.has(p.id)).map(p => p.start) }),
  });
  // 反馈落在被点的按钮上：操作栏的复制，或手机底栏（syncSelectionDock）
  selection.copySelected = anchor => {
    if (!selection.ids.size || !refreshLightboxAccess(entry)) return;
    const fragment = selectedFragment();
    void copyText(fragment.text, uiCount('已复制 {count} 项', selection.ids.size) + '：' + entry.title, anchor, { entry, fragment });
  };
  copy.onclick = event => {
    event.stopPropagation();
    selection.copySelected(copy);
  };
  add.onclick = async event => {
    event.stopPropagation();
    if (!selection.ids.size || channel === 'character-negative' || !refreshLightboxAccess(entry)) return;
    const restoreFocus = document.activeElement === add;
    add.disabled = true;
    try {
      const snapshot = snapshotFragment(entry, selectedFragment());
      const { addSourceToPlan } = await import('./tag-relay-compose.js');
      if (!snapshotLocked(snapshot)) await addSourceToPlan(snapshot, { focus: false });
    } catch {
      toast(uiText('未能加入方案，再点一次重试'), '!');
    } finally {
      updateSelectionControls(selection);
      if (restoreFocus && add.isConnected && selection.active && sameLightboxEntry(state.lightbox?.entry, entry)) add.focus({ preventScroll: true });
    }
  };
}

export function renderPromptBlock(pre, text, { highlighted = false, codexId,field=promptBlocks.get(pre)?.field } = {}) {
  if (!pre) return;
  cancelUiMotion(pre);
  const source = String(text || '');
  const sourceCodexId = codexId ?? lightboxEntrySourceId(state.lightbox?.entry);
  promptBlocks.set(pre, { text: source, highlighted, codexId: sourceCodexId,field });
  const selection = promptSelections.get(pre);
  if (selection?.active) { renderPromptSelection(pre, selection); return; }
  const terms = highlighted ? currentPromptHighlightTerms(state.lightbox?.entry, state.lightbox?.index) : [];
  const shards = isTagZhEnabled() ? peekTagZh(sourceCodexId) : null;
  const translated = isTagZhEnabled() && renderTagZhPrompt(pre, source, { shards, terms,
    field:field?.text===source && !pre.classList.contains('sd-previewing')?field:null });
  pre.classList.toggle('tag-zh-on', translated);
  if (!translated) {
    if (highlighted) renderHighlightedText(pre, source, terms);
    else pre.textContent = source;
  }
  // 三条渲染路径画完后统一给权重语法上色；只包 span，不改字
  decoratePromptWeights(pre, source);
  syncPromptFold(pre);
}

function forgetPromptBlock(pre, text) {
  if (!pre) return;
  cancelUiMotion(pre);
  promptBlocks.delete(pre);
  bindPromptSelection(pre, '');
  pre.classList.remove('tag-zh-on', 'prompt-folded');
  pre.textContent = text;
  const toggle = promptFoldToggles.get(pre);
  if (toggle) toggle.hidden = true;
  promptFoldObserver?.unobserve(pre);
}

/* 长提示词默认折起：框限高（--prompt-fold，样式表按断点给）、底部渐隐，框下一行「展开全部」。
   复制按钮在框上方，复制的始终是全文。展开状态按正向 / 负面 / 角色词分开记，本页内翻词条沿用（同画师栏）；
   选择 tag 时整框显示；搜索命中落在折起的部分时这一框直接展开。藏起的不到三行就不折，免得点开只多一行。 */
const PROMPT_FOLD_SLACK = 56;
const PROMPT_FOLD_FADE = 40;           // 与样式表渐隐高度一致：命中落在渐隐带里也算看不清
const expandedPromptKinds = new Set();
const promptFoldToggles = new WeakMap();
const promptFoldKept = new WeakMap();  // 命中撑开后又手动收起的那段原文，重画时不再撑开
const promptFoldPending = new Set();
let promptFoldObserver = null;

export const forgetPromptFold = pre => promptFoldObserver?.unobserve(pre);
let promptFoldFrame = 0;

function promptFoldKind(pre) {
  if (pre.id === 'lightboxTags') return 'positive';
  if (pre.id === 'lightboxNegative') return 'negative';
  return 'character';
}

function observePromptFold(pre) {
  if (!promptFoldObserver && 'ResizeObserver' in window) {
    // 换窗口宽度、单双栏切换、框从隐藏到显示都要重量；回调里直接改框高会报循环告警，挪到下一帧
    promptFoldObserver = new ResizeObserver(entries => {
      entries.forEach(entry => promptFoldPending.add(entry.target));
      if (promptFoldFrame) return;
      promptFoldFrame = requestAnimationFrame(() => {
        promptFoldFrame = 0;
        const targets = [...promptFoldPending];
        promptFoldPending.clear();
        targets.forEach(syncPromptFold);
      });
    });
  }
  promptFoldObserver?.observe(pre);
}

function promptFoldToggle(pre) {
  let toggle = promptFoldToggles.get(pre);
  if (!toggle) {
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'prompt-fold-toggle ui-press';
    if (pre.id) toggle.setAttribute('aria-controls', pre.id);
    toggle.onclick = event => {
      event.stopPropagation();
      const open = toggle.getAttribute('aria-expanded') === 'true';
      if (open) {
        expandedPromptKinds.delete(promptFoldKind(pre));
        promptFoldKept.set(pre, promptBlocks.get(pre)?.text);
      } else {
        expandedPromptKinds.add(promptFoldKind(pre));
      }
      const motion = animatePromptChange(pre, () => syncPromptFold(pre));
      // 在长框底部收起后框缩回去，把按钮带回视野，免得一下跳到下面的小节
      const reveal = () => { if (pre.classList.contains('prompt-folded')) toggle.scrollIntoView({ block: 'nearest' }); };
      if (open && motion) motion.finished.then(reveal, () => {});
      else if (open) reveal();
    };
    promptFoldToggles.set(pre, toggle);
  }
  // 中文对照的说明行由 tag-zh.js 插在框后面，按钮跟在它后面也行，只要还在框下方
  if (!toggle.isConnected) pre.after(toggle);
  return toggle;
}

function promptHitFolded(pre, limit) {
  const top = pre.getBoundingClientRect().top;
  return [...pre.querySelectorAll('mark')]
    .some(mark => mark.getBoundingClientRect().bottom - top > limit - PROMPT_FOLD_FADE);
}

function syncPromptFold(pre) {
  if (!pre?.isConnected) return;
  const block = promptBlocks.get(pre);
  if (block) observePromptFold(pre);
  const limit = parseFloat(getComputedStyle(pre).getPropertyValue('--prompt-fold')) || 0;
  const long = Boolean(block && limit && !promptSelections.get(pre)?.active
    && pre.scrollHeight > limit + PROMPT_FOLD_SLACK);
  if (!long) {
    pre.classList.remove('prompt-folded');
    const toggle = promptFoldToggles.get(pre);
    if (toggle) toggle.hidden = true;
    return;
  }
  const open = expandedPromptKinds.has(promptFoldKind(pre))
    || (promptFoldKept.get(pre) !== block.text && promptHitFolded(pre, limit));
  pre.classList.toggle('prompt-folded', !open);
  const toggle = promptFoldToggle(pre);
  toggle.hidden = false;
  toggle.textContent = uiText(open ? '收起' : '展开全部');
  toggle.setAttribute('aria-expanded', String(open));
}

function rerenderPromptBlocks() {
  const info = $('#lightboxInfo');
  if (!info) return;
  clearTagZhDetails(info);
  for (const pre of info.querySelectorAll('pre')) {
    const block = promptBlocks.get(pre);
    if (block) renderPromptBlock(pre, block.text, block);
  }
}

function entryHasPromptText(entry) {
  if (String(entry?.tags || '').trim() || String(entry?.negative || '').trim()) return true;
  return (Array.isArray(entry?.characterPrompts) ? entry.characterPrompts : [])
    .some(item => String(item?.prompt || '').trim() || String(item?.negative || '').trim());
}

/* 只有一个开关（在正向提示词标题栏），全部提示词框一起变。对照表第一次要下载，
   先按原文出、到货再原位换成对照排版；这期间换了词条就丢弃这次结果。 */
function syncTagZhForEntry(entry, seq, shown = entry) {
  const toggle = $('#tagZhToggle');
  const hasPrompt = entryHasPromptText(entry);
  if (toggle) {
    toggle.hidden = !hasPrompt || (!entry?.communityId && isTagZhUnavailable());
    toggle.setAttribute('aria-pressed', isTagZhEnabled() ? 'true' : 'false');
  }
  if (!hasPrompt || !isTagZhEnabled()) return;
  const codexId = lightboxEntrySourceId(entry);
  if (isTagZhComplete(codexId)) return;
  loadTagZh(codexId).then(() => {
    if (seq !== lbSeq || !sameLightboxEntry(state.lightbox?.entry, shown)) return;
    if (toggle) toggle.hidden = !entry?.communityId && isTagZhUnavailable();
    rerenderPromptBlocks();
  });
}

export function renderCharacterPrompts(entry, { prompts: source = entry?.characterPrompts, imageLabel = '' } = {}) {
  const block = $('#characterPromptsBlock');
  const container = $('#lightboxCharacterPrompts');
  if (!block || !container) return;
  const prompts = Array.isArray(source) ? source : [];
  container.querySelectorAll('pre').forEach(pre => promptFoldObserver?.unobserve(pre));
  container.replaceChildren();
  block.hidden = !prompts.length;
  if (!prompts.length) return;

  // own 是词条自己的那段；接上服装时 prompt 是接好的全文，框里仍分两段显示
  const addPromptBox = (parent, labelText, prompt, message, channel, characterIndex, own = prompt) => {
    if (!String(prompt || '').trim()) return;
    const head = document.createElement('div');
    head.className = 'section-head';
    const label = document.createElement('div');
    label.className = 'section-label';
    // 窄栏放不下完整说法：界面写「char1 负面」，按钮只写「复制」。复制和中转站里的标签仍用 labelText
    const negative = channel === 'character-negative';
    const shownLabel = negative ? labelText.replace(/ Negative$/, (' ' + uiText('负面'))) : labelText;
    label.textContent = shownLabel;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'ui-press';
    copy.textContent = negative ? uiText('复制') : uiMsg('复制 {0}', shownLabel);
    copy.title = uiMsg('复制 {0}', shownLabel);
    copy.setAttribute('aria-label', uiMsg('复制 {0}', shownLabel));
    // 逐图角色词进中转站时标题带上图号，否则各图的 char1 分不清
    const fragmentLabel = imageLabel ? `${imageLabel} ${labelText}` : labelText;
    copy.onclick = ev => {
      ev.stopPropagation();
      if (!refreshLightboxAccess(entry)) return;
      copyText(prompt, `${message}${imageLabel ? `（${imageLabel}）` : ''}：${entry.title}`, copy, {
        entry, fragment: { text: prompt, channel, scope: channel, characterIndex, imageIndex: state.lightbox.index, label: fragmentLabel },
      });
    };
    head.append(label, copy);
    const content = document.createElement('pre');
    renderPromptBlock(content, own, { highlighted: true, codexId: lightboxEntrySourceId(entry),
      field:communityField(entry,state.lightbox?.index,channel+'-'+characterIndex,own) });
    parent.append(head, content);
    bindPromptSelection(content, own, { entry, channel, characterIndex, label: fragmentLabel });
  };

  for (const [characterIndex, item] of prompts.entries()) {
    const prompt = document.createElement('section');
    prompt.className = 'character-prompt';
    const label = String(item.label || 'char').trim() || 'char';
    addPromptBox(prompt, label, item.prompt, uiMsg('已复制 {0}', label), 'character-positive', characterIndex, item.own);
    if (String(item.negative || '').trim()) {
      const negative = document.createElement('div');
      negative.className = 'character-prompt-negative';
      addPromptBox(negative, `${label} Negative`, item.negative, uiMsg('已复制 {0} 负面', label), 'character-negative', characterIndex);
      prompt.appendChild(negative);
    }
    container.appendChild(prompt);
  }
  // 框是先画后挂上去的，挂上以后才量得出高度
  container.querySelectorAll('pre').forEach(syncPromptFold);
}

export function lightboxOriginalCopy(status, readable, { unverifiedUpload = false } = {}) {
  if (unverifiedUpload) {
    if (status === 'loading') return { label: uiText('上传图加载中…'), tip: uiText('上传图加载中') };
    if (status === 'ready') return { label: uiText('上传图 ✓'), tip: uiText('可查看或保存上传图') };
    if (status === 'failed') return { label: uiText('上传图加载失败'), tip: uiText('可点「查看上传图」在新标签页打开') };
  }
  // 用户上传文件的生成参数未经逐图验证；物理原图可用不代表承诺可读参数。
  if (document.body.classList.contains('local-edition')) {
    if (status === 'loading') return { label: uiText('原图加载中…'), tip: uiText('原图加载中') };
    if (status === 'ready') return { label: uiText('原图 ✓'), tip: uiText('原图可查看或保存') };
  }
  if (status === 'unavailable') {
    return { label: uiText('无原图'), tip: uiText('本法典不提供原图，仅可查看缩略图') };
  }
  if (status === 'loading') {
    return { label: uiText('原图加载中…'), tip: readable ? uiText('原图加载中') : uiText('原图加载中，仅供查看或保存') };
  }
  if (status === 'ready') {
    return { label: uiText('原图 ✓'), tip: readable ? uiText('含生成参数') : uiText('原图可查看或保存；此来源不提供可读取的生成参数') };
  }
  if (status === 'deferred') {
    return { label: uiText('加载原图'), tip: readable ? uiText('原图含生成参数，当前为预览图') : uiText('当前是预览图') };
  }
  if (status === 'failed') {
    return { label: uiText('原图加载失败'), tip: uiText('原图加载失败；当前缩略图不含生成参数') };
  }
  return { label: uiText('仅缩略图'), tip: uiText('仅提供缩略图，无法从图片读取生成参数') };
}

export function lightboxOriginalAction(available, sourceAllowsOriginal = available, unverifiedUpload = false) {
  if (available) {
    const label = unverifiedUpload ? uiText('查看上传图') : uiText('查看原图');
    return { disabled: false, label, title: uiText('在新标签页') + label };
  }
  return {
    disabled: true,
    label: uiText('无原图'),
    title: sourceAllowsOriginal ? uiText('当前图片未提供原图') : uiText('本法典不提供原图'),
  };
}

/* 原图没到手时拖出去的只是缩略图，NovelAI 读不出参数，容易被当成这张图没参数。
   能读参数的来源在加载中 / 加载失败时拦下这次拖动，返回要显示的说明；其余情况放行。 */
export function lightboxOriginalDragHint(status, readable) {
  if (!readable) return '';
  if (status === 'loading') return uiText('原图加载中，加载完再拖');
  if (status === 'deferred') return uiText('当前是预览图，点「加载原图」后再拖');
  if (status === 'failed') return uiText('原图加载失败，点「查看原图」在新标签页打开');
  return '';
}

function showLightboxNotice(text) {
  const notice = $('#lightboxNotice');
  if (!notice) return;
  clearTimeout(lbNoticeTimer);
  notice.textContent = text;
  void notice.offsetWidth;
  notice.classList.add('is-shown');
  lbNoticeTimer = window.setTimeout(() => hideLightboxNotice(), 2400);
}

function hideLightboxNotice({ immediate = false } = {}) {
  const notice = $('#lightboxNotice');
  clearTimeout(lbNoticeTimer);
  lbNoticeTimer = 0;
  if (!notice) return;
  notice.classList.remove('is-shown');
  // 等淡出结束再清空文字；清空后 :empty 收起元素，读屏也不会再读到旧说明。
  if (immediate) notice.textContent = '';
  else lbNoticeTimer = window.setTimeout(() => { lbNoticeTimer = 0; notice.textContent = ''; }, 200);
}

/* 原图状态胶囊贴在图片左下角，图框微光框（#lightboxOrigFrame）严格套在图片外缘 0px 贴边；
   图还没尺寸时清掉内联位置，等待图片撑开后再同步。 */
function placeOriginalStatus() {
  const statusEl = $('#lightboxOriginalStatus');
  const frameEl = $('#lightboxOrigFrame');
  const img = $('#lightboxImg');
  const stage = $('#lightboxStage');
  if (!img || !stage) return;
  const s = stage.getBoundingClientRect();
  const i = img.getBoundingClientRect();
  if (!i.width || !i.height || !s.width) {
    if (statusEl) {
      statusEl.style.left = '';
      statusEl.style.bottom = '';
    }
    if (frameEl) {
      delete frameEl.dataset.ready;
      frameEl.style.left = '';
      frameEl.style.top = '';
      frameEl.style.width = '';
      frameEl.style.height = '';
    }
    return;
  }
  if (statusEl) {
    statusEl.style.left = `${Math.round(i.left - s.left + 12)}px`;
    statusEl.style.bottom = `${Math.round(s.bottom - i.bottom + 12)}px`;
  }
  if (frameEl) {
    frameEl.style.left = `${Math.round(i.left - s.left)}px`;
    frameEl.style.top = `${Math.round(i.top - s.top)}px`;
    frameEl.style.width = `${Math.round(i.width)}px`;
    frameEl.style.height = `${Math.round(i.height)}px`;
    frameEl.dataset.ready = '1';
  }
}

function applyOriginalPresentation(seq, status, readable, unverifiedUpload, derived = '') {
  if (seq !== lbSeq) return;
  clearTimeout(lbOriginalStatusTimer);
  clearTimeout(lbOriginalVisualTimer);
  clearTimeout(lbOriginalFlashTimer);
  lbOriginalStatusTimer = 0;
  lbOriginalVisualTimer = 0;
  lbOriginalFlashTimer = 0;
  lbOriginalState = { status, readable };
  const lb = $('#lightbox');
  if (status === 'ready') hideLightboxNotice();
  // 只有能读参数的原图才换光标：加载中显示等待，就绪后显示可抓取。
  lb.dataset.original = readable ? status : '';
  lb.classList.toggle('is-orig-loading', status === 'loading');
  if (status === 'loading') {
    lbOriginalVisualShown = false;
    lb.dataset.origVisual = '0';
    lb.classList.remove('is-orig-just-ready');
    // 250ms 防闪门控：本地/缓存秒开的原图不晃出绕边流光；超过 250ms 仍在加载才渐现图框流光与暗玻璃胶囊。
    lbOriginalVisualTimer = window.setTimeout(() => {
      lbOriginalVisualTimer = 0;
      if (seq !== lbSeq || lbOriginalState.status !== 'loading') return;
      lbOriginalVisualShown = true;
      $('#lightbox').dataset.origVisual = '1';
      placeOriginalStatus();
    }, LB_ORIGINAL_VISUAL_DELAY);
  } else if (status === 'ready') {
    const hadVisual = lbOriginalVisualShown;
    lbOriginalVisualShown = false;
    lb.dataset.origVisual = '0';
    if (hadVisual && !prefersReducedMotion() && !document.documentElement?.classList?.contains('motion-off')) {
      lb.classList.remove('is-orig-just-ready');
      void lb.offsetWidth;
      lb.classList.add('is-orig-just-ready');
      placeOriginalStatus();
      lbOriginalFlashTimer = window.setTimeout(() => {
        lbOriginalFlashTimer = 0;
        if (seq === lbSeq) $('#lightbox')?.classList?.remove('is-orig-just-ready');
      }, LB_ORIGINAL_FLASH_DURATION);
    } else {
      lb.classList.remove('is-orig-just-ready');
    }
  } else {
    lbOriginalVisualShown = false;
    lb.dataset.origVisual = '0';
    lb.classList.remove('is-orig-just-ready');
  }
  const statusEl = $('#lightboxOriginalStatus');
  const tip = $('#lightboxTip') || document.querySelector?.('.lightbox-tip');
  const strip = $('#lightboxOrigStrip');
  const badge = $('#lightboxOrigBadge');
  const copy = lightboxOriginalCopy(status, readable, { unverifiedUpload });
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.dataset.state = status;
    statusEl.classList.remove('is-faded');
    statusEl.textContent = uiText(copy.label);
    placeOriginalStatus();
  }
  // 参数未验证的上传图不跟原图同一个图标，用缩略图的（CSS 里非原图状态都落到它）。
  const origState = derived && readable ? 'derived' : unverifiedUpload && status === 'ready' ? 'upload' : status;
  if (strip?.dataset) strip.dataset.state = origState;
  if (badge) {
    const badgeText = readable
      ? (derived === 'inpaint' ? uiText('原图 · 重绘') : derived === 'upscale' ? uiText('原图 · 放大') : uiText('原图'))
      : (unverifiedUpload && status === 'ready' ? uiText('上传图') : '');
    badge.textContent = uiText(badgeText);
    badge.hidden = !badgeText;
  }
  if (tip) tip.textContent = uiText(copy.tip);
  if (strip) strip.title = uiText(readable && status === 'ready' ? '原图含生成参数' : copy.tip);
  if (status === 'ready' && statusEl) {
    lbOriginalStatusTimer = window.setTimeout(() => {
      lbOriginalStatusTimer = 0;
      if (seq === lbSeq) statusEl.classList.add('is-faded');
    }, 2200);
  }
}

const compactPromptText = text => String(text || '').replace(/\s+/g, ' ').trim();

/* 静态套图每张图的正向存在 images[].rawTag，顶层 tags / negative / characterPrompts 取封面
   （见社区图包导入约定）。非封面图的 rawTag 与封面不同，才换成这张图自己的正向；
   只差换行空白的仍显示顶层 tags，封面永远显示顶层 tags（编辑器改的是它）。 */
export function lightboxImagePositive(entry, images, index) {
  const tags = String(entry?.tags || '');
  const list = Array.isArray(images) ? images : [];
  if (entry?.communityId) {
    const image = list[index];
    const { tags: text } = communityImagePrompts(entry.communityPromptDefaults || entry, image);
    return { text, perImage: typeof image?.rawTag === 'string' };
  }
  const own = String(list[index]?.rawTag || '');
  if (index === 0 || !own.trim()) return { text: tags, perImage: false };
  const cover = String(list[0]?.rawTag || '').trim() ? list[0].rawTag : tags;
  if (compactPromptText(own) === compactPromptText(cover)) return { text: tags, perImage: false };
  return { text: own, perImage: true };
}

/* 逐图负面 / 角色词由 tools/backfill_pack_image_prompts.py 从原图写进 images[]，只存与顶层不同的；
   词条带 perImagePrompts 表示整组已核对，图上缺省即与顶层相同。没有这个标记时，
   逐图正向配的负面与角色词只能取封面，标题注明出处。 */
export function lightboxImagePrompts(entry, images, index) {
  const list = Array.isArray(images) ? images : [];
  const positive = lightboxImagePositive(entry, list, index);
  const item = entry?.communityId || index !== 0 ? list[index] : null;
  const defaults = entry?.communityPromptDefaults || entry;
  const ownNegative = typeof item?.negative === 'string';
  const ownCharacters = Array.isArray(item?.characterPrompts);
  const coverOnly = !entry?.communityId && positive.perImage && entry?.perImagePrompts !== true;
  return {
    tags: positive.text,
    negative: ownNegative ? item.negative : String(defaults?.negative || ''),
    characterPrompts: ownCharacters ? item.characterPrompts : (defaults?.characterPrompts || []),
    ownTags: positive.perImage,
    ownNegative,
    ownCharacters,
    negativeFromCover: coverOnly && !ownNegative,
    charactersFromCover: coverOnly && !ownCharacters,
  };
}

/* 负面和角色词只能取封面那张时，标题上注明出处。 */
function setCoverSourceLabel(block, fromCover) {
  const label = block?.querySelector('.section-label');
  if (!label) return;
  label.dataset.baseLabel ??= label.textContent;
  label.textContent = fromCover ? uiMsg('{0}（第 1 张）', label.dataset.baseLabel) : label.dataset.baseLabel;
}

/* 看大图计时。同一张图重画不重新算；换图或关闭时，没等到的由统计模块记下。 */
function timeOriginal(src) {
  if (src && lbOriginalTiming?.src === src) return;
  lbOriginalTiming?.done?.('left');
  lbOriginalTiming = src ? { src, done: beginSiteDetailTiming() } : null;
}

/* 正向、角色词、负面和它们的复制按钮。带上或摘下服装时只重画这一段，图片和阅读位置不动。 */
export function renderLightboxWords(seq = lbSeq) {
  const lb = state.lightbox;
  const shown = lb.entry;
  const { link } = lb;
  // 看服装图时词不换，仍是母条或刚看过的那一版
  const source = link ? link.base : shown;
  const prompts = source === shown ? lightboxImagePrompts(source, lb.images, lb.index)
    : lightboxImagePrompts(source, entryImages(source), 0);
  const merged = link && linkUi().mergedWords(link);
  // 复制和中转站认的那份：附属带母条名，带上服装时是接好的整条
  const e = merged ? merged.entry : namedEntry(source);
  const own = prompts.tags;
  const positive = merged ? merged.tags : own;
  const { negative } = prompts;
  const characterPrompts = merged ? merged.characterPrompts : prompts.characterPrompts;
  const exampleModel = String((e.communityId && (lb.images[lb.index]?.model ?? e.model))
    || findCodexMeta(lightboxEntrySourceId(e))?.exampleModel || '').trim();
  const differsFromCard = e.communityId && (positive !== e.tags || negative !== e.negative || characterPrompts !== e.characterPrompts);
  const perImage = lb.images.length > 1 && (prompts.ownTags || prompts.ownNegative || prompts.ownCharacters || differsFromCard);
  const imageLabel = lb.images.length > 1 ? uiMsg('第 {0} 张', lb.index + 1) : '';
  // 只有这张图自己的那一段才带「第 N 张」：中转站标题、复制提示都按段区分
  const labelFor = own => (own ? imageLabel : '');
  const noteFor = own => (own && imageLabel ? `（${imageLabel}）` : '');
  const hasPositive = Boolean(own.trim());
  stopPromptSelection($('#lightboxTags'));
  stopPromptSelection($('#lightboxNegative'));
  clearTagZhDetails($('#lightboxInfo'));
  if (hasPositive) renderPromptBlock($('#lightboxTags'), own, { highlighted: true,field:communityField(e,lb.index,'positive',own) });
  else forgetPromptBlock($('#lightboxTags'), uiText('暂无站内可复制 tags。'));
  renderCharacterPrompts(e, { prompts: characterPrompts, imageLabel: labelFor(prompts.ownCharacters) });
  if (negative) renderPromptBlock($('#lightboxNegative'), negative,{field:communityField(e,lb.index,'negative',negative)});
  else forgetPromptBlock($('#lightboxNegative'), '');
  $('#lightboxNote').textContent = e.note || '';
  $('#negativeBlock').hidden = !negative;
  $('#noteBlock').hidden = !e.note;
  setCoverSourceLabel($('#negativeBlock'), prompts.negativeFromCover);
  setCoverSourceLabel($('#characterPromptsBlock'), prompts.charactersFromCover);

  const bindSdPreview = (button, pre, source, { highlighted = false } = {}) => {
    if (!button || !pre) return;
    const available = Boolean(state.sdMode && String(source || '').trim());
    button.hidden = !available;
    button.setAttribute('aria-pressed', 'false');
    pre.classList.remove('sd-previewing');
    button.onclick = available ? event => {
      event.stopPropagation();
      stopPromptSelection(pre);
      const enabled = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      pre.classList.toggle('sd-previewing', enabled);
      clearTagZhDetails(pre.parentElement);
      if (enabled) renderPromptBlock(pre, naiToSd(source));
      else renderPromptBlock(pre, source, { highlighted });
    } : null;
  };
  bindSdPreview($('#sdPositivePreview'), $('#lightboxTags'), own, { highlighted: true });
  bindSdPreview($('#sdNegativePreview'), $('#lightboxNegative'), negative);
  bindPromptSelection($('#lightboxTags'), own, { entry: e, channel: 'positive', label: labelFor(prompts.ownTags) });
  bindPromptSelection($('#lightboxNegative'), negative, { entry: e, channel: 'negative', label: labelFor(prompts.ownNegative) });
  linkUi()?.renderDetailLinks(link, merged);
  syncTagZhForEntry(e, seq, shown);
  renderArtistStrip(source, own, lightboxEntrySourceId(source));
  // v5 画师词典的单画师词条改用画师版式（画风、post、辨识度、例图、画风接近、出现在画风串），提示词区块由 CSS 收起
  renderArtistProfile(source);

  $('#copyPositive').hidden = !positive.trim();
  $('#copyPositive').title = uiText(state.sdMode ? '将以 Stable Diffusion 格式复制' : isLocalModel(exampleModel) ? '复制原文' : '复制 NovelAI 原文');
  $('#copyPositive').onclick = async ev => {
    ev.stopPropagation();
    if (!refreshLightboxAccess(shown)) return;
    const result = await copyText(positive, `${uiText('已复制正向')}${noteFor(prompts.ownTags)}：${e.title}`, ev.currentTarget, {
      entry: e,
      fragment: { text: positive, channel: 'positive', scope: 'positive', imageIndex: lb.index, label: labelFor(prompts.ownTags) },
      followUp: negative.trim() ? {
        label: uiText('再复制负面'),
        text: negative,
        message: `${uiText('已复制负面')}${noteFor(prompts.ownNegative)}：${e.title}`,
        fragment: { text: negative, channel: 'negative', scope: 'negative', imageIndex: lb.index, label: labelFor(prompts.ownNegative) },
      } : null,
    });
    if (result.ok && negative.trim() && seq === lbSeq && !$('#lightbox').hidden) {
      lbNegativeFollowUpSeq = seq;
      syncLightboxFollowUp();
    }
  };
  // 手机底栏的「复制正向」与小节里的同一个动作，复制反馈落在被点的那个按钮上
  const dockCopy = $('#copyPositiveDock');
  if (dockCopy) dockCopy.title = $('#copyPositive').title;
  // 换词条时各框都已退出选择（角色词框是重建的），底栏回到「复制正向」
  dockSelection = null;
  copyWholeSet = merged?.copy;
  $('#lightbox').classList.toggle('lb-with-parts', Boolean(merged));
  syncSelectionDock();
  $('#copyNegative').hidden = !negative;
  $('#copyNegative').title = uiText(state.sdMode ? '将以 Stable Diffusion 格式复制' : isLocalModel(exampleModel) ? '复制原文' : '复制 NovelAI 原文');
  $('#copyNegative').onclick = ev => {
    ev.stopPropagation();
    if (!refreshLightboxAccess(shown)) return;
    copyText(negative, `${uiText('已复制负面')}${noteFor(prompts.ownNegative)}：${e.title}`, ev.currentTarget, {
      entry: e,
      fragment: { text: negative, channel: 'negative', scope: 'negative', imageIndex: lb.index, label: labelFor(prompts.ownNegative) },
      sampleLabel: '已复制负面',
    });
  };
  /* 「复制全部」只在手机「⋯」里（电脑由样式藏掉，瀑布流卡片上有「全部」），给要一次粘贴正负面的人。
     内容与面板显示一致：这张图有自己的正向 / 负面 / 角色词就用它的，其余取顶层；
     中转站按「词条 · 第 N 张」单独成卡，不顶掉整条词条那张。 */
  const shownEntry = perImage
    ? {
      ...e, tags: positive, negative, characterPrompts,
      title: `${e.title} · ${imageLabel}`, relayKey: `${relayKeyFor(e)}:image:${lb.index + 1}`,
    }
    : e;
  $('#copyAll').hidden = !negative && !characterPrompts.length;
  $('#copyAll').onclick = ev => {
    ev.stopPropagation();
    if (!refreshLightboxAccess(shown)) return;
    copyText(combinedPrompt(shownEntry), uiMsg('已复制{0}{1}：{2}', combinedPromptLabel(shownEntry), noteFor(perImage), e.title),
      visibleLightboxAnchor(ev.currentTarget), { entry: shownEntry });
  };
  return prompts;
}

export function renderLightbox() {
  const lb = state.lightbox;
  const e = lb.entry;
  const item = lb.images[lb.index];
  if (!e || !item) return;
  if (isLightboxEntryAccessBlocked(e)) {
    refreshLightboxAccess(e);
    return;
  }
  lb.group = entryGroup(e);
  lb.link = linkUi()?.detailLink(e, lb.link) || null;
  const emptyImage = item._editPlaceholder === true;
  const seq = ++lbSeq;
  // 从链接直接打开时，附属的界面代码可能还在路上：缩略条的位置先留着，到了再画
  if (lb.group && !linkUi()) void loadLinkUi().then(ready => { if (ready && seq === lbSeq && !$('#lightbox').hidden) renderLightbox(); });
  lbNegativeFollowUpSeq = 0;
  if (lbOriginalPreload) {
    lbOriginalPreload.onload = null;
    lbOriginalPreload.onerror = null;
    lbOriginalPreload.removeAttribute('src');
    lbOriginalPreload = null;
  }
  dropThumbPreload();
  clearTimeout(lbOriginalStatusTimer);
  clearTimeout(lbOriginalVisualTimer);
  clearTimeout(lbOriginalFlashTimer);
  lbOriginalStatusTimer = 0;
  lbOriginalVisualTimer = 0;
  lbOriginalFlashTimer = 0;
  lbOriginalVisualShown = false;
  lbOriginalState = { status: '', readable: false };
  hideLightboxNotice({ immediate: true });
  closeLightboxMore();
  // 换词条或换图时按钮立刻回到原字，别把上一条的「已复制」带过来
  for (const button of document.querySelectorAll('#lightbox .copy-done')) clearCopyButton(button);
  const lbRoot = $('#lightbox');
  lbRoot.dataset.original = '';
  delete lbRoot.dataset.origVisual;
  lbRoot.classList.remove('is-orig-loading', 'is-orig-just-ready');
  const img = $('#lightboxImg');
  const stage = $('#lightboxStage');
  $('#lightbox').classList.toggle('has-thumbs', hasThumbStrip(lb));
  stage.classList.toggle('edit-empty', emptyImage);
  syncLightboxInfoFold($('#lightbox'), emptyImage);
  layoutLightboxFrame();
  img.hidden = emptyImage;
  const thumbSrc = emptyImage ? '' : imageItemUrl('image', e, item);
  const sourceAllowsOriginal = !emptyImage && entrySourceAllowsOriginal(e);
  const hasOriginal = !emptyImage && lightboxItemHasOriginal(e, item);
  const origSrc = hasOriginal ? imageItemUrl('original', e, item) : '';
  const origAbs = resolvedUrl(origSrc);
  /* 卡片用的是小图档时，灯箱先用已加载的小图垫底。有原图就直接等原图，不再中途多下一份缩略图；
     没有原图时缩略图就是最终那张，照常换上。 */
  const cardSrc = !emptyImage && thumbSrc ? loadedCardUrl(e, item.path) : '';
  const cardAbs = resolvedUrl(cardSrc);
  const deferOriginal = hasOriginal && origSrc !== thumbSrc && originalWaitsForClick(item, origSrc);
  const thumbIsFinal = !hasOriginal || origSrc === thumbSrc || deferOriginal;
  // 飞入目标按完整缩略图占位，小图只提供像素，不参与定尺寸。
  stage.classList.toggle('has-card-preview', Boolean(cardSrc));
  img.style.setProperty('--lb-preview-width', cardSrc ? `${Number(item.width || e.imageWidth)}px` : '');
  img.style.setProperty('--lb-preview-aspect', cardSrc ? String(lightboxImageAspect(e, item)) : '');
  img.style.removeProperty('--lb-original-width');
  const unverifiedUpload = Boolean(e.communityId && hasOriginal && item.params?.verified !== true);
  const readableOriginal = hasOriginal && !unverifiedUpload && !document.body.classList.contains('local-edition');
  const derivedOriginal = readableOriginal && e.communityId ? String(item.params?.derived || '') : '';
  timeOriginal(hasOriginal && origSrc !== thumbSrc && !deferOriginal ? origSrc : '');
  const presentOriginal = status => {
    if (seq === lbSeq && (status === 'ready' || status === 'failed')) lbOriginalTiming?.done?.(status);
    applyOriginalPresentation(seq, status, readableOriginal, unverifiedUpload, derivedOriginal);
  };
  img.onload = null;
  img.onerror = emptyImage ? null : () => {
    if (seq !== lbSeq) return;
    if (cardAbs && img.src === cardAbs && thumbIsFinal) {
      img.src = thumbSrc;
      return;
    }
    if (hasOriginal && resolvedUrl(img.currentSrc || img.src) !== origAbs) {
      img.src = origSrc;
      return;
    }
    if (hasOriginal) presentOriginal('failed');
    notifyImageLoadError(e);
  };
  const aspectKey = emptyImage ? '' : lightboxAspectKey(e, item);
  img.onload = emptyImage ? null : () => {
    if (seq !== lbSeq) return;
    rememberLightboxAspect(aspectKey, img);
    if (!hasOriginal) return;
    if (resolvedUrl(img.currentSrc || img.src) === origAbs) {
      if (cardSrc) img.style.setProperty('--lb-original-width', `${img.naturalWidth}px`);
      presentOriginal('ready');
    }
  };
  const loadOriginal = () => {
    const pre = new Image();
    lbOriginalPreload = pre;
    pre.decoding = 'async';
    pre.onload = () => {
      if (lbOriginalPreload === pre) lbOriginalPreload = null;
      pre.onload = null;
      pre.onerror = null;
      loadedLargeOriginals.add(origSrc);
      if (seq === lbSeq && state.lightbox.entry === e) img.src = origSrc;
    };
    pre.onerror = () => {
      if (lbOriginalPreload === pre) lbOriginalPreload = null;
      pre.onload = null;
      pre.onerror = null;
      // 原图取不到时，小图垫底太糊，退回缩略图
      if (seq === lbSeq && state.lightbox.entry === e && cardAbs && img.src === cardAbs) img.src = thumbSrc;
      presentOriginal('failed');
    };
    pre.src = origSrc;
  };
  /* 垫底加载：先上缩略图（卡片小图已下好就先上小图），原图加载完成后替换 */
  const showImage = () => {
    if (seq !== lbSeq) return;
    img.src = cardSrc || thumbSrc || origSrc;
    if (cardSrc && thumbIsFinal) {
      const pre = new Image();
      lbThumbPreload = pre;
      pre.decoding = 'async';
      // 只用成功加载的缩略图；原图开始接手后，迟到的缩略图也不能盖住它。
      pre.onload = pre.onerror = event => {
        if (lbThumbPreload === pre) lbThumbPreload = null;
        pre.onload = null;
        pre.onerror = null;
        if (event.type === 'load' && seq === lbSeq && state.lightbox.entry === e && img.src === cardAbs) {
          img.src = thumbSrc;
        }
      };
      pre.src = thumbSrc;
    }
    if (hasOriginal && origSrc !== thumbSrc && !deferOriginal) loadOriginal();
  };
  const statusEl = $('#lightboxOriginalStatus');
  if (emptyImage) {
    img.removeAttribute('src');
    if (statusEl) statusEl.hidden = true;
  } else {
    const originalStatus = !sourceAllowsOriginal
      ? 'unavailable'
      : deferOriginal ? 'deferred' : (hasOriginal ? 'loading' : 'thumbnail');
    presentOriginal(originalStatus);
    if (deferOriginal && statusEl) {
      const load = document.createElement('button');
      load.type = 'button';
      load.className = 'lightbox-original-load ui-press';
      load.textContent = uiMsg('加载原图（{0} MB）', Math.ceil(item.originalBytes / 1024 / 1024));
      load.onclick = event => {
        event.stopPropagation();
        if (seq !== lbSeq) return;
        presentOriginal('loading');
        loadOriginal();
      };
      statusEl.replaceChildren(load);
      placeOriginalStatus();
    }
    showImage();
  }

  $('#lightboxTitle').textContent = memberTitle(e);
  const setMenuLabel = (button, text) => {
    const label = button?.querySelector?.('.lb-mi-label') || button;
    if (label) label.textContent = text;
  };
  const hideButton = $('#hideLightbox');
  if (hideButton) {
    // 附属和母条是同一张卡，不想看就整张收走
    const card = lb.group?.anchor || e;
    hideButton.disabled = isContentBlocked(card);
    setMenuLabel(hideButton, hideButton.disabled ? uiText('已屏蔽') : uiText('不想看'));
    hideButton.onclick = () => hideCard(card);
  }
  const nav = lightboxNavigationContext(e, state.list);
  refreshLightboxNavigation(nav);
  const tip = $('#lightboxTip') || document.querySelector?.('.lightbox-tip');
  if (tip) tip.hidden = emptyImage;
  const origStrip = $('#lightboxOrigStrip');
  if (origStrip) origStrip.hidden = emptyImage;

  const credit = item.credit || item.author || e.credit || e.author || '';
  const creditUrl = item.creditUrl || item.authorUrl || e.creditUrl || e.authorUrl || '';
  const safeCreditUrl = safeHttpUrl(creditUrl);
  const creditEl = $('#lightboxCredit');
  if (credit) {
    creditEl.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M5 20a7 7 0 0 1 14 0"/></svg>' +
      `<span>${esc(credit)}</span>`;
    if (safeCreditUrl) { creditEl.href = safeCreditUrl; creditEl.target = '_blank'; creditEl.rel = 'noopener'; }
    else {
      creditEl.removeAttribute('href');
      creditEl.removeAttribute('target');
      creditEl.removeAttribute('rel');
    }
    creditEl.hidden = false;
  } else {
    creditEl.hidden = true;
    creditEl.removeAttribute('href');
  }

  const prompts = renderLightboxWords(seq);
  /* 逐图时正向框显示的就是这张图的 raw tag，按钮与「复制正向」重复。 */
  $('#copyRawTag').hidden = !item.rawTag || prompts.ownTags;
  $('#copyRawTag').onclick = ev => {
    ev.stopPropagation();
    if (!refreshLightboxAccess(e)) return;
    /* raw tag 不能回流到最近复制，但仍属于当前词条，必须把权限快照交给
       copyText，以覆盖剪贴板请求期间发生的撤权。 */
    copyText(item.rawTag, uiMsg('已复制当前图原始提示词：{0}', e.title), visibleLightboxAnchor(ev.currentTarget), { accessEntry: e });
  };
  const favoriteBtn = $('#favoriteLightbox');
  if (favoriteBtn) {
    favoriteBtn.hidden = emptyImage;
    setFavoriteButtonState(favoriteBtn, isFav(e));
    favoriteBtn.onclick = async ev => {
      ev.stopPropagation();
      await toggleFav(e, favoriteBtn, { deferViewRefresh: true });
      syncLightboxFavoriteActions();
    };
  }
  const organizeBtn = $('#organizeLightbox');
  if (organizeBtn) organizeBtn.onclick = ev => {
    ev.stopPropagation();
    if (!refreshLightboxAccess(e) || !isFav(e)) return;
    openFavoriteOrganize(e, visibleLightboxAnchor(organizeBtn));
  };
  const copyImgBtn = $('#copyImageLightbox');
  if (copyImgBtn) {
    copyImgBtn.hidden = emptyImage;
    copyImgBtn.onclick = async ev => {
      ev.stopPropagation();
      if (!refreshLightboxAccess(e)) return;
      await copyLightboxImage($('#lightboxImg'), () => seq === lbSeq && state.lightbox?.entry === e && !isLightboxEntryAccessBlocked(e));
    };
  }
  const originalBtn = $('#viewOriginal');
  if (originalBtn) {
    const action = lightboxOriginalAction(Boolean(hasOriginal && origSrc), sourceAllowsOriginal, unverifiedUpload);
    originalBtn.hidden = emptyImage || Boolean(e.communityId && action.disabled);
    originalBtn.disabled = action.disabled;
    originalBtn.textContent = uiText(action.label);
    originalBtn.title = uiText(action.title);
    originalBtn.onclick = action.disabled ? null : ev => {
      ev.stopPropagation();
      if (!refreshLightboxAccess(e)) return;
      const opened = window.open(origSrc, '_blank', 'noopener');
      if (opened) opened.opener = null;
    };
  }
  const shareBtn = $('#shareLightbox');
  const shareUrl = shareUrlForEntry(e);
  if (shareBtn) {
    shareBtn.hidden = emptyImage || !shareUrl;
    shareBtn.onclick = async ev => {
      ev.stopPropagation();
      if (!shareUrl) return;
      if (canUseNativeShare()) {
        try {
          await navigator.share({ title: e.title, url: shareUrl });
          recordSiteEvent('share_success', 'native');
          return;
        } catch (error) {
          if (error?.name === 'AbortError') return;
          recordSiteEvent('frontend_error', 'share');
        }
      }
      const result = await copyText(shareUrl, uiText('已复制分享链接'), shareBtn, { convert: false, sampleCount: false });
      if (result.ok) recordSiteEvent('share_success', 'link');
    };
  }
  const reportBtn = $('#reportLightbox');
  if (reportBtn) {
    // 无图详情同样需要反馈内容；只有原图等图片操作依赖配图。
    reportBtn.hidden = false;
    setMenuLabel(reportBtn, emptyImage ? uiText('反馈词条') : uiText('反馈此图'));
    reportBtn.onclick = ev => {
      ev.stopPropagation();
      openReportDialog({
        source: 'lightbox',
        entry: e,
        imageIndex: lb.index,
        defaultType: 'card_content',
        trigger: visibleLightboxAnchor(reportBtn),
      });
    };
  }
  // 先刷新「⋯」显隐与分组分隔线，再判断动作栏是否整体为空
  syncLightboxFavoriteActions();
  syncLightboxFollowUp();
  const actions = document.querySelector?.('.lightbox-actions');
  if (actions) {
    actions.hidden = [favoriteBtn, $('#copyPositiveDock'), $('#lightboxMore')]
      .filter(Boolean)
      .every(button => button.hidden) && !e.communityId;
  }

  const thumbs = $('#lightboxThumbs');
  // 有附属时一组列在一起，每张下面写名字；换到另一张是换词条，条子本身不重建
  const group = lb.link?.group;
  const strip = group
    ? group.members.flatMap(entry => entryImages(entry).map((image, i) => ({ entry, image, i })))
    : lb.images.map((image, i) => ({ entry: e, image, i }));
  const reuseThumbs = (group ? lbThumbState === group : lbThumbEntry === e
    && lbThumbImages === lb.images
    && lbThumbState === lb)
    && thumbs.querySelectorAll('.lightbox-thumb').length === strip.length;
  if (!reuseThumbs) {
    thumbs.innerHTML = '';
    lbThumbEntry = e;
    lbThumbImages = lb.images;
    lbThumbState = group || lb;
  }
  thumbs.hidden = strip.length < 2;
  if (!thumbs.hidden) {
    if (!reuseThumbs) {
      strip.forEach(({ entry, image, i }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lightbox-thumb ui-press';
        btn.title = group ? entry.title : uiMsg('第 {0} 张', i + 1);
        const ti = document.createElement('img');
        ti.alt = '';
        ti.loading = 'lazy';
        const aspectKey = lightboxAspectKey(entry, image);
        // 条子上只有几十像素，用小图档；换图时先拿它垫着，取不到再换缩略图
        const view = imageView(entry, i);
        const small = cardUrl(view, 88);
        ti.addEventListener('load', () => {
          rememberLightboxAspect(aspectKey, ti);
          if (small && ti.getAttribute('src') === small) noteCardUrl(view, small);
        }, { once: true });
        if (small) ti.addEventListener('error', () => { ti.src = aspectKey; }, { once: true });
        ti.src = small || aspectKey;
        btn.appendChild(ti);
        if (group) {
          linkUi().nameThumb(btn, group, entry, lightboxImageAspect(entry, image, 0));
        }
        btn.onclick = ev => {
          ev.stopPropagation();
          if (group) {
            if (state.lightbox.entry !== entry || state.lightbox.index !== i) {
              switchLightboxEntry(entry, { anchor: () => $('#lightboxLinks'), index: i });
            }
            return;
          }
          if (lb.index === i) return;
          lb.index = i;
          renderLightbox();
          syncUrlState({ entry: lb.entry.id, historyMode: 'replace', transition: 'detail' });
        };
        thumbs.appendChild(btn);
      });
      if (!group && strip.length >= OVERVIEW_MIN) thumbs.prepend(overviewButton(strip.length));
    }
    thumbs.querySelectorAll('.lightbox-thumb').forEach((btn, i) => {
      btn.classList.toggle('active', strip[i].entry === e && strip[i].i === lb.index);
    });
    const act = thumbs.querySelector('.lightbox-thumb.active');
    if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  preloadLightboxNeighbors(nav);
  document.dispatchEvent(new CustomEvent('lightbox:rendered', { detail: {
    entry: e, index: lb.index, codexId: lightboxEntrySourceId(e), prompts,
  } }));
}


/* 手机上双指放大后整页处于缩放态：单指拖动留给浏览器平移看图，不当翻页手势。 */
function isPageZoomed() {
  return (window.visualViewport?.scale || 1) > 1.01;
}

async function copyLightboxImage(img, current) {
  if (!img || !img.complete || !(img.naturalWidth > 0)) {
    toast(uiText('图片尚未加载完成'), '!');
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!current()) { toast(uiText('图片或查看权限已变化，复制已取消'), 'i'); return; }
      if (blob) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast(uiText('已复制图片'), '✓');
        return;
      }
    }
  } catch { /* 跨域原图或浏览器不支持图片剪贴板时回退提示 */ }
  const original = $('#viewOriginal');
  const action = original && !original.hidden && !original.disabled ? original.textContent.trim() : '';
  const hint = isTouchPrimaryInput() ? '' : uiText('可以试试右键复制图片');
  const open = action ? uiMsg('{0}点「{1}」打开图片', hint ? uiText('，或') : uiText('可以'), action) : '';
  toast(uiMsg('图片复制失败。{0}{1}', hint, open), 'i');
}

/* 桌面与手机统一用「⋯」收纳低频动作（复制链接、复制图片、复制全部、复制原始提示词、整理、反馈、不想看）。 */
const supportsPopoverApi = () => typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');
const supportsAnchorArea = () => typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: block-end');

function isLightboxMoreOpen() {
  const menu = $('#lightboxActionsMinor');
  if (!menu) return false;
  try { if (menu.matches?.(':popover-open')) return true; } catch {}
  return Boolean(menu.classList?.contains('is-more-open') || $('#lightboxActions')?.classList?.contains('is-more-open'));
}

function positionLightboxMoreFallback(menu, more) {
  if (!menu || !more || supportsAnchorArea()) return;
  const tr = more.getBoundingClientRect?.();
  const pr = menu.getBoundingClientRect?.();
  if (!tr || !pr || !pr.width) return;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const compact = Boolean(window.matchMedia?.(LB_COMPACT_MEDIA).matches);
  let left = tr.right - pr.width;
  if (left < 10) left = Math.min(tr.left, vw - pr.width - 10);
  left = Math.max(10, Math.min(left, vw - pr.width - 10));
  let top = compact ? tr.top - pr.height - 6 : tr.bottom + 6;
  if (compact && top < 10) top = Math.min(tr.bottom + 6, vh - pr.height - 10);
  if (!compact && top + pr.height > vh - 10) top = Math.max(10, tr.top - pr.height - 6);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function setLightboxMoreOpen(open) {
  const menu = $('#lightboxActionsMinor');
  const more = $('#lightboxMore');
  if (open) {
    // 短横屏的菜单可能与复制提示重叠；打开菜单时即刻清掉提示及其可点击动作。
    dismissToast({ clear: true });
    syncLightboxMoreButton();
  }
  $('#lightboxActions')?.classList.toggle('is-more-open', open);
  more?.setAttribute('aria-expanded', String(open));
  if (!menu) return;
  if (supportsPopoverApi() && typeof menu.showPopover === 'function') {
    const currentlyOpen = Boolean(menu.matches?.(':popover-open'));
    if (open && !currentlyOpen) {
      try { menu.showPopover({ source: more }); } catch { try { menu.showPopover(); } catch {} }
      positionLightboxMoreFallback(menu, more);
    } else if (!open && currentlyOpen) {
      try { menu.hidePopover(); } catch {}
    }
    return;
  }
  menu.classList.toggle('is-more-open', open);
  menu.inert = !open;
  if (open) positionLightboxMoreFallback(menu, more);
}

/* 返回刚才是否开着，Esc 和遮罩点击据此只收菜单、不关灯箱 */
function closeLightboxMore({ focus = false } = {}) {
  if (!isLightboxMoreOpen()) return false;
  setLightboxMoreOpen(false);
  if (focus) $('#lightboxMore')?.focus();
  return true;
}

/* 收在「⋯」里的按钮点完就藏起来了：复制反馈、手动复制面板和反馈/整理弹层的回焦都落在「⋯」上 */
function visibleLightboxAnchor(button) {
  return button?.offsetParent ? button : ($('#lightboxMore') || button);
}

/* 电脑动作组（☆ / ♡ / ⋯）在顶栏右侧；手机原生阅读固定在滚动区外底栏，其余手机布局在栏尾吸底。 */
function placeLightboxActions() {
  const actions = $('#lightboxActions');
  const topbar = $('#lightboxTopbar');
  const columns = document.querySelector?.('#lightboxInfo .lightbox-columns');
  if (!actions || !columns) return;
  closeLightboxMore();
  const compact = Boolean(window.matchMedia?.(LB_COMPACT_MEDIA).matches);
  const menu = $('#lightboxActionsMinor');
  if (menu && !supportsPopoverApi()) menu.inert = true;
  if ($('#lightbox').classList.contains('native-reader')) {
    if (actions.parentElement !== $('#lightbox')) $('#lightbox').append(actions);
  } else if (compact) {
    if (actions.previousElementSibling !== columns) columns.after(actions);
  } else if (topbar && actions.parentElement !== topbar) {
    topbar.append(actions);
  }
  syncLightboxFollowUp();
  syncLightboxFavoriteActions();
}

function bindLightboxReader() {
  const lb = $('#lightbox');
  lb.addEventListener('scroll', ev => {
    if (ev.target.id !== 'lightboxScroll') return;
    // 盖在大图上的预览随滚动收起；手机覆盖层盖住了阅读区，残余惯性不算收起
    if (lb.classList.contains('artist-peeking') && !$('#artistPeek')?.classList.contains('is-sheet')) closeArtistPeek();
    syncLightboxReaderPosition();
  }, { capture: true, passive: true });
  lb.addEventListener('touchstart', ev => {
    if (!ev.target.closest('#lightboxScroll')) return;
    lbReaderTouching = true;
    if (lbReaderTarget !== null) stopLightboxReaderScroll();
  }, { passive: true });
  const release = ev => {
    if (ev.touches.length) return;
    lbReaderTouching = false;
  };
  window.addEventListener('touchend', release, { passive: true });
  window.addEventListener('touchcancel', release, { passive: true });
  lb.addEventListener('wheel', ev => {
    if (!ev.target.closest('#lightboxScroll')) return;
    if (lbReaderTarget !== null) stopLightboxReaderScroll();
  }, { passive: true });
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(() => {
      const height = Math.ceil($('#lightboxActions').getBoundingClientRect().height);
      if (height) lb.style.setProperty('--lb-actions-height', height + 'px');
    });
    observer.observe($('#lightboxActions'));
  }
}

export function bindLightboxControls({ mobileQuery = window.matchMedia('(max-width:600px)') } = {}) {
  let suppressLightboxClick = false;
  let moreClosedByThisClick = false;
  bindBackdropDismiss($('#lightbox'), () => {
    if (suppressLightboxClick) {
      suppressLightboxClick = false;
      return;
    }
    // 「⋯」开着时点遮罩只收菜单（菜单已在文档捕获阶段收起，这里吞掉这次关闭）
    if (moreClosedByThisClick || closeLightboxMore()) return;
    dismissLightbox();
  }, { isBackdrop: target => target.id === 'lightbox' || target.id === 'lightboxStage' });
  placeLightboxActions();
  window.matchMedia?.(LB_COMPACT_MEDIA).addEventListener?.('change', placeLightboxActions);
  const more = $('#lightboxMore');
  const menu = $('#lightboxActionsMinor');
  if (more && menu) {
    const supportsCommand = typeof HTMLButtonElement !== 'undefined' && 'commandForElement' in HTMLButtonElement.prototype;
    const menuList = menu.querySelector('.lb-menu-list');
    let openByKeyboard = false;
    // 无原生 focusgroup 支持时补全 ARIA menu 角色与方向键/Home/End 导航
    if (menuList && !('focusGroup' in HTMLElement.prototype)) {
      menuList.setAttribute('role', 'menu');
      menuList.querySelectorAll('button:not([role])').forEach(item => item.setAttribute('role', 'menuitem'));
      menuList.addEventListener('keydown', ev => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key)) return;
        const items = [...menuList.querySelectorAll('button')].filter(item => !item.disabled && isMenuButtonVisible(item));
        const cur = items.indexOf(document.activeElement);
        if (cur < 0 || !items.length) return;
        const next = ev.key === 'Home' ? 0 : ev.key === 'End' ? items.length - 1
          : (cur + (ev.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        items[next].focus({ preventScroll: true });
      }, true);
    }
    more.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowDown' || ev.key === 'Enter' || ev.key === ' ') {
        openByKeyboard = true;
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (!isLightboxMoreOpen()) setLightboxMoreOpen(true);
          else menu.querySelector('button:not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
        }
      }
    });
    if (!supportsCommand || !supportsPopoverApi()) {
      more.onclick = ev => {
        ev.stopPropagation();
        const open = !isLightboxMoreOpen();
        setLightboxMoreOpen(open);
        if (open && openByKeyboard) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
        openByKeyboard = false;
      };
    } else {
      more.onclick = ev => { ev.stopPropagation(); };
    }
    menu.addEventListener('beforetoggle', ev => {
      const opening = ev.newState === 'open';
      if (opening) {
        dismissToast({ clear: true });
        syncLightboxMoreButton();
      }
      $('#lightboxActions')?.classList.toggle('is-more-open', opening);
      more.setAttribute('aria-expanded', String(opening));
    });
    menu.addEventListener('toggle', ev => {
      const opening = ev.newState === 'open';
      $('#lightboxActions')?.classList.toggle('is-more-open', opening);
      more.setAttribute('aria-expanded', String(opening));
      if (opening) {
        positionLightboxMoreFallback(menu, more);
        if (openByKeyboard) menu.querySelector('button:not([hidden]):not(:disabled)')?.focus({ preventScroll: true });
        openByKeyboard = false;
      }
    });
    // 各项自己的点击会 stopPropagation，在捕获阶段先收起菜单；焦点交还「⋯」
    menu.addEventListener('click', ev => {
      if (!isLightboxMoreOpen()) return;
      if (!(ev.target instanceof Element) || !ev.target.closest('button:not(:disabled)')) return;
      setLightboxMoreOpen(false);
      more.focus({ preventScroll: true });
    }, true);
    // 原生 popover 在 pointerdown 时触发轻关闭；记下这次外点，免得同一点击顺带关掉灯箱
    document.addEventListener('pointerdown', ev => {
      if (!isLightboxMoreOpen()) return;
      if (ev.target instanceof Element && ev.target.closest('#lightboxMore,#lightboxActionsMinor')) return;
      moreClosedByThisClick = true;
      window.setTimeout(() => { moreClosedByThisClick = false; }, 120);
      if (!supportsPopoverApi()) setLightboxMoreOpen(false);
    }, true);
  }
  $('#lightboxFold').onclick = ev => {
    ev.stopPropagation();
    const lbEl = $('#lightbox');
    setLightboxDetailsExpanded(false);
    lbEl.classList.toggle('folded');
    syncLightboxReaderLayout(lbEl);
    localStorage.setItem('fadian-lbinfo', lbEl.classList.contains('folded') ? 'folded' : 'open');
  };
  $('#lightboxImageToggle')?.addEventListener('click', ev => {
    ev.stopPropagation();
    const hidden = lbReaderTarget !== null ? lbReaderTarget > 0 : $('#lightboxScroll').scrollTop > 1;
    setLightboxDetailsExpanded(!hidden, { animate: true });
  });
  window.matchMedia?.(LB_COMPACT_MEDIA).addEventListener?.('change', () => {
    syncLightboxReaderLayout();
    setLightboxDetailsExpanded(false);
  });
  bindLightboxReader();
  subscribeLibrary(syncLightboxFavoriteActions);
  $('#lightboxClose').onclick = dismissLightbox;
  const tagZhToggle = $('#tagZhToggle');
  document.addEventListener('community:updated', ev=>{
    if(!ev.detail?.zhChanged || !state.lightbox.entry?.communityId || $('#lightbox').hidden)return;
    const index=state.lightbox.index;
    for(const pre of $('#lightboxInfo').querySelectorAll('pre')){
      const sel=promptSelections.get(pre),block=promptBlocks.get(pre);
      if(!sel||!block)continue;
      const slot=sel.channel+(Number.isInteger(sel.characterIndex)?'-'+sel.characterIndex:'');
      block.field=communityField(state.lightbox.entry,index,slot,sel.text);
      if (sel.active) {
        const pieces = tokenizePrompt(sel.text, isTagZhEnabled() ? block.field : null);
        // 正在选词时不把已选编号挪到新句子上，也不保留已撤下的译文。
        if (!sel.ids.size || (sel.pieces.length === pieces.length && pieces.every((p,i)=>p.raw===sel.pieces[i].raw))) sel.pieces=pieces;
        else for (const p of sel.pieces) p.hit=p.group=null;
      }
    }
    if(isTagZhEnabled())rerenderPromptBlocks();
  });
  if (tagZhToggle) {
    tagZhToggle.onclick = ev => {
      ev.stopPropagation();
      setTagZhEnabled(!isTagZhEnabled());
    };
  }
  onTagZhChange(on => {
    tagZhToggle?.setAttribute('aria-pressed', on ? 'true' : 'false');
    const entry = state.lightbox?.entry;
    if (!entry || $('#lightbox').hidden) return;
    for (const pre of $('#lightboxInfo').querySelectorAll('pre')) {
      const selection = promptSelections.get(pre);
      if (!selection?.active || selection.ids.size) continue;
      selection.pieces = tokenizePrompt(selection.text, on ? promptBlocks.get(pre)?.field : null);
      selection.anchor = null;
    }
    rerenderPromptBlocks();
    if (on) syncTagZhForEntry(entry, lbSeq);
  });
  $('#lightboxInfo').addEventListener('click', ev => {
    const box = ev.target instanceof Element ? ev.target.closest('.tag-zh-tok') : null;
    if (!box) return;
    if (String(window.getSelection?.() || '').trim()) return;   // 在拖选文字，不弹说明
    toggleTagZhDetail(box);
  });
  bindArtistStripControls();
  // 换图、折叠信息栏、窗口缩放都会改变图片在舞台里的位置，原图状态跟着挪。
  // 图片加载完成时同步摆一次，不等下一帧的尺寸回调。
  $('#lightboxImg').addEventListener('load', placeOriginalStatus);
  // 缺尺寸数据的词条要等图片到手才知道比例；窗口缩放时宽屏几何整组重算
  $('#lightboxImg').addEventListener('load', () => { if (!$('#lightbox').hidden) layoutLightboxFrame(); });
  window.addEventListener('resize', () => { if (!$('#lightbox').hidden) layoutLightboxFrame(); });
  if ('ResizeObserver' in window) {
    const statusObserver = new ResizeObserver(() => placeOriginalStatus());
    statusObserver.observe($('#lightboxImg'));
    statusObserver.observe($('#lightboxStage'));
  }
  $('#lightboxImg').addEventListener('dragstart', ev => {
    const hint = lightboxOriginalDragHint(lbOriginalState.status, lbOriginalState.readable);
    if (!hint) return;
    ev.preventDefault();
    showLightboxNotice(hint);
  });
  $('#lightboxPrev').onclick = ev => { ev.stopPropagation(); stepLightbox(-1); };
  $('#lightboxNext').onclick = ev => { ev.stopPropagation(); stepLightbox(1); };
  let lightboxTouch = null;
  let lightboxPointer = null;
  let lastLightboxSwipeAt = 0;
  window.visualViewport?.addEventListener('resize', () => {
    $('#lightbox').classList.toggle('page-zoomed', isPageZoomed());
  });
  const canStartLightboxSwipe = target =>
    !isPageZoomed() && !target.closest('.lightbox-info,.lightbox-thumbs,.lightbox-overview,.lb-circle,.lb-fold');
  const commitLightboxSwipe = (dx, dy, elapsed) => {
    // 同一次触摸可能先发 pointerup、再发 touchend，只结算一次翻页。
    if (Date.now() - lastLightboxSwipeAt < 220) return false;
    if (elapsed > 800 || Math.abs(dx) < 54 || Math.abs(dx) < Math.abs(dy) * 1.2) return false;
    const direction = dx < 0 ? 1 : -1;
    // 开着样张预览时横滑翻的是同一串样张，不换词条
    const peeking = $('#lightbox').classList.contains('artist-peeking');
    if (!(peeking ? stepSamplePeek(direction) : stepLightbox(direction))) return false;
    lastLightboxSwipeAt = Date.now();
    suppressLightboxClick = true;
    window.setTimeout(() => { suppressLightboxClick = false; }, 80);
    return true;
  };
  $('#lightbox').addEventListener('touchstart', ev => {
    if ($('#lightbox').hidden) return;
    // 第二根手指落下就是捏合：放弃这次滑动，否则松手时可能被当成翻页。
    if (ev.touches.length !== 1) { lightboxTouch = null; return; }
    if (!canStartLightboxSwipe(ev.target)) return;
    const t = ev.touches[0];
    lightboxTouch = { x: t.clientX, y: t.clientY, at: Date.now() };
  }, { passive: true });
  $('#lightbox').addEventListener('touchmove', ev => {
    if (!lightboxTouch || ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const dx = t.clientX - lightboxTouch.x;
    const dy = t.clientY - lightboxTouch.y;
    if (Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.15) ev.preventDefault();
  }, { passive: false });
  $('#lightbox').addEventListener('touchend', ev => {
    if (!lightboxTouch) return;
    const t = ev.changedTouches[0];
    const dx = t.clientX - lightboxTouch.x;
    const dy = t.clientY - lightboxTouch.y;
    const elapsed = Date.now() - lightboxTouch.at;
    lightboxTouch = null;
    commitLightboxSwipe(dx, dy, elapsed);
  }, { passive: true });
  $('#lightbox').addEventListener('touchcancel', () => { lightboxTouch = null; }, { passive: true });
  $('#lightbox').addEventListener('pointerdown', ev => {
    if ($('#lightbox').hidden || ev.button !== 0) return;
    if (lightboxPointer && ev.pointerId !== lightboxPointer.id) { lightboxPointer = null; return; }
    if (!mobileQuery.matches && ev.pointerType !== 'touch') return;
    if (!canStartLightboxSwipe(ev.target)) return;
    lightboxPointer = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, at: Date.now() };
  });
  $('#lightbox').addEventListener('pointermove', ev => {
    if (!lightboxPointer || ev.pointerId !== lightboxPointer.id) return;
    const dx = ev.clientX - lightboxPointer.x;
    const dy = ev.clientY - lightboxPointer.y;
    if (Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.15) ev.preventDefault();
  }, { passive: false });
  $('#lightbox').addEventListener('pointerup', ev => {
    if (!lightboxPointer || ev.pointerId !== lightboxPointer.id) return;
    const dx = ev.clientX - lightboxPointer.x;
    const dy = ev.clientY - lightboxPointer.y;
    const elapsed = Date.now() - lightboxPointer.at;
    lightboxPointer = null;
    commitLightboxSwipe(dx, dy, elapsed);
  });
  $('#lightbox').addEventListener('pointercancel', ev => {
    if (lightboxPointer?.id === ev.pointerId) lightboxPointer = null;
  });
  window.addEventListener('keydown', ev => {
    if ($('#lightbox').hidden) return;
    /* 挂在 window 上而非灯箱本身：点过图片后焦点落在 body，Tab 也要拉回灯箱。
       上面另有弹层（反馈、屏蔽确认等）时由那一层自己圈焦点。 */
    if (ev.key === 'Tab') {
      if (!isGlobalShortcutBlocked(ev, $('#lightbox'))) trapFocus(ev, $('#lightbox'));
      return;
    }
    if (isLightboxKeydownBlocked(ev)) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (!closeLightboxMore({ focus: true }) && !closeArtistPeek()) dismissLightbox();
    }
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); if (!stepSamplePeek(-1)) stepLightbox(-1); }
    if (ev.key === 'ArrowRight') { ev.preventDefault(); if (!stepSamplePeek(1)) stepLightbox(1); }
  });


}

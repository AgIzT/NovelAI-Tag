import { state, VIRTUAL_BUFFER_UP, VIRTUAL_BUFFER_DOWN, DEFAULT_IMAGE_RATIO } from './state.js';
import { createImageQueue } from './image-queue.js';
import { densityConfig } from './state.js';
import { $, clamp, isTouchPrimaryInput, prefersReducedMotion, safeHttpUrl, updateScrollProgress } from './utils.js';
import { toast } from './feedback.js';
import { createCommunityLikeButton } from './community-actions.js';
import { communityAuthorKey } from './community-codex.js';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset, isDefaultDisplayName } from './account-profile.js';
import { currentHighlightTerms, currentPromptHighlightTerms, hiddenSearchMatch, renderHighlightedText } from './search.js';
import { hasEntryImage, entryImages, thumbUrl, cardUrl, localAssetUrl, cacheBustUrl, CARD_SPAN_MIN_ASPECT } from './media.js';
import { copyText, combinedPrompt, combinedPromptLabel, entryPromptText } from './copy.js';
import { isFav } from './favorites.js';
import { updateReadingSpy } from './codex-ui.js';
import { animateUi, cancelUiMotion } from './ui-motion.js';
import { isFeaturedEntry } from './featured.js';
import { styleActive, styleCardLine, stylePathText, supportsArtistStyles } from './artist-style.js';

const masonryActions = {
  openLightbox: () => {},
  copyEntry: () => {},
  toggleFav: () => {},
  reportEntry: () => {},
  hideCard: () => {},
  decorateFavoriteCard: () => {},
  decorateArtistPickCard: () => {},
  leanCard: () => false,
  favoriteBadgeHeight: () => 0,
};

const FILTER_EXIT_MS = 140;
const FILTER_EXIT_PAD_MS = 24;
/* 「不想看」和收藏墙取消收藏：卡片朝刚才按的那颗按钮缩走，让人看见它是被那颗按钮收走的 */
const RETIRE_MS = 300;   // 经 animateUi 换算成节奏「中」档（--dur-medium）
const RETIRE_SCALE = 0.72;
/* 电脑端默认「单击复制」的卡片支持双击整卡放大进入灯箱：
   真实鼠标第一次点击先等 220ms 确认没有第二下，避免双击看图时误写剪贴板和污染中转站；
   等待期间点了另一张卡就立即兑现上一张的复制；点了卡内按钮、切到多选/编辑或卡片回收则取消待发复制。 */
export const CARD_DOUBLE_CLICK_MS = 220;
export const CARD_DBLCLICK_HINT_KEY = 'fadian-card-dblclick-hint-v1';
const CARD_INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, label';

let filterTransitionSeq = 0;
let filterTransitionTimer = 0;
let forceEntryAnim = false;
let suppressNextInitialEntryBatch = false;
const retiringCards = new Map();
let blockingMotionTimer = 0;
let pendingCardCopy = null;
let dblclickHintNode = null;
let dblclickHintLeaveTimer = 0;
let dblclickHintMemoryDismissed = false;
let dblclickHintAnchorPlacements = null;
let dblclickHintAnchorIndex = -1;

function isCardDblclickHintDone() {
  if (dblclickHintMemoryDismissed) return true;
  try {
    return Boolean(globalThis.localStorage?.getItem?.(CARD_DBLCLICK_HINT_KEY));
  } catch {
    return true;
  }
}

function persistCardDblclickHintDone() {
  try {
    if (globalThis.localStorage?.setItem) {
      globalThis.localStorage.setItem(CARD_DBLCLICK_HINT_KEY, '1');
      return;
    }
  } catch {
    /* 写盘受限时仅在本会话内隐藏，避免点了「知道了」仍关不掉 */
  }
  dblclickHintMemoryDismissed = true;
}

function detachCardDblclickHint(onlyWithinNode = null) {
  if (!dblclickHintNode) return;
  if (onlyWithinNode && !onlyWithinNode.contains?.(dblclickHintNode)) return;
  clearTimeout(dblclickHintLeaveTimer);
  dblclickHintLeaveTimer = 0;
  dblclickHintNode.classList.remove('is-leaving');
  dblclickHintNode.remove();
}

export function dismissCardDblclickHint({ animate = false } = {}) {
  persistCardDblclickHintDone();
  if (!dblclickHintNode) return;
  clearTimeout(dblclickHintLeaveTimer);
  dblclickHintLeaveTimer = 0;
  const node = dblclickHintNode;
  const canAnimate = animate
    && node.isConnected
    && !prefersReducedMotion()
    && !document.documentElement?.classList?.contains('motion-off');
  if (!canAnimate) {
    node.classList.remove('is-leaving');
    node.remove();
    return;
  }
  node.classList.add('is-leaving');
  dblclickHintLeaveTimer = setTimeout(() => {
    dblclickHintLeaveTimer = 0;
    node.classList.remove('is-leaving');
    node.remove();
  }, 180);
}

function ensureCardDblclickHint() {
  if (dblclickHintNode) return dblclickHintNode;
  if (typeof document?.createElement !== 'function') return null;
  const wrap = document.createElement('div');
  wrap.className = 'card-dblclick-hint';
  wrap.setAttribute('role', 'note');
  const icon = document.createElement('span');
  icon.className = 'card-dblclick-hint-ico';
  icon.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'card-dblclick-hint-text';
  text.textContent = '新功能：双击下方卡片可直接放大查看';
  const arrow = document.createElement('span');
  arrow.className = 'card-dblclick-hint-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↓';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'card-dblclick-hint-dismiss ui-press';
  dismiss.textContent = '知道了';
  dismiss.setAttribute('aria-label', '知道了，关闭双击放大提示');
  dismiss.onclick = ev => {
    ev.stopPropagation();
    cancelPendingCardCopy();
    dismissCardDblclickHint({ animate: true });
  };
  wrap.append(icon, text, arrow, dismiss);
  dblclickHintNode = wrap;
  return wrap;
}

function hasCardDblclickCandidate() {
  if (dblclickHintAnchorPlacements === state.placements) return dblclickHintAnchorIndex >= 0;
  dblclickHintAnchorPlacements = state.placements;
  dblclickHintAnchorIndex = state.placements.findIndex(
    placement => hasEntryImage(placement.entry) && !isPackEntry(placement.entry),
  );
  return dblclickHintAnchorIndex >= 0;
}

export function syncCardDblclickHint() {
  if (isCardDblclickHintDone()) {
    if (!dblclickHintLeaveTimer) detachCardDblclickHint();
    return;
  }
  if (
    densityConfig().mobile
    || state.cardZoom
    || state.siteSearchView
    || state.artistPicking
    || state.favSelecting
    || state.codex?.type === 'pack'
    || document.body?.classList?.contains('edit-mode')
    || document.body?.classList?.contains('site-search-head')
    || !hasCardDblclickCandidate()
  ) {
    detachCardDblclickHint();
    return;
  }
  const bar = $('.result-bar');
  if (!bar || bar.hidden) {
    detachCardDblclickHint();
    return;
  }
  const hint = ensureCardDblclickHint();
  if (!hint) return;
  if (hint.parentElement !== bar) {
    clearTimeout(dblclickHintLeaveTimer);
    dblclickHintLeaveTimer = 0;
    hint.classList.remove('is-leaving');
    const actions = bar.querySelector?.('.result-bar-actions') || null;
    if (actions && typeof bar.insertBefore === 'function') bar.insertBefore(hint, actions);
    else bar.appendChild(hint);
  }
}

function cancelPendingCardCopy(node = null) {
  if (!pendingCardCopy) return;
  if (node && pendingCardCopy.node !== node) return;
  clearTimeout(pendingCardCopy.timer);
  pendingCardCopy = null;
}

function flushPendingCardCopy() {
  if (!pendingCardCopy) return;
  const task = pendingCardCopy;
  clearTimeout(task.timer);
  pendingCardCopy = null;
  task.run();
}

function cardCanCopyNow(node, entry) {
  if (!entry || !node || node.isConnected === false) return false;
  if (node.classList.contains('card-retiring') || node.classList.contains('card-leaving')) return false;
  if (state.lightbox?.entry || state.artistPicking || state.favSelecting) return false;
  if (document.body?.classList?.contains('edit-mode')) return false;
  return !cardClickOpensDetail(entry);
}

function cardCanDoubleClickOpen(node, entry, ev) {
  if (!cardCanCopyNow(node, entry)) return false;
  if (ev?.ctrlKey || ev?.metaKey || ev?.shiftKey || ev?.altKey) return false;
  if (ev?.target?.closest?.(CARD_INTERACTIVE_SELECTOR)) return false;
  return true;
}

function scheduleCardCopy(node, getEntry) {
  if (pendingCardCopy && pendingCardCopy.node !== node) flushPendingCardCopy();
  cancelPendingCardCopy(node);
  const run = () => {
    const cur = getEntry();
    if (!cardCanCopyNow(node, cur)) return;
    masonryActions.copyEntry(cur, node);
  };
  const timer = setTimeout(() => {
    if (pendingCardCopy?.timer !== timer) return;
    pendingCardCopy = null;
    run();
  }, CARD_DOUBLE_CLICK_MS);
  pendingCardCopy = { timer, node, run };
}

function finishBlockingMotion() {
  clearTimeout(blockingMotionTimer);
  blockingMotionTimer = 0;
  $('#masonry')?.classList.remove('is-blocking-update', 'has-retiring-cards');
  for (const retirement of retiringCards.values()) {
    clearTimeout(retirement.timer);
    cancelUiMotion(retirement.node);
    cleanupCard(retirement.node);
    retirement.node.remove();
  }
  retiringCards.clear();
}

function retireCard(entry, node, animate) {
  cancelPendingCardCopy(node);
  detachCardDblclickHint(node);
  const visual = getComputedStyle(node);
  const opacity = visual.opacity;
  const transform = visual.transform;
  settleCardEntry(node);
  // 连点时可能仍在上一轮补位中；退场固定此刻的位置，不先跳到补位终点。
  node._hasTransformTpl = false;
  node.style.transform = transform;
  node.inert = true;
  node.setAttribute('aria-hidden', 'true');
  node.classList.add('card-retiring');
  delete node.dataset.index;
  if (!animate) { cleanupCard(node); node.remove(); return; }
  const retirement = { node, timer: 0 };
  retiringCards.set(entry, retirement);
  $('#masonry')?.classList.add('has-retiring-cards');
  const finish = () => {
    if (retiringCards.get(entry) !== retirement) return;
    retiringCards.delete(entry);
    clearTimeout(retirement.timer);
    cleanupCard(node);
    node.remove();
    if (!retiringCards.size) $('#masonry')?.classList.remove('has-retiring-cards');
  };
  // 收藏墙上是星标收走它，其余是「不想看」；按钮缺席（批量屏蔽词）就朝卡片中心缩
  const button = node.querySelector(state.favoritesView ? '.fav-btn' : '.hide-card-btn') || node.querySelector('.fav-btn');
  const box = node.getBoundingClientRect();
  const target = button?.getBoundingClientRect();
  if (target?.width && box.width) {
    node.style.transformOrigin = `${Math.round(target.left + target.width / 2 - box.left)}px ${Math.round(target.top + target.height / 2 - box.top)}px`;
  }
  const base = transform && transform !== 'none' ? transform : '';
  const animation = animateUi(node, [
    { opacity, transform: base || 'none' },
    { opacity: 0, transform: `${base} scale(${RETIRE_SCALE})`.trim(), offset: 1 },
  ], { duration: RETIRE_MS, easing: 'cubic-bezier(.4,0,1,1)' });
  retirement.timer = window.setTimeout(finish, RETIRE_MS + FILTER_EXIT_PAD_MS);
  if (animation) animation.finished.then(finish, finish);
  else finish();
}

// 屏蔽只改变当前结果的成员：保留未变卡片的 DOM、图片与实测高度。
// 业务列表当场更新，离场节点仅作短暂视觉残影，不再参与交互或虚拟列表索引。
function renderBlockingList(m) {
  const previous = new Map(state.placements.map(p => [p.entry, p]));
  const nodes = new Map(state.placements.map(p => [p.entry, state.nodes.get(p.index)]));
  const active = document.activeElement;
  const lostFocusIndex = [...state.nodes].find(([, node]) => node.contains(active))?.[0];
  const animate = !prefersReducedMotion() && !document.documentElement.classList.contains('motion-off');
  clearTimeout(blockingMotionTimer);
  stopResize();
  settleRelayoutMotion(m);
  m.classList.toggle('is-blocking-update', animate);
  if (animate) void m.offsetWidth;
  computeLayout({ previous });
  const remaining = new Set(state.list);
  for (const [entry, node] of nodes) {
    if (node && !remaining.has(entry)) retireCard(entry, node, animate);
  }
  state.nodes.clear();
  for (const placement of state.placements) {
    const retirement = retiringCards.get(placement.entry);
    const node = nodes.get(placement.entry) || retirement?.node;
    if (!node) continue;
    if (retirement) {
      retiringCards.delete(placement.entry);
      clearTimeout(retirement.timer);
      cancelUiMotion(node);
      node.classList.remove('card-retiring');
      node.style.removeProperty('transform-origin');
      node.inert = false;
      node.removeAttribute('aria-hidden');
    }
    node.dataset.index = String(placement.index);
    state.nodes.set(placement.index, node);
  }
  if (!retiringCards.size) m.classList.remove('has-retiring-cards');
  updateVirtualCards(true);
  // 恢复/撤销可能把卡插回中间；只移动顺序真正变化的节点，不重插整屏图片。
  const nextLive = node => {
    while (node?.classList.contains('card-retiring')) node = node.nextElementSibling;
    return node;
  };
  let cursor = nextLive(m.firstElementChild);
  for (const [, node] of [...state.nodes].sort(([a], [b]) => a - b)) {
    if (node !== cursor) m.insertBefore(node, cursor);
    cursor = nextLive(node.nextElementSibling);
  }
  if (lostFocusIndex !== undefined && (!active.isConnected || active.closest('[inert]'))) {
    const next = state.nodes.get(lostFocusIndex) || [...state.nodes.values()].at(-1);
    // 收藏墙的卡没有「不想看」按钮，焦点落到补位卡的星标上。
    (next?.querySelector('.hide-card-btn') || next?.querySelector('.fav-btn') || $('#blockingResultBtn'))?.focus({ preventScroll: true });
  }
  if (animate) blockingMotionTimer = window.setTimeout(() => {
    blockingMotionTimer = 0;
    m.classList.remove('is-blocking-update');
  }, 320);
  updateScrollProgress();
}

export function setMasonryActions(actions = {}) {
  Object.assign(masonryActions, actions);
}

function clearFilterTransitionTimer() {
  if (!filterTransitionTimer) return;
  clearTimeout(filterTransitionTimer);
  filterTransitionTimer = 0;
}

function cleanupFilterTransition(m = $('#masonry')) {
  clearFilterTransitionTimer();
  forceEntryAnim = false;
  if (!m) return;
  m.classList.remove('is-filtering');
  m.querySelectorAll('.card-leaving').forEach(node => {
    node.classList.remove('card-leaving');
    node.style.removeProperty('--filter-delay');
  });
}

function isNearFilterTop() {
  return window.scrollY <= Math.min(window.innerHeight * 0.75, 640);
}

function canRunFilterTransition(m, transition) {
  if (transition !== 'filter' || prefersReducedMotion() || !state.codex || !m) return false;
  if (state.lightbox?.entry) return false;
  const main = $('#main');
  if (main?.classList.contains('has-skeleton') || main?.classList.contains('skeleton-visible')) return false;
  return [...state.nodes.values()].some(node => node.isConnected);
}

function canForceFilterEntry(transition) {
  if (transition !== 'filter' || prefersReducedMotion() || !state.codex) return false;
  if (state.lightbox?.entry) return false;
  const main = $('#main');
  return !(main?.classList.contains('has-skeleton') || main?.classList.contains('skeleton-visible'));
}

function renderListNow({ resetScroll = false, forceEntry = false } = {}) {
  clearMasonry();
  if (resetScroll) window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  computeLayout();
  forceEntryAnim = Boolean(forceEntry);
  updateVirtualCards(true);
  forceEntryAnim = false;
  updateScrollProgress();
}

export function captureMasonryAnchor() {
  const m = $('#masonry');
  if (!m || !state.placements.length) return null;
  const mTop = m.getBoundingClientRect().top + window.scrollY;
  const viewportOffset = Math.min(window.innerHeight * 0.32, 240);
  const anchorY = window.scrollY + viewportOffset - mTop;
  const placement = state.placements.find(p => p.top <= anchorY && p.top + p.height > anchorY)
    || state.placements.find(p => p.top >= anchorY);
  if (!placement) return null;
  const offset = Math.max(0, anchorY - placement.top);
  return {
    entry: placement.entry,
    index: placement.index,
    entryId: placement.entry.id,
    offset,
    viewportOffset: viewportOffset + placement.top + offset - anchorY,
  };
}

export function restoreMasonryAnchor(anchor) {
  if (!anchor) return;
  const m = $('#masonry');
  const atIndex = state.placements[anchor.index];
  const placement = atIndex && atIndex.entry === anchor.entry ? atIndex
    : state.placements.find(p => p.entry === anchor.entry)
      || state.placements.find(p => p.entry.id === anchor.entryId && p.entry._srcCodexId === anchor.entry?._srcCodexId);
  if (!m || !placement) return;
  const mTop = m.getBoundingClientRect().top + window.scrollY;
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const nextTop = mTop + placement.top + Math.min(anchor.offset, Math.max(0, placement.height - 1)) - anchor.viewportOffset;
  const top = clamp(nextTop, 0, maxScroll);
  if (Math.abs(top - window.scrollY) >= 1) window.scrollTo({ top, left: 0, behavior: 'instant' });
}

/* ---------------- 虚拟瀑布流 ---------------- */
export function colCount(w = $('#masonry')?.clientWidth || $('#main')?.clientWidth || 1, cfg = densityConfig()) {
  return cfg.columns || Math.min(cfg.maxColumns || Infinity, Math.max(1, Math.floor((w + cfg.gap) / (cfg.minWidth + cfg.gap))));
}

export function clearMasonry() {
  cancelPendingCardCopy();
  detachCardDblclickHint();
  dblclickHintAnchorPlacements = null;
  dblclickHintAnchorIndex = -1;
  finishBlockingMotion();
  cleanupFilterTransition();
  stopResize();
  const m = $('#masonry');
  settleRelayoutMotion(m);
  for (const node of state.nodes.values()) cleanupCard(node);
  state.nodes.clear();
  state.placements = [];
  state.placementOrder = [];
  state.layoutSpans = false;
  state.rendered = 0;
  if (m) {
    m.classList.remove('is-filtering');
    m.innerHTML = '';
    m.style.height = '0px';
  }
}

export function renderList({ resetScroll = false, transition = 'none' } = {}) {
  const m = $('#masonry');
  const shouldTransition = canRunFilterTransition(m, transition);
  const seq = ++filterTransitionSeq;
  const interruptedFilter = Boolean(filterTransitionTimer);
  cleanupFilterTransition(m);

  // 搜索退场中仍是旧高亮/命中提示；此时不能把旧 DOM 当作当前结果复用。
  if (transition === 'blocking' && !interruptedFilter && m && state.placements.length && !resetScroll) {
    renderBlockingList(m);
    return;
  }

  if (!shouldTransition) {
    renderListNow({ resetScroll, forceEntry: canForceFilterEntry(transition) });
    return;
  }

  if (!isNearFilterTop()) {
    renderListNow({ resetScroll, forceEntry: true });
    return;
  }

  const nodes = [...state.nodes.values()].filter(node => node.isConnected);
  if (!nodes.length) {
    renderListNow({ resetScroll, forceEntry: true });
    return;
  }

  m.classList.add('is-filtering');
  let maxDelay = 0;
  for (const node of nodes) {
    const index = Number(node.dataset.index || 0);
    const placement = state.placements[index];
    const col = placement?.col || 0;
    const delay = Math.min(90, col * 18 + (index % Math.max(1, state.colN)) * 6);
    maxDelay = Math.max(maxDelay, delay);
    node.style.setProperty('--filter-delay', `${delay}ms`);
    node.classList.add('card-leaving');
  }

  filterTransitionTimer = window.setTimeout(() => {
    filterTransitionTimer = 0;
    if (seq !== filterTransitionSeq) return;
    m.classList.remove('is-filtering');
    renderListNow({ resetScroll, forceEntry: true });
  }, maxDelay + FILTER_EXIT_MS + FILTER_EXIT_PAD_MS);
}

function layoutMetrics() {
  const m = $('#masonry');
  const width = Math.max(1, m?.clientWidth || $('#main')?.clientWidth || 1);
  const cfg = densityConfig();
  const n = colCount(width, cfg);
  const itemWidth = Math.max(1, Math.floor((width - cfg.gap * (n - 1)) / n));
  return { m, cfg, n, itemWidth, width };
}

/* 横图卡跨两列：两列以上时，封面宽高比 ≥ 1.2 的卡占相邻两列，横图不再挤成竖图一半高的一条。
   两列（手机标准档）时跨列就是占满整行。 */
export const CARD_SPAN_MIN_COLUMNS = 2;
/* 横图阈值放在 media.js，卡片小图档按同一阈值决定小图宽度 */
export { CARD_SPAN_MIN_ASPECT };
/* 相邻两列高差在 0.25 个卡宽以内才直接放横图卡；不平就让后面的卡先放（最多等 3 张）补平。
   等满 3 张仍不平：高差不超过 0.45 个卡宽照样跨两列，再大就退回单列，免得底下留一大块空洞。
   视觉顺序最多错 3 位，灯箱翻页和「第 N 条」按 state.list 走，不受影响。
   （v4.5 社区图包 1600 宽实测：1192 张横图卡退回单列 55 张，最大空洞 110px。） */
const SPAN_LEVEL_TOLERANCE = 0.25;
const SPAN_FALLBACK_GAP = 0.45;
export const SPAN_MAX_DEFER = 3;

function cardSpanKnown(e) {
  const iw = +(e.imageWidth || e.width || e.thumbWidth) || 0;
  const ih = +(e.imageHeight || e.height || e.thumbHeight) || 0;
  return iw > 0 && ih > 0 && iw / ih >= CARD_SPAN_MIN_ASPECT ? 2 : 1;
}

export function cardSpan(e, columns) {
  if (columns < CARD_SPAN_MIN_COLUMNS || !hasEntryImage(e)) return 1;
  return cardSpanKnown(e);
}

export function spanWidth(span, itemWidth, gap) {
  return span * itemWidth + (span - 1) * gap;
}

/* 挑 span 列宽的落点：顶部越低越好，同时罚高差（底下空洞），分数 = 顶部 + 高差，并列取左。 */
export function bestSpanColumn(colHeights, span) {
  if (span <= 1) {
    const col = shortestIndex(colHeights);
    return { col, top: colHeights[col], gap: 0 };
  }
  let best = null;
  for (let c = 0; c + span <= colHeights.length; c++) {
    let top = 0;
    let low = Infinity;
    for (let k = c; k < c + span; k++) {
      top = Math.max(top, colHeights[k]);
      low = Math.min(low, colHeights[k]);
    }
    const gap = top - low;
    if (!best || top + gap < best.top + best.gap) best = { col: c, top, gap };
  }
  return best;
}

export function computeLayout({ metrics = layoutMetrics(), previous, preserveColumns = false, stableColumns = false } = {}) {
  const { m, cfg, n, itemWidth } = metrics;
  const list = state.list;
  const listLen = list.length;
  const retainColumns = state.colN === n && (stableColumns || (preserveColumns && state.itemWidth === itemWidth));
  const isArrayPrev = Array.isArray(previous);
  const measuredAt = isArrayPrev
    ? (entry, index) => previous[index]?.entry === entry ? previous[index] : undefined
    : entry => previous?.get(entry);
  const colHeights = new Array(n).fill(0);
  const placements = new Array(listLen);
  const order = new Array(listLen);
  let orderLen = 0;
  const bodyContext = cardBodyContext(cfg);
  const stride = itemWidth + cfg.gap;
  let hasSpans = false;

  // 估高缓存身份同时覆盖宽度、密度、复制模式、徽章与内容失效，不能只按同宽复用。
  const sizeFor = (entry, index, span, measured, badgeHeight = masonryActions.favoriteBadgeHeight(entry), hasImg = hasEntryImage(entry)) => {
    const cardWidth = span === 1 ? itemWidth : spanWidth(span, itemWidth, cfg.gap);
    const body = estimateCardBody(entry, cardWidth, bodyContext, badgeHeight, hasImg);
    const retained = measured?.width === cardWidth && measured.bodyMetrics === body ? measured : null;
    const imageHeight = retained?.imageHeight ?? (hasImg ? estimateImageHeightKnown(entry, cardWidth, span, cfg) : 0);
    return {
      index,
      entry,
      span,
      width: cardWidth,
      height: retained?.height ?? Math.ceil(imageHeight + body.height),
      imageHeight,
      tagsHeight: retained?.tagsHeight ?? body.tagsHeight,
      badgeHeight,
      bodyMetrics: body,
      col: 0,
      left: 0,
      top: 0,
      seq: 0,
    };
  };

  const place = (item, col) => {
    let top = colHeights[col];
    if (item.span > 1) {
      for (let k = col + 1; k < col + item.span; k++) {
        if (colHeights[k] > top) top = colHeights[k];
      }
      hasSpans = true;
    }
    item.col = col;
    item.left = col * stride;
    item.top = top;
    item.seq = orderLen;
    placements[item.index] = item;
    order[orderLen++] = item.index;
    const nextBottom = top + item.height + cfg.gap;
    colHeights[col] = nextBottom;
    if (item.span > 1) {
      for (let k = col + 1; k < col + item.span; k++) colHeights[k] = nextBottom;
    }
  };

  if (retainColumns) {
    // 连续缩放在列数相同的时候也保留原列与放置顺序，避免卡片被反复分到相邻列。
    const rank = index => {
      const seq = measuredAt(list[index], index)?.seq;
      return Number.isFinite(seq) ? seq : index;
    };
    // 横图可以改变放置顺序。无跨列卡或原顺序完全一致时直接复用，免去 15k 级排序与校验。
    let indices;
    if (previous === state.placements && previous.length === listLen && state.placementOrder.length === listLen) {
      if (state.layoutSpans) {
        let sameOrder = true;
        for (let i = 0; i < listLen; i++) {
          if (previous[i]?.entry !== list[i]) { sameOrder = false; break; }
        }
        if (sameOrder) indices = state.placementOrder;
      }
    } else if (previous) {
      let needsSort = false;
      for (let i = 0; i < listLen; i++) {
        if (rank(i) !== i) { needsSort = true; break; }
      }
      if (needsSort) indices = Array.from(list.keys()).sort((a, b) => rank(a) - rank(b) || a - b);
    }
    for (let i = 0; i < listLen; i++) {
      const index = indices ? indices[i] : i;
      const entry = list[index];
      const measured = measuredAt(entry, index);
      const hasImg = hasEntryImage(entry);
      const wanted = hasImg && n >= CARD_SPAN_MIN_COLUMNS ? Math.min(cardSpanKnown(entry), n) : 1;
      const previousSpan = measured?.span || 1;
      const span = measured && previousSpan <= wanted ? previousSpan : wanted;
      const kept = measured && previousSpan === span && measured.col + span <= n;
      place(sizeFor(entry, index, span, measured, masonryActions.favoriteBadgeHeight(entry), hasImg), kept ? measured.col : bestSpanColumn(colHeights, span).col);
    }
  } else {
    const tolerance = itemWidth * SPAN_LEVEL_TOLERANCE;
    const fallbackGap = itemWidth * SPAN_FALLBACK_GAP;
    const pending = [];
    let step = 0;
    const flush = (force = false) => {
      while (pending.length) {
        const head = pending[0];
        const spot = bestSpanColumn(colHeights, head.item.span);
        const expired = force || step - head.item.index >= SPAN_MAX_DEFER;
        if (spot.gap > tolerance && !expired) return;
        pending.shift();
        if (spot.gap > fallbackGap) {
          const narrow = sizeFor(head.item.entry, head.item.index, 1, head.measured, head.item.badgeHeight, true);
          place(narrow, shortestIndex(colHeights));
        } else {
          place(head.item, spot.col);
        }
      }
    };
    for (let index = 0; index < listLen; index++) {
      const entry = list[index];
      const measured = measuredAt(entry, index);
      const hasImg = hasEntryImage(entry);
      const span = hasImg && n >= CARD_SPAN_MIN_COLUMNS ? Math.min(cardSpanKnown(entry), n) : 1;
      const item = sizeFor(entry, index, span, measured, masonryActions.favoriteBadgeHeight(entry), hasImg);
      step = index;
      if (item.span > 1) pending.push({ item, measured });
      else place(item, shortestIndex(colHeights));
      if (pending.length) flush();
    }
    if (pending.length) flush(true);
  }

  state.placements = placements;
  state.placementOrder = order;
  state.layoutGap = cfg.gap;
  state.layoutSpans = hasSpans;
  state.colN = n;
  state.itemWidth = itemWidth;
  lastLayoutConfig = cfg;
  let maxCol = 0;
  for (let i = 0; i < n; i++) if (colHeights[i] > maxCol) maxCol = colHeights[i];
  const totalHeight = placements.length ? maxCol - cfg.gap : 0;
  m.style.height = `${Math.max(0, Math.ceil(totalHeight))}px`;
}

export function shortestIndex(values) {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] < values[best]) best = i;
  }
  return best;
}

/* 单列卡把宽于 1.82:1 的图裁掉左右（高度下限 0.55 个卡宽）；跨两列的卡够宽，
   下限放到 0.36，超宽横图完整显示。 */
const SPAN_IMAGE_MIN_RATIO = 0.36;

function estimateImageHeightKnown(e, width, span, cfg) {
  const iw = +(e.imageWidth || e.width || e.thumbWidth) || 0;
  const ih = +(e.imageHeight || e.height || e.thumbHeight) || 0;
  const ratio = iw > 0 && ih > 0 ? ih / iw : DEFAULT_IMAGE_RATIO;
  const minRatio = span > 1 ? SPAN_IMAGE_MIN_RATIO : 0.55;
  const maxRatio = cfg.imageMaxRatio || 1.9;
  const clamped = ratio < minRatio ? minRatio : ratio > maxRatio ? maxRatio : ratio;
  const h = width * clamped;
  const maxH = cfg.imageMaxHeight || Infinity;
  return Math.round(h < maxH ? h : maxH);
}

export function estimateImageHeight(e, width, span = 1, cfg = densityConfig()) {
  if (!hasEntryImage(e)) return 0;
  return estimateImageHeightKnown(e, width, span, cfg);
}

/* 估高用于全部匹配条目。条目缓存分别保留最新布局的估高与不依赖卡宽的文案单位数。
   同宽时可沿用实测高度，变宽时只重算折行。返回的估高对象只读，编辑词条后使整个缓存失效。 */
const bodyMetricsCache = new WeakMap();

function useArtistCardTitles() {
  return !state.favoritesView && !state.siteSearchView && supportsArtistStyles(state.codex) && styleActive(state.codex);
}

function cardTitleOf(entry, artistTitles = useArtistCardTitles()) {
  return (artistTitles && entry.styleArtistTitle) || entry.title;
}

function cardBodyContext(cfg) {
  const artistBookScope = !state.favoritesView && !state.siteSearchView && styleActive(state.codex);
  return {
    cfg,
    density: state.density,
    sdMode: state.sdMode,
    artistBookScope,
    artistTitles: artistBookScope && supportsArtistStyles(state.codex),
    hideCommunityImageTags: state.density === 'compact' && !currentPromptHighlightTerms().length,
    touch: isTouchPrimaryInput(),
  };
}

export function invalidateBodyMetrics(e) {
  return e && typeof e === 'object' ? bodyMetricsCache.delete(e) : false;
}

function shortCommunityModel(model) {
  const text = String(model || '').trim();
  if (!text) return '';
  return text.replace(/^(?:NovelAI|NAI)\s+/i, '').replace(/^v(?=\d)/, 'V');
}

function estimateCommunityBodyMetrics(e, width, { cfg, density }, badgeHeight, titleUnits, promptLines, touchLike) {
  const compact = density === 'compact';
  const comfort = density === 'comfort';
  const padX = cfg.mobile ? (compact ? 8 : 9) : (compact ? 9 : comfort ? 13 : 11);
  const padY = cfg.mobile ? (compact ? 13 : 16) : (compact ? 14 : comfort ? 21 : 19);
  const contentWidth = Math.max(100, width - padX * 2);
  const titleCharWidth = compact ? 12 : comfort ? 13.8 : 13;
  const maxTitleLines = compact ? 1 : 2;
  const titleLineHeight = compact ? 16.5 : comfort ? 19.5 : 18;
  const titleLines = clamp(Math.ceil(titleUnits / Math.max(8, Math.floor(contentWidth / titleCharWidth))), 1, maxTitleLines);
  const titleHeight = titleLines * titleLineHeight;
  const tagsHeight = !promptLines?.length ? 0 : (comfort || compact
    ? (estimateWrappedTagLines(promptLines, contentWidth, cfg) > 1 ? 34 : 17)
    : 16);
  const titleGap = tagsHeight ? 3 : 0;
  const sourceHeight = e.refEntry ? 26 : 0;
  const hasAuthor = Boolean(e.author && communityAuthorKey(e));
  const hasLikes = e.communityFeatures?.likes === true;
  const footGap = hasAuthor || hasLikes || badgeHeight
    ? (cfg.mobile ? (compact ? 10 : 13) : (compact ? 12 : 16))
    : 0;
  const likeHeight = touchLike ? 44 : (compact ? 22 : cfg.mobile ? 28 : 24);
  const footRowHeight = hasLikes ? likeHeight : (hasAuthor ? (compact ? 17 : 19) : 0);
  return {
    height: Math.ceil(padY + titleHeight + titleGap + tagsHeight + sourceHeight + footGap + footRowHeight + badgeHeight),
    tagsHeight,
  };
}

export function estimateBodyMetrics(e, width) {
  return estimateCardBody(e, width, cardBodyContext(densityConfig()), masonryActions.favoriteBadgeHeight(e));
}

function estimateCardBody(e, width, context, badgeHeight, hasImg = hasEntryImage(e)) {
  const { cfg, sdMode, artistBookScope, artistTitles, hideCommunityImageTags, touch } = context;
  const title = cardTitleOf(e, artistTitles);
  const hideImageTags = e.communityId ? hideCommunityImageTags : cfg.hideImageTags;
  const hideTags = (hideImageTags && hasImg) || masonryActions.leanCard(e, artistBookScope);
  const touchLike = Boolean(e.communityId && e.communityFeatures?.likes === true && touch);
  let cached = bodyMetricsCache.get(e);
  const sameInputs = Boolean(cached && cached.config === cfg && cached.badgeHeight === badgeHeight
    && cached.sdMode === sdMode && cached.title === title && cached.hideTags === hideTags
    && cached.touchLike === touchLike);
  if (sameInputs && cached.width === width) return cached.value;

  if (!cached) {
    cached = { titleUnits: textUnits(title) };
    bodyMetricsCache.set(e, cached);
  } else if (cached.title !== title) {
    cached.titleUnits = textUnits(title);
  }
  if (cached.sdMode !== sdMode) cached.promptLines = undefined;
  if (!hideTags && !cached.promptLines) {
    const prompt = entryPromptText(e, { sdMode });
    cached.promptLines = tagLineUnits(e.communityId ? prompt.trim() : prompt);
  }
  const promptLines = hideTags ? undefined : cached.promptLines;
  const value = e.communityId
    ? estimateCommunityBodyMetrics(e, width, context, badgeHeight, cached.titleUnits, promptLines, touchLike)
    : estimateRegularCardBody(e, width, cfg, badgeHeight, cached.titleUnits, promptLines, sameInputs ? cached.value : null);
  cached.width = width;
  cached.config = cfg;
  cached.badgeHeight = badgeHeight;
  cached.sdMode = sdMode;
  cached.title = title;
  cached.hideTags = hideTags;
  cached.touchLike = touchLike;
  cached.value = value;
  return value;
}

function estimateRegularCardBody(e, width, cfg, badgeHeight, titleUnits, promptLines, prevValue) {
  const contentWidth = Math.max(120, width - cfg.bodyPadX * 2);
  const titleWidth = cfg.mobile ? Math.max(1, width - 2 - cfg.bodyPadX * 2 - (cfg.titleActionWidth || 26)) : contentWidth;
  const titleLines = clamp(Math.ceil(titleUnits / Math.max(8, Math.floor(titleWidth / cfg.titleCharWidth))), 1, cfg.maxTitleLines || 2);
  const titleHeight = Math.max(cfg.mobile ? (cfg.titleMinHeight || 20) : 0, titleLines * cfg.titleLineHeight);
  const tagsHeight = !promptLines ? 0
    : clamp(estimateWrappedTagLines(promptLines, contentWidth, cfg) * cfg.tagLineHeight + cfg.tagPaddingY, cfg.minTagHeight, cfg.maxTagHeight);
  const titleGap = tagsHeight ? cfg.titleGap : 0;
  const footGap = cfg.footGap;
  const footHeight = cfg.mobile ? cfg.footHeight : (e.negative ? cfg.footHeightNegative : cfg.footHeight);
  const height = Math.ceil(cfg.bodyPadTop + titleHeight + titleGap + tagsHeight + footGap + footHeight + badgeHeight + cfg.bodyPadBottom);
  if (prevValue && prevValue.height === height && prevValue.tagsHeight === tagsHeight) return prevValue;
  return { height, tagsHeight };
}

export function estimateTagLines(text, width, cfg = densityConfig()) {
  return estimateWrappedTagLines(tagLineUnits(String(text || '')), width, cfg);
}

function tagLineUnits(text) {
  return text ? text.split(/\n+/).map(textUnits) : [];
}

function estimateWrappedTagLines(lineUnits, width, cfg) {
  const perLine = Math.max(18, Math.floor(width / cfg.tagCharWidth));
  let lines = 0;
  for (const units of lineUnits) {
    lines += Math.max(1, Math.ceil(units / perLine));
    if (lines >= cfg.maxTagLines) return cfg.maxTagLines;
  }
  return clamp(lines, 1, cfg.maxTagLines);
}

export function textUnits(text) {
  let units = 0;
  for (const ch of String(text || '')) {
    const code = ch.charCodeAt(0);
    units += code >= 0x4e00 && code <= 0x9fff ? 2 : 1;
  }
  return units;
}

let virtualRaf = 0;
/* 由 updateVirtualCards 每轮写入的真实可视带（masonry 内部坐标，不含虚拟缓冲）。 */
const visibleBand = { top: 0, bottom: 0 };
/* 卡片图片何时发出由队列决定：可见的先下、限并发，屏外的等 window.load 后再预取（image-queue.js）。 */
export const cardImageQueue = createImageQueue({
  band: () => visibleBand,
  canPrefetch: () => typeof document === 'undefined' || document.readyState === 'complete',
});
if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.readyState !== 'complete') {
  window.addEventListener('load', () => cardImageQueue.pump(), { once: true });
}

const RESIZE_SETTLE_MS = 180;
let resizeFrame = 0;
let resizeSettleTimer = 0;
let lastViewportWidth = 0;
let lastViewportHeight = 0;
let lastLayoutConfig = null;
const relayoutAnimations = new Map();
let relayoutKeptNodes = null;
export function scheduleVirtualUpdate() {
  if (virtualRaf) return;
  virtualRaf = requestAnimationFrame(() => {
    virtualRaf = 0;
    updateVirtualCards();
  });
}

export function masonryViewport(m) {
  const rect = m.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const totalHeight = m.offsetHeight || parseFloat(m.style.height) || 0;
  const maxTop = Math.max(0, totalHeight - viewportHeight);
  const rawTop = -rect.top;
  return {
    rect,
    viewportHeight,
    rawTop,
    top: clamp(rawTop, 0, maxTop),
    /* top 继续作为虚拟化 overscan 的满视口锚点；真实可见带必须单独取
       viewport 与 masonry 的交集，否则 masonry 尚在页首控件下方时会把
       rect.top 那一段视口也误算成卡片区域。 */
    visibleTop: clamp(rawTop, 0, totalHeight),
    visibleBottom: clamp(rawTop + viewportHeight, 0, totalHeight),
  };
}

export function cardImageLoadPolicy(placement, band = visibleBand, columnCount = state.colN) {
  const eager = placement.top < band.bottom && placement.top + placement.height > band.top;
  return {
    eager,
    highPriority: eager && placement.index < Math.max(1, columnCount),
  };
}

/* 只管第一行的 fetchpriority=high；什么时候发图交给 cardImageQueue，loading 在真正发出时统一设为 eager
   （排队就是延迟加载，再叠一层浏览器 lazy 会让已经分到名额的图被浏览器按住、白占名额）。
   节点会被重排或换列，降级时必须摘掉旧的 high，不能让优先级粘住。 */
export function applyCardImageLoadPolicy(node, placement, {
  band = visibleBand,
  columnCount = state.colN,
} = {}) {
  const policy = cardImageLoadPolicy(placement, band, columnCount);
  const img = node?.querySelector?.('.card-img');
  if (!img) return policy;

  if (policy.highPriority) {
    if (img.getAttribute('fetchpriority') !== 'high') img.setAttribute('fetchpriority', 'high');
  } else {
    img.removeAttribute('fetchpriority');
  }
  return policy;
}

export function refreshCardPrompts() {
  const anchor = captureMasonryAnchor();
  const highlightTerms = currentPromptHighlightTerms();
  for (const [index, node] of state.nodes) {
    const entry = state.list[index];
    if (!entry?.characterPrompts?.length) continue;
    renderHighlightedText(node.querySelector('.card-tags'), entryPromptText(entry), highlightTerms);
  }
  relayoutVisible({ anchor });
}

export function updateVirtualCards(force = false, { measure = !resizeSettleTimer, entryMotion = !resizeSettleTimer } = {}) {
  const m = $('#masonry');
  if (!m || !state.placements.length) {
    state.rendered = 0;
    detachCardDblclickHint();
    updateReadingSpy();   // 无内容时收起目录浏览指示条
    return;
  }

  const view = masonryViewport(m);
  const viewportTop = view.top;
  const viewportHeight = view.viewportHeight;
  const rangeTop = Math.max(0, viewportTop - viewportHeight * VIRTUAL_BUFFER_UP);
  const rangeBottom = viewportTop + viewportHeight * (1 + VIRTUAL_BUFFER_DOWN);
  /* 真实可视带（不含虚拟缓冲）在这里存一份，给 setupImage 判首屏用：
     它本身就是这一轮唯一一次布局读取，卡片各自去量等于每张卡一次强制回流。 */
  visibleBand.top = view.visibleTop;
  visibleBand.bottom = view.visibleBottom;
  /* 虚拟缓冲区负责预建 DOM / 预载图，不等于用户已经看见。进场只在接近真实视口时触发，
     否则动画会在下方 1.4 屏白播，真正滚到时只剩终态。 */
  const entryMargin = Math.min(120, viewportHeight * 0.15);
  const entryTop = Math.max(0, viewportTop - entryMargin);
  const entryBottom = viewportTop + viewportHeight + entryMargin;
  const suppressThisBatch = suppressNextInitialEntryBatch;
  const next = new Set();
  const calibrations = [];

  for (const placement of state.placements) {
    if (placement.top + placement.height < rangeTop || placement.top > rangeBottom) continue;
    next.add(placement.index);
    let node = state.nodes.get(placement.index);
    if (!node) {
      node = makeCard(placement);
      node.dataset.entryPending = '1';
      state.nodes.set(placement.index, node);
      m.appendChild(node);
      // 新节点还没有尺寸过渡，首次测高须在这一帧完成，不能留到重排收尾。
      if (measure) calibrations.push({ node, placement });
    } else if (force) {
      updateCardPosition(node, placement);
      if (measure) calibrations.push({ node, placement });
    }
    if (node._imageJob) {
      node._imageJob.placement = placement;
      if (measure) {
        node._imageJob.retier(placement.width);
        applyCardImageLoadPolicy(node, placement);
      }
    }
    const nearViewport = placement.top + placement.height >= entryTop && placement.top <= entryBottom;
    if (node.dataset.entryPending === '1' && nearViewport) {
      delete node.dataset.entryPending;
      if (suppressThisBatch || !entryMotion) {
        state.seenAnimated.add(`${state.codex.id}:${placement.entry.id}`);
        settleCardEntry(node, { immediate: true });
      } else {
        maybeAnimateCardEntry(node, placement);
      }
    }
  }
  if (suppressThisBatch && next.size) suppressNextInitialEntryBatch = false;

  /* 新卡先全部入 DOM，再统一写开标签高度、统一读取真实尺寸。这样一批卡
     只触发一次布局结算，后续位置修正也只需按列累计一次。 */
  const layoutChanged = calibrations.length && calibrateCardHeights(calibrations);

  for (const [index, node] of state.nodes) {
    if (next.has(index)) continue;
    if (relayoutKeptNodes?.has(node)) {
      if (force && state.placements[index]) updateCardPosition(node, state.placements[index]);
      continue;
    }
    cleanupCard(node);
    node.remove();
    state.nodes.delete(index);
  }
  // 可见带移动或卡片进出范围后，按新位置重新分配图片名额
  cardImageQueue.pump();
  state.rendered = next.size;
  // 批量校准可能让缓冲区边缘的 placement 进出范围；下一帧按新位置收敛虚拟节点。
  if (layoutChanged) scheduleVirtualUpdate();
  syncCardDblclickHint();
  if (measure) updateReadingSpy();   // 连续缩放收尾后，再同步目录浏览指示条
  return layoutChanged;
}

export function makeCard(placement) {
  const e = placement.entry;
  const title = cardTitleOf(e);
  const node = $('#cardTpl').content.firstElementChild.cloneNode(true);
  node._entry = e;
  node.dataset.index = String(placement.index);
  const currentEntry = () => node._entry || e;
  updateCardPosition(node, placement);

  const highlightTerms = currentHighlightTerms();
  renderHighlightedText(node.querySelector('.card-title'), title, highlightTerms);
  renderHighlightedText(node.querySelector('.card-tags'), entryPromptText(e), currentPromptHighlightTerms());
  // 单画师各层（原型）的底行写 post 与辨识度；其它视图里单画师卡的路径改成和侧栏一致的画风路径
  node.querySelector('.card-path').textContent = styleCardLine(e) || stylePathText(e) || e.path.join(' › ');
  if (e.communityId) {
    node.classList.add('hub-card');
    node.classList.toggle('hub-is-pick', Boolean(e.featured));
    const body = node.querySelector('.card-body');
    const wrap = node.querySelector('.card-img-wrap');
    const foot = node.querySelector('.card-foot');
    const path = node.querySelector('.card-path');
    const matchChip = node.querySelector('.search-match-chip');
    const hasImg = hasEntryImage(e);
    const hasVerifiedParams = Boolean(e.images?.some(im => im.params?.verified));
    const hasRoles = Boolean((Array.isArray(e.characterPrompts) && e.characterPrompts.length)
      || e.images?.some(im => im.characterPrompts?.length));
    const modelLabel = shortCommunityModel(e.model);
    const categoryLabel = e.path?.at(-1) || '';

    if (hasImg) {
      wrap.append(node.querySelector('.fav-btn'));
      path.remove();
      const specItems = [];
      if (modelLabel) {
        if (!hasVerifiedParams && !hasRoles && categoryLabel) specItems.push({ text: categoryLabel });
        specItems.push({ text: modelLabel });
      } else if (categoryLabel) {
        specItems.push({ text: categoryLabel });
      }
      if (hasVerifiedParams) specItems.push({ text: '✦ 参数', kind: 'param' });
      if (hasRoles) specItems.push({ text: '角色词', kind: 'role' });
      if (specItems.length) {
        const bar = document.createElement('div');
        bar.className = 'hub-img-bar';
        const specs = document.createElement('span');
        specs.className = 'hub-img-specs';
        specItems.forEach((item, index) => {
          if (index > 0) {
            const dot = document.createElement('span');
            dot.className = 'hub-spec-dot';
            dot.setAttribute('aria-hidden', 'true');
            dot.textContent = '·';
            specs.append(dot);
          }
          const span = document.createElement('span');
          span.className = item.kind ? `hub-spec-${item.kind}` : 'hub-spec-label';
          span.textContent = item.text;
          specs.append(span);
        });
        bar.append(specs);
        wrap.append(bar);
      }
    } else {
      path.textContent = [categoryLabel, modelLabel].filter(Boolean).join(' · ');
      if (path.textContent) body.prepend(path);
      else path.remove();
    }

    node.querySelector('.card-actions').remove();
    node.querySelector('.hide-card-btn').remove();
    wrap.querySelector('.zoom-btn').remove();

    const badges = node.querySelector('.card-badges');
    if (e.featured) {
      const badge = document.createElement('span');
      badge.className = 'hub-image-label hub-pick-badge';
      badge.textContent = '✦ 精选';
      badges.prepend(badge);
    }

    const tagsEl = node.querySelector('.card-tags');
    if (tagsEl && !entryPromptText(e).trim()) tagsEl.hidden = true;
    if (matchChip) foot.before(matchChip);

    if (e.refEntry) {
      const source = document.createElement('button');
      source.type = 'button';
      source.className = 'hub-source-ribbon';
      source.textContent = '↩ 法典返图';
      source.disabled = true;
      foot.before(source);
      document.dispatchEvent(new CustomEvent('community:card-source', { detail: { node: source, refEntry: e.refEntry, item: e } }));
    }

    const like = createCommunityLikeButton(e, 'hub-card-like');
    const authorKey = communityAuthorKey(e);
    if (e.author && authorKey) {
      const author = document.createElement('button');
      author.type = 'button';
      author.className = 'hub-byline';
      author.dataset.hubFilter = 'author';
      author.dataset.value = authorKey;
      author.title = e.authorUid ? '查看该作者其他作品' : '查看同署名历史作品';
      const avatar = document.createElement('span');
      avatar.className = 'hub-byline-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      const info = e.authorUid ? e.authorAvatar : null;
      const src = info?.kind === 'image' ? safeHttpUrl(info.src) : '';
      if (src) {
        avatar.classList.add('is-image');
        const img = document.createElement('img');
        img.src = src;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        avatar.append(img);
      } else if (info?.kind === 'preset') {
        const preset = findAvatarPreset(info.preset) || AVATAR_PRESETS[0];
        avatar.classList.add('is-preset');
        avatar.style.setProperty('--av-bg', preset.bg);
        avatar.style.setProperty('--av-fg', preset.fg);
        avatar.textContent = avatarInitial(e.author, e.authorUid);
      } else if (e.authorUid && isDefaultDisplayName(e.author, e.authorUid)) {
        avatar.classList.add('is-default');
        avatar.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
      } else {
        if (!e.authorUid) avatar.classList.add('is-default');
        avatar.textContent = avatarInitial(e.author, e.authorUid);
      }
      author.append(avatar);
      const name = document.createElement('span');
      name.className = 'hub-byline-name';
      name.textContent = e.author;
      author.append(name);
      foot.append(author);
    } else if (like) {
      const anon = document.createElement('span');
      anon.className = 'hub-byline is-anon';
      const name = document.createElement('span');
      name.className = 'hub-byline-name';
      name.textContent = '匿名投稿';
      anon.append(name);
      foot.append(anon);
    }
    if (like) foot.append(like);
  }
  const hiddenMatch = hiddenSearchMatch(e, highlightTerms);
  const hiddenMatchChip = node.querySelector('.search-match-chip');
  if (hiddenMatchChip && hiddenMatch) {
    hiddenMatchChip.hidden = false;
    hiddenMatchChip.textContent = `命中：${hiddenMatch.label}`;
    hiddenMatchChip.title = hiddenMatch.excerpt;
  }
  if (e.isNew) node.querySelector('.badge-new').hidden = false;
  const featured = isFeaturedEntry(e, state.codex);
  if (featured) node.querySelector('.badge-featured').hidden = false;
  node.classList.toggle('is-featured', featured);   // 卡片描边流光（styles.css），节点回收时跟着摘掉

  const hasImage = hasEntryImage(e);
  const hasNegative = !!(e.negative && String(e.negative).trim());
  const charPrompts = Array.isArray(e.characterPrompts) ? e.characterPrompts : [];
  const imageCount = entryImages(e).length;
  const charTitle = charPrompts.length
    ? `含 ${charPrompts.length} 组角色词：${charPrompts.map(item => item.label).join(' / ')}`
    : '';
  const charBadge = node.querySelector('.badge-char');
  if (charBadge) {
    const hasImageRoles = e.communityId && e.images?.some(image => image.characterPrompts?.length);
    charBadge.hidden = !(hasImage && (charPrompts.length || hasImageRoles));
    if (e.communityId) charBadge.textContent = '角色词';
    charBadge.title = charTitle;
  }
  const charChip = node.querySelector('.badge-char-chip');
  if (charChip) {
    charChip.hidden = hasImage || !charPrompts.length;
    charChip.title = charTitle;
  }
  const countBadge = node.querySelector('.badge-count');
  if (countBadge) {
    countBadge.hidden = imageCount <= 1;
    const count = countBadge.querySelector('.badge-count-n');
    if (count) {
      count.textContent = e.communityId
        ? `${imageCount}P${e.perImagePrompts ? ' 逐参' : ''}`
        : String(imageCount);
    }
    if (e.communityId && imageCount > 1) {
      countBadge.title = `${imageCount} 张${e.perImagePrompts ? '逐图留参套图' : '套图'}`;
    }
  }
  const negChip = node.querySelector('.badge-neg-chip');
  if (negChip) negChip.hidden = hasImage || !hasNegative;

  const negBtn = node.querySelector('.copy-negative');
  if (negBtn) {
    negBtn.hidden = !e.negative;
    negBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const cur = currentEntry();
      copyText(cur.negative, `已复制负面：${cur.title}`, node, {
        entry: cur,
        fragment: { text: cur.negative, channel: 'negative', scope: 'negative' },
        sampleLabel: '已复制负面',
      });
    };
  }
  const allBtn = node.querySelector('.copy-all');
  if (allBtn) {
    allBtn.hidden = !e.negative && !charPrompts.length;
    allBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const cur = currentEntry();
      copyText(combinedPrompt(cur), `已复制${combinedPromptLabel(cur)}：${cur.title}`, node, { entry: cur });
    };
  }

  const fav = node.querySelector('.fav-btn');
  const faved = isFav(e);
  fav.textContent = faved ? '★' : '☆';
  fav.classList.toggle('on', faved);
  fav.title = faved ? '取消收藏' : '收藏';
  fav.setAttribute('aria-label', faved ? '取消收藏' : '收藏');
  fav.onclick = ev => { ev.stopPropagation(); cancelPendingCardCopy(node); masonryActions.toggleFav(currentEntry(), fav); };

  const reportBtn = node.querySelector('.report-card-btn');
  const hideBtn = node.querySelector('.hide-card-btn');
  if (hideBtn) hideBtn.onclick = ev => {
    ev.stopPropagation();
    cancelPendingCardCopy(node);
    // 保存成功后的订阅刷新负责退场；错误时保留原卡，来源也不会被迟到回调改写。
    masonryActions.hideCard(currentEntry());
  };
  if (reportBtn) {
    reportBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const imageError = Boolean(node.querySelector('.card-img-wrap')?.classList.contains('is-error'));
      masonryActions.reportEntry(currentEntry(), {
        source: 'card',
        imageIndex: currentEntry().communityId ? currentEntry().coverIndex || 0 : 0,
        imageError,
        defaultType: imageError ? 'image_error' : 'card_content',
        trigger: reportBtn,
      });
    };
  }

  if (hasImage) {
    setupImage(node, placement);
  } else {
    node.classList.add('no-img');
  }

  syncCopyHint(node, e);
  const openDetail = () => {
    cancelPendingCardCopy(node);
    const cur = currentEntry();
    const img = hasImage ? node.querySelector('.card-img') : null;
    masonryActions.openLightbox(cur, cur.communityId ? cur.coverIndex || 0 : 0, img, { allowEmpty: true });
  };
  const detailBtn = node.querySelector('.card-detail-btn');
  if (detailBtn) {
    detailBtn.setAttribute('aria-label', `查看详情：${title}`);
    detailBtn.onclick = ev => {
      ev.stopPropagation();
      openDetail();
    };
  }
  node.onmousedown = ev => {
    // 双击整卡放大进灯箱时，阻止第二下按下顺手选中卡片标题或提示词文字
    if (ev?.detail >= 2 && cardCanDoubleClickOpen(node, currentEntry(), ev)) {
      ev.preventDefault?.();
    }
  };
  node.onclick = ev => {
    const cur = currentEntry();
    if (ev?.target?.closest?.('[data-hub-filter], .hub-card-like, .hub-source-ribbon')) return;
    if (cardClickOpensDetail(cur)) {
      cancelPendingCardCopy();
      openDetail();
      return;
    }
    if (ev?.target?.closest?.(CARD_INTERACTIVE_SELECTOR)) return;
    if (ev?.detail >= 2) {
      cancelPendingCardCopy(node);
      return;
    }
    // 真实鼠标单击（detail === 1）先等 220ms 确认没有第二下；程序触发或键盘激活（detail === 0）直接复制
    if (ev?.detail === 1) {
      scheduleCardCopy(node, currentEntry);
      return;
    }
    if (pendingCardCopy && pendingCardCopy.node !== node) flushPendingCardCopy();
    cancelPendingCardCopy(node);
    if (cardCanCopyNow(node, cur)) masonryActions.copyEntry(cur, node);
  };
  node.ondblclick = ev => {
    const cur = currentEntry();
    if (!cardCanDoubleClickOpen(node, cur, ev)) return;
    cancelPendingCardCopy();
    dismissCardDblclickHint();
    globalThis.window?.getSelection?.()?.removeAllRanges?.();
    openDetail();
  };
  masonryActions.decorateFavoriteCard(node, e);
  masonryActions.decorateArtistPickCard(node, e);
  return node;
}

function isPackEntry(e) {
  return state.codex?.type === 'pack' || e._srcType === 'pack';   // 收藏墙里的图包词条保持「点卡看图」行为
}

/* 点卡片：手机一律开详情；电脑上无图卡开详情（没有图可看，要复制角色词等只能进详情），
   有图的图包、或开了「点击卡片放大」的有图卡单击开大图，其余单击复制（等待 220ms 判双击）、双击整卡进灯箱。
   无图词条打开时详情栏强制展开，见 lightbox.js 的 syncLightboxInfoFold。点击时现读设置，切换后不用重建卡片。 */
function cardOpensImage(e) {
  return hasEntryImage(e) && (state.cardZoom || isPackEntry(e));
}

function cardClickOpensDetail(e) {
  return densityConfig().mobile || !hasEntryImage(e) || cardOpensImage(e);
}

function syncCopyHint(node, e) {
  const hint = node.querySelector('.copy-hint');
  const view = cardOpensImage(e) || !hasEntryImage(e);
  if (hint) {
    hint.textContent = view ? '点击查看' : '点击复制';
    hint.classList.toggle('is-view', view);
  }
  const zoom = node.querySelector('.zoom-btn');
  if (zoom) zoom.title = view ? '放大查看' : '放大查看（也可双击卡片）';
}

export function refreshCopyHints() {
  for (const [index, node] of state.nodes) {
    const entry = state.list[index];
    if (entry) syncCopyHint(node, entry);
  }
  syncCardDblclickHint();
}

export function updateCardPosition(node, placement) {
  const s = node.style;
  const nextWidth = `${placement.width}px`;
  const nextHeight = `${placement.height}px`;
  const nextX = `${placement.left}px`;
  const nextY = `${placement.top}px`;
  if (s.width !== nextWidth) s.width = nextWidth;
  if (s.height !== nextHeight) s.height = nextHeight;
  if (node._cardX !== nextX) { node._cardX = nextX; s.setProperty('--card-x', nextX); }
  if (node._cardY !== nextY) { node._cardY = nextY; s.setProperty('--card-y', nextY); }
  if (!s.getPropertyValue('--entry-offset')) s.setProperty('--entry-offset', '0px');
  // 末尾的 --card-tilt 是悬停倾斜的槽（card-depth.js），只有活动卡有值；空后备让静止卡的 transform 与原来逐字相同
  if (!node._hasTransformTpl) {
    node.style.transform = 'translate3d(var(--card-x), calc(var(--card-y) + var(--entry-offset, 0px)), 0) var(--card-tilt,)';
    node._hasTransformTpl = true;
  }
  const wrap = node.querySelector('.card-img-wrap');
  if (wrap && placement.imageHeight) {
    const nextImgH = `${placement.imageHeight}px`;
    if (wrap.style.height !== nextImgH) wrap.style.height = nextImgH;
  }
  const tags = node.querySelector('.card-tags');
  if (tags) {
    const emptyHub = Boolean(placement.entry?.communityId && !entryPromptText(placement.entry).trim());
    const nextHidden = emptyHub || masonryActions.leanCard(placement.entry);
    if (tags.hidden !== nextHidden) tags.hidden = nextHidden;
    if (!nextHidden) {
      const nextTagsH = placement.entry?.communityId ? 'auto' : `${placement.tagsHeight}px`;
      if (tags.style.height !== nextTagsH) tags.style.height = nextTagsH;
    }
  }
}

/* 卡片进场 = 显影术：壳只做合成友好的位移/透明度，滤镜只落在图片层。
   原型页的 blur12→5→0 是一张小卡；把它放到真实瀑布流整卡上会连文字、阴影一起重栅格化，
   快速滚动时尤其容易掉帧。图片显影仍保留，但目标数和半径都收窄，避免「糊成一片」。 */
const ENTRY_WAVES = {
  /* 开场中缝展翼（配合「典籍开卷」双页对开）：从中轴列向两侧同步舒展，左半列向左展、右半列向右展 */
  intro: {
    lift: 16, mobileLift: 12, fanX: 16, mobileFanX: 10,
    dur: 380, ease: 'cubic-bezier(.22,1,.36,1)',
    imageBlur: 5, mobileImageBlur: 4, imageDur: 340,
    base: 10, step: 56, rowStep: 60, cap: 210, imageOffset: 30,
  },
  scroll: {
    lift: 6, dur: 220, ease: 'cubic-bezier(.16,1,.3,1)',
    imageBlur: 4, imageDur: 260, base: 0, step: 18, cap: 90, imageOffset: 0,
  },
  /* 换书落地：按「列 + 行」对角错峰，首排焦点图的显影比滚动波重一档（编排在 codex-switch.js） */
  switch: {
    lift: 8, dur: 260, ease: 'cubic-bezier(.16,1,.3,1)',
    imageBlur: 6, imageDur: 360, base: 0, step: 30, cap: 130, imageOffset: 30,
  },
};

/* 大图的滤镜预算按「列」而不是按固定张数分配：移动端一张图已经占掉大半屏，
   同时显影三张只是白做两层栅格化；桌面每列较窄，最多保留三列的焦点波。 */
function introFocusCount() {
  if (window.matchMedia('(max-width: 600px)').matches) return 1;
  return Math.min(3, Math.max(1, state.colN));
}

export function maybeAnimateCardEntry(node, placement) {
  if (prefersReducedMotion() || relayoutKeptNodes || !state.codex) return;
  /* 急滑门控：滚得比阈值快时直接落终态。快速掠过的卡还去演一遍显影，只会糊成一片拖影。
     换书落地时不看它：接力那一下 scrollTo(0) 会被采样成「瞬移」，整批首屏卡就丢了进场。 */
  if (!switchHold && isFlinging()) return;
  const key = `${state.codex.id}:${placement.entry.id}`;
  if (!forceEntryAnim && state.seenAnimated.has(key)) return;
  state.seenAnimated.add(key);

  const html = document.documentElement;
  /* 开场期间卡片是在幕布背后渲染的。进场走的是 CSS 过渡，过渡**没法像动画那样 paused**，
     所以这里只摆好起始态（收向中缝 + 轻沉 + 透明，图片显影另行暂停），等 intro:reveal 对开裂缝那一刻再统一放行——
     不然开场结束推开幕布，卡片早就自己演完了，只剩终态。 */
  const introHold = html.classList.contains('intro-run') && !html.classList.contains('intro-reveal');
  const wave = switchHold
    ? ENTRY_WAVES.switch
    : introHold || html.classList.contains('intro-reveal')
      ? ENTRY_WAVES.intro
      : ENTRY_WAVES.scroll;
  const cols = Math.max(1, state.colN);
  const isIntroWave = wave === ENTRY_WAVES.intro;
  const narrow = isIntroWave && window.matchMedia('(max-width: 600px)').matches;
  let stagger;
  let fanX = 0;
  if (isIntroWave) {
    const mid = (cols - 1) / 2;
    const distMid = Math.abs(placement.col - mid);
    const side = placement.col < mid ? -1 : (placement.col > mid ? 1 : 0);
    const row = Math.floor(placement.index / cols);
    stagger = Math.round(distMid * wave.step + row * wave.rowStep);
    fanX = -side * (narrow ? wave.mobileFanX : wave.fanX);
  } else if (switchHold) {
    stagger = (placement.col + Math.floor(placement.index / cols)) * wave.step;
  } else {
    stagger = placement.col * wave.step + (placement.index % cols) * 10;
  }
  const delay = wave.base + Math.min(wave.cap, stagger);
  const imageDelay = Math.max(0, delay + (wave.imageOffset || 0));
  const lift = narrow ? wave.mobileLift : wave.lift;
  const imageBlur = narrow ? wave.mobileImageBlur : wave.imageBlur;
  node.style.setProperty('--entry-offset', `${lift}px`);
  if (fanX) node.style.setProperty('--entry-x', `${fanX}px`);
  else node.style.removeProperty('--entry-x');
  node.style.setProperty('--entry-delay', `${delay}ms`);
  node.style.setProperty('--entry-image-delay', `${imageDelay}ms`);
  node.style.setProperty('--entry-dur', `${wave.dur}ms`);
  node.style.setProperty('--entry-image-blur', `${imageBlur}px`);
  node.style.setProperty('--entry-image-dur', `${wave.imageDur}ms`);
  node.style.setProperty('--entry-ease', wave.ease);
  const image = node.querySelector('.card-img');
  if (html.classList.contains('intro-run')) {
    /* 开场只挑首排一列（移动）/ 最多三列（桌面）做真正的显影，其他卡片保持轻量的壳动画。
       placement.index 比 nth-child 稳定，虚拟列表重插时不会把滤镜错给屏外卡。 */
    const focusCount = introFocusCount();
    const imageRank = hasEntryImage(placement.entry)
      ? state.placements.slice(0, placement.index)
        .filter(candidate => hasEntryImage(candidate.entry)).length
      : focusCount;
    if (imageRank < focusCount) {
      node.classList.add('intro-focus');
      image?.classList.add('card-img-diffusion');
    }
  } else if (switchHold) {
    /* 换书落地沿用开场的滤镜预算：只有首排焦点图显影，其余卡片只走壳的位移 + 透明度。
       焦点图要在编排器等图的窗口里 load + decode 完才会挂 switch-image-ready，迟到的直接普通渐显。 */
    if (hasEntryImage(placement.entry) && imageRankOf(placement) < introFocusCount()) {
      node.classList.add('switch-focus');
      image?.classList.add('card-img-diffusion');
    }
  } else if (hasEntryImage(placement.entry) && image?.classList.contains('is-loaded')) {
    /* 缓冲区预载命中时才做滚动显影；图片尚未回来就让既有 load settle 接管，
       避免动画迟到开跑后又被固定 cleanup 时刻截断。 */
    image?.classList.add('card-img-diffusion');
  }
  node.classList.add('card-enter');
  if (isIntroWave) node.classList.add('card-intro-fan');
  if (introHold) {
    introHeld.add(node);
    return;
  }
  if (switchHold) {
    switchHeld.add(node);
    return;
  }
  releaseCardEntry(node, cleanupMsFor(wave, delay));
}

function imageRankOf(placement) {
  return state.placements.slice(0, placement.index).filter(candidate => hasEntryImage(candidate.entry)).length;
}

/* 换书落地的 hold-and-release，与开场的 introHeld 同一套写法：新书首屏卡片在数据到位时就建好、摆在起始态，
   等编排器（codex-switch.js）等完首排图再一起放行。兜底定时器保证任何分支都不会把首屏留成空白。 */
let switchHold = false;
let switchHoldTimer = 0;
const switchHeld = new Set();
const SWITCH_HOLD_LIMIT_MS = 2500;

export function holdSwitchEntries() {
  settleSwitchEntries();
  switchHold = true;
  switchHoldTimer = window.setTimeout(releaseSwitchEntries, SWITCH_HOLD_LIMIT_MS);
}

export function releaseSwitchEntries() {
  clearTimeout(switchHoldTimer);
  switchHoldTimer = 0;
  switchHold = false;
  const wave = ENTRY_WAVES.switch;
  const cleanup = cleanupMsFor(wave, wave.base + wave.cap);
  for (const node of switchHeld) releaseCardEntry(node, cleanup);
  switchHeld.clear();
}

export function settleSwitchEntries() {
  clearTimeout(switchHoldTimer);
  switchHoldTimer = 0;
  switchHold = false;
  for (const node of switchHeld) settleCardEntry(node, { immediate: true });
  switchHeld.clear();
}

export function switchFocusImages() {
  return [...document.querySelectorAll('.masonry .card.switch-focus .card-img-diffusion')];
}

/* 清理要等到卡片壳与图片显影都跑完；intro 图片现在比壳晚 30ms，不能再只按壳的结束点算。 */
function cleanupMsFor(wave, delay) {
  const imageDelay = Math.max(0, delay + (wave.imageOffset || 0));
  return Math.max(delay + wave.dur, imageDelay + (wave.imageDur || 0)) + 180;
}

function releaseCardEntry(node, cleanupMs) {
  requestAnimationFrame(() => {
    if (!node.isConnected || !node.classList.contains('card-enter')) return;
    node.classList.add('is-entered');
    node.style.setProperty('--entry-offset', '0px');
  });
  window.setTimeout(() => settleCardEntry(node), cleanupMs);
}

export function settleCardEntry(node, { immediate = false } = {}) {
  /* skip/late-settle 要真落终态：直接摘 card-enter 时会重新命中 .card 的 opacity .16s，
     从当前半透明值补播一小段淡入。先用 inline transition:none 结算一帧，再恢复基础规则。 */
  const previousTransition = node.style.transition;
  if (immediate) node.style.transition = 'none';
  node.classList.remove('card-enter', 'is-entered', 'card-intro-fan', 'intro-focus', 'switch-focus');
  for (const prop of ['--entry-x', '--entry-delay', '--entry-image-delay', '--entry-dur', '--entry-image-blur', '--entry-image-dur', '--entry-ease']) {
    node.style.removeProperty(prop);
  }
  node.querySelector('.card-img')?.classList.remove('card-img-diffusion', 'intro-image-ready', 'switch-image-ready');
  node.style.setProperty('--entry-offset', '0px');
  introHeld.delete(node);
  if (immediate) {
    requestAnimationFrame(() => {
      if (previousTransition) node.style.transition = previousTransition;
      else node.style.removeProperty('transition');
    });
  }
}

/* 掀幕 → 把攒着的首屏卡片一次性放行；开场被跳过 → 直接落终态。
   ⚠ intro:settle 这条兜底不能省：用户在打字机阶段就点/滑走时没有掀幕事件，
   攒下的卡片会永远停在 opacity:0 + blur 的起始态（= 首屏空白）。 */
const introHeld = new Set();
if (typeof document !== 'undefined') {
  document.addEventListener('intro:reveal', () => {
    const cleanup = cleanupMsFor(ENTRY_WAVES.intro, ENTRY_WAVES.intro.base + ENTRY_WAVES.intro.cap);
    for (const node of introHeld) releaseCardEntry(node, cleanup);
    introHeld.clear();
  }, { once: true });
  document.addEventListener('intro:settle', event => {
    const active = new Set([...introHeld, ...document.querySelectorAll('.masonry .card.card-enter')]);
    for (const node of active) settleCardEntry(node, { immediate: true });
    introHeld.clear();
    /* 用户在数据回来前就跳过：下一次首次虚拟批次必须直接终态，不能被当成 scroll wave
       给整个 2.4 屏缓冲区重新挂 blur。屏外 pending 卡之后靠近视口仍可正常播放。 */
    if (event.detail?.skipped && !state.nodes.size) suppressNextInitialEntryBatch = true;
  });
}

/* 急滑判定：采两次滚动位置算瞬时速度，超过 3.5px/ms（≈3500px/s）就算「在甩」，跳过进场直接落终态。
   阈值刻意留高：正常阅读式滚动约 0.5–1.5px/ms、快速滚轮约 2–3px/ms，都应该照常显影；
   只有真甩起来（以及 scrollTo 瞬移）才门控——那时候每张卡都演一遍只会糊成拖影。
   ⚠ 一批渲染里共用一次采样：按张采样的话批内第一张 dt 正常、其余 dt≈0 判成静止，
   同一批卡会一半有进场一半没有，参差得很明显。 */
let flingLastY = 0;
let flingLastT = 0;
let flingOn = false;
let flingSampledAt = -1;
const FLING_PX_PER_MS = 3.5;

function isFlinging() {
  const now = performance.now();
  if (now - flingSampledAt < 16) return flingOn;
  flingSampledAt = now;
  const y = window.scrollY;
  const dt = now - flingLastT;
  flingOn = dt > 0 && dt < 260 && Math.abs(y - flingLastY) / dt > FLING_PX_PER_MS;
  flingLastY = y;
  flingLastT = now;
  return flingOn;
}

export function calibrateCardHeight(node, placement) {
  calibrateCardHeights([{ node, placement }]);
}

function measureCardHeights(cards) {
  const cfg = densityConfig();
  const prepared = [];
  for (const card of cards || []) {
    if (!card?.node || !card?.placement) continue;
    prepared.push({
      ...card,
      tags: card.node.querySelector('.card-tags'),
      wrap: card.node.querySelector('.card-img-wrap'),
      body: card.node.querySelector('.card-body'),
    });
  }

  // 写阶段 1：只对可见标签恢复自然高度，跳过已隐藏的 .card-tags（免去无意义的样式脏标记）。
  const artistBookScope = !state.favoritesView && !state.siteSearchView && styleActive(state.codex);
  for (const card of prepared) {
    if (card.tags && !card.tags.hidden) card.tags.style.height = 'auto';
  }

  // 读阶段：第一张卡会结算上面的整批写入，随后读取不再反复弄脏布局。
  return prepared.map(card => {
    const tagsHidden = !card.tags || card.tags.hidden || getComputedStyle(card.tags).display === 'none';
    const naturalTagsHeight = tagsHidden ? 0 : Math.ceil(card.tags.scrollHeight);
    const naturalTagsBoxHeight = tagsHidden ? 0 : layoutHeight(card.tags);
    const { entry } = card.placement;
    let tagsHeight = card.placement.tagsHeight;
    if (entry?.communityId) {
      tagsHeight = naturalTagsBoxHeight; // 共创的摘要由 CSS 按密度档位截断或收起，直接取真实盒高。
    } else if ((cfg.hideImageTags && hasEntryImage(entry)) || masonryActions.leanCard(entry, artistBookScope)) {
      tagsHeight = 0;
    } else if (card.tags && !tagsHidden) {
      tagsHeight = clamp(naturalTagsHeight, cfg.minTagHeight, cfg.maxTagHeight);
    }
    const imageHeight = card.wrap && !card.wrap.hidden && getComputedStyle(card.wrap).display !== 'none'
      ? layoutHeight(card.wrap)
      : 0;
    const naturalBodyHeight = card.body ? layoutHeight(card.body) : 0;
    // body 是在 tags:auto 时读取的；扣掉自然标签盒、加回钳制后的盒高，
    // 即可保持旧版“先钳制标签再量 body”的结果，又不引入第二轮布局读取。
    const bodyHeight = card.tags && !tagsHidden
      ? Math.max(0, naturalBodyHeight - naturalTagsBoxHeight + tagsHeight)
      : naturalBodyHeight;
    return {
      ...card,
      tagsHidden,
      naturalTagsHeight,
      tagsHeight,
      imageHeight,
      measuredHeight: Math.ceil(imageHeight + bodyHeight),
    };
  });
}

/* 测高读布局高度，不读 getBoundingClientRect：悬停的卡带着倾斜和缩放（card-depth.js），外包框会大出几像素，
   超过校准阈值就会把列挪一下再挪回。全站 box-sizing:border-box，平卡两种读法数值相同。 */
function layoutHeight(el) {
  return parseFloat(getComputedStyle(el).height) || 0;
}

export function calibrateCardHeights(cards) {
  const measurements = measureCardHeights(cards);
  // 写阶段 2：只对可见且变化的标签回写高度，避免在无高度变化时弄脏布局触发 playRelayout 二次强排。
  const heightChanges = [];
  for (const measurement of measurements) {
    const { tags, tagsHidden, placement, naturalTagsHeight, tagsHeight, measuredHeight } = measurement;
    if (tags) {
      if (!tagsHidden) {
        const nextTagsH = placement.entry?.communityId ? 'auto' : `${tagsHeight}px`;
        if (tags.style.height !== nextTagsH) tags.style.height = nextTagsH;
        const nextClipped = !placement.entry?.communityId && naturalTagsHeight > tagsHeight + 1;
        if (!tags.classList.contains || tags.classList.contains('is-clipped') !== nextClipped) {
          tags.classList.toggle('is-clipped', nextClipped);
        }
      }
      placement.tagsHeight = tagsHeight;
    }
    if (measuredHeight > 0 && Math.abs(measuredHeight - placement.height) > 2) {
      heightChanges.push({ placement, nextHeight: measuredHeight });
    }
  }
  return applyCardHeightChanges(heightChanges);
}

export function shiftColumnAfterHeightChange(placement, nextHeight) {
  return applyCardHeightChanges([{ placement, nextHeight }]);
}

export function applyCardHeightChanges(changes) {
  if (!changes?.length) return false;
  const nextHeights = new Map();
  for (const { placement, nextHeight } of changes) {
    if (placement && Number.isFinite(nextHeight)) nextHeights.set(placement, nextHeight);
  }
  if (!nextHeights.size) return false;
  if (state.layoutSpans) return replayPlacementTops(nextHeights);

  const columnDeltas = [];
  let changed = false;
  for (const placement of state.placements) {
    const col = placement.col;
    const shift = columnDeltas[col] || 0;
    let positionChanged = false;
    if (shift) {
      placement.top += shift;
      positionChanged = true;
    }

    const nextHeight = nextHeights.get(placement);
    if (nextHeight !== undefined) {
      const delta = nextHeight - placement.height;
      if (delta) {
        placement.height = nextHeight;
        columnDeltas[col] = shift + delta;
        positionChanged = true;
        changed = true;
      }
    }

    const node = positionChanged ? state.nodes.get(placement.index) : null;
    if (node) updateCardPosition(node, placement);
  }
  if (changed) syncMasonryHeight();
  return changed;
}

/* 有跨列卡时，一列变高会经跨列卡带动相邻列，逐列累计不再成立：按放置顺序重放各列底部，
   卡片顶部 = 所跨各列底部的最大值。与逐列累计同为 O(n)，只给位置或高度变了的节点写样式。 */
function replayPlacementTops(nextHeights) {
  const placements = state.placements;
  const order = state.placementOrder?.length === placements.length ? state.placementOrder : placements.map((_, i) => i);
  const gap = state.layoutGap ?? densityConfig().gap;
  const bottoms = Array.from({ length: Math.max(1, state.colN) }, () => 0);
  let changed = false;
  for (const index of order) {
    const placement = placements[index];
    if (!placement) continue;
    let resized = false;
    const nextHeight = nextHeights.get(placement);
    if (nextHeight !== undefined && nextHeight !== placement.height) {
      placement.height = nextHeight;
      resized = true;
      changed = true;
    }
    const end = placement.col + (placement.span || 1);
    let top = 0;
    for (let c = placement.col; c < end; c++) top = Math.max(top, bottoms[c]);
    const moved = top !== placement.top;
    if (moved) placement.top = top;
    for (let c = placement.col; c < end; c++) bottoms[c] = top + placement.height + gap;
    const node = moved || resized ? state.nodes.get(placement.index) : null;
    if (node) updateCardPosition(node, placement);
  }
  if (changed) syncMasonryHeight();
  return changed;
}

export function syncMasonryHeight() {
  const m = $('#masonry');
  if (!m || !state.placements.length) return;
  let totalHeight = 0;
  for (const placement of state.placements) {
    totalHeight = Math.max(totalHeight, placement.top + placement.height);
  }
  m.style.height = `${Math.max(0, Math.ceil(totalHeight))}px`;
}

/* 占位接力：图片到了以后，占位的扫光再扫完这一程、和字一起淡出，图片同时从低饱和显影出来
   （样式在 .card-img-wrap.is-handoff）。节点回收或重新加载时立即结束。 */
const PLACEHOLDER_HANDOFF_MS = 420;
const PLACEHOLDER_SEEN_MS = 120;
function beginPlaceholderHandoff(wrap) {
  clearTimeout(wrap._handoffTimer);
  wrap.classList.add('is-handoff');
  wrap._handoffTimer = setTimeout(() => endPlaceholderHandoff(wrap), PLACEHOLDER_HANDOFF_MS);
}
function endPlaceholderHandoff(wrap) {
  clearTimeout(wrap._handoffTimer);
  wrap._handoffTimer = 0;
  wrap.classList.remove('is-handoff');
}

export function setupImage(node, placement) {
  const e = placement.entry;
  const wrap = node.querySelector('.card-img-wrap');
  const img = node.querySelector('.card-img');
  const retryBtn = node.querySelector('.img-retry');
  /* 卡片按自己的实际像素挑档：小图够用就用小图（media.js 的 cardUrl），缺了就静默换回缩略图 */
  const thumb = thumbUrl(e);
  let card = cardUrl(e, placement.width);
  let tierWidth = placement.width;
  const primaryUrl = () => (card && !missingCardUrls.has(card) ? card : thumb);
  let usingCard = false;
  // 卡变宽后从小图换缩略图：已显示的小图先留着，不回到占位
  let swapping = false;

  wrap.hidden = false;
  wrap.style.height = `${placement.imageHeight}px`;
  img.alt = cardTitleOf(e);

  const markLoading = () => {
    endPlaceholderHandoff(wrap);
    wrap._loadingSince = performance.now();
    wrap.classList.add('is-loading');
    wrap.classList.remove('is-error');
    img.classList.remove('is-loaded');
    if (retryBtn) retryBtn.hidden = true;
  };
  const markLoaded = () => {
    state.loadedImages.add(imageKey(e, usingCard ? card : thumb));
    if (usingCard) loadedCardUrls.set(imageKey(e, ''), card);
    // 真等过的图才接力：扫光和「图片加载中」随图片显影淡出。缓存命中也会走一遍 loading → loaded，
    // 只隔一两帧，占位几乎没被看见，这时再淡出一道扫光反而是滚动时的噪点
    if (wrap.classList.contains('is-loading') && performance.now() - (wrap._loadingSince || 0) > PLACEHOLDER_SEEN_MS) {
      beginPlaceholderHandoff(wrap);
    }
    wrap.classList.remove('is-loading', 'is-error');
    img.classList.add('is-loaded');
    if (retryBtn) retryBtn.hidden = true;
  };
  const markError = () => {
    wrap.classList.remove('is-loading');
    wrap.classList.add('is-error');
    if (retryBtn) retryBtn.hidden = false;
    notifyImageLoadError(e);
  };
  const load = (retry = false) => {
    if (swapping) swapping = false;
    else markLoading();
    const url = primaryUrl();
    usingCard = url === card;
    if (retry) {
      img.dataset.fallbackTried = '';
      state.loadedImages.delete(imageKey(e, url));
    }
    // 排队本身就是延迟加载；真正发出时不能再被浏览器的 lazy 按住
    if (img.loading !== 'eager') img.loading = 'eager';
    img.src = retry ? cacheBustUrl(url) : url;
  };
  let retryNext = false;
  const job = {
    placement,
    start: () => {
      const retry = retryNext;
      retryNext = false;
      load(retry);
    },
    stop: () => img.removeAttribute('src'),
    /* 卡变宽（改密度、拉宽窗口、转屏）后小图不够清晰就换缩略图；只往清晰换，变窄不退回小图。
       已显示的小图留在原处，缩略图照常排队，下好再替换。 */
    retier: width => {
      if (!card || width === tierWidth) return;
      tierWidth = width;
      if (cardUrl(e, width)) return;
      card = '';
      if (!usingCard) return;
      usingCard = false;
      if (img.classList.contains('is-loaded')) {
        swapping = true;
        cardImageQueue.request(job);
      } else if (img.getAttribute('src')) {
        img.src = thumb;
      }
    },
  };
  node._imageJob = job;

  img.onload = () => {
    markLoaded();
    cardImageQueue.finish(job);
  };
  img.onerror = () => {
    if (usingCard) {
      // 小图还没传上去或被删了：记下来别再试，这次直接换缩略图，不算加载失败
      usingCard = false;
      missingCardUrls.add(card);
      img.src = thumb;
      return;
    }
    const fallback = localAssetUrl('image', e);
    if (fallback && fallback !== img.src && img.dataset.fallbackTried !== '1') {
      img.dataset.fallbackTried = '1';
      img.src = fallback;
      return;
    }
    markError();
    cardImageQueue.finish(job);
  };

  /* 首屏图就是 LCP 元素，第一行另抢 fetchpriority=high（computeLayout 按最短列排布，前 colN 个
     placement 恰好是第一行）。何时发图交给 cardImageQueue：可见带内按从上到下限并发先发，屏外等可见的
     都完成后再少量预取；原先 overscan 里的卡一建好就各自发图，慢线路上一屏 40 张同时平分带宽，
     可见的那几张反而迟迟完不成。已加载过的图命中缓存，不排队。 */
  applyCardImageLoadPolicy(node, placement);

  markLoading();
  cardImageQueue.request(job, { immediate: state.loadedImages.has(imageKey(e, primaryUrl())) });

  if (retryBtn) {
    retryBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      retryNext = true;
      cardImageQueue.request(job, { immediate: true });
    };
  }
  const zoom = wrap.querySelector('.zoom-btn');
  if (zoom) zoom.onclick = ev => {
    ev.stopPropagation();
    cancelPendingCardCopy(node);
    const entry = node._entry || e;
    masonryActions.openLightbox(entry, entry.communityId ? entry.coverIndex || 0 : 0, wrap.querySelector('.card-img'));
  };
}

export function notifyImageLoadError(e) {
  const key = `image:${state.codex?.id || ''}`;
  if (state.sourceNoticesShown.has(key)) return;
  state.sourceNoticesShown.add(key);
  toast(`有图片加载失败，可在卡片上点击重试：${e.title}`);
}

export function cleanupCard(node) {
  cancelPendingCardCopy(node);
  detachCardDblclickHint(node);
  cancelUiMotion(node);
  // 还在排队的直接撤掉，一个字节都不花；在飞的由队列取消请求并空出名额
  if (node._imageJob) {
    cardImageQueue.cancel(node._imageJob);
    node._imageJob = null;
  }
  const img = node.querySelector('.card-img');
  if (!img) return;
  const wrap = node.querySelector('.card-img-wrap');
  img.onload = null;
  img.onerror = null;
  if (wrap) endPlaceholderHandoff(wrap);
  if (wrap?.classList.contains('is-loading')) img.removeAttribute('src');
}

/* 本页加载失败过的卡片小图，之后同一张直接用缩略图，免得每次重建卡片都再白请求一次 */
const missingCardUrls = new Set();
/* 已在卡片上显示过的小图，灯箱打开时拿来垫底（lightbox.js 的 renderLightbox） */
const loadedCardUrls = new Map();

export function loadedCardUrl(e) {
  return loadedCardUrls.get(imageKey(e, '')) || '';
}

export function imageKey(e, url) {
  return `${state.codex.id}:${e.id}:${e.assetRev || ''}:${url}`;
}

function gridChanged({ cfg, n, itemWidth }) {
  return cfg !== lastLayoutConfig || n !== state.colN || itemWidth !== state.itemWidth;
}

function stopResize() {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  if (resizeSettleTimer) $('#masonry')?.classList.remove('is-sizing');
  clearTimeout(resizeSettleTimer);
  resizeFrame = resizeSettleTimer = 0;
}

function settleRelayoutMotion(m) {
  for (const animation of relayoutAnimations.values()) animation.cancel();
  relayoutAnimations.clear();
  relayoutKeptNodes = null;
  m?.classList.remove('is-relayouting');
}

function captureRelayoutRects() {
  const rects = new Map();
  const visible = new Set();
  if (prefersReducedMotion() || document.documentElement.classList.contains('motion-off')) return { rects, visible };
  const vh = window.innerHeight;
  for (const node of state.nodes.values()) {
    if (node.isConnected === false) continue;
    const box = node.getBoundingClientRect();
    rects.set(node, box);
    if (box.bottom > 0 && box.top < vh) visible.add(node);
  }
  return { rects, visible };
}

function prepareRelayoutMotion(m, before) {
  settleRelayoutMotion(m);
  if (!before?.rects?.size) return;
  relayoutKeptNodes = before.visible;
  m.classList.add('is-relayouting');
}

function playRelayout(m, before, duration = 320) {
  const vh = window.innerHeight;
  const moves = [];
  for (const [node, start] of before.rects) {
    if (!node.isConnected) continue;
    const end = node.getBoundingClientRect();
    const startsInView = start.bottom > 0 && start.top < vh;
    const endsInView = end.bottom > 0 && end.top < vh;
    if (!startsInView && !endsInView) continue;
    const x = start.left - end.left;
    const y = start.top - end.top;
    if (Math.abs(x) >= 1 || Math.abs(y) >= 1) moves.push({ node, x, y });
  }
  for (const { node, x, y } of moves) {
    // 卡片基础坐标在 transform 上，独立 translate 无需 composite:'add' 即可与之叠加，
    // 且默认 replace 模式才能进入 Chromium GPU 合成线程（add 会触发 compositeFailed 退回主线程重绘）。
    const animation = animateUi(node, [
      { translate: `${x}px ${y}px` },
      { translate: '0 0' },
    ], { duration });
    if (!animation) continue;
    relayoutAnimations.set(node, animation);
    const finish = () => {
      if (relayoutAnimations.get(node) !== animation) return;
      relayoutAnimations.delete(node);
      if (relayoutAnimations.size) return;
      settleRelayoutMotion(m);
      scheduleVirtualUpdate();
    };
    animation.finished.then(finish, finish);
  }
  if (!relayoutAnimations.size) {
    settleRelayoutMotion(m);
    scheduleVirtualUpdate();
  }
}

function readingAnchor() {
  const m = $('#masonry');
  if (m && window.scrollY > 0 && m.getBoundingClientRect().top < Math.min(window.innerHeight * .32, 240)) {
    return captureMasonryAnchor();
  }
  return null;
}

// 左右栏瞬间交出最终占位。卡片按自己的屏幕坐标播放位移，面板动画不改变布局宽度。
export function relayoutForPanelChange(change) {
  const before = state.codex ? captureRelayoutRects() : null;
  const anchor = state.codex ? readingAnchor() : null;
  const result = change();
  if (state.codex) {
    const metrics = layoutMetrics();
    if (gridChanged(metrics)) relayoutVisible({ before, anchor, metrics, stableColumns: true });
  }
  return result;
}

export function scheduleMasonryResize() {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    const viewportChanged = window.innerWidth !== lastViewportWidth || window.innerHeight !== lastViewportHeight;
    lastViewportWidth = window.innerWidth;
    lastViewportHeight = window.innerHeight;
    if (!state.codex) return;
    const metrics = layoutMetrics();
    if (!gridChanged(metrics)) {
      if (viewportChanged) updateVirtualCards();
      return;
    }
    const { m, n, cfg } = metrics;
    const rearranged = n !== state.colN || cfg !== lastLayoutConfig;
    const before = rearranged ? captureRelayoutRects() : null;
    const anchor = readingAnchor();
    finishBlockingMotion();
    // 换列时从当前画面接力。同列后续更新终点，保留正在播放的叠加位移。
    if (rearranged) prepareRelayoutMotion(m, before);
    clearTimeout(resizeSettleTimer);
    resizeSettleTimer = window.setTimeout(() => {
      resizeSettleTimer = 0;
      const finalAnchor = readingAnchor();
      if (updateVirtualCards(true, { entryMotion: false })) restoreMasonryAnchor(finalAnchor);
      m.classList.remove('is-sizing');
    }, RESIZE_SETTLE_MS);
    m.classList.add('is-sizing');
    computeLayout({ previous: state.placements, preserveColumns: true, stableColumns: true, metrics });
    restoreMasonryAnchor(anchor);
    updateVirtualCards(true);
    if (before?.rects?.size) playRelayout(m, before, 220);
  });
}

export function relayoutVisible({
  animate = false, anchor = null, before = animate ? captureRelayoutRects() : null,
  metrics = layoutMetrics(), stableColumns = false,
} = {}) {
  if (!state.codex) return;
  const { m } = metrics;
  const hasFlip = Boolean(before?.rects?.size);
  stopResize();
  finishBlockingMotion();
  prepareRelayoutMotion(m, before);
  // 有 FLIP 时已带 .is-relayouting，覆盖同一批门控，避免同帧反复增删 .is-sizing 造成全子树样式重算。
  if (!hasFlip) m.classList.add('is-sizing');
  computeLayout({ previous: state.placements, preserveColumns: true, stableColumns, metrics });
  restoreMasonryAnchor(anchor);
  if (updateVirtualCards(true, { entryMotion: !hasFlip })) restoreMasonryAnchor(anchor);
  if (hasFlip) playRelayout(m, before);
  if (!hasFlip) m.classList.remove('is-sizing');
}

function settleInterruptedRelayout() {
  if (!relayoutKeptNodes) return;
  settleRelayoutMotion($('#masonry'));
  scheduleVirtualUpdate();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change', settleInterruptedRelayout);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) settleInterruptedRelayout();
  });
}

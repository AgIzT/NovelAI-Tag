import { uiMsg } from './ui-language.js';
import { t as uiText } from './ui-language.js';
import { state, VIRTUAL_BUFFER_UP, VIRTUAL_BUFFER_DOWN, RESIZE_SETTLE_MS, RELAYOUT_ANIM_MS, DEFAULT_IMAGE_RATIO } from './state.js';
import { createImageQueue } from './image-queue.js';
import { inBatches } from './view-work.js';
import { densityConfig } from './state.js';
import { $, clamp, isTouchPrimaryInput, prefersReducedMotion, safeHttpUrl, updateScrollProgress } from './utils.js';
import { toast } from './feedback.js';
import { createCommunityLikeButton } from './community-actions.js';
import { atlasIcon } from './icons.js';
import { communityAuthorKey } from './community-codex.js';
import { communityLinksHeight, paintCommunityLinks } from './community-links.js';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset, isDefaultDisplayName } from './account-profile.js';
import { currentHighlightTerms, currentPromptHighlightTerms, hiddenSearchMatch, renderHighlightedText } from './search.js';
import { hasEntryImage, entryImages, thumbUrl, cardUrl, imageItemUrl, localAssetUrl, cacheBustUrl, imageView, CARD_SPAN_MIN_ASPECT } from './media.js';
import { copyText, combinedPrompt, combinedPromptLabel, entryPromptText } from './copy.js';
import { isFav, setFavoriteButtonState } from './favorites.js';
import { updateReadingSpy } from './codex-ui.js';
import { animateUi, cancelUiMotion, rhythmTiming } from './ui-motion.js';
import { isFeaturedEntry } from './featured.js';
import { artistOf, styleActive, styleCardLine, stylePathText, supportsArtistStyles } from './artist-style.js';
import { canTile, shotCount, shotOf, tileLayout } from './card-images.js';
import { relayKeyFor } from './tag-relay-snapshot.js';
import { cardEntries, cardFace, cardIndexOf, entryGroup, linkUi, loadLinkUi, memberTitle, setCardFace } from './entry-links.js';

const masonryActions = {
  openLightbox: () => {},
  copyEntry: () => {},
  toggleFav: () => {},
  reportEntry: () => {},
  hideCard: () => {},
  decorateFavoriteCard: () => {},
  decorateArtistPickCard: () => {},
  leanCard: () => false,
  imagePrompts: entry => entry,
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
const CARD_INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, label, .hub-card .card-foot';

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
  text.textContent = uiText('新功能：双击下方卡片可直接放大查看');
  const arrow = document.createElement('span');
  arrow.className = 'card-dblclick-hint-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↓';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'card-dblclick-hint-dismiss ui-press';
  dismiss.textContent = uiText('知道了');
  dismiss.setAttribute('aria-label', uiText('知道了，关闭双击放大提示'));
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

export function syncCardDblclickHint(cfg = densityConfig()) {
  if (isCardDblclickHintDone()) {
    if (!dblclickHintLeaveTimer) detachCardDblclickHint();
    return;
  }
  if (
    cfg.mobile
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

export function cancelPendingCardCopy(node = null) {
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
    masonryActions.copyEntry(cur, node, node._words);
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
function renderBlockingList(m, anchor, keepPlaced, preparedSizes, deferBuffer) {
  const previous = new Map(state.placements.map(p => [p.entry, p]));
  // 大多数位置没有 DOM，只为当前缓冲区的卡登记节点。
  const nodes = new Map();
  for (const [index, node] of state.nodes) {
    const entry = state.placements[index]?.entry;
    if (entry) nodes.set(entry, node);
  }
  const active = document.activeElement;
  const lostFocusIndex = [...state.nodes].find(([, node]) => node.contains(active))?.[0];
  // 补书可能让阅读卡前面插入数屏内容。先随锚点移视口，再回收节点，避免同一张图闪掉重载。
  const animate = !deferBuffer && !anchor && !prefersReducedMotion() && !document.documentElement.classList.contains('motion-off');
  clearTimeout(blockingMotionTimer);
  clearTimeout(relayoutAnimTimer);
  relayoutAnimating = false;
  m.classList.remove('is-relayouting');
  m.classList.toggle('is-blocking-update', animate);
  if (animate) void m.offsetWidth;
  computeLayout({ previous, keepPlaced, preparedSizes });
  const remaining = new Set(cardEntries(state.list));
  for (const [entry, node] of nodes) {
    if (!node || remaining.has(entry)) continue;
    if (deferBuffer) {
      cleanupCard(node);
      node.remove();
    } else retireCard(entry, node, animate);
  }
  state.nodes.clear();
  const reusableCount = nodes.size + retiringCards.size;
  for (const placement of state.placements) {
    if (state.nodes.size === reusableCount) break;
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
  if (anchor) restoreMasonryAnchor(anchor);
  updateVirtualCards(true, false, deferBuffer, deferBuffer ? previous : null);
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
  if (deferBuffer) requestAnimationFrame(updateScrollProgress);
  else updateScrollProgress();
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

function restoreScrollY(savedScrollY) {
  if (typeof window.scrollTo !== 'function' || window.scrollY === savedScrollY) return;
  const maxScroll = Math.max(0, (document.documentElement?.scrollHeight || 0) - (window.innerHeight || 0));
  const target = clamp(savedScrollY, 0, maxScroll);
  if (Math.abs((window.scrollY || 0) - target) > 1) {
    window.scrollTo({ top: target, left: 0, behavior: 'instant' });
  }
}

function renderListNow({ resetScroll = false, forceEntry = false, preserveAnchor = false, initialEntry = '', deferBuffer = false } = {}) {
  const savedScrollY = resetScroll ? 0 : Math.max(0, window.scrollY || 0);
  // 页首刷新应露出新增首排，只有已经向下滚动时才跟随旧卡片。
  const anchor = preserveAnchor && savedScrollY > 0 ? captureMasonryAnchor() : null;
  // 非回顶重建先保留容器高度，避免 computeLayout 读取 clientWidth 时 0px 塌陷把 scrollY 钳回顶部。
  clearMasonry({ keepHeight: !resetScroll });
  if (resetScroll) window.scrollTo?.({ top: 0, left: 0, behavior: 'auto' });
  computeLayout();
  if (resetScroll && initialEntry) {
    restoreMasonryAnchor({ entryId: initialEntry, offset: 0, viewportOffset: 120 });
  }
  if (!resetScroll && !restoreMasonryAnchor(anchor)) restoreScrollY(savedScrollY);
  forceEntryAnim = Boolean(forceEntry);
  updateVirtualCards(true, resetScroll && !initialEntry, deferBuffer);
  forceEntryAnim = false;
  if (!resetScroll && (!deferBuffer || savedScrollY > 0) && !restoreMasonryAnchor(anchor)) restoreScrollY(savedScrollY);
  if (deferBuffer) requestAnimationFrame(updateScrollProgress);
  else updateScrollProgress();
}

export function captureMasonryAnchor() {
  const m = $('#masonry');
  if (!m || !state.placements.length) return null;
  const mTop = m.getBoundingClientRect().top + window.scrollY;
  const viewportOffset = Math.min(window.innerHeight * 0.32, 240);
  const anchorY = window.scrollY + viewportOffset - mTop;
  // 阅读线还在标题区，切密度或复制模式时保留页面原来的滚动位置。
  if (anchorY < 0) return null;
  const placement = state.placements.find(p => p.top + p.height >= anchorY) || state.placements[0];
  if (!placement) return null;
  return {
    entryId: placement.entry.id,
    ...(placement.entry._srcCodexId ? { source: placement.entry._srcCodexId } : {}),
    offset: clamp(anchorY - placement.top, 0, Math.max(0, placement.height - 1)),
    viewportOffset,
  };
}

export function restoreMasonryAnchor(anchor) {
  if (!anchor) return false;
  const m = $('#masonry');
  const isAnchor = entry => entry.id === anchor.entryId && (!anchor.source || anchor.source === entry._srcCodexId);
  const placement = state.placements.find(p => isAnchor(p.entry))
    || state.placements[cardIndexOf(state.list?.find(isAnchor))];   // 收在别的卡里的附属词条
  if (!m || !placement) return false;
  const mTop = m.getBoundingClientRect().top + window.scrollY;
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const nextTop = mTop + placement.top + Math.min(anchor.offset, Math.max(0, placement.height - 1)) - anchor.viewportOffset;
  const target = clamp(nextTop, 0, maxScroll);
  if (Math.abs((window.scrollY || 0) - target) > 0.5) {
    window.scrollTo?.({ top: target, left: 0, behavior: 'instant' });
  }
  return true;
}

/* ---------------- 虚拟瀑布流 ---------------- */
export function colCount(w = $('#masonry').clientWidth || $('#main').clientWidth) {
  const cfg = densityConfig();
  return cfg.columns || Math.min(cfg.maxColumns || Infinity, Math.max(1, Math.floor((w + cfg.gap) / (cfg.minWidth + cfg.gap))));
}

export function clearMasonry({ keepHeight = false } = {}) {
  discardResizePreview();
  cancelPendingCardCopy();
  detachCardDblclickHint();
  dblclickHintAnchorPlacements = null;
  dblclickHintAnchorIndex = -1;
  finishBlockingMotion();
  cleanupFilterTransition();
  // 先清空旧队列，逐卡回收时就不会把空出的名额再分给即将移除的卡。
  cardImageQueue.clear();
  for (const node of state.nodes.values()) cleanupCard(node);
  state.nodes.clear();
  state.placements = [];
  state.placementOrder = [];
  state.layoutSpans = false;
  state.rendered = 0;
  const m = $('#masonry');
  if (m) {
    relayoutAnimating = false;
    clearTimeout(relayoutAnimTimer);
    m.classList.remove('is-relayouting', 'is-filtering');
    m.innerHTML = '';
    if (!keepHeight) m.style.height = '0px';
  }
}

export function renderList({ resetScroll = false, initialEntry = '', transition = 'none', preserveAnchor = false, anchor = null, keepPlaced = false, preparedSizes = null, deferBuffer = false } = {}, onRendered) {
  // 退场动画可能被新筛选打断。只让真正挂上列表的那一轮通知搜索完成。
  const draw = options => {
    renderListNow(options);
    onRendered?.();
  };
  const m = $('#masonry');
  const shouldTransition = canRunFilterTransition(m, transition);
  const seq = ++filterTransitionSeq;
  const interruptedFilter = Boolean(filterTransitionTimer);
  cleanupFilterTransition(m);

  // 搜索退场中仍是旧高亮/命中提示；此时不能把旧 DOM 当作当前结果复用。
  if (transition === 'blocking' && !interruptedFilter && m && state.placements.length && !resetScroll) {
    const reading = anchor || (preserveAnchor && window.scrollY > 0 ? captureMasonryAnchor() : null);
    renderBlockingList(m, reading, keepPlaced, preparedSizes, deferBuffer);
    onRendered?.();
    return;
  }

  if (!shouldTransition) {
    draw({ resetScroll, initialEntry, forceEntry: canForceFilterEntry(transition), preserveAnchor, deferBuffer });
    return;
  }

  if (!isNearFilterTop()) {
    draw({ resetScroll, initialEntry, forceEntry: true, preserveAnchor });
    return;
  }

  const nodes = [...state.nodes.values()].filter(node => node.isConnected);
  if (!nodes.length) {
    draw({ resetScroll, initialEntry, forceEntry: true, preserveAnchor });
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
    draw({ resetScroll, initialEntry, forceEntry: true, preserveAnchor });
  }, maxDelay + FILTER_EXIT_MS + FILTER_EXIT_PAD_MS);
}

function columnWidth(width, n, gap) {
  return Math.max(1, Math.floor((width - gap * (n - 1)) / n));
}

function layoutMetrics() {
  const m = $('#masonry');
  const width = Math.max(1, m.clientWidth || $('#main').clientWidth || 1);
  const cfg = densityConfig();
  const n = colCount(width);
  const itemWidth = columnWidth(width, n, cfg.gap);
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
/* 最近 8 张里宽卡过半时，没有单列卡来补，换三条规则（只看最近几张，后面接上新词条不会改动前面的位置）：
   - 列数是偶数就只从第 1、3、5 列起放。错开放会在两侧各剩一列，整页就只剩中间一条；
   - 某一列比宽卡的落点矮出 1.2 个卡宽（奇数列剩下的那一列），拿一张退回单列去填，否则那一列一路空到底；
   - 连着两张因为不平退回单列还是不平（两列来回差半张卡），第三张放宽到 1 个卡宽，空一小块换后面都能并上。 */
const SPAN_CROWD_WINDOW = 8;
const SPAN_LAG = 1.2;
const SPAN_STUCK_LIMIT = 2;
export const SPAN_MAX_DEFER = 3;

/* 社区绘集多图套图（B+C 方案）：
   - 桌面 ≥3 列（含紧凑密度）下，≥4 张的套图升格为跨两列画报大卡（左大图 + 右侧 3 张副图，超量盖 +N）；
   - 2–3 张套图，或因空洞保护 / 窄屏 / 手机退回单列的套图，在封面正下方附迷你副图条（桌面标准/舒适 2–4 格，桌面紧凑与手机 2–3 格）；
   - 仅手机紧凑（三列图墙）收起副图条、不跨列，保留清晰叠图角标。 */
export const HUB_HERO_MIN_IMAGES = 4;
export const HUB_HERO_MIN_COLUMNS = 3;
const HUB_MULTI_STRIP_HEIGHT_DESKTOP = 53; // 46px 缩图 + 6px 上下内距 + 1px 顶线
const HUB_MULTI_STRIP_HEIGHT_COMPACT = 43; // 36px 缩图 + 6px 上下内距 + 1px 顶线
const HUB_MULTI_STRIP_HEIGHT_MOBILE = 45;  // 38px 缩图 + 6px 上下内距 + 1px 顶线

export function isCommunityHeroEligible(e, columns) {
  if (!e?.communityId || columns < HUB_HERO_MIN_COLUMNS || !hasEntryImage(e)) return false;
  if (densityConfig().mobile) return false;
  return entryImages(e).length >= HUB_HERO_MIN_IMAGES;
}

export function isCommunityHeroPlacement(e, span = 1) {
  if (!e?.communityId || span < 2 || !hasEntryImage(e)) return false;
  if (densityConfig().mobile) return false;
  return entryImages(e).length >= HUB_HERO_MIN_IMAGES;
}

export function estimateCommunityMultiStripHeight(e, span = 1, cfg = densityConfig()) {
  if (!e?.communityId || !hasEntryImage(e)) return 0;
  if (cfg.mobile && state.density === 'compact') return 0;
  if (entryImages(e).length <= 1) return 0;
  if (isCommunityHeroPlacement(e, span)) return 0;
  if (cfg.mobile) return HUB_MULTI_STRIP_HEIGHT_MOBILE;
  return state.density === 'compact' ? HUB_MULTI_STRIP_HEIGHT_COMPACT : HUB_MULTI_STRIP_HEIGHT_DESKTOP;
}

export function communityMultiThumbSlots(e, { hero = false, mobile = false, compact = false } = {}) {
  const images = entryImages(e);
  const total = images.length;
  if (total <= 1) return { items: [], overflow: 0, coverIndex: 0 };
  const coverIndex = clamp(Number(e?.coverIndex) || 0, 0, total - 1);
  if (hero) {
    // 跨两列画报卡左侧已是封面，右侧展示其余最多 3 张不重复副图；超出第 4 张时第 3 格盖 +N。
    const others = [];
    for (let i = 0; i < total; i++) {
      if (i !== coverIndex) others.push({ index: i, item: images[i] });
      if (others.length === 3) break;
    }
    return { items: others, overflow: Math.max(0, total - 1 - others.length), coverIndex };
  }
  // 方案 B 迷你副图条：桌面标准/舒适最多 4 格，桌面紧凑与手机 2–3 格；封面在展示窗外时把封面排到第 1 格。
  const cap = (mobile || compact) ? Math.min(3, total) : Math.min(4, total);
  const indices = [];
  if (coverIndex < cap) {
    for (let i = 0; i < cap; i++) indices.push(i);
  } else {
    indices.push(coverIndex);
    for (let i = 0; i < total && indices.length < cap; i++) {
      if (i !== coverIndex) indices.push(i);
    }
  }
  return {
    items: indices.map(index => ({ index, item: images[index] })),
    overflow: Math.max(0, total - indices.length),
    coverIndex,
  };
}

export function cardSpan(e, columns) {
  if (columns < CARD_SPAN_MIN_COLUMNS || !hasEntryImage(e)) return 1;
  if (isCommunityHeroEligible(e, columns) || canTile(e)) return 2;
  const iw = Number(e.imageWidth || e.width || e.thumbWidth);
  const ih = Number(e.imageHeight || e.height || e.thumbHeight);
  return iw > 0 && ih > 0 && iw / ih >= CARD_SPAN_MIN_ASPECT ? 2 : 1;
}

export function spanWidth(span, itemWidth, gap) {
  return span * itemWidth + (span - 1) * gap;
}

/* 挑 span 列宽的落点：顶部越低越好，同时罚高差（底下空洞），分数 = 顶部 + 高差，并列取左。
   step = 2 时只从第 1、3、5 列起放。 */
export function bestSpanColumn(colHeights, span, step = 1) {
  if (span <= 1) {
    const col = shortestIndex(colHeights);
    return { col, top: colHeights[col], gap: 0 };
  }
  let best = null;
  for (let c = 0; c + span <= colHeights.length; c += step) {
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

// 同一起始列里的卡按投放顺序从上到下且不重叠，跨列卡只登记一次。
// 保留 placement 本身的引用，实测改动 top / height 后索引读到的就是新坐标。
const columnsByLayout = new WeakMap();

function placementsInRange(rangeTop, rangeBottom) {
  const columns = columnsByLayout.get(state.placements);
  if (!columns) return state.placements;
  const visible = [];
  for (const column of columns) {
    let low = 0, high = column.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const p = column[mid];
      if (p.top + p.height < rangeTop) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < column.length && column[i].top <= rangeBottom; i++) visible.push(column[i]);
  }
  return visible.sort((a, b) => a.index - b.index);
}

/* 接上整本前分批估高，先不动屏幕上的卡和排位。输入或布局改变时放弃未用的估算，
   已有实测高度的旧卡仍走原来的尺寸判定。 */
export async function prepareBookSizes(list, signal, book = state.codex) {
  if (!(list?.length >= 1000) || state.favoritesView || state.siteSearchView) return null;
  const { cfg, n, itemWidth } = layoutMetrics();
  const codex = state.codex;
  const entries = cardEntries(list, book);
  const sdMode = state.sdMode;
  const styled = styleActive(codex);
  const sizeFor = cardSizer(cfg, itemWidth, n);
  const sizes = new Array(entries.length);
  await inBatches(entries, (entry, i) => {
    if (state.codex !== codex || state.sdMode !== sdMode || state.searchPlan?.hasActiveSearch) return;
    sizes[i] = sizeFor(entry, i, Math.min(cardSpan(entry, n), n));
  }, signal);
  return { cfg, n, itemWidth, sdMode, styled, sizes };
}

function cardSizer(cfg, itemWidth, columns) {
  // 估高缓存身份同时覆盖宽度、密度、复制模式、徽章与内容失效，不能只按同宽复用。
  return (entry, index, span, measured) => {
    const cardWidth = spanWidth(span, itemWidth, cfg.gap);
    const badgeHeight = masonryActions.favoriteBadgeHeight(entry);
    const body = estimateBodyMetrics(entry, cardWidth, cfg, badgeHeight);
    const stripHeight = estimateCommunityMultiStripHeight(entry, span, cfg);
    const retained = measured?.width === cardWidth && measured.bodyMetrics === body
      && (measured.span || 1) === span && (measured.stripHeight || 0) === stripHeight ? measured : null;
    const tiles = span > 1 || columns === 1 ? tileLayout(entry, cardWidth, cfg) : null;
    const imageHeight = tiles?.height ?? retained?.imageHeight ?? estimateImageHeight(entry, cardWidth, span, cfg);
    return {
      index,
      entry,
      span,
      col: 0, left: 0, top: 0, seq: 0,
      width: cardWidth,
      height: retained?.height ?? Math.ceil(imageHeight + stripHeight + body.height),
      imageHeight,
      stripHeight,
      tagsHeight: retained?.tagsHeight ?? body.tagsHeight,
      badgeHeight,
      bodyMetrics: body,
      ...(tiles && { tiles: tiles.boxes }),
      ...(retained?.core !== undefined && { core: retained.core }),   // 换过面的卡：标题和提示词合起来的高度
    };
  };
}

export function computeLayout({ previous, preserveColumns = false, keepPlaced = false, resizeInPlace = false, preparedSizes = null } = {}) {
  if (!resizeInPlace) stopColumnMotions();
  discardResizePreview();
  const { m, cfg, n, itemWidth } = layoutMetrics();
  // 排的是卡片：附属词条收在母条那张里，其余位置与结果列表一一对应
  const cards = cardEntries(state.list);
  const retainColumns = preserveColumns && state.colN === n && state.itemWidth === itemWidth;
  const replayOrder = resizeInPlace && state.colN === n && lastLayoutConfig === cfg
    && state.placementOrder.length === cards.length && state.placements.length === cards.length
    && state.placements.every(p => p.entry === cards[p.index]);
  const colHeights = Array.from({ length: n }, () => 0);
  const columns = Array.from({ length: n }, () => []);
  const placements = new Array(cards.length);
  const order = [];
  let hasSpans = false;
  let mayReorder = false;

  const sizeFor = cardSizer(cfg, itemWidth, n);
  const ready = keepPlaced && !retainColumns && preparedSizes?.cfg === cfg && preparedSizes.n === n
    && preparedSizes.itemWidth === itemWidth && preparedSizes.sdMode === state.sdMode
    && preparedSizes.styled === styleActive() && !state.favoritesView && !state.siteSearchView
    ? preparedSizes.sizes : null;

  const sized = replayOrder ? null : cards.map((entry, i) => {
    const measured = previous?.get(entry);
    const saved = ready?.[i];
    if (!measured && saved?.entry === entry && bodyMetricsCache.get(entry)?.value === saved.bodyMetrics) return saved;
    const wanted = Math.min(cardSpan(entry, n), n);
    // 同宽重排沿用上次的跨列数（含退回单列的横图），换了宽度再按规则重算。
    const span = retainColumns && measured && (measured.span || 1) <= wanted ? (measured.span || 1) : wanted;
    if (wanted > 1 || (measured?.seq ?? i) !== i) mayReorder = true;
    return sizeFor(entry, i, span, measured);
  });

  const place = (item, col) => {
    let top = 0;
    for (let k = col; k < col + item.span; k++) top = Math.max(top, colHeights[k]);
    // 大列表上避免为每张卡再做两次对象复制，也不能把上一轮的 placement 链挂进新布局。
    item.col = col;
    item.left = col * (itemWidth + cfg.gap);
    item.top = top;
    item.seq = order.length;
    placements[item.index] = item;
    columns[col].push(item);
    order.push(item.index);
    if (item.span > 1) hasSpans = true;
    for (let k = col; k < col + item.span; k++) colHeights[k] = top + item.height + cfg.gap;
  };

  if (replayOrder) {
    // 同列数拖动只改尺寸。按原先真正的落位顺序重放，横图等待补列和退回单列的决定也一起保留。
    for (const index of state.placementOrder) {
      const p = state.placements[index];
      place(sizeFor(p.entry, index, p.span, p), p.col);
    }
  } else if (retainColumns) {
    // 同宽重排沿用原列与原放置顺序，只换高度；原列放不下这张卡才重新挑。
    // 没有横图卡时放置顺序就是列表顺序，免排序（全站搜索可达数万条）。
    const rank = item => previous?.get(item.entry)?.seq ?? item.index;
    const ordered = mayReorder ? [...sized].sort((a, b) => rank(a) - rank(b) || a.index - b.index) : sized;
    for (const item of ordered) {
      const measured = previous?.get(item.entry);
      const kept = measured && (measured.span || 1) === item.span && measured.col + item.span <= n;
      place(item, kept ? measured.col : bestSpanColumn(colHeights, item.span).col);
    }
  } else {
    const tolerance = itemWidth * SPAN_LEVEL_TOLERANCE;
    const fallbackGap = itemWidth * SPAN_FALLBACK_GAP;
    const pending = [];
    let stuck = 0;   // 连着退回单列几张
    let step = 0;
    const flush = (force = false) => {
      while (pending.length) {
        const head = pending[0];
        const { span } = head.item;
        const crowded = sized.slice(Math.max(0, step - SPAN_CROWD_WINDOW + 1), step + 1).filter(item => item.span > 1).length > SPAN_CROWD_WINDOW / 2;
        const spot = bestSpanColumn(colHeights, span, crowded && n % span === 0 ? span : 1);
        const expired = force || step - head.item.index >= SPAN_MAX_DEFER;
        const lagging = crowded && spot.top - colHeights[shortestIndex(colHeights)] > itemWidth * SPAN_LAG;
        if ((lagging || spot.gap > tolerance) && !expired) return;
        pending.shift();
        const uneven = spot.gap > (crowded && stuck >= SPAN_STUCK_LIMIT ? itemWidth : fallbackGap);
        stuck = uneven ? stuck + 1 : 0;
        if (uneven || lagging) {
          const narrow = sizeFor(head.item.entry, head.item.index, 1, previous?.get(head.item.entry));
          place(narrow, shortestIndex(colHeights));
        } else {
          place(head.item, spot.col);
        }
      }
    };
    // 后面接上新词条：开头没变的那一段留在原来的列，不按实测高度重新分列
    let placed = 0;
    if (keepPlaced && previous && state.colN === n && state.itemWidth === itemWidth) {
      while (previous.get(sized[placed]?.entry)?.index === placed) placed++;
      const was = item => previous.get(item.entry);
      for (const item of sized.slice(0, placed).sort((a, b) => was(a).seq - was(b).seq)) {
        const { span, col } = was(item);
        place(item.span === span ? item : sizeFor(item.entry, item.index, span, was(item)), col);
      }
    }
    for (const item of placed ? sized.slice(placed) : sized) {
      step = item.index;
      if (item.span > 1) pending.push({ item });
      else place(item, shortestIndex(colHeights));
      flush();
    }
    flush(true);
  }

  columnsByLayout.set(placements, columns);
  state.placements = placements;
  state.placementOrder = order;
  state.layoutGap = cfg.gap;
  state.layoutSpans = hasSpans;
  state.colN = n;
  state.itemWidth = itemWidth;
  lastLayoutConfig = cfg;
  const totalHeight = placements.length ? Math.max(...colHeights) - cfg.gap : 0;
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

export function estimateImageHeight(e, width, span = 1, cfg = densityConfig()) {
  if (!hasEntryImage(e)) return 0;
  if (isCommunityHeroPlacement(e, span)) {
    return Math.round(clamp(width * 0.56, 250, 345));
  }
  const iw = Number(e.imageWidth || e.width || e.thumbWidth);
  const ih = Number(e.imageHeight || e.height || e.thumbHeight);
  const ratio = iw > 0 && ih > 0 ? ih / iw : DEFAULT_IMAGE_RATIO;
  const minRatio = span > 1 ? SPAN_IMAGE_MIN_RATIO : 0.55;
  return Math.round(Math.min(width * clamp(ratio, minRatio, cfg.imageMaxRatio || 1.9), cfg.imageMaxHeight || Infinity));
}

/* 全表排位会给每个结果估高，同一条目的宽度和展示设置未变时复用计算结果。
   返回的对象由调用方只读；本地编辑改词条后要调 invalidateBodyMetrics。 */
const bodyMetricsCache = new WeakMap();
let virtualImageBody = null;

function cardTitleOf(entry) {
  const artistTitle = !state.favoritesView && !state.siteSearchView
    && supportsArtistStyles(state.codex) && styleActive(state.codex) && entry.styleArtistTitle;
  return artistTitle || entry.title;
}

export function invalidateBodyMetrics(e) {
  return e && typeof e === 'object' ? bodyMetricsCache.delete(e) : false;
}

function shortCommunityModel(model) {
  const text = String(model || '').trim();
  if (!text) return '';
  return text.replace(/^(?:NovelAI|NAI)\s+/i, '').replace(/^v(?=\d)/, 'V');
}

function estimateCommunityBodyMetrics(e, width, cfg, { badgeHeight, title, hideTags }) {
  const compact = state.density === 'compact';
  const comfort = state.density === 'comfort';
  const padX = cfg.mobile ? (compact ? 8 : 9) : (compact ? 9 : comfort ? 13 : 11);
  const mobileCompact = cfg.mobile && compact;
  const padY = (cfg.mobile ? (compact ? 6 : 9) : (compact ? 8 : comfort ? 12 : 11)) + 5;
  const contentWidth = Math.max(100, width - padX * 2);
  const titleCharWidth = compact ? 12 : comfort ? 13.8 : 13;
  const maxTitleLines = compact ? 1 : 2;
  const titleLineHeight = mobileCompact ? 15.6 : compact ? 16.5 : comfort ? 19.5 : 18;
  const titleLines = clamp(Math.ceil(textUnits(title) / Math.max(8, Math.floor(contentWidth / titleCharWidth))), 1, maxTitleLines);
  const titleHeight = titleLines * titleLineHeight;
  const promptText = entryPromptText(e).trim();
  const hasTags = !hideTags && Boolean(promptText);
  const tagsHeight = !hasTags ? 0 : (comfort || compact
    ? (estimateTagLines(promptText, contentWidth, cfg) > 1 ? 34 : 17)
    : 16);
  const titleGap = tagsHeight ? 3 : 0;
  const sourceHeight = (e.refEntry ? 26 : 0) + communityLinksHeight(e);
  const hasAuthor = Boolean(e.author && communityAuthorKey(e));
  const hasLikes = e.communityFeatures?.likes === true;
  // 与 community-detail.css 的底栏网格同步。底栏最后 5px 已计入 padY，点赞区向上延伸的 5px 不占行高。
  const footGap = hasAuthor || hasLikes || e.workStats || badgeHeight ? (mobileCompact ? 5 : compact ? 7 : 8) : 0;
  const stacked = e.workStats && width - padX * 2 - 2 < 224;
  const footRowHeight = stacked ? (mobileCompact ? 34 : 38) : hasLikes ? 34 : (hasAuthor || e.workStats ? 24 : 0);
  return {
    height: Math.ceil(padY + titleHeight + titleGap + tagsHeight + sourceHeight + footGap + footRowHeight + badgeHeight),
    tagsHeight,
  };
}

export function estimateBodyMetrics(e, width, cfg = densityConfig(), badgeHeight = masonryActions.favoriteBadgeHeight(e)) {
  // 搜索和收藏可能命中数万条。手机紧凑普通图卡只留一行标题和固定底栏，各卡的图片高度仍独立算。
  const fixed = (state.siteSearchView || state.favoritesView) && cfg.mobile && cfg.hideImageTags && cfg.maxTitleLines === 1
    && !badgeHeight && !e.communityId && hasEntryImage(e);
  if (fixed && virtualImageBody?.config === cfg && virtualImageBody.sdMode === state.sdMode) return virtualImageBody.value;
  const title = cardTitleOf(e);
  const hideImageTags = e.communityId
    ? state.density === 'compact' && !currentPromptHighlightTerms().length
    : cfg.hideImageTags;
  const hideTags = (hideImageTags && hasEntryImage(e)) || masonryActions.leanCard(e);
  const cached = bodyMetricsCache.get(e);
  if (cached && cached.width === width && cached.config === cfg && cached.badgeHeight === badgeHeight
    && cached.sdMode === state.sdMode && cached.title === title && cached.hideTags === hideTags) return cached.value;
  if (e.communityId) {
    const value = estimateCommunityBodyMetrics(e, width, cfg, { badgeHeight, title, hideTags });
    bodyMetricsCache.set(e, { width, config: cfg, badgeHeight, sdMode: state.sdMode, title, hideTags, value });
    return value;
  }
  const contentWidth = Math.max(120, width - cfg.bodyPadX * 2);
  const titleWidth = cfg.mobile ? Math.max(1, width - 2 - cfg.bodyPadX * 2 - (cfg.titleActionWidth || 26)) : contentWidth;
  const titleLines = clamp(Math.ceil(textUnits(title) / Math.max(8, Math.floor(titleWidth / cfg.titleCharWidth))), 1, cfg.maxTitleLines || 2);
  const titleHeight = Math.max(cfg.mobile ? (cfg.titleMinHeight || 20) : 0, titleLines * cfg.titleLineHeight);
  const tagsHeight = hideTags ? 0
    : clamp(estimateTagLines(entryPromptText(e), contentWidth, cfg) * cfg.tagLineHeight + cfg.tagPaddingY, cfg.minTagHeight, cfg.maxTagHeight);
  const titleGap = tagsHeight ? cfg.titleGap : 0;
  const footGap = cfg.footGap;
  const footHeight = cfg.mobile ? cfg.footHeight : (e.negative ? cfg.footHeightNegative : cfg.footHeight);
  const value = {
    height: Math.ceil(cfg.bodyPadTop + titleHeight + titleGap + tagsHeight + footGap + footHeight + badgeHeight + cfg.bodyPadBottom),
    tagsHeight,
  };
  if (fixed) virtualImageBody = { config: cfg, sdMode: state.sdMode, value: Object.freeze(value) };
  else bodyMetricsCache.set(e, { width, config: cfg, badgeHeight, sdMode: state.sdMode, title, hideTags, value });
  return value;
}

export function estimateTagLines(text, width, cfg = densityConfig()) {
  const perLine = Math.max(18, Math.floor(width / cfg.tagCharWidth));
  const prompt = String(text || '');
  if (!prompt.includes('\n')) return clamp(Math.ceil(textUnits(prompt) / perLine), 1, cfg.maxTagLines);
  let lines = 0;
  for (const line of prompt.split(/\n+/)) {
    lines += Math.max(1, Math.ceil(textUnits(line) / perLine));
    if (lines >= cfg.maxTagLines) return cfg.maxTagLines;
  }
  return clamp(lines, 1, cfg.maxTagLines);
}

export function textUnits(text) {
  const value = String(text || '');
  // 常见英文 tag 的字重就是字符串长度。含汉字或代理对时再逐码点计算。
  if (!/[\u4e00-\u9fff\ud800-\udbff]/.test(value)) return value.length;
  let units = 0;
  for (const ch of value) {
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
  // 标准两列的一屏本来就不多，压低并发反而可能推迟最后一排。
  limitWhileScrolling: () => state.colN === 3 && lastLayoutConfig?.mobile && state.density === 'compact',
  canPrefetch: (distance, band) => {
    if (typeof document !== 'undefined' && document.readyState !== 'complete') return false;
    // 分批搜索时列表还会改排。先把带宽留给未到的书与屏内图，避免反复预取下一批就换掉的卡。
    // 滚进屏内的任务不走这个判断，最后一本成功或失败后都由下一轮布局恢复预取。
    if (state.codex?._siteSearchPendingSources) return false;
    // 整本还在路上时预留接近一屏，翻一页能接上，不把整个虚拟缓冲区的图都下完。
    if (state.codex?._head?.status !== 'loading') return true;
    return distance <= (band.bottom - band.top) * 0.85;
  },
});
if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.readyState !== 'complete') {
  window.addEventListener('load', () => cardImageQueue.pump(), { once: true });
}

let relayoutTimer = 0;
let relayoutAnimTimer = 0;
let relayoutQueuedAnimate = false;
let relayoutAnimating = false;
let lastLayoutConfig = null;
const lastViewportByLayout = new WeakMap();
let resizeFrame = 0;
let resizePreview = null;
const columnMotions = new Map();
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
  for (const node of state.nodes.values()) {
    const entry = node._words || node._entry;
    if (!entry?.characterPrompts?.length) continue;
    renderHighlightedText(node.querySelector('.card-tags'), entryPromptText(entry), highlightTerms);
  }
  relayoutVisible();
  restoreMasonryAnchor(anchor);
}

export function updateVirtualCards(force = false, firstScreen = false, deferBuffer = false, retained = null) {
  const m = $('#masonry');
  if (!m || !state.placements.length) {
    state.rendered = 0;
    detachCardDblclickHint();
    updateReadingSpy();   // 无内容时收起目录浏览指示条
    return;
  }

  const view = masonryViewport(m);
  const width = window.innerWidth;
  const cfg = densityConfig(width);
  const scrollY = window.scrollY;
  const previous = lastViewportByLayout.get(state.placements);
  const viewport = { width, scrollY, rawTop: view.rawTop, height: view.viewportHeight };
  lastViewportByLayout.set(state.placements, viewport);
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
  // 手机回顶重建只同步挂载进场带，屏外预建分给后续帧。三列快滑时错开
  // 下方同排的建卡开销。可见、即将进场、重排和深链定位永不等待预算。
  const compactScroll = state.colN === 3 && cfg.hideImageTags && previous && previous.scrollY !== scrollY;
  let bufferBudget = !cfg.mobile || resizePreview || relayoutAnimating ? Infinity
    : firstScreen ? 0 : force ? Infinity : compactScroll ? 1 : state.colN;
  // 后台刷新可能从几张卡突然变成几千张。首轮只建可见带，屏外按行补齐；
  // 其间用户滚动、改宽度或换列表，仍按新视口优先，旧布局的预算不沿用。
  const filling = !resizePreview && !relayoutAnimating && (deferBuffer
    || (!force && previous?.filling && previous.scrollY === scrollY && previous.width === width));
  if (filling) bufferBudget = deferBuffer ? 0 : Math.min(3, state.colN);
  // 首次收到大量收藏时逐排出现；有阅读位置时不能让锚点卡片等待下一帧。
  let mountBudget = filling && !view.visibleTop && state.list.length >= 100 ? Math.max(4, state.colN) : Infinity;
  let pendingBuffer = false;
  const suppressThisBatch = suppressNextInitialEntryBatch;
  const next = new Set();
  const calibrations = [];
  const additions = [];
  let insertions, anchored = 0;

  const candidates = placementsInRange(rangeTop, rangeBottom);
  for (const placement of candidates) {
    if (placement.top + placement.height < rangeTop || placement.top > rangeBottom) continue;
    let node = state.nodes.get(placement.index);
    const outside = filling ? placement.top >= view.visibleBottom || placement.top + placement.height <= view.visibleTop
      : placement.top > entryBottom;
    if (!node && ((outside && bufferBudget-- <= 0) || mountBudget-- <= 0)) {
      pendingBuffer = true;
      continue;
    }
    next.add(placement.index);
    // 短列靠后的卡可能比长列前面的卡更早进入视口。补建时只插入新卡，
    // 不挪动已挂载的按钮，键盘顺序与读屏顺序保持按词条排列。
    if (node && anchored < additions.length) {
      anchored = additions.length;
      (insertions ??= []).push({ end: anchored, before: node });
    }
    if (!node) {
      node = makeCard(placement);
      node.dataset.entryPending = '1';
      state.nodes.set(placement.index, node);
      additions.push(node);
      // 新节点还没有尺寸过渡，首次测高须在这一帧完成，不能留到重排收尾。
      if ((force && !filling) || resizePreview || !observeCompactBody(node, placement, cfg)) calibrations.push({ node, placement });
    } else if (force) {
      updateCardPosition(node, placement);
      syncCardGroup(node, placement);
      const old = retained?.get(placement.entry);
      const measured = old && old.width === placement.width && old.bodyMetrics === placement.bodyMetrics
        && !placement.badgeHeight && !placement.entry.communityId && old.span === placement.span;
      if (!relayoutAnimating && !measured) calibrations.push({ node, placement });
    }
    if (node._imageJob) {
      node._imageJob.placement = placement;
      node._imageJob.retier(mainImageWidth(placement));
      applyCardImageLoadPolicy(node, placement);
    }
    if (node._pipJob) node._pipJob.placement = placement;
    for (const job of node._tileJobs || []) job.placement = placement;
    const nearViewport = placement.top + placement.height >= entryTop && placement.top <= entryBottom;
    if (node.dataset.entryPending === '1' && nearViewport) {
      delete node.dataset.entryPending;
      if (suppressThisBatch) {
        state.seenAnimated.add(`${state.codex.id}:${placement.entry.id}`);
        settleCardEntry(node, { immediate: true });
      } else {
        maybeAnimateCardEntry(node, placement, scrollY);
      }
    }
  }
  if (suppressThisBatch && next.size) suppressNextInitialEntryBatch = false;

  // 先在文档外把整批卡片建好。下一张卡读取宽度/动效偏好时不会强制结算前一张。
  let added = 0;
  if (insertions) for (const { end, before } of insertions) {
    while (added < end) m.insertBefore(additions[added++], before);
  }
  while (added < additions.length) m.appendChild(additions[added++]);
  /* 新卡先全部入 DOM，再统一写开标签高度、统一读取真实尺寸。这样一批卡
     只触发一次布局结算，后续位置修正也只需按列累计一次。 */
  // 拖动中新挂载的卡也先用已有位置，停稳时统一量，避免边滚边拖时把估高回写整本书。
  if (resizePreview && calibrations.length) resizePreview.needsMeasurement = true;
  const layoutChanged = !resizePreview && calibrations.length && calibrateCardHeights(calibrations, cfg);

  for (const [index, node] of state.nodes) {
    if (next.has(index)) continue;
    if (force && relayoutAnimating) {
      const placement = state.placements[index];
      if (placement) updateCardPosition(node, placement);
      continue;
    }
    cleanupCard(node);
    node.remove();
    state.nodes.delete(index);
  }
  // 可见带移动或卡片进出范围后，按新位置重新分配图片名额
  cardImageQueue.pump();
  state.rendered = next.size;
  if (resizePreview) paintResizePreview(true);
  // 批量校准可能让缓冲区边缘的 placement 进出范围；下一帧按新位置收敛虚拟节点。
  if (filling && pendingBuffer) viewport.filling = true;
  if (layoutChanged || pendingBuffer) scheduleVirtualUpdate();
  syncCardDblclickHint(cfg);
  updateReadingSpy(view);   // 借用这一帧已读的瀑布流位置，写完卡片不再强制布局
}

const compactWorkCount = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const narrowWorkCount = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 0 });
const tinyWorkCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 });

function paintWorkStats(row, stats) {
  for (const key of ['views', 'copies']) {
    const count = stats[key];
    const label = (key === 'views' ? (uiText('查看') + ' ') : (uiText('提示词复制') + ' ')) + count.toLocaleString('zh-CN') + (' ' + uiText('次'));
    const item = row.querySelector('[data-work-count="' + key + '"]');
    item.title = label;
    item.setAttribute('aria-label', label);
    const number = item.lastElementChild;
    number.textContent = compactWorkCount.format(count);
    if (count >= 100000) number.dataset.short = narrowWorkCount.format(count);
    else delete number.dataset.short;
    if (count >= 1000) number.dataset.tiny = tinyWorkCount.format(count);
    else delete number.dataset.tiny;
  }
}

// 只更新虚拟窗口中已挂载的数字，屏外作品从最新词条建卡。
if (typeof document !== 'undefined') {
  document.addEventListener('community:updated', ({ detail }) => {
    if (!detail?.updatedStats?.size) return;
    for (const node of state.nodes.values()) {
      const stats = detail.updatedStats.get(node._entry?.communityId);
      if (!stats) continue;
      const row = node.querySelector('.hub-work-stats');
      if (row) paintWorkStats(row, stats);
    }
  });
}

/* 每张词不同的图包翻到后面某张时，卡片显示和复制的那份词；首图和其它词条用词条本身，返回 undefined。 */
function shotWords(e, shot) {
  if (!shot || !e.perImagePrompts) return undefined;
  const { tags, negative, characterPrompts } = masonryActions.imagePrompts(e, shot);
  return {
    ...e, tags, negative, characterPrompts,
    title: `${e.title} · ${uiMsg('第 {0} 张', shot + 1)}`, relayKey: `${relayKeyFor(e)}:image:${shot + 1}`,
  };
}

/* 卡片上跟着词条走的内容分两段画，中间共创卡要改结构。附属组的卡换面时重画这两段，节点不换。 */
export function paintCardText(node, e, group) {
  renderHighlightedText(node.querySelector('.card-title'), faceTitle(e, group), currentHighlightTerms());
  node._words = shotWords(e, node._shot);
  renderHighlightedText(node.querySelector('.card-tags'), entryPromptText(node._words || e), currentPromptHighlightTerms());
  // 单画师各层（原型）的底行写 post 与辨识度；其它视图里单画师卡的路径改成和侧栏一致的画风路径
  node.querySelector('.card-path').textContent = styleCardLine(e) || stylePathText(e) || e.path.join(' › ');
}

export function paintCardState(node, e, group) {
  const hiddenMatch = hiddenSearchMatch(node._words || e, currentHighlightTerms());
  const hiddenMatchChip = node.querySelector('.search-match-chip');
  if (hiddenMatchChip) {
    hiddenMatchChip.hidden = !hiddenMatch;
    hiddenMatchChip.textContent = hiddenMatch ? uiMsg('命中：{0}', hiddenMatch.label) : '';
    hiddenMatchChip.title = hiddenMatch ? hiddenMatch.excerpt : '';
  }
  const members = group?.members || [e];
  node.querySelector('.badge-new').hidden = !members.some(item => item.isNew);
  const featured = members.some(item => isFeaturedEntry(item, state.codex));
  const featuredBadge = node.querySelector('.badge-featured');
  if (featuredBadge) featuredBadge.hidden = !featured;
  node.classList.toggle('is-featured', featured);   // 卡片描边流光（styles.css），节点回收时跟着摘掉

  const hasImage = hasEntryImage(e);
  const charPrompts = Array.isArray(e.characterPrompts) ? e.characterPrompts : [];
  const imageCount = entryImages(e).length;
  const charTitle = charPrompts.length
    ? uiMsg('含 {0} 组角色词：{1}', charPrompts.length, charPrompts.map(item => item.label).join(' / '))
    : '';
  const charBadge = node.querySelector('.badge-char');
  if (charBadge) {
    const hasImageRoles = e.communityId && e.images?.some(image => image.characterPrompts?.length);
    charBadge.hidden = !(hasImage && (charPrompts.length || hasImageRoles));
    if (e.communityId) charBadge.textContent = uiText('角色词');
    charBadge.title = charTitle;
  }
  const charChip = node.querySelector('.badge-char-chip');
  if (charChip) {
    charChip.hidden = hasImage || !charPrompts.length;
    charChip.title = charTitle;
  }
  const countBadge = node.querySelector('.badge-count');
  if (countBadge) {
    countBadge.hidden = imageCount <= 1 || shotCount(e) > 1;   // 并排或角上小图已经说明有几张
    const count = countBadge.querySelector('.badge-count-n');
    if (count) {
      count.textContent = e.communityId
        ? uiMsg('{0} 图', imageCount)
        : String(imageCount);
    }
    if (e.communityId && imageCount > 1) {
      countBadge.title = uiMsg('{0} 张{1}', imageCount, e.perImagePrompts ? uiText('套图（每张带独立提示词）') : uiText('套图'));
    }
  }
  const negChip = node.querySelector('.badge-neg-chip');
  if (negChip) negChip.hidden = hasImage || !(e.negative && String(e.negative).trim());
  const negBtn = node.querySelector('.copy-negative');
  if (negBtn) negBtn.hidden = !e.negative;
  // 能带上服装的卡，「全部」的位置让给「带服装」
  const allBtn = node.querySelector('.copy-all');
  if (allBtn) allBtn.hidden = (!e.negative && !charPrompts.length) || Boolean(group?.parts.length);

  setFavoriteButtonState(node.querySelector('.fav-btn'), isFav(e));
  const detailBtn = node.querySelector('.card-detail-btn');
  if (detailBtn) detailBtn.setAttribute('aria-label', uiText('查看详情：') + faceTitle(e, group));
  syncCopyHint(node, e);
}

const faceTitle = (e, group) => (group && e !== group.anchor ? memberTitle(e, group) : cardTitleOf(e));

/* ---------------- 附属词条：一张卡几面 ---------------- */

/* 角上小图和换面在 card-links.js，按需取：还没到时卡片照常显示，到了再补上。 */
function syncLinks(node) {
  const ui = linkUi();
  if (ui) ui.syncCard(node);
  else void loadLinkUi().then(ready => { if (node.isConnected) ready?.syncCard(node); });
}

/* 角上该有小图，或者还留着旧的 */
const wantsPip = (node, placement) => placement.entry.images?.length > 1
  && ((!placement.tiles && shotCount(placement.entry) > 1) || Boolean(node._shot || node.querySelector('.card-pip,.card-chip')));

/* 屏蔽、补书、改密度之后：组里的成员可能变了，正翻着的那面可能没了，小图大小也要跟着列宽走。 */
function syncCardGroup(node, placement) {
  const group = entryGroup(placement.entry);
  if (!group && !node._group) {
    if (wantsPip(node, placement)) syncLinks(node);
    return;
  }
  node._group = group;
  paintCardState(node, node._entry, group);
  syncLinks(node);
}

/** 词条在哪张卡上（state.placements 的下标，不在墙上为 -1）。附属词条收在卡里时，先把卡翻到它那一面。 */
export function locateCard(entry) {
  const index = cardIndexOf(entry);
  const anchor = state.placements[index]?.entry;
  const face = anchor && entryGroup(anchor)?.members.find(item => item.id === entry.id);
  if (face) {
    setCardFace(anchor, face);
    const node = state.nodes.get(index);
    if (node) syncLinks(node);
  }
  return index;
}

export function makeCard(placement) {
  const group = entryGroup(placement.entry);
  const e = cardFace(placement.entry, group);
  const node = $('#cardTpl').content.firstElementChild.cloneNode(true);
  node._entry = e;
  node._group = group;
  node._shot = placement.tiles ? 0 : shotOf(e);
  node.dataset.index = String(placement.index);
  const currentEntry = () => node._entry || e;
  updateCardPosition(node, placement);

  paintCardText(node, e, group);
  if (e.communityId) {
    node.classList.add('hub-card');
    node.classList.toggle('hub-is-pick', Boolean(e.featured));
    const body = node.querySelector('.card-body');
    const wrap = node.querySelector('.card-img-wrap');
    const foot = node.querySelector('.card-foot');
    const path = node.querySelector('.card-path');
    const matchChip = node.querySelector('.search-match-chip');
    const hasImg = hasEntryImage(e);
    const hubImages = hasImg ? entryImages(e) : [];
    const hasVerifiedParams = Boolean(e.images?.some(im => im.params?.verified));
    const hasRoles = Boolean((Array.isArray(e.characterPrompts) && e.characterPrompts.length)
      || e.images?.some(im => im.characterPrompts?.length));
    const modelLabel = shortCommunityModel(e.model);
    const categoryLabel = uiText(e.path?.at(-1) || '');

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
      if (hasVerifiedParams) specItems.push({ text: uiText('✦ 参数'), kind: 'param' });
      if (hasRoles) specItems.push({ text: uiText('角色词'), kind: 'role' });
      if (hubImages.length > 1 && e.perImagePrompts) specItems.push({ text: uiText('逐图词'), kind: 'perimg' });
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
      if (hubImages.length > 1) {
        node.classList.add('hub-has-multi');
        const stage = document.createElement('div');
        stage.className = 'hub-media-stage';
        wrap.before(stage);
        stage.append(wrap);
        const strip = document.createElement('div');
        strip.className = 'hub-multi-thumbs';
        strip.setAttribute('role', 'group');
        strip.setAttribute('aria-label', uiText('套图预览'));
        stage.append(strip);
        stage.addEventListener('mouseleave', () => restoreCommunityMultiPreview(node));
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
      badge.textContent = uiText('✦ 精选');
      badges.prepend(badge);
    }

    const tagsEl = node.querySelector('.card-tags');
    if (tagsEl && !entryPromptText(e).trim()) tagsEl.hidden = true;
    if (matchChip) foot.before(matchChip);

    if (e.refEntry) {
      const source = document.createElement('button');
      source.type = 'button';
      source.className = 'hub-source-ribbon';
      source.textContent = uiText('↩ 法典返图');
      source.disabled = true;
      foot.before(source);
      document.dispatchEvent(new CustomEvent('community:card-source', { detail: { node: source, refEntry: e.refEntry, item: e } }));
    }

    paintCommunityLinks(foot, e);
    const like = createCommunityLikeButton(e, 'hub-card-like');
    const authorKey = communityAuthorKey(e);
    if (e.author && authorKey) {
      const author = document.createElement('button');
      author.type = 'button';
      author.className = 'hub-byline';
      author.dataset.hubFilter = 'author';
      author.dataset.value = authorKey;
      author.title = e.author + (e.authorUid ? (' ' + uiText('· 查看该作者其他作品')) : (' ' + uiText('· 查看同署名历史作品')));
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
      if (e.authorUid && isDefaultDisplayName(e.author, e.authorUid)) {
        name.dataset.shortUid = '#' + e.authorUid;
        author.setAttribute('aria-label', author.title);
      }
      author.append(name);
      foot.append(author);
    } else if (like || e.workStats) {
      const anon = document.createElement('span');
      anon.className = 'hub-byline is-anon';
      const name = document.createElement('span');
      name.className = 'hub-byline-name';
      name.textContent = uiText('匿名投稿');
      anon.append(name);
      foot.append(anon);
    }
    if (e.workStats) {
      const stats = document.createElement('span');
      stats.className = 'hub-work-stats';
      stats.innerHTML = '<span role="img" data-work-count="views">' + atlasIcon('eye') + '<span></span></span>'
        + '<span role="img" data-work-count="copies">' + atlasIcon('copy') + '<span></span></span>';
      paintWorkStats(stats, e.workStats);
      foot.append(stats);
    }
    if (like) foot.append(like);
  }
  paintCardState(node, e, group);
  const hasImage = hasEntryImage(e);

  const negBtn = node.querySelector('.copy-negative');
  if (negBtn) {
    negBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const cur = node._words || currentEntry();
      copyText(cur.negative, uiMsg('已复制负面：{0}', cur.title), node, {
        entry: cur,
        fragment: { text: cur.negative, channel: 'negative', scope: 'negative' },
        sampleLabel: '已复制负面',
      });
    };
  }
  const allBtn = node.querySelector('.copy-all');
  if (allBtn) {
    allBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const cur = node._words || currentEntry();
      copyText(combinedPrompt(cur), uiMsg('已复制{0}：{1}', combinedPromptLabel(cur), cur.title), node, { entry: cur });
    };
  }

  const fav = node.querySelector('.fav-btn');
  fav.onclick = ev => { ev.stopPropagation(); cancelPendingCardCopy(node); masonryActions.toggleFav(currentEntry(), fav); };

  const reportBtn = node.querySelector('.report-card-btn');
  const hideBtn = node.querySelector('.hide-card-btn');
  if (hideBtn && artistOf(e)) hideBtn.setAttribute('aria-label', uiText('不想看，隐藏这位画师'));
  if (hideBtn) hideBtn.onclick = ev => {
    ev.stopPropagation();
    cancelPendingCardCopy(node);
    // 保存成功后的订阅刷新负责退场；错误时保留原卡，来源也不会被迟到回调改写。
    masonryActions.hideCard(node._group?.anchor || currentEntry());
  };
  if (reportBtn) {
    reportBtn.onclick = ev => {
      ev.stopPropagation();
      cancelPendingCardCopy(node);
      const imageError = Boolean(node.querySelector('.card-img-wrap')?.classList.contains('is-error'));
      masonryActions.reportEntry(currentEntry(), {
        source: 'card',
        imageIndex: currentEntry().communityId ? currentEntry().coverIndex || 0 : node._shot,
        imageError,
        defaultType: imageError ? 'image_error' : 'card_content',
        trigger: reportBtn,
      });
    };
  }

  if (hasImage) {
    setupImage(node, placement);
    if (node.classList.contains('hub-has-multi')) syncCommunityMultiCard(node, placement);
    if (group || wantsPip(node, placement)) syncLinks(node);
  } else {
    node.classList.add('no-img');
  }

  const openDetail = (explicitIndex = null) => {
    cancelPendingCardCopy(node);
    const cur = currentEntry();
    const img = hasImage ? node.querySelector('.card-img') : null;
    const fallbackIndex = cur.communityId
      ? (Number.isInteger(node._hubPreviewIndex) ? node._hubPreviewIndex : (cur.coverIndex || 0))
      : node._shot;
    const targetIndex = Number.isInteger(explicitIndex) ? explicitIndex : fallbackIndex;
    masonryActions.openLightbox(cur, targetIndex, img, { allowEmpty: true });
  };
  node._openDetailAt = openDetail;
  const detailBtn = node.querySelector('.card-detail-btn');
  if (detailBtn) {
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
    // 数据、分隔处和点赞旁的空白都不打开灯箱。作者按钮继续冒泡给绘集筛选。
    if (ev?.target?.closest?.('[data-hub-filter], .hub-card .card-foot, .hub-source-ribbon, .hub-card-links, .hub-multi-thumbs')) return;
    if (cardClickOpensDetail(cur)) {
      cancelPendingCardCopy();
      openDetail(tileIndexOf(ev));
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
    if (cardCanCopyNow(node, cur)) masonryActions.copyEntry(cur, node, node._words);
  };
  node.ondblclick = ev => {
    const cur = currentEntry();
    if (!cardCanDoubleClickOpen(node, cur, ev)) return;
    cancelPendingCardCopy();
    dismissCardDblclickHint();
    globalThis.window?.getSelection?.()?.removeAllRanges?.();
    openDetail(tileIndexOf(ev));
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
    hint.textContent = uiText(view ? '点击查看' : '点击复制');
    hint.classList.toggle('is-view', view);
  }
  const zoom = node.querySelector('.zoom-btn');
  if (zoom) zoom.title = uiText(view ? '放大查看' : '放大查看（也可双击卡片）');
}

export function refreshCopyHints() {
  for (const node of state.nodes.values()) {
    if (node._entry) syncCopyHint(node, node._entry);
  }
  syncCardDblclickHint();
}

function restoreCardTransform(node) {
  // --card-tilt 只给悬停的那张卡使用，空后备保留普通卡的平面位移。
  node.style.transform = 'translate3d(var(--card-x), calc(var(--card-y) + var(--entry-offset, 0px)), 0) var(--card-tilt,)';
}

function setCommunityMultiPreview(node, targetIndex, total, coverIndex, previewUrl) {
  const img = node.querySelector('.card-img');
  if (!img || !img.classList.contains('is-loaded') || !previewUrl) return;
  if (!node._hubCoverSrc) node._hubCoverSrc = img.getAttribute('src') || '';
  if (targetIndex === coverIndex) {
    restoreCommunityMultiPreview(node);
    return;
  }
  node._hubPreviewing = true;
  node._hubPreviewIndex = targetIndex;
  if (img.getAttribute('src') !== previewUrl) img.src = previewUrl;
  const count = node.querySelector('.badge-count-n');
  if (count) count.textContent = uiMsg('{0} / {1} 图', targetIndex + 1, total);
  node.querySelectorAll('.hub-multi-thumb').forEach(btn => {
    btn.classList.toggle('is-active', Number(btn.dataset.imgIndex) === targetIndex);
  });
}

function restoreCommunityMultiPreview(node) {
  const entry = node?._entry;
  const total = entry ? entryImages(entry).length : 0;
  const coverIndex = total > 0 ? clamp(Number(entry?.coverIndex) || 0, 0, total - 1) : 0;
  if (node._hubPreviewing && node._hubCoverSrc) {
    const img = node.querySelector('.card-img');
    if (img && img.getAttribute('src') !== node._hubCoverSrc) img.src = node._hubCoverSrc;
  }
  node._hubPreviewing = false;
  node._hubPreviewIndex = undefined;
  const count = node.querySelector('.badge-count-n');
  if (count && total > 1) count.textContent = uiMsg('{0} 图', total);
  node.querySelectorAll('.hub-multi-thumb').forEach(btn => {
    btn.classList.toggle('is-active', Number(btn.dataset.imgIndex) === coverIndex);
  });
}

function syncCommunityMultiCard(node, placement) {
  const entry = placement?.entry;
  const stage = node?.querySelector?.('.hub-media-stage');
  const strip = node?.querySelector?.('.hub-multi-thumbs');
  const wrap = node?.querySelector?.('.card-img-wrap');
  if (!entry || !stage || !strip || !wrap) return;
  const cfg = densityConfig();
  const isHero = isCommunityHeroPlacement(entry, placement.span);
  const compact = state.density === 'compact';
  const mobile = Boolean(cfg.mobile);
  const hideStrip = mobile && compact;
  node.classList.toggle('hub-is-hero', isHero);
  if (placement.imageHeight) {
    stage.style.height = isHero ? `${placement.imageHeight}px` : '';
    wrap.style.height = isHero ? '100%' : `${placement.imageHeight}px`;
  }
  strip.hidden = hideStrip && !isHero;
  const images = entryImages(entry);
  const total = images.length;
  const coverIndex = clamp(Number(entry.coverIndex) || 0, 0, Math.max(0, total - 1));
  const modeKey = `${isHero ? 'hero' : (hideStrip ? 'none' : (mobile ? 'mob' : (compact ? 'comp' : 'desk')))}:${total}:${coverIndex}`;
  if (node._hubMultiMode === modeKey) return;
  node._hubMultiMode = modeKey;
  restoreCommunityMultiPreview(node);
  if (hideStrip && !isHero) {
    strip.replaceChildren();
    return;
  }
  const { items, overflow } = communityMultiThumbSlots(entry, { hero: isHero, mobile, compact });
  strip.dataset.cols = String(items.length);
  const fragment = document.createDocumentFragment();
  items.forEach((slot, pos) => {
    const src = imageItemUrl('image', entry, slot.item);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hub-multi-thumb' + (!isHero && slot.index === coverIndex ? ' is-active' : '');
    btn.dataset.imgIndex = String(slot.index);
    btn.title = uiMsg('查看第 {0} / {1} 张', slot.index + 1, total);
    btn.setAttribute('aria-label', uiMsg('查看第 {0} 张（共 {1} 张）', slot.index + 1, total));
    if (src) {
      const thumbImg = document.createElement('img');
      thumbImg.loading = 'lazy';
      thumbImg.decoding = 'async';
      thumbImg.alt = '';
      thumbImg.src = src;
      btn.append(thumbImg);
    }
    if (pos === items.length - 1 && overflow > 0) {
      const more = document.createElement('span');
      more.className = 'hub-multi-more';
      more.setAttribute('aria-hidden', 'true');
      more.textContent = `+${overflow}`;
      btn.append(more);
    }
    btn.addEventListener('mouseenter', () => {
      if (isTouchPrimaryInput() || !src) return;
      setCommunityMultiPreview(node, slot.index, total, coverIndex, src);
    });
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      node._openDetailAt?.(slot.index);
    });
    fragment.append(btn);
  });
  strip.replaceChildren(fragment);
}

export function updateCardPosition(node, placement) {
  node._placement = placement;
  node.style.width = `${placement.width}px`;
  node.style.height = `${placement.height}px`;
  node.style.setProperty('--card-x', `${placement.left}px`);
  node.style.setProperty('--card-y', `${placement.top}px`);
  if (!node.style.getPropertyValue('--entry-offset')) node.style.setProperty('--entry-offset', '0px');
  restoreCardTransform(node);
  if (node.classList?.contains?.('hub-has-multi')) {
    syncCommunityMultiCard(node, placement);
  } else {
    const wrap = node.querySelector('.card-img-wrap');
    if (wrap && placement.imageHeight) wrap.style.height = `${placement.imageHeight}px`;
    if (wrap && (placement.tiles || node._tileJobs)) syncTiles(node, placement);
  }
  const tags = node.querySelector('.card-tags');
  if (tags) {
    const emptyHub = Boolean(placement.entry?.communityId && !entryPromptText(placement.entry).trim());
    tags.hidden = emptyHub || masonryActions.leanCard(placement.entry);
    tags.style.height = placement.entry?.communityId ? 'auto' : `${placement.tagsHeight}px`;
  }
}

/* ---------------- 两三张并排在一张卡里 ---------------- */

/** 主图在卡片上占的宽度：并排时只占一块，按它挑小图档。 */
const mainImageWidth = placement => placement.tiles?.[0].px ?? placement.width;

/** 点在并排的第几张上；不在后几张上返回 null，按卡片当前那张算。 */
function tileIndexOf(ev) {
  const tile = ev?.target?.closest?.('.card-tile');
  return tile?.dataset?.shot ? Number(tile.dataset.shot) : null;
}

/** 第 index 张图在卡片上的那个 <img>：并排时是它自己那块，否则就是主图。灯箱从这里飞出、飞回。 */
export function cardImageAt(img, index) {
  return img?.closest?.('.card-img-wrap')?.querySelector?.(`.card-tile[data-shot="${index}"] img`) || img;
}

/** 卡片上的次要图（并排的后几张、角上小图）：小图够用就用小图，取不到依次换缩略图和站内副本。
    排在同一屏主图后面下载；返回的任务在撤图时交给 cardImageQueue.cancel。 */
export function queueSideImage(img, e, width, placement) {
  const small = cardUrl(e, width);
  const urls = [...new Set([missingCardUrls.has(small) ? '' : small, thumbUrl(e), localAssetUrl('image', e)])].filter(Boolean);
  let at = 0;
  const job = {
    placement, minor: true, small: urls[0] === small,
    start: () => { img.src = urls[at]; },
    stop: () => img.removeAttribute('src'),
  };
  img.onload = () => {
    state.loadedImages.add(imageKey(e, urls[at]));
    if (urls[at] === small) loadedCardUrls.set(imageKey(e, e.image), small);
    img.classList.add('is-loaded');
    cardImageQueue.finish(job);
  };
  img.onerror = () => {
    if (urls[at] === small) missingCardUrls.add(small);
    if (++at < urls.length) img.src = urls[at];
    else cardImageQueue.finish(job);
  };
  cardImageQueue.request(job, { immediate: state.loadedImages.has(imageKey(e, urls[0])) });
  return job;
}

const placeTile = (el, box) => {
  for (const side of ['left', 'top', 'width', 'height']) el.style[side] = box ? `${box[side]}%` : '';
};

/* 主图还是原来那个 .card-img，只收到自己那块；后几张另加。改密度或窗口宽度后可能在并排和单张之间来回换。 */
function syncTiles(node, placement) {
  const { tiles, entry } = placement;
  const wrap = node.querySelector('.card-img-wrap');
  wrap.classList.toggle('is-tiled', Boolean(tiles));
  wrap.style.setProperty('--tile-rest', tiles ? `${100 - tiles[0].width}%` : '');
  placeTile(wrap.querySelector('.card-img'), tiles?.[0]);
  if (!tiles) {
    node._tileJobs.forEach(cardImageQueue.cancel);
    node._tileJobs = null;
    wrap.querySelectorAll('.card-tile').forEach(tile => tile.remove());
    return;
  }
  const jobs = node._tileJobs ||= [];
  tiles.slice(1).forEach((box, i) => {
    const shot = i + 1, view = imageView(entry, shot);
    let tile = wrap.querySelector(`.card-tile[data-shot="${shot}"]`);
    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'card-tile';
      tile.dataset.shot = String(shot);
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = !state.favoritesView;
      const open = wrap.querySelector('.zoom-btn').cloneNode(true);
      open.onclick = ev => {
        ev.stopPropagation();
        node._openDetailAt(shot);
      };
      tile.append(img, open);
      wrap.append(tile);
    }
    placeTile(tile, box);
    // 卡变宽后小图不够清晰就换缩略图；变窄不退回去
    if (jobs[i] && !(jobs[i].small && !cardUrl(view, box.px))) return;
    if (jobs[i]) cardImageQueue.cancel(jobs[i]);
    jobs[i] = queueSideImage(tile.firstElementChild, view, box.px, placement);
  });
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

export function maybeAnimateCardEntry(node, placement, scrollY) {
  if (prefersReducedMotion() || relayoutAnimating || !state.codex) return;
  /* 急滑门控：滚得比阈值快时直接落终态。快速掠过的卡还去演一遍显影，只会糊成一片拖影。
     换书落地时不看它：接力那一下 scrollTo(0) 会被采样成「瞬移」，整批首屏卡就丢了进场。 */
  if (!switchHold && isFlinging(scrollY)) return;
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
  node.style.setProperty('--entry-dur', `${wave.dur}ms`);
  node.style.setProperty('--entry-ease', wave.ease);
  const image = node.querySelector('.card-img');
  // 显影只在图片上播放。直接写在图片上，避免滚动时标题、标签和按钮一起重算样式。
  if (image) {
    image.style.setProperty('--entry-image-delay', `${imageDelay}ms`);
    image.style.setProperty('--entry-image-blur', `${imageBlur}px`);
    image.style.setProperty('--entry-image-dur', `${wave.imageDur}ms`);
  }
  if (html.classList.contains('intro-run')) {
    /* 开场只挑首排一列（移动）/ 最多三列（桌面）做真正的显影，其他卡片保持轻量的壳动画。
       placement.index 比 nth-child 稳定，虚拟列表重插时不会把滤镜错给屏外卡。 */
    const focusCount = introFocusCount();
    const imageRank = hasEntryImage(placement.entry)
      ? imageRankOf(placement, focusCount)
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

function imageRankOf(placement, limit = introFocusCount()) {
  let rank = 0;
  for (let i = 0; i < placement.index && rank < limit; i++) {
    if (hasEntryImage(state.placements[i].entry)) rank++;
  }
  return rank;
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
  for (const prop of ['--entry-x', '--entry-delay', '--entry-dur', '--entry-ease']) {
    node.style.removeProperty(prop);
  }
  const image = node.querySelector('.card-img');
  if (image) {
    for (const prop of ['--entry-image-delay', '--entry-image-blur', '--entry-image-dur']) image.style.removeProperty(prop);
    image.classList.remove('card-img-diffusion', 'intro-image-ready', 'switch-image-ready');
  }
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

function isFlinging(scrollY) {
  const now = performance.now();
  if (now - flingSampledAt < 16) return flingOn;
  flingSampledAt = now;
  const y = scrollY ?? window.scrollY;
  const dt = now - flingLastT;
  flingOn = dt > 0 && dt < 260 && Math.abs(y - flingLastY) / dt > FLING_PX_PER_MS;
  flingLastY = y;
  flingLastT = now;
  return flingOn;
}

// 手机紧凑图卡只有单行标题和底栏，图高已由 placement 指定，隐藏标签不必先展开测量。
// 滚动时在浏览器布局之后读取真实正文高度。首屏、变宽、无图卡、收藏夹徽章及共创仍走完整校准。
// 徽章会撑高正文，在观察器里改整列高度会反复触发更浅的布局观察器。
let compactObserver;
const compactBodies = new WeakMap();

function observeCompactBody(node, placement, cfg) {
  if (!cfg.mobile || !cfg.hideImageTags || !placement.imageHeight || placement.tagsHeight || placement.badgeHeight
      || placement.entry.communityId || typeof ResizeObserver === 'undefined') return false;
  const body = node.querySelector('.card-body');
  if (!body) return false;
  compactObserver ??= new ResizeObserver(records => {
    const changes = [];
    for (const { target, borderBoxSize } of records) {
      const pending = compactBodies.get(target);
      if (!pending) continue;
      const { node, placement } = pending;
      stopCompactMeasurement(node);
      if (state.placements[placement.index] !== placement || state.nodes.get(placement.index) !== node) continue;
      if (resizePreview) { resizePreview.needsMeasurement = true; continue; }
      const height = borderBoxSize?.[0]?.blockSize ?? layoutHeight(target);
      const nextHeight = Math.ceil(placement.imageHeight + height);
      if (height > 0 && Math.abs(nextHeight - placement.height) > 2) changes.push({ placement, nextHeight });
    }
    if (applyCardHeightChanges(changes)) scheduleVirtualUpdate();
  });
  node._measuredBody = body;
  compactBodies.set(body, { node, placement });
  compactObserver.observe(body, { box: 'border-box' });
  return true;
}

function stopCompactMeasurement(node) {
  if (!node._measuredBody) return;
  compactObserver.unobserve(node._measuredBody);
  compactBodies.delete(node._measuredBody);
  node._measuredBody = null;
}

export function calibrateCardHeight(node, placement) {
  calibrateCardHeights([{ node, placement }]);
}

function measureCardHeights(cards, cfg = densityConfig()) {
  const prepared = [];
  for (const card of cards || []) {
    if (!card?.node || !card?.placement) continue;
    prepared.push({
      ...card,
      tags: card.node.querySelector('.card-tags'),
      stage: card.node.querySelector('.hub-media-stage'),
      strip: card.node.querySelector('.hub-multi-thumbs'),
      wrap: card.node.querySelector('.card-img-wrap'),
      body: card.node.querySelector('.card-body'),
      row: card.placement.core === undefined ? null : card.node.querySelector('.card-title-row'),
    });
  }

  // 写阶段 1：先让整批标签恢复自然高度，中间不穿插任何尺寸读取。
  for (const card of prepared) {
    if (card.tags) card.tags.style.height = 'auto';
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
    } else if ((cfg.hideImageTags && hasEntryImage(entry)) || masonryActions.leanCard(entry)) {
      tagsHeight = 0;
    } else if (card.row) {
      tagsHeight = Math.max(0, card.placement.core - layoutHeight(card.row));   // 换过面的卡，总高保持原样
    } else if (card.tags) {
      tagsHeight = clamp(naturalTagsHeight, cfg.minTagHeight, cfg.maxTagHeight);
    }
    const isHero = Boolean(card.node.classList?.contains?.('hub-is-hero'));
    const imageHeight = isHero && card.stage
      ? targetLayoutHeight(card.stage)
      : (card.wrap && !card.wrap.hidden && getComputedStyle(card.wrap).display !== 'none'
        ? targetLayoutHeight(card.wrap)
        : 0);
    const stripHeight = !isHero && card.strip && !card.strip.hidden && getComputedStyle(card.strip).display !== 'none'
      ? layoutHeight(card.strip)
      : 0;
    const naturalBodyHeight = card.body ? layoutHeight(card.body) : 0;
    // body 是在 tags:auto 时读取的；扣掉自然标签盒、加回钳制后的盒高，
    // 即可保持旧版“先钳制标签再量 body”的结果，又不引入第二轮布局读取。
    const bodyHeight = card.tags
      ? Math.max(0, naturalBodyHeight - naturalTagsBoxHeight + tagsHeight)
      : naturalBodyHeight;
    return {
      ...card,
      naturalTagsHeight,
      tagsHeight,
      imageHeight,
      stripHeight,
      bodyHeight,
      measuredHeight: Math.ceil(imageHeight + stripHeight + bodyHeight),
    };
  });
}

/* 测高读布局高度，不读 getBoundingClientRect：悬停的卡带着倾斜和缩放（card-depth.js），外包框会大出几像素，
   超过校准阈值就会把列挪一下再挪回。全站 box-sizing:border-box，平卡两种读法数值相同。 */
export function layoutHeight(el) {
  return parseFloat(getComputedStyle(el).height) || 0;
}

function targetLayoutHeight(el) {
  const inline = el?.style?.height;
  if (typeof inline === 'string' && inline.endsWith('px')) {
    const px = parseFloat(inline);
    if (Number.isFinite(px) && px > 0) return px;
  }
  return layoutHeight(el);
}

export function calibrateCardHeights(cards, cfg) {
  const measurements = measureCardHeights(cards, cfg);
  // 写阶段 2：统一落标签高度，再一次性修正各列后续 placement。
  const heightChanges = [];
  for (const measurement of measurements) {
    const { tags, placement, naturalTagsHeight, tagsHeight, measuredHeight } = measurement;
    if (tags) {
      tags.style.height = placement.entry?.communityId ? 'auto' : `${tagsHeight}px`;
      tags.classList.toggle('is-clipped', !placement.entry?.communityId && naturalTagsHeight > tagsHeight + 1);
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
  // 横图可能先等了几张卡才退回单列；即使全是单列，也要依实际放置顺序传递高度变化。
  const order = state.placementOrder;
  const hasOrder = order?.length === state.placements.length;
  for (let i = 0; i < state.placements.length; i++) {
    const placement = state.placements[hasOrder ? order[i] : i];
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
  const columns = columnsByLayout.get(state.placements);
  if (columns) {
    for (const column of columns) {
      const last = column.at(-1);
      if (last) totalHeight = Math.max(totalHeight, last.top + last.height);
    }
  } else {
    for (const placement of state.placements) totalHeight = Math.max(totalHeight, placement.top + placement.height);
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
  const own = node._entry || placement.entry;
  const e = imageView(own, node._shot);
  const wrap = node.querySelector('.card-img-wrap');
  const img = node.querySelector('.card-img');
  const retryBtn = node.querySelector('.img-retry');
  /* 卡片按自己的实际像素挑档：小图够用就用小图（media.js 的 cardUrl），缺了就静默换回缩略图 */
  const thumb = thumbUrl(e);
  let tierWidth = mainImageWidth(placement);
  let card = cardUrl(e, tierWidth);
  const primaryUrl = () => (card && !missingCardUrls.has(card) ? card : thumb);
  let usingCard = false;
  // 卡变宽后从小图换缩略图：已显示的小图先留着，不回到占位
  let swapping = false;

  wrap.hidden = false;
  wrap.style.height = `${placement.imageHeight}px`;
  img.alt = faceTitle(e, node._group);
  if (node._group || shotCount(own) > 1) linkUi()?.fitCardFace(node, placement.entry, e);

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
    if (usingCard) loadedCardUrls.set(imageKey(e, e.image), card);
    // 真等过的图才接力：扫光和「图片加载中」随图片显影淡出。缓存命中也会走一遍 loading → loaded，
    // 只隔一两帧，占位几乎没被看见，这时再淡出一道扫光反而是滚动时的噪点
    if (wrap.classList.contains('is-loading') && performance.now() - (wrap._loadingSince || 0) > PLACEHOLDER_SEEN_MS) {
      beginPlaceholderHandoff(wrap);
    }
    wrap.classList.remove('is-loading', 'is-error');
    img.classList.add('is-loaded');
    if (node._group || node._shot) linkUi()?.syncCardBack(node);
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
    if (node._hubPreviewing) return;
    node._hubCoverSrc = img.getAttribute('src') || '';
    markLoaded();
    cardImageQueue.finish(job);
  };
  img.onerror = () => {
    if (node._hubPreviewing) {
      restoreCommunityMultiPreview(node);
      return;
    }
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
    masonryActions.openLightbox(entry, entry.communityId ? entry.coverIndex || 0 : node._shot, wrap.querySelector('.card-img'));
  };
}

export function notifyImageLoadError(e) {
  const key = `image:${state.codex?.id || ''}`;
  if (state.sourceNoticesShown.has(key)) return;
  state.sourceNoticesShown.add(key);
  toast(uiMsg('有图片加载失败，可在卡片上点击重试：{0}', e.title));
}

export function cleanupCard(node) {
  stopCompactMeasurement(node);
  stopColumnMotion(node);
  cancelPendingCardCopy(node);
  detachCardDblclickHint(node);
  cancelUiMotion(node);
  node._hubPreviewing = false;
  node._hubCoverSrc = '';
  node._hubPreviewIndex = undefined;
  node._hubMultiMode = '';
  // 还在排队的直接撤掉，一个字节都不花；在飞的由队列取消请求并空出名额
  if (node._imageJob) {
    cardImageQueue.cancel(node._imageJob);
    node._imageJob = null;
  }
  linkUi()?.dropCardLinks(node);
  node._tileJobs?.forEach(cardImageQueue.cancel);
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

export function loadedCardUrl(e, path = e.image) {
  return loadedCardUrls.get(imageKey(e, path)) || '';
}

/** 总览里加载过的小图也记上，点开时先用它垫着。e 是 imageView 给的那张。 */
export const noteCardUrl = (e, url) => loadedCardUrls.set(imageKey(e, e.image), url);

export function imageKey(e, url) {
  return `${state.codex.id}:${e.id}:${e.assetRev || ''}:${url}`;
}

// 只从已挂载的卡里挑阅读线上的一张。页首留给工具栏与封面自然伸缩。
function resizeReadingCard(gridTop, height = window.innerHeight) {
  if (gridTop >= 0) return null;
  const line = Math.min(height * .32, 240) - gridTop;
  let best = null, distance = Infinity;
  for (const [index] of state.nodes) {
    const p = state.placements[index];
    if (!p) continue;
    const d = Math.max(p.top - line, line - (p.top + p.height), 0);
    if (d < distance || (d === distance && index < best.index)) {
      best = p;
      distance = d;
    }
  }
  return best && best.top + gridTop < height && best.top + best.height + gridTop > 0 ? best : null;
}

function beginResizePreview(m, anchor) {
  resizePreview = { m, anchor, scrollY: window.scrollY, itemWidth: 0, needsMeasurement: false };
  m.classList.add('is-resize-preview');
}

function paintResizePreview(nodesUpdated = false, grid = layoutMetrics()) {
  if (!state.nodes.size || grid.cfg !== lastLayoutConfig) return;
  const itemWidth = columnWidth(grid.width, state.colN, state.layoutGap);
  const gap = state.layoutGap;
  if (!resizePreview) {
    beginResizePreview(grid.m, resizeReadingCard(grid.m.getBoundingClientRect().top));
  }
  if (!nodesUpdated && resizePreview.itemWidth === itemWidth && resizePreview.scrollY === window.scrollY) return;
  resizePreview.itemWidth = itemWidth;
  if (resizePreview.scrollY !== window.scrollY) {
    resizePreview.anchor = resizeReadingCard(grid.m.getBoundingClientRect().top);
    resizePreview.scrollY = window.scrollY;
  }
  if (itemWidth === state.itemWidth) {
    for (const node of state.nodes.values()) restoreCardTransform(node);
    return;
  }
  // 只移动和等比缩放已挂载的卡面。文字换行与测高推迟到停稳，避免每帧重排卡内 DOM。
  // 缓冲区从半列开始时，第一张沿用其已提交的 top，跨列卡同时占住所跨各列。
  const cards = [...state.nodes.keys()].map(i => state.placements[i]).sort((a, b) => a.seq - b.seq);
  const bottoms = new Array(state.colN);
  const boxes = [];
  let anchorShift = 0;
  for (const p of cards) {
    const span = p.span || 1;
    const width = spanWidth(span, itemWidth, gap);
    const scale = width / p.width;
    const height = p.height * scale;
    let top = 0;
    for (let c = p.col; c < p.col + span; c++) top = Math.max(top, bottoms[c] ?? p.top);
    for (let c = p.col; c < p.col + span; c++) bottoms[c] = top + height + gap;
    if (p === resizePreview.anchor) anchorShift = top - p.top;
    boxes.push({ p, top, scale });
  }
  for (const { p, top, scale } of boxes) {
    const node = state.nodes.get(p.index);
    node.style.transform = `translate3d(${p.col * (itemWidth + gap)}px, ${top - anchorShift}px, 0) scale(${scale})`;
  }
}

function discardResizePreview() {
  if (resizeFrame) cancelAnimationFrame(resizeFrame);
  resizeFrame = 0;
  if (!resizePreview) return;
  for (const node of state.nodes.values()) restoreCardTransform(node);
  // 拖回起始宽度时，恢复的位置也要在摘掉无过渡样式前落地。
  if (!resizePreview.m.classList.contains('is-measuring')) void resizePreview.m.offsetWidth;
  resizePreview.m.classList.remove('is-resize-preview');
  resizePreview = null;
}

function currentResizeAnchor(m) {
  if (!state.nodes.size) return null;
  const p = resizePreview && resizePreview.scrollY === window.scrollY
    ? resizePreview.anchor : resizeReadingCard(m.getBoundingClientRect().top);
  const rect = p && state.nodes.get(p.index)?.getBoundingClientRect();
  if (!rect || rect.top >= window.innerHeight || rect.bottom <= 0) return null;
  return { index: p.index, entry: p.entry, viewportTop: rect.top };
}

// 左目录还会改变网格的屏幕左边缘，必须在面板交出或取得空间之前记录卡面和阅读位置。
export function relayoutForPanelChange(change) {
  const m = $('#masonry');
  if (!state.codex || !m) return change();
  const before = masonryMotionEnabled() ? captureColumnPositions() : null;
  const anchor = currentResizeAnchor(m);
  const needsMeasurement = resizePreview?.needsMeasurement;
  clearTimeout(relayoutTimer);
  relayoutTimer = 0;
  relayoutQueuedAnimate = false;
  stopColumnMotions();
  discardResizePreview();
  const result = change();
  const grid = layoutMetrics();
  if (!isCommittedGrid(grid)) {
    commitMasonryResize({ animate: false, anchor, grid });
  } else if (needsMeasurement) {
    updateVirtualCards(true);
    restoreResizeAnchor(m, anchor);
  }
  if (before) animateColumnChange(before);
  return result;
}

function isCommittedGrid({ cfg, n, itemWidth }) {
  return cfg === lastLayoutConfig && n === state.colN && itemWidth === state.itemWidth;
}

function renderResizeFrame() {
  resizeFrame = 0;
  const grid = layoutMetrics();
  // 能多放一列就立即填上。收窄时允许旧列再挤一个列间距，避免在断点左右 1px 来回换列。
  const lostColumn = grid.n < state.colN && colCount(grid.width + grid.cfg.gap) < state.colN;
  if (grid.cfg !== lastLayoutConfig || grid.n > state.colN || lostColumn) {
    const anchor = currentResizeAnchor(grid.m);
    commitMasonryResize({ animate: relayoutQueuedAnimate, anchor, grid });
    // 一次拖动可能连续跨过多个断点。继续钉住原来读的卡，用户自己滚动时再重新挑选。
    const kept = anchor && state.placements[anchor.index];
    if (kept && kept.entry === anchor.entry) beginResizePreview(grid.m, kept);
  } else {
    paintResizePreview(false, grid);
  }
}

// 移动浏览器可能在派发 resize 前把深滚动重置到横幅中间。此时旧卡还在 DOM，
// 先恢复网格相对视口的位置，让正常的跨列流程选卡。换列表、键盘伸缩和主动回顶不接管。
function recoverResizeViewport() {
  const previous = lastViewportByLayout.get(state.placements);
  if (!previous || previous.width === window.innerWidth || previous.rawTop < previous.height) return;
  const y = window.scrollY;
  if (y <= 0 || previous.scrollY - y < previous.height) return;
  const gridTop = $('#masonry').getBoundingClientRect().top;
  if (gridTop < 0 || !resizeReadingCard(-previous.rawTop, previous.height)) return;
  window.scrollTo({ top: y + gridTop + previous.rawTop, behavior: 'instant' });
}

export function scheduleRelayout(animate = true) {
  recoverResizeViewport();
  // 每次宽度变化都重新计时；拖回原宽只收起预览。
  clearTimeout(relayoutTimer);
  if (!resizePreview && isCommittedGrid(layoutMetrics())) {
    discardResizePreview();
    relayoutTimer = 0;
    relayoutQueuedAnimate = false;
    return;
  }
  if (!resizeFrame && state.list.length) resizeFrame = requestAnimationFrame(renderResizeFrame);
  relayoutQueuedAnimate = relayoutQueuedAnimate || animate;
  relayoutTimer = window.setTimeout(() => {
    relayoutTimer = 0;
    const grid = layoutMetrics();
    if (!isCommittedGrid(grid)) {
      commitMasonryResize({ animate: relayoutQueuedAnimate, anchor: currentResizeAnchor(grid.m), grid });
    } else if (resizePreview) {
      const { needsMeasurement } = resizePreview;
      const anchor = needsMeasurement && currentResizeAnchor(grid.m);
      discardResizePreview();
      if (needsMeasurement) {
        updateVirtualCards(true);
        restoreResizeAnchor(grid.m, anchor);
      }
    }
    relayoutQueuedAnimate = false;
  }, RESIZE_SETTLE_MS);
}

export function startRelayoutAnimation() {
  const m = $('#masonry');
  if (!m) return;
  if (prefersReducedMotion() || document.documentElement.classList.contains('motion-off')) {
    clearTimeout(relayoutAnimTimer);
    relayoutAnimating = false;
    m.classList.remove('is-relayouting');
    return;
  }
  relayoutAnimating = true;
  m.classList.add('is-relayouting');
  // Make sure the transition class is active before the new transforms land.
  void m.offsetWidth;
  clearTimeout(relayoutAnimTimer);
  relayoutAnimTimer = window.setTimeout(() => {
    relayoutAnimating = false;
    m.classList.remove('is-relayouting');
    updateVirtualCards(true);
  }, RELAYOUT_ANIM_MS + 80);
}

function restoreResizeAnchor(m, anchor) {
  if (!anchor) return;
  const p = state.placements[anchor.index];
  if (p?.entry !== anchor.entry) return;
  const delta = m.getBoundingClientRect().top + p.top - anchor.viewportTop;
  if (Math.abs(delta) > 0.5) {
    window.scrollTo({ top: window.scrollY + delta, behavior: 'instant' });
  }
}

function masonryMotionEnabled() {
  return !prefersReducedMotion() && !document.documentElement.classList.contains('motion-off');
}

function stopColumnMotions() {
  for (const node of columnMotions.keys()) stopColumnMotion(node);
}

function stopColumnMotion(node) {
  const motion = columnMotions.get(node);
  if (!motion) return;
  columnMotions.delete(node);
  motion.cancel();
  node.classList.remove('is-changing-column');
}

function captureColumnPositions() {
  const positions = new Map();
  for (const node of state.nodes.values()) {
    if (!node.animate || node.classList.contains('card-retiring') || node.classList.contains('card-enter')) continue;
    positions.set(node, node.getBoundingClientRect());
  }
  return positions;
}

function animateColumnChange(before) {
  const visible = rect => rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
  const moves = [];
  // 所有终点在同一批里读完；滚动锚点的校正也已经计入屏幕坐标。
  for (const node of state.nodes.values()) {
    const from = before.get(node);
    if (!from) continue;
    const to = node.getBoundingClientRect();
    if ((!visible(from) && !visible(to)) || !from.width || !from.height || !to.width || !to.height) continue;
    const x = from.left - to.left, y = from.top - to.top;
    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(from.width - to.width), Math.abs(from.height - to.height)) < 1) continue;
    moves.push({ node, x, y, sx: from.width / to.width, sy: from.height / to.height });
  }
  if (!moves.length) return;
  const timing = rhythmTiming(RELAYOUT_ANIM_MS, 'cubic-bezier(.22,1,.36,1)');
  for (const { node, x, y, sx, sy } of moves) {
    node.classList.add('is-changing-column');
    // 独立 translate 表示屏幕位移，附加的 scale 只缩放卡面。底层 transform 仍可逐帧跟随列宽。
    const motion = node.animate([
      { translate: `${x}px ${y}px`, transform: `scale(${sx}, ${sy})` },
      { translate: '0px 0px', transform: 'scale(1)' },
    ], { ...timing, composite: 'add' });
    columnMotions.set(node, motion);
    const release = () => {
      if (columnMotions.get(node) !== motion) return;
      columnMotions.delete(node);
      node.classList.remove('is-changing-column');
    };
    motion.finished.then(release, release);
  }
}

function commitMasonryResize({ animate, anchor, grid }) {
  if (!state.codex) return;
  const { m, cfg, n } = grid;
  const sameColumns = n === state.colN && cfg === lastLayoutConfig;
  // 反向跨断点时先读正在播放的画面；computeLayout 再撤掉旧位移，提交这次的真实终点。
  const before = !sameColumns && animate && masonryMotionEnabled()
    ? captureColumnPositions() : null;
  finishBlockingMotion();
  clearTimeout(relayoutAnimTimer);
  relayoutAnimating = false;
  m.classList.remove('is-relayouting');
  m.classList.add('is-measuring');
  try {
    computeLayout({ resizeInPlace: sameColumns });
    // 新估高可能把深处的阅读位置挪出几屏；先对齐锚点，再决定该挂载和测量哪些卡。
    restoreResizeAnchor(m, anchor);
    updateVirtualCards(true);
    restoreResizeAnchor(m, anchor);
    // 卡片本身也带 transform 过渡。移除测量态前先让这次坐标即时生效。
    void m.offsetWidth;
  } finally {
    m.classList.remove('is-measuring');
  }
  if (before) animateColumnChange(before);
}

export function relayoutVisible({ animate = false } = {}) {
  discardResizePreview();
  if (!state.codex) return;
  finishBlockingMotion();
  const { m, cfg, n, itemWidth } = layoutMetrics();
  // 列数和卡宽不变时沿用这张卡上次的跨列数（含退回单列的横图），否则按新列数重算。
  const sameGrid = n === state.colN && itemWidth === state.itemWidth;
  const spanOf = placement => (sameGrid ? (placement.span || 1) : Math.min(cardSpan(placement.entry, n), n));
  const previous = new Map(state.placements.map(p => [p.entry, p]));
  // 先读当前视觉几何；连续 resize 打断上一轮时，要从半途接着移动。
  const cards = [...state.nodes].map(([index, node]) => {
    const placement = state.placements[index];
    const visual = getComputedStyle(node);
    const stage = node.querySelector('.hub-media-stage');
    const wrap = node.querySelector('.card-img-wrap');
    const tags = node.querySelector('.card-tags');
    return {
      node, placement, stage, wrap, tags,
      hadHero: Boolean(node.classList?.contains?.('hub-is-hero')),
      width: visual.width, height: visual.height, transform: visual.transform,
      stageHeight: stage ? stage.style.height : '',
      imageHeight: wrap ? wrap.style.height : '',
      tagsHeight: tags ? getComputedStyle(tags).height : '',
    };
  });
  // 在同一任务内试排目标宽度、批量测高、恢复起点；浏览器只画最终那次过渡。
  m.classList.add('is-measuring');
  try {
    for (const card of cards) {
      const nextSpan = spanOf(card.placement);
      const cardWidth = spanWidth(nextSpan, itemWidth, cfg.gap);
      const nextHero = isCommunityHeroPlacement(card.placement.entry, nextSpan);
      const nextImgHeight = estimateImageHeight(card.placement.entry, cardWidth, nextSpan);
      card.node.style.width = `${cardWidth}px`;
      if (card.stage) {
        card.node.classList.toggle('hub-is-hero', nextHero);
        card.stage.style.height = nextHero ? `${nextImgHeight}px` : '';
        if (card.wrap) card.wrap.style.height = nextHero ? '100%' : `${nextImgHeight}px`;
      } else if (card.wrap) {
        card.wrap.style.height = `${nextImgHeight}px`;
      }
    }
    for (const measurement of measureCardHeights(cards)) {
      const { placement, tagsHeight, imageHeight, bodyHeight } = measurement;
      const nextSpan = spanOf(placement);
      const cardWidth = spanWidth(nextSpan, itemWidth, cfg.gap);
      const nextStripHeight = estimateCommunityMultiStripHeight(placement.entry, nextSpan, cfg);
      previous.set(placement.entry, {
        ...placement,
        span: nextSpan,
        stripHeight: nextStripHeight,
        width: cardWidth,
        height: Math.ceil(imageHeight + nextStripHeight + bodyHeight),
        tagsHeight,
        imageHeight,
        bodyMetrics: estimateBodyMetrics(placement.entry, cardWidth),
      });
    }
  } finally {
    for (const card of cards) {
      Object.assign(card.node.style, { width: card.width, height: card.height, transform: card.transform });
      if (card.stage) {
        card.node.classList.toggle('hub-is-hero', card.hadHero);
        card.stage.style.height = card.stageHeight;
      }
      if (card.wrap) card.wrap.style.height = card.imageHeight;
      if (card.tags) card.tags.style.height = card.tagsHeight;
    }
    void m.offsetWidth;
    m.classList.remove('is-measuring');
  }
  if (animate) startRelayoutAnimation();
  computeLayout({ previous, preserveColumns: true });
  updateVirtualCards(true);
}

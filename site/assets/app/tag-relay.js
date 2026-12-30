import { t as uiText, uiMsg } from './ui-language.js';
/* 中转站在主站里的接线层：浮钮计数 + 侧栏各分区的装配。
   状态与持久化在 tag-relay-store.js，词条→快照的转换在 tag-relay-snapshot.js，
   纯计算在 tag-relay-core.js，侧栏外壳在 tag-relay-rail.js。

   入库是「复制即入库」（见 copy.js 里 recordCopiedEntry 的调用点），
   详情选词可直接加入当前方案，精确片段与完整词条共用素材快照。 */

import { isEntryAccessBlocked, isEntryNsfw, isR18gEntry } from './access.js';
import { isContentBlocked, subscribeContentBlocking, blockingRevision } from './content-blocking.js';
import { normalizeSearchMatchText } from './search.js';
import { inBatches } from './view-work.js';
import { findCodexMeta } from './data.js';
import { buildFavoritesCodex } from './fav-codex.js';
import { subscribeFavoritesChanges } from './favorites-backup.js';
import { toast } from './feedback.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel } from './vue-panel.js';
import { bindOutsideDismiss, focusFirstIn } from './modal.js';
import { hasEntryImage, thumbUrl } from './media.js';
import { bindRelayMenuKeys, requestRelayAction } from './tag-relay-action.js';
import { clearInbox, normalizeRelayEntry, relayEntryAccess, removeInboxEntry } from './tag-relay-core.js';
import {
  isRelayRailOpen,
  markRailDirty,
  railPaneRoot,
  setRailPaneRenderers,
  setupTagRelayRail,
} from './tag-relay-rail.js';
import {
  RELAY_SOURCE_MIME,
  activeChannel,
  activeChannelSourceKeys,
  addSourceToPlan,
  findSourceInPlan,
  renderCompose,
  attachComposePanels,
  refreshComposeAccess,
  configureRelayCompose,
  setupRelayCompose,
} from './tag-relay-compose.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { reviewStoredList } from './tag-relay-v4.js';
import { commitRelay, relayInbox, relayState, setupRelayStore, subscribeRelay } from './tag-relay-store.js';
import { renderRelayList, settleRelayMotion } from './tag-relay-motion.js';
import { animateUi, cancelUiMotion } from './ui-motion.js';
import { isTagRelayStylesReady, loadTagRelayStyles, revealWhenStylesReady } from './lazy-styles.js';

let storeReady;
let workspaceReady = false;
let warehouseRoot = null;
let sourceMode = 'inbox';
let favorites = null;
let favoritesRequest = null;
let favoritesFailed = false;   // 加载失败时空态要说失败，不能说「还没有收藏」
let favoritesReloadQueued = false;
let renderedFavorites = null;
let matchedFavorites = null;
let matchedTitle = '';
let favoriteQuery = '';
let finding = false;
let favoriteFilter = null;
const favoriteEntries = () => matchedFavorites ?? favorites?.entries;
const SHELF_BATCH = 36;
let appendFrame = 0;
let shelfFrame = 0;
let shelfMotion = null;
let mobileShelfQuery;
let shelfInsertions = 0;

function isEntryInActivePlan(entry, active = activeChannelSourceKeys()) {
  if (!entry || snapshotLocked(entry)) return false;
  for (const value of [entry.key, entry.relayKey, entry.fragmentKey]) {
    const cleaned = String(value || '').trim();
    if (cleaned && active.keys.has(cleaned)) return true;
  }
  if (entry.sourceKey && (!entry.scope || entry.scope === 'entry') && active.keys.has(String(entry.sourceKey).trim())) {
    return true;
  }
  if (entry.codexId && entry.entryId) {
    const token = `${entry.codexId}::${entry.entryId}::${entry.scope || 'entry'}`;
    if (active.entryIds.has(token)) return true;
  }
  return false;
}

// 原始提示词只在接线层保存。Vue 接收当前显示的标题、图和状态，操作时再按键核验。
const displayedEntries = new Map();
let sourceModel, markedSources, dragging;
const sameKeys = (left, right) => left.size === right.size && [...left].every(key => right.has(key));

function syncShelfInPlanMarks() {
  if (!sourceModel) return;
  const active = activeChannelSourceKeys();
  if (markedSources && sameKeys(active.keys, markedSources.keys) && sameKeys(active.entryIds, markedSources.entryIds)) return;
  markedSources = active;
  let changed = false;
  const chips = sourceModel.chips.map(chip => {
    const inPlan = isEntryInActivePlan(displayedEntries.get(chip.key), active);
    if (chip.inPlan === inPlan) return chip;
    changed = true;
    return { ...chip, inPlan };
  });
  if (changed) {
    sourceModel = { ...sourceModel, chips };
    panels.sources(sourceModel);
    scheduleShelfMeasure();
  }
}

/* 手机抽屉里连续加入：焦点留在芯片上，不弹软键盘；插入时编辑器的临时聚焦不算离开抽屉。
   已在目标通道中的素材再次点击改为高亮定位并轻提示，避免误插重复副本；拖入仍允许显式插副本。
   在「负面」页签点击无负面提示词的普通素材时，自动切回「正向」定位或加入，避免静默无反应。 */
async function addFromShelf(entry, trigger, options = {}) {
  const mobile = Boolean(mobileShelfQuery?.matches);
  const hasNeg = Boolean(String(entry?.negative || '').trim());
  const wantsNegative = Boolean(options.negativeOnly || entry?.channel === 'negative');
  let targetChannel = wantsNegative ? 'negative' : activeChannel();
  let switchedToPositive = false;
  if (!wantsNegative && targetChannel === 'negative' && !hasNeg) {
    targetChannel = 'positive';
    switchedToPositive = true;
  }
  const existing = findSourceInPlan(entry, { channel: targetChannel, focus: !mobile });
  if (existing) {
    if (mobile) trigger?.focus({ preventScroll: true });
    const channelWord = targetChannel === 'negative' ? uiText('负面') : switchedToPositive ? uiText('正向') : uiText('当前方案');
    toast(uiMsg('#{0} 已在{1}中{2}', existing.name, channelWord, mobile ? '' : uiText('，已定位')));
    return existing;
  }
  const insertOptions = switchedToPositive ? { ...options, channel: 'positive' } : options;
  let added;
  if (!mobile) {
    added = await addSourceToPlan(entry, insertOptions);
  } else {
    trigger?.focus({ preventScroll: true });
    shelfInsertions += 1;
    try { added = await addSourceToPlan(entry, { ...insertOptions, focus: false }); }
    finally { shelfInsertions -= 1; }
  }
  if (added && switchedToPositive) toast(uiMsg('已切回正向加入 #{0}', added.name), '✓');
  return added;
}

function setMobileShelf(open, restoreFocus = false) {
  const mobile = mobileShelfQuery?.matches;
  if (open) mountShelf();
  const drawer = warehouseRoot?.querySelector('#relaySourceDrawer');
  const toggle = warehouseRoot?.querySelector('#relayMobileSources');
  if (!drawer || !toggle) return;
  drawer.hidden = Boolean(mobile && !open);
  if (mobile && !open) {
    const menu = warehouseRoot.querySelector('#relaySourceMenu');
    if (menu) menu.hidden = true;
    warehouseRoot.querySelector('#relaySourceMenuBtn')?.setAttribute('aria-expanded', 'false');
  }
  warehouseRoot.classList.toggle('is-mobile-open', Boolean(mobile && open));
  toggle.setAttribute('aria-expanded', String(Boolean(mobile && open)));
  if (restoreFocus) toggle.focus({ preventScroll: true });
  scheduleShelfMeasure();
}

/* 用真实换行位置决定前两行；标题长度、字体与视口都可能改变每行数量。 */
function measureShelf() {
  const list = warehouseRoot?.querySelector('#relaySourceList');
  const panel = warehouseRoot?.querySelector('#relaySourcePanel');
  const toggle = relayScope().querySelector('#relayShelfToggle');
  if (!list || !panel || !toggle) return;
  if (mobileShelfQuery?.matches) {
    for (const node of list.querySelectorAll('[aria-hidden="true"][inert]')) {
      node.inert = false;
      node.removeAttribute('aria-hidden');
    }
    toggle.hidden = true;
    scheduleMoreFavorites();
    return;
  }
  if (!list.hidden && !list.clientWidth) return;
  const items = list.hidden ? [] : [...list.children];
  // 先读后写。逐个交错写 inert 再读 offsetTop 会强制重复重算样式。
  const tops = items.map(node => node.offsetTop);
  const rows = [...new Set(tops)].sort((a, b) => a - b);
  const cutoff = rows[1] ?? rows[0] ?? 0;
  if (rows.length <= 2) warehouseRoot.classList.add('is-peek');
  const peek = warehouseRoot.classList.contains('is-peek');
  let bottom = 0;
  for (let i = 0; i < items.length && tops[i] <= cutoff; i++) bottom = Math.max(bottom, tops[i] + items[i].offsetHeight);
  items.forEach((node, i) => {
    const clipped = peek && tops[i] > cutoff;
    if (node.inert === clipped) return;
    node.inert = clipped;
    if (clipped) node.setAttribute('aria-hidden', 'true');
    else node.removeAttribute('aria-hidden');
  });
  panel.style.setProperty('--relay-shelf-peek-height', `${bottom + 2}px`);
  toggle.hidden = rows.length <= 2;
  toggle.setAttribute('aria-expanded', String(!peek));
  const label = peek ? uiText('展开素材') : uiText('收起素材');
  toggle.setAttribute('aria-label', label); toggle.title = label;
  if (peek) { list.scrollTop = 0; panel.scrollTop = 0; }
  else scheduleMoreFavorites();
}
function scheduleShelfMeasure() {
  cancelAnimationFrame(shelfFrame);
  shelfFrame = requestAnimationFrame(measureShelf);
}

function resetShelfMeasure() {
  finishShelfMotion();
  scheduleShelfMeasure();
}

function finishShelfMotion() {
  if (!shelfMotion) return;
  shelfMotion = null;
  cancelUiMotion(warehouseRoot);
  relayScope().classList.remove('is-shelf-moving');
  // 伸缩期间镜像跟随编辑区铺满；结束后恢复正文的自然高度。
  renderCompose();
  measureShelf();
}

function toggleShelf() {
  const rail = relayScope();
  // 连点从当前画面续接，必须先量再取消上一轮。
  const before = warehouseRoot.getBoundingClientRect().height;
  finishShelfMotion();
  warehouseRoot.classList.toggle('is-peek');
  measureShelf();
  renderCompose();
  const after = warehouseRoot.getBoundingClientRect().height;
  if (Math.abs(after - before) < 1 || document.visibilityState === 'hidden') return;
  const animation = animateUi(warehouseRoot, [{ height: `${before}px` }, { height: `${after}px` }], { duration: 260 });
  if (!animation) return;
  shelfMotion = animation;
  rail.classList.add('is-shelf-moving');
  const finish = () => { if (shelfMotion === animation) finishShelfMotion(); };
  animation.finished.then(finish, finish);
}

/* 栏级作用域：素材分区之外的节点（栏头菜单等）要从这里找。 */
function relayScope() {
  return warehouseRoot?.closest('.tag-relay-rail') || warehouseRoot || document;
}

function sourceItem(entry, index) {
  const locked = snapshotLocked(entry);
  const key = locked ? 'locked:' + index : entry.key;
  displayedEntries.set(key, entry);
  if (locked) return { key, locked, title: uiText('已锁定的成人内容'), hint: uiText('重新开启对应内容权限后可继续使用'), inPlan: false };
  const suffix = entry.scope === 'selection' ? (' ' + uiText('· 选段')) : entry.channel?.endsWith('negative') ? (' ' + uiText('· 负面')) : '';
  const title = entry.title + suffix;
  let hint = title + ('　' + uiText('·　点一下加入方案，也可以直接拖上去'));
  if (entry.scope === 'selection') hint += '\n' + (entry.prompt || entry.negative || '').slice(0, 240);
  return { key, locked, title, hint, image: entry.image, negative: Boolean(String(entry.negative || '').trim()),
    inPlan: isEntryInActivePlan(entry, markedSources) };
}

function displayedSource(key) {
  const entry = displayedEntries.get(key);
  if (!entry || snapshotLocked(entry)) return null;
  if (sourceMode === 'favorites' && entry.shelfRevision !== blockingRevision()) {
    invalidateFavorites();
    return null;
  }
  return entry;
}

const sourceCommands = {
  select: setSourceMode,
  find: setFavoriteFind,
  search(value) { if (finding) void filterShelfFavorites({ edited: true, value }); },
  toggle: toggleShelf,
  more: scheduleMoreFavorites,
  clear: clearRecent,
  add(key, target, negativeOnly) {
    const entry = displayedSource(key);
    if (entry) return addFromShelf(entry, target, {
      negativeOnly, allowed: () => displayedSource(key) === entry,
    });
  },
  drag(key, event) {
    const entry = displayedSource(key);
    if (!entry || !event.dataTransfer) { event.preventDefault(); return; }
    // 拖拽需要完整快照。收藏素材可能从未进入最近复制。
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(RELAY_SOURCE_MIME, JSON.stringify(entry));
    event.dataTransfer.setData('text/plain', entry.title || '');
    const chip = event.currentTarget.parentElement;
    dragging = chip;
    requestAnimationFrame(() => { if (dragging === chip && chip.isConnected) chip.classList.add('is-dragging'); });
  },
  dragEnd() {
    dragging?.classList.remove('is-dragging');
    dragging = null;
  },
  async remove(key) {
    const entry = displayedEntries.get(key);
    if (sourceMode !== 'inbox' || !entry) return;
    const title = sourceModel.chips.find(item => item.key === key)?.title;
    const result = await commitRelay(next => removeInboxEntry(next, entry.key), { changed: 'inbox' });
    if (result.ok) toast(uiText('已移出最近复制：') + (snapshotLocked(entry) ? uiText('已锁定的成人内容') : title), '−');
  },
};

/* ⚠ 独立工作台那版在这里往共享的 atlasState 里写 codexes / favs / media 来做引导——
   那是因为独立页的 state 是空壳。并进主站后这些全是活的，照搬会在用户点一下
   「收藏」页签的瞬间冲掉正在跑的法典索引和收藏集。所以引导那半段整段删掉，
   只留下「收藏词条 → 中转站快照」的映射。 */
function favoriteSnapshot(entry, codex) {
  const sourceId = String(entry._srcCodexId || '').trim();
  const meta = findCodexMeta(sourceId);
  let image = '';
  try {
    if (hasEntryImage(entry)) image = thumbUrl(entry, codex);
  } catch { /* 图片不可用时仍可使用素材 */ }
  const path = Array.isArray(entry._srcPath) ? entry._srcPath : (entry.path || []);
  const snapshot = normalizeRelayEntry({
    ...entry, codexId: sourceId, entryId: entry.id,
    book: entry._srcCodexTitle || meta?.selectorTitle || meta?.title || '',
    path, image,
    access: { nsfw: meta?.nsfw === true || isEntryNsfw(entry), r18g: isR18gEntry({ ...entry, path }) },
  });
  return { ...snapshot, shelfRevision: blockingRevision() };
}

// 标题长短决定真实换行，不能按固定列数估高。滚动和键盘焦点靠近末尾时才追加下一段，
// 不替换已有芯片，保留焦点、参与拖放的节点与当前滚动位置。
function scheduleMoreFavorites() {
  if (appendFrame || !renderedFavorites || renderedFavorites !== favoriteEntries()) return;
  appendFrame = requestAnimationFrame(() => {
    appendFrame = 0;
    const items = favoriteEntries();
    if (sourceMode !== 'favorites' || !items || renderedFavorites !== items || !isRelayRailOpen()) return;
    if (!mobileShelfQuery.matches && warehouseRoot.classList.contains('is-peek')) return;
    const list = warehouseRoot.querySelector('#relaySourceList');
    const viewport = mobileShelfQuery.matches ? warehouseRoot.querySelector('#relaySourcePanel') : list;
    const start = list.children.length;
    if (start >= items.length || !viewport.clientHeight) return;
    if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 280) return;
    const more = items.slice(start, start + SHELF_BATCH).map((entry, i) => sourceItem(favoriteSnapshot(entry, favorites), start + i));
    sourceModel = { ...sourceModel, chips: sourceModel.chips.concat(more) };
    panels.sources(sourceModel);
    scheduleMoreFavorites();
  });
}

// 遍历已回源的收藏，独立于 DOM 挂载进度。标题检索不生成提示词快照，也不走主站搜索或统计。
async function filterShelfFavorites({ edited = false, value = '' } = {}) {
  favoriteFilter?.abort();
  // 慢书到达时使用上一次已提交的查询。输入框里可能还是输入法候选串。
  if (edited) favoriteQuery = normalizeSearchMatchText(value);
  const query = favoriteQuery;
  const entries = favorites?.entries;
  if (query && entries) {
    const task = new AbortController();
    favoriteFilter = task;
    if (!matchedFavorites) matchedFavorites = [];
    const found = [];
    try {
      await inBatches(entries, entry => {
        const title = entry.title?.trim() || entry.id;
        if (!normalizeSearchMatchText(title).includes(query) || isEntryAccessBlocked(entry) || isContentBlocked(entry)) return;
        const path = Array.isArray(entry._srcPath) ? entry._srcPath : entry.path;
        const access = relayEntryAccess(entry, path);
        if (!snapshotLocked({ codexId: entry._srcCodexId, access, accessKnown: entry.accessKnown })) found.push(entry);
      }, task.signal);
    } catch (error) {
      if (task.signal.aborted) return;
      throw error;
    }
    if (task.signal.aborted) return;
    // 迟到来源会追加在末尾。相同查询复用当前片段，保住键盘焦点、拖放和滚动深度。
    if (!edited && matchedTitle === query) {
      for (let i = matchedFavorites.length; i < found.length; i++) matchedFavorites.push(found[i]);
    } else matchedFavorites = found;
    matchedTitle = query;
  } else {
    matchedFavorites = null;
    matchedTitle = '';
  }
  favoriteFilter = null;
  if (edited) {
    warehouseRoot.querySelector('#relaySourceList').scrollTop = 0;
    warehouseRoot.querySelector('#relaySourcePanel').scrollTop = 0;
  }
  renderWarehouse({ motion: !edited });
}

function setFavoriteFind(open, focus = true) {
  if (finding === open || !sourceModel) return;
  finding = open;
  const input = warehouseRoot.querySelector('#relayFavoriteQuery');
  sourceModel = { ...sourceModel, finding };
  panels.sources(sourceModel);
  if (!open) {
    input.value = '';
    favoriteQuery = '';
    favoriteFilter?.abort();
    if (matchedFavorites && sourceMode === 'favorites') void filterShelfFavorites({ edited: true });
  }
  if (focus) (open ? input : warehouseRoot.querySelector('#relayFavoriteFindBtn')).focus({ preventScroll: true });
}

async function loadFavorites() {
  if (favorites || favoritesRequest || !isRelayRailOpen() || sourceMode !== 'favorites') return;
  const controller = new AbortController();
  favoritesRequest = controller;
  // 权限变化也从此处重读，旧来源不播放带标题的退场。
  renderWarehouse({ motion: false });
  // 多本书分批到达时只在货架末尾追加，避免把正在点按、拖动或聚焦的素材换掉。
  const delivered = new Set();
  const publish = codex => {
    if (controller.signal.aborted || favoritesRequest !== controller) return;
    if (favorites || codex._favoritesPendingSources) {
      const entries = favorites?.entries || [];
      for (const entry of codex.entries) {
        if (delivered.has(entry)) continue;
        delivered.add(entry);
        if (!isContentBlocked(entry)) entries.push(entry);
      }
      favorites = { ...codex, entries };
    } else favorites = { ...codex, entries: codex.entries.filter(entry => !isContentBlocked(entry)) };
    favoritesFailed = Boolean(codex._favoritesFailedCount);
    if (favoriteQuery) void filterShelfFavorites();
    else if (codex._favoritesPendingSources) renderWarehouse();
  };
  try {
    publish(await buildFavoritesCodex({ signal: controller.signal, onProgress: publish }));
  } catch (error) {
    if (controller.signal.aborted) return;
    console.warn('[tag-relay] 收藏素材加载失败', error);
    favoritesFailed = true;
    toast(uiText('收藏加载失败，重新进入收藏可重试'), '!');
  } finally {
    if (favoritesRequest === controller) {
      favoritesRequest = null;
      renderWarehouse();
    }
  }
}

function resetFavorites() {
  favoriteFilter?.abort();
  favoriteFilter = null;
  matchedFavorites = null;
  matchedTitle = '';
  favoritesRequest?.abort();
  favoritesRequest = null;
  favoritesFailed = false;
  favorites = null;
  renderedFavorites = null;
}

function invalidateFavorites() {
  if (sourceMode === 'favorites') displayedEntries.clear();
  resetFavorites();
  if (sourceMode !== 'favorites' || favoritesReloadQueued) return;
  /* storage / CustomEvent listeners run in registration order.主站更新 state.favs
     的监听可能排在本模块之后；延到当前事件派发结束，避免用旧集合构建收藏列。 */
  favoritesReloadQueued = true;
  Promise.resolve().then(() => {
    favoritesReloadQueued = false;
    if (sourceMode === 'favorites') void loadFavorites();
  });
}

function setSourceMode(next) {
  if (sourceMode === next) return;
  const direction = next === 'favorites' ? 1 : -1;
  sourceMode = next;
  if (next !== 'favorites') setFavoriteFind(false, false);
  const panel = warehouseRoot.querySelector('#relaySourcePanel');
  /* 每次切过来都重建：favorites.js 的 emitFavoritesChanged 只覆盖得到订阅的场景，
     缓存着仍可能显示上一次的收藏。buildFavoritesCodex 用的是已缓存的法典，重建很便宜。 */
  resetFavorites();
  renderWarehouse();
  animateUi(panel, [{ opacity: .35, translate: `${direction * 12}px 0` }, { opacity: 1, translate: '0 0' }]);
}

function renderWarehouse({ motion = true } = {}) {
  if (!warehouseRoot || !shelfBound) return;
  finishShelfMotion();
  const fav = sourceMode === 'favorites';
  if (fav && !favorites && !favoritesRequest && !favoritesFailed && isRelayRailOpen()) {
    void loadFavorites();
    return;
  }
  const inbox = relayInbox();
  const items = fav ? (favoriteEntries() || []) : inbox;
  const append = Boolean(fav && favorites && items === renderedFavorites);
  let chips;
  if (append) {
    syncShelfInPlanMarks();
    chips = sourceModel.chips;
    if (chips.length < Math.min(SHELF_BATCH, items.length)) {
      chips = chips.concat(items.slice(chips.length, SHELF_BATCH).map((entry, i) =>
        sourceItem(favoriteSnapshot(entry, favorites), chips.length + i)));
    }
  } else {
    sourceCommands.dragEnd();
    displayedEntries.clear();
    markedSources = activeChannelSourceKeys();
    chips = fav ? items.slice(0, SHELF_BATCH).map((entry, i) => sourceItem(favoriteSnapshot(entry, favorites), i))
      : items.map(sourceItem);
    renderedFavorites = fav && favorites ? items : null;
  }
  const empty = items.length || (fav && (favoritesRequest || favoriteFilter)) ? ''
    : !fav ? uiText('还没有复制过词条。复制的提示词会自动出现在这里。')
      : favoritesFailed && !favorites?.entries.length ? uiText('收藏加载失败，刷新页面重试。')
        : matchedFavorites ? uiText('未找到匹配的收藏标题。') : uiText('还没有收藏。点卡片标题旁的 ☆ 收藏词条。');
  const status = fav && favoritesRequest ? uiText('正在读取跨法典收藏…')
    : fav && favoritesFailed && favorites?.entries.length ? uiText('部分来源未加载，重新进入收藏可重试') : '';
  sourceModel = { chips, total: items.length, count: inbox.length ? (inbox.length > 99 ? '99+' : String(inbox.length)) : '',
    fav, finding, hits: fav && matchedFavorites ? items.length + (' ' + uiText('项')) : '', empty, status, commands: sourceCommands };
  const draw = () => panels.sources(sourceModel);
  if (append) draw();
  else renderRelayList(warehouseRoot, draw, { group: sourceMode, motion });
  scheduleShelfMeasure();
}

function renderRelayChrome() {
  const count = relayInbox().length;
  const mobileCount = document.querySelector('#relayMobileSourceCount');
  if (mobileCount) mobileCount.textContent = count ? uiMsg('最近复制 {0} · 收藏', count) : uiText('复制过的词条会出现在这里');
  const badge = document.querySelector('#tagRelayCount');
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
  }
  const button = document.querySelector('#tagRelayBtn');
  if (button) {
    const label = count ? uiMsg('Tag 中转站 · {0} 条', count) : uiText('打开 Tag 中转站');
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  const menuHint = document.querySelector('#tagRelayMenuLink small');
  if (menuHint) menuHint.textContent = count ? uiMsg('{0} 条在库', count) : uiText('打开中转站');
  /* 栏头那份「N 条」已撤：它和旁边方案的「· N」（块数）含义不同却并排，
     而同一个素材数还同时出现在浮钮角标和素材页签上，一共三处。 */
}

function bindMobileDrawer() {
  mobileShelfQuery = window.matchMedia('(max-width:600px)');
  const mobileToggle = warehouseRoot.querySelector('#relayMobileSources');
  mobileToggle?.addEventListener('click', () => setMobileShelf(mobileToggle.getAttribute('aria-expanded') !== 'true'));
  mobileShelfQuery.addEventListener('change', () => {
    const drawer = warehouseRoot.querySelector('#relaySourceDrawer');
    const focusHidden = mobileShelfQuery.matches && drawer?.contains(document.activeElement);
    setMobileShelf(false, focusHidden);
    if (!mobileShelfQuery.matches) mountShelf();
    if (!mobileShelfQuery.matches && document.activeElement === mobileToggle) warehouseRoot.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  });
  relayScope().addEventListener('focusin', event => {
    if (shelfInsertions && event.target.matches?.('.relay-editor-input')) return;
    if (mobileShelfQuery.matches && warehouseRoot.classList.contains('is-mobile-open') && !warehouseRoot.contains(event.target)) setMobileShelf(false);
  });
  relayScope().addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || !mobileShelfQuery.matches || !warehouseRoot.classList.contains('is-mobile-open')) return;
    if (warehouseRoot.querySelector('#relaySourceMenu:not([hidden])')) return;
    event.preventDefault(); event.stopPropagation(); setMobileShelf(false, true);
  });
  document.addEventListener('pointerdown', event => {
    if (mobileShelfQuery.matches && warehouseRoot.classList.contains('is-mobile-open') && !warehouseRoot.contains(event.target)) setMobileShelf(false);
  });
  relayScope().addEventListener('relayclose', () => {
    setMobileShelf(false);
    setFavoriteFind(false, false);
    if (favoritesRequest) resetFavorites();
  });
  setMobileShelf(false);
}

function bindWarehouse() {
  warehouseRoot.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !finding || event.defaultPrevented || event.isComposing) return;
    event.preventDefault(); event.stopPropagation();
    setFavoriteFind(false);
  });
  relayScope().addEventListener('relayclose', finishShelfMotion);
  window.addEventListener('resize', resetShelfMeasure);
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', finishShelfMotion);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finishShelfMotion(); });
  let shelfWidth = 0;
  new ResizeObserver(entries => {
    const width = entries[0].contentRect.width;
    if (width !== shelfWidth) { shelfWidth = width; scheduleShelfMeasure(); }
  }).observe(warehouseRoot.querySelector('#relaySourceList'));
  document.fonts?.ready.then(resetShelfMeasure);
  document.fonts?.addEventListener('loadingdone', resetShelfMeasure);
  /* 备份恢复、跨标签页，以及同页点星标（favorites.js 现在会发 emitFavoritesChanged）
     都走这一条；切页签时的重建是兜底，两者都留着。
     ⚠ scope 只接受 atlas / community，传别的会静默返回空函数。 */
  subscribeFavoritesChanges('atlas', () => {
    invalidateFavorites();
  });
  document.addEventListener('community:updated', invalidateFavorites);
  subscribeContentBlocking(invalidateFavorites);
  bindSourceMenu();
}

async function clearRecent() {
  const count = relayInbox().length;
  if (!count) return;
  const review = reviewStoredList(relayState(), 'inbox');
  const accepted = await requestRelayAction({
    title: uiText('清空最近复制？'),
    message: uiMsg('{0} 条素材会移出中转站，已有方案不会受影响。', count),
    confirmLabel: uiText('确认清空'),
    danger: true,
    trigger: relayScope().querySelector('#relaySourceMenuBtn'),
  });
  if (!accepted) return;
  const result = await commitRelay(next => clearInbox(next), { changed: 'inbox', review });
  if (!result.ok) return;
  toast(uiText('已清空最近复制'), '✓');
}

/* 素材分区的「⋯」：和栏头那颗方案菜单同一套开合规矩（Esc / 方向键 / 点外部收起）。 */
function bindSourceMenu() {
  const scope = relayScope();
  const button = scope.querySelector('#relaySourceMenuBtn');
  const menu = scope.querySelector('#relaySourceMenu');
  if (!button || !menu) return;
  const close = ({ restoreFocus = false } = {}) => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus({ preventScroll: true });
  };
  const open = (focus = 'first') => {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const list = items();
    (focus === 'last' ? list.at(-1) : list[0])?.focus({ preventScroll: true });
  };
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (menu.hidden) open();
    else close({ restoreFocus: true });
  });
  const items = bindRelayMenuKeys(button, menu, last => open(last ? 'last' : 'first'), close);
  menu.addEventListener('click', event => {
    if (event.target.closest('[role="menuitem"]')) close();
  });
  scope.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    close({ restoreFocus: true });
  });
  bindOutsideDismiss([menu, button], () => close());
}

/* 分级开关由 ui.js 直接改内存 state，中转站收不到任何事件——必须由那边显式喊一声。
   收藏缓存一并作废：它按当时的锁态映射过 access 标记。 */
export function refreshRelayAccess() {
  if (!workspaceReady) return;
  settleRelayMotion();
  invalidateFavorites();
  renderWarehouse({ motion: false });
  refreshComposeAccess();
}

// 手机抽屉合拢时，隐藏列表让出开栏所需的主线程。点开抽屉或转到宽屏立即绘制。
// 已经打开过或已经收栏时，迟到的空闲回调无事可做。
let shelfBound = false, shelfPending = false;
function mountShelf() {
  if (!panels || shelfBound || !isRelayRailOpen()) return;
  warehouseRoot.querySelector('#relaySourcePending')?.remove();
  shelfBound = true;
  renderWarehouse({ motion: false });
  bindWarehouse();
}
function prepareShelf() {
  if (!panels || shelfBound) return;
  if (!warehouseRoot.querySelector('#relaySourceDrawer').hidden) { mountShelf(); return; }
  if (shelfPending) return;
  shelfPending = true;
  const draw = () => { shelfPending = false; mountShelf(); };
  requestAnimationFrame(() => {
    if (window.requestIdleCallback) window.requestIdleCallback(draw, { timeout: 320 });
    else requestAnimationFrame(draw);
  });
}

// 入口按下就发起并行请求，和侧栏展开、编辑器布局重叠。收录复制不加载 Vue。
let panels, panelRequest, moduleRequest;
function requestPanels() {
  if (moduleRequest) return moduleRequest;
  // 备份按钮只在面板挂载后可用。与面板并行准备，避免首屏和详情选词承担备份代码。
  moduleRequest = Promise.all([
    loadVuePanel(() => import('../community/generated/relay.js'), 'relay'),
    import('./tag-relay-panels.js'),
  ]);
  moduleRequest.catch(() => { moduleRequest = null; });
  return moduleRequest;
}
function loadPanels(pressed) {
  if (panels || panelRequest || (!pressed && !isRelayRailOpen())) return;
  const scope = relayScope(), retry = scope.querySelector('#relayPanelRetry');
  if (document.activeElement === retry) scope.querySelector('#tagRelayRailClose').focus({ preventScroll: true });
  if (!retry.hidden) {
    for (const hint of scope.querySelectorAll('.tag-relay-output-pending')) hint.textContent = uiText('正在重新加载…');
  }
  retry.hidden = true;
  panelRequest = requestPanels().then(([{ mountRelay }, features]) => {
    // 请求在抬手前完成时，可先布置隐藏的输出和菜单。取消手势或收栏后放弃挂载。
    if (!isRelayRailOpen() && !pressed?.()) return;
    const views = mountRelay(scope);
    attachComposePanels(views, features);
    panels = views;
    if (isRelayRailOpen()) prepareShelf();
  }).catch(error => {
    retry.hidden = false;
    for (const hint of scope.querySelectorAll('.tag-relay-output-pending')) hint.textContent = uiText('未能加载，请点上方的「重试加载」');
    if (isRelayRailOpen()) void toastLoadFailure(error, uiText('中转站面板加载失败，可重试。当前输入仍可编辑'));
  }).finally(() => { panelRequest = null; });
}

// 详情选词、挑画师也能直接加入当前方案；收栏时无需请求 Vue。
function prepareWorkspace() {
  if (workspaceReady) return;
  warehouseRoot = railPaneRoot('warehouse');
  relayScope().querySelector('#relayPanelRetry').onclick = () => loadPanels();
  setupRelayCompose(railPaneRoot('compose'), storeReady);
  bindMobileDrawer();
  workspaceReady = true;
}

export function setupTagRelay() {
  if (storeReady) return;
  setupTagRelayRail();
  storeReady = setupRelayStore().catch(error => {
    console.warn('[relay] 初始化失败', error);
    toast(uiText('未能读取中转站，打开后请检查方案'), '!');
  });
  // 记忆停靠的编辑器只生成一次。存储和 Vue 提前准备，界面文案在本页语言确定后再装配。
  if (globalThis.__atlasUi?.requested) {
    if (isRelayRailOpen()) requestPanels();
    return bindRelay;
  }
  bindRelay();
}

function bindRelay() {
  configureRelayCompose({ onSourcesChange: syncShelfInPlanMarks, prepare: prepareWorkspace });
  const warmStyles = () => { void loadTagRelayStyles(); };
  const prepare = () => {
    const rail = relayScope();
    revealWhenStylesReady(rail, isTagRelayStylesReady, loadTagRelayStyles, () => {
      if (isRelayRailOpen() && rail.getAttribute('aria-modal') === 'true') focusFirstIn(rail);
    });
    requestPanels();
    prepareWorkspace();
  };
  for (const id of ['#tagRelayBtn', '#tagRelayMenuLink']) {
    const trigger = document.querySelector(id);
    trigger?.addEventListener('pointerenter', warmStyles, { once: true, passive: true });
    trigger?.addEventListener('focusin', warmStyles, { once: true });
    trigger?.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      prepare();
      const { target, pointerId } = event;
      loadPanels(() => target.hasPointerCapture(pointerId) || trigger.matches(':active'));
    }, { passive: true });
    trigger?.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') prepare();
    });
  }
  setRailPaneRenderers({
    beforeOpen: prepare,
    warehouse() {
      prepareWorkspace();
      loadPanels();
      if (shelfBound) renderWarehouse();
      else prepareShelf();
    },
    compose() { prepareWorkspace(); loadPanels(); renderCompose({ opening: true }); },
  });
  subscribeRelay((_, meta) => {
    const changed = meta?.changed || 'all';
    if (changed === 'all' || changed === 'inbox') renderRelayChrome();
    // 方案与历史由 compose 自己订阅。写草稿时不重复重画编辑器。
    if (workspaceReady && (changed === 'all' || changed === 'inbox')) markRailDirty('inbox');
  });
  renderRelayChrome();
  if (isRelayRailOpen()) {
    prepare();
    markRailDirty('all');
  }
}

/* 中转站在主站里的接线层：浮钮计数 + 侧栏各分区的装配。
   状态与持久化在 tag-relay-store.js，词条→快照的转换在 tag-relay-snapshot.js，
   纯计算在 tag-relay-core.js，侧栏外壳在 tag-relay-rail.js。

   入库是「复制即入库」（见 copy.js 里 recordCopiedEntry 的调用点），
   详情选词可直接加入当前方案，精确片段与完整词条共用素材快照。 */

import { isEntryAccessBlocked, isEntryNsfw, isR18gEntry } from './access.js';
import { normalizeSearchMatchText } from './search.js';
import { inBatches } from './view-work.js';
import { findCodexMeta } from './data.js';
import { buildFavoritesCodex } from './fav-codex.js';
import { subscribeFavoritesChanges } from './favorites-backup.js';
import { toast } from './feedback.js';
import { bindOutsideDismiss } from './modal.js';
import { hasEntryImage, thumbUrl } from './media.js';
import { requestRelayAction } from './tag-relay-action.js';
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
  renderComposeCounters,
  refreshComposeAccess,
  setComposeSyncListener,
  setupRelayCompose,
} from './tag-relay-compose.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { commitRelay, relayInbox, relayState, setupRelayStore, subscribeRelay } from './tag-relay-store.js';
import { renderRelayList, settleRelayMotion } from './tag-relay-motion.js';
import { animateUi, cancelUiMotion } from './ui-motion.js';

let relayBound = false;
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
let favoriteComposing = false;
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

function applyChipInPlan(chip, entry, inPlan) {
  chip.classList.toggle('is-in-plan', inPlan);
  const existing = chip.querySelector('.tag-relay-chip-in');
  if (inPlan && !existing) {
    const tick = document.createElement('span');
    tick.className = 'tag-relay-chip-in';
    tick.textContent = '✓';
    tick.setAttribute('aria-hidden', 'true');
    const main = chip.querySelector('.tag-relay-chip-main');
    if (main) main.after(tick);
    else chip.append(tick);
  } else if (!inPlan && existing) {
    existing.remove();
  }
}

function syncShelfInPlanMarks() {
  const list = warehouseRoot?.querySelector('#relaySourceList');
  if (!list) return;
  const active = activeChannelSourceKeys();
  for (const chip of list.children) {
    if (!chip._relayEntry) continue;
    applyChipInPlan(chip, chip._relayEntry, isEntryInActivePlan(chip._relayEntry, active));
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
    const channelWord = targetChannel === 'negative' ? '负面' : switchedToPositive ? '正向' : '当前方案';
    toast(`#${existing.name} 已在${channelWord}中${mobile ? '' : '，已定位'}`);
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
  if (added && switchedToPositive) toast(`已切回正向加入 #${added.name}`, '✓');
  return added;
}

function setMobileShelf(open, restoreFocus = false) {
  const mobile = mobileShelfQuery?.matches;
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
  const label = peek ? '展开素材' : '收起素材';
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

/* 素材芯片：30px 高、宽随标题自适应，440px 的栏一行放得下 2~3 个。
   原先一条占 100px（42px 缩略图 + 28px 常驻按钮行 + 边距），一屏只看得到 4 条，
   而那行 tag 预览还是被省略号截断的——真正承载信息的只有中间 37px。
   ⚠ 单击主体加入完整词条；带负向的条目另有一个小「负」键，避免把仅负向藏在菜单里。
      每次加入后的 toast 都提供撤销。 */
function sourceItem(entry, { removable = true, activeKeys = activeChannelSourceKeys() } = {}) {
  const locked = snapshotLocked(entry);
  const inPlan = !locked && isEntryInActivePlan(entry, activeKeys);
  const suffix = entry.scope === 'selection' ? ' · 选段' : entry.channel?.endsWith('negative') ? ' · 负面' : '';
  const visibleTitle = locked ? '已锁定的成人内容' : entry.title + suffix;
  const hasNegative = !locked && Boolean(String(entry.negative || '').trim());

  const chip = document.createElement('div');
  chip.className = locked ? 'tag-relay-chip is-locked' : 'tag-relay-chip';
  chip.dataset.relayMotionKey = entry.key;
  chip._relayEntry = entry;

  /* ⚠ 主体是 div + role=button，不是 <button>：Chrome 里按钮会吞掉拖拽手势，
     dragstart 根本不会发出来，芯片就成了"看着能拖、拖了没反应"。
     draggable 只挂主体、不挂外壳：外壳里还有「负」和「×」两颗真按钮，
     挂外壳会把它们也变成拖拽把手。 */
  const main = document.createElement('div');
  main.className = 'tag-relay-chip-main';
  main.draggable = !locked;
  if (!locked) {
    main.classList.add('ui-press');
    main.setAttribute('role', 'button');
    main.tabIndex = 0;
  }
  main.title = locked ? '重新开启对应内容权限后可继续使用' : visibleTitle + '　·　点一下加入方案，也可以直接拖上去';
  if (!locked && entry.scope === 'selection') main.title += '\n' + (entry.prompt || entry.negative || '').slice(0, 240);

  /* 缩略图缩成 16px 圆点：它在这里只是视觉锚点，42px 的图在芯片里没有位置。 */
  const dot = document.createElement('span');
  dot.className = 'tag-relay-chip-dot';
  if (!locked && entry.image) dot.style.backgroundImage = 'url("' + entry.image + '")';
  /* 没图时显示 '#'：和编辑区块名前那个 '#' 是同一个记号。 */
  else dot.classList.add('is-blank');

  const name = document.createElement('span');
  name.className = 'tag-relay-chip-name';
  name.textContent = visibleTitle;
  main.append(dot, name);

  if (!locked) {
    main.onclick = () => addFromShelf(entry, main);
    main.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      addFromShelf(entry, main);
    };
  }
  chip.append(main);
  if (inPlan) applyChipInPlan(chip, entry, true);

  if (hasNegative) {
    const negative = document.createElement('button');
    negative.type = 'button';
    negative.className = 'tag-relay-chip-negative ui-press';
    negative.textContent = '负';
    negative.title = '只把这条的负面提示词加入方案';
    negative.setAttribute('aria-label', `只把${visibleTitle}的负面提示词加入方案`);
    negative.onclick = () => addFromShelf(entry, negative, { negativeOnly: true });
    chip.append(negative);
  }

  if (!locked) {
    let dragging = false;
    main.addEventListener('dragstart', event => {
      dragging = true;
      event.dataTransfer.effectAllowed = 'copy';
      /* 载荷带整条快照：收藏来源的条目不在 relayInbox 里，接收方按 key 回查会落空。 */
      event.dataTransfer.setData(RELAY_SOURCE_MIME, JSON.stringify(entry));
      event.dataTransfer.setData('text/plain', entry.title || '');
      requestAnimationFrame(() => { if (dragging && chip.isConnected) chip.classList.add('is-dragging'); });
    });
    main.addEventListener('dragend', () => { dragging = false; chip.classList.remove('is-dragging'); });
  }

  /* 收藏来源不给「移出」：那会让人以为是在取消收藏。 */
  if (removable) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'tag-relay-chip-x ui-press';
    remove.textContent = '×';
    remove.setAttribute('aria-label', '从最近复制移除' + visibleTitle);
    remove.onclick = async () => {
      const result = await commitRelay(next => removeInboxEntry(next, entry.key), { changed: 'inbox' });
      if (!result.ok) return;
      toast('已移出最近复制：' + visibleTitle, '−');
    };
    chip.append(remove);
  }
  return chip;
}

/* ⚠ 独立工作台那版在这里往共享的 atlasState 里写 codexes / favs / media 来做引导——
   那是因为独立页的 state 是空壳。并进主站后这些全是活的，照搬会在用户点一下
   「收藏」页签的瞬间冲掉正在跑的法典索引和收藏集。所以引导那半段整段删掉，
   只留下「收藏词条 → 中转站快照」的映射。 */
function favoriteChip(entry, codex, activeKeys) {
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
  return sourceItem(snapshot, { removable: false, activeKeys });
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
    const active = activeChannelSourceKeys();
    list.append(...items.slice(start, start + SHELF_BATCH).map(entry => favoriteChip(entry, favorites, active)));
    scheduleMoreFavorites();
  });
}

// 遍历已回源的收藏，独立于 DOM 挂载进度。标题检索不生成提示词快照，也不走主站搜索或统计。
async function filterShelfFavorites({ edited = false } = {}) {
  favoriteFilter?.abort();
  // 慢书到达时使用上一次已提交的查询。输入框里可能还是输入法候选串。
  if (edited) favoriteQuery = normalizeSearchMatchText(warehouseRoot.querySelector('#relayFavoriteQuery').value);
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
        if (!normalizeSearchMatchText(title).includes(query) || isEntryAccessBlocked(entry)) return;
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
  const box = warehouseRoot.querySelector('#relayFavoriteFind');
  if (box.hidden === !open) return;
  const button = warehouseRoot.querySelector('#relayFavoriteFindBtn');
  const input = warehouseRoot.querySelector('#relayFavoriteQuery');
  box.hidden = !open;
  warehouseRoot.querySelector('.tag-relay-source-tabs').hidden = open;
  button.setAttribute('aria-expanded', String(open));
  button.title = open ? '退出查找' : '查找收藏标题';
  button.setAttribute('aria-label', button.title);
  button.querySelector('svg').toggleAttribute('hidden', open);
  button.querySelector('span').hidden = !open;
  if (!open) {
    input.value = '';
    favoriteQuery = '';
    favoriteComposing = false;
    favoriteFilter?.abort();
    if (matchedFavorites && sourceMode === 'favorites') void filterShelfFavorites({ edited: true });
  }
  if (focus) (open ? input : button).focus({ preventScroll: true });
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
        entries.push(entry);
      }
      favorites = { ...codex, entries };
    } else favorites = codex;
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
    toast('收藏加载失败，重新进入收藏可重试', '!');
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
  for (const button of warehouseRoot?.querySelectorAll('[data-relay-source]') || []) {
    const on = button.dataset.relaySource === next;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  /* 面板只有一个，两个页签共用。aria-label 不跟着换的话，读屏进到面板里
     永远听到同一个名字，分不清现在看的是「最近复制」还是「收藏」。 */
  const panel = warehouseRoot?.querySelector('#relaySourcePanel');
  const activeTab = warehouseRoot?.querySelector(`[data-relay-source="${next}"]`);
  /* ⚠ 不能再用 textContent：页签里现在嵌了计数徽标，会读成「最近复制5」 */
  if (panel && activeTab) panel.setAttribute('aria-label', activeTab.dataset.sourceLabel || activeTab.textContent.trim());
  /* 每次切过来都重建：favorites.js 的 emitFavoritesChanged 只覆盖得到订阅的场景，
     缓存着仍可能显示上一次的收藏。buildFavoritesCodex 用的是已缓存的法典，重建很便宜。 */
  resetFavorites();
  renderWarehouse();
  animateUi(panel, [{ opacity: .35, translate: `${direction * 12}px 0` }, { opacity: 1, translate: '0 0' }]);
}

function renderWarehouse({ motion = true } = {}) {
  if (!warehouseRoot) return;
  finishShelfMotion();
  const list = warehouseRoot.querySelector('#relaySourceList');
  const empty = warehouseRoot.querySelector('#relaySourceEmpty');
  const status = warehouseRoot.querySelector('#relaySourceStatus');
  if (!list || !empty) return;
  const fav = sourceMode === 'favorites';
  if (fav && !favorites && !favoritesRequest && !favoritesFailed && isRelayRailOpen()) {
    void loadFavorites();
    return;
  }
  const favoritesLoading = Boolean(favoritesRequest || favoriteFilter);
  /* inbox 的规范顺序已是新的在前（schema v2），这里不再反转 */
  const items = fav ? (favoriteEntries() || []) : relayInbox();
  list.dataset.total = String(items.length);
  if (fav && favorites && items === renderedFavorites) {
    if (list.children.length < Math.min(SHELF_BATCH, items.length)) {
      const active = activeChannelSourceKeys();
      list.append(...items.slice(list.children.length, SHELF_BATCH).map(entry => favoriteChip(entry, favorites, active)));
      list.hidden = false;
    }
    syncShelfInPlanMarks();
  } else {
    const activeKeys = activeChannelSourceKeys();
    const nodes = fav ? items.slice(0, SHELF_BATCH).map(entry => favoriteChip(entry, favorites, activeKeys))
      : items.map(entry => sourceItem(entry, { activeKeys }));
    renderRelayList(list, nodes, { group: sourceMode, motion });
    renderedFavorites = fav && favorites ? items : null;
  }
  warehouseRoot.querySelector('#relayFavoriteFindBtn').hidden = !fav;
  warehouseRoot.querySelector('.tag-relay-source-menu-wrap').hidden = fav;
  warehouseRoot.querySelector('#relayFavoriteHits').textContent = fav && matchedFavorites ? items.length + ' 项' : '';
  empty.hidden = items.length !== 0 || (fav && favoritesLoading);
  /* 空态一屏化后压成一行纯文本（原先是 b + small 两行，占地方）。 */
  empty.textContent = fav
    ? (favoritesFailed && !favorites?.entries.length ? '收藏加载失败，刷新页面重试。'
      : matchedFavorites ? '未找到匹配的收藏标题。' : '还没有收藏。点卡片标题旁的 ☆ 收藏词条。')
    : '还没有复制过词条。复制的提示词会自动出现在这里。';
  /* 条数长在页签徽标上（说的就是那一格里有多少条）；这行只留"正在读取"这类真状态，
     空着就不占位（CSS :empty）。原先它和栏头那份「N 条」是同一个数字的第二遍。 */
  if (status) status.textContent = fav && favoritesRequest ? '正在读取跨法典收藏…'
    : fav && favoritesFailed && favorites?.entries.length ? '部分来源未加载，重新进入收藏可重试' : '';
  const inboxCount = relayScope().querySelector('#relayInboxCount');
  if (inboxCount) {
    const total = relayInbox().length;
    inboxCount.textContent = total ? (total > 99 ? '99+' : String(total)) : '';
  }
  const mobileCount = relayScope().querySelector('#relayMobileSourceCount');
  if (mobileCount) mobileCount.textContent = relayInbox().length ? `最近复制 ${relayInbox().length} · 收藏` : '复制过的词条会出现在这里';
  /* 「清空最近复制」回到素材分区自己的「⋯」里：它的对象是这个货架，不是方案。 */
  const clear = relayScope().querySelector('#tagRelayClear');
  if (clear) {
    clear.disabled = fav || relayInbox().length === 0;
  }
  scheduleShelfMeasure();
}

function renderRelayChrome() {
  const count = relayInbox().length;
  const badge = document.querySelector('#tagRelayCount');
  if (badge) {
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
  }
  const button = document.querySelector('#tagRelayBtn');
  if (button) {
    const label = count ? `Tag 中转站 · ${count} 条` : '打开 Tag 中转站';
    button.title = label;
    button.setAttribute('aria-label', label);
  }
  const menuHint = document.querySelector('#tagRelayMenuLink small');
  if (menuHint) menuHint.textContent = count ? `${count} 条在库` : '打开中转站';
  /* 栏头那份「N 条」已撤：它和旁边方案的「· N」（块数）含义不同却并排，
     而同一个素材数还同时出现在浮钮角标和素材页签上，一共三处。 */
}

function bindWarehouse() {
  if (!warehouseRoot) return;
  const find = warehouseRoot.querySelector('#relayFavoriteFind');
  const query = warehouseRoot.querySelector('#relayFavoriteQuery');
  warehouseRoot.querySelector('#relayFavoriteFindBtn').addEventListener('click', () => setFavoriteFind(find.hidden));
  query.addEventListener('compositionstart', () => { favoriteComposing = true; });
  query.addEventListener('input', event => {
    if (!find.hidden && !favoriteComposing && !event.isComposing) void filterShelfFavorites({ edited: true });
  });
  query.addEventListener('compositionend', () => {
    favoriteComposing = false;
    if (!find.hidden) void filterShelfFavorites({ edited: true });
  });
  warehouseRoot.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || find.hidden) return;
    event.stopPropagation();
    if (event.defaultPrevented || event.isComposing || favoriteComposing || event.keyCode === 229) return;
    event.preventDefault();
    setFavoriteFind(false);
  });
  mobileShelfQuery = window.matchMedia('(max-width:600px)');
  const mobileToggle = warehouseRoot.querySelector('#relayMobileSources');
  mobileToggle?.addEventListener('click', () => setMobileShelf(mobileToggle.getAttribute('aria-expanded') !== 'true'));
  mobileShelfQuery.addEventListener('change', () => {
    const drawer = warehouseRoot.querySelector('#relaySourceDrawer');
    const focusHidden = mobileShelfQuery.matches && drawer?.contains(document.activeElement);
    setMobileShelf(false, focusHidden);
    if (!mobileShelfQuery.matches && document.activeElement === mobileToggle) warehouseRoot.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  });
  relayScope().addEventListener('focusin', event => {
    if (shelfInsertions && event.target.matches?.('.relay-editor-input')) return;
    if (mobileShelfQuery.matches && warehouseRoot.classList.contains('is-mobile-open') && !warehouseRoot.contains(event.target)) setMobileShelf(false);
  });
  relayScope().addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || !mobileShelfQuery.matches || !warehouseRoot.classList.contains('is-mobile-open')) return;
    if (!warehouseRoot.querySelector('#relaySourceMenu')?.hidden) return;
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
  for (const id of ['#relaySourceList', '#relaySourcePanel']) {
    warehouseRoot.querySelector(id).addEventListener('scroll', scheduleMoreFavorites, { passive: true });
  }
  warehouseRoot.querySelector('#relaySourceList').addEventListener('focusin', scheduleMoreFavorites);
  setMobileShelf(false);
  /* 货架默认收起（is-peek），只露前两行；这颗钮来回切。 */
  const zone = warehouseRoot;
  const shelfToggle = relayScope().querySelector('#relayShelfToggle');
  if (shelfToggle && zone) {
    shelfToggle.addEventListener('click', toggleShelf);
  }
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
  for (const button of warehouseRoot.querySelectorAll('[data-relay-source]')) {
    button.addEventListener('click', () => setSourceMode(button.dataset.relaySource));
  }
  warehouseRoot.querySelector('.tag-relay-source-tabs')?.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...warehouseRoot.querySelectorAll('[data-relay-source]')];
    if (!tabs.length) return;
    const current = Math.max(0, tabs.indexOf(document.activeElement));
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault();
    setSourceMode(tabs[next].dataset.relaySource);
    tabs[next].focus();
  });
  /* 备份恢复、跨标签页，以及同页点星标（favorites.js 现在会发 emitFavoritesChanged）
     都走这一条；切页签时的重建是兜底，两者都留着。
     ⚠ scope 只接受 atlas / community，传别的会静默返回空函数。 */
  subscribeFavoritesChanges('atlas', () => {
    invalidateFavorites();
  });
  document.addEventListener('community:updated', invalidateFavorites);
  bindSourceMenu();
  relayScope().querySelector('#tagRelayClear')?.addEventListener('click', async event => {
    const count = relayInbox().length;
    if (!count) return;
    const accepted = await requestRelayAction({
      title: '清空最近复制？',
      message: `${count} 条素材会移出中转站，已有方案不会受影响。`,
      confirmLabel: '确认清空',
      danger: true,
      trigger: relayScope().querySelector('#relaySourceMenuBtn'),
    });
    if (!accepted) return;
    const result = await commitRelay(next => clearInbox(next), { changed: 'inbox' });
    if (!result.ok) return;
    toast('已清空最近复制', '✓');
  });
}

/* 素材分区的「⋯」：和栏头那颗方案菜单同一套开合规矩（Esc / 方向键 / 点外部收起）。 */
function bindSourceMenu() {
  const scope = relayScope();
  const button = scope.querySelector('#relaySourceMenuBtn');
  const menu = scope.querySelector('#relaySourceMenu');
  if (!button || !menu) return;
  const items = () => [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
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
  button.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    open(event.key === 'ArrowUp' ? 'last' : 'first');
  });
  menu.addEventListener('click', event => {
    if (event.target.closest('[role="menuitem"]')) close();
  });
  menu.addEventListener('keydown', event => {
    const list = items();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ restoreFocus: true });
      return;
    }
    if (!list.length) return;
    if (event.key === 'Tab') {
      setTimeout(() => close(), 0);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = Math.max(0, list.indexOf(document.activeElement));
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? list.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next].focus({ preventScroll: true });
  });
  scope.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close({ restoreFocus: true });
  });
  bindOutsideDismiss([menu, button], () => close());
}

/* 分级开关由 ui.js 直接改内存 state，中转站收不到任何事件——必须由那边显式喊一声。
   收藏缓存一并作废：它按当时的锁态映射过 access 标记。 */
export function refreshRelayAccess() {
  settleRelayMotion();
  invalidateFavorites();
  renderWarehouse({ motion: false });
  refreshComposeAccess();
  renderCompose({ motion: false });
}

export async function setupTagRelay() {
  await setupRelayStore();
  setupTagRelayRail();
  warehouseRoot = railPaneRoot('warehouse');
  setComposeSyncListener(syncShelfInPlanMarks);
  setupRelayCompose(railPaneRoot('compose'));
  setRailPaneRenderers({ warehouse: renderWarehouse, compose: renderCompose });
  if (!relayBound) {
    relayBound = true;
    bindWarehouse();
    /* 状态变了由 store 广播：角标永远更新（它是入库唯一的即时反馈），
       列表只打脏标记，等侧栏开着或切过去才真画。
       ⚠ 编排页签上的块数同属「角标」：在素材页签点「加入方案」时 compose 不是当前
       页签，flush() 会直接跳过，只有这里无条件跑才对得上「不切页签，计数体现在页签上」。 */
    subscribeRelay((_, meta) => {
      renderRelayChrome();
      renderComposeCounters();
      markRailDirty(meta?.changed || 'all');
    });
  }
  relayState();
  renderRelayChrome();
  renderComposeCounters();
  renderWarehouse();
}

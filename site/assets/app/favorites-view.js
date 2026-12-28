import { t as uiText, uiMsg } from './ui-language.js';
/* 收藏夹界面。来源和权限仍由活词条决定，snap 不参与展示或计数。 */
import { state } from './state.js';
import { encodePathCode } from './path-code.js';
import { setBrowsePath } from './browse-state.js';
import { hasPartialFavoriteSources } from './pending-search.js';
import { compileSearchState, hasActiveSearchState } from './search-state.js';
import { updateSearchClear } from './utils.js';
import { isEntryAccessBlocked } from './access.js';
import { isContentBlocked, subscribeContentBlocking } from './content-blocking.js';
import { thumbUrl } from './media.js';
import { toast } from './feedback.js';
import { animateUi, bindChipRail, cancelUiMotion } from './ui-motion.js';
import { readPreference, writePreference } from './preferences-storage.js';
import { bindBackdropDismiss, bindOutsideDismiss, focusFirstIn, trapFocus, configureMask, openMask, closeMask, isGlobalShortcutBlocked, topInteractionLayer } from './modal.js';
import { createSelectMenu } from './select-menu.js';
import { registerHistoryLayer, openHistoryLayer, closeHistoryLayer, forgetHistoryLayer, discardHistoryLayer, topHistoryLayerId } from './browser-history.js';
import { librarySnapshot, commitLibrary, subscribeLibrary, undoFailureMessage } from './favorites-library-store.js';
import { PRESET_FOLDERS, createFolder, renameFolder, deleteFolder, removeLibraryItems, setFolderMembership, FavoritesLibraryError } from './favorites-library-core.js';
import { favoritesMigrationOffer } from './favorites-origin-migration.js';
import { accountSlot } from './account-slots.js';
import { createFavoritesPanels } from './favorites-panels.js';
import { FOLDER_ICON, quickFolders, addQuickMembership, undoQuickMemberships, createQuickReview } from './favorites-quick.js';
import { loadFavoritesLibraryStyles } from './lazy-styles.js';

const actions = {
  applyFilter: () => {},
  refreshFavoritesView: () => {},
  openBackup: () => {},
  updateRoute: () => {},
  getEntries: () => state.codex?.entries || [],
  prepareEntries: async () => {},
  entryKey: entry => (entry?._srcCodexId || state.codex?.id || '') + ':' + (entry?.id || ''),
};
const IDS = { drawer: 'favoritesDrawer', quick: 'favoritesQuick', organize: 'favoritesOrganize', dialog: 'favoritesDialog', selection: 'favoritesSelection' };
const DRAG_TYPE = 'application/x-novelai-favorite-keys';
const GUIDE_KEY = 'fadian-favorites-organize-guide-v1';
let guideSeen;
const byId = id => document.getElementById(id);
const clone = value => JSON.parse(JSON.stringify(value));
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const entryKey = entry => actions.entryKey(entry);
const selectedKeys = () => {
  const shown = new Set((state.list || []).map(entryKey));
  return [...(state.favSelected || [])].filter(key => shown.has(key) && visibleIndex().has(key));
};
const layerOpen = id => Boolean(byId(id)?.classList.contains('show'));
let bound = false;
let wasActive = false;
let narrow = false;
let railHome = null;
let memo = null;
subscribeContentBlocking(() => {
  memo = null;
  if (!bound) return;
  // 普通法典的整理窗口同样由当前可见索引驱动，不能只等收藏墙下一次渲染。
  refreshOpenOrganize({ sourcesChanged: true });
  if (state.favSelecting) {
    state.favSelected = new Set(selectedKeys());
    updateCardSelections();
    renderBatchBar();
  }
});
let panels, folderDialog;
let organizeSession = 0;
let shortcut = false;
let organizeKeys = [];
let organizeFolder = '';
let organizeRequestSeq = 0;
let review;
let sortMenu = null;
let menuTrigger = null;
let mutationBusy = false;
let batchBusy = false;
let folderNavigationSeq = 0;
const openers = new Map();
const selectionInert = new WeakMap();
const selectionSemantics = new WeakMap();
const motionElements = new Map();
let railEntered = false;

function favoriteMotion(node, frames, options) {
  if (document.visibilityState === 'hidden') return;
  const animation = animateUi(node, frames, options);
  if (!animation) return;
  motionElements.set(node, animation);
  const release = () => { if (motionElements.get(node) === animation) motionElements.delete(node); };
  animation.finished.then(release, release);
}
function stopFavoriteMotion(node) {
  cancelUiMotion(node);
  motionElements.delete(node);
}
function syncMotionVisibility() {
  const hidden = document.visibilityState === 'hidden';
  document.documentElement.classList.toggle('favorites-motion-paused', hidden);
  if (hidden) for (const node of motionElements.keys()) stopFavoriteMotion(node);
}
function enterRail() {
  if (railEntered || !state.favoritesView || (narrow && !layerOpen(IDS.drawer))) return;
  railEntered = true;
  const rows = [...byId('favoritesRail').querySelectorAll('.favorites-folder-row')];
  rows.forEach((row, index) => {
    const delay = Math.min(index * 18, 108), duration = delay + 132;
    // animateUi 固定 fill:none，等待要放进帧内，否则延迟期间会先亮再闪回首帧。
    favoriteMotion(row, [{ opacity: 0, translate: '0 4px', offset: 0 },
      { opacity: 0, translate: '0 4px', offset: delay / duration },
      { opacity: 1, translate: '0 0', offset: 1 }], { duration });
  });
}

export function setFavoritesViewActions(next = {}) { Object.assign(actions, next); }
export function invalidateOrganizeRequest() { organizeRequestSeq++; }

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(text, className = '', handler) {
  const node = element('button', className, text);
  node.type = 'button';
  if (handler) node.addEventListener('click', handler);
  return node;
}
// 换了网址、这台浏览器还没找回过旧网址收藏：用过一次（找回或确认旧网址没有）之前，收藏里一直给入口。
// 按钮只带 data 属性，点击由 favorites-origin-migration.js 在根节点委托处理。
function moveOffer() {
  return document.body.classList.contains('local-edition') ? null : favoritesMigrationOffer();
}
function moveControls(className = 'panel-action is-primary') {
  const start = button(uiText('找回旧收藏'), className);
  start.dataset.favoritesMigrationStart = '';
  const feedback = element('p', 'favorites-move-feedback');
  feedback.dataset.favoritesMigrationFeedback = '';
  feedback.setAttribute('role', 'status');
  feedback.setAttribute('aria-live', 'polite');
  feedback.hidden = true;
  return [start, feedback];
}
function library() { return librarySnapshot(); }

export const favoritesFolderCode = (folder = state.favFolder) => folder === '_unsorted' ? '_unsorted'
  : encodePathCode([library().folders.find(item => item.id === folder)?.name].filter(Boolean));
const resolveFavoriteFolder = code => code === '_unsorted' ? code
  : library().folders.find(folder => encodePathCode([folder.name]) === code)?.id || '';

let folderHistoryActive = false;
export function restoreFavoritesRoute(route) {
  folderHistoryActive = false;
  state.favFolder = resolveFavoriteFolder(route?.folderCode || '');
  state.favSource = route?.favSource || '';
  state.favSort = ['recent', 'oldest', 'title'].includes(route?.favSort) ? route.favSort : 'recent';
}

function folders() { return [...library().folders].sort((a, b) => a.order - b.order || compareText(a.id, b.id)); }

/* 一个索引服务全部计数；每次来源、权限、屏蔽或库变更后才重新计算。 */
function viewIndex(entries = actions.getEntries() || []) {
  const doc = library();
  if (memo?.doc === doc && memo.entries === entries && memo.codexes === state.codexes
      && memo.nsfw === state.allowNsfw && memo.r18g === state.allowR18g) return memo;
  const dates = new Map(doc.items.map(item => [item.key, item.addedAt]));
  const keys = new Map();
  const visible = new Map();
  for (const entry of entries) {
    const key = entryKey(entry);
    keys.set(entry, key);
    if (dates.has(key) && !isEntryAccessBlocked(entry) && !isContentBlocked(entry)) visible.set(key, entry);
  }
  const members = new Map(doc.folders.map(folder => [folder.id, new Set()]));
  const assigned = new Set();
  const itemFolders = new Map();
  for (const relation of doc.memberships) {
    const group = members.get(relation.folderId);
    if (!group || !dates.has(relation.itemKey) || group.has(relation.itemKey)) continue;
    group.add(relation.itemKey);
    assigned.add(relation.itemKey);
    if (!itemFolders.has(relation.itemKey)) itemFolders.set(relation.itemKey, []);
    itemFolders.get(relation.itemKey).push(relation.folderId);
  }
  // 夹子多时，逐夹展开整张可见表会反复复制数十万对键值。沿可见顺序一次选定封面和条数。
  const counts = new Map([['', visible.size]]);
  const covers = new Map();
  let unsorted = visible.size;
  if (itemFolders.size) {
    for (const [key, entry] of visible) {
      const ids = itemFolders.get(key);
      if (!ids) continue;
      unsorted--;
      for (const id of ids) {
        if (!covers.has(id)) covers.set(id, entry);
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
  }
  counts.set('_unsorted', unsorted);
  memo = { doc, entries, codexes: state.codexes, nsfw: state.allowNsfw, r18g: state.allowR18g,
    visible, members, assigned, itemFolders, dates, keys, counts, covers };
  return memo;
}
// 大批同步时先计算新条目的可见范围。落地仍经 viewIndex 核对库、书目和权限。
export function prepareFavoritesIndex(entries) {
  viewIndex(entries);
}
function visibleIndex() { return viewIndex().visible; }
export function countVisible(keys) {
  const visible = visibleIndex();
  return [...new Set(keys || [])].reduce((total, key) => total + Number(visible.has(key)), 0);
}
function inCurrentFolder(index, key, id = state.favFolder) {
  return !id || (id === '_unsorted' ? !index.assigned.has(key) : index.members.get(id)?.has(key));
}
function folderCount(id) {
  return viewIndex().counts.get(id || '') || 0;
}
// 只改变预制夹的显示值，保留排序、存储、文件、URL 及用户改名后的原值。
function folderLabel(folder) {
  if (!folder) return '';
  return PRESET_FOLDERS.some(row => row.id === folder.id && row.name === folder.name) ? uiText(folder.name) : folder.name;
}
function folderTitle() {
  if (!state.favFolder) return uiText('全部');
  if (state.favFolder === '_unsorted') return uiText('未分类');
  return folderLabel(library().folders.find(folder => folder.id === state.favFolder)) || uiText('全部');
}
// 同一轮复用同一份库索引和夹、来源、排序选择。先取屏蔽前范围，最后只对可见项排序。
export function favoriteSelection() {
  const index = viewIndex();
  const { favFolder, favSource, favSort } = state;
  const keyOf = entry => index.keys.get(entry) ?? entryKey(entry);
  function scope(list) {
    return list.filter(entry => {
      const key = keyOf(entry);
      return index.dates.has(key) && inCurrentFolder(index, key, favFolder)
        && (!favSource || entry._srcCodexId === favSource);
    });
  }
  function order(list) {
    const rows = [];
    for (const entry of list) {
      const key = keyOf(entry);
      if (!index.visible.has(key)) continue;
      rows.push({ entry, key, value: favSort === 'title' ? String(entry.title || '') : index.dates.get(key) });
    }
    rows.sort(({ key: a, value: left }, { key: b, value: right }) => {
      if (favSort === 'title') return left.localeCompare(right, 'zh-CN') || compareText(a, b);
      if (!left || !right) return left ? -1 : right ? 1 : compareText(a, b);
      return (favSort === 'oldest' ? compareText(left, right) : compareText(right, left)) || compareText(a, b);
    });
    return rows.map(row => row.entry);
  }
  return { scope, order };
}

export function filterFavoritesEntries(list) {
  if (!state.favoritesView) return list;
  const selection = favoriteSelection();
  return selection.order(selection.scope(list));
}

export function filterFavoritesScope(list) {
  return state.favoritesView ? favoriteSelection().scope(list) : list;
}

// 估高对整份列表执行，只查关系是否存在。实际挂载的少量卡片再按夹栏顺序取名称。
export function hasFolderBadge(entry) {
  const index = viewIndex();
  return index.assigned.has(index.keys.get(entry) ?? entryKey(entry));
}
export function folderBadges(entry) {
  const ids = new Set(viewIndex().itemFolders.get(entryKey(entry)) || []);
  return folders().filter(folder => ids.has(folder.id)).map(folder => ({ id: folder.id, name: folderLabel(folder) }));
}
function coverUrl(id) {
  const entry = viewIndex().covers.get(id);
  return entry?.image || entry?.images?.length ? thumbUrl(entry) : '';
}
function cover(id) {
  const url = coverUrl(id);
  if (!url) return element('span', 'favorites-folder-cover is-empty', '▢');
  const img = element('img', 'favorites-folder-cover');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = url;
  return img;
}
function routeChanged({ historyMode = 'replace', consumeLayer = false } = {}) {
  if (historyMode === 'folder') {
    actions.updateRoute({ historyMode: folderHistoryActive ? 'replace' : 'push', transition: 'filter', consumeLayer });
    folderHistoryActive = true;
  } else actions.updateRoute({ historyMode, consumeLayer });
}
function refreshList() {
  if (state.favoritesView) actions.applyFilter({ transition: 'filter' });
}
/* 归类、移出、删夹、改名只改卡片归属：沿用「不想看」的原地路径，离开当前夹的卡退场、
   后面的补位，滚动位置不动。换夹、换来源、换排序才是整屏重排，继续走 refreshList。 */
function refreshContent() {
  if (state.favoritesView) actions.applyFilter({ transition: 'blocking' });
}
async function refreshItems() {
  await actions.refreshFavoritesView({ transition: 'filter' });
}
/* 选夹是 route 导航。先折叠由本界面拥有的 transient 记录，避免
   selection → drawer → 选夹之后 Back 落到已经隐藏的选择模式记录。 */
async function collapseNavigationLayers() {
  for (let depth = 0; depth < 3; depth++) {
    const id = topHistoryLayerId();
    if (id !== IDS.drawer && id !== IDS.selection) break;
    if (id === IDS.drawer) closeLayerDirect(id);
    else clearSelectionDirect();
    await new Promise(resolve => {
      const onPop = () => queueMicrotask(resolve);
      window.addEventListener('popstate', onPop, { once: true });
      if (!closeHistoryLayer(id)) {
        window.removeEventListener('popstate', onPop);
        forgetHistoryLayer(id);
        resolve();
      }
    });
  }
}
async function changeFolder(id) {
  invalidateOrganizeRequest();
  const sequence = ++folderNavigationSeq;
  closeMenu();
  await collapseNavigationLayers();
  if (sequence !== folderNavigationSeq || !state.favoritesView) return;
  if (id && id !== '_unsorted' && !library().folders.some(folder => folder.id === id)) id = '';
  clearSelectionDirect();
  state.favFolder = id;
  setBrowsePath();
  routeChanged({ historyMode: 'folder' });
  refreshList();
}

function folderRow(id, title, system = false) {
  const row = element('div', 'favorites-folder-row');
  row.classList.toggle('is-active', (state.favFolder || '') === id);
  row.dataset.folderId = id;
  const open = button('', 'favorites-folder-open ui-press', () => changeFolder(id));
  open.title = title;
  open.setAttribute('aria-current', (state.favFolder || '') === id ? 'page' : 'false');
  open.append(system ? element('span', 'favorites-folder-cover is-empty', id ? '◇' : '▦') : cover(id));
  open.append(element('span', 'favorites-folder-name', title), element('span', 'favorites-count', String(folderCount(id))));
  row.append(open);
  if (!system) {
    const more = button('⋯', 'favorites-folder-more ui-press', () => openMenu(id, more));
    more.setAttribute('aria-label', uiText('管理「') + title + '」');
    more.setAttribute('aria-haspopup', 'menu');
    row.append(more);
    row.addEventListener('dragover', event => {
      if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      row.classList.add('is-drop-target');
    });
    row.addEventListener('dragleave', event => {
      if (!row.contains(event.relatedTarget)) row.classList.remove('is-drop-target');
    });
    row.addEventListener('drop', async event => {
      row.classList.remove('is-drop-target');
      if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      let keys;
      try { keys = JSON.parse(event.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
      if (!Array.isArray(keys)) return;
      keys = [...new Set(keys)].filter(key => visibleIndex().has(key));
      if (!keys.length) return;
      await joinFolder(keys, id, true, { drop: true });
    });
  }
  return row;
}
export function renderFavoritesRail({ updatingSources = false } = {}) {
  if (!bound) setupFavoritesView();
  syncFavoritesView();
  if (!state.favoritesView) return;
  const rail = byId('favoritesRail');
  if (!rail) return;
  // 只补来源时，收藏夹本身没有变化。保留原按钮、菜单和焦点，避免打断当前操作。
  if (updatingSources && rail.firstElementChild) {
    for (const row of rail.querySelectorAll('.favorites-folder-row')) {
      const id = row.dataset.folderId;
      row.querySelector('.favorites-count').textContent = String(folderCount(id));
      if (id && id !== '_unsorted') {
        const current = row.querySelector('.favorites-folder-cover');
        const next = cover(id);
        if (current.src !== next.src) current.replaceWith(next);
      }
    }
    return;
  }
  const scroll = rail.scrollTop;
  const active = byId('favoritesMenu')?.contains(document.activeElement) && rail.contains(menuTrigger) ? menuTrigger : document.activeElement;
  const activeRow = rail.contains(active) ? active.closest('[data-folder-id]')?.dataset.folderId : undefined;
  const activeMore = active?.classList.contains('favorites-folder-more');
  const activeCreate = active?.classList.contains('favorites-new-button');
  if (!byId('favoritesMenu').hidden && rail.contains(menuTrigger)) closeMenu();
  rail.replaceChildren(element('div', 'favorites-section-title', uiText('收藏空间')), folderRow('', uiText('全部'), true), folderRow('_unsorted', uiText('未分类'), true));
  const heading = element('div', 'favorites-section-head');
  heading.append(element('span', 'favorites-section-title', uiText('我的收藏夹')));
  const create = button(uiText('＋ 新建'), 'bar-btn favorites-new-button', () => openFolderDialog('', 'create', create));
  heading.append(create);
  rail.append(heading);
  for (const folder of folders()) rail.append(folderRow(folder.id, folderLabel(folder)));
  rail.scrollTop = scroll;
  if (activeRow !== undefined) {
    const row = [...rail.querySelectorAll('[data-folder-id]')].find(node => node.dataset.folderId === activeRow);
    row?.querySelector(activeMore ? '.favorites-folder-more' : '.favorites-folder-open')?.focus({ preventScroll: true });
  } else if (activeCreate) rail.querySelector('.favorites-new-button')?.focus({ preventScroll: true });
  enterRail();
}
function sortSelect() {
  sortMenu = createSelectMenu({
    label: uiText('收藏排序'), value: state.favSort || 'recent', className: 'favorites-sort is-pill',
    options: [{ value: 'recent', label: uiText('最近收藏') }, { value: 'oldest', label: uiText('最早收藏') }, { value: 'title', label: uiText('按标题') }],
    onChange: value => { state.favSort = value; routeChanged(); refreshList(); },
  });
  return sortMenu.element;
}
function toggleSelection() { state.favSelecting ? endSelection() : beginSelection(); }

function dismissOrganizeGuide() {
  byId('favoritesOrganizeGuide')?.remove();
}

function showOrganizeGuide(header, index) {
  if (!state.list?.length) { dismissOrganizeGuide(); return; }
  const existing = byId('favoritesOrganizeGuide');
  if (existing) {
    existing.classList.toggle('no-folders', !index.members.size);
    return;
  }
  guideSeen ??= Boolean(readPreference(GUIDE_KEY));
  if (guideSeen || state.favSelecting || !state.list.some(entry => index.visible.has(entryKey(entry)))) return;
  const guide = element('aside', 'favorites-organize-guide');
  guide.id = 'favoritesOrganizeGuide';
  guide.setAttribute('role', 'note');
  guide.classList.toggle('no-folders', !index.members.size);
  guide.innerHTML =
    '<span class="fav-guide-drag"><svg viewBox="0 0 52 28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">' +
      '<path d="M2 21V8h8l2.5 3H21v10Z" fill="var(--accent-soft)"/>' +
      '<path d="M24 15h7m-4-3-3 3 3 3" stroke-linecap="round"/>' +
      '<g><rect x="35" y="4" width="15" height="20" rx="3" fill="var(--card)"/><path d="m36 18 5-6 3 4 2-2 3 4"/><circle cx="46" cy="9" r="1"/></g></svg>' +
      ('<span class="fav-guide-drop">' + uiText('把卡片拖到左侧收藏夹，松手即可加入。') + '</span>') +
      ('<span class="fav-guide-create">' + uiText('在左侧新建收藏夹，再把卡片拖进去。') + '</span></span>') +
    '<span class="fav-guide-tap">' + FOLDER_ICON + (uiText('点卡片上的文件夹图标，选择收藏夹。') + '</span>') +
    '<span class="fav-guide-batch">' + FOLDER_ICON + (uiText('选好卡片，点下方「加入收藏夹」。') + '</span>');
  guide.append(button(uiText('知道了'), 'ui-press', dismissOrganizeGuide));
  header.append(guide);
  // 首次真正有收藏可看时才记。存储不可写时，本次打开页面也只提示一次。
  guideSeen = true;
  writePreference(GUIDE_KEY, '1', { announce: false });
}

export function renderFavoritesHeader({ updatingSources = false } = {}) {
  if (!bound) return;
  if (!state.favoritesView) return;
  const header = byId('favoritesHeader');
  const sourceRail = byId('favoritesSources');
  const menuFocused = !updatingSources && byId('favoritesMenu')?.contains(document.activeElement) && header.contains(menuTrigger);
  if (!updatingSources && !byId('favoritesMenu').hidden && header.contains(menuTrigger)) closeMenu();
  const focusedSource = sourceRail.contains(document.activeElement) ? document.activeElement.dataset.sourceId : undefined;
  const sourceScroll = sourceRail.scrollLeft;
  const index = viewIndex();
  const all = folderCount(state.favFolder);
  const hasFilter = Boolean(state.favSource || hasActiveSearchState());
  const shown = hasFilter ? countVisible((state.list || []).map(entry => index.keys.get(entry) ?? entryKey(entry))) : all;
  // 头部控件只创建一次；来源、排序与归属更新不会重播入场或丢失键盘焦点。
  if (!header.firstElementChild) {
    const head = element('div', 'favorites-content-head');
    const title = element('div', 'favorites-heading');
    title.append(element('h1'), element('span', 'favorites-count'));
    const more = button('⋯', 'favorites-head-more bar-btn', () => openMenu(state.favFolder, more));
    more.setAttribute('aria-label', uiText('管理当前收藏夹'));
    more.setAttribute('aria-haspopup', 'menu');
    title.append(more);
    const quick = button(uiText('快速整理'), 'bar-btn favorites-quick-start', () => {
      if (!state.favoritesView || state.favFolder !== '_unsorted' || state.favSelecting) return;
      const index = viewIndex();
      const keys = state.list.map(entryKey).filter(key => index.visible.has(key) && !index.assigned.has(key));
      if (!keys.length) return;
      closeMenu(); sortMenu?.close();
      review.start(keys);
      panels.show('quick', review.render, () => closeLayer(IDS.quick));
      showLayer(IDS.quick, quick);
    });
    quick.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M14.7 2a.85.85 0 0 1 .8 1.1L13.6 10h6.2a.85.85 0 0 1 .64 1.4L9.8 22a.85.85 0 0 1-1.43-.83L10.45 14H4.2a.85.85 0 0 1-.64-1.4L14 2.3a.85.85 0 0 1 .7-.3Z"/></svg>');
    quick.setAttribute('aria-haspopup', 'dialog');
    const batch = button('', 'bar-btn favorites-selection-toggle', toggleSelection);
    batch.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="7" y="3" width="14" height="14" rx="3"/><path d="m11 10 2 2 4-4M3 8v10a3 3 0 0 0 3 3h10"/></svg><span></span>';
    const organize = element('div', 'favorites-organize-actions');
    organize.setAttribute('role', 'group');
    organize.setAttribute('aria-label', uiText('整理收藏'));
    organize.append(quick, batch);
    const storage = element('div', 'favorites-storage');
    storage.setAttribute('role', 'group');
    storage.setAttribute('aria-label', uiText('同步与备份'));
    const syncPill = accountSlot('sync-pill', { tag: 'button', className: 'sync-pill' });
    syncPill.type = 'button';
    storage.append(syncPill);
    // 保留原按钮和账号槽位，沿用已绑定的备份、历史及登录动作。
    for (const control of [byId('favoritesViewBackupBtn'), document.querySelector('.favorites-cloud-history-btn')]) {
      if (control) storage.append(control);
    }
    const line = element('div', 'favorites-title-line');
    line.append(title, storage);
    head.append(line, organize, sourceRail, sortSelect());
    header.append(head);
  }
  // 空收藏时由空状态的大卡片给入口；有收藏时在头部常驻一行，免得先收藏了几条的人看不到
  const move = moveOffer();
  const moveInHeader = move && library().items.length ? move : null;
  let moveBar = header.querySelector('.favorites-move-bar');
  if (moveInHeader && !moveBar) {
    moveBar = element('div', 'favorites-move-bar');
    const text = element('span', 'favorites-move-text', (uiText('以前在') + ' '));
    text.append(
      element('span', 'favorites-move-host', new URL(move.oldOrigin).host),
      element('span', 'favorites-move-host-short', uiText('旧网址')),
      (' ' + uiText('收藏过？')),
    );
    moveBar.append(text, ...moveControls('panel-action is-primary is-sm'));
    header.append(moveBar);
  }
  if (moveBar) moveBar.hidden = !moveInHeader;
  header.querySelector('h1').textContent = folderTitle();
  const pending = state.codex?._favoritesPendingSources;
  const count = header.querySelector('.favorites-heading .favorites-count');
  count.textContent = (hasFilter ? shown + ' / ' + all : all) + (' ' + uiText('项')) + (pending ? (' ' + uiText('· 另有') + ' ') + pending + (' ' + uiText('本加载中')) : '');
  count.setAttribute('role', 'status');
  const failed = state.codex?._favoritesFailedCount;
  let retry = header.querySelector('.favorites-retry-sources');
  if ((failed || hasPartialFavoriteSources(state.codex)) && !pending) {
    if (!retry) {
      retry = button('', 'panel-action favorites-retry-sources', async () => {
        retry.disabled = true;
        retry.textContent = uiText('正在重新加载…');
        try {
          await actions.refreshFavoritesView({ retrySources: true });
        } catch (error) {
          console.warn('重试收藏来源失败', error);
          toast(uiText('收藏来源暂时无法读取，请稍后重试'), '!');
        } finally {
          retry.disabled = false;
          if (state.favoritesView) renderFavoritesHeader({ updatingSources: true });
        }
      });
      header.append(retry);
    }
    if (!retry.disabled) retry.textContent = failed ? failed + (' ' + uiText('条收藏加载失败，重试')) : uiText('来源不完整，重试');
  } else retry?.remove();
  const selection = header.querySelector('.favorites-selection-toggle');
  const quick = header.querySelector('.favorites-quick-start');
  // 批量操作期间保留原来的按钮位置，即使最后一项已经移出未分类。
  if (!state.favSelecting || state.favFolder !== '_unsorted') quick.hidden = state.favFolder !== '_unsorted' || !state.list?.length;
  quick.disabled = Boolean(state.favSelecting);
  selection.querySelector('span').textContent = state.favSelecting ? uiText('完成整理') : uiText('批量整理');
  selection.setAttribute('aria-pressed', String(Boolean(state.favSelecting)));
  // 一条收藏都没有时，排序、批量整理和来源都没有作用对象；整理到一半删光时仍要留着「完成整理」
  const nothingYet = !library().items.length && !state.favSelecting;
  header.classList.toggle('is-library-empty', nothingYet);
  sourceRail.classList.toggle('is-library-empty', nothingYet);
  header.querySelector('.favorites-head-more').hidden = !state.favFolder || state.favFolder === '_unsorted';
  sortMenu?.setValue(state.favSort || 'recent');
  const sources = new Map([['', { name: uiText('全部来源'), count: all }]]);
  for (const [key, entry] of index.visible) {
    if (!inCurrentFolder(index, key)) continue;
    const id = entry._srcCodexId || '';
    if (!id) continue;
    if (!sources.has(id)) sources.set(id, { name: entry._srcCodexTitle || id, count: 0 });
    sources.get(id).count++;
  }
  const previous = new Map([...sourceRail.children].map(chip => [chip.dataset.sourceId, chip]));
  let position = 0;
  for (const [id, source] of sources) {
    let chip = previous.get(id);
    if (!chip) {
      chip = button('', 'rail-chip favorites-source-chip', () => {
        state.favSource = state.favSource === id ? '' : id;
        routeChanged();
        refreshList();
      });
      chip.dataset.sourceId = id;
      chip.append(element('span', 'favorites-source-label'), element('span', 'rc-n'));
      if (id) chip.prepend(element('i', 'rc-dot favorites-source-dot'));
    }
    chip.classList.toggle('active', (state.favSource || '') === id);
    chip.setAttribute('aria-pressed', String((state.favSource || '') === id));
    chip.querySelector('.favorites-source-label').textContent = source.name;
    chip.querySelector('.rc-n').textContent = String(source.count);
    if (id) {
      let hash = 0;
      for (const character of source.name) hash = (hash * 31 + character.codePointAt(0)) % 360;
      chip.querySelector('.favorites-source-dot').style.setProperty('--source-hue', String(hash));
    }
    // 不移动已在正确位置的节点；复用后整体append仍会干扰焦点和CSS动画。
    if (sourceRail.children[position] !== chip) sourceRail.insertBefore(chip, sourceRail.children[position] || null);
    previous.delete(id);
    position++;
  }
  for (const chip of previous.values()) chip.remove();
  const empty = byId('empty');
  const emptyMessage = pending ? uiText('正在加载其余收藏…') : failed ? uiText('部分来源加载失败，可在上方重试。')
    : !library().items.length ? uiText('还没有收藏。点卡片标题旁的 ☆ 收藏词条。')
    : hasFilter ? uiText('没有匹配的收藏。') : state.favFolder === '_unsorted' ? uiText('收藏都已归类。') : uiText('这个收藏夹还没有内容。');
  const moveInEmpty = !library().items.length ? move : null;
  const emptyKey = moveInEmpty ? emptyMessage + '\n' + moveInEmpty.id : emptyMessage;
  // 打开备份面板这类操作也会走到这里。内容没变就不重建，否则焦点回不到刚点的按钮
  if (empty && !state.list?.length && empty.firstElementChild?.dataset.favoritesEmpty !== emptyKey) {
    empty.replaceChildren();
    if (moveInEmpty) {
      const offer = element('div', 'favorites-move');
      offer.append(
        element('b', '', uiMsg('以前在 {0} 收藏过？', new URL(moveInEmpty.oldOrigin).host)),
        element('p', '', uiText('用同一个浏览器点「找回旧收藏」，收藏、收藏夹和备注会合并到这里。')),
        ...moveControls(),
      );
      empty.append(offer);
    }
    const lead = element('p', '', emptyMessage);
    empty.append(lead);
    empty.firstElementChild.dataset.favoritesEmpty = emptyKey;
    if (!library().items.length) {
      // 账号功能开着时换成说明云同步的一句，没开时就是原文
      empty.append(accountSlot('empty-note', { tag: 'p', fallback: uiText('收藏保存在本机浏览器，换设备用取件码或备份文件恢复。') }));
      const next = element('div', 'empty-actions');
      const login = accountSlot('empty-login', { tag: 'button', className: 'is-account-primary' });
      login.type = 'button';
      login.textContent = uiText('登录同步云端');
      // 提示说的下一步要去法典里点星标，这里没有卡片可点
      next.append(
        login,
        button(uiText('返回法典'), '', () => byId('onlyFav')?.click()),
        button(uiText('恢复收藏'), '', event => actions.openBackup(event.currentTarget)),
      );
      empty.append(next);
    }
    if (library().items.length && (hasFilter || state.favFolder)) {
      const add = button(hasFilter ? uiText('清除筛选') : uiText('从全部收藏中选择'), 'panel-action', async () => {
        state.favSource = '';
        compileSearchState('', []);
        const search = byId('search'); if (search) search.value = '';
        updateSearchClear();
        if (hasFilter) { routeChanged(); refreshList(); }
        else { await changeFolder(''); beginSelection(); }
      });
      empty.append(add);
    }
  }
  if (sourceRail.scrollLeft !== sourceScroll) sourceRail.scrollLeft = sourceScroll;
  showOrganizeGuide(header, index);
  const menu = byId('favoritesMenu');
  if (updatingSources && !menu.hidden && menuTrigger?.isConnected) positionMenu(menu, menuTrigger);
  if (menuFocused) menuTrigger?.focus({ preventScroll: true });
  else if (focusedSource !== undefined && !sourceRail.contains(document.activeElement)) {
    ([...sourceRail.children].find(node => node.dataset.sourceId === focusedSource) || sourceRail.firstElementChild)?.focus({ preventScroll: true });
  }
  renderBatchBar();
  if (layerOpen(IDS.quick)) review.render();
  if (layerOpen(IDS.organize)) renderOrganizeList();
}

function showLayerDirect(id, trigger = document.activeElement) {
  const mask = byId(id);
  if (!mask) return;
  if (trigger?.isConnected) openers.set(id, trigger);
  openMask(mask, trigger, { historyMode: 'none' });
}
function closeLayerDirect(id) {
  const mask = byId(id);
  if (!mask) return;
  if (id === IDS.organize) invalidateOrganizeRequest();
  if (!layerOpen(id)) return;
  closeMask(mask, { historyMode: 'none' });
}
function restoreLayerFocus(id) {
  const opener = openers.get(id);
  let target = opener?.isConnected ? opener : null;
  if (!target && opener?.id) target = byId(opener.id);
  if (!target && opener?.dataset.favBatch) {
    target = [...document.querySelectorAll('[data-fav-batch]')].find(node => node.dataset.favBatch === opener.dataset.favBatch);
  }
  const cardKey = opener?.closest('[data-favorite-key]')?.dataset.favoriteKey;
  if (!target && cardKey) {
    const card = [...document.querySelectorAll('[data-favorite-key]')].find(node => node.dataset.favoriteKey === cardKey);
    target = card?.querySelector('.favorite-organize-button');
  }
  const folderId = opener?.closest('[data-folder-id]')?.dataset.folderId;
  if (!target && folderId) {
    const row = [...document.querySelectorAll('[data-folder-id]')].find(node => node.dataset.folderId === folderId);
    target = row?.querySelector(opener?.classList.contains('favorites-folder-open') ? '.favorites-folder-open' : '.favorites-folder-more');
  }
  if (!target && opener?.classList.contains('favorites-new-button')) target = byId('favoritesRail')?.querySelector('.favorites-new-button');
  if (!target && opener?.dataset.folderCheck) target = [...document.querySelectorAll('[data-folder-check]')].find(row => row.dataset.folderCheck === opener.dataset.folderCheck);
  if (!target && opener?.classList.contains('favorites-head-more')) target = byId('favoritesHeader')?.querySelector('.favorites-head-more');
  if (target?.closest('[hidden], [inert]')) target = null;
  const top = topInteractionLayer();
  if (top && (!target || !top.contains(target))) { focusFirstIn(top); return; }
  if (!target && state.favoritesView) {
    target = [...byId('favoritesHeader').querySelectorAll('button')].find(btn => !btn.disabled && btn.getClientRects().length);
  }
  target?.focus({ preventScroll: true });
}
function showLayer(id, trigger) {
  showLayerDirect(id, trigger);
  openHistoryLayer(id);
}
function closeLayer(id, { historyMode = 'back' } = {}) {
  if (id === IDS.organize) invalidateOrganizeRequest();
  if (historyMode !== 'none' && closeHistoryLayer(id)) return;
  closeLayerDirect(id);
  if (historyMode !== 'none') forgetHistoryLayer(id);
}
function syncModalState() {
  const any = [IDS.drawer, IDS.quick, IDS.organize, IDS.dialog].some(layerOpen);
  document.body.classList.toggle('favorites-modal-open', any);
}
function makeMask(id, className, label) {
  const mask = element('div', 'settings-mask favorites-mask ' + className);
  mask.id = id;
  mask.hidden = true;
  mask.inert = true;
  const dialog = element('section', 'settings-panel favorites-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', label);
  dialog.setAttribute('aria-labelledby', id + 'Title');
  mask.append(dialog);
  document.body.append(mask);
  configureMask(mask, {
    onOpen: () => { syncModalState(); if (id === IDS.drawer) enterRail(); },
    onClose: () => {
      if (id === IDS.dialog) panels.cancel('dialog');
      if (id === IDS.quick) { panels.cancel('quick'); review.stop(); }
      if (id === IDS.organize) {
        panels.cancel('organize');
        if (layerOpen(IDS.quick) || shortcut) organizeKeys = [];
        review.finishMore();
      }
      if (id === IDS.drawer) {
        byId('menuBtn')?.setAttribute('aria-expanded', 'false');
        if (mask.contains(menuTrigger)) closeMenu();
      }
      syncModalState();
    },
    restoreFocus: () => restoreLayerFocus(id),
  });
  registerHistoryLayer(id, {
    isOpen: () => layerOpen(id),
    open: () => {
      // 前进到旧记录时，不能重新打开已撤销的整理目标或失效的新建表单。
      if (id === IDS.organize) organizeKeys = organizeKeys.filter(key => visibleIndex().has(key));
      if (id === IDS.quick || (id === IDS.organize && !organizeKeys.length)
          || (id === IDS.dialog && (!folderDialog || (folderDialog.id && !library().folders.some(f => f.id === folderDialog.id))))) {
        discardHistoryLayer(id);
        return;
      }
      if (id === IDS.organize) return presentOrganize(null, false, true);
      if (id === IDS.dialog) return presentDialog(null, true);
      showLayerDirect(id);
    },
    close: () => closeLayerDirect(id),
  });
  bindBackdropDismiss(mask, () => { if (!mutationBusy && !review?.busy) closeLayer(id); });
  return dialog;
}
function closeMenu() {
  const menu = byId('favoritesMenu');
  panels?.cancel('menu');
  if (menu) { stopFavoriteMotion(menu); menu.hidden = true; }
  menuTrigger?.setAttribute('aria-expanded', 'false');
}
function positionMenu(menu, trigger) {
  const rect = trigger.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - menu.offsetHeight - 8)) + 'px';
}
function openMenu(id, trigger) {
  const menu = byId('favoritesMenu');
  if (!menu || !id || id === '_unsorted') return;
  const same = !menu.hidden && menuTrigger === trigger;
  closeMenu();
  if (same) return;
  menuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  menu.hidden = false;
  const loading = panels.show('menu', () => {
    if (!trigger.isConnected || !library().folders.some(folder => folder.id === id)) { closeMenu(); return; }
    panels.views.menu({
      choose(mode) {
        closeMenu();
        openFolderDialog(id, mode, trigger);
      },
    });
    positionMenu(menu, trigger);
    focusFirstIn(menu);
  }, closeMenu);
  if (loading) { positionMenu(menu, trigger); focusFirstIn(menu); }
}
/* 只补回本次删掉的对象。取消后被另一页重新收藏的项已是新操作，
   它的内容和归属均保留，不把旧快照盖回去。 */
export function restoreFavoriteObjects(doc, snapshot, kind) {
  if (snapshot.folder) {
    if (doc.folders.some(folder => folder.id === snapshot.folder.id || folder.name === snapshot.folder.name)) {
      throw new FavoritesLibraryError('UNDO_CONFLICT', uiText('撤销未完成：已有同名收藏夹'));
    }
    createFolder(doc, snapshot.folder.name, { id: snapshot.folder.id });
    Object.assign(doc.folders.find(folder => folder.id === snapshot.folder.id), clone(snapshot.folder));
  }
  const recreated = new Set();
  for (const item of snapshot.items || []) {
    if (doc.items.some(current => current.key === item.key)) recreated.add(item.key);
    else doc.items.push(clone(item));
  }
  const items = new Set(doc.items.map(item => item.key));
  const folderIds = new Set(doc.folders.map(folder => folder.id));
  const relations = new Set(doc.memberships.map(item => JSON.stringify([item.itemKey, item.folderId])));
  for (const membership of snapshot.memberships || []) {
    if (!items.has(membership.itemKey) || recreated.has(membership.itemKey)) continue;
    if (!folderIds.has(membership.folderId)) {
      if (kind === 'folder') continue;
      throw new FavoritesLibraryError('UNDO_CONFLICT', uiText('撤销未完成：原收藏夹已删除'));
    }
    const key = JSON.stringify([membership.itemKey, membership.folderId]);
    if (!relations.has(key)) {
      doc.memberships.push(clone(membership));
      relations.add(key);
    }
  }
}
function undoToast(message, snapshot, kind) {
  const libraryId = library().libraryId;
  toast(message, '✓', { label: uiText('撤销'), failureMessage: uiText('撤销未完成'), onClick: async () => {
    const result = await commitLibrary(doc => {
      if (doc.libraryId !== libraryId) throw new FavoritesLibraryError('UNDO_CONFLICT', uiText('收藏库已切换，无法撤销这一步'));
      return restoreFavoriteObjects(doc, snapshot, kind);
    }, { changed: 'all', silent: true });
    if (!result.ok) { toast(undoFailureMessage(result), '!'); return false; }
    if (kind === 'items') await refreshItems();
    else refreshContent();
    return true;
  } });
}

// 只核对正在操作的夹。其它夹改名、删除导致的顺序变化无需打断输入。
function folderReview(doc, id) {
  const folder = doc.folders.find(item => item.id === id);
  if (!folder) return null;
  const members = doc.memberships.filter(row => row.folderId === id)
    .map(row => [row.itemKey, row.addedAt]).sort((a, b) => compareText(a[0], b[0]));
  return { name: folder.name, count: members.length, stamp: JSON.stringify([folder.name, folder.createdAt, members]) };
}

function openFolderDialog(id, mode, trigger, itemKeys = [], query = '') {
  if (mutationBusy) return;
  const folder = library().folders.find(item => item.id === id);
  if (mode !== 'create' && !folder) return;
  folderDialog = { id, mode, itemKeys, initial: folder?.name || query, key: Symbol(),
    libraryId: library().libraryId, review: id ? folderReview(library(), id) : null };
  presentDialog(trigger);
}
function presentDialog(trigger, forward = false) {
  const draw = () => {
    const dialog = folderDialog;
    if (!dialog) return;
    panels.views.dialog({
      key: dialog.key, mode: dialog.mode, initial: dialog.initial, joining: !!dialog.itemKeys.length,
      cancel: cancelDialog, save: name => saveFolder(dialog, name),
    });
    if (layerOpen(IDS.dialog)) focusFolderName();
  };
  const cancelDialog = () => { if (!mutationBusy) closeLayer(IDS.dialog); };
  panels.show('dialog', draw, cancelDialog);
  if (forward) showLayerDirect(IDS.dialog);
  else showLayer(IDS.dialog, trigger);
  focusFolderName();
}
function focusFolderName() {
  const field = byId('favoritesFolderName');
  field?.focus({ preventScroll: true });
  if (folderDialog?.mode === 'rename') field?.select();
}
async function saveFolder(dialog, name) {
  if (mutationBusy || dialog !== folderDialog || !layerOpen(IDS.dialog)) return;
  const { id, mode, itemKeys } = dialog;
  mutationBusy = true;
  let result;
  try {
    result = await commitLibrary(doc => {
      if (dialog !== folderDialog || dialog.libraryId !== doc.libraryId || !layerOpen(IDS.dialog)) {
        throw new FavoritesLibraryError('FOLDER_MISSING', uiText('收藏库或窗口已变化，请重新打开。'));
      }
      if (mode !== 'create') {
        const current = folderReview(doc, id);
        if (!current) throw new FavoritesLibraryError('FOLDER_MISSING', uiText('这个收藏夹已删除。'));
        if (current.stamp !== dialog.review.stamp) {
          const changed = current.name !== dialog.review.name ? uiText('名称已更改') : uiText('归属或创建时间已变化');
          dialog.review = current;
          dialog.initial = current.name;
          throw new FavoritesLibraryError('FOLDER_CHANGED',
            uiText('收藏夹') + changed + uiText('，现在是「') + current.name + (uiText('」，共') + ' ') + current.count + (' ' + uiText('项。请重新确认。')));
        }
      }
      if (mode === 'delete') return deleteFolder(doc, id);
      if (mode === 'rename') return renameFolder(doc, id, name);
      if (itemKeys.length) requireVisibleTargets(itemKeys, dialog === folderDialog);
      const created = createFolder(doc, name);
      if (itemKeys.length) setFolderMembership(doc, itemKeys, created.id, true);
      return created;
    }, { changed: itemKeys.length ? 'all' : 'folders' });
  } finally { mutationBusy = false; }
  if (result.error?.code === 'FOLDER_CHANGED') return { message: result.error.message, name: dialog.initial };
  if (!result.ok) return result.error?.message || uiText('未能保存收藏夹');
  if (mode === 'delete' && state.favFolder === id) { state.favFolder = ''; routeChanged(); }
  if (mode === 'create' && itemKeys.length && dialog === folderDialog) {
    organizeSession++;
    review.record(itemKeys[0], result.result.id);
  }
  refreshContent(); renderOrganizeList();
  if (mode === 'create') {
    const selector = itemKeys.length ? '[data-folder-check]' : '[data-folder-id]';
    const createdRow = [...document.querySelectorAll(selector)].find(row => (row.dataset.folderCheck || row.dataset.folderId) === result.result.id);
    if (createdRow) openers.set(IDS.dialog, itemKeys.length ? createdRow : createdRow.querySelector('.favorites-folder-open'));
    if (!layerOpen(IDS.quick)) toast(uiText('已新建「') + result.result.name + '」' + (itemKeys.length ? (uiText('，加入') + ' ') + itemKeys.length + (' ' + uiText('项')) : ''));
  } else if (mode === 'delete') undoToast(uiText('已删除「') + dialog.initial + '」', result.result, 'folder');
  else { routeChanged(); toast(uiText('已重命名收藏夹')); }
  if (dialog === folderDialog && layerOpen(IDS.dialog)) closeLayer(IDS.dialog);
}
// 等待跨标签页写锁期间也可能撤权。持锁后再核验，目标变化时整次拒绝。
function requireVisibleTargets(keys, current = true) {
  const visible = visibleIndex();
  if (!current || keys.some(key => !visible.has(key))) {
    throw new FavoritesLibraryError('ITEM_MISSING', uiText('部分收藏当前不可用，请重新选择。'));
  }
}
async function joinFolder(keys, folderId, on, { drop = false } = {}) {
  const name = library().folders.find(folder => folder.id === folderId)?.name;
  if (!name) return false;
  const result = await commitLibrary(doc => {
    requireVisibleTargets(keys);
    const start = doc.memberships.length;
    setFolderMembership(doc, keys, folderId, on);
    return on ? doc.memberships.slice(start) : [];
  }, { changed: 'memberships' });
  if (!result.ok) { renderOrganizeList(); return false; }
  const added = result.result;
  if (added.length && keys.length === 1) review.record(keys[0], folderId);
  refreshContent();
  renderOrganizeList();
  if (drop) dismissOrganizeGuide();
  if (on && !layerOpen(IDS.quick)) {
    if (!added.length) toast(uiText('已在「') + name + uiText('」中'));
    else toast(uiText('已加入「') + name + '」' + (keys.length > 1 ? ' ' + added.length + (' ' + uiText('项')) : ''), '✓',
      drop ? { label: uiText('撤销'), onClick: () => undoQuickMemberships(added, refreshContent) } : null);
  }
  return true;
}
export async function openOrganize(keys, trigger = document.activeElement, { shortcut = false } = {}) {
  setupFavoritesView();
  const request = ++organizeRequestSeq;
  // 收藏页只操作已显示的条目。可见性仍在下方按当前权限、库和屏蔽设置校验。
  try {
    // 灯箱和收藏成功提示也能直接整理，用户可能尚未打开过收藏墙。
    if (!state.favoritesView) await Promise.all([actions.prepareEntries(), loadFavoritesLibraryStyles()]);
  } catch (error) {
    if (request !== organizeRequestSeq) return;
    console.warn('[favorites] 整理所需来源暂未读到', error);
    toast(uiText('收藏来源加载失败，重新点「整理」重试'), '!');
    return;
  }
  if (request !== organizeRequestSeq) return;
  memo = null;
  /* 在主图鉴点收藏后的 toast 也能整理；回源可见性由入口活词条负责，库身份仍需存在。 */
  const existing = new Set(library().items.map(item => item.key));
  organizeKeys = [...new Set(keys || [])].filter(key => existing.has(key) && visibleIndex().has(key));
  if (!organizeKeys.length) return;
  organizeFolder = state.favoritesView ? state.favFolder || '' : '';
  organizeSession++;
  return presentOrganize(trigger, shortcut && organizeKeys.length === 1 && library().folders.length > 0);
}
function presentOrganize(trigger, single, forward = false) {
  shortcut = single;
  byId(IDS.organize).classList.toggle('is-shortcut', shortcut);
  const waiting = panels.show('organize', renderOrganizeList, closeOrganize);
  if (forward) showLayerDirect(IDS.organize);
  else showLayer(IDS.organize, trigger);
  positionShortcut();
  return waiting;
}

function positionShortcut() {
  const mask = byId(IDS.organize);
  if (!mask?.classList.contains('is-shortcut') || !layerOpen(IDS.organize)) return;
  const trigger = openers.get(IDS.organize);
  if (!trigger?.isConnected) return;
  const box = trigger.getBoundingClientRect();
  const panel = mask.firstElementChild;
  const height = panel.offsetHeight;
  const y = box.bottom + 6 + height <= mask.clientHeight - 8 ? box.bottom + 6 : box.top - height - 6;
  mask.style.setProperty('--pick-x', Math.max(8, Math.min(box.left, mask.clientWidth - panel.offsetWidth - 8)) + 'px');
  mask.style.setProperty('--pick-y', Math.max(8, Math.min(y, mask.clientHeight - height - 8)) + 'px');
}
async function toggleMembership(folderId, on) {
  if (mutationBusy || !organizeKeys.length || !layerOpen(IDS.organize)) return;
  const keys = organizeKeys.slice();
  const request = organizeRequestSeq;
  mutationBusy = true;
  renderOrganizeList();
  try {
    if (!shortcut) return await joinFolder(keys, folderId, on);
    const name = library().folders.find(folder => folder.id === folderId)?.name;
    if (!name) return;
    const result = await addQuickMembership(keys[0], folderId, () => {
      requireVisibleTargets(keys, request === organizeRequestSeq && layerOpen(IDS.organize));
    });
    if (!result.ok) return;
    refreshContent();
    dismissOrganizeGuide();
    if (request === organizeRequestSeq) closeLayer(IDS.organize);
    if (result.result) toast(uiText('已加入「') + name + '」', '✓', {
      label: uiText('撤销'), onClick: () => undoQuickMemberships([result.result], refreshContent),
    });
  } finally {
    mutationBusy = false;
    renderOrganizeList();
  }
}

function renderOrganizeList() {
  if (!organizeSession) return;
  const index = viewIndex();
  organizeKeys = organizeKeys.filter(key => index.visible.has(key));
  if (!panels?.views) return;
  const count = organizeKeys.length;
  // 沿已选条目的实际归属统计，不对每个夹子重新扫描全部已选条目。
  const selected = new Map();
  for (const key of organizeKeys) {
    for (const id of index.itemFolders.get(key) || []) selected.set(id, (selected.get(id) || 0) + 1);
  }
  const ordered = count ? folders() : [];
  const rows = shortcut && count ? quickFolders(index, ordered) : ordered;
  const mask = byId(IDS.organize);
  panels.views.organize({
    key: organizeSession, shortcut, count, busy: mutationBusy,
    title: index.visible.get(organizeKeys[0])?.title || '',
    folders: rows.map(({ id, name }) => ({
      id, name: folderLabel({id, name}), originalName: name, total: index.counts.get(id) || 0, selected: selected.get(id) || 0, cover: coverUrl(id),
    })),
    motion: favoriteMotion, toggle: toggleMembership,
    create: (query, trigger) => openFolderDialog('', 'create', trigger, organizeKeys.slice(), query),
    close: closeOrganize,
    expand() {
      if (mutationBusy) return;
      shortcut = false;
      mask.classList.remove('is-shortcut');
      renderOrganizeList();
      focusFirstIn(mask);
    },
  });
  positionShortcut();
}
function closeOrganize() {
  if (!mutationBusy) closeLayer(IDS.organize);
}
function beginSelection() {
  if (!state.favoritesView || state.favSelecting) return;
  state.favSelecting = true;
  state.favSelected = new Set();
  closeMenu();
  openHistoryLayer(IDS.selection);
  renderFavoritesHeader();
  updateCardSelections();
}
function clearSelectionDirect() {
  state.favSelecting = false;
  state.favSelected = new Set();
  updateCardSelections();
  renderBatchBar();
}
function endSelection({ historyMode = 'back' } = {}) {
  if (!state.favSelecting) return;
  if (historyMode === 'back' && closeHistoryLayer(IDS.selection)) return;
  if (historyMode !== 'back') forgetHistoryLayer(IDS.selection);
  finishSelection();
}
function finishSelection() {
  const focus = document.activeElement === document.body || byId('favoritesBatchBar')?.contains(document.activeElement);
  state.favSelecting = false;
  state.favSelected = new Set();
  updateCardSelections();
  renderBatchBar();
  renderFavoritesHeader();
  if (!focus || !state.favoritesView || topInteractionLayer()) return;
  const trigger = byId('favoritesHeader')?.querySelector('.favorites-selection-toggle');
  (trigger?.getClientRects().length ? trigger : byId('onlyFav'))?.focus({ preventScroll: true });
}
export function handleFavoriteCardSelection(event, entry) {
  if (!state.favoritesView || !state.favSelecting) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  const key = entryKey(entry);
  if (!visibleIndex().has(key)) return true;
  if (!(state.favSelected instanceof Set)) state.favSelected = new Set();
  if (state.favSelected.has(key)) state.favSelected.delete(key);
  else state.favSelected.add(key);
  updateCardSelections();
  renderBatchBar();
  return true;
}
function updateCardSelections() {
  document.body.classList.toggle('favorites-selecting', Boolean(state.favoritesView && state.favSelecting));
  for (const card of document.querySelectorAll('[data-favorite-key]')) {
    const on = Boolean(state.favSelected?.has(card.dataset.favoriteKey));
    card.classList.toggle('is-favorite-selected', on && Boolean(state.favSelecting));
    syncSelectionControls(card);
    const checkbox = card.querySelector('.favorite-select-check');
    if (checkbox) {
      checkbox.hidden = !state.favSelecting;
      checkbox.setAttribute('aria-checked', String(on));
      checkbox.textContent = on ? '✓' : '';
    }
  }
}
function syncSelectionControls(card) {
  if (state.favSelecting) {
    if (!selectionSemantics.has(card)) selectionSemantics.set(card,
      new Map(['role', 'tabindex', 'aria-checked'].map(name => [name, card.getAttribute(name)])));
    card.setAttribute('role', 'checkbox');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-checked', String(Boolean(state.favSelected?.has(card.dataset.favoriteKey))));
  } else if (selectionSemantics.has(card)) {
    for (const [name, value] of selectionSemantics.get(card)) {
      if (value === null) card.removeAttribute(name);
      else card.setAttribute(name, value);
    }
    selectionSemantics.delete(card);
  }
  for (const control of card.querySelectorAll('button:not(.favorite-select-check), a')) {
    if (state.favSelecting) {
      if (!selectionInert.has(control)) selectionInert.set(control, control.inert);
      control.inert = true;
    } else if (selectionInert.has(control)) {
      control.inert = selectionInert.get(control);
      selectionInert.delete(control);
    }
  }
}
function selectAll() {
  const visible = visibleIndex();
  state.favSelected = new Set((state.list || []).map(entryKey).filter(key => visible.has(key)));
  updateCardSelections();
  renderBatchBar();
}

async function changeSelection(action) {
  if (batchBusy || !state.favSelecting) return;
  const chosen = selectedKeys();
  if (!chosen.length) return;
  const folderId = state.favFolder;
  const name = folderTitle();
  batchBusy = true;
  renderBatchBar();
  try {
    if (action === 'move') {
      const keys = new Set(chosen);
      const result = await commitLibrary(doc => {
        const memberships = doc.memberships.filter(item => item.folderId === folderId && keys.has(item.itemKey)).map(clone);
        setFolderMembership(doc, chosen, folderId, false);
        return { memberships };
      }, { changed: 'memberships' });
      if (!result.ok) return;
      refreshContent();
      const count = result.result.memberships.length;
      if (count) undoToast(uiText('已从「') + name + (uiText('」移出') + ' ') + count + (' ' + uiText('项')), result.result, 'memberships');
    } else {
      const result = await commitLibrary(doc => removeLibraryItems(doc, chosen), { changed: 'items' });
      if (!result.ok) return;
      await refreshItems();
      const count = result.result.items.length;
      if (count) undoToast((uiText('已取消收藏') + ' ') + count + (' ' + uiText('项')), result.result, 'items');
    }
  } finally {
    // 等锁期间可能已经退出又开始下一轮。只按此刻的选择刷新，不能复写旧选择。
    batchBusy = false;
    renderBatchBar();
  }
}

function renderBatchBar() {
  const bar = byId('favoritesBatchBar');
  if (!bar) return;
  const wasHidden = bar.hidden;
  bar.hidden = !state.favoritesView || !state.favSelecting;
  if (bar.hidden) {
    panels.cancel('batch');
    stopFavoriteMotion(bar);
    return;
  }
  if (wasHidden) favoriteMotion(bar, [{ opacity: 0, translate: '-50% 12px' }, { opacity: 1, translate: '-50% 0' }], { duration: 180 });
  panels.show('batch', () => {
    bar.setAttribute('aria-busy', String(batchBusy));
    panels.views.batch({
      count: selectedKeys().length, busy: batchBusy,
      folder: Boolean(state.favFolder && state.favFolder !== '_unsorted'),
      all: selectAll,
      join: trigger => { if (!batchBusy) openOrganize(selectedKeys(), trigger); },
      move: () => changeSelection('move'),
      remove: () => changeSelection('remove'),
      finish: () => endSelection(),
    });
    document.body.style.setProperty('--favorites-batch-height', bar.offsetHeight + 'px');
  }, () => endSelection());
}
function badgeSignature(badges) {
  return badges.map(folder => folder.id + '' + folder.name).join('');
}
function renderBadgeRow(card, badges, { animateFrom = null } = {}) {
  const foot = card.querySelector('.card-foot');
  if (!foot) return;
  foot.querySelector('.favorite-folder-badges')?.remove();
  card.dataset.badgeSignature = badgeSignature(badges);
  if (!badges.length) return;
  const row = element('div', 'favorite-folder-badges');
  for (const folder of badges.slice(0, 2)) {
    const chip = element('span', 'favorite-folder-badge', folder.name);
    chip.title = folder.name;
    row.append(chip);
    // 就地对齐时只给新加入的夹子补入场，已有徽章不重播。
    if (!animateFrom || !animateFrom.has(folder.id)) {
      favoriteMotion(chip, [{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], { duration: 160 });
    }
  }
  if (badges.length > 2) row.append(element('span', 'favorite-folder-badge favorite-folder-overflow', '+' + (badges.length - 2)));
  foot.append(row);
}
/* 原地刷新会复用卡片节点，徽章不会随 makeCard 重建；库变更后在重算布局前把已渲染卡片对齐。
   估高读的是同一份库（favoriteBadgeHeight），先对齐 DOM 才不会出现一帧重叠。 */
export function refreshFavoriteBadges() {
  if (!state.favoritesView) return;
  const index = viewIndex();
  const ordered = folders();
  for (const card of document.querySelectorAll('.favorite-library-card[data-favorite-key]')) {
    const ids = new Set(index.itemFolders.get(card.dataset.favoriteKey) || []);
    const badges = ordered.filter(folder => ids.has(folder.id)).map(folder => ({ id: folder.id, name: folderLabel(folder) }));
    const signature = badgeSignature(badges);
    if (card.dataset.badgeSignature === signature) continue;
    const previous = new Set((card.dataset.badgeSignature || '').split('').filter(Boolean).map(part => part.split('')[0]));
    renderBadgeRow(card, badges, { animateFrom: previous });
  }
}

export function decorateFavoriteCard(card, entry) {
  if (!state.favoritesView || !card) return;
  card.dataset.favoriteKey = entryKey(entry);
  card.classList.add('favorite-library-card');
  const checkbox = button('', 'favorite-select-check ui-press');
  checkbox.setAttribute('role', 'checkbox');
  checkbox.tabIndex = -1;
  checkbox.setAttribute('aria-hidden', 'true');
  checkbox.setAttribute('aria-label', uiText('选择「') + String(entry.title || '') + '」');
  checkbox.setAttribute('aria-checked', String(Boolean(state.favSelected?.has(entryKey(entry)))));
  checkbox.hidden = !state.favSelecting;
  checkbox.textContent = state.favSelected?.has(entryKey(entry)) ? '✓' : '';
  card.append(checkbox);
  card.classList.toggle('is-favorite-selected', Boolean(state.favSelecting && state.favSelected?.has(entryKey(entry))));
  const organize = button('', 'favorite-organize-button ui-press', event => {
    event.stopPropagation(); openOrganize([entryKey(entry)], organize, { shortcut: true });
  });
  organize.insertAdjacentHTML('afterbegin', FOLDER_ICON);
  organize.setAttribute('aria-haspopup', 'dialog');
  organize.setAttribute('aria-label', uiText('整理「') + String(entry.title || '') + uiText('」到收藏夹'));
  organize.title = uiText('整理到收藏夹');
  const image = card.querySelector('.card-img-wrap');
  if (image && !card.classList.contains('no-img')) image.append(organize);
  else card.querySelector('.card-title-row')?.append(organize);
  card.querySelector('.hide-card-btn')?.remove();
  renderBadgeRow(card, folderBadges(entry));
  syncSelectionControls(card);
  card.addEventListener('click', event => handleFavoriteCardSelection(event, entry), true);
  card.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (state.favSelecting && (event.key === 'Enter' || event.key === ' ') && !event.repeat) handleFavoriteCardSelection(event, entry);
  }, true);
  card.draggable = true;
  // 拖缩略图时让浏览器拖动收藏卡，避免把图片当成网址或待上传的文件。
  for (const img of card.querySelectorAll('img')) img.draggable = false;
  card.addEventListener('dragstart', event => {
    if (!event.dataTransfer || !state.favoritesView) return;
    const key = entryKey(entry);
    const keys = state.favSelecting && state.favSelected?.has(key) ? selectedKeys() : [key];
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(keys));
    event.dataTransfer.effectAllowed = 'copy';
  });
  card.addEventListener('dragend', () => document.querySelectorAll('.is-drop-target').forEach(node => node.classList.remove('is-drop-target')));
}
export function syncFavoritesView() {
  if (!bound) return;
  const active = Boolean(state.favoritesView);
  if (active) void loadFavoritesLibraryStyles();
  if (active && state.favSelecting) {
    const next = selectedKeys();
    const removed = (state.favSelected?.size || 0) - next.length;
    state.favSelected = new Set(next);
    if (removed > 0) toast((uiText('已取消选择') + ' ') + removed + (' ' + uiText('项筛选外的收藏')));
  }
  document.body.classList.toggle('favorites-library-view', active);
  for (const id of ['favoritesRail', 'favoritesHeader', 'favoritesSources']) {
    if (byId(id)) byId(id).hidden = !active;
  }
  if (active) placeRail();
  const menu = byId('menuBtn');
  if (menu) {
    menu.title = active ? uiText('收藏夹') : uiText('目录');
    menu.setAttribute('aria-label', menu.title);
    if (active && narrow) {
      menu.setAttribute('aria-controls', IDS.drawer);
      menu.setAttribute('aria-expanded', String(layerOpen(IDS.drawer)));
    } else {
      menu.removeAttribute('aria-controls');
      menu.removeAttribute('aria-expanded');
    }
  }
  if (!active && wasActive) {
    dismissOrganizeGuide();
    closeMenu();
    sortMenu?.close();
    for (const id of [IDS.dialog, IDS.organize, IDS.quick, IDS.drawer]) { closeLayerDirect(id); forgetHistoryLayer(id); }
    endSelection({ historyMode: 'none' });
    railHome?.append(byId('favoritesRail'));
    state.favFolder = '';
    state.favSource = '';
  }
  wasActive = active;
  if (active) {
    const id = state.favFolder;
    if (id && id !== '_unsorted' && !library().folders.some(folder => folder.id === id)) {
      state.favFolder = '';
      endSelection({ historyMode: 'none' });
      routeChanged();
    }
    placeRail();
  }
  updateCardSelections();
}
/* 容器归属读取实际断点；这里不改会话状态，避免吞掉断点清理。 */
function placeRail() {
  const rail = byId('favoritesRail');
  if (!rail || !state.favoritesView) return;
  const compact = window.matchMedia('(max-width: 859px)').matches;
  const host = compact ? byId('favoritesDrawerRail') : railHome;
  if (host && rail.parentElement !== host) host.append(rail);
}

/* 收藏视图复用顶栏那颗目录按钮：窄屏唤起抽屉，宽屏折叠/展开收藏夹栏。
   独立按钮会让顶栏在进出收藏时整体位移，也拿不回「收起侧栏看大图」这个动作。 */
export function toggleFavoritesFolders(trigger) {
  if (!state.favoritesView) return false;
  if (window.matchMedia('(max-width: 859px)').matches) {
    const mask = byId(IDS.drawer);
    if (!mask) return false;
    placeRail();
    if (!layerOpen(IDS.drawer)) {
      showLayer(IDS.drawer, trigger);
      trigger?.setAttribute?.('aria-expanded', 'true');
    } else closeLayer(IDS.drawer);
    return true;
  }
  return false;
}

export function setupFavoritesView() {
  if (bound || !globalThis.document?.body) return;
  bound = true;
  syncMotionVisibility();
  const onlyFavBtn = byId('onlyFav');
  const warmFavStyles = () => { void loadFavoritesLibraryStyles(); };
  onlyFavBtn?.addEventListener('pointerenter', warmFavStyles, { once: true, passive: true });
  onlyFavBtn?.addEventListener('focusin', warmFavStyles, { once: true });
  document.addEventListener('visibilitychange', syncMotionVisibility);
  narrow = window.matchMedia('(max-width: 859px)').matches;
  if (!(state.favSelected instanceof Set)) state.favSelected = new Set();
  if (!state.favSort) state.favSort = 'recent';
  const sidebar = byId('sidebar');
  railHome = sidebar;
  if (!byId('favoritesRail') && sidebar) {
    const rail = element('nav', 'favorites-library-rail');
    rail.id = 'favoritesRail';
    rail.hidden = true;
    rail.setAttribute('aria-label', uiText('收藏夹'));
    sidebar.append(rail);
  }
  const main = byId('main');
  if (main) {
    const header = byId('favoritesHeader') || element('section', 'favorites-library-header');
    header.id = 'favoritesHeader'; header.hidden = true;
    const sources = byId('favoritesSources') || element('nav', 'favorites-sources');
    sources.id = 'favoritesSources'; sources.hidden = true; sources.setAttribute('aria-label', uiText('收藏来源'));
    bindChipRail(sources);
    byId('codexBanner')?.after(header, sources);
  }
  const drawer = makeMask(IDS.drawer, 'favorites-drawer-mask', uiText('收藏夹'));
  const drawerHead = element('header', 'favorites-drawer-head');
  const drawerTitle = element('h2', 'settings-title', uiText('收藏夹')); drawerTitle.id = IDS.drawer + 'Title';
  drawerHead.append(drawerTitle, button(uiText('完成'), 'panel-action', () => closeLayer(IDS.drawer)));
  const drawerRail = element('div', 'favorites-drawer-rail'); drawerRail.id = 'favoritesDrawerRail';
  drawer.append(drawerHead, drawerRail);
  const quick = makeMask(IDS.quick, 'favorites-quick-mask', uiText('快速整理'));
  review = createQuickReview({
    index: viewIndex, folders: () => folders().map(row => ({ ...row, name: folderLabel(row) })), refresh: refreshContent, more: openOrganize,
    close: () => closeLayer(IDS.quick),
    draw(model) {
      if (!panels.views) return;
      quick.classList.toggle('fq-split', model?.folders.length > 5);
      quick.classList.toggle('fq-dense', model?.folders.length > 10);
      panels.views.quick(model && { ...model, motion: favoriteMotion });
    },
  });
  const organize = makeMask(IDS.organize, 'favorites-organize-mask', uiText('整理到收藏夹'));
  const dialog = makeMask(IDS.dialog, 'favorites-folder-dialog-mask', uiText('收藏夹'));
  const menu = element('div', 'more-menu favorites-menu'); menu.id = 'favoritesMenu'; menu.hidden = true; menu.setAttribute('role', 'menu');
  menu.setAttribute('data-modal-root', '');
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      closeMenu(); menuTrigger?.focus({ preventScroll: true }); return;
    }
    if (event.key === 'Tab') {
      // 从入口交给原生Tab继续，避免在挂在body末尾的浮层中循环。
      menuTrigger?.focus({ preventScroll: true });
      closeMenu();
      return;
    }
  });
  document.body.append(menu);
  bindOutsideDismiss(() => menu.hidden ? [] : [menu, menuTrigger], closeMenu);
  const bar = element('div', 'favorites-batch-bar'); bar.id = 'favoritesBatchBar'; bar.hidden = true; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', uiText('批量整理'));
  document.body.append(bar);
  panels = createFavoritesPanels({ organize, dialog, quick, menu, batch: bar });
  registerHistoryLayer(IDS.selection, {
    isOpen: () => Boolean(state.favSelecting),
    open: () => { state.favSelecting = true; state.favSelected = new Set(); updateCardSelections(); renderFavoritesHeader(); },
    close: finishSelection,
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const mask = [IDS.dialog, IDS.organize, IDS.quick, IDS.drawer].map(byId)
      .find(node => node?.classList.contains('show') && !isGlobalShortcutBlocked(event, node));
    if (mask) {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (!mutationBusy && !review.busy) closeLayer(mask.id);
      } else {
        if (mask.id === IDS.quick && panels.views) review.keydown(event);
        trapFocus(event, mask.querySelector('.favorites-dialog'));
      }
      return;
    }
    if (event.key === 'Escape' && state.favSelecting && !isGlobalShortcutBlocked(event)
        && (!topHistoryLayerId() || topHistoryLayerId() === IDS.selection)) {
      event.preventDefault(); endSelection();
    }
  });
  const viewport = window.matchMedia('(max-width: 859px)');
  narrow = viewport.matches;
  const syncBreakpoint = () => {
    const changed = narrow !== viewport.matches;
    narrow = viewport.matches;
    if (!changed) return;
    closeMenu(); sortMenu?.close();
    placeRail();
    if (!narrow && layerOpen(IDS.drawer)) closeLayer(IDS.drawer);
    syncFavoritesView();
    if (state.favoritesView) renderFavoritesHeader();
  };
  viewport.addEventListener('change', syncBreakpoint);
  let previousWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    syncBreakpoint();
    positionShortcut();
    if (window.innerWidth === previousWidth) return;
    previousWidth = window.innerWidth;
    closeMenu(); sortMenu?.close();
    placeRail();
    const batchBar = byId('favoritesBatchBar');
    if (batchBar && !batchBar.hidden) document.body.style.setProperty('--favorites-batch-height', batchBar.offsetHeight + 'px');
  });
  let libraryId = library().libraryId;
  subscribeLibrary((doc, detail) => {
    memo = null;
    if (libraryId !== doc.libraryId) {
      libraryId = doc.libraryId;
      invalidateOrganizeRequest();
      organizeKeys = [];
      folderDialog = null;
      closeMenu();
      for (const id of [IDS.dialog, IDS.organize, IDS.quick]) {
        if (!layerOpen(id)) continue;
        closeLayerDirect(id);
        discardHistoryLayer(id);
      }
      if (state.favSelecting) { clearSelectionDirect(); discardHistoryLayer(IDS.selection); }
    }
    if (organizeFolder && organizeFolder !== '_unsorted' && !library().folders.some(folder => folder.id === organizeFolder)
        && layerOpen(IDS.organize)) {
      closeLayer(IDS.organize);
      toast(uiText('收藏夹已删除'), '!');
    }
    if (folderDialog?.id && !library().folders.some(folder => folder.id === folderDialog.id)
        && layerOpen(IDS.dialog) && !mutationBusy) closeLayer(IDS.dialog);
    syncFavoritesView();
    // 云端写入由 favorites-updates.js 在合并分页后按新列表统一重算，避免先画一次计数错位的旧列表。
    if (state.favoritesView && detail?.source !== 'cloud') { renderFavoritesRail(); renderFavoritesHeader(); }
    if (layerOpen(IDS.organize)) {
      if (!organizeKeys.some(key => library().items.some(item => item.key === key))) {
        closeLayer(IDS.organize);
        toast(uiText('收藏已取消'), '!');
      } else renderOrganizeList();
    }
  });
  syncFavoritesView();
}

export function refreshOpenOrganize({ revoked = false, sourcesChanged = false } = {}) {
  if (!bound || !byId(IDS.organize)) return;
  if (layerOpen(IDS.quick)) review.render();
  if (!revoked && !sourcesChanged) {
    if (layerOpen(IDS.organize)) renderOrganizeList();
    return;
  }
  if (revoked) invalidateOrganizeRequest();
  // 已关掉的弹层也可能被历史前进重新打开。立即清掉旧图和标题，取消抓住旧目标的表单。
  const joining = folderDialog?.itemKeys.length;
  if (joining) folderDialog.itemKeys = folderDialog.itemKeys.filter(key => visibleIndex().has(key));
  const discardDialog = joining && !folderDialog.itemKeys.length;
  if (discardDialog) {
    folderDialog = null;
    panels.views?.dialog(null);
    closeLayerDirect(IDS.dialog);
  }
  renderOrganizeList();
  if (!organizeKeys.length && layerOpen(IDS.organize)) {
    closeLayerDirect(IDS.organize);
    discardHistoryLayer(IDS.organize);
  }
  if (discardDialog) discardHistoryLayer(IDS.dialog);
}

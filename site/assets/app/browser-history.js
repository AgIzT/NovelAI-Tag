const HISTORY_APP = 'novelai-tag';
const HISTORY_VERSION = 1;
const RETIRED_LAYER_LIMIT = 32;

let config = null;
let initialized = false;
let restoring = false;
let pendingBack = false;
let restoreToken = 0;
let currentEntry = null;
let scrollTimer = 0;
let idCounter = 0;
let navigationVersion = 0;
let reloadCollapse = null;
let deferredLayerOpens = [];
const invalidLayers = new Set();
const layerRegistry = new Map();
// 只记录本次首屏加载期间新增的历史记录 ID。刷新后同名的旧浮层仍走正常折叠。
const startupLayerEntries = new Set();
let retiredLayerTraversal = null;

const cloneValue = value => {
  if (value == null) return value;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
};

const nextId = () => `${Date.now().toString(36)}-${(++idCounter).toString(36)}`;
const layerIds = entry => Array.isArray(entry?.layers) ? entry.layers.map(layer => layer?.id).filter(Boolean) : [];
const hasDetailRoute = route => Boolean(String(route?.entry || ''));
const retiredLayerIds = entry => [...new Set((Array.isArray(entry?.retiredLayerIds) ? entry.retiredLayerIds : [])
  .filter(id => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, RETIRED_LAYER_LIMIT);
const isRetiredLayerOpening = entry => entry?.retiredLayerOpening === true && entry.transition === 'layer' && Boolean(entry.parentId);

/* 刷新会重建 DOM：浮层必然消失；社区绘集也有意只恢复详情下方的列表。
   若仍保留这类 transient 子记录，首次 Back 只会走到一个与当前画面相同的
   父记录。初始化完成后先把它们折叠到最近的可见父记录，避免留下幽灵 Back。 */
function discardedTransientOnReload(previous, restoredRoute) {
  return Boolean(
    previous?.parentId &&
    (
      layerIds(previous).length > 0 ||
      isRetiredLayerOpening(previous) ||
      (
        previous.transition === 'detail' &&
        hasDetailRoute(previous.route) &&
        !hasDetailRoute(restoredRoute)
      )
    )
  );
}

export function createManagedHistoryEntry({
  page,
  id = nextId(),
  parentId = null,
  transition = 'initial',
  sessionId = null,
  emptySearchParent = false,
  route = {},
  layers = [],
  retiredLayerIds: retiredIds = [],
  retiredLayerOpening = false,
  scrollY = 0,
} = {}) {
  const retiredIdsToKeep = retiredLayerIds({ retiredLayerIds: retiredIds });
  return {
    app: HISTORY_APP,
    version: HISTORY_VERSION,
    page: String(page || ''),
    id,
    parentId,
    transition,
    sessionId,
    ...(emptySearchParent === true && parentId ? { emptySearchParent: true } : {}),
    route: cloneValue(route || {}),
    layers: cloneValue(layers || []),
    ...(retiredIdsToKeep.length ? { retiredLayerIds: retiredIdsToKeep } : {}),
    ...(retiredLayerOpening === true && transition === 'layer' && parentId ? { retiredLayerOpening: true } : {}),
    scrollY: Math.max(0, Math.round(Number(scrollY) || 0)),
  };
}

export function isManagedHistoryEntry(value, page = '') {
  return Boolean(
    value &&
    value.app === HISTORY_APP &&
    value.version === HISTORY_VERSION &&
    value.id &&
    (!page || value.page === page),
  );
}

export function replaceManagedHistoryEntry(entry, changes = {}) {
  return createManagedHistoryEntry({
    ...entry,
    ...changes,
    page: changes.page ?? entry?.page,
    id: changes.id ?? entry?.id,
    parentId: changes.parentId === undefined ? entry?.parentId ?? null : changes.parentId,
    transition: changes.transition ?? entry?.transition ?? 'initial',
    sessionId: changes.sessionId === undefined ? entry?.sessionId ?? null : changes.sessionId,
    route: changes.route ?? entry?.route ?? {},
    layers: changes.layers ?? entry?.layers ?? [],
    scrollY: changes.scrollY ?? entry?.scrollY ?? 0,
  });
}

function browserWindow() {
  return config?.window || (typeof window !== 'undefined' ? window : null);
}

function captureRoute() {
  return cloneValue(config?.captureRoute?.() || {});
}

function currentScrollY() {
  return Math.max(0, Math.round(Number(browserWindow()?.scrollY) || 0));
}

function historyUrl(route) {
  const value = config?.urlForRoute?.(cloneValue(route));
  return typeof value === 'string' && value ? value : undefined;
}

function writeState(mode, entry, { updateUrl = initialized } = {}) {
  const win = browserWindow();
  if (!win) return;
  const url = updateUrl ? historyUrl(entry.route) : undefined;
  if (mode === 'push') {
    if (url === undefined) win.history.pushState(entry, '');
    else win.history.pushState(entry, '', url);
  } else if (url === undefined) {
    win.history.replaceState(entry, '');
  } else {
    win.history.replaceState(entry, '', url);
  }
  currentEntry = entry;
}

function checkpointCurrent({ updateUrl = false, scrollY } = {}) {
  if (!initialized || !currentEntry) return null;
  const entry = replaceManagedHistoryEntry(currentEntry, {
    scrollY: scrollY === undefined ? currentScrollY() : scrollY,
  });
  writeState('replace', entry, { updateUrl });
  return entry;
}

export function configureBrowserHistory(options = {}) {
  const win = options.window || (typeof window !== 'undefined' ? window : null);
  if (!win) throw new Error('Browser history requires a window');
  if (!options.page) throw new Error('Browser history requires a page id');
  if (config?.window) {
    config.window.removeEventListener('popstate', handlePopState);
    config.window.removeEventListener('pagehide', checkpointHistoryScroll);
  }
  config = { ...options, window: win };
  initialized = false;
  restoring = false;
  pendingBack = false;
  currentEntry = null;
  startupLayerEntries.clear();
  reloadCollapse = null;
  deferredLayerOpens = [];
  invalidLayers.clear();
  retiredLayerTraversal = null;
  if ('scrollRestoration' in win.history) win.history.scrollRestoration = 'manual';
  win.addEventListener('popstate', handlePopState);
  win.addEventListener('pagehide', checkpointHistoryScroll);
}

export function persistedHistoryState() {
  if (!config) return null;
  const state = browserWindow()?.history?.state;
  return isManagedHistoryEntry(state, config.page) ? cloneValue(state) : null;
}

export function initializeBrowserHistory({ transition = 'initial', route: routeOverride } = {}) {
  if (!config) throw new Error('Browser history is not configured');
  /* 刷新 / 跨文档返回时 history.state 里仍留着本页的托管记录（pagehide 已存过
     滚动位置）：沿用其身份、transition 与 scrollY，让返回链和滚动恢复跨重载
     存活。清掉上一页残留的浮层，保留本页等待首书时新开的浮层。 */
  const previous = persistedHistoryState();
  const route = routeOverride === undefined ? captureRoute() : cloneValue(routeOverride);
  const liveLayer = !initialized && previous && previous.id === currentEntry?.id && startupLayerEntries.has(previous.id);
  const shouldCollapse = !liveLayer && discardedTransientOnReload(previous, route);
  currentEntry = createManagedHistoryEntry({
    page: config.page,
    id: previous?.id,
    parentId: previous?.parentId ?? null,
    transition: previous?.transition || transition,
    sessionId: previous?.sessionId ?? null,
    emptySearchParent: previous?.emptySearchParent,
    route,
    layers: liveLayer ? previous.layers : [],
    retiredLayerIds: retiredLayerIds(previous),
    retiredLayerOpening: previous?.retiredLayerOpening === true,
    scrollY: previous ? previous.scrollY : currentScrollY(),
  });
  initialized = true;
  writeState('replace', currentEntry);
  if (previous && previous.scrollY > 0) config.restoreScroll?.(previous.scrollY, {});
  if (shouldCollapse) {
    reloadCollapse = {
      departingId: currentEntry.id,
      parentId: currentEntry.parentId,
      route: cloneValue(currentEntry.route),
      scrollY: currentEntry.scrollY,
    };
    scheduleReloadCollapse();
  }
  return cloneValue(currentEntry);
}

export function managedHistoryReady() {
  return initialized;
}

export function isRestoringHistory() {
  return restoring;
}

export function isHistoryRestoreToken(token) {
  return Number(token) === restoreToken;
}

export function getManagedHistoryEntry() {
  return cloneValue(currentEntry);
}

/* Scroll checkpoints keep their identity. Navigation actions, including an ABA
   Back/Forward, invalidate pending work even when the final URL is identical. */
export function getHistoryNavigationVersion() {
  return navigationVersion;
}

export function topHistoryLayerId() {
  const ids = layerIds(currentEntry);
  return ids[ids.length - 1] || '';
}

export function registerHistoryLayer(id, handlers = {}) {
  if (!id) return;
  layerRegistry.set(String(id), handlers);
}

function directCloseLayer(id) {
  const handler = layerRegistry.get(id);
  if (handler?.isOpen?.() !== false) handler?.close?.();
}

function directOpenLayer(id) {
  const handler = layerRegistry.get(id);
  if (handler?.isOpen?.() !== true) handler?.open?.();
}

function reconcileLayers(targetLayers = [], preservedIds = []) {
  const targetIds = targetLayers.map(layer => layer?.id).filter(Boolean);
  const keepIds = new Set([...targetIds, ...preservedIds]);
  const currentIds = [...layerRegistry.keys()].filter(id => layerRegistry.get(id)?.isOpen?.());
  for (const id of currentIds.reverse()) {
    if (!keepIds.has(id)) directCloseLayer(id);
  }
  for (const id of targetIds) directOpenLayer(id);
}

/* 只前进或后退一层时不重放页面。注册在同一 modal registry、但由 route
   维持的详情框不属于这两条记录的浮层，必须保留。 */
function reconcileDirectLayers(departingIds = [], targetIds = []) {
  const keepIds = new Set(targetIds);
  for (const id of [...departingIds].reverse()) {
    if (!keepIds.has(id)) directCloseLayer(id);
  }
  for (const id of targetIds) directOpenLayer(id);
}

function layerPosition() {
  return initialized
    ? { route: captureRoute(), scrollY: currentScrollY() }
    : { route: currentEntry.route, scrollY: currentEntry.scrollY };
}

export function openHistoryLayer(id, { mode = 'push' } = {}) {
  id = String(id || '');
  if (!id || !config) return false;
  // 顶栏在首本书读取完成前就能点。先给浮层一个可返回的父记录，
  // 保留原链接和待恢复的滚动位置，路由仍由 initializeBrowserHistory 落定。
  if (!currentEntry) {
    const previous = persistedHistoryState();
    if (previous) currentEntry = replaceManagedHistoryEntry(previous, { layers: [] });
    else writeState('replace', createManagedHistoryEntry({ page: config.page, scrollY: currentScrollY() }));
  }
  if (restoring) {
    deferredLayerOpens = deferredLayerOpens.filter(item => item.token !== restoreToken || item.id !== id);
    deferredLayerOpens.push({ id, mode, token: restoreToken });
    return false;
  }
  const ids = layerIds(currentEntry);
  if (ids[ids.length - 1] === id) return true;
  navigationVersion += 1;
  const layers = ids.map(layerId => ({ id: layerId }));
  if (mode === 'replace' && layers.length) {
    const oldId = layers[layers.length - 1].id;
    if (oldId !== id) directCloseLayer(oldId);
    layers[layers.length - 1] = { id };
    const entry = replaceManagedHistoryEntry(currentEntry, {
      transition: 'layer',
      layers,
      ...layerPosition(),
    });
    writeState('replace', entry);
    return true;
  }
  const parent = checkpointCurrent() || currentEntry;
  const entry = createManagedHistoryEntry({
    page: config.page,
    parentId: parent.id,
    transition: 'layer',
    emptySearchParent: config.isEmptySearchRoute?.(parent.route),
    layers: [...layers, { id }],
    ...layerPosition(),
  });
  if (!initialized) startupLayerEntries.add(entry.id);
  writeState('push', entry);
  return true;
}

export function forgetHistoryLayer(id) {
  id = String(id || '');
  if (!id || restoring || !currentEntry) return;
  const ids = layerIds(currentEntry);
  if (!ids.includes(id)) return;
  navigationVersion += 1;
  const entry = replaceManagedHistoryEntry(currentEntry, {
    layers: ids.filter(layerId => layerId !== id).map(layerId => ({ id: layerId })),
    ...layerPosition(),
  });
  writeState('replace', entry);
}

/* A responsive layer can become furniture while a newer dialog still owns the
   foreground. Remove its ownership now, then skip its old opening record when
   the user eventually traverses it. Never Back through the foreground here. */
export function retireHistoryLayer(id) {
  if (typeof id !== 'string' || !id || id.length > 128 || !currentEntry || !layerIds(currentEntry).includes(id)) return false;
  const ids = new Set(retiredLayerIds(currentEntry));
  ids.add(id);
  if (ids.size > RETIRED_LAYER_LIMIT) return false;
  currentEntry = replaceManagedHistoryEntry(currentEntry, { retiredLayerIds: [...ids] });
  forgetHistoryLayer(id);
  return true;
}

// 权限或来源变化可能让弹层的目标消失。当前弹层直接退出，被别层压住的只退掉它自己的记录。
// 前进恢复期间不能改写正在应用的路由；等本次恢复结束再清理仍无效的层。
export function discardHistoryLayer(id) {
  if (!layerIds(currentEntry).includes(id)) return;
  if (restoring) {
    invalidLayers.add(id);
    return;
  }
  if (topHistoryLayerId() === id && currentEntry.transition === 'layer') closeHistoryLayer(id);
  else retireHistoryLayer(id);
}

export function closeHistoryLayer(id) {
  id = String(id || '');
  if (!id || restoring || !currentEntry) return false;
  const ids = layerIds(currentEntry);
  if (ids[ids.length - 1] !== id) {
    forgetHistoryLayer(id);
    return false;
  }
  if (currentEntry.parentId) {
    if (!pendingBack) requestHistoryBack();
    return true;
  }
  forgetHistoryLayer(id);
  return false;
}

// 先把当前记录交给新列表，再为仍打开的抽屉、搜索框各建一条可单独返回的记录。
// 若换书菜单或搜索框在抽屉之上，旧抽屉还在父记录里，留到真正返回时跳过。
function replaceWithLayeredRoute(ids, route, transition, sessionId, consumedMenu = false) {
  let first = ids.length - 1;
  while (first > 0 && layerRegistry.get(ids[first - 1])?.followRoute) first--;
  const inherited = ids.slice(first, consumedMenu ? ids.length : -1);
  const parent = replaceManagedHistoryEntry(currentEntry, {
    transition, sessionId, route, scrollY: currentScrollY(),
    layers: ids.slice(0, first).map(id => ({ id })),
    retiredLayerIds: [...retiredLayerIds(currentEntry), ...inherited],
  });
  writeState('replace', parent);
  for (const id of ids.slice(first)) {
    const handler = layerRegistry.get(id);
    if (handler?.followRoute && handler.isOpen?.() === false) continue;
    writeState('push', createManagedHistoryEntry({
      page: config.page, parentId: currentEntry.id, transition: 'layer',
      sessionId, route, scrollY: parent.scrollY, layers: [...currentEntry.layers, { id }],
    }));
  }
  return true;
}

export function commitHistoryRoute({
  mode = 'replace',
  transition,
  sessionId,
  consumeLayer = false,
  route: routeOverride,
  parentScrollY,
} = {}) {
  if (mode === 'none' || !initialized || restoring || !currentEntry) return false;
  navigationVersion += 1;
  const route = routeOverride === undefined ? captureRoute() : cloneValue(routeOverride);
  const ids = layerIds(currentEntry);
  const removed = consumeLayer && ids.pop();
  if (removed) directCloseLayer(removed);
  // 详情在抽屉上方，关灯箱时仍要先退回抽屉。
  const followRoute = layerRegistry.get(ids.at(-1))?.followRoute && transition !== 'detail' && !hasDetailRoute(route);
  if (followRoute && (mode === 'push' || removed)) {
    return replaceWithLayeredRoute(ids, route, transition || 'route', sessionId ?? null, Boolean(removed));
  }
  if (removed) {
    const entry = replaceManagedHistoryEntry(currentEntry, {
      transition: transition || 'route',
      sessionId: sessionId === undefined ? null : sessionId,
      route,
      layers: ids.map(id => ({ id })),
      scrollY: currentScrollY(),
    });
    writeState('replace', entry);
    return true;
  }
  if (mode === 'push') {
    const parent = checkpointCurrent({ scrollY: parentScrollY });
    const entry = createManagedHistoryEntry({
      page: config.page,
      parentId: parent?.id || null,
      transition: transition || 'route',
      sessionId: sessionId ?? null,
      emptySearchParent: parent && config.isEmptySearchRoute?.(parent.route),
      route,
      layers: ids.map(id => ({ id })),
      scrollY: currentScrollY(),
    });
    writeState('push', entry);
    return true;
  }
  const entry = replaceManagedHistoryEntry(currentEntry, {
    // 改筛选只更新当前抽屉的内容，保留它作为浮层的身份。
    transition: followRoute && currentEntry.transition === 'layer' ? 'layer' : transition || currentEntry.transition,
    sessionId: sessionId === undefined ? currentEntry.sessionId : sessionId,
    route,
    layers: ids.map(id => ({ id })),
    scrollY: currentScrollY(),
  });
  writeState('replace', entry);
  return true;
}

export function beginLayeredSearch(layerId, sessionId, routeOverride) {
  layerId = String(layerId || '');
  if (!initialized || restoring || !currentEntry || !layerId) return false;
  const ids = layerIds(currentEntry);
  if (ids[ids.length - 1] !== layerId) {
    return commitHistoryRoute({ mode: 'push', transition: 'search', sessionId });
  }
  const route = routeOverride === undefined ? captureRoute() : cloneValue(routeOverride);
  return replaceWithLayeredRoute(ids, route, 'search', sessionId);
}

export function canGoBackFrom(transition) {
  return Boolean(
    initialized &&
    currentEntry?.parentId &&
    (!transition || currentEntry.transition === transition),
  );
}

/* history.back() 到 popstate 之间有一段异步窗口，currentEntry 在此期间是旧值。
   pendingBack 挡住这段窗口里的重复回退（快速双击关闭按钮 / 连按 Esc），
   否则会多退一级。popstate 一到即清除。 */
function requestHistoryBack() {
  navigationVersion += 1;
  pendingBack = true;
  browserWindow().history.back();
}

function scheduleReloadCollapse() {
  const collapse = reloadCollapse;
  if (!collapse) return;
  browserWindow().queueMicrotask(() => {
    if (reloadCollapse !== collapse) return;
    if (currentEntry?.id !== collapse.departingId) {
      reloadCollapse = null;
      return;
    }
    if (!pendingBack) requestHistoryBack();
  });
}

export function goBackFrom(transition) {
  if (!canGoBackFrom(transition)) return false;
  if (!pendingBack) requestHistoryBack();
  return true;
}

export function goBackFromSearch() {
  // 改词会把来源或目录记录改成 search，只有确认父记录无搜索条件才自动返回。
  return currentEntry?.emptySearchParent === true && goBackFrom('search');
}

export function checkpointHistoryScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = 0;
  if (!initialized || restoring) return;
  checkpointCurrent();
}

export function scheduleHistoryScrollCheckpoint(delay = 150) {
  if (!initialized || restoring) return;
  clearTimeout(scrollTimer);
  scrollTimer = browserWindow().setTimeout(checkpointHistoryScroll, delay);
}

function finishHistoryRestore(token) {
  if (token !== restoreToken) return;
  restoring = false;
  const pending = deferredLayerOpens.filter(item => item.token === token);
  deferredLayerOpens = deferredLayerOpens.filter(item => item.token !== token);
  for (const item of pending) {
    if (layerRegistry.get(item.id)?.isOpen?.()) {
      openHistoryLayer(item.id, { mode: item.mode });
    }
  }
  const invalid = [...invalidLayers];
  invalidLayers.clear();
  for (const id of invalid) {
    if (!layerRegistry.get(id)?.isOpen?.()) discardHistoryLayer(id);
  }
}

// 用户在慢速回放期间选择继续编辑当前页，立即释放写锁。旧请求即便不响应取消也不再持有记录。
export function interruptHistoryRestore() {
  if (!restoring || !currentEntry) return;
  const route = captureRoute();
  const token = restoreToken;
  const transition = hasDetailRoute(route) ? 'detail' : layerIds(currentEntry).length ? 'layer' : 'route';
  navigationVersion += 1;
  writeState('replace', replaceManagedHistoryEntry(currentEntry, {
    route, transition, emptySearchParent: false, scrollY: currentScrollY(),
  }));
  finishHistoryRestore(token);
  restoreToken += 1;
}

async function handlePopState(event) {
  navigationVersion += 1;
  pendingBack = false;
  if (!config || !isManagedHistoryEntry(event.state, config.page)) return;
  /* 每个托管 popstate 都会取代上一轮恢复；早退分支同样必须作废旧 token，
     并主动解锁写历史，避免旧 finally 因 token 失配后再也无法清 restoring。 */
  const token = ++restoreToken;
  restoring = false;
  deferredLayerOpens = [];
  invalidLayers.clear();
  clearTimeout(scrollTimer);
  scrollTimer = 0;
  const departing = currentEntry;
  let target = cloneValue(event.state);
  if (retiredLayerTraversal) {
    const traversal = retiredLayerTraversal;
    retiredLayerTraversal = null;
    if (departing?.id === traversal.departingId && target.id === traversal.parentId) {
      target = replaceManagedHistoryEntry(target, { route: traversal.route, scrollY: traversal.scrollY });
      writeState('replace', target);
    }
  }
  /* Each record remembers only retirements pending on its own parent chain.
     Newly pushed records do not copy a session-wide table. Once an obsolete
     opener is reached, its own persisted flag handles future Forward/reload. */
  const retiredIds = new Set(departing?.parentId === target.id ? retiredLayerIds(departing) : []);
  if (retiredIds.size || isRetiredLayerOpening(target)) {
    const originalIds = layerIds(target);
    const removed = originalIds.filter(id => retiredIds.has(id));
    if (removed.length) {
      const openingRetiredLayer = target.transition === 'layer' && retiredIds.has(originalIds.at(-1));
      const pending = new Set(retiredLayerIds(target));
      for (const id of removed) {
        if (openingRetiredLayer && id === originalIds.at(-1)) pending.delete(id);
        else pending.add(id);
      }
      target = replaceManagedHistoryEntry(target, {
        layers: originalIds.filter(id => !retiredIds.has(id)).map(id => ({ id })),
        retiredLayerIds: [...pending],
        retiredLayerOpening: openingRetiredLayer || isRetiredLayerOpening(target),
      });
      writeState('replace', target);
    }
    if (isRetiredLayerOpening(target)) {
      const movingForward = target.parentId === departing?.id;
      const collapsingReload = reloadCollapse?.departingId === departing?.id && reloadCollapse?.parentId === target.id;
      if (collapsingReload) {
        target = replaceManagedHistoryEntry(target, { route: reloadCollapse.route, scrollY: reloadCollapse.scrollY });
        reloadCollapse = { ...reloadCollapse, departingId: target.id, parentId: target.parentId };
      }
      if (!movingForward) retiredLayerTraversal = {
        departingId: target.id, parentId: target.parentId, route: target.route, scrollY: target.scrollY,
      };
      writeState('replace', target);
      browserWindow().queueMicrotask(() => {
        if (currentEntry?.id !== target.id) return;
        if (movingForward) browserWindow().history.forward();
        else requestHistoryBack();
      });
      return;
    }
  }
  const departingLayers = layerIds(departing);
  const targetLayers = layerIds(target);
  // 首屏期间关闭再前进，浏览器里的子记录可能还没有最终路由。
  // 只恢复浮层，不能让 applyRoute 中止仍在进行的首书请求。
  if (startupLayerEntries.has(target.id) && target.transition === 'layer' && target.parentId === departing?.id) {
    target = replaceManagedHistoryEntry(target, { route: departing.route, scrollY: departing.scrollY });
    writeState('replace', target);
    reconcileDirectLayers(departingLayers, targetLayers);
    return;
  }
  // 刷新时若在旧弹层尚未折叠前又开了新层，关闭新层后继续折叠那条旧链。
  if (startupLayerEntries.has(departing?.id) && departing.parentId === target.id && !startupLayerEntries.has(target.id)
      && discardedTransientOnReload(target, departing.route)) {
    reloadCollapse = {
      departingId: departing.id, parentId: target.id, route: departing.route, scrollY: departing.scrollY,
    };
  }
  if (reloadCollapse) {
    const collapse = reloadCollapse;
    const collapsingExpectedParent = Boolean(
      departing?.id === collapse.departingId &&
      departing?.parentId === target.id &&
      collapse.parentId === target.id,
    );
    if (collapsingExpectedParent) {
      const continueCollapsing = discardedTransientOnReload(target, collapse.route);
      target = replaceManagedHistoryEntry(target, {
        route: collapse.route,
        layers: [],
        scrollY: collapse.scrollY,
      });
      writeState('replace', target);
      reconcileLayers([]);
      if (continueCollapsing) {
        reloadCollapse = {
          departingId: target.id,
          parentId: target.parentId,
          route: cloneValue(target.route),
          scrollY: target.scrollY,
        };
        scheduleReloadCollapse();
      } else {
        reloadCollapse = null;
      }
      return;
    }
    reloadCollapse = null;
  }
  const closingDirectLayer = Boolean(
    departing?.parentId === target.id &&
    departingLayers.length > targetLayers.length,
  );
  const sameSearchSession = Boolean(
    closingDirectLayer &&
    target.transition === 'search' &&
    departing?.sessionId &&
    target.sessionId &&
    departing.sessionId === target.sessionId,
  );
  if (closingDirectLayer) {
    target = replaceManagedHistoryEntry(target, {
      route: departing.route,
      scrollY: initialized ? currentScrollY() : departing.scrollY,
    });
    writeState('replace', target);
    if (sameSearchSession && config.isEmptySearchRoute?.(target.route) && target.parentId) {
      reconcileDirectLayers(departingLayers, targetLayers);
      browserWindow().queueMicrotask(() => requestHistoryBack());
      return;
    }
    /* 纯关浮层：route 已继承自离开记录，界面本来就与之一致。只收敛浮层，
       跳过路由重放与滚动恢复——否则列表会先被 resetScroll 跳到顶部、再被
       延迟的滚动恢复弹回原位，产生肉眼可见的闪屏。 */
    reconcileDirectLayers(departingLayers, targetLayers);
    return;
  }
  currentEntry = target;

  restoring = true;
  reconcileLayers(target.layers);
  try {
    const normalizedRoute = await config.applyRoute?.(
      cloneValue(target.route),
      { token, departing: cloneValue(departing), target: cloneValue(target) },
    );
    if (token !== restoreToken) return;
    if (normalizedRoute && typeof normalizedRoute === 'object') {
      const changes = { route: normalizedRoute };
      if (target.transition === 'detail' && !normalizedRoute.entry) changes.transition = 'route';
      target = replaceManagedHistoryEntry(target, changes);
      writeState('replace', target);
    }
    /* 用户可能在慢速 applyRoute 期间直接打开了浮层。只保留确实仍可见且
       调用过 openHistoryLayer 的新层；恢复结束后再按原 mode 正常登记。 */
    const preservedIds = deferredLayerOpens
      .filter(item => item.token === token && layerRegistry.get(item.id)?.isOpen?.())
      .map(item => item.id);
    reconcileLayers(target.layers, preservedIds);
    await config.restoreScroll?.(target.scrollY, { token });
  } catch (error) {
    console.error('[history] 恢复页面状态失败', error);
  } finally {
    finishHistoryRestore(token);
  }
}

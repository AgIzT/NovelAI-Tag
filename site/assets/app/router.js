import { state } from './state.js';
import { $ } from './utils.js';
import { encodePathCode } from './path-code.js';
import { serializeSearchFilters } from './search.js';
import { displayedSearchScope, hasActiveSearchRoute, searchFilterValues } from './search-state.js';
import { resolveAtlasEntryId } from './favorites-backup-core.js';
import { firstUnlockedCodex, isCodexLocked, isEntryAccessBlocked, isR18gBlocked, showNsfwLockedHint, showR18gLockedHint } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { setBrowsePath } from './browse-state.js';
import { landingPathOf } from './artist-style.js';
import {
  beginLayeredSearch,
  commitHistoryRoute,
  configureBrowserHistory,
  getManagedHistoryEntry,
  getHistoryNavigationVersion,
  initializeBrowserHistory,
  isRestoringHistory,
} from './browser-history.js';

const COMMUNITY_SORTS = new Set(['likes', 'featured', 'random']);
const routerActions = {
  onUrlSync: () => {},
  renderTree: () => {},
  applyFilter: () => {},
  openLightbox: () => {},
  updateVirtualCards: () => {},
  locateCard: entry => state.list.findIndex(e => e.id === entry.id && e._srcCodexId === entry._srcCodexId),
  applyHistoryRoute: async () => {},
  restoreHistoryScroll: async () => {},
  favoritesFolderCode: () => '',
  communityRouteState: () => null,
};

import { t as uiText } from './ui-language.js';
const DEFAULT_DOCUMENT_TITLE = '法典图鉴 · NovelAI 提示词';
const SITE_NAME = '法典图鉴';

export function setRouterActions(actions = {}) {
  Object.assign(routerActions, actions);
}

/* 根部署的 /share/<法典>/<词条> 是词条深链的规范地址：这条路由由 Pages Function 渲染 OG 卡，
   再把 App 外壳原样交付（注入 <base href="/">），所以地址栏停在它上面、复制即可分享。
   静态子路径部署没有这条 Function，写 URL 时会退回查询参数；读取端继续只认根级 /share。
   词条 id 里可能带 '/'，与后端 functions/_share.js 的 parseSharePath 保持同一种兜法。 */
export function readSharePathname(pathname) {
  const parts = String(pathname || '').split('/').filter(Boolean);
  if (parts[0] !== 'share' || parts.length < 2) return { codex: '', entry: '' };
  const decode = value => {
    try {
      return decodeURIComponent(value).trim();
    } catch {
      return String(value || '').trim();
    }
  };
  const rest = parts.slice(1).map(decode);
  return { codex: rest[0] || '', entry: rest.slice(1).join('/') };
}

export function readUrlState({ restore } = {}) {
  const params = new URLSearchParams(location.search);
  const hash = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  const share = readSharePathname(location.pathname);
  const pathValues = params.getAll('path');
  const path = pathValues.length > 1
    ? pathValues.map(seg => seg.trim()).filter(Boolean)
    : decodeLegacyPathParam(pathValues[0] || '');
  const codex = share.codex || params.get('c') || params.get('codex') || '';
  const hubZone = params.get('zone') === 'nsfw' ? 'nsfw' : '';
  const rawSort = params.get('sort') || '';
  const hubSort = COMMUNITY_SORTS.has(rawSort) ? rawSort : '';
  const hubCategory = (params.get('cat') || '').trim();
  const hubTag = (params.get('tag') || '').trim();
  const hubAuthor = (params.get('author') || '').trim();
  const hubModel = (params.get('model') || '').trim();
  const hubArtist = (params.get('artist') || '').trim();
  const hubTopic = (params.get('topic') || '').trim();
  const hubParams = params.get('params') === '1';
  const route = {
    codex,
    favorites: params.get('fav') === '1' || params.get('view') === 'favorites' || codex === 'favorites',
    scope: params.get('scope') || '',
    path,
    // 目录短码；旧的 path= 参数仍然照读，读到就优先用它，短码只是没有 path 时的来源。
    pathCode: params.get('p') || '',
    folderCode: params.get('fd') || '',
    q: params.get('q') || '',
    // f 允许重复；空值和非法值也必须原样交给搜索解析器，才能显示错误而不是退化成宽泛搜索。
    searchFilters: params.getAll('f'),
    entry: share.entry || params.get('entry') || hash.get('entry') || '',
    imageIndex: urlImageIndex(params.get('image') || hash.get('image')),
    updateFilter: params.get('update') || (params.get('new') === '1' ? 'latest' : ''),
    ...(hubZone ? { hubZone } : {}),
    ...(hubSort ? { hubSort } : {}),
    ...(hubAuthor && params.get('received') === '1' ? { hubReceived: true } : {}),
    ...(hubCategory ? { hubCategory } : {}),
    ...(hubTag ? { hubTag } : {}),
    ...(hubAuthor ? { hubAuthor } : {}),
    ...(hubModel ? { hubModel } : {}),
    ...(hubArtist ? { hubArtist } : {}),
    ...(hubTopic ? { hubTopic } : {}),
    ...(hubParams ? { hubParams: true } : {}),
  };
  // 分享和收藏地址有意不携带本机上下文。只有同一托管记录与地址完全相符时才还原。
  if (!restore || restore.codex !== route.codex || location.hash
      || atlasUrlForRoute(restore) !== location.pathname + location.search) return route;
  if (route.entry && (route.favorites || restore.siteSearch) && restore.entrySource) {
    route.entrySource = String(restore.entrySource);
  }
  if (route.favorites) {
    route.favSource = String(restore.favSource || '');
    route.favSort = restore.favSort;
  } else if (restore.siteSearch) {
    if (Array.isArray(restore.searchReturnPath)) route.searchReturnPath = restore.searchReturnPath.slice();
  } else if (share.entry) {
    // 普通详情的短链省略了背景列表。只恢复列表字段，词条与图序仍由地址决定。
    route.q = String(restore.q || '');
    route.searchFilters = searchFilterValues(restore);
    route.scope = restore.scope;
    route.updateFilter = restore.updateFilter;
    if (Array.isArray(restore.path)) route.path = restore.path.slice();
    for (const key of ['hubZone', 'hubSort', 'hubReceived', 'hubCategory', 'hubTag', 'hubAuthor',
      'hubModel', 'hubArtist', 'hubTopic', 'hubParams']) {
      if (restore[key]) route[key] = restore[key];
    }
  }
  return route;
}

function urlImageIndex(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number) - 1) : 0;
}

export function captureAtlasRoute(entryOverride, sourceOverride) {
  const active = state.lightbox.entry;
  const entry = entryOverride === undefined ? (active?.id || '') : String(entryOverride || '');
  const source = sourceOverride || (active?.id === entry ? active._srcCodexId : '');
  const routeCodex = (state.favoritesView || state.siteSearchView) ? (state.browseCodex?.id || firstUnlockedCodex()?.id || '') : (state.codex?.id || '');
  return {
    codex: routeCodex,
    favorites: Boolean(state.favoritesView),
    siteSearch: Boolean(state.siteSearchView),
    scope: displayedSearchScope(),
    path: [...(state.activePath || [])],
    searchReturnPath: [...(state.searchReturnPath || [])],
    q: state.query.trim(),
    searchFilters: captureSearchFilterValues(),
    entry,
    // 合成页里的 ID 只在来源书内唯一。来源仅存在本机历史中，不写进分享地址。
    ...(entry && source && (state.favoritesView || state.siteSearchView) ? { entrySource: source } : {}),
    imageIndex: Math.max(0, Number(state.lightbox.index) || 0),
    updateFilter: String(state.updateFilter || ''),
    ...(state.favoritesView ? {
      folderCode: routerActions.favoritesFolderCode(),
      favSource: state.favSource || '',
      favSort: state.favSort || 'recent',
    } : {}),
    ...(routeCodex === 'community' && !state.favoritesView && !state.siteSearchView
      ? (routerActions.communityRouteState?.() || {})
      : {}),
  };
}

function captureSearchFilterValues() {
  if (Array.isArray(state.searchFilterValues)) return state.searchFilterValues.map(value => String(value ?? ''));
  if (Array.isArray(state.searchPlan?.filterValues)) return state.searchPlan.filterValues.map(value => String(value ?? ''));
  return serializeSearchFilters(state.searchPlan?.filters || []);
}

export { hasActiveSearchRoute };

/* 全站搜索首次构建要异步加载多本法典：首个 push 请求可能被后续输入取消，而后续
   输入按常规只请求 replace。这里根据历史事实补回“第一次进入搜索必须 push”的不变量；
   移动搜索已有自己的 layered 结构，有浮层时绝不能在这里额外加一层。 */
export function resolveAtlasHistoryMode(requestedMode, route, {
  transition,
  sessionId,
  currentEntry = getManagedHistoryEntry(),
} = {}) {
  const mode = requestedMode || 'replace';
  const layers = Array.isArray(currentEntry?.layers) ? currentEntry.layers : [];
  const startsUnrecordedSearch = mode === 'replace'
    && transition === 'search'
    && Boolean(String(sessionId || ''))
    && Boolean(currentEntry?.id)
    && currentEntry.sessionId !== sessionId
    && layers.length === 0
    && !hasActiveSearchRoute(currentEntry.route)
    && hasActiveSearchRoute(route);
  return startsUnrecordedSearch ? 'push' : mode;
}

/* App 可能被 Function 挂在 /share/... 下交付，那时 location.pathname 不是站点根。
   注入的 <base href="/"> 让 document.baseURI 始终指向根，用它算基准最稳。 */
function appBasePath() {
  try {
    return new URL(document.baseURI).pathname.replace(/[^/]*$/, '') || '/';
  } catch {
    return '/';
  }
}

export function documentTitleForRoute(route, codex = state.codex) {
  const localTitle = typeof document !== 'undefined' && document.body?.classList.contains('local-edition')
    ? String(document.body.dataset?.localTitle || '').trim()
    : '';
  if (localTitle) return localTitle.replace(/^法典图鉴本地版/, uiText('法典图鉴本地版'));
  const entryId = String(route?.entry || '');
  if (entryId && codex && !isCodexLocked(codex)) {
    const active = state.lightbox?.entry;
    const displaying = state.codex === codex && active?.id === entryId
      && (!route.entrySource || route.entrySource === active._srcCodexId);
    const entry = displaying ? active : resolveDeepLinkEntry(codex, entryId, route.entrySource);
    // 延迟打开详情和浏览器回放前也会写页签。此时仍需核对来源和词条分级。
    if (!entry || isEntryAccessBlocked(entry) || (!displaying && isContentBlocked(entry))) return uiText(DEFAULT_DOCUMENT_TITLE);
    const entryTitle = String(entry.title || '').trim();
    // 收藏/全站搜索使用合成法典；词条上的来源标题才是用户真正打开的那本书。
    // 没有来源标记时再退回当前视图标题，兼容旧数据和普通法典。
    const codexTitle = String(entry?._srcCodexTitle || codex.title || '').trim();
    if (entryTitle && codexTitle) return `${entryTitle} · ${codexTitle} | ${SITE_NAME}`;
  }
  return uiText(DEFAULT_DOCUMENT_TITLE);
}

function syncDocumentTitle(route) {
  if (typeof document !== 'undefined') document.title = documentTitleForRoute(route);
}

export function atlasUrlForRoute(route) {
  const base = appBasePath();
  const virtualView = Boolean(route.favorites || route.siteSearch);
  /* 根部署开着灯箱就把地址栏换成 /share/<法典>/<词条>——那条路由带 OG 卡，用户直接复制
     也能出预览图。非根静态部署没有 Function，只能用下方查询串保证刷新可达。收藏 / 全站搜索
     是私人视图，换过去会把上下文丢给收链接的人，所以同样维持查询串形态。 */
  if (route.entry && route.codex && !virtualView && base === '/') {
    const imageIndex = Math.max(0, Math.trunc(Number(route.imageIndex) || 0));
    return `${base}share/${encodeURIComponent(route.codex)}/${encodeURIComponent(route.entry)}${imageIndex ? `?image=${imageIndex + 1}` : ''}`;
  }

  const params = new URLSearchParams();
  if (route.codex) params.set('c', route.codex);
  if (route.favorites) params.set('fav', '1');
  if (route.updateFilter) params.set('update', route.updateFilter);
  if (route.codex === 'community' && !virtualView) {
    if (route.hubZone === 'nsfw') params.set('zone', 'nsfw');
    if (COMMUNITY_SORTS.has(route.hubSort)) params.set('sort', route.hubSort);
    if (route.hubAuthor && route.hubReceived) params.set('received', '1');
    if (route.hubCategory) params.set('cat', route.hubCategory);
    if (route.hubTag) params.set('tag', route.hubTag);
    if (route.hubAuthor) params.set('author', route.hubAuthor);
    if (route.hubModel) params.set('model', route.hubModel);
    if (route.hubArtist) params.set('artist', route.hubArtist);
    if (route.hubTopic) params.set('topic', route.hubTopic);
    if (route.hubParams) params.set('params', '1');
  }
  const q = String(route.q || '').trim();
  const searchFilters = searchFilterValues(route);
  if (q) params.set('q', q);
  for (const filter of searchFilters) params.append('f', filter);
  // 收藏链接只用 fav=1 表示范围。原来的本书 / 全站偏好仍随托管历史恢复。
  if (!route.favorites && hasActiveSearchRoute({ q, searchFilters })) {
    params.set('scope', route.siteSearch || route.scope === 'site' ? 'site' : 'codex');
  }
  const path = route.path || [];
  // 中文目录名逐字 percent-encode 是 9 个字符一个汉字，改发短码，反解在 path-code.js。
  const code = encodePathCode(path);
  if (route.favorites) {
    if (route.folderCode) params.set('fd', route.folderCode);
  } else if (code) params.set('p', code);
  if (route.entry) params.set('entry', route.entry);
  if (route.entry && Number(route.imageIndex) > 0) params.set('image', String(Math.trunc(route.imageIndex) + 1));
  const query = params.toString();
  return `${base}${query ? `?${query}` : ''}`;
}

export function configureAtlasHistory() {
  configureBrowserHistory({
    page: 'atlas',
    captureRoute: captureAtlasRoute,
    // 首次加载还没有落地或读取失败时，保留原链接的词条、目录短码和查询供重试。
    urlForRoute: route => state.codex ? atlasUrlForRoute(route) : undefined,
    applyRoute: (route, context) => routerActions.applyHistoryRoute(route, context),
    restoreScroll: (top, context) => routerActions.restoreHistoryScroll(top, context),
    isEmptySearchRoute: route => !hasActiveSearchRoute(route),
  });
}

export function initializeAtlasHistory(route) {
  return initializeBrowserHistory({ route });
}

export function syncUrlState(options = {}) {
  const {
    entry,
    saveBrowse = true,
    transition,
    sessionId,
    consumeLayer = false,
    parentScrollY,
  } = options;
  const requestedHistoryMode = options.historyMode || 'replace';
  if (!state.codex) return;
  const entryId = entry === undefined ? (state.lightbox.entry?.id || '') : entry;
  const route = captureAtlasRoute(entryId, options.entrySource);
  if (options.preserveSearch) {
    // 撤权必须及时改掉失效的底书和目录，但不能把尚未提交的搜索写进返回页。
    const previous = getManagedHistoryEntry()?.route;
    if (previous && Boolean(previous.favorites) === route.favorites && Boolean(previous.siteSearch) === route.siteSearch) {
      route.q = String(previous.q || '');
      route.searchFilters = searchFilterValues(previous);
      route.scope = previous.scope;
    }
  }
  if (entryId && Number.isFinite(options.imageIndex)) route.imageIndex = Math.max(0, Math.trunc(options.imageIndex));
  const historyMode = resolveAtlasHistoryMode(requestedHistoryMode, route, { transition, sessionId });
  // history restore 会暂时禁止 URL 写入，但灯箱仍在开合；标题不能因此停在上一条词条。
  syncDocumentTitle(route);
  if (isRestoringHistory()) return;
  commitHistoryRoute({
    mode: historyMode,
    transition,
    sessionId,
    consumeLayer,
    parentScrollY,
    route,
  });
  if (saveBrowse) routerActions.onUrlSync(entryId);
}

export function beginAtlasLayeredSearch(sessionId) {
  return beginLayeredSearch('mobile-search', sessionId, captureAtlasRoute());
}

function decodeLegacyPathParam(value) {
  return String(value || '')
    .split('/')
    .map(seg => {
      try {
        return decodeURIComponent(seg).trim();
      } catch {
        return String(seg || '').trim();
      }
    })
    .filter(Boolean);
}

export function resolveDeepLinkEntry(codex, entryId, entrySource = '') {
  if (!codex?.entries || !entryId) return null;
  const rawId = String(entryId);
  if (codex.view === 'favorites' || codex.view === 'site-search') {
    const matches = codex.entries.filter(item => item.id === rawId && (!entrySource || item._srcCodexId === entrySource));
    if (matches.length === 1) return matches[0];
    // 旧记录没有来源时，只有当前列表能唯一确定的候选才可恢复。
    if (matches.length > 1 && !entrySource && codex === state.codex) {
      const visible = state.list.filter(item => item.id === rawId);
      if (visible.length === 1) return matches.find(item => item._srcCodexId === visible[0]._srcCodexId) || null;
    }
    return null;
  }
  const aliases = Array.isArray(codex.aliases)
    ? codex.aliases.map(alias => String(alias || '').trim()).filter(Boolean)
    : [];
  const uniqueMatches = ids => {
    const matches = [];
    for (const id of ids) {
      // 真实 ID 优先；被合并的旧 ID 才按书内精确映射转到现存套图。
      let entry = codex.entries.find(candidate => candidate.id === id);
      if (!entry) {
        const targetId = resolveAtlasEntryId(id, codex.entryAliases);
        if (targetId !== id) entry = codex.entries.find(candidate => candidate.id === targetId);
      }
      if (entry && !matches.some(item => item.id === entry.id)) matches.push(entry);
    }
    return matches;
  };
  let matches = uniqueMatches([rawId]);
  if (!matches.length) {
    const forwardIds = aliases
      .filter(alias => rawId.startsWith(`${alias}-`) && alias !== codex.id)
      .map(alias => `${codex.id}${rawId.slice(alias.length)}`);
    matches = uniqueMatches(forwardIds);
  }
  if (!matches.length && rawId.startsWith(`${codex.id}-`)) {
    // 兼容短链修复前生成的 canonical 前缀 ID；来源信息丢失时多候选必须拒绝。
    const reverseIds = aliases
      .filter(alias => alias !== codex.id)
      .map(alias => `${alias}${rawId.slice(codex.id.length)}`);
    matches = uniqueMatches(reverseIds);
  }
  return matches.length === 1 ? matches[0] : null;
}

export function openEntryDeepLink(entryId, options = {}) {
  if (!state.codex || !entryId) return false;
  const { imageIndex = 0, historyMode = 'none', consumeLayer = false, entrySource,
    recordRecent = !isRestoringHistory() } = options;
  const entry = resolveDeepLinkEntry(state.codex, entryId, entrySource);
  if (!entry && state.codex._head && state.codex._head.status !== 'failed') {
    const version = getHistoryNavigationVersion();
    const book = state.codex.id;
    const draft = $('#search')?.value;
    options.onDeferred?.();
    routerActions.openWhenWhole?.(() => {
      // 书没变也可能刚换过目录、搜索或后退。只让发起这次等待的那条记录打开详情。
      if (state.codex?.id !== book || getHistoryNavigationVersion() !== version || $('#search')?.value !== draft) return;
      openEntryDeepLink(entryId, { ...options, recordRecent, historyMode: historyMode === 'none' ? 'replace' : historyMode });
    });
    return false;
  }
  if (!entry) {
    syncUrlState({ historyMode: 'replace', entry: '' });
    return false;
  }
  if (isR18gBlocked(entry)) {
    showR18gLockedHint();
    syncUrlState({ entry: '' });
    return false;
  }
  if (isEntryAccessBlocked(entry)) {
    showNsfwLockedHint();
    syncUrlState({ entry: '' });
    return false;
  }
  // 共创：先切到这篇所在的分区（常规 / NSFW），列表和上一张 / 下一张才对得上。
  if (state.codex.id === 'community' && typeof document.dispatchEvent === 'function') {
    document.dispatchEvent(new CustomEvent('community:before-open', { detail: { entry } }));
  }
  /* push：调用方刚记下一条列表记录、要在其上开详情（最近浏览）。记录里的目录过期、
     卡片不在当前列表时也改到词条所在目录，并就地改写那条列表记录，关灯箱才落在卡片上。 */
  const landing = historyMode === 'push';
  // 共创的目录由独立筛选器管理；深链不能暗中锁住一个静态目录，使之后的署名筛选漏图。
  if (!state.favoritesView && state.codex.id !== 'community' && !hasActiveSearchRoute({ q: state.query, searchFilters: state.searchFilterValues })
      && entry.path?.length
      && (!state.activePath.length || (landing && !state.list.some(item => item.id === entry.id)))) {
    setBrowsePath(landingPathOf(entry, state.codex));
    routerActions.renderTree();
    routerActions.applyFilter({ resetScroll: true });
    if (landing) syncUrlState({ historyMode: 'replace', entry: '', saveBrowse: false });
  }
  const index = routerActions.locateCard(entry);
  const placement = index >= 0 ? state.placements[index] : null;
  if (placement) {
    const top = Math.max(0, placement.top + $('#masonry').getBoundingClientRect().top + window.scrollY - 120);
    window.scrollTo({ top, left: 0, behavior: 'auto' });
    // 已在目标附近渲染过的卡片无需再全部测高，仅校准本次滚动新挂的卡。
    routerActions.updateVirtualCards();
  }
  const node = index >= 0 ? state.nodes.get(index) : null;
  const img = node?.querySelector('.card-img');
  // 点击卡片与刷新 / 前进恢复共用详情能力，不把无图词条退回列表。
  routerActions.openLightbox(entry, imageIndex, img || null, {
    allowEmpty: true,
    historyMode,
    consumeLayer,
    recordRecent,
  });
  return entry.id;
}

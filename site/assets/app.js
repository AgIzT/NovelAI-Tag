import { state, ADULT_CONFIRMATION_STORAGE_KEY, RECENT_STORAGE_KEY, LAST_BROWSE_STORAGE_KEY, NSFW_STORAGE_KEY, R18G_STORAGE_KEY, DENSITY_STORAGE_KEY, SEARCH_SCOPE_STORAGE_KEY, PAGE_GLOW_STORAGE_KEY, normalizeSearchScope } from './app/state.js';
import { $, esc, safeJsonParse, updateSearchClear, prefersReducedMotion } from './app/utils.js';
import { setupSiteAnalytics, recordSiteEvent, beginSiteSearchObservation, cancelSiteSearchObservation, beginSiteViewTiming } from './app/site-analytics.js';
import { setLoading, showSkeleton, hideSkeleton, replaceSkeleton, toast } from './app/feedback.js';
import { waitForConsumer, yieldToInput } from './app/view-work.js';
import { isCodexLocked, firstUnlockedCodex, showNsfwLockedHint, isEntryAccessBlocked, isR18gPath } from './app/access.js';
import { setButtonBusy } from './app/ui-motion.js';
import { fetchCodexHead, followHead, graftHead, hurryHead, isHeadCodex, setHeadActions, wholeBook } from './app/codex-head.js';
import { loadBootstrapData, loadAboutData, fetchCodex, findCodexMeta, loadedSourceCodex, notifyCodexDataStatus, onCommunityAliasesChange, codexUpdateFilters, entryMatchesUpdateFilter, resolveUpdateFilter, buildTreeFromEntries, normalizeCodex } from './app/data.js';
import { COMMUNITY_CODEX_ID, COMMUNITY_META, COMMUNITY_META_POLL_MS, COMMUNITY_VISIBLE_COOLDOWN_MS, communitySource } from './app/community-codex.js';
import { initCommunityActions } from './app/community-actions.js';
import { replaceCommunityEntries } from './app/community-refresh.js';
import { applyCommunityRouteState, captureCommunityRouteState, filterCommunityEntries, initCommunityHub, prepareCommunityArtists, prepareCommunityHub } from './app/community-hub.js';
import { initCommunityComposer } from './community/compose-entry.js';
import { sortCategoryEntries } from './app/category-order.js';
import { parseSearchFilter, parseSearchQuery, matchSearchPlan, prepareSearchMatches, rankSearchResults, splitSearchPhrases } from './app/search.js';
import { prepareSearchZh } from './app/search-zh.js';
import { findRelatedDirectories, listSearchDirectories, prepareSearchDirectories } from './app/search-directories.js';
import { renderRelatedDirectories, renderSearchFilters, renderSearchStatus } from './app/search-ui.js';
import { hasEntryImage, primeResourceHints, isLocalOrigin } from './app/media.js';
import { favKey, isFav, refreshMountedFavoriteButtons, setFavoritesActions, toggleFav } from './app/favorites.js';
import { setupFavoritesBackup, subscribeFavoritesChanges, emitFavoritesChanged } from './app/favorites-backup.js';
import { libraryKeys } from './app/favorites-library-core.js';
import { ensureLibrary, librarySnapshot, refreshLibraryCodexes, setLibraryStoreActions, setupLibraryStore, subscribeLibrary } from './app/favorites-library-store.js';
import { setupFavoritesView, setFavoritesViewActions, syncFavoritesView, renderFavoritesRail, renderFavoritesHeader, filterFavoritesScope, filterFavoritesEntries, prepareFavoritesIndex, decorateFavoriteCard, refreshFavoriteBadges, hasFolderBadge, openOrganize, invalidateOrganizeRequest, restoreFavoriteObjects, refreshOpenOrganize, toggleFavoritesFolders } from './app/favorites-view.js';
import { buildFavoritesCodex, FAVORITES_CODEX_ID, reuseMountedFavorites, syncFavoriteSourceStatus } from './app/fav-codex.js';
import { buildSiteSearchCodex, startSiteSearchFeed, SITE_SEARCH_CODEX_ID } from './app/site-search.js';
import { renderList, clearMasonry, updateVirtualCards, setMasonryActions, settleCardEntry, captureMasonryAnchor, restoreMasonryAnchor, prepareBookSizes } from './app/masonry.js';
import { openLightbox, closeLightbox, switchLightboxEntry, renderLightbox, refreshLightboxNavigation } from './app/lightbox.js';
import { copyEntry } from './app/copy.js';
import { openReportDialog } from './app/report.js';
import { captureAtlasRoute, configureAtlasHistory, hasActiveSearchRoute, initializeAtlasHistory, readUrlState, syncUrlState, openEntryDeepLink, setRouterActions } from './app/router.js';
import { decodeCodexPathCode, normalizeCodexRoutePath } from './app/codex-route-compat.js';
import { encodePathCode } from './app/path-code.js';
import { accessibleEntries, prepareAccessView, invalidateAccessViewMemo, setupCodexPicker, setupAbout, setupTreeSpy, updateCodexPickerState, syncCodexPickerCounts, renderTree, renderCodexHeader, refreshSearchNavigation, renderBannerIdentity, updateRailActive, updateResultBar, updateEmptyState, setCodexUiActions, codexCoverUrl, codexCoverStyle, selectPathByPath, visibleTree, visibleEntryCount, renderCategoryRail } from './app/codex-ui.js';
import { STYLE_CODEX_ID, SINGLE_ROOT, supportsArtistStyles, loadArtistStyles, attachArtistStyles, inSingleSection, selectStyleEntries, deduplicateStyleEntries, sortStyleEntries, prepareArtistOrder, preparedArtistOrder, styleActive, pickedArtistEntries, artistDivision, setArtistDivision } from './app/artist-style.js';
import { bindArtistStyleUi, renderArtistProfile, setStyleUiActions } from './app/artist-style-ui.js';
import { canAnimateSwitch, beginCodexSwitch, cancelCodexSwitch, showBookPending } from './app/codex-switch.js';
import { normalizeRecentEntries, normalizeLastBrowse, restoreBrowseScroll, scheduleBrowseStateSave, suppressBrowseStateSave, setHistoryActions, renderHistoryPanel } from './app/history.js';
import { bindUI, applyDensity, setUiActions, updateSearchScopeControl } from './app/ui.js';
import { readPreference, writePreference } from './app/preferences-storage.js';
import { setUpdatesActions, loadUpdates, markBatchBookRead, bookPreviews } from './app/updates.js';
import { maybeShowOnboarding } from './app/onboarding.js';
import { startIntro, beginIntroReveal, markIntroDataReady, introSettled, setIntroFeatured, setIntroBirthdayCover } from './app/intro.js';
import { setupPageGlow } from './app/page-glow.js';
import { setupCardDepth } from './app/card-depth.js';
import { pinFeatured, isFeaturedEntry, featuredArtistName } from './app/featured.js';
import { setupArtistPick, setArtistPickActions, decorateArtistPickCard, leanArtistCard } from './app/artist-pick.js';
import { isBirthday, BIRTHDAY_CODEX_ID } from './app/birthday.js';
import { pickInitialCodex, requestedCodexFromLocation } from './app/initial-codex.js';
import { dismissResumePrompt, setupResumePrompt } from './app/resume-prompt.js';
import { isHistoryRestoreToken, persistedHistoryState } from './app/browser-history.js';
import { setupTagRelay, refreshRelayAccess } from './app/tag-relay.js';
import { loadContentBlocking, isContentBlocked, prepareBlocking, getBlockingStatus, getBlockedWords } from './app/content-blocking.js';
import { setupContentBlocking, hideCard, setBlockingUiActions, updateBlockingSummary } from './app/content-blocking-ui.js';

let codexLoadSeq = 0;
let pendingCodexLoad = null;
let favoritesBackupBound = false;
let favoritesFolderHistoryActive = false;
let favoritesBuiltKeys = new Set();
let favoritesPreviewEntries = [];
let favoritesPreviewStamp = '';
let communityDeferredDeepLink = null;
const favoriteItemsStamp = () => libraryKeys(librarySnapshot()).join('\n');
async function prepareFavoritesEntries() {
  const stamp = favoriteItemsStamp();
  const preview = await buildFavoritesCodex();
  if (stamp !== favoriteItemsStamp()) return prepareFavoritesEntries();
  // 慢书到齐时，共创来源可能已经换版或不可用。只校准预览，不能动收藏墙的构建状态。
  const snapshot = preview.communityStamp && communitySource.peek();
  if (preview.communityStamp && preview.communityStamp !== snapshot?.communityStamp) {
    const fresh = snapshot ? normalizeCodex(snapshot, findCodexMeta(COMMUNITY_CODEX_ID) || COMMUNITY_META)
      : unavailableCommunityCodex();
    favoritesPreviewEntries = replaceCommunityEntries(preview, fresh, { isFavorite: isFav }).entries;
  } else favoritesPreviewEntries = preview.entries;
  favoritesPreviewStamp = stamp;
}
const favoritesFolderCode = (folder = state.favFolder) => folder === '_unsorted' ? '_unsorted'
  : encodePathCode([librarySnapshot().folders.find(item => item.id === folder)?.name].filter(Boolean));
const resolveFavoriteFolder = code => code === '_unsorted' ? code
  : librarySnapshot().folders.find(folder => encodePathCode([folder.name]) === code)?.id || '';
let searchDirectoryOptionCache = { directories: null, sourceView: false, options: [] };
const codexPickerTitle = c => c?.selectorTitle || c?.title || '';
const setOnlyFavControl = checked => {
  state.onlyFav = Boolean(checked);
  const onlyFav = $('#onlyFav');
  if (onlyFav) onlyFav.checked = state.onlyFav;
};
const virtualView = () => state.favoritesView || state.siteSearchView;
const searchFilterValues = route => Array.isArray(route?.searchFilters)
  ? route.searchFilters.map(value => String(value ?? ''))
  : [];
const hasActiveSearchState = () => Boolean(state.query.trim() || state.searchFilterValues.length);
const compileSearchState = (rawQuery = state.query, filters = state.searchFilterValues) => {
  const plan = parseSearchQuery(rawQuery, filters);
  state.query = plan.canCanonicalize ? plan.canonicalQuery : String(rawQuery || '');
  state.searchDraft = state.query;
  state.searchFilters = [...plan.filters];
  state.searchFilterValues = [...plan.filterValues];
  state.searchIssues = [...plan.issues];
  state.searchPlan = plan;
  return plan;
};
const requestedUpdateFilter = route => String(route?.updateFilter || (route?.onlyNew ? 'latest' : ''));
const hasOwnRouteField = (route, key) => Object.prototype.hasOwnProperty.call(route || {}, key);
const canonicalListContext = route => {
  const value = {
    ...(route || {}),
    entry: '',
    imageIndex: 0,
    updateFilter: resolveUpdateFilter(state.codex, requestedUpdateFilter(route)),
  };
  delete value.onlyImaged;
  delete value.onlyNew;
  return JSON.stringify(Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
  ));
};
const historyRouteNeedsCanonicalization = (route, normalizedRoute) => Boolean(
  hasOwnRouteField(route, 'onlyImaged')
  || hasOwnRouteField(route, 'onlyNew')
  || requestedUpdateFilter(route) !== String(normalizedRoute?.updateFilter || '')
  || String(route?.q || '').trim() !== String(normalizedRoute?.q || '').trim()
  || JSON.stringify(searchFilterValues(route)) !== JSON.stringify(searchFilterValues(normalizedRoute))
  // 旧 id 只用于判定并册前的目录来源；一旦迁移完成，历史记录与地址栏都写回正式 id。
  || Boolean(route?.codex && route.codex !== normalizedRoute?.codex)
  || Boolean(route?.favorites && (
    String(route.folderCode || '') !== String(normalizedRoute?.folderCode || '')
    || String(route.favSource || '') !== String(normalizedRoute?.favSource || '')
    || String(route.favSort || 'recent') !== String(normalizedRoute?.favSort || 'recent')
  ))
);
const announceCodexLoaded = codex => {
  document.dispatchEvent(new CustomEvent('codex:loaded', { detail: { codex } }));
};
const historyModeFor = (options, fallback = 'push') => options.historyMode || fallback;
const urlSearchScope = urlState => {
  if (!urlState) return state.searchScope;
  if (urlState.scope) return normalizeSearchScope(urlState.scope);
  return hasActiveSearchRoute(urlState) ? 'codex' : state.searchScope;  // 旧搜索链接继续按当前法典搜索解释
};
const applyUrlSearchScope = urlState => {
  if (!urlState) return;
  state.searchScope = urlSearchScope(urlState);
  updateSearchScopeControl();
};
const siteSearchStillWanted = options => Boolean(
  hasActiveSearchRoute(options.urlState)
  || (state.searchScope === 'site' && hasActiveSearchState()),
);

function renderCodexView(codex, seq, {
  options,
  parentScrollY,
  primeCodexes = [codex],
  enterView,
  selectedCodexId,
  buttonCodex,
  buttonFallback,
  resolveUrlState,
  applyViewUrlState,
  resolveQuery,
  resolveFilters = urlState => searchFilterValues(urlState),
  keepIdentity = false,
  closeOldLightbox = false,
}) {
  if (seq !== codexLoadSeq || isCodexLocked(codex) || options.isCurrent?.() === false) return;
  // 换书动画等待期间，社区来源可能已完成更新。
  codex = reconcileCommunityBook(codex);
  if (closeOldLightbox && state.lightbox?.entry) {
    closeLightbox({ historyMode: options.isCurrent ? 'none' : 'replace', immediate: true });
  }
  primeResourceHints({ codexes: primeCodexes });
  if (codex.view !== 'favorites') stopFavoritesLoad();
  enterView(codex);
  // 跨页分级变化会重开同一视图。它和增量刷新一样，需要按最新版本重验正在看的详情。
  const refreshDetail = installRefreshedCodex(codex);
  communityDeferredDeepLink = null;
  if (codex.id === COMMUNITY_CODEX_ID) syncCodexPickerCounts(codex);
  syncCommunityActions();
  const c = state.codex;
  const selectId = selectedCodexId(c);
  const codexSelect = $('#codexSelect');
  if (codexSelect && selectId) codexSelect.value = selectId;
  $('#codexTitle').textContent = c.title;
  const codexBtnText = $('#codexBtnText');
  if (codexBtnText) codexBtnText.textContent = codexPickerTitle(buttonCodex(c)) || buttonFallback(c);
  updateCodexPickerState();
  const urlState = resolveUrlState(c);
  applyViewUrlState(urlState, c);
  favoritesFolderHistoryActive = false;
  // 短码要等法典树到手才能反解；旧的 path= 参数还在的话优先用它，免得老链接改语义。
  const requestedPath = urlState?.path?.length ? urlState.path : decodeCodexPathCode(c, urlState?.pathCode);
  const nextPath = normalizeCodexRoutePath(c, requestedPath, urlState?.codex || c.id);
  state.activePath = state.favoritesView || (!state.allowR18g && isR18gPath(nextPath)) ? [] : nextPath;
  state.query = resolveQuery(urlState);
  state.searchFilterValues = resolveFilters(urlState);
  compileSearchState();
  state.seenAnimated.clear();
  state.recentRandomIds = [];
  if (!options.keepSearchInput) $('#search').value = state.query;
  updateSearchClear();
  syncFavoritesView();
  renderTree();
  if (!state.favoritesView) renderCodexHeader({ keepIdentity });
  if (options.saveBrowse === false) suppressBrowseStateSave(2000);
  // 从另一册直接开详情时，首批直接挂目标卡周围的节点，避免先渲染页首再整批卸下。
  const initialEntry = options.transition === 'detail' && !virtualView() && state.activePath.length
    ? urlState?.entry : '';
  applyFilter({ resetScroll: true, initialEntry, onSearchSettled: options.onSearchSettled, prepared: options.prepared });
  refreshDetail?.();
  syncUrlState({
    historyMode: historyModeFor(options),
    transition: options.transition || 'route',
    sessionId: options.sessionId,
    consumeLayer: Boolean(options.consumeLayer),
    parentScrollY,
    entry: urlState?.entry || '',
    imageIndex: urlState?.imageIndex || 0,
    saveBrowse: options.saveBrowse !== false,
  });
  if (urlState?.entry && options.autoOpenEntry !== false) {
    const entryId = urlState.entry;
    window.setTimeout(() => {
      // 页面到齐后的等待期间，用户可能已经换书、开另一张图或关闭详情。
      if (seq !== codexLoadSeq || state.codex !== c || readUrlState().entry !== entryId) return;
      const imageIndex = urlState.imageIndex || 0;
      const opened = openEntryDeepLink(entryId, { imageIndex });
      if (!opened && c.id === COMMUNITY_CODEX_ID) {
        const linked = c.entries.find(entry => entry.id === entryId);
        if (!linked) toast('这条投稿不存在或已下架', '!');
        else if (isEntryAccessBlocked(linked)) communityDeferredDeepLink = { entry: entryId, imageIndex };
      }
    }, 180);
  }
  setLoading('');
  headSearchSettle = null;
  followHead(virtualView() ? state.browseCodex : c);
  if (!c._siteSearchPendingSources) notifyCodexDataStatus(c);
  options.onViewRendered?.(urlState);
  if (options.viewTiming) {
    if (isHeadCodex(c)) headTimings.set(c, options.viewTiming);
    options.viewTiming(isHeadCodex(c) ? 'partial' : 'full', state.list.length > 0);
  }
  announceCodexLoaded(c);
}

function commitCodexView(seq, options, render) {
  if (seq !== codexLoadSeq || options.isCurrent?.() === false) return;
  if (options.isCurrent) showSkeleton(seq);
  return replaceSkeleton(seq, render);
}

async function runCodexViewTransition(seq, render, { wasSwitching, transition, isCurrent = () => true, waitForPanel = true }) {
  if (!isCurrent()) return;
  /* 换法典用同文档 View Transition 做整页交叉淡化（数据已就绪，回调内纯同步渲染，不冻结页面）；
     首次进站没有旧画面、减少动效、老浏览器 → 直接渲染 */
  if (wasSwitching && transition !== 'none' && !prefersReducedMotion() && typeof document.startViewTransition === 'function') {
    /* 先等选择菜单/面板退场再开始变形——切换动效别被浮层挡住白播一场。
       ⚠ 这个数必须大于最慢的浮层退场时长：.codex-menu / .search-filter-panel / .updates-popover
       都是 `display .22s allow-discrete`（styles.css），退场期间浮层仍然占屏。原来的 170ms
       是浮层还只有 ~180ms 时定的，2026-09-05 浮层改成 220ms 后就赶不上了——旧快照会把
       整块法典面板一起拍进去，跟着整场过渡当残影飘。220 + 60 留余量：实测只留 20ms
       余量时仍有边界个例赶不上。改 CSS 里那三个 .22s 时，这里要跟着改。 */
    if (waitForPanel) await new Promise(r => setTimeout(r, 280));
    if (seq !== codexLoadSeq || !isCurrent()) return;
    /* vt-codex 只存活于本次过渡：横幅独立变形等换法典专属动画全挂它名下 */
    const h = document.documentElement;
    h.classList.add('vt-codex');
    const vt = document.startViewTransition(render);
    // 隐藏文档或导航中断会单独拒绝 ready；正文渲染错误仍由 updateCallbackDone 向上传递。
    vt.ready.catch(() => {});
    vt.finished.catch(() => {}).finally(() => h.classList.remove('vt-codex'));
    await vt.updateCallbackDone;
  } else {
    await render();
  }
}

// 书目和媒体地址必须来自同一版本。未就绪时不能让点击无声消失，也不能拿空地址拼图。
async function readInitialData() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException('读取法典目录超时', 'TimeoutError')), 30000);
  try {
    return await loadBootstrapData(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

function readStartupAccess() {
  state.allowNsfw = readPreference(NSFW_STORAGE_KEY) === '1';
  state.allowR18g = state.allowNsfw && readPreference(R18G_STORAGE_KEY) === '1';
  document.body.classList.toggle('nsfw-unlocked', state.allowNsfw);
  document.body.classList.toggle('r18g-unlocked', state.allowR18g);
  loadContentBlocking({ skipUnchanged: true });
}

export async function init() {
  setupSiteAnalytics(() => state.density === 'compact' && state.colN === 3 && window.innerWidth <= 768);
  const bootTiming = beginSiteViewTiming('boot');
  const initSkeletonToken = 'init';
  try {
    /* 开场脚本先起跑，不等任何网络请求：典籍双页与书脊细线就是数据加载期的等待画面 */
    startIntro();
    // 背景动效同样不等网络：幕布底下先画好 t=0 那一帧（与静态光晕一致），开幕后才开始呼吸
    setupPageGlow({ enabled: readPreference(PAGE_GLOW_STORAGE_KEY) !== '0' });
    // 卡片悬停立体：只绑全局监听，开场期间不动，卡片出来后鼠标挪到卡上才起
    setupCardDepth();
    configureAtlasHistory();
    showSkeleton(initSkeletonToken, { delay: 0 });
    setLoading('');
    state.recentEntries = normalizeRecentEntries(safeJsonParse(readPreference(RECENT_STORAGE_KEY), []));
    state.lastBrowse = normalizeLastBrowse(safeJsonParse(readPreference(LAST_BROWSE_STORAGE_KEY), null));
    readStartupAccess();
    // 旧主站 key=1 已代表用户完成过成人确认；单向迁移确认事实，
    // 使其不再依附于之后可随时关闭的主站展示偏好。
    if (state.allowNsfw) writePreference(ADULT_CONFIRMATION_STORAGE_KEY, '1', { announce: false });
    // 分级偏好已就绪。先发起目录读取，中转站即使在等另一页的写锁也不能挡住首书。
    state.catalogPending = true;
    const initialData = readInitialData();
    if (requestedCodexFromLocation() === COMMUNITY_CODEX_ID) prepareCommunityHub();
    setupTagRelay();
    applyDensity(readPreference(DENSITY_STORAGE_KEY), { render: false, persist: false });
    state.searchScope = normalizeSearchScope(readPreference(SEARCH_SCOPE_STORAGE_KEY));
    const { codexes, media } = await initialData;
    // 目录和收藏库都可能等很久，事件监听尚未装好。每个异步边界后先核对最新分级和屏蔽。
    readStartupAccess();
    state.codexes = codexes;
    /* ⚠ 媒体域必须先就位：生日牌下一行就要拼封面地址。晚一步 baseUrl 还是空串，
       本机照样回退到同源 images/ 能出图，线上 Pages 不托管 images/，那张图就是 404。 */
    state.media = { ...state.media, ...media };
    if (isBirthday()) {
      const cardMeta = codexes.find(c => c.id === BIRTHDAY_CODEX_ID);
      setIntroBirthdayCover(cardMeta ? codexCoverUrl(cardMeta) : '', cardMeta ? codexCoverStyle(cardMeta) : '');
    }
    await ensureLibrary();
    readStartupAccess();
    state.favs = new Set(libraryKeys(librarySnapshot()));
    // 停靠栏可能已经恢复，等书目和收藏均就绪后重新核对素材、折叠词组、输出和历史。
    state.catalogPending = false;
    refreshRelayAccess();
    setupLibraryStore();
    primeResourceHints({ media: state.media, codexes: state.codexes });
    const sel = $('#codexSelect');
    sel.innerHTML = codexes.filter(c => c.id !== COMMUNITY_CODEX_ID)
      .map(c => `<option value="${esc(c.id)}">${esc(codexPickerTitle(c))}</option>`).join('');
    sel.onchange = () => loadCodex(sel.value, { userSwitch: true });
    setupCodexPicker();
    const aboutIntro = $('#aboutIntro');
    if (aboutIntro) aboutIntro.textContent = '正在读取关于资料…';
    void loadAboutData().then(about => {
      state.about = about;
      setupAbout();
    });
    setupTreeSpy();
    const takeEarlySearch = bindUI();
    document.dispatchEvent(new Event('atlas:controls-ready'));
    setupCommunityIntegration();
    bindArtistStyleUi();
    watchEditModeForStyles();
    setupContentBlocking();
    setupFavoritesView();
    bindFavoritesBackup();
    loadAccountUi();
    state.pendingUrlState = readUrlState();
    const wantsFavorites = state.pendingUrlState.favorites || state.pendingUrlState.codex === FAVORITES_CODEX_ID;
    const wantsSiteSearch = !wantsFavorites && state.pendingUrlState.scope === 'site' && hasActiveSearchRoute(state.pendingUrlState);
    // 深链打开虚拟视图时，底书还不是用户要看的列表。
    if (wantsFavorites || wantsSiteSearch) bootTiming?.('cancel');
    const initialMeta = findCodexMeta(state.pendingUrlState.codex);
    // 所长生日那几天，没指定书的直接进站落到所长的书（birthday.js）；地址里写了书名的照旧。
    // 规则与首屏数据预热共用（initial-codex.js），两边必须选中同一本，否则预热白下一本书。
    const initialId = pickInitialCodex({
      codexes,
      requested: state.pendingUrlState.codex,
      birthdayId: isBirthday() ? BIRTHDAY_CODEX_ID : '',
      isLocked: isCodexLocked,
    })?.id;
    if (initialMeta && isCodexLocked(initialMeta)) showNsfwLockedHint();
    if (codexes.length) {
      hideSkeleton(initSkeletonToken);
      /* ⚠ 必须在首次渲染之前：开场靠 html.intro-run 给**新插入**的横幅/胶囊/卡片换一套入场动画，
         节点建好之后再打标就赶不上了 */
      beginIntroReveal();
      const route = state.pendingUrlState;
      const initialUrlState = wantsFavorites ? null
        : (wantsSiteSearch ? { ...route, q: '', searchFilters: [], entry: '', imageIndex: 0 } : route);
      // 刷新后需要原来的完整列表才能恢复深处的位置，首批高度可能还不到一屏。
      const restorePosition = (persistedHistoryState()?.scrollY || 0) > 0;
      // 中途打开收藏又取消也走同一个首书入口。只有实际提交书时才领走用户的输入。
      const openInitial = async (resuming = false) => {
        const initialSeq = codexLoadSeq + 1;
        let initialDetail, earlySearch;
        const initialOptions = {
          historyMode: resuming ? 'replace' : 'none', saveBrowse: false,
          onViewRendered: rendered => {
            if (rendered?.entry) initialDetail = { seq: codexLoadSeq, entry: rendered.entry, imageIndex: rendered.imageIndex || 0 };
          },
        };
        await loadCodex(initialId, { ...initialOptions, urlState: initialUrlState,
          viewTiming: !resuming && !wantsFavorites && !wantsSiteSearch ? bootTiming : null,
          waitForWhole: restorePosition && !wantsFavorites && !wantsSiteSearch, activate: () => {
          earlySearch = takeEarlySearch?.();
          if (earlySearch) return { urlState: null, keepSearchInput: true };
        } });
        if (codexLoadSeq !== initialSeq) return {};
        if (earlySearch) {
          if (resuming) await earlySearch();
          return { earlySearch };
        }
        // 首书读失败时虚拟视图可以独立重试底书。
        if (!state.codex) takeEarlySearch?.();
        if (wantsFavorites && !resuming) {
          await openFavoritesView({ ...initialOptions, urlState: route, waitForSources: restorePosition });
        } else if (wantsSiteSearch) {
          const plan = compileSearchState(route.q, searchFilterValues(route));
          state.searchScope = 'site';
          $('#search').value = state.query;
          updateSearchClear();
          await applyInteractiveSearch({
            ...initialOptions, urlState: route,
            waitForSources: Boolean(restorePosition || route.entry || route.pathCode || route.path.length
              || plan.filters.some(filter => filter.field === 'directory')),
          });
        }
        return { initialDetail };
      };
      setUiActions({ resumeInitialView: () => openInitial(true) });
      const { initialDetail, earlySearch } = await openInitial();
      /* 首屏真把今日画师放在第一格才让开场的名字行定住；被屏蔽、深链进别处等情况一律让它淡出 */
      setIntroFeatured(isFeaturedEntry(state.list[0], state.codex) ? featuredArtistName(state.list[0]) : null);
      markIntroDataReady();
      // 只有真实提交了这条深链才把详情记入首条历史。途中改词、换书或取消时以现状为准。
      const landedRoute = initialDetail?.seq === codexLoadSeq && !state.lightbox?.entry
        ? { ...captureAtlasRoute(initialDetail.entry), imageIndex: initialDetail.imageIndex }
        : captureAtlasRoute();
      initializeAtlasHistory(state.codex ? landedRoute : { ...route, siteSearch: wantsSiteSearch });
      // 先记住实际请求的底书。后来的搜索沿用正常历史、取消和输入法逻辑。
      if (earlySearch) await earlySearch();
      const intro = await introSettled();   // 开场落幕再弹引导；没播开场时立即 resolve
      // 首批数据可操作后，用户可能已经聚焦、在组词或提交了搜索。迟到的引导不应抢焦点或多压一层返回记录。
      const input = $('#search');
      if (!intro?.searchIntent && !hasActiveSearchState() && !input?.value && document.activeElement !== input
          && !document.body.matches('.search-mode, .search-filters-open')) {
        const onboardingShown = maybeShowOnboarding();
        setupResumePrompt({ route: state.pendingUrlState, onboardingShown });
      }
    } else {
      bootTiming?.('cancel');
      markIntroDataReady();
      hideSkeleton(initSkeletonToken);
      setLoading('还没有可显示的法典数据');
      const codexBtnText = $('#codexBtnText');
      if (codexBtnText) codexBtnText.textContent = '暂无法典';
      initializeAtlasHistory(captureAtlasRoute(''));
    }
    // 本地编辑器的能力探测与是否已有法典无关：空仓库也必须能创建第一本。
    maybeLoadEditMode();
  } catch (ex) {
    bootTiming?.(ex?.name === 'TimeoutError' ? 'timeout' : 'failed');
    console.error(ex);
    document.dispatchEvent(new Event('atlas:controls-ready'));
    markIntroDataReady();
    hideSkeleton(initSkeletonToken);
    setLoading(ex?.name === 'TimeoutError' ? '读取目录超时 ' : '加载失败 ');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'bar-btn';
    retry.textContent = '重新加载';
    retry.onclick = () => location.reload();
    $('#loading')?.append(retry);
  }
}

/* 账号与收藏云同步的界面：不进首屏，初始化后动态加载；本地版没有后端，不加载。
   账号功能没开（接口 503）时它自己隐藏全部入口。 */
function loadAccountUi() {
  if (document.body.classList.contains('local-edition')) return;
  import('./app/account-ui.js')
    .then(module => module.setupAccountUi({ getCodexes: () => state.codexes }))
    .catch(error => console.warn('[account] 账号界面没能加载', error));
}

function bindFavoritesBackup() {
  const openBackup = setupFavoritesBackup({ getCodexes: () => state.codexes });
  if (openBackup) setFavoritesViewActions({ openBackup });
  if (favoritesBackupBound) return;
  favoritesBackupBound = true;
  subscribeFavoritesChanges('atlas', syncAtlasFavoritesFromStorage);
}

function syncCommunityActions() {
  const bar = $('#communityCodexActions');
  const active = state.codex?.id === COMMUNITY_CODEX_ID && !virtualView();
  if (bar) bar.hidden = !active;
  document.dispatchEvent(new CustomEvent('atlas:community-view', { detail: { active, codex: state.codex } }));
}

let communityRefreshPending = null;
let communityRefreshQueued = null;
function unavailableCommunityCodex() {
  return { ...COMMUNITY_META, entries: [], tree: [], dataStatus: '暂不可用',
    communityStamp: 'unavailable', communityContentStamp: 'unavailable',
    dataNotice: '共创内容暂时无法更新，请稍后重试。' };
}

function reconcileCommunityBook(codex, snapshot = communitySource.peek()) {
  if (codex?.id !== COMMUNITY_CODEX_ID) return codex;
  const fresh = snapshot || unavailableCommunityCodex();
  return codex.communityStamp === fresh.communityStamp ? codex
    : normalizeCodex(fresh, findCodexMeta(COMMUNITY_CODEX_ID) || COMMUNITY_META);
}

function syncCommunityBrowseCodex(snapshot) {
  state.browseCodex = reconcileCommunityBook(state.browseCodex, snapshot);
}

function reconcileCommunityView(view) {
  if (view?._communityPending || !['favorites', 'site-search'].includes(view?.view)) return view;
  const communityKeys = [...state.favs].filter(key => key.startsWith(`${COMMUNITY_CODEX_ID}:`));
  const hasSource = Boolean(view.communityStamp)
    || view.entries.some(entry => entry._srcCodexId === COMMUNITY_CODEX_ID)
    || (view.view === 'favorites' ? communityKeys.length > 0 : Boolean(findCodexMeta(COMMUNITY_CODEX_ID)));
  if (!hasSource) return view;
  const snapshot = communitySource.peek() || unavailableCommunityCodex();
  syncCommunityBrowseCodex(snapshot);
  if (view.communityStamp === snapshot.communityStamp) return view;
  const fresh = normalizeCodex(snapshot, findCodexMeta(COMMUNITY_CODEX_ID) || COMMUNITY_META);
  const updated = replaceCommunityEntries(view, fresh, { isFavorite: isFav });
  updated.tree = buildTreeFromEntries(updated.entries);
  updated.entryCount = updated.entries.length;
  updated.imagedCount = updated.entries.filter(hasEntryImage).length;
  if (view.view === 'favorites') {
    syncFavoriteSourceStatus(updated);
    // 只更新本次重取的社区收藏键；其它来源仍沿用它们开始构建时的快照。
    favoritesBuiltKeys = new Set([
      ...[...favoritesBuiltKeys].filter(key => !key.startsWith(`${COMMUNITY_CODEX_ID}:`)), ...communityKeys,
    ]);
  }
  return updated;
}

// 轮询、静态来源补齐与收藏重试都能带来新版社区条目。新列表一旦落地，
// 同步撤下已失权的旧详情，不等下一次轮询（此时 stamp 可能已经相同）。
function installRefreshedCodex(updated) {
  const previous = state.codex;
  state.codex = updated;
  const active = state.lightbox?.entry;
  if (!active || previous?.id !== updated.id) return;
  // 当前详情可能是静态书，但相邻的社区卡也会变化。导航和预取都必须使用过滤后的新列表。
  const updateNavigation = () => {
    if (state.lightbox?.entry) refreshLightboxNavigation();
  };
  if (!active.communityId || updated._communityPending || previous?.communityStamp === updated.communityStamp) return updateNavigation;
  const replacement = updated.entries.find(entry => entry.communityId === active.communityId);
  if (!replacement || isEntryAccessBlocked(replacement) || isContentBlocked(replacement)) {
    closeLightbox({ historyMode: 'replace', immediate: true });
    return;
  }
  if (updated.communityContentStamp && previous?.communityContentStamp === updated.communityContentStamp) {
    // 只变了互动数据。保留正在看的原图、缩放、菜单和标签选择。
    active.likeCount = replacement.likeCount;
    active.liked = replacement.liked;
    active.workStats = replacement.workStats;
    const updatedStats = new Map();
    if (active.workStats) updatedStats.set(active.communityId, active.workStats);
    document.dispatchEvent(new CustomEvent('community:updated', {
      detail: { likesOnly: true, updatedEntries: [active], updatedStats },
    }));
    return updateNavigation;
  }
  state.lightbox.entry = replacement;
  state.lightbox.images = replacement.images;
  state.lightbox.index = Math.min(state.lightbox.index, Math.max(0, replacement.images.length - 1));
  return () => {
    if (state.lightbox?.entry === replacement) renderLightbox();
  };
}

async function refreshCommunityView({ force = true, afterCurrent = false, checkMeta = false, fromCache = false } = {}) {
  if (communityRefreshPending) {
    if (afterCurrent && !communityRefreshQueued) {
      const refreshAfterPending = () => {
        communityRefreshQueued = null;
        return refreshCommunityView({ afterCurrent: true });
      };
      communityRefreshQueued = communityRefreshPending.then(refreshAfterPending, refreshAfterPending);
    }
    return communityRefreshQueued || communityRefreshPending;
  }
  const meta = findCodexMeta(COMMUNITY_CODEX_ID);
  if (!meta) return;
  const seq = codexLoadSeq;
  const startingView = state.codex;
  communityRefreshPending = (async () => {
    let fresh;
    let failed = false;
    try {
      if (fromCache) {
        // 其它视图先取到新版。复用同一结果，加载失败也同步清空，不另发请求。
        await Promise.resolve();
        const snapshot = communitySource.peek();
        failed = !snapshot;
        fresh = snapshot ? normalizeCodex(snapshot, meta) : unavailableCommunityCodex();
      } else {
        fresh = await fetchCodex(meta, { force, afterCurrent, ...(checkMeta ? { checkMeta: true } : {}) });
      }
    } catch {
      failed = true;
      fresh = unavailableCommunityCodex();
    }
    // 有写入发生在读取期间，交给排队的刷新更新界面。
    if (communityRefreshQueued) return fresh.entries;
    // 搜索/收藏可能先取到新版；即使当前虚拟视图未变，返回书也不能停留在旧审核状态。
    syncCommunityBrowseCodex(fresh);
    // 只比较内容并包含喜欢状态；仅用 R2 revision 会漏掉 D1 的互动更新。
    const changed = state.codex?.communityStamp !== fresh.communityStamp;
    if (!changed) return fresh.entries;
    // 仅有互动变化时就地同步计数和按钮，沿用 likesOnly 通知，保留灯箱与滚动位置。
    const likesOnly = Boolean(
      !failed
      && state.codex?.communityContentStamp
      && fresh.communityContentStamp
      && state.codex.communityContentStamp === fresh.communityContentStamp,
    );
    if (likesOnly) {
      if (!state.codex || (seq !== codexLoadSeq && (!afterCurrent || state.codex === startingView))) return fresh.entries;
      if (state.codex.id !== COMMUNITY_CODEX_ID && !virtualView()) return fresh.entries;
      const freshById = new Map(fresh.entries.map(entry => [entry.communityId, entry]));
      const updatedEntries = [];
      const updatedStats = new Map();
      for (const entry of state.codex.entries) {
        if (!entry?.communityId) continue;
        const latest = freshById.get(entry.communityId);
        if (!latest) continue;
        if (latest.workStats && (entry.workStats?.views !== latest.workStats.views
          || entry.workStats?.copies !== latest.workStats.copies)) {
          entry.workStats = latest.workStats;
          updatedStats.set(entry.communityId, latest.workStats);
        }
        if (entry.likeCount !== latest.likeCount || entry.liked !== latest.liked) {
          entry.likeCount = latest.likeCount;
          entry.liked = latest.liked;
          updatedEntries.push(entry);
        }
      }
      const active = state.lightbox.entry;
      if (active?.communityId) {
        const latest = freshById.get(active.communityId);
        if (latest?.workStats) active.workStats = latest.workStats;
        if (latest && (active.likeCount !== latest.likeCount || active.liked !== latest.liked)) {
          active.likeCount = latest.likeCount;
          active.liked = latest.liked;
          if (!updatedEntries.some(entry => entry.communityId === active.communityId)) updatedEntries.push(active);
        }
      }
      state.codex.communityStamp = fresh.communityStamp;
      document.dispatchEvent(new CustomEvent('community:updated', { detail: { likesOnly: true, updatedEntries, updatedStats } }));
      return fresh.entries;
    }
    syncCodexPickerCounts(fresh);
    favoritesPreviewStamp = '';
    // 整理层可能正在等写锁。只替换已经读到的社区来源，不能让普通书的目标也失效。
    if (favoritesPreviewEntries.some(entry => entry._srcCodexId === COMMUNITY_CODEX_ID)) {
      favoritesPreviewEntries = replaceCommunityEntries(
        { view: 'favorites', entries: favoritesPreviewEntries }, fresh, { isFavorite: isFav },
      ).entries;
      if (!state.favoritesView) refreshOpenOrganize({ sourcesChanged: true });
    }
    document.dispatchEvent(new CustomEvent('community:updated'));
    // 写后快照也适用于期间已落地的社区视图。尚在切换的视图会在落地时读取共享快照。
    if (!state.codex || (seq !== codexLoadSeq && (!afterCurrent || state.codex === startingView))) return fresh.entries;
    if (state.codex.id !== COMMUNITY_CODEX_ID && !virtualView()) return fresh.entries;
    const updated = replaceCommunityEntries(state.codex, fresh, { isFavorite: isFav });
    updated.tree = buildTreeFromEntries(updated.entries);
    updated.entryCount = updated.entries.length;
    updated.imagedCount = updated.entries.filter(hasEntryImage).length;
    const refreshDetail = installRefreshedCodex(updated);
    if (state.favoritesView) {
      syncFavoriteSourceStatus(updated);
      refreshOpenOrganize({ sourcesChanged: true });
      const isCommunityKey = key => key.startsWith(`${COMMUNITY_CODEX_ID}:`);
      favoritesBuiltKeys = new Set([
        ...[...favoritesBuiltKeys].filter(key => !isCommunityKey(key)), ...[...state.favs].filter(isCommunityKey),
      ]);
    }
    renderTree();
    if (!state.favoritesView) renderCodexHeader();
    updateCodexPickerState();
    syncCommunityActions();
    applyFilter({ transition: 'none', preserveAnchor: true,
      ...(state.favoritesView && { updatingSources: true, onSearchSettled: state.pendingFavoriteSearch }) });
    refreshDetail?.();
    setLoading(failed && state.codex.id === COMMUNITY_CODEX_ID ? fresh.dataNotice : '');
    return fresh.entries;
  })().finally(() => { communityRefreshPending = null; });
  return communityRefreshPending;
}

function setupCommunityIntegration() {
  if (!findCodexMeta(COMMUNITY_CODEX_ID)) return;
  communitySource.subscribeContent?.(() => {
    if (!communityRefreshPending && !state.codex?._communityPending) {
      void refreshCommunityView({ fromCache: true }).catch(error => console.warn('绘集显示更新失败', error));
    }
  });
  initCommunityComposer();
  const openEntry = async (entryOrId, { imageIndex, historyMode = 'push', consumeLayer = false } = {}) => {
    const id = typeof entryOrId === 'string' ? entryOrId : entryOrId?.id;
    if (!id) return false;
    if (state.codex?.id !== COMMUNITY_CODEX_ID || virtualView()) {
      await loadCodex(COMMUNITY_CODEX_ID, { transition: 'none', historyMode, autoOpenEntry: false });
    }
    if (state.codex?.id !== COMMUNITY_CODEX_ID || virtualView()) return false;
    const entry = state.codex.entries.find(item => item.id === id);
    return Boolean(openEntryDeepLink(id, { imageIndex: imageIndex ?? entry?.coverIndex ?? 0, historyMode, consumeLayer }));
  };
  initCommunityHub({ loadCodex, applyFilter, openEntry, refresh: refreshCommunityView, syncUrlState,
    captureMasonryAnchor, restoreMasonryAnchor });
  initCommunityActions({
    getEntries: () => communitySource.peek()?.entries || [],
    trackLikeUpdate: communitySource.trackLikeUpdate,
    refreshEntries: () => refreshCommunityView(),
    openEntry: (entry, options) => openEntry(entry, { ...options, historyMode: 'replace' }),
  });
  document.addEventListener('community:like-changed', ({ detail }) => {
    if (!detail?.communityId || !state.codex?.entries?.length) return;
    for (const entry of state.codex.entries) {
      if (entry?.communityId !== detail.communityId) continue;
      entry.liked = detail.liked;
      entry.likeCount = detail.likeCount;
    }
  });
  let lastVisibleCheckAt = 0;
  const refreshVisible = (fromEvent = false) => {
    if (document.hidden || !state.codex || pendingCodexLoad) return;
    if (state.codex.id === COMMUNITY_CODEX_ID || state.siteSearchView
      || (state.favoritesView && [...state.favs].some(key => key.startsWith(`${COMMUNITY_CODEX_ID}:`)))) {
      const now = Date.now();
      if (fromEvent && now - lastVisibleCheckAt < COMMUNITY_VISIBLE_COOLDOWN_MS) return;
      lastVisibleCheckAt = now;
      void refreshCommunityView({ force: false, checkMeta: true });
    }
  };
  window.setInterval(() => refreshVisible(false), COMMUNITY_META_POLL_MS);
  window.addEventListener('focus', () => refreshVisible(true));
  window.addEventListener('pageshow', () => refreshVisible(true));
  document.addEventListener('visibilitychange', () => refreshVisible(true));
}

/* 本地编辑模式探测：只在本机 origin 下、且 /__edit__/ping 有响应（= edit_server 在服务本页）
   才动态加载编辑模块；线上与普通预览该路径 404，编辑代码零加载。失败一律静默。 */
function maybeLoadEditMode() {
  if (!isLocalOrigin()) return;
  // ⚠ 瀑布流有持续微动效，页面几乎不会真正 idle，requestIdleCallback 必须带 timeout 兜底才会触发
  // 独立本地版则不应先短暂露出共创入口/空状态，启动后立即接管为编辑器。
  const schedule = document.body.classList.contains('local-edition')
    ? cb => cb()
    : window.requestIdleCallback
      ? cb => window.requestIdleCallback(cb, { timeout: 2000 })
      : cb => setTimeout(cb, 1500);
  schedule(async () => {
    try {
      const res = await fetch('/__edit__/ping', { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (!info?.ok) return;
      const mod = await import('./app/edit.js');
      mod.initEditMode(info, { loadCodex, applyFilter, refreshRelayAccess, captureRoute: captureAtlasRoute });
    } catch { /* 无编辑服务 = 能力不存在 */ }
  });
}

// 云同步在本页写入。星标随写入立即更新，不能让下一次点按按相反的含义执行。
// 列表在写锁外刷新。后续页失败、无变化或网络很慢时，定时器也会交付已落盘的部分。
let cloudListTimer;
function onCloudFavoritesChange(more) {
  if (!state.codex) return;
  refreshMountedFavoriteButtons();
  if (!state.favoritesView && state.searchPlan?.fav == null) return;
  clearTimeout(cloudListTimer);
  cloudListTimer = setTimeout(() => {
    cloudListTimer = null;
    if (!state.favoritesView && state.searchPlan?.fav == null) return;
    void syncAtlasFavoritesFromStorage({ reason: 'cloud' }).catch(error => {
      if (error?.name !== 'AbortError') console.warn('[favorites] 云端变化刷新失败', error);
    });
  }, more ? 320 : 0);
}

async function syncAtlasFavoritesFromStorage(detail = {}) {
  /* ⚠ 点星标（reason:'toggle'）不能走下面的整份重建：toggleFav 自己已经改好 state.favs、
     用 setFavoriteButtonState / syncRenderedFavoriteButtons 做了外科式更新，收藏视图也由它
     经 refreshFavoritesView 处理（还带 deferViewRefresh 供灯箱延后）。这里再 applyFilter /
     openFavoritesView 一次，等于每点一颗星就把整条虚拟瀑布流销毁重建，顺带把 deferViewRefresh
     整个架空。中转站侧栏收藏列另有自己的订阅（只置脏、切页签才重建），不依赖这条路径。 */
  if (['toggle', 'library', 'storage'].includes(detail?.reason)) return;
  const cloud = detail.reason === 'cloud';
  if (!cloud) {
    state.favs = new Set(libraryKeys(librarySnapshot()));
    refreshMountedFavoriteButtons();
  }
  if (!state.codex) return;
  if (state.favoritesView) {
    await refreshFavoritesView({ transition: cloud ? 'blocking' : 'none', preserveAnchor: cloud, deferBuffer: cloud });
    // 删除当前夹时 syncFavoritesView 已负责修正路由。云端改星无需重新提交阅读进度。
    if (!cloud && state.favoritesView) syncUrlState({ historyMode: 'replace', saveBrowse: false });
    return;
  }
  if (cloud) {
    const codex = state.codex, plan = state.searchPlan, seq = codexLoadSeq;
    const prepared = await prepareFilter(codex, state.siteSearchView);
    if (state.codex !== codex || state.searchPlan !== plan || seq !== codexLoadSeq) return;
    applyFilter({ transition: 'blocking', prepared, deferBuffer: true, anchor: window.scrollY > 0 ? captureMasonryAnchor() : null });
    return;
  }
  applyFilter({ transition: 'none' });
}

/* 普通法典视图的渲染参数：原路与换书接力共用 */
const codexViewArgs = (options, parentScrollY) => ({
  options,
  parentScrollY,
  enterView: c => {
    state.favoritesView = false;
    state.siteSearchView = false;
    state.browseCodex = c;
    state.searchReturnPath = [];
    setOnlyFavControl(false);
  },
  selectedCodexId: c => c.id,
  buttonCodex: c => findCodexMeta(c.id),
  buttonFallback: c => c.title,
  resolveUrlState: c => options.urlState
    && (!options.urlState.codex || options.urlState.codex === c.id || (c.aliases || []).includes(options.urlState.codex))
    ? options.urlState
    : null,
  applyViewUrlState: (urlState, c) => {
    state.updateFilter = resolveUpdateFilter(c, requestedUpdateFilter(urlState));
    applyUrlSearchScope(urlState);
    if (c.id === COMMUNITY_CODEX_ID && urlState) applyCommunityRouteState(urlState);
  },
  resolveQuery: urlState => urlState?.q || '',
});

/* 侧栏标题与顶栏按钮：接力时用 meta 先换，加载失败时换回仍在显示的那本 */
function showCodexIdentity(c) {
  $('#codexTitle').textContent = c.title;
  const codexBtnText = $('#codexBtnText');
  if (codexBtnText) codexBtnText.textContent = codexPickerTitle(findCodexMeta(c.id)) || c.title;
}

/* 本地编辑模式开关时，v5 画师词典要在画风目录与真实来源目录之间切换（artist-style.js 的 styleActive）。
   edit.js 只切 body.edit-mode，不重画目录；不重画的话，编辑器的「新建分类」会挂到画风目录行上写进数据。
   当前目录属于另一套时退回「单画师词典」。 */
function watchEditModeForStyles() {
  let editing = document.body.classList.contains('edit-mode');
  new MutationObserver(() => {
    const now = document.body.classList.contains('edit-mode');
    if (now === editing) return;
    editing = now;
    if (now) hurryHead();
    if (!supportsArtistStyles(state.codex) || state.favoritesView || state.siteSearchView) return;
    if (state.activePath[0] === SINGLE_ROOT && state.activePath.length > 1) state.activePath = [SINGLE_ROOT];
    renderTree();
    applyFilter({ resetScroll: true });
    syncUrlState({ historyMode: 'replace' });
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

/* 直接看整本书时，大书先用开头那几十张出图；指名了词条、目录、搜索、更新批次或要恢复位置的照旧等整本。 */
function canOpenWithHead(meta, options) {
  if (!meta?.id || meta.id === COMMUNITY_CODEX_ID || meta.dataUrl || state.codexCache.has(meta.id)) return false;
  if (options.isCurrent || options.waitForWhole || ['edit-mode', 'local-edition'].some(name => document.body.classList.contains(name))) return false;
  const route = options.urlState;
  return !route || !(route.favorites || route.scope === 'site' || route.entry || route.path?.length || route.pathCode
    || requestedUpdateFilter(route) || hasActiveSearchRoute(route));
}

async function fetchCodexToShow(meta, signal, options = {}) {
  if (meta.id === COMMUNITY_CODEX_ID) {
    let codex;
    try {
      const request = fetchCodex(meta, communitySource.peek() ? { signal, checkMeta: true } : { signal, force: true });
      prepareCommunityHub();
      codex = await request;
    } catch {
      signal?.throwIfAborted();
      // 第一次进入时同样渲染广场的重试按钮；审核服务恢复后能就地重新取数据。
      return normalizeCodex(unavailableCommunityCodex(), meta);
    }
    // 社区每个作品可有多套长提示词，即使不足千条也要把提取画师移到过渡前。
    const visible = await prepareAccessView(codex, signal) || codex.entries.filter(entry => !isEntryAccessBlocked(entry));
    await prepareBlocking(visible, codex, signal);
    await prepareCommunityArtists(visible, signal);
    return codex;
  }
  let styles;
  if (canOpenWithHead(meta, options)) {
    const head = await fetchCodexHead(meta, {
      signal,
      startWhole: () => {
        styles = startBookStyles(meta, signal);
        return fetchCodex(meta, { signal });
      },
    });
    if (head) return head;
  }
  return fetchCodexForView(meta, { signal, styles });
}

/* 单画师按画风重排（原型）：v5 画师词典要挂画风数据。画风数据（压缩后约 413 KB）和法典数据同时下载，
   两者到齐再渲染，目录不会先出来源再闪成画风；慢线路给足 25 秒超时，避免 6 秒误杀后从画风退回来源。 */
function startBookStyles(meta, signal) {
  return supportsArtistStyles(meta) ? loadArtistStyles({ timeoutMs: 25000, signal }) : null;
}

async function fetchCodexForView(meta, { signal, head = null, styles = startBookStyles(meta, signal) } = {}) {
  // 缓存整本命中时只让后台线程先处理，页面整理等开场落幕再做。
  const codex = await fetchCodex(meta, { signal, ready: head ? introSettled : undefined });
  const styleData = await styles;
  // 少了画风资料会退回按来源排，已显示的卡就全换了；当作没读完，稍后重试
  if (head && styles && !styleData) throw new Error('画风资料没有读到');
  if (styleData) await attachArtistStyles(codex, { signal });
  signal?.throwIfAborted();
  if (head) {
    await yieldToInput(signal);
    graftHead(head, codex);
    await yieldToInput(signal);
  }
  const visible = await prepareAccessView(codex, signal);
  if (visible) {
    await prepareBlocking(visible, codex, signal);
    await prepareArtistOrder(visible, codex, signal);
    codexUpdateFilters(codex);
  }
  return codex;
}

/* 整本到齐：接在开头后面。目录、条数、已显示的卡片和打开着的大图都不动，搜索和目录补上后来的结果。 */
const headTimings = new WeakMap();
let headSearchSettle = null;   // 只查了开头的搜索不算数，等整本查过再记
async function landWholeBook(head, full, isCurrent, signal) {
  let preparedSizes = null;
  if (state.codex === head && !hasActiveSearchState() && !state.activePath.length && !state.updateFilter) {
    const visible = await prepareAccessView(full, signal);
    if (visible && state.codex === head) {
      const order = preparedArtistOrder(visible, full) || visible;
      preparedSizes = await prepareBookSizes(pinFeatured(order, full), signal);
      await yieldToInput(signal);
    }
  }
  // 正在换书时等它落地：换成了就不用补，取消了再接着补
  while (pendingCodexLoad) await pendingCodexLoad.settled;
  let prepared;
  let plan;
  do {
    plan = state.searchPlan;
    prepared = state.codex === head && hasActiveSearchState() ? await prepareFilter(full, false) : null;
  } while (isCurrent() && prepared && plan !== state.searchPlan);
  if (!isCurrent() || isCodexLocked(full)) return false;
  if (state.browseCodex === head) state.browseCodex = full;
  if (state.codex !== head) return true;
  const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
  const directory = () => JSON.stringify([visibleTree(), visibleEntryCount()]);
  const before = directory();
  state.codex = full;
  if (directory() !== before) {
    renderTree();
    renderCategoryRail({ animate: false, reveal: false });
  }
  const onSearchSettled = headSearchSettle;
  headSearchSettle = null;
  applyFilter({ transition: 'blocking', preserveAnchor: true, keepPlaced: true, anchor, prepared, preparedSizes, ...(onSearchSettled && { onSearchSettled }) });
  if (anchor) restoreMasonryAnchor(anchor);
  if (state.lightbox?.entry) {
    refreshLightboxNavigation();
    // 画风接近的画师要整份资料才列得出来
    if ($('#lightbox')?.classList.contains('is-artist')) renderArtistProfile(state.lightbox.entry);
  }
  headTimings.get(head)?.('full', state.list.length > 0);
  announceCodexLoaded(full);
  return true;
}

setHeadActions({
  load: fetchCodexForView,
  land: landWholeBook,
  changed: head => {
    if (state.codex !== head) return;
    if (head._head.status === 'failed') headTimings.get(head)?.('incomplete', state.list.length > 0);
    applyFilter({ transition: 'blocking', preserveAnchor: true, ...(headSearchSettle && { onSearchSettled: headSearchSettle }) });
  },
});

/* 先记下要做的事，整本到齐还停在这本书上才做。 */
function whenWholeBook(action) {
  const seq = codexLoadSeq;
  void wholeBook().then(ready => { if (ready && seq === codexLoadSeq && !virtualView()) action(); });
}

export async function loadCodex(id, options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
  if (id === FAVORITES_CODEX_ID) return openFavoritesView(options);
  if (id === SITE_SEARCH_CODEX_ID) return openSiteSearchView(options);
  const meta = findCodexMeta(id) || { id };
  if (isCodexLocked(meta)) {
    showNsfwLockedHint();
    const fallback = firstUnlockedCodex();
    if (fallback && fallback.id !== meta.id) {
      return loadCodex(fallback.id, { ...options, urlState: null, historyMode: 'replace' });
    }
    setLoading('在设置中开启「显示 NSFW 内容」后可查看这本法典');
    return;
  }
  invalidateOrganizeRequest();
  if (!state.favoritesView) stopFavoritesLoad();
  // 旧虚拟视图可能仍在等待来源。动画路径不会创建新的骨架，切走时必须主动交还位置。
  void replaceSkeleton(codexLoadSeq, () => {});
  pendingCodexLoad?.controller?.abort();
  cancelCodexSwitch();
  const seq = ++codexLoadSeq;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  let finish;
  const settled = new Promise(resolve => { finish = resolve; });
  pendingCodexLoad = { seq, meta, controller, settled };
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const wasSwitching = Boolean(state.codex);
  const interactive = wasSwitching && !options.isCurrent && options.transition !== 'none';
  const timing = options.viewTiming || beginSiteViewTiming(options.userSwitch ? 'switch' : null);
  let rendered = false;
  if (timing) options = { ...options, viewTiming(status, rows) { rendered = true; timing(status, rows); } };
  const dismiss = interactive ? showBookPending(meta, controller) : () => {};
  const timeout = setTimeout(() => controller.abort(new DOMException('读取法典超时', 'TimeoutError')), 45000);
  setLoading('');
  if (!wasSwitching && !options.isCurrent) showSkeleton(seq);
  try {
    const codex = await fetchCodexToShow(meta, controller.signal, options);
    if (options.urlState && hasActiveSearchRoute(options.urlState)) {
      const plan = parseSearchQuery(options.urlState.q, searchFilterValues(options.urlState));
      const prepared = await prepareFilter(codex, false, controller.signal, plan);
      options = { ...options, prepared };
    }
    controller.signal.throwIfAborted();
    if (seq !== codexLoadSeq || options.isCurrent?.() === false || isCodexLocked(meta) || isCodexLocked(codex)) return;
    clearTimeout(timeout);
    const sampled = dismiss();
    const activation = options.activate?.();
    if (activation === false) return;
    cancelInteractiveSearch();
    const ready = activation ? { ...options, ...activation } : options;
    if (interactive && canAnimateSwitch()) {
      await switchCodexAnimated(meta, codex, seq, ready, parentScrollY, sampled);
    } else {
      if (wasSwitching && !options.isCurrent) showSkeleton(seq);
      const render = () => renderCodexView(codex, seq, { ...codexViewArgs(ready, parentScrollY), closeOldLightbox: Boolean(options.isCurrent || interactive) });
      await runCodexViewTransition(seq, () => commitCodexView(seq, ready, render), {
        wasSwitching, transition: interactive ? 'none' : ready.transition, isCurrent: ready.isCurrent,
        // 灯箱里从样图直达另一册的详情，没有选书菜单需要等待退场。
        waitForPanel: !(ready.isCurrent && ready.transition === 'detail' && state.lightbox?.entry),
      });
    }
  } catch (ex) {
    if (seq === codexLoadSeq && options.isCurrent?.() !== false) {
      if (controller.signal.aborted && controller.signal.reason?.name !== 'TimeoutError') return;
      timing?.(controller.signal.aborted || ex?.name === 'TimeoutError' ? 'timeout' : 'failed');
      if (!controller.signal.aborted) console.error(ex);
      const message = controller.signal.aborted ? '法典加载超时' : '法典加载失败';
      if (wasSwitching) {
        const select = $('#codexSelect');
        if (select) select.value = (virtualView() ? state.browseCodex : state.codex)?.id || '';
        if (options.isCurrent) setLoading(message + '，请重试');
        else toast(message + '，请重新选择', '!');
      } else setLoading(message + '，刷新页面重试');
    }
  } finally {
    if (!rendered) timing?.('cancel');
    clearTimeout(timeout);
    dismiss();
    options.signal?.removeEventListener('abort', cancel);
    controller.abort();
    if (pendingCodexLoad?.seq === seq) pendingCodexLoad = null;
    finish();
    hideSkeleton(seq);
  }
}

/* 换书接力：数据、画风和目录已备好，飞行 → 回顶换身份 → 显影。只有身份交接时锁住旧书。 */
async function switchCodexAnimated(meta, codex, seq, options, parentScrollY, sampled) {
  const isCurrent = () => seq === codexLoadSeq && options.isCurrent?.() !== false && !isCodexLocked(meta);
  const sw = beginCodexSwitch({
    origin: options.origin,
    sampled,
    isCurrent,
    snapshotIdentity: snapshotCodexIdentity,
    arrive: ({ awaitingCover }) => {
      // 广场切换只在内容就绪时换栏和滚动；提前换书名会短暂挤动顶栏。
      if (meta.id === COMMUNITY_CODEX_ID || state.codex?.id === COMMUNITY_CODEX_ID) return;
      // 回顶这一下属于过渡，别被记成旧书的浏览位置
      suppressBrowseStateSave(1500);
      renderBannerIdentity(meta, { awaitingCover });
      showCodexIdentity(meta);
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    },
  });
  await sw.land(() => {
    renderCodexView(codex, seq, { ...codexViewArgs(options, parentScrollY), keepIdentity: true, closeOldLightbox: true });
  }, codex);
}

function refreshAccessView({ revoked = false } = {}) {
  cancelInteractiveSearch();
  invalidateAccessViewMemo();
  // 普通法典里也能打开整理层，不能只随收藏墙刷新封面和目标。
  refreshOpenOrganize({ revoked });
  if (revoked && pendingCodexLoad?.seq === codexLoadSeq && isCodexLocked(pendingCodexLoad.meta)) {
    const seq = pendingCodexLoad.seq;
    pendingCodexLoad.controller?.abort();
    pendingCodexLoad = null;
    codexLoadSeq += 1;
    cancelCodexSwitch();
    void replaceSkeleton(seq, () => {});
    setLoading('');
  }
  if (!state.codex) return;
  if (state.codex.id === COMMUNITY_CODEX_ID) syncCommunityActions();
  if (state.lightbox?.entry && $('#lightbox')?.classList.contains('is-artist')) {
    renderArtistProfile(state.lightbox.entry);
  }
  // 异步收藏/搜索重建之前也必须同步撤掉失权词条，不能等待新数据落地。
  renderTree();
  if (!state.favoritesView) renderCodexHeader();
  applyFilter({ resetScroll: true });
  if (communityDeferredDeepLink && state.codex?.id === COMMUNITY_CODEX_ID && !virtualView()) {
    const linked = state.codex.entries.find(entry => entry.id === communityDeferredDeepLink.entry);
    if (linked && !isEntryAccessBlocked(linked)) {
      const pending = communityDeferredDeepLink;
      communityDeferredDeepLink = null;
      openEntryDeepLink(pending.entry, { imageIndex: pending.imageIndex, historyMode: 'replace' });
    }
  }
  if (isCodexLocked(state.codex)) {
    const fallback = firstUnlockedCodex();
    if (fallback) void loadCodex(fallback.id, { historyMode: 'replace', transition: 'none' });
  } else if (state.siteSearchView) {
    void openSiteSearchView({ historyMode: 'replace' });
  } else if (state.favoritesView) {
    void openFavoritesView({ historyMode: 'replace' });
  }
}

/* 换身份之前记下屏幕上的那本，返回退回函数：换书没落地就被撤销（加载失败、收藏墙 / 全站搜索接管）时，
   横幅按实际状态重画，侧栏标题与顶栏按钮退回原字样，隐藏的原生选择框也对回去——
   不然再点同一本会被当成「没换书」只关菜单。 */
function snapshotCodexIdentity() {
  const title = $('#codexTitle')?.textContent ?? '';
  const button = $('#codexBtnText')?.textContent ?? '';
  return () => {
    if (state.codex && !state.favoritesView) renderCodexHeader();
    $('#codexTitle').textContent = title;
    const codexBtnText = $('#codexBtnText');
    if (codexBtnText) codexBtnText.textContent = button;
    const codexSelect = $('#codexSelect');
    if (codexSelect && state.codex && !virtualView()) codexSelect.value = state.codex.id;
    updateCodexPickerState();
  };
}

/* 虚拟视图的底书只是返回上下文。准备阶段只取数据，不借 loadCodex
   发布一张临时普通书；DOM、browseCodex 与返回目录都在最终 render 中提交。 */
async function prepareViewBaseCodex(options) {
  const base = state.codex && !virtualView() ? state.codex : state.browseCodex;
  const requested = findCodexMeta(options.browseCodexId || options.urlState?.codex || '');
  if (requested && isCodexLocked(requested)) return null;
  if (base && !isCodexLocked(base) && (!requested || base.id === requested.id)) return base;
  const meta = requested || firstUnlockedCodex();
  if (!meta) return null;
  const codex = await fetchCodex(meta, { signal: options.signal });
  return isCodexLocked(codex) ? null : codex;
}

let favoritesLoad = null;
let rebuildingFavoriteKeys = null;
function stopFavoritesLoad() {
  if (!favoritesLoad) return false;
  favoritesLoad.abort();
  favoritesLoad = null;
  rebuildingFavoriteKeys = null;
  setOnlyFavControl(state.favoritesView);
  return true;
}

// 同一批来源后到的部分只更新列表，不改动用户刚选的收藏夹、搜索框或返回栈。
function updateFavoriteSources(codex, { deferBuffer = false } = {}) {
  const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
  const refreshDetail = installRefreshedCodex(reconcileCommunityView(codex));
  applyFilter({ transition: 'blocking', preserveAnchor: true, anchor, updatingSources: true, deferBuffer,
    onSearchSettled: state.pendingFavoriteSearch });
  if (anchor) restoreMasonryAnchor(anchor);
  refreshDetail?.();
  if (!codex._favoritesPendingSources) notifyCodexDataStatus(state.codex);
}

export async function openFavoritesView(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
  // 切入收藏前仍可取消。搜索首批和补书都保留到真正落地再关闭。
  pendingCodexLoad?.controller?.abort();
  cancelCodexSwitch();
  invalidateOrganizeRequest();
  stopFavoritesLoad();
  const controller = new AbortController();
  favoritesLoad = controller;
  const { signal } = controller;
  const timing = beginSiteViewTiming(options.isCurrent ? null : 'fav');
  const timeSnapshot = snapshot => timing?.(snapshot._favoritesPendingSources ? 'partial'
    : snapshot._favoritesFailedCount ? 'incomplete' : 'full', state.list.length > 0);
  if (timing) signal.addEventListener('abort', () => timing('cancel'), { once: true });
  const seq = ++codexLoadSeq;
  const current = () => !signal.aborted && seq === codexLoadSeq && options.isCurrent?.() !== false;
  // 与普通换书共用等待逻辑，旧搜索不能在等待中反过来取消收藏。
  let finish;
  const settled = new Promise(resolve => { finish = resolve; });
  pendingCodexLoad = { seq, controller, meta: { id: FAVORITES_CODEX_ID }, settled };
  // 首批可用前沿用原列表，用户仍可选书、取消或改搜其它内容。
  const dismiss = !options.isCurrent && state.codex
    ? showBookPending({ title: '我的收藏' }, controller) : () => {};
  let landed = false;
  try {
    const baseCodex = await prepareViewBaseCodex({ ...options, signal });
    if (!baseCodex || !current()) return;
    const originalKeys = state.favs;
    const builtKeys = new Set(originalKeys);   // buildFavoritesCodex 同步读取 state.favs 后才进入 await
    const route = options.urlState;
    // 指名了词条、来源、目录或恢复位置时，不能用半份数据判定缺失或锚点。
    const progressive = !options.waitForSources && !options.isCurrent && !route?.entry && !route?.favSource && !route?.folderCode
      && !route?.q && !route?.searchFilters?.length;
    let firstReady, codex;
    const first = new Promise(resolve => { firstReady = resolve; });
    const publish = snapshot => {
      if (signal.aborted) return;
      codex = snapshot;
      firstReady(snapshot);
      if (landed && state.favoritesView) {
        updateFavoriteSources(snapshot);
        timeSnapshot(snapshot);
      }
    };
    const done = buildFavoritesCodex({ signal, onProgress: progressive ? publish : null });
    await Promise.race([first, done.then(publish)]);
    if (!current()) return;
    if (codex.entries.length >= 1000) {
      const visible = await prepareAccessView(codex, signal);
      await prepareBlocking(visible, codex, signal);
      if (!current()) return;
    }
    dismiss();
    const wasSwitching = Boolean(state.codex);
    // 其它来源与过渡动画都可能等待；直到真正落地才对齐最新社区审核快照。
    const render = () => renderCodexView(reconcileCommunityView(codex), seq, {
      options,
      parentScrollY,
      enterView: () => {
        cancelInteractiveSearch();
        landed = true;
        state.browseCodex = baseCodex;
        syncCommunityBrowseCodex();
        favoritesBuiltKeys = builtKeys;
        state.favoritesView = true;
        state.siteSearchView = false;
        state.updateFilter = '';
        state.searchReturnPath = [];
        setOnlyFavControl(true);
      },
      selectedCodexId: () => state.browseCodex?.id || '',
      // 选择器是「当前在看什么」：收藏视图显示我的收藏；展开列表仍高亮返回时回到的那本书。
      buttonCodex: () => null,
      buttonFallback: () => '我的收藏',
      resolveUrlState: () => options.urlState
        && (options.urlState.favorites || options.urlState.codex === FAVORITES_CODEX_ID)
        ? options.urlState
        : null,
      applyViewUrlState: urlState => {
        applyUrlSearchScope(urlState);
        state.favFolder = resolveFavoriteFolder(urlState?.folderCode || '');
        state.favSource = urlState?.favSource || '';
        state.favSort = ['recent', 'oldest', 'title'].includes(urlState?.favSort) ? urlState.favSort : 'recent';
      },
      resolveQuery: urlState => urlState?.q || '',
    });
    await runCodexViewTransition(seq, () => {
      if (!current()) return;
      if (!options.isCurrent) showSkeleton(seq);
      return commitCodexView(seq, options, render);
    }, { wasSwitching, transition: options.transition, isCurrent: current });
    if (landed) {
      timeSnapshot(codex);
      void done.catch(error => {
        if (!signal.aborted) timing?.('failed');
        if (!signal.aborted) console.warn('收藏来源加载中断', error);
      }).finally(() => { if (favoritesLoad === controller) favoritesLoad = null; });
      // 首批等待时仍能在原列表点星。补齐期间新增的键，取消的键已由当前收藏库过滤。
      if (!signal.aborted && state.favoritesView && state.favs !== originalKeys
          && [...state.favs].some(key => !builtKeys.has(key))) {
        await refreshFavoritesView({ preserveAnchor: true });
      }
    }
  } catch (ex) {
    if (current()) {
      timing?.(ex?.name === 'TimeoutError' ? 'timeout' : 'failed');
      console.error(ex);
      setLoading('加载失败，刷新页面重试');
    }
  } finally {
    dismiss();
    if (pendingCodexLoad?.seq === seq) pendingCodexLoad = null;
    finish();
    if (!landed && favoritesLoad === controller) stopFavoritesLoad();
    hideSkeleton(seq);
  }
}

export async function openSiteSearchView(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
  if (!state.favoritesView) stopFavoritesLoad();
  pendingCodexLoad?.controller?.abort();
  cancelCodexSwitch();
  if (!options.snapshot) cancelInteractiveSearch();
  const searchReturnPath = Array.isArray(options.searchReturnPath)
    ? [...options.searchReturnPath]
    : (!state.siteSearchView ? state.activePath.slice() : state.searchReturnPath);

  invalidateOrganizeRequest();
  const seq = ++codexLoadSeq;
  const route = options.urlState?.scope === 'site' ? options.urlState : null;
  const searchPlan = parseSearchQuery(route?.q ?? state.query, route ? searchFilterValues(route) : state.searchFilterValues);
  // 精确目录过滤要等实际来源可用后再验证。
  if (!searchPlan.filters.some(filter => filter.field === 'directory')) prepareSearchZh(searchPlan);
  if (!options.isCurrent) {
    showSkeleton(seq);
    setLoading('');
    clearMasonry();
  }
  try {
    const baseCodex = await prepareViewBaseCodex(options);
    if (!baseCodex || seq !== codexLoadSeq || options.isCurrent?.() === false) return;
    const codex = options.snapshot || await buildSiteSearchCodex();
    if (!options.snapshot && searchPlan.hasActiveSearch && seq === codexLoadSeq) {
      const prepared = await prepareFilter(codex, true, options.signal, searchPlan);
      options = { ...options, prepared };
    }
    if (seq !== codexLoadSeq || options.isCurrent?.() === false) return;
    if (!siteSearchStillWanted(options)) return;
    syncCommunityBrowseCodex();
    const wasSwitching = Boolean(state.codex);
    const render = () => siteSearchStillWanted(options) && renderCodexView(reconcileCommunityView(codex), seq, {
      options,
      parentScrollY,
      primeCodexes: state.codexes,
      enterView: () => {
        state.browseCodex = baseCodex;
        syncCommunityBrowseCodex();
        state.favoritesView = false;
        state.siteSearchView = true;
        state.searchReturnPath = normalizeCodexRoutePath(baseCodex, searchReturnPath, options.urlState?.codex || baseCodex.id);
        state.updateFilter = '';
        setOnlyFavControl(false);
      },
      selectedCodexId: () => state.browseCodex?.id || '',
      buttonCodex: () => findCodexMeta(state.browseCodex?.id) || state.browseCodex,
      buttonFallback: () => '选择法典',
      resolveUrlState: () => options.urlState && options.urlState.scope === 'site'
        ? options.urlState
        : null,
      applyViewUrlState: () => {
        state.searchScope = 'site';
        updateSearchScopeControl();
      },
      resolveQuery: urlState => urlState?.q ?? state.query,
      resolveFilters: urlState => urlState ? searchFilterValues(urlState) : [...state.searchFilterValues],
    });
    await runCodexViewTransition(seq, () => commitCodexView(seq, options, render), {
      wasSwitching, transition: options.transition, isCurrent: options.isCurrent,
      waitForPanel: !options.snapshot || Boolean($('#searchFilterPanel')?.getClientRects().length),
    });
  } catch (ex) {
    if (seq === codexLoadSeq && options.isCurrent?.() !== false) {
      console.error(ex);
      options.onSearchSettled?.({ failed: true, active: true, valid: true, scope: 'site' });
      recordSiteEvent('frontend_error', 'search_data');
      setLoading('全站搜索加载失败，刷新页面重试');
    }
  } finally {
    hideSkeleton(seq);
  }
}

export function exitSiteSearchView(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
  cancelInteractiveSearch();
  if (!state.siteSearchView) {
    applyFilter(options);
    return;
  }
  syncCommunityBrowseCodex();
  const codex = state.browseCodex || firstUnlockedCodex();
  if (!codex) return;
  state.siteSearchView = false;
  state.favoritesView = false;
  state.updateFilter = '';
  state.codex = codex;
  syncCommunityActions();
  const c = state.codex;
  const codexSelect = $('#codexSelect');
  if (codexSelect) codexSelect.value = c.id;
  $('#codexTitle').textContent = c.title;
  const codexBtnText = $('#codexBtnText');
  if (codexBtnText) codexBtnText.textContent = codexPickerTitle(findCodexMeta(c.id)) || c.title;
  updateCodexPickerState();
  state.activePath = normalizeCodexRoutePath(c, state.searchReturnPath);
  state.searchReturnPath = [];
  state.seenAnimated.clear();
  state.recentRandomIds = [];
  renderTree();
  renderCodexHeader();
  applyFilter(options);
  syncUrlState({
    historyMode: historyModeFor(options),
    transition: options.transition || 'route',
    consumeLayer: Boolean(options.consumeLayer),
    parentScrollY,
    saveBrowse: options.saveBrowse !== false,
  });
}

export async function openRelatedDirectory(item, options = {}) {
  const codexId = String(item?.codexId || '').trim();
  const path = Array.isArray(item?.path) ? item.path.map(part => String(part || '').trim()).filter(Boolean) : [];
  if (!codexId || !path.length) return;
  // 来源目录不在画风展示树中；主动点选建议时，用现有精确目录筛选保留来源范围。
  const sourceDirectory = codexId === STYLE_CODEX_ID && path[0] === SINGLE_ROOT && path.length > 1;
  const filters = sourceDirectory ? [`dir:${codexId}:${encodePathCode(path)}`] : [];
  let rendered = false;
  await loadCodex(codexId, {
    // 准备或取消期间保留旧搜索，成功时仍由普通书的 urlState 一次设置筛选和范围。
    activate: () => {
      if (!writePreference(SEARCH_SCOPE_STORAGE_KEY, 'codex')) return false;
    },
    onViewRendered: () => { rendered = true; },
    urlState: { codex: codexId, path: sourceDirectory ? [SINGLE_ROOT] : path, q: '', searchFilters: filters, scope: 'codex' },
    historyMode: options.historyMode || 'push',
    transition: 'route',
    consumeLayer: options.consumeLayer !== false,
    parentScrollY: options.parentScrollY ?? Math.max(0, window.scrollY || 0),
  });
  if (!rendered) return;
  requestAnimationFrame(() => {
    const result = $('#resultInfo');
    if (!result || state.codex?.id !== codexId || virtualView()) return;
    result.tabIndex = -1;
    result.focus({ preventScroll: true });
  });
}

async function applyObservedSearch(options = {}) {
  const onSearchSettled = beginSiteSearchObservation(options.startedAt, options.clearTiming, options.timingScope);
  return applySearch({ ...options, onSearchSettled });
}

export async function applySearch(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  if (options.interactive) return applyInteractiveSearch(options);
  const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
  if (state.favoritesView) {
    applyFilter(options);
    syncUrlState({ historyMode: historyModeFor(options, 'replace'), transition: options.transition, sessionId: options.sessionId, parentScrollY, saveBrowse: options.saveBrowse !== false });
    return;
  }
  if (state.searchScope === 'site' && hasActiveSearchState()) {
    if (!state.siteSearchView || state.codex?._siteSearchComplete === false) await openSiteSearchView(options);
    else {
      applyFilter(options);
      syncUrlState({ historyMode: historyModeFor(options, 'replace'), transition: options.transition, sessionId: options.sessionId, parentScrollY, saveBrowse: options.saveBrowse !== false });
    }
    return;
  }
  if (state.siteSearchView) {
    exitSiteSearchView(options);
    return;
  }
  applyFilter(options);
  syncUrlState({ historyMode: historyModeFor(options, 'replace'), transition: options.transition, sessionId: options.sessionId, parentScrollY, saveBrowse: options.saveBrowse !== false });
}

function searchDirectoryOptions(directories) {
  const sourceView = Boolean(virtualView());
  if (searchDirectoryOptionCache.directories === directories
    && searchDirectoryOptionCache.sourceView === sourceView) {
    return searchDirectoryOptionCache.options;
  }
  const options = directories.map(item => ({
    ...item,
    value: item.id,
    label: sourceView ? `${item.codexTitle} · ${item.breadcrumb}` : item.breadcrumb,
  }));
  searchDirectoryOptionCache = { directories, sourceView, options };
  return options;
}

function searchFilterViewModels(directoryOptions) {
  return state.searchFilterValues.map(rawValue => {
    const parsed = parseSearchFilter(rawValue);
    if (!parsed.filter) {
      const raw = String(rawValue ?? '');
      return {
        field: 'invalid',
        invalid: true,
        issue: parsed.issues[0],
        label: `无效条件：${raw || '（空值）'}`,
        value: raw,
      };
    }
    const filter = { ...parsed.filter };
    if (filter.field === 'directory') {
      const option = directoryOptions.find(item => item.codexId === filter.codexId && item.pathCode === filter.pathCode);
      if (option) filter.valueLabel = option.label;
    }
    return filter;
  });
}

function renderSearchExperience(plan, directoryOptions, searchZh) {
  const active = Boolean(plan?.hasActiveSearch);
  renderSearchFilters({
    filters: searchFilterViewModels(directoryOptions),
    queryConditions: plan?.queryConditions,
    issues: state.searchIssues,
    activeCount: (plan?.queryConditions?.length || 0) + state.searchFilterValues.length,
    hasActiveSearch: active,
    // 普通浏览不需要先扫几万条生成一个还没打开的筛选下拉框。
    directoryOptions: active ? directoryOptions : () => searchDirectoryOptions(listSearchDirectories({
      entries: isCodexLocked(state.codex) ? [] : state.codex?.entries || [],
      codex: state.codex, sourceView: virtualView(),
    })),
  });
  renderRelatedDirectories(state.relatedDirectories, { totalCount: state.relatedDirectoryCount });
  // 读取中不报零命中，也不把还没到的目录判作用户输错。
  const pending = state.siteSearchView ? state.codex?._siteSearchPendingSources
    : active && state.favoritesView && state.codex?._favoritesPendingSources;
  const head = active && isHeadCodex(state.codex) ? state.codex._head : null;
  const missingBooks = state.siteSearchView ? Number(state.codex?._siteSearchFailedSources) || 0 : 0;
  const zhNotice = searchZh?.pending ? '正在补充中文对照匹配…'
    : (searchZh?.failed ? '部分中文对照未加载。' : '');
  const missingNotice = missingBooks ? `结果不完整：${missingBooks} 本法典没有加载完。` : '';
  const retryActions = [];
  if (missingBooks) retryActions.push({ id: 'reload-site-search', label: '重新加载' });
  if (searchZh?.failed && !searchZh.pending) retryActions.push({ id: 'retry-search-zh', label: '重试中文对照' });
  if (head && !plan?.hasErrors && !state.list.length) {
    // 还没查完不能说没有结果；底部和列表位置已经写着在加载
    renderSearchStatus(null);
  } else if (pending && !plan?.hasErrors) {
    const last = state.codex._siteSearchLastTitle;
    const progress = last ? `正在搜索「${last}」…` : `正在搜索剩余 ${pending} 本法典…`;
    renderSearchStatus({
      kind: 'info', pending: true,
      message: state.list.length ? '已显示部分结果，' + progress : progress,
      detail: zhNotice,
    });
  } else if (plan?.hasErrors) {
    renderSearchStatus({
      kind: 'error',
      message: '查询条件有误。',
      detail: state.searchIssues.map(issue => issue.message).filter(Boolean).join('；'),
      actions: [{ id: 'clear-all', label: '清空整个搜索', primary: true }],
    });
  } else if (active && state.favoritesView && state.codex?._favoritesFailedCount) {
    renderSearchStatus({ kind: 'info', message: '部分收藏还未读到，可在上方重试。', detail: zhNotice });
  } else if (active && state.list.length === 0) {
    if (state.codex?.id === COMMUNITY_CODEX_ID && !virtualView()
      && (state.codex.communityStamp === 'unavailable' || (state.codex.dataNotice && !state.codex.entries?.length))) {
      renderSearchStatus(null);
      return;
    }
    const count = state.relatedDirectoryCount;
    const siteEmpty = state.siteSearchView && !missingBooks && !zhNotice && !count && findCodexMeta(COMMUNITY_CODEX_ID);
    const actions = retryActions.map((action, index) => ({ ...action, primary: index === 0 }));
    if (splitSearchPhrases(plan)) actions.push({ id: 'split-phrases', label: '拆词搜索' });
    if (state.searchFilterValues.length) actions.push({ id: 'clear-filters', label: '清除筛选条件' });
    actions.push({ id: 'clear-all', label: '清空整个搜索', primary: !retryActions.length });
    if (state.searchScope === 'codex' && !state.siteSearchView) actions.push({ id: 'scope-site', label: '切换到全站搜索' });
    if (siteEmpty) {
      const query = state.query.trim();
      renderSearchStatus({
        kind: 'empty',
        title: query ? `法典与共创里暂时没有「${query}」` : '法典与共创里暂时没有符合筛选条件的作品',
        actions,
      });
      return;
    }
    renderSearchStatus({
      kind: 'empty',
      message: missingBooks
        ? `已加载的法典里没有结果，还有 ${missingBooks} 本没有加载完。`
        : (zhNotice ? '已加载的数据中没有匹配结果。' : `0 条图片结果${count ? `，找到 ${count} 个相关目录` : ''}。`),
      detail: [zhNotice, count ? '可打开下方相关目录，或调整搜索条件。'
        : (missingBooks || zhNotice ? '' : '调整关键词或减少筛选条件。')].filter(Boolean).join(' '),
      actions,
      pending: Boolean(searchZh?.pending),
    });
  } else if (active && (missingBooks || zhNotice)) {
    renderSearchStatus({
      kind: 'info',
      message: [missingNotice, zhNotice].filter(Boolean).join(' '),
      actions: retryActions,
      pending: Boolean(searchZh?.pending),
    });
  } else {
    renderSearchStatus(null);
  }
}

let searchFeed = null;
let searchTask = null;

function cancelInteractiveSearch(keepSources = false) {
  searchTask?.controller.abort();
  searchTask = null;
  if (!keepSources) {
    searchFeed?.stop();
    searchFeed = null;
  }
}

async function prepareFilter(codex, site, signal, plan = parseSearchQuery(state.query, state.searchFilterValues)) {
  if (!plan.hasActiveSearch) return;
  const directory = plan.filters.find(filter => filter.field === 'directory');
  if (!directory) prepareSearchZh(plan);
  const visible = await prepareAccessView(codex, signal);
  if (!visible) return;
  const nodes = await prepareSearchDirectories(codex, site || codex.view === 'favorites', visible, signal);
  if (directory && !nodes.some(node => node.codexId === directory.codexId && node.pathCode === directory.pathCode)) return;
  const zh = prepareSearchZh(plan);
  if (zh?.translated.size) plan.translatedTerms = zh.translated;
  const prepared = await prepareSearchMatches(visible, plan, codex, signal);
  await prepareBlocking(prepared?.(visible, plan)?.list, codex, signal);
  return prepared;
}

// 首批走原有搜索历史入口。后来的书只刷新当前结果，不覆盖输入、不回顶、不再写历史。
async function applyInteractiveSearch(options) {
  if (!state.favoritesView) stopFavoritesLoad();
  const site = !state.favoritesView && state.searchScope === 'site' && hasActiveSearchState();
  const needsSources = site && (!state.siteSearchView || !state.codex?._siteSearchComplete);
  const reuse = needsSources && searchFeed?.current()
    && (!searchFeed.latest || searchFeed.latest._siteSearchPendingSources || searchFeed.latest._siteSearchComplete);
  cancelInteractiveSearch(reuse);
  const startedAtSeq = codexLoadSeq;
  const task = { controller: new AbortController(), refresh: null };
  searchTask = task;
  const { signal } = task.controller;
  let feed;
  const query = state.query;
  const filters = JSON.stringify(state.searchFilterValues);
  const waitingMessage = '正在加载完整搜索结果…';
  const current = () => !signal.aborted && state.query === query && $('#search')?.value === query
    && JSON.stringify(state.searchFilterValues) === filters && (!site || state.searchScope === 'site')
    && (!feed || feed.current());
  const failure = error => {
    if (signal.aborted || error?.name === 'AbortError') return;
    options.onSearchSettled?.({ failed: true, active: true, valid: true, scope: options.timingScope });
    console.error(error);
    recordSiteEvent('frontend_error', 'search_data');
    renderSearchStatus({ kind: 'error', message: '搜索加载失败，请重试。',
      actions: [{ id: 'reload-site-search', label: '重新加载' }] });
  };
  try {
    if (!needsSources) {
      const codex = !site && state.siteSearchView ? state.browseCodex : state.codex;
      const prepared = hasActiveSearchState() ? await prepareFilter(codex, site, signal) : null;
      if (current()) await applySearch({ ...options, interactive: false, prepared });
      return;
    }
    // 中文对照有独立截止，先发起，避免排在大书后面耗尽等待时间。
    const plan = parseSearchQuery(state.query, state.searchFilterValues);
    if (!plan.filters.some(filter => filter.field === 'directory')) prepareSearchZh(plan);
    searchFeed ??= startSiteSearchFeed(() => searchTask?.refresh?.(), {
      preferCached: !options.waitForSources && !plan.filters.some(filter => filter.field === 'directory'),
    });
    feed = searchFeed;
    // 定位到指定词条、目录或原滚动位置前不能显示底书卡片。保留底书节点，取消后可立即恢复。
    if (options.waitForSources) {
      $('#main').classList.add('is-restoring-search');
      showSkeleton(task, { delay: 0, minVisible: 0 });
      renderSearchStatus({ kind: 'info', pending: true, message: waitingMessage,
        actions: [{ id: 'clear-all', label: '清空搜索' }] });
    }
    // 改词可复用同一批下载，但旧深链不再等最后一本，也不应拖住首条历史和引导。
    let snapshot = options.waitForSources
      ? await waitForConsumer(feed.complete, null, signal)
      : feed.latest || await waitForConsumer(feed.ready, null, signal);
    if (!snapshot || !current()) return;
    const codex = reconcileCommunityView(snapshot);
    const prepared = await prepareFilter(codex, true, signal);
    feed.release?.();
    // 点选新书或收藏会暂缓首批提交。等面板退出时也可能发生改选。
    // 新选择落地会取消任务；改选撤销时沿用已准备的结果，不再重新下载或匹配。
    while (current()) {
      if (pendingCodexLoad?.seq > startedAtSeq) {
        await waitForConsumer(pendingCodexLoad.settled, null, signal);
        continue;
      }
      if (!state.siteSearchView) {
        const attempt = codexLoadSeq + 1;
        await openSiteSearchView({ ...options, snapshot: codex, prepared, isCurrent: current });
        if (!state.siteSearchView && codexLoadSeq > attempt) continue;
        break;
      }
      let refreshDetail;
      if (state.codex !== codex) {
        refreshDetail = installRefreshedCodex(reconcileCommunityView(codex));
        refreshSearchNavigation();
      }
      applyFilter({ ...options, prepared });
      refreshDetail?.();
      syncUrlState({ historyMode: historyModeFor(options, 'replace'), transition: options.transition,
        sessionId: options.sessionId, parentScrollY: options.parentScrollY, saveBrowse: options.saveBrowse !== false });
      break;
    }
    if (!current() || !state.siteSearchView) return;
    // 串行合并，处理一批期间到达多本时只取最新一份。
    let refreshing = false;
    task.refresh = async () => {
      if (refreshing || !current() || !state.siteSearchView) return;
      refreshing = true;
      try {
        while (snapshot !== feed.latest) {
          snapshot = feed.latest;
          const next = reconcileCommunityView(snapshot);
          const prepared = await prepareFilter(next, true, signal);
          if (!current() || !state.siteSearchView) return;
          const refreshDetail = installRefreshedCodex(reconcileCommunityView(next));
          const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
          refreshSearchNavigation();
          applyFilter({ prepared, onSearchSettled: options.onSearchSettled, transition: 'blocking', preserveAnchor: true, anchor });
          if (anchor) restoreMasonryAnchor(anchor);
          refreshDetail?.();
          if (!snapshot._siteSearchPendingSources) notifyCodexDataStatus(state.codex);
        }
      } catch (error) {
        failure(error);
      } finally {
        refreshing = false;
        if (searchTask === task && !snapshot._siteSearchPendingSources) {
          searchFeed = null;
          searchTask = null;
        }
      }
    };
    void task.refresh();
  } catch (error) {
    failure(error);
  } finally {
    if (options.waitForSources) {
      $('#main').classList.remove('is-restoring-search');
      // 新视图接手骨架或写入错误提示后，不再清掉它的反馈。
      replaceSkeleton(task, () => {
        if ($('#searchStatusLive')?.textContent === waitingMessage) renderSearchStatus(null);
      });
    }
    if (searchTask === task && !task.refresh) searchTask = null;
  }
}

let lastSearchPreparation = null;
export function applyFilter(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  const plan = compileSearchState();
  const sourceEntries = isCodexLocked(state.codex) ? [] : state.codex?.entries || [];
  const visibleEntries = accessibleEntries();
  // 目录节点与查询词无关，按法典 entries 引用和权限态缓存；一轮过滤内同时复用于
  // 精确目录构造器与相关目录，避免全站 3 万余词条每次输入都重复扫两遍。
  const directoryNodes = plan.hasActiveSearch
    ? listSearchDirectories({ entries: sourceEntries, codex: state.codex, sourceView: virtualView() }) : [];
  const directoryOptions = plan.hasActiveSearch ? searchDirectoryOptions(directoryNodes) : [];
  const unavailableDirectory = plan.filters.find(filter => filter.field === 'directory'
    && !directoryOptions.some(item => item.codexId === filter.codexId && item.pathCode === filter.pathCode));
  // 个人收藏的最后一册可能恰好是唯一命中，不能用一部分来源判定目录失效或搜索无结果。
  const pendingSources = state.codex?._siteSearchPendingSources || state.codex?._favoritesPendingSources;
  const incomplete = pendingSources || state.codex?._favoritesFailedCount || isHeadCodex(state.codex);
  // 用到了开头以外的词条，不再等首屏的图
  if (isHeadCodex(state.codex) && (plan.hasActiveSearch || state.activePath.length || state.updateFilter)) hurryHead();
  state.pendingFavoriteSearch = state.favoritesView && pendingSources ? options.onSearchSettled : null;
  if (unavailableDirectory && !incomplete) {
    const issue = { code: 'directory_unavailable', message: '所选目录不存在、已改名或当前无权访问' };
    plan.issues = [...plan.issues, issue];
    plan.hasErrors = true;
    state.searchIssues = [...plan.issues];
  }
  const searchZh = unavailableDirectory ? null : prepareSearchZh(plan, { retry: options.retrySearchZh });
  if (searchZh?.translated.size) {
    plan.translatedTerms = searchZh.translated;
    plan.promptHighlightTerms = [...new Set([...plan.highlightTerms, ...[...searchZh.translated.values()].flat()])];
  }
  if (searchZh?.pending) {
    const seq = codexLoadSeq;
    const scope = state.searchScope;
    searchZh.pending.then(() => {
      if (state.searchPlan !== plan || codexLoadSeq !== seq || state.searchScope !== scope) return;
      if ($('#search')?.value !== state.query) return;
      const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
      applyFilter({ onSearchSettled: options.onSearchSettled });
      if (anchor) restoreMasonryAnchor(anchor);
    });
  }
  let list = visibleEntries;
  // 范围和搜索先匹配原词条，所有过滤完成后再每人选一张；详情保留全部来源。
  const singleSection = inSingleSection() && !plan.hasActiveSearch;
  // 挑画师（原型）：只看所选的范围固定为整个单画师词典，不受当前目录收窄。
  const pickOnly = styleActive() && !state.favoritesView && !state.siteSearchView && !plan.hasActiveSearch
    && state.artistPickOnly && state.artistPicked.size > 0;
  const byActivePath = l => {
    const p = state.activePath;
    if (!p.length) return l;
    if (singleSection) return selectStyleEntries(l, p, { deduplicate: false });
    return l.filter(e => p.every((seg, i) => e.path[i] === seg));
  };
  const prepared = options.prepared?.(visibleEntries, plan);
  lastSearchPreparation = prepared ? options.prepared : null;
  if (plan.hasActiveSearch) {
    list = plan.hasErrors || unavailableDirectory ? [] : prepared?.list || list.filter(e => matchSearchPlan(e, plan));
  }
  // 普通本书/收藏搜索沿用既有语义：搜索整本，而不是被搜索前浏览过的目录暗中收窄。
  // 只有全站搜索允许搜索词与当前来源目录并存；严格目录交集由 dir: 筛选承担。
  if (pickOnly) list = selectStyleEntries(list, [SINGLE_ROOT], { deduplicate: false });
  else if (!state.favoritesView && state.activePath.length && (state.siteSearchView || !plan.hasActiveSearch)) list = byActivePath(list);
  let updateFilter = state.updateFilter && codexUpdateFilters(state.codex).find(filter => filter.id === state.updateFilter);
  // 往期筛选只在单画师浏览里关闭，进入目录或恢复旧链接时一并清掉。
  if (singleSection && state.updateFilter && !updateFilter?.latest) {
    state.updateFilter = '';
    updateFilter = undefined;
  }
  if (updateFilter) list = list.filter(entry => entryMatchesUpdateFilter(entry, updateFilter));
  const mergeArtists = styleActive() && !state.favoritesView && !state.siteSearchView;
  const styleBrowse = mergeArtists && !plan.hasActiveSearch;
  // 先定当前夹/来源候选，再求屏蔽差量；其它夹子的隐藏项不能污染这里的空态。
  if (state.favoritesView) list = filterFavoritesScope(list);
  const inHub = state.codex?.dataSource === 'community' && !virtualView();
  if (inHub) list = filterCommunityEntries(list, COMMUNITY_CODEX_ID, { scopeOnly: true });
  state.blockingCandidates = { codex: state.codex, entries: list };
  const unblockedExamples = list.filter(entry => !isContentBlocked(entry));
  let cachedOrder = null;
  if (styleBrowse && !pickOnly && !updateFilter && unblockedExamples.length === list.length) {
    // 单画师根目录包含每人的全部来源，跨书定位时可以先用整本已选出的代表图。
    // 更深的目录、挑选、更新筛选和有屏蔽差量的结果仍须先筛后选。
    if (list === visibleEntries) cachedOrder = preparedArtistOrder(visibleEntries);
    else if (singleSection && state.activePath.length === 1) {
      const all = preparedArtistOrder(visibleEntries);
      if (all) cachedOrder = selectStyleEntries(all, state.activePath, { deduplicate: false });
    }
  }
  const unblocked = cachedOrder || (mergeArtists ? deduplicateStyleEntries(unblockedExamples) : unblockedExamples);
  const countBeforeBlocking = !mergeArtists ? list.length
    : unblockedExamples.length === list.length ? unblocked.length : deduplicateStyleEntries(list).length;
  const blockedCount = countBeforeBlocking - unblocked.length;
  const styleOrdered = () => cachedOrder || (pickOnly ? pickedArtistEntries(unblocked) : sortStyleEntries(unblocked));
  const ordered = !state.favoritesView && !state.siteSearchView
    ? (styleBrowse ? styleOrdered() : sortCategoryEntries(unblocked, state.codex?.tree, state.codex?.categoryOrder))
    : unblocked;
  state.list = state.favoritesView ? filterFavoritesEntries(ordered)
    : (prepared?.ranked && state.siteSearchView ? ordered : rankSearchResults(ordered, plan));
  if (inHub) {
    state.list = filterCommunityEntries(state.list, COMMUNITY_CODEX_ID, { scoped: true, hasActiveSearch: plan.hasActiveSearch });
  }
  // 今日画师只在那本书的「全部」视图置顶：有目录、搜索 / 筛选、更新筛选、收藏或全站搜索时保持原顺序
  if (!state.favoritesView && !state.siteSearchView && !plan.hasActiveSearch && !state.activePath.length && !updateFilter && !pickOnly) {
    state.list = pinFeatured(state.list, state.codex);
  }
  const relatedDirectories = !plan.hasErrors && plan.positiveTerms.length
    ? findRelatedDirectories({
      codex: state.codex,
      siteSearchView: virtualView(),
      directories: directoryNodes,
      positiveTerms: plan.positiveTerms,
      queryText: plan.text,
    })
    : [];
  state.relatedDirectories = relatedDirectories;
  state.relatedDirectoryCount = Number(relatedDirectories.totalCount) || relatedDirectories.length;
  renderSearchExperience(plan, directoryOptions, searchZh);
  updateResultBar();
  if (state.favoritesView) {
    syncFavoritesView();
    renderFavoritesRail(options);
    renderFavoritesHeader(options);
    refreshFavoriteBadges();
  }
  renderList(options);
  updateBlockingSummary(blockedCount);
  if (isHeadCodex(state.codex)) headSearchSettle = plan.hasActiveSearch ? options.onSearchSettled || null : null;
  const failed = state.codex?._favoritesFailedCount || state.codex?._head?.status === 'failed';
  options.onSearchSettled?.({
    active: plan.hasActiveSearch, valid: !plan.hasErrors,
    hasResults: state.list.length > 0,
    scope: state.favoritesView ? 'favorites' : state.siteSearchView ? 'site' : 'codex',
    ...(searchZh?.pending || pendingSources || (incomplete && !failed) ? { pending: true }
      : failed ? { failed: true }
      : state.codex?._siteSearchComplete === false || searchZh?.failed ? { degraded: true } : {}),
  });
}

/* 取消、撤销和远端恢复后从活法典重新合成，不能在旧 entries 上做破坏性过滤：
   已取消的项可能立刻被撤销补回。请求代次阻止过期结果覆盖已切换的视图。 */
async function refreshFavoritesView(options = {}) {
  if (!options.onSearchSettled) cancelSiteSearchObservation();
  if (!state.favoritesView || !state.codex) { applyFilter(options); return; }
  /* 取消收藏、移出、撤销都不会引入合成时没有的条目：现有条目对象仍在 state.codex 里，
     只需重算列表，走「不想看」同一条原地移除/插回路径，后面的卡补上来、滚动位置不动。
     整份重建会换掉条目对象、清空瀑布流，页面高度瞬间塌陷，浏览器把滚动夹回顶部。
     只有真出现新收藏键（别页新增、导入）才重建。 */
  // 别页新增后立刻撤销时，如果正在补的来源仍包含所有当前键，就沿用这次读取。
  // 没有消费者的半份视图不能走快路，否则剩余条目将永远等不到。
  const covered = rebuildingFavoriteKeys || favoritesBuiltKeys;
  if (!options.retrySources && (!state.codex._favoritesPendingSources || favoritesLoad)
      && [...state.favs].every(key => covered.has(key))) {
    syncFavoriteSourceStatus(state.codex);
    applyFilter({ ...options, transition: 'blocking' });
    return;
  }
  const builtKeys = new Set(state.favs);
  stopFavoritesLoad();
  const controller = new AbortController();
  favoritesLoad = controller;
  rebuildingFavoriteKeys = builtKeys;
  let c;
  try {
    const { signal } = controller;
    // 云端新增的书可能还在弱网加载。先交付已核实的变化，但不能让还在看的其它书暂时消失。
    const onProgress = options.deferBuffer ? partial => {
      if (signal.aborted || favoritesLoad !== controller || !state.favoritesView) return;
      const ready = new Set(partial._sourceDirectoryTrees.map(group => group.codexId));
      if (state.list.some(entry => !ready.has(entry._srcCodexId) && isFav(entry))) return;
      reuseMountedFavorites(partial.entries);
      updateFavoriteSources(partial, { deferBuffer: true });
    } : null;
    c = await buildFavoritesCodex({ signal, onProgress });
    if (options.deferBuffer) reuseMountedFavorites(c.entries);
    if (options.deferBuffer && c.entries.length >= 500) {
      const visible = await prepareAccessView(c, signal);
      if (visible) await prepareBlocking(visible, c, signal);
      await yieldToInput(signal);
      prepareFavoritesIndex(c.entries);
      await yieldToInput(signal);
    }
    if (controller.signal.aborted || favoritesLoad !== controller || !state.favoritesView) return;
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  } finally {
    if (favoritesLoad === controller) {
      favoritesLoad = null;
      rebuildingFavoriteKeys = null;
    }
  }
  favoritesBuiltKeys = builtKeys;
  if (options.retrySources) {
    updateFavoriteSources(c);
    return;
  }
  const refreshDetail = installRefreshedCodex(reconcileCommunityView(c));
  state.activePath = [];
  syncFavoritesView();
  applyFilter(options);
  refreshDetail?.();
}

async function applyAtlasHistoryRoute(route = {}, context = {}) {
  const currentRestore = () => context.token === undefined || isHistoryRestoreToken(context.token);
  if (!currentRestore()) return;
  /* Back 也会接管此前由普通选书发起的加载；那一条没有 isCurrent 回调，
     必须在进入同册快路之前作废其序号并清理旧过渡。 */
  const interruptedView = Boolean(pendingCodexLoad || $('#main')?.classList.contains('has-skeleton'));
  const interruptedSeq = codexLoadSeq;
  if (!state.favoritesView) stopFavoritesLoad();
  codexLoadSeq += 1;
  pendingCodexLoad?.controller?.abort();
  pendingCodexLoad = null;
  cancelCodexSwitch();
  void replaceSkeleton(interruptedSeq, () => {});
  const requestedMeta = findCodexMeta(route.codex);
  const requestedId = requestedMeta?.id || route.codex;
  const targetLocked = Boolean(requestedMeta && isCodexLocked(requestedMeta));
  const targetUnknown = Boolean(route.codex && !requestedMeta);
  const browseMeta = findCodexMeta(state.browseCodex?.id);
  const fallbackId = (browseMeta && !isCodexLocked(browseMeta) ? browseMeta.id : '') || firstUnlockedCodex()?.id || state.codex?.id;
  const targetId = targetLocked || targetUnknown ? fallbackId : (requestedId || fallbackId);
  if (!targetId) return;
  const targetEntry = String(route.entry || '');
  /* 快速路径仅限“详情覆盖在同一列表之上”的返回：画师栏跳词条/恢复上次浏览推的
     detail 记录可能同时切换法典、目录或清空搜索，列表上下文不一致时必须走
     下面的完整恢复，否则底层列表会停留在错误状态。 */
  const closingOwnDetail = Boolean(
    !interruptedView &&
    !targetEntry &&
    state.lightbox.entry &&
    context.departing?.transition === 'detail' &&
    context.departing?.parentId === context.target?.id &&
    canonicalListContext(context.departing?.route) === canonicalListContext(route),
  );
  if (closingOwnDetail) {
    state.searchHistorySessionId = String(context.target?.sessionId || '');
    closeLightbox({ historyMode: 'none' });
    const normalizedRoute = captureAtlasRoute('');
    return historyRouteNeedsCanonicalization(route, normalizedRoute)
      ? normalizedRoute
      : undefined;
  }
  /* 前进重新打开同一列表上的详情，也不能重建列表/按深链跳目录。
     否则 resetScroll 与随后历史滚动恢复会把背景先拉到顶部再弹回，
     并让智能顶栏误把程序滚动当成用户下滑。 */
  const reopeningOwnDetail = Boolean(
    !interruptedView &&
    targetEntry && !targetLocked && !targetUnknown &&
    context.target?.transition === 'detail' &&
    context.target?.parentId === context.departing?.id &&
    canonicalListContext(context.departing?.route) === canonicalListContext(route) &&
    canonicalListContext(captureAtlasRoute('')) === canonicalListContext(route),
  );
  if (reopeningOwnDetail) {
    const matches = state.list.filter(entry => entry.id === targetEntry);
    if (matches.length === 1 && !isEntryAccessBlocked(matches[0]) && !isContentBlocked(matches[0])) {
      const entry = matches[0];
      const node = state.nodes.get(state.list.indexOf(entry));
      openLightbox(entry, Math.max(0, Number(route.imageIndex) || 0), node?.querySelector('.card-img') || null, {
        allowEmpty: true, historyMode: 'none', recordRecent: false,
      });
      state.searchHistorySessionId = String(context.target?.sessionId || '');
      const normalizedRoute = captureAtlasRoute();
      return historyRouteNeedsCanonicalization(route, normalizedRoute) ? normalizedRoute : undefined;
    }
  }
  cancelInteractiveSearch();
  const urlState = {
    codex: targetLocked || targetUnknown ? targetId : (route.codex || targetId),
    favorites: Boolean(route.favorites),
    folderCode: String(route.folderCode || ''),
    favSource: String(route.favSource || ''),
    favSort: route.favSort || 'recent',
    scope: route.siteSearch ? 'site' : (route.scope || 'codex'),
    path: Array.isArray(route.path) ? route.path : [],
    q: String(route.q || ''),
    searchFilters: searchFilterValues(route),
    entry: '',
    updateFilter: requestedUpdateFilter(route),
    ...(route.hubZone ? { hubZone: route.hubZone } : {}),
    ...(route.hubSort ? { hubSort: route.hubSort } : {}),
    ...(route.hubReceived ? { hubReceived: true } : {}),
    ...(route.hubCategory ? { hubCategory: route.hubCategory } : {}),
    ...(route.hubTag ? { hubTag: route.hubTag } : {}),
    ...(route.hubAuthor ? { hubAuthor: route.hubAuthor } : {}),
    ...(route.hubModel ? { hubModel: route.hubModel } : {}),
    ...(route.hubArtist ? { hubArtist: route.hubArtist } : {}),
    ...(route.hubTopic ? { hubTopic: route.hubTopic } : {}),
    ...(route.hubParams ? { hubParams: true } : {}),
  };
  state.suppressUrlSync = true;
  state.searchHistorySessionId = String(context.target?.sessionId || '');
  suppressBrowseStateSave(2000);
  try {
    let effectiveTargetEntry = targetEntry;
    let asynchronousView = false;
    let viewRendered = false;
    const viewOptions = { urlState, isCurrent: currentRestore, historyMode: 'none', saveBrowse: false,
      onViewRendered: () => { viewRendered = true; } };

    if (route.favorites) {
      asynchronousView = true;
      await openFavoritesView({ ...viewOptions, browseCodexId: targetId });
      if (!currentRestore()) return;
    } else if (route.siteSearch) {
      asynchronousView = true;
      await openSiteSearchView({ ...viewOptions, browseCodexId: targetId, searchReturnPath: route.searchReturnPath || [] });
      if (!currentRestore()) return;
    } else if (!state.codex || state.codex.id !== targetId || state.favoritesView || state.siteSearchView) {
      asynchronousView = true;
      await loadCodex(targetId, viewOptions);
      if (!currentRestore()) return;
    } else {
      state.updateFilter = resolveUpdateFilter(state.codex, requestedUpdateFilter(route));
      state.searchScope = route.scope === 'site' ? 'site' : 'codex';
      updateSearchScopeControl();
      if (state.codex.id === COMMUNITY_CODEX_ID) applyCommunityRouteState(urlState);
      const nextPath = normalizeCodexRoutePath(state.codex, urlState.path, urlState.codex);
      state.activePath = !state.allowR18g && isR18gPath(nextPath) ? [] : nextPath;
      state.query = urlState.q;
      state.searchFilterValues = searchFilterValues(urlState);
      compileSearchState();
      const search = $('#search');
      if (search) search.value = state.query;
      updateSearchClear();
      renderTree();
      applyFilter({ resetScroll: true, transition: 'none' });
    }

    if (!currentRestore()) return;
    if (asynchronousView && !viewRendered) return captureAtlasRoute();
    if (state.lightbox.entry && state.lightbox.entry.id !== targetEntry) {
      closeLightbox({ historyMode: 'none', immediate: true });
    }
    const lightboxOpen = $('#lightbox')?.classList.contains('is-open');
    if (targetEntry && (state.lightbox.entry?.id !== targetEntry || !lightboxOpen)) {
      const openedEntryId = openEntryDeepLink(targetEntry, { imageIndex: Math.max(0, Number(route.imageIndex) || 0) });
      if (!openedEntryId) {
        return targetLocked
          ? captureAtlasRoute('')
          : { ...route, entry: '', imageIndex: 0 };
      }
      effectiveTargetEntry = String(openedEntryId);
    }
    state.searchReturnPath = route.searchReturnPath?.length
      ? normalizeCodexRoutePath(state.browseCodex || state.codex, route.searchReturnPath, urlState.codex)
      : [];
    const normalizedRoute = captureAtlasRoute(effectiveTargetEntry);
    const pathChanged = !targetEntry && JSON.stringify(normalizedRoute.path) !== JSON.stringify(urlState.path);
    if (
      targetLocked
      || targetUnknown
      || pathChanged
      || effectiveTargetEntry !== targetEntry
      || historyRouteNeedsCanonicalization(route, normalizedRoute)
    ) {
      return normalizedRoute;
    }
  } finally {
    if (currentRestore()) state.suppressUrlSync = false;
  }
}

setRouterActions({
  // 换了位置就算开始浏览了，「继续上次」卡片随之收起
  onUrlSync: entryId => {
    // 等首批收藏时原书仍可操作。点目录、打开详情等新导航优先，迟到结果不能换掉底书。
    if (!state.favoritesView) stopFavoritesLoad();
    dismissResumePrompt();
    scheduleBrowseStateSave(entryId);
  },
  renderTree,
  applyFilter,
  openLightbox,
  updateVirtualCards,
  openWhenWhole: open => {
    toast('正在加载这条词条…', '');
    whenWholeBook(() => { if (!state.lightbox?.entry) open(); });
  },
  applyHistoryRoute: applyAtlasHistoryRoute,
  restoreHistoryScroll: restoreBrowseScroll,
});

setCodexUiActions({
  loadCodex,
  cancelSearchWork: cancelInteractiveSearch,
  applyFilter,
  applySearch,
  syncUrlState,
  openLightbox,
  updateVirtualCards,
});

setStyleUiActions({
  // 已在 v5 画师词典里就地切目录；在收藏、全站搜索或别的书里，先打开那本书再落到这一组
  selectPath: path => {
    if (state.codex?.id === STYLE_CODEX_ID && !state.favoritesView && !state.siteSearchView) {
      // 详情里的链接都是画风大类、小组：目录正按别的分法显示时先换回按画风，否则没有这一行可选
      if (artistDivision(state.codex) !== 'style' && setArtistDivision(state.codex, 'style')) renderTree();
      selectPathByPath(path);
      return;
    }
    loadCodex(STYLE_CODEX_ID, { urlState: { codex: STYLE_CODEX_ID, path, q: '', entry: '' }, historyMode: 'push' });
  },
  // 「打开词条」（画风接近、画风串）：直接打开详情，不像 openEntryDeepLink 那样把目录切到词条的来源路径
  openLightbox,
  // 同一位画师换例图：灯箱不重开，保留阅读位置与翻页
  switchLightboxEntry,
  // 换目录前先关详情：用 replace，不走后退，免得异步后退把紧接着记下的目录又退掉
  closeLightbox: () => closeLightbox({ historyMode: 'replace' }),
});

setHistoryActions({
  updateSearchScopeControl,
  favoritesFolderCode,
  loadCodex,
  openFavoritesView,
  openSiteSearchView,
  openEntryDeepLink,
  renderTree,
  applyFilter,
  updateVirtualCards,
});

setFavoritesActions({ applyFilter, refreshFavoritesView, openOrganize,
  restoreRemoved: (doc, snapshot) => restoreFavoriteObjects(doc, snapshot, 'items'),
});

setFavoritesViewActions({
  applyFilter, refreshFavoritesView, entryKey: favKey,
  prepareEntries: prepareFavoritesEntries,
  getEntries: () => state.favoritesView ? state.codex?.entries || [] : favoritesPreviewEntries,
  updateRoute: options => {
    if (options.historyMode === 'folder') {
      const historyMode = favoritesFolderHistoryActive ? 'replace' : 'push';
      favoritesFolderHistoryActive = true;
      syncUrlState({ ...options, historyMode, transition: 'filter', saveBrowse: false });
    } else syncUrlState({ ...options, saveBrowse: false });
  },
});
setRouterActions({ favoritesFolderCode, communityRouteState: captureCommunityRouteState });

setLibraryStoreActions({
  getCodexes: () => state.codexes,
  emitFavoritesChanged,
  openBackup: () => document.querySelector('[data-favorites-backup-open]')?.click(),
});
onCommunityAliasesChange(() => {
  refreshLibraryCodexes();
  if (state.lightbox?.entry) refreshLightboxNavigation();
});
subscribeLibrary((snapshot, detail) => {
  state.favs = new Set(libraryKeys(snapshot));
  if (detail?.source === 'cloud') onCloudFavoritesChange(detail.more);
  // 归属/夹名变化不会使活词条失效；面板开着时只有新增/替换素材才需要补回源。
  if (!state.favoritesView && $('#favoritesOrganize') && !$('#favoritesOrganize').hidden
      && favoritesPreviewStamp !== favoriteItemsStamp()) {
    void prepareFavoritesEntries().then(refreshOpenOrganize).catch(error => console.warn('[favorites] 整理来源刷新失败', error));
  }
  if (['storage', 'pageshow'].includes(detail?.source)) void syncAtlasFavoritesFromStorage({ reason: 'remote' });
});

setMasonryActions({
  openLightbox,
  copyEntry,
  toggleFav,
  hideCard,
  decorateFavoriteCard,
  decorateArtistPickCard,
  leanCard: leanArtistCard,
  favoriteBadgeHeight: entry => state.favoritesView && hasFolderBadge(entry) ? 24 : 0,
  reportEntry: (entry, opts = {}) => openReportDialog({ entry, ...opts }),
});

setArtistPickActions({
  applyFilter: () => applyFilter(),
  // 换分法：目录和墙一起换。当前目录在单画师词典更深处时退到单画师词典，其余（含「全部」）留在原处。
  changeDivision: mode => {
    if (isHeadCodex(state.codex)) {
      const button = document.querySelector(`.tree-division-btn[data-division="${mode}"]`);
      setButtonBusy(button, true);
      void wholeBook().finally(() => setButtonBusy(button, false));
      whenWholeBook(() => changeArtistDivision(mode));
      return;
    }
    changeArtistDivision(mode);
  },
});
function changeArtistDivision(mode) {
    if (!setArtistDivision(state.codex, mode)) return;
    if (state.activePath[0] === SINGLE_ROOT && state.activePath.length > 1) state.activePath = [SINGLE_ROOT];
    renderTree();
    applyFilter({ resetScroll: true });
    syncUrlState({ historyMode: 'replace' });
}
setupArtistPick();

setUiActions({ cancelSearchWork: cancelInteractiveSearch, loadCodex, toggleFavoritesFolders, openFavoritesView, stopFavoritesLoad, openSiteSearchView, exitSiteSearchView, applyFilter, applySearch: applyObservedSearch, cancelSearchObservation: cancelSiteSearchObservation, openRelatedDirectory, refreshAccessView });

/* 更新时间线的行点击：换书 + 落到该批次的筛选，等于替用户按了一次结果栏里的
   「NEW x.xx更新」。换书时把批次当作路由状态交给 loadCodex（换书本身会重置 updateFilter），
   首次渲染就落在这一批——换书接力只落地一次，不会刚显影完又整屏换一遍。同一本书直接改筛选。 */
async function openUpdateBatch({ codexId, batchId, consumeLayer = false }) {
  if (!codexId || !batchId) return;
  const sameCodex = state.codex?.id === codexId && !state.favoritesView && !state.siteSearchView;
  if (!sameCodex) {
    await loadCodex(codexId, {
      historyMode: 'push', transition: 'route', consumeLayer, urlState: { codex: codexId, updateFilter: batchId },
    });
    return;
  }
  // 从全站更新时间线点开往期批次时，和换书一样看全书的那批更新。
  if (inSingleSection() && !hasActiveSearchState()
    && codexUpdateFilters(state.codex).some(filter => filter.id === batchId && !filter.latest)) {
    state.activePath = [];
    renderTree();
  }
  state.updateFilter = batchId;
  applyFilter({ resetScroll: true, transition: 'filter' });
  syncUrlState({ historyMode: 'push', transition: 'route', consumeLayer });
}
setUpdatesActions({ openBatch: openUpdateBatch });
/* 法典选择器卷头的「最近新增」走同一条跳转，并和顶栏一样把这一批记为已读 */
setCodexUiActions({
  loadUpdates,
  bookPreviews,
  isContentBlocked(ref) {
    // 书目样张只带 ID。词规则依赖正向字段，来源未就绪时先用普通封面，避免为选择器下载全站。
    const book = loadedSourceCodex(ref._srcCodexId);
    const entry = book?.entries.find(e => e.id === ref.id);
    if (!entry) return Boolean(book) || isContentBlocked(ref) || (getBlockingStatus().enabled && getBlockedWords().length > 0);
    return isEntryAccessBlocked(entry) || isContentBlocked({ ...entry, _srcCodexId: book.id });
  },
  openUpdateBatch: options => {
    markBatchBookRead(options.batchId, options.codexId);
    return openUpdateBatch(options);
  },
});

setBlockingUiActions({ recheckCommunity: () => refreshCommunityView({ afterCurrent: true }), refresh: () => {
  const entry = state.lightbox?.entry;
  if (entry && isContentBlocked(entry)) {
    closeLightbox({ historyMode: 'replace', immediate: true });
  } else if (entry && $('#lightbox')?.classList.contains('is-artist')) {
    renderArtistProfile(entry);
  }
  if (state.codex?.id === COMMUNITY_CODEX_ID) syncCommunityActions();
  applyFilter({ transition: 'blocking', prepared: lastSearchPreparation });
  if (state.lightbox?.entry) refreshLightboxNavigation();
  if ($('#historyPanel') && !$('#historyPanel').hidden) renderHistoryPanel();
  updateCodexPickerState({ refreshContent: true });
} });

init();

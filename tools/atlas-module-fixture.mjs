// 用原生 ESM 链接整份待测模块。直接依赖使用测试提供的具名导出，real 指定沿用的真实模块。
// 每次导入有独立模块实例。只在加载期间登记钩子，计时/DOM 替身不写入进程的全局 window。
import { registerHooks } from 'node:module';

let sequence = 0;

export async function atlasModule(name, bindings, real = []) {
  const id = ++sequence;
  const entry = new URL('../site/assets/app/' + name + '.js?fixture=' + id, import.meta.url).href;
  const source = 'atlas-fixture:' + id;
  const slot = '__atlasFixture' + id;
  const globals = ['window', 'document', 'CustomEvent', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', 'localStorage']
    .filter(key => Object.hasOwn(bindings, key));
  const expose = names => 'const { ' + names.join(', ') + ' } = globalThis.' + slot + ';\n';
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry && specifier.startsWith('.') && specifier !== './ui-language.js' && !real.includes(specifier)) {
        return { url: source, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === source) return { format: 'module', source: 'export ' + expose(Object.keys(bindings)), shortCircuit: true };
      const result = next(url, context);
      if (url === entry && globals.length) return { ...result, source: expose(globals) + result.source };
      return result;
    },
  });
  try {
    globalThis[slot] = bindings;
    return await import(entry);
  } finally {
    hooks.deregister();
    delete globalThis[slot];
  }
}

// 只替换界面、外部等待和明确给出的输入。意外触发的网络、渲染或统计直接使测试失败。
export async function virtualViewsFixture(deps) {
  const unexpected = () => { throw new Error('未预期的虚拟视图操作'); };
  const inputs = {
    $: unexpected, viewNavigation: null, enterView: unexpected, prepareViewBaseCodex: unexpected,
    setBrowsePath: unexpected, installRefreshedCodex: unexpected, syncCommunityBrowseCodex: unexpected,
    setOnlyFavControl: unexpected, syncViewIdentity: unexpected, runCodexViewTransition: unexpected,
    commitCodexView: unexpected, setLoading: unexpected, showSkeleton: unexpected, hideSkeleton: unexpected,
    beginSiteViewTiming: unexpected, recordSiteEvent: unexpected, firstUnlockedCodex: unexpected,
    isCodexLocked: unexpected, prepareBlocking: unexpected, notifyCodexDataStatus: unexpected,
    cancelCodexSwitch: unexpected, showBookPending: unexpected, prepareAccessView: unexpected,
    renderTree: unexpected, renderCodexHeader: unexpected, captureMasonryAnchor: unexpected,
    restoreMasonryAnchor: unexpected, isFav: unexpected, prepareFavoritesIndex: unexpected,
    syncFavoritesView: unexpected, invalidateOrganizeRequest: unexpected, buildFavoritesCodex: unexpected,
    restoreFavoritesRoute: unexpected, closeLightbox: unexpected, emptyFavoritesCodex: unexpected,
    FAVORITES_CODEX_ID: 'favorites', reuseMountedFavorites: unexpected, syncFavoriteSourceStatus: unexpected,
    buildSiteSearchCodex: unexpected, SITE_SEARCH_CODEX_ID: 'site-search', parseSearchQuery: unexpected,
    hasActiveSearchRoute: () => false, shouldSearchSite: unexpected, searchFilterValues: unexpected,
    prepareSearchZh: unexpected, syncUrlState: unexpected, updateSearchScopeControl: unexpected,
    ...deps,
  };
  const { createVirtualViews } = await atlasModule('virtual-views', inputs, ['./pending-search.js', './view-work.js']);
  return createVirtualViews({ sources: { reconcileCommunityView: view => view }, ...inputs });
}

export async function bookNavigationFixture(deps) {
  const unexpected = () => { throw new Error('未预期的换书操作'); };
  const inputs = {
    $: unexpected, beginSiteViewTiming: unexpected, setLoading: unexpected, showSkeleton: unexpected,
    hideSkeleton: unexpected, replaceSkeleton: unexpected, toast: unexpected, viewNavigation: null,
    isCodexLocked: unexpected, firstUnlockedCodex: unexpected, showNsfwLockedHint: unexpected,
    findCodexMeta: unexpected, COMMUNITY_CODEX_ID: 'community', parseSearchQuery: unexpected,
    accessibleEntries: unexpected, setBrowsePath: unexpected, setReturnPath: unexpected, replaceBrowseBook: unexpected,
    syncViewIdentity: unexpected, syncUrlState: unexpected,
    searchFilterValues: unexpected, fetchCodexToShow: unexpected, invalidateOrganizeRequest: unexpected,
    refreshOpenOrganize: unexpected, FAVORITES_CODEX_ID: 'favorites', SITE_SEARCH_CODEX_ID: 'site-search',
    hasActiveSearchRoute: unexpected, codexPickerTitle: unexpected, commitCodexView: unexpected,
    runCodexViewTransition: unexpected, tryDeferredCommunityDetail: unexpected, setOnlyFavControl: unexpected,
    invalidateAccessViewMemo: unexpected, updateCodexPickerState: unexpected, renderTree: unexpected,
    renderCodexHeader: unexpected, renderBannerIdentity: unexpected, renderArtistProfile: unexpected,
    canAnimateSwitch: unexpected, beginCodexSwitch: unexpected, cancelCodexSwitch: unexpected,
    showBookPending: unexpected, suppressBrowseStateSave: unexpected,
    prepareIntroHeader: unexpected, yieldToInput: unexpected,
    ...deps,
  };
  const { createBookNavigation } = await atlasModule('book-navigation', inputs);
  return createBookNavigation(inputs);
}

export async function searchControllerFixture(deps) {
  const unexpected = () => { throw new Error('未预期的搜索操作'); };
  const { createSearchState } = await import('../site/assets/app/search-state.js');
  const inputs = {
    ...createSearchState(deps.state), $: unexpected, recordSiteEvent: unexpected,
    beginSiteSearchObservation: unexpected, cancelSiteSearchObservation: unexpected,
    showSkeleton: unexpected, replaceSkeleton: unexpected, viewNavigation: null,
    notifyCodexDataStatus: unexpected, prepareSearchZh: unexpected, prepareSearchDirectories: unexpected,
    renderSearchStatus: unexpected, startSiteSearchFeed: unexpected, captureMasonryAnchor: unexpected,
    restoreMasonryAnchor: unexpected, syncUrlState: unexpected, installRefreshedCodex: unexpected,
    prepareAccessView: unexpected, refreshSearchNavigation: unexpected, prepareBlocking: unexpected,
    ...deps,
  };
  const { createSearchController } = await atlasModule('search-controller', inputs, ['./view-work.js', './search.js']);
  return createSearchController(inputs);
}

export async function resultFixture(deps) {
  const { createSearchState } = await import('../site/assets/app/search-state.js');
  const { createBrowseState } = await import('../site/assets/app/browse-state.js');
  const { calculateViewResults } = await import('../site/assets/app/view-results.js');
  const { prepareSearchZh } = await import('../site/assets/app/search-zh.js');
  const { state } = deps;
  const inputs = {
    ...createSearchState(state), ...createBrowseState(state), prepareSearchZh, calculateViewResults,
    $: () => null, cancelSiteSearchObservation() {}, viewNavigation: { seq: 1 },
    isCodexLocked: () => false, hurryHead() {}, listSearchDirectories: () => [], virtualView: () => state.siteSearchView || state.favoritesView,
    accessibleEntries: () => state.codex.entries, inSingleSection: () => false, styleActive: () => false,
    isContentBlocked: () => false, isCardBlocked: deps.isContentBlocked || (() => false), favoriteSelection: () => ({ scope: list => list, order: list => list }),
    communitySelection: () => { throw new Error('未预期的绘集入口'); }, renderCommunityHub() {},
    captureMasonryAnchor: () => null, restoreMasonryAnchor() {}, updateResultBar() {}, syncFavoritesView() {},
    renderFavoritesRail() {}, renderFavoritesHeader() {}, refreshFavoriteBadges() {},
    renderList(_options, rendered) { rendered(); }, updateBlockingSummary() {}, renderSearchExperience() {},
    ...deps,
  };
  if (deps.renderSearchStatus) {
    const presenter = await atlasModule('search-presenter', {
      ...inputs, findCodexMeta: () => null, COMMUNITY_CODEX_ID: 'community', renderSearchFilters() {},
      renderRelatedDirectories() {},
    }, ['./search.js']);
    inputs.renderSearchExperience = presenter.renderSearchExperience;
  }
  return (await atlasModule('search-results', inputs, ['./pending-search.js'])).applyFilter;
}

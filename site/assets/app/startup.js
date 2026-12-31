import { t as uiText } from './ui-language.js';
import { state, ADULT_CONFIRMATION_STORAGE_KEY, NSFW_STORAGE_KEY, R18G_STORAGE_KEY, DENSITY_STORAGE_KEY, SEARCH_SCOPE_STORAGE_KEY, PAGE_GLOW_STORAGE_KEY } from './state.js';
import { $, esc, updateSearchClear } from './utils.js';
import { setupSiteAnalytics, beginSiteViewTiming } from './site-analytics.js';
import { bindCardActivity } from './card-activity.js';
import { setLoading, showSkeleton, hideSkeleton } from './feedback.js';
import { viewNavigation } from './view-navigation.js';
import { isCodexLocked, showNsfwLockedHint } from './access.js';
import { activateUi } from './ui-language.js';
import { hurryHead } from './codex-head.js';
import { loadBootstrapData, loadAboutData, findCodexMeta } from './data.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { prepareCommunityHub } from './community-hub.js';
import { compileSearchState, hasActiveSearchState, searchFilterValues, setSearchScope } from './search-state.js';
import { primeResourceHints, isLocalOrigin } from './media.js';
import { syncFavoriteKeys } from './favorites.js';
import { ensureLibrary, setupLibraryStore } from './favorites-library-store.js';
import { setupFavoritesView } from './favorites-view.js';
import { FAVORITES_CODEX_ID } from './fav-codex.js';
import { captureAtlasRoute, configureAtlasHistory, hasActiveSearchRoute, initializeAtlasHistory, readUrlState } from './router.js';
import { codexPickerTitle } from './view-render.js';
import { setupCodexPicker, setupAbout, setupTreeSpy } from './codex-ui.js';
import { supportsArtistStyles } from './artist-style.js';
import { cardEntries } from './entry-links.js';
import { bindArtistStyleUi } from './artist-style-ui.js';
import { bindUI, applyDensity, setUiActions } from './ui.js';
import { readPreference, writePreference } from './preferences-storage.js';
import { maybeShowOnboarding } from './onboarding.js';
import { startIntro, beginIntroReveal, markIntroDataReady, introSettled, setIntroFeatured } from './intro.js';
import { setupPageGlow } from './page-glow.js';
import { setupCardDepth } from './card-depth.js';
import { isFeaturedEntry, featuredArtistName } from './featured.js';
import { pickInitialCodex, requestedCodexFromLocation } from './initial-codex.js';
import { isDefaultResumeRoute, setupResumePrompt } from './resume-prompt.js';
import { persistedHistoryState } from './browser-history.js';
import { setupTagRelay, refreshRelayAccess } from './tag-relay.js';
import { loadContentBlocking } from './content-blocking.js';
import { setupContentBlocking } from './content-blocking-ui.js';
import { restoreStoredHistory } from './history.js';

// 书目和媒体地址必须来自同一版本。未就绪时不能让点击无声消失，也不能拿空地址拼图。
async function readInitialData() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException(uiText('读取法典目录超时'), 'TimeoutError')), 30000);
  try {
    return await loadBootstrapData(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

/* 入站时账号模块可能要展开合订本。这边说能不能展开，那边收场后再提示「继续上次」。
   没登录过的浏览器没有东西要等，立刻放行。 */
function createEntryGate() {
  let allow, release;
  const allowed = new Promise(resolve => { allow = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  if (document.body.classList.contains('local-edition') || !readPreference('fadian-account-hint')) release();
  return { allowed, allow, released, release };
}

function readStartupAccess() {
  state.allowNsfw = readPreference(NSFW_STORAGE_KEY) === '1';
  state.allowR18g = state.allowNsfw && readPreference(R18G_STORAGE_KEY) === '1';
  document.body.classList.toggle('nsfw-unlocked', state.allowNsfw);
  document.body.classList.toggle('r18g-unlocked', state.allowR18g);
  loadContentBlocking({ skipUnchanged: true });
}

export async function startAtlas({
  loadCodex, openFavoritesView, applyFilter, applyInteractiveSearch, bindFavoritesBackup, setupCommunityIntegration,
  refreshArtistDirectory,
}) {
  const boot = globalThis.__atlasBoot;
  if (boot) {
    boot.mainReady = true;
    boot.resumePrewarm?.();
  }
  let controlsReady = false;
  function announceControlsReady() {
    if (controlsReady) return;
    controlsReady = true;
    document.dispatchEvent(new Event('atlas:controls-ready'));
  }
  setupSiteAnalytics(() => state.density === 'compact' && state.colN === 3 && window.innerWidth <= 768, bindCardActivity);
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
    restoreStoredHistory();
    readStartupAccess();
    // 旧主站 key=1 已代表用户完成过成人确认；单向迁移确认事实，
    // 使其不再依附于之后可随时关闭的主站展示偏好。
    if (state.allowNsfw) writePreference(ADULT_CONFIRMATION_STORAGE_KEY, '1', { announce: false });
    // 分级偏好已就绪。先发起目录读取，中转站即使在等另一页的写锁也不能挡住首书。
    state.catalogPending = true;
    const initialData = readInitialData();
    if (requestedCodexFromLocation() === COMMUNITY_CODEX_ID) prepareCommunityHub();
    const finishRelay = setupTagRelay();
    applyDensity(readPreference(DENSITY_STORAGE_KEY), { render: false, persist: false });
    setSearchScope(readPreference(SEARCH_SCOPE_STORAGE_KEY));
    const { codexes, media } = await initialData;
    // 目录和收藏库都可能等很久，事件监听尚未装好。每个异步边界后先核对最新分级和屏蔽。
    readStartupAccess();
    state.codexes = codexes;
    state.media = { ...state.media, ...media };
    // 仅在偏好为韩语、脚本比冷词表更早就绪时，和收藏初始化共用最多 120 ms 的缓冲。
    // 已就绪、明确失败和中文路径都不需要等满时间。目录和首书预热不依赖翻译。
    const ui = globalThis.__atlasUi;
    const pending = ui?.requested && !ui.base &&
      Promise.race([ui.requested, new Promise(done => setTimeout(done, 120))]);
    await ensureLibrary();
    if (pending) await pending;
    readStartupAccess();
    activateUi();
    finishRelay?.();
    syncFavoriteKeys();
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
    if (aboutIntro) aboutIntro.textContent = uiText('正在读取关于资料…');
    void loadAboutData().then(about => {
      state.about = about;
      setupAbout();
    });
    setupTreeSpy();
    const takeEarlySearch = bindUI();
    announceControlsReady();
    setupCommunityIntegration();
    bindArtistStyleUi();
    watchEditMode(refreshArtistDirectory, applyFilter);
    setupContentBlocking();
    setupFavoritesView();
    bindFavoritesBackup();
    const entry = createEntryGate();
    loadAccountUi(entry);
    await openFirstView({ entry, codexes, takeEarlySearch, loadCodex, openFavoritesView, applyInteractiveSearch, bootTiming, initSkeletonToken });
    entry.allow(false);   // 前面已经放行时不起作用
    // 本地编辑器的能力探测与是否已有法典无关：空仓库也必须能创建第一本。
    maybeLoadEditMode(loadCodex, applyFilter);
  } catch (ex) {
    activateUi();
    bootTiming?.(ex?.name === 'TimeoutError' ? 'timeout' : 'failed');
    console.error(ex);
    announceControlsReady();
    markIntroDataReady();
    hideSkeleton(initSkeletonToken);
    setLoading(ex?.name === 'TimeoutError' ? (uiText('读取目录超时') + ' ') : (uiText('加载失败') + ' '));
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'bar-btn';
    retry.textContent = uiText('重新加载');
    retry.onclick = () => location.reload();
    $('#loading')?.append(retry);
  }
}

/* 账号与收藏云同步的界面：不进首屏，初始化后动态加载；本地版没有后端，不加载。
   账号功能没开（接口 503）时它自己隐藏全部入口。 */
function loadAccountUi(entry) {
  if (document.body.classList.contains('local-edition')) return;
  import('./account-ui.js')
    .then(module => module.setupAccountUi({ getCodexes: () => state.codexes, entry }))
    .catch(error => { entry.release(); console.warn('[account] 账号界面没能加载', error); });
}

async function openFirstView({
  entry, codexes, takeEarlySearch, loadCodex, openFavoritesView, applyInteractiveSearch, bootTiming, initSkeletonToken,
}) {
  const saved = persistedHistoryState();
  const route = readUrlState({ restore: saved?.route });
  const wantsFavorites = route.favorites || route.codex === FAVORITES_CODEX_ID;
  const wantsSiteSearch = !wantsFavorites && route.scope === 'site' && hasActiveSearchRoute(route);
  // 深链打开虚拟视图时，底书还不是用户要看的列表。
  if (wantsFavorites || wantsSiteSearch) bootTiming?.('cancel');
  const initialMeta = findCodexMeta(route.codex);
  // 规则与首屏数据预热共用（initial-codex.js），两边必须选中同一本，否则预热白下一本书。
  const initialId = pickInitialCodex({
    codexes,
    requested: route.codex,
    isLocked: isCodexLocked,
  })?.id;
  if (initialMeta && isCodexLocked(initialMeta)) showNsfwLockedHint();
  if (codexes.length) {
    hideSkeleton(initSkeletonToken);
    /* ⚠ 必须在首次渲染之前：开场靠 html.intro-run 给**新插入**的横幅/胶囊/卡片换一套入场动画，
       节点建好之后再打标就赶不上了 */
    beginIntroReveal(initialId);
    const initialUrlState = wantsFavorites ? null
      : (wantsSiteSearch ? { ...route, q: '', searchFilters: [], entry: '', imageIndex: 0 } : route);
    // 刷新后需要原来的完整列表才能恢复深处的位置，首批高度可能还不到一屏。
    const restorePosition = (saved?.scrollY || 0) > 0;
    // 中途打开收藏又取消也走同一个首书入口。只有实际提交书时才领走用户的输入。
    const openInitial = async (resuming = false) => {
      const initialSeq = viewNavigation.seq + 1;
      let initialDetail, earlySearch;
      const initialOptions = {
        intro: !resuming && !wantsFavorites && !wantsSiteSearch && !restorePosition,
        historyMode: resuming ? 'replace' : 'none', saveBrowse: false,
        onViewRendered: rendered => {
          if (rendered?.entry) initialDetail = {
            seq: viewNavigation.seq, entry: rendered.entry, entrySource: rendered.entrySource, imageIndex: rendered.imageIndex || 0,
          };
        },
      };
      await loadCodex(initialId, { ...initialOptions, urlState: initialUrlState,
        viewTiming: !resuming && !wantsFavorites && !wantsSiteSearch ? bootTiming : null,
        waitForWhole: restorePosition && !wantsFavorites && !wantsSiteSearch,
        activate: () => {
          earlySearch = takeEarlySearch?.();
          if (earlySearch) return { urlState: null, keepSearchInput: true };
        },
      });
      if (viewNavigation.seq !== initialSeq) {
        // 顶栏在首书到达前就能改选。让新请求先决定页面，若取消或失败才接回原链接。
        while (!state.codex && viewNavigation.pending) await viewNavigation.pending.settled;
        if (!state.codex) return openInitial(resuming);
        return { earlySearch: takeEarlySearch?.() };
      }
      if (earlySearch) {
        if (resuming) await earlySearch();
        return { earlySearch };
      }
      // 首书读失败时虚拟视图可以独立重试底书。
      if (!state.codex) takeEarlySearch?.();
      if (wantsFavorites && !resuming) {
        await openFavoritesView({ ...initialOptions, urlState: route, browseCodexId: initialId, waitForSources: restorePosition });
      } else if (wantsSiteSearch) {
        const plan = compileSearchState(route.q, searchFilterValues(route));
        setSearchScope('site');
        $('#search').value = state.query;
        updateSearchClear();
        await applyInteractiveSearch({
          ...initialOptions, urlState: route, browseCodexId: initialId,
          searchReturnPath: route.searchReturnPath || [],
          waitForSources: Boolean(restorePosition || route.entry || route.pathCode || route.path.length
            || plan.filters.some(filter => filter.field === 'directory')),
        });
      }
      return { initialDetail };
    };
    const { initialDetail, earlySearch } = await openInitial();
    // 首次准备期间由上面的等待负责恢复，避免取消收藏时重复发起一轮。
    setUiActions({ resumeInitialView: () => openInitial(true) });
    /* 首屏真把今日画师放在第一格才让开场的名字行定住；被屏蔽、深链进别处等情况一律让它淡出 */
    setIntroFeatured(isFeaturedEntry(state.list[0], state.codex) ? featuredArtistName(state.list[0]) : null);
    markIntroDataReady();
    // 只有真实提交了这条深链才把详情记入首条历史。途中改词、换书或取消时以现状为准。
    const landedRoute = initialDetail?.seq === viewNavigation.seq && !state.lightbox?.entry
      ? { ...captureAtlasRoute(initialDetail.entry, initialDetail.entrySource), imageIndex: initialDetail.imageIndex }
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
      entry.allow(!onboardingShown && isDefaultResumeRoute(route));
      void entry.released.then(() => setupResumePrompt({ route, onboardingShown }));
    }
  } else {
    bootTiming?.('cancel');
    markIntroDataReady();
    hideSkeleton(initSkeletonToken);
    setLoading(uiText('还没有可显示的法典数据'));
    const codexBtnText = $('#codexBtnText');
    if (codexBtnText) codexBtnText.textContent = uiText('暂无法典');
    initializeAtlasHistory(captureAtlasRoute(''));
  }
}

/* 本地编辑模式探测：只在本机 origin 下、且 /__edit__/ping 有响应（= edit_server 在服务本页）
   才动态加载编辑模块；线上与普通预览该路径 404，编辑代码零加载。失败一律静默。 */
function maybeLoadEditMode(loadCodex, applyFilter) {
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
      const mod = await import('./edit.js');
      mod.initEditMode(info, { loadCodex, applyFilter, refreshRelayAccess, captureRoute: captureAtlasRoute });
    } catch { /* 无编辑服务 = 能力不存在 */ }
  });
}

/* 本地编辑模式开关时，v5 画师词典要在画风目录与真实来源目录之间切换（artist-style.js 的 styleActive）。
   edit.js 只切 body.edit-mode，不重画目录；不重画的话，编辑器的「新建分类」会挂到画风目录行上写进数据。
   当前目录属于另一套时退回「单画师词典」。
   附属词条平时收在母条的卡里，编辑时要各自成卡（entry-links.js），卡数变了就重排。 */
function watchEditMode(refreshArtistDirectory, applyFilter) {
  let editing = document.body.classList.contains('edit-mode');
  new MutationObserver(() => {
    const now = document.body.classList.contains('edit-mode');
    if (now === editing) return;
    editing = now;
    if (now) hurryHead();
    if (supportsArtistStyles(state.codex) && !state.favoritesView && !state.siteSearchView) refreshArtistDirectory();
    else if (cardEntries(state.list).length !== state.placements.length) applyFilter({ preserveAnchor: true });
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

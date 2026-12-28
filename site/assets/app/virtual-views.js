import { t as uiText, loadUiGroup } from './ui-language.js';
import { state } from './state.js';
import { $ } from './utils.js';
import { viewNavigation } from './view-navigation.js';
import { enterView, prepareViewBaseCodex } from './view-state.js';
import { setBrowsePath } from './browse-state.js';
import { pendingSearchFor } from './pending-search.js';
import { installRefreshedCodex, syncCommunityBrowseCodex } from './view-refresh.js';
import { setOnlyFavControl, syncViewIdentity, runCodexViewTransition, commitCodexView } from './view-render.js';
import { setLoading, showSkeleton, hideSkeleton } from './feedback.js';
import { beginSiteViewTiming, cancelSiteSearchObservation, recordSiteEvent } from './site-analytics.js';
import { firstUnlockedCodex, isCodexLocked } from './access.js';
import { yieldToInput } from './view-work.js';
import { prepareBlocking } from './content-blocking.js';
import { notifyCodexDataStatus } from './data.js';
import { cancelCodexSwitch, showBookPending } from './codex-switch.js';
import { prepareAccessView } from './access-view.js';
import { renderTree, renderCodexHeader } from './codex-ui.js';
import { captureMasonryAnchor, restoreMasonryAnchor } from './masonry.js';
import { isFav } from './favorites.js';
import { closeLightbox } from './lightbox.js';
import { prepareFavoritesIndex, syncFavoritesView, invalidateOrganizeRequest, restoreFavoritesRoute } from './favorites-view.js';
import { buildFavoritesCodex, emptyFavoritesCodex, FAVORITES_CODEX_ID, reuseMountedFavorites, syncFavoriteSourceStatus } from './fav-codex.js';
import { buildSiteSearchCodex, SITE_SEARCH_CODEX_ID } from './site-search.js';
import { parseSearchQuery } from './search.js';
import { hasActiveSearchRoute, shouldSearchSite, searchFilterValues } from './search-state.js';
import { prepareSearchZh } from './search-zh.js';
import { syncUrlState } from './router.js';
import { updateSearchScopeControl } from './ui.js';

const siteSearchStillWanted = options => hasActiveSearchRoute(options.urlState) || shouldSearchSite();

export function createVirtualViews({
  sources, loadCodex, renderCodexView, syncCommunityActions, applyFilter, prepareFilter, cancelInteractiveSearch,
}) {
  const { reconcileCommunityView } = sources;
  let favoritesLoad = null;
  let rebuildingFavoriteKeys = null;
  // 等待打开收藏的导航由 viewNavigation 管，已上屏列表的补齐单独保留到新页提交。
  function stopFavoriteSources() {
    if (!favoritesLoad) return false;
    favoritesLoad.abort();
    favoritesLoad = null;
    rebuildingFavoriteKeys = null;
    return true;
  }

  function stopFavoritesLoad() {
    const request = viewNavigation.pending;
    const opening = request?.meta?.id === FAVORITES_CODEX_ID;
    if (opening) request.controller.abort();
    if (!stopFavoriteSources() && !opening) return false;
    setOnlyFavControl(state.favoritesView);
    return true;
  }

  // 同一批来源后到的部分只更新列表，不改动用户刚选的收藏夹、搜索框或返回栈。
  function updateFavoriteSources(codex, { deferBuffer = false } = {}) {
    const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
    const pendingSearch = pendingSearchFor(state.codex);
    const refreshDetail = installRefreshedCodex(reconcileCommunityView(codex));
    applyFilter({ transition: 'blocking', preserveAnchor: true, anchor, updatingSources: true, deferBuffer,
      onSearchSettled: pendingSearch });
    if (anchor) restoreMasonryAnchor(anchor);
    refreshDetail?.();
    if (!codex._favoritesPendingSources) notifyCodexDataStatus(state.codex);
  }

  async function openFavoritesView(options = {}) {
    void loadUiGroup('library');
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
    // 切入收藏前仍可取消。搜索首批和补书都保留到真正落地再关闭。
    cancelCodexSwitch();
    invalidateOrganizeRequest();
    const request = viewNavigation.begin({ id: FAVORITES_CODEX_ID }, options);
    const { seq, controller, signal, current } = request;
    const timing = beginSiteViewTiming(options.isCurrent || options.refreshAccess ? null : 'fav');
    const timeSnapshot = snapshot => timing?.(snapshot._favoritesPendingSources ? 'partial'
      : snapshot._favoritesFailedCount ? 'incomplete' : 'full', state.list.length > 0);
    if (timing) signal.addEventListener('abort', () => timing('cancel'), { once: true });
    // 首批可用前沿用原列表，用户仍可选书、取消或改搜其它内容。
    const dismiss = !options.isCurrent && !options.refreshAccess && state.codex
      ? showBookPending({ title: uiText('我的收藏') }, controller) : () => {};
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
        if (signal.aborted || (landed ? favoritesLoad !== controller : !current())) return;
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
        if (visible) await prepareBlocking(visible, codex, signal);
        if (!current()) return;
      }
      dismiss();
      const wasSwitching = Boolean(state.codex);
      // 其它来源与过渡动画都可能等待；直到真正落地才对齐最新社区审核快照。
      const render = () => renderCodexView(reconcileCommunityView(codex), seq, {
        options, parentScrollY, baseCodex,
        onEnter: () => {
          if (!options.refreshAccess) cancelInteractiveSearch();
          stopFavoriteSources();
          favoritesLoad = controller;
          landed = true;
          sources.markBuilt(builtKeys);
        },
      });
      await runCodexViewTransition(seq, () => current() && commitCodexView(seq, options, render),
        { wasSwitching, transition: options.transition, isCurrent: current });
      if (landed) {
        // 首批发布后与导航请求脱钩，退回或改选再由收藏视图停止剩余来源。
        request.finish();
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
        setLoading(uiText('加载失败，刷新页面重试'));
      }
    } finally {
      dismiss();
      request.finish();
      if (!landed) {
        controller.abort();
        if (seq === viewNavigation.seq) setOnlyFavControl(state.favoritesView);
      }
      hideSkeleton(seq);
    }
  }

  async function openSiteSearchView(options = {}) {
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
    if (!state.favoritesView) stopFavoritesLoad();
    cancelCodexSwitch();
    const searchReturnPath = Array.isArray(options.searchReturnPath)
      ? [...options.searchReturnPath]
      : (!state.siteSearchView ? state.activePath.slice() : state.searchReturnPath);

    invalidateOrganizeRequest();
    const request = viewNavigation.begin({ id: SITE_SEARCH_CODEX_ID }, options);
    const { seq, signal, current } = request;
    const route = options.urlState?.scope === 'site' ? options.urlState : null;
    const searchPlan = options.searchPlan || parseSearchQuery(route?.q ?? state.query, route ? searchFilterValues(route) : state.searchFilterValues);
    // 精确目录过滤要等实际来源可用后再验证。
    if (!searchPlan.filters.some(filter => filter.field === 'directory')) prepareSearchZh(searchPlan);
    // 已有列表在准备期间继续可用，失败或改选时不留白页。
    if (!options.isCurrent && !state.codex) {
      showSkeleton(seq);
      setLoading('');
    }
    try {
      const baseCodex = await prepareViewBaseCodex({ ...options, signal });
      if (!baseCodex || !current()) return;
      const codex = options.snapshot || await buildSiteSearchCodex({ signal });
      if (!options.snapshot && searchPlan.hasActiveSearch && current()) {
        const prepared = await prepareFilter(codex, true, signal, searchPlan);
        options = { ...options, prepared };
      }
      if (!current() || !siteSearchStillWanted(options)) return;
      syncCommunityBrowseCodex();
      const wasSwitching = Boolean(state.codex);
      const render = () => current() && siteSearchStillWanted(options) && renderCodexView(reconcileCommunityView(codex), seq, {
        options, parentScrollY, baseCodex, searchReturnPath,
        onEnter: () => { if (!options.snapshot && !options.refreshAccess) cancelInteractiveSearch(); },
      });
      await runCodexViewTransition(seq, () => commitCodexView(seq, options, render), {
        wasSwitching, transition: options.transition, isCurrent: current,
        waitForPanel: !options.snapshot || Boolean($('#searchFilterPanel')?.getClientRects().length),
      });
    } catch (ex) {
      if (current()) {
        console.error(ex);
        options.onSearchSettled?.({ failed: true, active: true, valid: true, scope: 'site' });
        recordSiteEvent('frontend_error', 'search_data');
        setLoading(uiText('全站搜索加载失败，刷新页面重试'));
      }
    } finally {
      request.finish();
      hideSkeleton(seq);
    }
  }

  function exitSiteSearchView(options = {}) {
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
    cancelInteractiveSearch();
    if (!state.siteSearchView) {
      applyFilter(options);
      return;
    }
    syncCommunityBrowseCodex();
    const codex = state.browseCodex;
    if (!codex || isCodexLocked(codex)) {
      const fallback = firstUnlockedCodex();
      if (fallback) return loadCodex(fallback.id, { ...options, historyMode: 'replace' });
      return;
    }
    enterView(codex, { returning: true });
    syncCommunityActions();
    syncViewIdentity();
    updateSearchScopeControl();
    renderTree();
    renderCodexHeader();
    applyFilter(options);
    syncUrlState({
      historyMode: options.historyMode || 'push',
      transition: options.transition || 'route',
      consumeLayer: Boolean(options.consumeLayer),
      parentScrollY,
      saveBrowse: options.saveBrowse !== false,
    });
  }

  /* 取消、撤销和远端恢复后从活法典重新合成，不能在旧 entries 上做破坏性过滤：
     已取消的项可能立刻被撤销补回。请求代次阻止过期结果覆盖已切换的视图。 */
  async function refreshFavoritesView(options = {}) {
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    if (!state.favoritesView || !state.codex) { applyFilter(options); return; }
    if (options.libraryChanged) {
      stopFavoritesLoad();
      sources.forgetFavoriteSources();
      if (state.lightbox?.entry) closeLightbox({ historyMode: 'none', immediate: true });
      restoreFavoritesRoute();
      installRefreshedCodex(emptyFavoritesCodex());
      applyFilter({ transition: 'none' });
      syncUrlState({ historyMode: 'replace', entry: '', saveBrowse: false });
      if (!state.favs.size) return;
    }
    /* 取消收藏、移出、撤销都不会引入合成时没有的条目：现有条目对象仍在 state.codex 里，
       只需重算列表，走「不想看」同一条原地移除/插回路径，后面的卡补上来、滚动位置不动。
       整份重建会换掉条目对象、清空瀑布流，页面高度瞬间塌陷，浏览器把滚动夹回顶部。
       只有真出现新收藏键（别页新增、导入）才重建。 */
    // 别页新增后立刻撤销时，如果正在补的来源仍包含所有当前键，就沿用这次读取。
    // 没有消费者的半份视图不能走快路，否则剩余条目将永远等不到。
    const covered = rebuildingFavoriteKeys || sources.builtKeys;
    if (!options.retrySources && (!state.codex._favoritesPendingSources || favoritesLoad)
        && [...state.favs].every(key => covered.has(key))) {
      syncFavoriteSourceStatus(state.codex);
      applyFilter({ ...options, transition: 'blocking' });
      return;
    }
    const builtKeys = new Set(state.favs);
    stopFavoriteSources();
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
    sources.markBuilt(builtKeys);
    if (options.retrySources) {
      updateFavoriteSources(c);
      return;
    }
    const refreshDetail = installRefreshedCodex(reconcileCommunityView(c));
    setBrowsePath();
    syncFavoritesView();
    applyFilter(options);
    refreshDetail?.();
  }

  return {
    openFavoritesView, stopFavoritesLoad, updateFavoriteSources, refreshFavoritesView,
    openSiteSearchView, exitSiteSearchView,
  };
}

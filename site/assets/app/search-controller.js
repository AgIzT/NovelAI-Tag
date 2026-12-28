import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { $ } from './utils.js';
import { recordSiteEvent, beginSiteSearchObservation, cancelSiteSearchObservation } from './site-analytics.js';
import { showSkeleton, replaceSkeleton } from './feedback.js';
import { viewNavigation } from './view-navigation.js';
import { waitForConsumer } from './view-work.js';
import { notifyCodexDataStatus } from './data.js';
import { parseSearchQuery, prepareSearchMatches } from './search.js';
import { currentSearchScope, requestedSearch, commitPreparedSearch, discardPreparedSearch, shouldSearchSite } from './search-state.js';
import { prepareSearchZh } from './search-zh.js';
import { prepareSearchDirectories } from './search-directories.js';
import { renderSearchStatus } from './search-ui.js';
import { startSiteSearchFeed } from './site-search.js';
import { captureMasonryAnchor, restoreMasonryAnchor } from './masonry.js';
import { syncUrlState } from './router.js';
import { installRefreshedCodex } from './view-refresh.js';
import { prepareAccessView } from './access-view.js';
import { refreshSearchNavigation } from './codex-ui.js';
import { prepareBlocking } from './content-blocking.js';

export async function prepareFilter(codex, site, signal, plan = parseSearchQuery(state.query, state.searchFilterValues), inputAt) {
  if (!plan.hasActiveSearch) return;
  const directory = plan.filters.find(filter => filter.field === 'directory');
  if (!directory) prepareSearchZh(plan);
  const visible = await prepareAccessView(codex, signal);
  if (!visible) return;
  const nodes = await prepareSearchDirectories(codex, site || codex.view === 'favorites', visible, signal);
  if (directory && !nodes.some(node => node.codexId === directory.codexId && node.pathCode === directory.pathCode)) return;
  const zh = prepareSearchZh(plan, { inputAt });
  if (zh?.translated.size) plan = { ...plan, translatedTerms: zh.translated };
  const prepared = await prepareSearchMatches(visible, plan, codex, signal);
  await prepareBlocking(prepared?.(visible, plan)?.list, codex, signal);
  return prepared;
}

export function createSearchController({
  applyFilter, stopFavoritesLoad, openSiteSearchView, exitSiteSearchView, reconcileCommunityView,
}) {
  let searchFeed = null;
  let searchTask = null;
  let restoringTask = null;

  function cancelInteractiveSearch(keepSources = false, { restartSearch = false } = {}) {
    // 权限改变会让旧来源立即失效。首批尚未提交时，原调用者要等新来源，保留搜索会话和首次历史。
    if (restartSearch && searchTask?.canRestart?.() && !searchTask.refresh) {
      searchTask.restart = true;
      searchTask.controller.abort();
      searchFeed?.stop();
      searchFeed = null;
      // 只有即将进入的全站结果会重读全部来源。收藏内的本地查询仍需让收藏页补齐新授权的书。
      return searchTask.site;
    }
    // 输入和组合输入先于防抖提交；不完整的语法也属于用户的新选择。
    discardPreparedSearch();
    if (keepSources && state.codex) viewNavigation.stay();
    stopSearchTask(keepSources);
  }

  function stopSearchTask(keepSources) {
    searchTask?.controller.abort();
    searchTask = null;
    if (!keepSources) {
      searchFeed?.stop();
      searchFeed = null;
    }
  }

  async function applyObservedSearch(options = {}) {
    const onSearchSettled = beginSiteSearchObservation(options.startedAt, options.clearTiming, options.timingScope);
    return applySearch({ ...options, onSearchSettled });
  }

  async function applySearch(options = {}) {
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    if (options.interactive) return applyInteractiveSearch(options);
    const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
    const site = shouldSearchSite();
    if (site && (!state.siteSearchView || state.codex?._siteSearchComplete === false)) return openSiteSearchView(options);
    if (!site && state.siteSearchView) return exitSiteSearchView(options);
    applyFilter(options);
    syncUrlState({ historyMode: options.historyMode || 'replace', transition: options.transition, sessionId: options.sessionId, parentScrollY, saveBrowse: options.saveBrowse !== false });
  }

  // 首批走原有搜索历史入口。后来的书只刷新当前结果，不覆盖输入、不回顶、不再写历史。
  async function applyInteractiveSearch(options, retrySeq) {
    if (retrySeq === undefined) {
      if (state.codex) viewNavigation.stay();
      if (!state.favoritesView) stopFavoritesLoad();
    }
    // 从收藏主动切全站时，首批结果到达前收藏墙仍然可用。普通输入沿用当前范围。
    const requestedScope = currentSearchScope();
    const site = shouldSearchSite();
    const needsSources = site && (retrySeq !== undefined || !state.siteSearchView || !state.codex?._siteSearchComplete);
    const reuse = needsSources && searchFeed?.current()
      && (!searchFeed.latest || searchFeed.latest._siteSearchPendingSources || searchFeed.latest._siteSearchComplete);
    stopSearchTask(reuse);
    const startedAtSeq = retrySeq ?? viewNavigation.seq;
    // 本书和已齐的全站也可能要异步计算。旧搜索（包括权限重试）不能取消此后点选的书或收藏。
    const newerSelection = () => {
      const request = viewNavigation.pending;
      return request?.seq > startedAtSeq && !request.refreshAccess;
    };
    const task = { controller: new AbortController(), site, refresh: null };
    searchTask = task;
    const { signal } = task.controller;
    let feed;
    const { query, searchFilterValues } = requestedSearch();
    const filters = JSON.stringify(searchFilterValues);
    const waitingMessage = uiText('正在加载完整搜索结果…');
    const sameSearch = () => requestedSearch().query === query && $('#search')?.value === query
      && JSON.stringify(requestedSearch().searchFilterValues) === filters && currentSearchScope() === requestedScope;
    task.canRestart = sameSearch;
    const current = () => !signal.aborted && sameSearch() && (!feed || feed.current());
    const failure = error => {
      if (!current() || error?.name === 'AbortError') return;
      options.onSearchSettled?.({ failed: true, active: true, valid: true, scope: options.timingScope });
      console.error(error);
      recordSiteEvent('frontend_error', 'search_data');
      renderSearchStatus({ kind: 'error', message: uiText('搜索加载失败，请重试。'),
        actions: [{ id: 'reload-site-search', label: uiText('重新加载') }] });
    };
    try {
      const plan = parseSearchQuery(query, searchFilterValues);
      const directory = plan.filters.some(filter => filter.field === 'directory');
      // 同一次输入的所有批次共用时间戳，迟到的目录也不能被当作用户又搜了一次。
      const inputAt = Date.now();
      const translation = !directory && prepareSearchZh(plan, { inputAt });
      if (!needsSources) {
        const codex = !site && state.siteSearchView ? state.browseCodex : state.codex;
        const prepared = plan.hasActiveSearch ? await prepareFilter(codex, site, signal, plan, inputAt) : null;
        while (current() && newerSelection()) await waitForConsumer(viewNavigation.pending.settled, null, signal);
        if (current()) {
          commitPreparedSearch();
          await applySearch({ ...options, interactive: false, prepared });
        }
        return;
      }
      searchFeed ??= startSiteSearchFeed(() => searchTask?.refresh?.(), {
        waitForSource: state.favoritesView,
        preferCached: !options.waitForSources && !directory,
        translation: translation?.pending,
      });
      feed = searchFeed;
      // 定位到指定词条、目录或原滚动位置前不能显示底书卡片。保留底书节点，取消后可立即恢复。
      if (options.waitForSources) {
        restoringTask = task;
        $('#main').classList.add('is-restoring-search');
        showSkeleton(task, { delay: 0, minVisible: 0 });
        renderSearchStatus({ kind: 'info', pending: true, message: waitingMessage,
          actions: [{ id: 'clear-all', label: uiText('清空搜索') }] });
      }
      // 改词可复用同一批下载，但旧深链不再等最后一本，也不应拖住首条历史和引导。
      let snapshot = options.waitForSources
        ? await waitForConsumer(feed.complete, null, signal)
        : feed.latest || await waitForConsumer(feed.ready, null, signal);
      if (!snapshot || !current()) return;
      const codex = reconcileCommunityView(snapshot);
      const prepared = await prepareFilter(codex, true, signal, plan, inputAt);
      feed.release?.();
      // 点选新书或收藏会暂缓首批提交。等面板退出时也可能发生改选。
      // 新选择落地会取消任务；改选撤销时沿用已准备的结果，不再重新下载或匹配。
      while (current()) {
        if (newerSelection()) {
          await waitForConsumer(viewNavigation.pending.settled, null, signal);
          continue;
        }
        if (!state.siteSearchView) {
          const attempt = viewNavigation.seq + 1;
          await openSiteSearchView({ ...options, snapshot: codex, searchPlan: plan, prepared, signal, isCurrent: current });
          if (!state.siteSearchView && viewNavigation.seq > attempt) continue;
          break;
        }
        commitPreparedSearch();
        let refreshDetail;
        if (state.codex !== codex) {
          refreshDetail = installRefreshedCodex(reconcileCommunityView(codex));
          refreshSearchNavigation();
        }
        applyFilter({ ...options, prepared });
        refreshDetail?.();
        syncUrlState({ historyMode: options.historyMode || 'replace', transition: options.transition,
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
            const prepared = await prepareFilter(next, true, signal, undefined, inputAt);
            if (!current() || !state.siteSearchView) return;
            // 分批计算时又到了一册，只提交最新数据。
            if (snapshot !== feed.latest) continue;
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
      if (restoringTask === task) {
        restoringTask = null;
        $('#main').classList.remove('is-restoring-search');
        // 新视图接手骨架或写入错误提示后，不再清掉它的反馈。
        replaceSkeleton(task, () => {
          if ($('#searchStatusLive')?.textContent === waitingMessage) renderSearchStatus(null);
        });
      }
      if (searchTask === task && !task.refresh) {
        searchTask = null;
        if (task.restart && sameSearch()) return applyInteractiveSearch(options, startedAtSeq);
      }
    }
  }

  return { applySearch, applyObservedSearch, applyInteractiveSearch, cancelInteractiveSearch };
}

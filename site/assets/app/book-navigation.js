import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { $ } from './utils.js';
import { cancelSiteSearchObservation, beginSiteViewTiming } from './site-analytics.js';
import { setLoading, showSkeleton, hideSkeleton, replaceSkeleton, toast } from './feedback.js';
import { viewNavigation } from './view-navigation.js';
import { yieldToInput } from './view-work.js';
import { isCodexLocked, firstUnlockedCodex, showNsfwLockedHint } from './access.js';
import { findCodexMeta } from './data.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { parseSearchQuery } from './search.js';
import { searchFilterValues } from './search-state.js';
import { fetchCodexToShow } from './book-loading.js';
import { invalidateOrganizeRequest, refreshOpenOrganize } from './favorites-view.js';
import { FAVORITES_CODEX_ID } from './fav-codex.js';
import { SITE_SEARCH_CODEX_ID } from './site-search.js';
import { hasActiveSearchRoute, syncUrlState } from './router.js';
import { setBrowsePath, setReturnPath } from './browse-state.js';
import { replaceBrowseBook } from './view-state.js';
import { codexPickerTitle, commitCodexView, runCodexViewTransition, tryDeferredCommunityDetail, setOnlyFavControl, syncViewIdentity } from './view-render.js';
import { accessibleEntries, invalidateAccessViewMemo } from './access-view.js';
import { updateCodexPickerState, renderTree, prepareIntroHeader, renderCodexHeader, renderBannerIdentity } from './codex-ui.js';
import { renderArtistProfile } from './artist-style-ui.js';
import { canAnimateSwitch, beginCodexSwitch, cancelCodexSwitch, showBookPending } from './codex-switch.js';
import { suppressBrowseStateSave } from './history.js';

/* 侧栏标题与顶栏按钮：接力时用 meta 先换，加载失败时换回仍在显示的那本 */
function showCodexIdentity(c) {
  $('#codexTitle').textContent = c.title;
  const codexBtnText = $('#codexBtnText');
  if (codexBtnText) codexBtnText.textContent = codexPickerTitle(findCodexMeta(c.id)) || c.title;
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
    if (codexSelect && state.browseCodex) codexSelect.value = state.browseCodex.id;
    updateCodexPickerState();
  };
}

/* 换书接力：数据、画风和目录已备好，飞行 → 回顶换身份 → 显影。只有身份交接时锁住旧书。 */
async function switchCodexAnimated(meta, codex, origin, sampled, isCurrent, render) {
  const sw = beginCodexSwitch({
    origin,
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
  await sw.land(() => render(true), codex);
}

export function createBookNavigation({
  openFavoritesView, openSiteSearchView, stopFavoritesLoad, renderCodexView, syncCommunityActions,
  applyFilter, prepareFilter, cancelInteractiveSearch,
}) {
  async function loadCodex(id, options = {}) {
    if (!options.onSearchSettled) cancelSiteSearchObservation();
    const parentScrollY = options.parentScrollY ?? Math.max(0, window.scrollY || 0);
    if (options.signal?.aborted || options.isCurrent?.() === false) return;
    if (id === FAVORITES_CODEX_ID) return openFavoritesView(options);
    if (id === SITE_SEARCH_CODEX_ID) return openSiteSearchView(options);
    const meta = findCodexMeta(id) || { id };
    if (isCodexLocked(meta)) {
      showNsfwLockedHint();
      const fallback = firstUnlockedCodex();
      if (fallback && fallback.id !== meta.id) {
        return loadCodex(fallback.id, { ...options, urlState: null, historyMode: 'replace' });
      }
      setLoading(uiText('在设置中开启「显示 NSFW 内容」后可查看这本法典'));
      return;
    }
    invalidateOrganizeRequest();
    if (!state.favoritesView) stopFavoritesLoad();
    // 旧虚拟视图可能仍在等待来源。动画路径不会创建新的骨架，切走时必须主动交还位置。
    void replaceSkeleton(viewNavigation.seq, () => {});
    cancelCodexSwitch();
    const request = viewNavigation.begin(meta, options);
    const { seq, controller } = request;
    const wasSwitching = Boolean(state.codex);
    const interactive = wasSwitching && !options.isCurrent && options.transition !== 'none';
    const timing = options.viewTiming || beginSiteViewTiming(options.userSwitch ? 'switch' : null);
    let rendered = false;
    if (timing) options = { ...options, viewTiming: timing };
    const dismiss = interactive ? showBookPending(meta, controller) : () => {};
    const timeout = setTimeout(() => controller.abort(new DOMException(uiText('读取法典超时'), 'TimeoutError')), 45000);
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
      const current = () => request.current() && !isCodexLocked(meta) && !isCodexLocked(codex);
      if (!current()) return;
      // 合拢的开场下先排书头。跳过时仍有骨架，改选、组字和输入沿用首书未到时的处理。
      if (options.intro && !state.codex && codex._head) {
        const takeIntroHeader = prepareIntroHeader(codex, controller.signal);
        if (takeIntroHeader) {
          showSkeleton(seq, { delay: 0, minVisible: 0 });
          await yieldToInput(controller.signal);
          if (!current()) return;
          options = { ...options, takeIntroHeader };
        }
      }
      clearTimeout(timeout);
      const sampled = dismiss();
      const render = (keepIdentity = false) => {
        // 转场等待期间仍能改选。用户的首屏输入、搜索范围和旧搜索任务都只在确定落地时接管。
        if (!current()) return false;
        const activation = options.activate?.();
        if (activation === false) return false;
        cancelInteractiveSearch();
        renderCodexView(codex, seq, {
          options: activation ? { ...options, ...activation } : options,
          parentScrollY, keepIdentity, closeOldLightbox: Boolean(options.isCurrent || interactive),
        });
        rendered = true;
        return true;
      };
      if (interactive && canAnimateSwitch()) {
        controller.signal.addEventListener('abort', cancelCodexSwitch, { once: true });
        try {
          await switchCodexAnimated(meta, codex, options.getOrigin?.() || options.origin, sampled, current, render);
        } finally {
          controller.signal.removeEventListener('abort', cancelCodexSwitch);
        }
      } else {
        await runCodexViewTransition(seq, () => commitCodexView(seq, options, render), {
          wasSwitching, transition: interactive ? 'none' : options.transition, isCurrent: current,
          // 灯箱里从样图直达另一册的详情，没有选书菜单需要等待退场。
          waitForPanel: !(options.isCurrent && options.transition === 'detail' && state.lightbox?.entry),
        });
      }
    } catch (ex) {
      if (request.owns()) {
        if (controller.signal.aborted && controller.signal.reason?.name !== 'TimeoutError') return;
        timing?.(controller.signal.aborted || ex?.name === 'TimeoutError' ? 'timeout' : 'failed');
        if (!controller.signal.aborted) console.error(ex);
        const message = controller.signal.aborted ? uiText('法典加载超时') : uiText('法典加载失败');
        if (wasSwitching) {
          if (options.isCurrent) setLoading(message + uiText('，请重试'));
          else toast(message + uiText('，请重新选择'), '!');
        } else setLoading(message + uiText('，刷新页面重试'));
      }
    } finally {
      if (!rendered) {
        timing?.('cancel');
        if (request.owns() && wasSwitching) {
          const select = $('#codexSelect');
          if (select) select.value = state.browseCodex?.id || state.codex?.id || '';
          setOnlyFavControl(state.favoritesView);
        }
      }
      clearTimeout(timeout);
      dismiss();
      request.finish();
      controller.abort();
      hideSkeleton(seq);
    }
  }

  let accessRevision = 0;
  async function refreshAfterNavigation(revision, bookId) {
    // 已有的换书、续读或浏览器回放先决定去向。取消后才为仍在显示的页面重读来源。
    while (viewNavigation.pending && revision === accessRevision) await viewNavigation.pending.settled;
    if (revision !== accessRevision || state.codex?.id !== bookId) return;
    const options = { historyMode: 'replace', transition: 'none', refreshAccess: true };
    if (isCodexLocked(state.codex)) {
      const fallback = firstUnlockedCodex();
      if (fallback) await loadCodex(fallback.id, { historyMode: 'replace', transition: 'none' });
    } else if (state.siteSearchView) {
      await openSiteSearchView(options);
    } else if (state.favoritesView) {
      await openFavoritesView({ ...options, waitForSources: true });
    }
  }

  function refreshAccessView({ revoked = false } = {}) {
    const revision = ++accessRevision;
    const restartingSite = cancelInteractiveSearch(false, { restartSearch: !isCodexLocked(state.codex) });
    invalidateAccessViewMemo();
    // 普通法典里也能打开整理层，不能只随收藏墙刷新封面和目标。
    refreshOpenOrganize({ revoked });
    const pending = viewNavigation.pending;
    if (pending && (pending.refreshAccess || (revoked && isCodexLocked(pending.meta)))) {
      const seq = pending.seq;
      viewNavigation.interrupt();
      cancelCodexSwitch();
      void replaceSkeleton(seq, () => {});
      setLoading('');
    }
    if (!state.codex) return;
    if (revoked && (state.siteSearchView || state.favoritesView)) {
      // 无论备用书是否读成功，都不能再用已锁定的底书和目录。空底书让清空搜索走正常读书入口。
      if (isCodexLocked(state.browseCodex)) {
        replaceBrowseBook(null);
        setReturnPath();
        syncViewIdentity();
      }
      const path = state.activePath;
      if (state.siteSearchView && path.length) {
        const inside = entry => path.every((segment, i) => entry.path?.[i] === segment);
        if (state.codex.entries.some(inside) && !accessibleEntries().some(inside)) setBrowsePath();
      }
      syncUrlState({ historyMode: 'replace', saveBrowse: false, preserveSearch: true });
    }
    if (state.codex.id === COMMUNITY_CODEX_ID) syncCommunityActions();
    if (state.lightbox?.entry && $('#lightbox')?.classList.contains('is-artist')) {
      renderArtistProfile(state.lightbox.entry);
    }
    // 异步收藏/搜索重建之前也必须同步撤掉失权词条，不能等待新数据落地。
    renderTree();
    if (!state.favoritesView) renderCodexHeader();
    applyFilter({ preserveAnchor: true, transition: 'none' });
    tryDeferredCommunityDetail();
    if (!restartingSite) void refreshAfterNavigation(revision, state.codex.id);
  }

  return { loadCodex, refreshAccessView };
}

import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { $, prefersReducedMotion, updateSearchClear } from './utils.js';
import { viewNavigation } from './view-navigation.js';
import { enterView, replaceBrowseBook, replaceViewBook, virtualView } from './view-state.js';
import { restoreBrowsePath, setReturnPath } from './browse-state.js';
import { refreshInstalledDetail } from './view-refresh.js';
import { showSkeleton, replaceSkeleton, setLoading, toast } from './feedback.js';
import { firstUnlockedCodex, isCodexLocked, isEntryAccessBlocked } from './access.js';
import { findCodexMeta, notifyCodexDataStatus } from './data.js';
import { primeResourceHints } from './media.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { applyCommunityRouteState } from './community-hub.js';
import { syncFavoritesView, restoreFavoritesRoute } from './favorites-view.js';
import { followHead, isHeadCodex } from './codex-head.js';
import { closeLightbox } from './lightbox.js';
import { syncUrlState, readUrlState, openEntryDeepLink } from './router.js';
import { updateCodexPickerState, syncCodexPickerCounts, renderTree, renderCodexHeader } from './codex-ui.js';
import { suppressBrowseStateSave } from './history.js';
import { updateSearchScopeControl } from './ui.js';

let communityDeferredDeepLink = null;
const headTimings = new WeakMap();
export function finishHeadTiming(head, status) {
  headTimings.get(head)?.(status, state.list.length > 0);
  headTimings.delete(head);
}

export const codexPickerTitle = c => c?.selectorTitle || c?.title || '';
export const setOnlyFavControl = checked => {
  const onlyFav = $('#onlyFav');
  if (onlyFav) onlyFav.checked = Boolean(checked);
};
export const announceCodexLoaded = codex => {
  document.dispatchEvent(new CustomEvent('codex:loaded', { detail: { codex } }));
};

export function syncViewIdentity() {
  const base = state.browseCodex || (virtualView() && firstUnlockedCodex()) || state.codex;
  const select = $('#codexSelect');
  if (select && base) select.value = base.id;
  setOnlyFavControl(state.favoritesView);
  $('#codexTitle').textContent = state.codex.title;
  const text = $('#codexBtnText');
  if (text) text.textContent = state.favoritesView ? uiText('我的收藏')
    : codexPickerTitle(findCodexMeta(base.id) || base) || (state.siteSearchView ? uiText('选择法典') : state.codex.title);
  updateCodexPickerState();
}

export function tryDeferredCommunityDetail() {
  if (communityDeferredDeepLink && state.codex?.id === COMMUNITY_CODEX_ID && !virtualView()) {
    const linked = state.codex.entries.find(entry => entry.id === communityDeferredDeepLink.entry);
    if (linked && !isEntryAccessBlocked(linked)) {
      const pending = communityDeferredDeepLink;
      communityDeferredDeepLink = null;
      openEntryDeepLink(pending.entry, { imageIndex: pending.imageIndex, historyMode: 'replace' });
    }
  }
}

// 入口间的差异只保留在数据准备阶段。转场完成前再次校验，提交阶段不等待网络。
export function createViewRenderer({ stopFavoritesLoad, reconcileCommunityBook, syncCommunityActions, applyFilter }) {
  return function renderCodexView(codex, seq, {
    options, parentScrollY, baseCodex, searchReturnPath, onEnter,
    keepIdentity = false, closeOldLightbox = false,
  }) {
    if (seq !== viewNavigation.seq || options.signal?.aborted || options.isCurrent?.() === false
        || isCodexLocked(codex) || (baseCodex && isCodexLocked(baseCodex))) return;
    // 换书动画等待期间，社区来源可能已完成更新。此时再取一次底书，禁止写回旧审核状态。
    codex = reconcileCommunityBook(codex);
    if (closeOldLightbox && state.lightbox?.entry) {
      closeLightbox({ historyMode: options.isCurrent ? 'none' : 'replace', immediate: true });
    }
    primeResourceHints({ codexes: codex.view === 'site-search' ? state.codexes : [codex] });
    if (codex.view !== 'favorites') stopFavoritesLoad();
    const previous = state.codex;
    const base = baseCodex ? reconcileCommunityBook(baseCodex) : codex;
    if (options.refreshAccess) {
      // 只更新来源。等待期间可能已经改词、换夹或打开详情，不能用请求开始时的路由重开页面。
      if (!virtualView() || previous?.view !== codex.view) return;
      if (state.browseCodex?.id !== base.id) setReturnPath();
      replaceBrowseBook(base);
      replaceViewBook(codex);
      restoreBrowsePath(state.activePath);
      onEnter?.();
      const refreshDetail = refreshInstalledDetail(previous, codex);
      syncCommunityActions();
      syncViewIdentity();
      renderTree();
      if (state.siteSearchView) renderCodexHeader();
      applyFilter({ preserveAnchor: true, transition: 'none', prepared: options.prepared });
      refreshDetail?.();
      syncUrlState({ historyMode: 'replace', preserveSearch: true, saveBrowse: false });
      followHead(base);
      if (!codex._favoritesPendingSources && !codex._siteSearchPendingSources) notifyCodexDataStatus(codex);
      return;
    }
    const urlState = enterView(codex, {
      baseCodex: base,
      urlState: options.urlState, searchReturnPath,
    });
    onEnter?.();
    const c = state.codex;
    if (state.favoritesView) restoreFavoritesRoute(urlState);
    if (c.id === COMMUNITY_CODEX_ID && urlState) applyCommunityRouteState(urlState);
    const refreshDetail = refreshInstalledDetail(previous, c);
    communityDeferredDeepLink = null;
    if (c.id === COMMUNITY_CODEX_ID) syncCodexPickerCounts(c);
    syncCommunityActions();
    syncViewIdentity();
    updateSearchScopeControl();
    // 另一入口可能先于首书落地，此时 startup 还没接管正在组字或等待防抖的输入。
    const firstDraft = !previous && !urlState && $('#search').value;
    if (!options.keepSearchInput && !firstDraft) $('#search').value = state.query;
    updateSearchClear();
    syncFavoritesView();
    renderTree({ stagedIntro: Boolean(options.takeIntroHeader) });
    if (!state.favoritesView) renderCodexHeader({ keepIdentity, takeIntroHeader: options.takeIntroHeader });
    if (options.saveBrowse === false) suppressBrowseStateSave(2000);
    // 从另一册直接开详情时，首批直接挂目标卡周围的节点，避免先渲染页首再整批卸下。
    const initialEntry = options.transition === 'detail' && !virtualView() && state.activePath.length
      ? urlState?.entry : '';
    applyFilter({ resetScroll: true, initialEntry, onSearchSettled: options.onSearchSettled, prepared: options.prepared });
    refreshDetail?.();
    syncUrlState({
      historyMode: options.historyMode || 'push',
      transition: options.transition || 'route',
      sessionId: options.sessionId,
      consumeLayer: Boolean(options.consumeLayer),
      parentScrollY,
      entry: urlState?.entry || '',
      entrySource: urlState?.entrySource,
      imageIndex: urlState?.imageIndex || 0,
      saveBrowse: options.saveBrowse !== false,
    });
    if (urlState?.entry && options.autoOpenEntry !== false) {
      const entryId = urlState.entry;
      const draft = $('#search')?.value;
      window.setTimeout(() => {
        // 页面到齐后的等待期间，用户可能已经换书、开另一张图或关闭详情。
        if (seq !== viewNavigation.seq || state.codex !== c || state.lightbox?.entry
            || $('#search')?.value !== draft || readUrlState().entry !== entryId) return;
        const imageIndex = urlState.imageIndex || 0;
        const opened = openEntryDeepLink(entryId, { imageIndex, entrySource: urlState.entrySource });
        if (!opened && c.id === COMMUNITY_CODEX_ID) {
          const linked = c.entries.find(entry => entry.id === entryId);
          if (!linked) toast(uiText('这条投稿不存在或已下架'), '!');
          else if (isEntryAccessBlocked(linked)) communityDeferredDeepLink = { entry: entryId, imageIndex };
        }
      }, 180);
    }
    setLoading('');
    followHead(virtualView() ? state.browseCodex : c);
    if (!c._siteSearchPendingSources) notifyCodexDataStatus(c);
    options.onViewRendered?.(urlState);
    if (options.viewTiming) {
      if (isHeadCodex(c)) headTimings.set(c, options.viewTiming);
      options.viewTiming(isHeadCodex(c) ? 'partial' : 'full', state.list.length > 0);
    }
    announceCodexLoaded(c);
  };
}

export function commitCodexView(seq, options, render) {
  if (seq !== viewNavigation.seq || options.signal?.aborted || options.isCurrent?.() === false) return;
  // 已有页面在等待时保持可操作，只有本次提交接管并同步替换占位。
  showSkeleton(seq);
  return replaceSkeleton(seq, render);
}

let activeTransition;
export async function runCodexViewTransition(seq, render, { wasSwitching, transition, isCurrent = () => true, waitForPanel = true }) {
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
    if (seq !== viewNavigation.seq || !isCurrent()) return;
    /* vt-codex 只存活于本次过渡：横幅独立变形等换法典专属动画全挂它名下 */
    const h = document.documentElement;
    h.classList.add('vt-codex');
    let vt;
    try {
      vt = document.startViewTransition(render);
    } catch {
      // 部分文档状态下浏览器会直接拒绝创建动画。照常提交，保留实际渲染异常。
      if (!activeTransition) h.classList.remove('vt-codex');
      if (seq === viewNavigation.seq && isCurrent()) await render();
      return;
    }
    activeTransition = vt;
    // 隐藏文档或导航中断会单独拒绝 ready；正文渲染错误仍由 updateCallbackDone 向上传递。
    vt.ready.catch(() => {});
    const release = () => {
      if (activeTransition !== vt) return;
      activeTransition = null;
      h.classList.remove('vt-codex');
    };
    vt.finished.then(release, release);
    await vt.updateCallbackDone;
  } else {
    await render();
  }
}

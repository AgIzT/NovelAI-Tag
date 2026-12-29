import { t as uiText } from './app/ui-language.js';
import { state } from './app/state.js';
import { createSearchController, prepareFilter } from './app/search-controller.js';
import { applyFilter, refreshBlockedResults } from './app/search-results.js';
import { $ } from './app/utils.js';
import { cancelSiteSearchObservation } from './app/site-analytics.js';
import { toast } from './app/feedback.js';
import { isEntryAccessBlocked } from './app/access.js';
import { setButtonBusy } from './app/ui-motion.js';
import { isHeadCodex, wholeBook } from './app/codex-head.js';
import { loadedSourceCodex } from './app/data.js';
import { COMMUNITY_CODEX_ID } from './app/community-codex.js';
import { captureCommunityRouteState } from './app/community-hub.js';
import { favKey, setFavoritesActions, toggleFav } from './app/favorites.js';
import { createVirtualViews } from './app/virtual-views.js';
import { startAtlas } from './app/startup.js';
import { syncCommunityActions, setupCommunityIntegration } from './app/community-integration.js';
import { setupFavoriteUpdates } from './app/favorites-updates.js';
import { createBookNavigation } from './app/book-navigation.js';
import { setupBookCompletion, whenWholeBook } from './app/book-loading.js';
import { createViewSources } from './app/view-sources.js';
import { favoritesFolderCode, setFavoritesViewActions, decorateFavoriteCard, hasFolderBadge, openOrganize, restoreFavoriteObjects, toggleFavoritesFolders } from './app/favorites-view.js';
import { updateVirtualCards, locateCard, setMasonryActions } from './app/masonry.js';
import { openLightbox, closeLightbox, switchLightboxEntry, refreshLightboxNavigation, lightboxImagePrompts } from './app/lightbox.js';
import { copyEntry } from './app/copy.js';
import { openReportDialog } from './app/report.js';
import { syncUrlState, openEntryDeepLink, setRouterActions } from './app/router.js';
import { createViewRenderer } from './app/view-render.js';
import { reconcileCommunityBook } from './app/view-refresh.js';
import { createBrowseActions } from './app/browse-actions.js';
import { updateCodexPickerState, renderTree, setCodexUiActions, selectPathByPath } from './app/codex-ui.js';
import { STYLE_CODEX_ID, artistDivision, setArtistDivision } from './app/artist-style.js';
import { renderArtistProfile, setStyleUiActions } from './app/artist-style-ui.js';
import { restoreBrowseScroll, scheduleBrowseStateSave, setHistoryActions, renderHistoryPanel } from './app/history.js';
import { setUiActions, updateSearchScopeControl } from './app/ui.js';
import { setUpdatesActions, loadUpdates, markBatchBookRead, bookPreviews } from './app/updates.js';
import { setupArtistPick, setArtistPickActions, decorateArtistPickCard, leanArtistCard } from './app/artist-pick.js';
import { dismissResumePrompt } from './app/resume-prompt.js';
import { createHistoryRestorer } from './app/history-route.js';
import { isContentBlocked, getBlockingStatus, getBlockedWords } from './app/content-blocking.js';
import { isCardBlocked } from './app/entry-links.js';
import { hideCard, setBlockingUiActions } from './app/content-blocking-ui.js';

const sources = createViewSources({ applyFilter, syncCommunityActions });
const { prepareFavoritesEntries, reconcileCommunityView, refreshCommunityView } = sources;
const renderCodexView = createViewRenderer({
  stopFavoritesLoad: () => stopFavoritesLoad(), reconcileCommunityBook, syncCommunityActions, applyFilter,
});
const { openFavoritesView, openSiteSearchView, exitSiteSearchView, stopFavoritesLoad, refreshFavoritesView } =
  createVirtualViews({
    sources, loadCodex: (id, options) => loadCodex(id, options), renderCodexView,
    syncCommunityActions, applyFilter, prepareFilter, cancelInteractiveSearch: () => cancelInteractiveSearch(),
  });
const { applySearch, applyObservedSearch, applyInteractiveSearch, cancelInteractiveSearch } = createSearchController({
  applyFilter, stopFavoritesLoad, openSiteSearchView, exitSiteSearchView, reconcileCommunityView,
});
const { loadCodex, refreshAccessView } = createBookNavigation({
  openFavoritesView, openSiteSearchView, stopFavoritesLoad, renderCodexView, syncCommunityActions,
  applyFilter, prepareFilter, cancelInteractiveSearch,
});
export { loadCodex, applyFilter, applySearch, openFavoritesView, openSiteSearchView, exitSiteSearchView };

setupBookCompletion({ applyFilter, prepareFilter });
const bindFavoritesBackup = setupFavoriteUpdates({ sources, prepareFilter, applyFilter, refreshFavoritesView, stopFavoritesLoad });

const { openRelatedDirectory, openUpdateBatch, changeArtistDivision, refreshArtistDirectory } = createBrowseActions({
  loadCodex, applyFilter, renderTree, syncUrlState,
});
export { openRelatedDirectory };

// 重用第一次启动，包括仍在等待首书的阶段，避免重复安装订阅和控件监听。
let startup;
export function init() {
  return startup ??= startAtlas({
    loadCodex, openFavoritesView, applyFilter, applyInteractiveSearch, bindFavoritesBackup, refreshArtistDirectory,
    setupCommunityIntegration: () => setupCommunityIntegration({ sources, loadCodex, applyFilter }),
  });
}

setRouterActions({
  favoritesFolderCode,
  communityRouteState: captureCommunityRouteState,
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
  locateCard,
  openWhenWhole: open => {
    toast(uiText('正在加载这条词条…'), '');
    whenWholeBook(() => { if (!state.lightbox?.entry) open(); });
  },
  applyHistoryRoute: createHistoryRestorer({
    loadCodex, openFavoritesView, openSiteSearchView, stopFavoritesLoad, cancelInteractiveSearch, applyFilter,
  }),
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
  locateCard,
  /* 法典选择器卷头的「最近新增」走同一条跳转，并和顶栏一样把这一批记为已读 */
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

setFavoritesActions({
  applyFilter, refreshFavoritesView, openOrganize,
  restoreRemoved: (doc, snapshot) => restoreFavoriteObjects(doc, snapshot, 'items'),
});

setFavoritesViewActions({
  applyFilter, refreshFavoritesView, entryKey: favKey,
  prepareEntries: prepareFavoritesEntries,
  getEntries: () => state.favoritesView ? state.codex?.entries || [] : sources.previewEntries,
  updateRoute: options => syncUrlState({ ...options, saveBrowse: false }),
});

setMasonryActions({
  openLightbox,
  copyEntry,
  toggleFav,
  hideCard,
  decorateFavoriteCard,
  decorateArtistPickCard,
  leanCard: leanArtistCard,
  imagePrompts: (entry, index) => lightboxImagePrompts(entry, entry.images, index),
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
setupArtistPick();

setUiActions({
  cancelSearchWork: cancelInteractiveSearch,
  cancelSearchObservation: cancelSiteSearchObservation,
  loadCodex, toggleFavoritesFolders, openFavoritesView, stopFavoritesLoad,
  openSiteSearchView, exitSiteSearchView, applyFilter, applySearch: applyObservedSearch,
  openRelatedDirectory, refreshAccessView,
});

setUpdatesActions({ openBatch: openUpdateBatch });

setBlockingUiActions({
  recheckCommunity: () => refreshCommunityView({ afterCurrent: true }),
  refresh() {
    const entry = state.lightbox?.entry;
    if (entry && isCardBlocked(entry)) {
      closeLightbox({ historyMode: 'replace', immediate: true });
    } else if (entry && $('#lightbox')?.classList.contains('is-artist')) {
      renderArtistProfile(entry);
    }
    if (state.codex?.id === COMMUNITY_CODEX_ID) syncCommunityActions();
    refreshBlockedResults();
    if (state.lightbox?.entry) refreshLightboxNavigation();
    if ($('#historyPanel') && !$('#historyPanel').hidden) renderHistoryPanel();
    updateCodexPickerState({ refreshContent: true });
  },
});

init();

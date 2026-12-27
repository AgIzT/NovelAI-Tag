import { state } from './state.js';
import { calculateViewResults } from './view-results.js';
import { $ } from './utils.js';
import { cancelSiteSearchObservation } from './site-analytics.js';
import { isCodexLocked } from './access.js';
import { hurryHead } from './codex-head.js';
import { communitySelection, renderCommunityHub } from './community-hub.js';
import { compileSearchState, currentSearchScope, completeSearchPlan } from './search-state.js';
import { prepareSearchZh } from './search-zh.js';
import { listSearchDirectories } from './search-directories.js';
import { canVerifyDirectory, rememberPendingSearch, searchProgress, searchOutcome } from './pending-search.js';
import { syncFavoritesView, renderFavoritesRail, renderFavoritesHeader, favoriteSelection, refreshFavoriteBadges } from './favorites-view.js';
import { renderList, captureMasonryAnchor, restoreMasonryAnchor } from './masonry.js';
import { reconcileBrowseUpdate } from './browse-state.js';
import { accessibleEntries } from './access-view.js';
import { updateResultBar } from './codex-ui.js';
import { inSingleSection, styleActive } from './artist-style.js';
import { isContentBlocked } from './content-blocking.js';
import { updateBlockingSummary } from './content-blocking-ui.js';
import { renderSearchExperience } from './search-presenter.js';

// 记录上一次确实命中的预计算。是否仍可复用，由预计算本身核对候选、搜索条件与收藏变化。
let lastSearchPreparation = null;
export function refreshBlockedResults() {
  applyFilter({ transition: 'blocking', prepared: lastSearchPreparation });
}

function followTranslation(searchZh, plan, onSearchSettled) {
  if (!searchZh?.pending) return;
  // 改选尚未落地时原书仍能使用。以实际显示的书、查询和输入框为准，取消换书不应丢失译名。
  const codex = state.codex;
  const scope = currentSearchScope();
  searchZh.pending.then(() => {
    if (state.searchPlan !== plan || state.codex !== codex || currentSearchScope() !== scope) return;
    if ($('#search')?.value !== state.query) return;
    const anchor = window.scrollY > 0 ? captureMasonryAnchor() : null;
    applyFilter({ onSearchSettled });
    if (anchor) restoreMasonryAnchor(anchor);
  });
}

function readConditions(options, mode, progress) {
  const parsed = compileSearchState(state.query, state.searchFilterValues, { repaint: true });
  const singleSection = inSingleSection() && !parsed.hasActiveSearch;
  const updateFilter = reconcileBrowseUpdate(singleSection);
  const codex = state.codex;
  if (progress.head && (parsed.hasActiveSearch || state.activePath.length || updateFilter)) hurryHead();

  // 显式目录与相关目录共享一次权限内遍历，避免在全站每次输入时重复扫描。
  const directoryNodes = parsed.hasActiveSearch ? listSearchDirectories({
    entries: isCodexLocked(codex) ? [] : codex?.entries || [], codex, sourceView: mode !== 'codex',
  }) : [];
  const missingDirectories = parsed.filters.filter(filter => filter.field === 'directory'
    && !directoryNodes.some(item => item.codexId === filter.codexId && item.pathCode === filter.pathCode));
  const unavailableDirectory = missingDirectories.length > 0;
  const searchZh = unavailableDirectory ? null : prepareSearchZh(parsed, { retry: options.retrySearchZh });
  const plan = completeSearchPlan(parsed, {
    unavailable: missingDirectories.some(filter => canVerifyDirectory(codex, filter.codexId, progress)),
    translated: searchZh?.translated,
  });
  followTranslation(searchZh, plan, options.onSearchSettled);
  return { plan, singleSection, updateFilter, directoryNodes, unavailableDirectory, searchZh };
}

export function applyFilter(options = {}) {
  const { onSearchSettled } = options;
  if (!onSearchSettled) cancelSiteSearchObservation();
  const { codex, favoritesView, siteSearchView } = state;
  const mode = favoritesView ? 'favorites' : siteSearchView ? 'site' : 'codex';
  const progress = searchProgress(codex, mode);
  const conditions = readConditions(options, mode, progress);
  const { plan, directoryNodes, searchZh } = conditions;
  const entries = accessibleEntries();
  const prepared = options.prepared?.(entries, plan);
  lastSearchPreparation = prepared ? options.prepared : null;
  const inHub = mode === 'codex' && codex?.dataSource === 'community';
  const results = calculateViewResults({
    ...conditions, codex, entries, mode, prepared, activePath: state.activePath,
    artistStyles: styleActive(codex), picked: state.artistPickOnly ? state.artistPicked : null,
    favoriteKeys: state.favs, blocked: isContentBlocked,
    collection: favoritesView ? favoriteSelection() : inHub ? communitySelection() : null,
  });

  const { list, candidates, relatedDirectories, relatedDirectoryCount, blockedCount } = results;
  state.blockingCandidates = { codex, entries: candidates };
  state.list = list;
  if (inHub) renderCommunityHub(list);
  renderSearchExperience({ plan, directoryNodes, searchZh, progress, relatedDirectories, relatedDirectoryCount });
  updateResultBar(relatedDirectoryCount);
  if (favoritesView) {
    syncFavoritesView();
    renderFavoritesRail(options);
    renderFavoritesHeader(options);
    refreshFavoriteBadges();
  }

  const outcome = searchOutcome(plan, progress, searchZh, mode, list.length > 0);
  rememberPendingSearch(codex, plan.hasActiveSearch && outcome.pending && (progress.head || favoritesView)
    ? onSearchSettled : null);
  renderList(options, () => {
    if (state.codex !== codex || state.list !== list || state.searchPlan !== plan) return;
    updateBlockingSummary(blockedCount);
    onSearchSettled?.(outcome);
  });
}

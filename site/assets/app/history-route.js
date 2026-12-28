import { state } from './state.js';
import { $, updateSearchClear } from './utils.js';
import { isHistoryRestoreToken } from './browser-history.js';
import { viewNavigation } from './view-navigation.js';
import { captureAtlasRoute, openEntryDeepLink } from './router.js';
import { cancelCodexSwitch } from './codex-switch.js';
import { replaceSkeleton } from './feedback.js';
import { firstUnlockedCodex, isCodexLocked, isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { findCodexMeta, resolveUpdateFilter } from './data.js';
import { setSearchSession, setSearchScope, compileSearchState, searchFilterValues } from './search-state.js';
import { requestedUpdateFilter, setBrowseUpdate, restoreBrowsePath, setReturnPath } from './browse-state.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { applyCommunityRouteState } from './community-hub.js';
import { suppressBrowseStateSave } from './history.js';
import { updateSearchScopeControl } from './ui.js';
import { renderTree } from './codex-ui.js';
import { openLightbox, closeLightbox } from './lightbox.js';
import { locateCard } from './masonry.js';

const hasOwnRouteField = (route, key) => Object.prototype.hasOwnProperty.call(route || {}, key);
const canonicalListContext = route => {
  const value = {
    ...(route || {}),
    entry: '',
    imageIndex: 0,
    updateFilter: resolveUpdateFilter(state.codex, requestedUpdateFilter(route)),
  };
  delete value.entrySource;
  delete value.onlyImaged;
  delete value.onlyNew;
  return JSON.stringify(Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
  ));
};
const historyRouteNeedsCanonicalization = (route, normalizedRoute) => Boolean(
  hasOwnRouteField(route, 'onlyImaged')
  || hasOwnRouteField(route, 'onlyNew')
  || String(route.entrySource || '') !== String(normalizedRoute?.entrySource || '')
  || Number(route.imageIndex || 0) !== Number(normalizedRoute?.imageIndex || 0)
  || JSON.stringify(route.searchReturnPath || []) !== JSON.stringify(normalizedRoute?.searchReturnPath || [])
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

function resolveTarget(route) {
  const meta = findCodexMeta(route.codex);
  const targetLocked = Boolean(meta && isCodexLocked(meta));
  const targetUnknown = Boolean(route.codex && !meta);
  const browse = findCodexMeta(state.browseCodex?.id);
  const fallback = (browse && !isCodexLocked(browse) ? browse.id : '') || firstUnlockedCodex()?.id;
  const targetId = targetLocked || targetUnknown ? fallback : (meta?.id || route.codex || fallback);
  return { targetId, targetLocked, targetUnknown };
}

function toViewRoute(route, { targetId, targetLocked, targetUnknown }) {
  return {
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
}

// 只有同一列表上的直接父子详情能跳过重建。历史两端一致还不够，实际背景也必须一致。
function restoreDetailOnly(route, { departing, target }) {
  const opening = Boolean(route.entry);
  const detail = opening ? target : departing;
  const parent = opening ? departing : target;
  if (!parent || detail?.transition !== 'detail' || detail.parentId !== parent.id) return null;
  const expected = canonicalListContext(route);
  if (canonicalListContext(departing.route) !== expected || canonicalListContext(captureAtlasRoute('')) !== expected) return null;
  if (!opening) {
    if (!state.lightbox.entry) return null;
    closeLightbox({ historyMode: 'none' });
    return captureAtlasRoute('');
  }
  const matches = state.list.filter(entry => entry.id === route.entry && (!route.entrySource || entry._srcCodexId === route.entrySource));
  if (matches.length !== 1 || isEntryAccessBlocked(matches[0]) || isContentBlocked(matches[0])) return null;
  const entry = matches[0];
  const node = state.nodes.get(locateCard(entry));
  openLightbox(entry, Math.max(0, Number(route.imageIndex) || 0), node?.querySelector('.card-img') || null, {
    allowEmpty: true, historyMode: 'none', recordRecent: false,
  });
  return captureAtlasRoute();
}

function restoreCurrentBook(urlState, applyFilter) {
  setBrowseUpdate(urlState.updateFilter);
  setSearchScope(urlState.scope);
  setReturnPath();
  updateSearchScopeControl();
  if (state.codex.id === COMMUNITY_CODEX_ID) applyCommunityRouteState(urlState);
  restoreBrowsePath(urlState.path, urlState.codex);
  compileSearchState(urlState.q, urlState.searchFilters);
  const search = $('#search');
  if (search) search.value = state.query;
  updateSearchClear();
  renderTree();
  applyFilter({ resetScroll: true, transition: 'none' });
}

// browser-history 持有唯一回放令牌和写入锁。跨书等待期间不发布底书、路径或尚未落地的详情。
export function createHistoryRestorer({
  loadCodex, openFavoritesView, openSiteSearchView, stopFavoritesLoad, cancelInteractiveSearch, applyFilter,
}) {
  return async function applyAtlasHistoryRoute(route = {}, context = {}) {
    const current = () => context.token === undefined || isHistoryRestoreToken(context.token);
    if (!current()) return;
    const interrupted = Boolean(viewNavigation.pending || $('#main')?.classList.contains('has-skeleton'));
    const seq = viewNavigation.seq;
    if (!state.favoritesView) stopFavoritesLoad();
    viewNavigation.interrupt();
    cancelCodexSwitch();
    void replaceSkeleton(seq, () => {});

    const target = resolveTarget(route);
    const { targetId, targetLocked, targetUnknown } = target;
    if (!targetId) return;
    const fallback = targetLocked || targetUnknown;
    setSearchSession(context.target?.sessionId);
    if (!interrupted && !fallback) {
      const detail = restoreDetailOnly(route, context);
      if (detail) return historyRouteNeedsCanonicalization(route, detail) ? detail : undefined;
    }

    // 当前全站页还在补书时，目标书失败或取消后仍要接收余下来源。成功提交才会释放。
    if (!state.siteSearchView || !state.codex?._siteSearchPendingSources) cancelInteractiveSearch();
    suppressBrowseStateSave(2000);
    const urlState = toViewRoute(route, target);
    const sameBook = !route.favorites && !route.siteSearch && state.codex?.id === targetId
      && !state.favoritesView && !state.siteSearchView;
    if (sameBook) {
      restoreCurrentBook(urlState, applyFilter);
    } else {
      let rendered = false;
      const options = { urlState, isCurrent: current, replay: true, historyMode: 'none', saveBrowse: false,
        onViewRendered: () => { rendered = true; } };
      if (route.favorites) await openFavoritesView({ ...options, browseCodexId: targetId });
      else if (route.siteSearch) await openSiteSearchView({
        ...options, browseCodexId: targetId, searchReturnPath: fallback ? [] : route.searchReturnPath || [],
      });
      else await loadCodex(targetId, options);
      if (!current()) return;
      if (!rendered) return captureAtlasRoute();
    }
    if (!current()) return;
    // 目标书不可用时，不把原词条 ID 解释为备用书中恰好同名的另一条。
    const entry = fallback && !route.favorites && !route.siteSearch ? '' : String(route.entry || '');
    const imageIndex = Math.max(0, Number(route.imageIndex) || 0);
    const detail = state.lightbox;
    if (detail.entry && (detail.entry.id !== entry || detail.index !== imageIndex || !sameBook)) {
      closeLightbox({ historyMode: 'none', immediate: true });
    }
    let opened = entry;
    if (entry && (state.lightbox.entry?.id !== entry || !$('#lightbox')?.classList.contains('is-open'))) {
      let deferred = false;
      opened = openEntryDeepLink(entry, { imageIndex, entrySource: route.entrySource, onDeferred: () => { deferred = true; } });
      if (deferred) return; // 整本到齐后才知道目标是否存在，此处先保留浏览器中的详情记录。
      if (!opened) return captureAtlasRoute('');
    }
    const normalized = captureAtlasRoute(opened);
    if (fallback || (!entry && JSON.stringify(normalized.path) !== JSON.stringify(urlState.path))
        || opened !== entry || historyRouteNeedsCanonicalization(route, normalized)) return normalized;
  };
}

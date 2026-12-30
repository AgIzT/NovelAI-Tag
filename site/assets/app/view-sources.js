import { state } from './state.js';
import { viewNavigation } from './view-navigation.js';
import { virtualView } from './view-state.js';
import { pendingSearchFor } from './pending-search.js';
import { SEARCH_HAN } from './search.js';
import { findCodexMeta, fetchCodex, normalizeCodex, buildTreeFromEntries } from './data.js';
import { hasEntryImage } from './media.js';
import { COMMUNITY_CODEX_ID, COMMUNITY_META, communitySource } from './community-codex.js';
import { replaceCommunityEntries } from './community-refresh.js';
import { syncCommunityBrowseCodex, installRefreshedCodex, unavailableCommunityCodex } from './view-refresh.js';
import { isFav } from './favorites.js';
import { buildFavoritesCodex, syncFavoriteSourceStatus } from './fav-codex.js';
import { libraryKeys } from './favorites-library-core.js';
import { librarySnapshot } from './favorites-library-store.js';
import { refreshOpenOrganize } from './favorites-view.js';
import { renderTree, renderCodexHeader, updateCodexPickerState, syncCodexPickerCounts } from './codex-ui.js';
import { setLoading } from './feedback.js';

function refreshCounts(view) {
  view.tree = buildTreeFromEntries(view.entries);
  view.entryCount = view.entries.length;
  view.imagedCount = view.entries.filter(hasEntryImage).length;
}

// 整理预览与实际收藏墙各自记住已读取的键。换版时只替换来自绘集的部分。
const isCommunityKey = key => key.startsWith(COMMUNITY_CODEX_ID + ':');
export function createViewSources({ applyFilter, syncCommunityActions }, {
  favoritesBuiltKeys = new Set(), favoritesPreviewEntries = [], favoritesPreviewStamp = '',
} = {}) {
  function syncCommunityKeys(keys) {
    favoritesBuiltKeys = new Set([...favoritesBuiltKeys].filter(key => !isCommunityKey(key)).concat(keys));
  }

  const favoriteItemsStamp = () => libraryKeys(librarySnapshot()).join('\n');
  function forgetFavoriteSources() {
    favoritesBuiltKeys = new Set();
    favoritesPreviewEntries = [];
    favoritesPreviewStamp = '';
  }

  async function prepareFavoritesEntries() {
    const owner = librarySnapshot().libraryId;
    const stamp = favoriteItemsStamp();
    const preview = await buildFavoritesCodex();
    if (librarySnapshot().libraryId !== owner) return;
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

  let communityRefreshPending = null;
  let communityRefreshQueued = null;
  function reconcileCommunityView(view) {
    if (view?._communityPending || !['favorites', 'site-search'].includes(view?.view)) return view;
    const communityKeys = [...state.favs].filter(isCommunityKey);
    const hasSource = Boolean(view.communityStamp)
      || view.entries.some(entry => entry._srcCodexId === COMMUNITY_CODEX_ID)
      || (view.view === 'favorites' ? communityKeys.length > 0 : Boolean(findCodexMeta(COMMUNITY_CODEX_ID)));
    if (!hasSource) return view;
    const snapshot = communitySource.peek() || unavailableCommunityCodex();
    syncCommunityBrowseCodex(snapshot);
    if (view.communityStamp === snapshot.communityStamp) return view;
    const fresh = normalizeCodex(snapshot, findCodexMeta(COMMUNITY_CODEX_ID) || COMMUNITY_META);
    const updated = replaceCommunityEntries(view, fresh, { isFavorite: isFav });
    refreshCounts(updated);
    if (view.view === 'favorites') {
      syncFavoriteSourceStatus(updated);
      syncCommunityKeys(communityKeys);
    }
    return updated;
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
    const seq = viewNavigation.seq;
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
      // 换书等待中或已取消时，仍需撤下原页已失效的内容。只接受与在线来源一致的快照。
      // 切换到依赖同一来源的新页面时，可能沿用旧缓存。已确认的新审核结果也要更新它和返回书。
      function canRefresh() {
        if (!state.codex) return false;
        if (seq === viewNavigation.seq) return true;
        if (state.codex !== startingView && !afterCurrent && !virtualView() && state.codex.id !== COMMUNITY_CODEX_ID) return false;
        const latest = communitySource.peek();
        return failed ? !latest : latest?.communityStamp === fresh.communityStamp;
      }
      if (!canRefresh()) return fresh.entries;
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
        if (state.codex.id !== COMMUNITY_CODEX_ID && !virtualView()) return fresh.entries;
        const freshById = new Map(fresh.entries.map(entry => [entry.communityId, entry]));
        const updatedEntries = [];
        const updatedStats = new Map();
        const active = state.lightbox.entry;
        let translationsChanged = false;
        const zhChanged=!!active?.communityId && active.zhRevision!==freshById.get(active.communityId)?.zhRevision;
        for (const entry of state.codex.entries) {
          if (!entry?.communityId) continue;
          const latest = freshById.get(entry.communityId);
          if (!latest) continue;
          if (entry.zhRevision !== latest.zhRevision) {
            entry.zh = latest.zh;
            entry.zhRevision = latest.zhRevision;
            translationsChanged = true;
          }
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
        if (active?.communityId) {
          const latest = freshById.get(active.communityId);
          if(zhChanged){active.zh=latest?.zh;active.zhRevision=latest?.zhRevision;}
          if (latest?.workStats) active.workStats = latest.workStats;
          if (latest && (active.likeCount !== latest.likeCount || active.liked !== latest.liked)) {
            active.likeCount = latest.likeCount;
            active.liked = latest.liked;
            if (!updatedEntries.some(entry => entry.communityId === active.communityId)) updatedEntries.push(active);
          }
        }
        state.codex.communityStamp = fresh.communityStamp;
        if (translationsChanged && state.searchPlan?.positiveTerms?.some(t => SEARCH_HAN.test(t))) {
          applyFilter({ transition: 'none', preserveAnchor: true });
        }
        document.dispatchEvent(new CustomEvent('community:updated', { detail: { likesOnly: true, updatedEntries, updatedStats, zhChanged } }));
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
      if (!canRefresh()) return fresh.entries;
      if (state.codex.id !== COMMUNITY_CODEX_ID && !virtualView()) return fresh.entries;
      const updated = replaceCommunityEntries(state.codex, fresh, { isFavorite: isFav });
      refreshCounts(updated);
      const pendingSearch = pendingSearchFor(state.codex);
      const refreshDetail = installRefreshedCodex(updated);
      if (state.favoritesView) {
        syncFavoriteSourceStatus(updated);
        refreshOpenOrganize({ sourcesChanged: true });
        syncCommunityKeys([...state.favs].filter(isCommunityKey));
      }
      renderTree();
      if (!state.favoritesView) renderCodexHeader();
      updateCodexPickerState();
      syncCommunityActions();
      applyFilter({ transition: 'none', preserveAnchor: true,
        ...(state.favoritesView && { updatingSources: true, onSearchSettled: pendingSearch }) });
      refreshDetail?.();
      setLoading(failed && state.codex.id === COMMUNITY_CODEX_ID ? fresh.dataNotice : '');
      return fresh.entries;
    })().finally(() => { communityRefreshPending = null; });
    return communityRefreshPending;
  }

  return {
    prepareFavoritesEntries, forgetFavoriteSources, reconcileCommunityView, refreshCommunityView,
    get refreshing() { return Boolean(communityRefreshPending); },
    get previewEntries() { return favoritesPreviewEntries; },
    get previewStamp() { return favoritesPreviewStamp; },
    previewOutdated: () => favoritesPreviewStamp !== favoriteItemsStamp(),
    get builtKeys() { return favoritesBuiltKeys; },
    markBuilt(keys) { favoritesBuiltKeys = keys; },
  };
}

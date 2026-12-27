import { $ } from './utils.js';
import { state } from './state.js';
import { onCommunityAliasesChange } from './data.js';
import { syncFavoriteKeys, listUsesFavorites, refreshMountedFavoriteButtons } from './favorites.js';
import { setupFavoritesBackup, subscribeFavoritesChanges, emitFavoritesChanged } from './favorites-backup.js';
import { librarySnapshot, refreshLibraryCodexes, setLibraryStoreActions, subscribeLibrary } from './favorites-library-store.js';
import { setFavoritesViewActions, refreshOpenOrganize } from './favorites-view.js';
import { captureMasonryAnchor } from './masonry.js';
import { closeLightbox, refreshLightboxNavigation } from './lightbox.js';
import { syncUrlState } from './router.js';

// 收藏库通知在启动时订阅一次，备份面板等顶栏可操作后再绑定。
export function setupFavoriteUpdates({ sources, prepareFilter, applyFilter, refreshFavoritesView, stopFavoritesLoad }) {
  let libraryId;
  let favoritesBackupBound = false;
  // 云同步在本页写入。星标随写入立即更新，不能让下一次点按按相反的含义执行。
  // 列表在写锁外刷新。后续页失败、无变化或网络很慢时，定时器也会交付已落盘的部分。
  let cloudListTimer;
  function onCloudFavoritesChange(more) {
    if (!state.codex) return;
    refreshMountedFavoriteButtons();
    if (!listUsesFavorites()) return;
    clearTimeout(cloudListTimer);
    cloudListTimer = setTimeout(() => {
      cloudListTimer = null;
      if (!listUsesFavorites()) return;
      void syncAtlasFavoritesFromStorage({ reason: 'cloud' }).catch(error => {
        if (error?.name !== 'AbortError') console.warn('[favorites] 云端变化刷新失败', error);
      });
    }, more ? 320 : 0);
  }

  async function syncAtlasFavoritesFromStorage(detail = {}) {
    /* ⚠ 点星标（reason:'toggle'）不能走下面的整份重建：toggleFav 自己已经改好 state.favs、
       用 setFavoriteButtonState / syncRenderedFavoriteButtons 做了外科式更新，收藏视图也由它
       经 refreshFavoritesView 处理（还带 deferViewRefresh 供灯箱延后）。这里再 applyFilter /
       openFavoritesView 一次，等于每点一颗星就把整条虚拟瀑布流销毁重建，顺带把 deferViewRefresh
       整个架空。中转站侧栏收藏列另有自己的订阅（只置脏、切页签才重建），不依赖这条路径。 */
    if (['toggle', 'library', 'storage'].includes(detail?.reason)) return;
    const cloud = detail.reason === 'cloud';
    if (!cloud) {
      syncFavoriteKeys();
      refreshMountedFavoriteButtons();
    }
    if (!state.codex || !listUsesFavorites()) return;
    if (state.favoritesView) {
      await refreshFavoritesView({ transition: cloud ? 'blocking' : 'none', preserveAnchor: cloud, deferBuffer: cloud });
      // 删除当前夹时 syncFavoritesView 已负责修正路由。云端改星无需重新提交阅读进度。
      if (!cloud && state.favoritesView) syncUrlState({ historyMode: 'replace', saveBrowse: false });
      return;
    }
    if (cloud) {
      const { codex, searchPlan } = state;
      const prepared = await prepareFilter(codex, state.siteSearchView);
      if (state.codex !== codex || state.searchPlan !== searchPlan) return;
      applyFilter({ transition: 'blocking', prepared, deferBuffer: true, anchor: window.scrollY > 0 ? captureMasonryAnchor() : null });
      return;
    }
    applyFilter({ transition: 'none' });
  }

  function bindFavoritesBackup() {
    libraryId = librarySnapshot().libraryId;
    const openBackup = setupFavoritesBackup({ getCodexes: () => state.codexes });
    if (openBackup) setFavoritesViewActions({ openBackup });
    if (favoritesBackupBound) return;
    favoritesBackupBound = true;
    subscribeFavoritesChanges('atlas', syncAtlasFavoritesFromStorage);
  }

  setLibraryStoreActions({
    getCodexes: () => state.codexes,
    emitFavoritesChanged,
    openBackup: () => document.querySelector('[data-favorites-backup-open]')?.click(),
  });
  onCommunityAliasesChange(() => {
    refreshLibraryCodexes();
    if (state.lightbox?.entry) refreshLightboxNavigation();
  });
  subscribeLibrary((snapshot, detail) => {
    const libraryChanged = libraryId != null && snapshot.libraryId !== libraryId;
    libraryId = snapshot.libraryId;
    syncFavoriteKeys(snapshot);
    // 跨账号、跨页切库和账号不可读都先清理旧库。不能把撤下旧卡推迟到新来源就绪或云分页结束。
    if (libraryChanged) {
      clearTimeout(cloudListTimer);
      if (state.favoritesView) {
        void refreshFavoritesView({ libraryChanged: true, transition: 'none' }).catch(error => {
          if (error?.name !== 'AbortError') console.warn('[favorites] 切换收藏库后重新读取失败', error);
        });
      } else {
        sources.forgetFavoriteSources();
        stopFavoritesLoad?.();
        if (state.codex) {
          refreshMountedFavoriteButtons();
          if (listUsesFavorites()) {
            if (state.lightbox?.entry) closeLightbox({ historyMode: 'replace', immediate: true });
            applyFilter({ transition: 'none', preserveAnchor: true });
          }
        }
      }
      return;
    }
    if (detail?.source === 'cloud') onCloudFavoritesChange(detail.more);
    // 归属/夹名变化不会使活词条失效；面板开着时只有新增/替换素材才需要补回源。
    if (!state.favoritesView && $('#favoritesOrganize') && !$('#favoritesOrganize').hidden
        && sources.previewOutdated()) {
      void sources.prepareFavoritesEntries().then(refreshOpenOrganize).catch(error => console.warn('[favorites] 整理来源刷新失败', error));
    }
    if (['storage', 'pageshow'].includes(detail?.source)) {
      void syncAtlasFavoritesFromStorage({ reason: 'remote' }).catch(error => {
        if (error?.name !== 'AbortError') console.warn('[favorites] 跨页变化刷新失败', error);
      });
    }
  });

  return bindFavoritesBackup;
}

import { $ } from './utils.js';
import { state } from './state.js';
import { viewNavigation } from './view-navigation.js';
import { findCodexMeta } from './data.js';
import { COMMUNITY_CODEX_ID, COMMUNITY_META_POLL_MS, COMMUNITY_VISIBLE_COOLDOWN_MS, communitySource } from './community-codex.js';
import { initCommunityActions } from './community-actions.js';
import { initCommunityHub } from './community-hub.js';
import { initCommunityComposer } from '../community/compose-entry.js';
import { captureMasonryAnchor, restoreMasonryAnchor } from './masonry.js';
import { syncUrlState, openEntryDeepLink } from './router.js';
import { virtualView } from './view-state.js';

export function syncCommunityActions() {
  const bar = $('#communityCodexActions');
  const active = state.codex?.id === COMMUNITY_CODEX_ID && !virtualView();
  if (bar) bar.hidden = !active;
  document.dispatchEvent(new CustomEvent('atlas:community-view', { detail: { active, codex: state.codex } }));
}

export function setupCommunityIntegration({ sources, loadCodex, applyFilter }) {
  const { refreshCommunityView } = sources;
  if (!findCodexMeta(COMMUNITY_CODEX_ID)) return;
  communitySource.subscribeContent?.(() => {
    if (!sources.refreshing && !state.codex?._communityPending) {
      void refreshCommunityView({ fromCache: true }).catch(error => console.warn('绘集显示更新失败', error));
    }
  });
  initCommunityComposer();
  const openEntry = async (entryOrId, { imageIndex, historyMode = 'push', consumeLayer = false } = {}) => {
    const id = typeof entryOrId === 'string' ? entryOrId : entryOrId?.id;
    if (!id) return false;
    if (state.codex?.id !== COMMUNITY_CODEX_ID || virtualView()) {
      await loadCodex(COMMUNITY_CODEX_ID, { transition: 'none', historyMode, autoOpenEntry: false });
    }
    if (state.codex?.id !== COMMUNITY_CODEX_ID || virtualView()) return false;
    const entry = state.codex.entries.find(item => item.id === id);
    return Boolean(openEntryDeepLink(id, { imageIndex: imageIndex ?? entry?.coverIndex ?? 0, historyMode, consumeLayer }));
  };
  initCommunityHub({ loadCodex, applyFilter, openEntry, refresh: refreshCommunityView, syncUrlState,
    captureMasonryAnchor, restoreMasonryAnchor });
  initCommunityActions({
    getEntries: () => communitySource.peek()?.entries || [],
    trackLikeUpdate: communitySource.trackLikeUpdate,
    refreshEntries: () => refreshCommunityView(),
    openEntry: (entry, options) => openEntry(entry, { ...options, historyMode: 'replace' }),
  });
  document.addEventListener('community:like-changed', ({ detail }) => {
    if (!detail?.communityId || !state.codex?.entries?.length) return;
    for (const entry of state.codex.entries) {
      if (entry?.communityId !== detail.communityId) continue;
      entry.liked = detail.liked;
      entry.likeCount = detail.likeCount;
    }
  });
  let lastVisibleCheckAt = 0;
  const refreshVisible = (fromEvent = false) => {
    if (document.hidden || !state.codex || viewNavigation.pending) return;
    if (state.codex.id === COMMUNITY_CODEX_ID || state.siteSearchView
      || (state.favoritesView && [...state.favs].some(key => key.startsWith(`${COMMUNITY_CODEX_ID}:`)))) {
      const now = Date.now();
      if (fromEvent && now - lastVisibleCheckAt < COMMUNITY_VISIBLE_COOLDOWN_MS) return;
      lastVisibleCheckAt = now;
      void refreshCommunityView({ force: false, checkMeta: true });
    }
  };
  window.setInterval(() => refreshVisible(false), COMMUNITY_META_POLL_MS);
  window.addEventListener('focus', () => refreshVisible(true));
  window.addEventListener('pageshow', () => refreshVisible(true));
  document.addEventListener('visibilitychange', () => refreshVisible(true));
}

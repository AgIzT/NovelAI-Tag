import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { replaceViewBook, replaceBrowseBook } from './view-state.js';
import { normalizeCodex, findCodexMeta } from './data.js';
import { COMMUNITY_CODEX_ID, COMMUNITY_META, communitySource } from './community-codex.js';
import { isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { closeLightbox, renderLightbox, refreshLightboxNavigation } from './lightbox.js';

export function unavailableCommunityCodex() {
  return { ...COMMUNITY_META, entries: [], tree: [], dataStatus: uiText('暂不可用'),
    communityStamp: 'unavailable', communityContentStamp: 'unavailable',
    dataNotice: uiText('共创内容暂时无法更新，请稍后重试。') };
}

export function reconcileCommunityBook(codex, snapshot = communitySource.peek()) {
  if (codex?.id !== COMMUNITY_CODEX_ID) return codex;
  const fresh = snapshot || unavailableCommunityCodex();
  return codex.communityStamp === fresh.communityStamp ? codex
    : normalizeCodex(fresh, findCodexMeta(COMMUNITY_CODEX_ID) || COMMUNITY_META);
}

export function syncCommunityBrowseCodex(snapshot) {
  replaceBrowseBook(reconcileCommunityBook(state.browseCodex, snapshot));
}

// 只变互动数字时保留详情现场。换版时先同步撤下已失效的词条，再让导航接收新列表。
export function installRefreshedCodex(updated) {
  const previous = replaceViewBook(updated);
  return refreshInstalledDetail(previous, updated);
}

export function refreshInstalledDetail(previous, updated) {
  const active = state.lightbox?.entry;
  if (!active || previous?.id !== updated.id) return;
  // 当前详情可能是静态书，但相邻的社区卡也会变化。导航和预取都必须使用过滤后的新列表。
  const updateNavigation = () => {
    if (state.lightbox?.entry) refreshLightboxNavigation();
  };
  if (!active.communityId || updated._communityPending || previous?.communityStamp === updated.communityStamp) return updateNavigation;
  const replacement = updated.entries.find(entry => entry.communityId === active.communityId);
  if (!replacement || isEntryAccessBlocked(replacement) || isContentBlocked(replacement)) {
    closeLightbox({ historyMode: 'replace', immediate: true });
    return;
  }
  if (updated.communityContentStamp && previous?.communityContentStamp === updated.communityContentStamp) {
    // 只变了互动数据。保留正在看的原图、缩放、菜单和标签选择。
    active.likeCount = replacement.likeCount;
    active.liked = replacement.liked;
    active.workStats = replacement.workStats;
    const zhChanged=active.zhRevision!==replacement.zhRevision;
    if(zhChanged){active.zh=replacement.zh;active.zhRevision=replacement.zhRevision;}
    const updatedStats = new Map();
    if (active.workStats) updatedStats.set(active.communityId, active.workStats);
    document.dispatchEvent(new CustomEvent('community:updated', {
      detail: { likesOnly: true, updatedEntries: [active], updatedStats, zhChanged },
    }));
    return updateNavigation;
  }
  state.lightbox.entry = replacement;
  state.lightbox.images = replacement.images;
  state.lightbox.index = Math.min(state.lightbox.index, Math.max(0, replacement.images.length - 1));
  return () => {
    if (state.lightbox?.entry === replacement) renderLightbox();
  };
}

import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { toast } from './feedback.js';
import { isCodexLocked, isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { communitySource } from './community-codex.js';
import { findCodexMeta } from './data.js';
import {
  atlasFavoriteKey,
  atlasFavoriteStorageKeys,
  createCodexLookup,
} from './favorites-backup-core.js';
import { emitFavoritesChanged } from './favorites-backup.js';
import { addLibraryItem, libraryKeys, removeLibraryItems } from './favorites-library-core.js';
import { commitLibrary, librarySnapshot, undoFailureMessage } from './favorites-library-store.js';
import { playFavoriteBurst, playFavoriteRelease } from './fav-fx.js';
import { cardSource, recordCard } from './card-activity.js';

const favoriteActions = {
  applyFilter: () => {}, refreshFavoritesView: () => {}, openOrganize: () => {},
  restoreRemoved: () => { throw new Error('Favorite undo is not configured'); },
};
let codexLookupSource = null;
let codexLookup = null;
let deferredFavoritesViewRefresh = false;

export function setFavoritesActions(actions = {}) {
  Object.assign(favoriteActions, actions);
}

/* 收藏键始终挂在词条的真实法典下；全部收藏视图里的词条带 _srcCodexId 标记，
   照它回溯正主；普通浏览时词条就属于当前法典。 */
function ownerCodex(e) {
  return (e?._srcCodexId && findCodexMeta(e._srcCodexId)) || state.codex;
}

function favoriteCodexLookup() {
  if (codexLookupSource !== state.codexes) {
    codexLookupSource = state.codexes;
    codexLookup = createCodexLookup(state.codexes);
  }
  return codexLookup;
}

export function favKeys(e, codex = ownerCodex(e)) {
  return atlasFavoriteStorageKeys(
    { codexId: codex.id, entryId: e.id },
    favoriteCodexLookup(),
  );
}

export function favKey(e) {
  return atlasFavoriteKey({ codexId: ownerCodex(e).id, entryId: e.id }, favoriteCodexLookup());
}
export function isFav(e) { return favKeys(e).some(key => state.favs.has(key)); }

export function openFavoriteOrganize(entry, trigger) {
  if (!entry || !isFav(entry)) return;
  return favoriteActions.openOrganize([favKey(entry)], trigger);
}

export function syncFavoriteKeys(snapshot = librarySnapshot()) {
  state.favs = new Set(libraryKeys(snapshot));
}

export function listUsesFavorites() {
  return state.favoritesView || state.searchPlan?.fav != null;
}

function refreshAfterStar(options, defer) {
  if (!listUsesFavorites()) return;
  if (defer && state.lightbox?.entry) {
    deferredFavoritesViewRefresh = true;
    return;
  }
  deferredFavoritesViewRefresh = false;
  if (state.favoritesView) return favoriteActions.refreshFavoritesView(options);
  // 本书和全站的 fav:true / fav:false 也会增减命中，普通星标保持局部更新。
  return favoriteActions.applyFilter({ ...options, transition: 'blocking', preserveAnchor: true });
}

export async function saveFavs() {
  const keys = new Set(state.favs);
  const outcome = await commitLibrary(draft => {
    removeLibraryItems(draft, draft.items.filter(item => !keys.has(item.key)).map(item => item.key));
    for (const key of keys) addLibraryItem(draft, key, { codexes: state.codexes });
  });
  syncFavoriteKeys();
  return outcome;
}

export function setFavoriteButtonState(btn, on) {
  if (!btn) return;
  btn.textContent = on ? '★' : '☆';
  btn.classList.toggle('on', on);
  btn.title = on ? uiText('取消收藏') : uiText('收藏', 'add');
  btn.setAttribute('aria-label', btn.title);
  btn.setAttribute('aria-pressed', String(on));
}

function sameFavoriteKey(entry, key) {
  if (!entry) return false;
  try {
    return favKey(entry) === key;
  } catch {
    return false;
  }
}

function syncRenderedFavoriteButtons(key, on) {
  if (!(state.nodes instanceof Map) || !Array.isArray(state.list)) return;
  for (const [index, node] of state.nodes) {
    const entry = node?._entry || state.placements?.[index]?.entry || state.list[index];
    if (!sameFavoriteKey(entry, key)) continue;
    setFavoriteButtonState(node?.querySelector?.('.fav-btn'), on);
  }
}

// 云端和另一标签页可能同时增加和移除多项。只遍历已挂载的卡，并按卡片当前的真实来源判断。
export function refreshMountedFavoriteButtons() {
  for (const [index, node] of state.nodes) {
    const entry = node._entry || state.placements[index]?.entry;
    const button = node.querySelector('.fav-btn');
    if (!entry || !button) continue;
    const on = isFav(entry);
    if (button.classList.contains('on') !== on) setFavoriteButtonState(button, on);
  }
}

/* 收藏墙灯箱中先只更新星标，保留当前合成词条以支持立即反悔；灯箱关闭时
   再统一重建背景列表，避免“取消后词条永久从合成 codex 消失”而无法重新收藏。 */
export function flushDeferredFavoritesViewRefresh(options = { transition: 'filter' }) {
  if (!deferredFavoritesViewRefresh) return false;
  deferredFavoritesViewRefresh = false;
  refreshAfterStar(options, false);
  return true;
}

export async function toggleFav(e, btn, options = {}) {
  const cardRef = cardSource(e);
  // 等待写锁时可以换书或翻图。写入、按钮和撤销始终按点下时的来源，不能用新书反查旧词条。
  const book = ownerCodex(e);
  const sourceTitle = e._srcCodexTitle || book.title || '';
  const keys = favKeys(e, book);
  const k = keys[0];
  const libraryId = librarySnapshot().libraryId;
  const sameLibrary = () => librarySnapshot().libraryId === libraryId;
  const saved = () => keys.some(key => state.favs.has(key));
  const triggerCurrent = () => options.deferViewRefresh
    ? sameFavoriteKey(state.lightbox?.entry, k)
    : btn?.isConnected !== false && sameFavoriteKey(e, k);
  const outcome = await commitLibrary(draft => {
    const on = !draft.items.some(item => keys.includes(item.key));
    if (on) {
      // 快照仅为后续阶段采集；rating 不能作为访问依据，渲染仍须回源经过 access.js。
      const image = e.images?.[0];
      addLibraryItem(draft, k, {
        codexes: state.codexes,
        snap: {
          title: e.title, tags: String(e.tags || '').slice(0, 400),
          image: typeof image === 'string' ? image : (image?.path || e.image || ''),
          w: Number(image?.w || image?.width || e.imageWidth || e.width || e.thumbWidth || e.w),
          h: Number(image?.h || image?.height || e.imageHeight || e.height || e.thumbHeight || e.h), rating: e.rating,
          srcTitle: sourceTitle, rev: e.assetRev,
        },
      });
    }
    const removed = on ? null : removeLibraryItems(draft, keys);
    return { on, removed };
  });
  if (!outcome.ok || !sameLibrary()) return outcome;
  syncFavoriteKeys();
  emitFavoritesChanged(['atlas'], 'toggle');
  const on = saved();
  // 等锁期间可能已经翻页。复用的灯箱按钮由它自己的订阅按当前条目刷新。
  if (triggerCurrent()) {
    setFavoriteButtonState(btn, on);
    if (on) playFavoriteBurst(btn);
    else playFavoriteRelease(btn);
  }
  syncRenderedFavoriteButtons(k, on);
  refreshAfterStar({ transition: 'filter' }, options.deferViewRefresh);
  const action = on
    ? { label: uiText('整理'), onClick: () => sameLibrary() && favoriteActions.openOrganize([k], btn) }
    : { label: uiText('撤销'), onClick: async () => {
      const restored = await commitLibrary(draft => {
        if (libraryId !== draft.libraryId) throw new Error(uiText('收藏库已切换'));
        return favoriteActions.restoreRemoved(draft, outcome.result.removed);
      }, { changed: 'items', silent: true });
      if (!restored.ok) { toast(undoFailureMessage(restored), '!'); return false; }
      if (!sameLibrary()) return false;
      syncFavoriteKeys();
      const active = saved();
      if (triggerCurrent()) setFavoriteButtonState(btn, active);
      syncRenderedFavoriteButtons(k, active);
      await refreshAfterStar({ transition: 'filter' }, options.deferViewRefresh);
      return true;
    } };
  // 入锁之后可能撤权、屏蔽或下架。已经完成的写入仍然有效，反馈不得恢复旧内容。
  const live = e.communityId ? communitySource.peek()?.entries.find(item => item.communityId === e.communityId) : e;
  const source = findCodexMeta(book.id);
  const ref = live && { ...live, _srcCodexId: book.id };
  const visible = source && !isCodexLocked(source) && ref && !isEntryAccessBlocked(ref) && !isContentBlocked(ref);
  const label = uiText(on ? '已收藏' : '已取消收藏');
  if (on && outcome.result?.on && visible) recordCard(cardRef, true);
  toast(visible && live.title ? label + '：' + live.title : label, '✓', visible || !on ? action : undefined);
  return outcome;
}

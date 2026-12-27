import { COMMUNITY_CODEX_ID } from './community-codex.js';

// 收藏补书和开头补齐只续接当时那一份列表的搜索。新条件或来源已齐时清掉回调。
const waiting = new WeakMap();

export function rememberPendingSearch(codex, callback) {
  if (!codex) return;
  if (typeof callback === 'function') waiting.set(codex, callback);
  else waiting.delete(codex);
}

export const pendingSearchFor = codex => waiting.get(codex);

export const hasPartialFavoriteSources = codex => Boolean(codex?._sourceDirectoryTrees?.some(source => source.partial));

// 同一个来源状态供目录校验、空态、重试和搜索计时使用。失败的来源也可能包含唯一命中。
export function searchProgress(codex, mode) {
  const head = codex?._head;
  const pending = Number(codex?._siteSearchPendingSources || codex?._favoritesPendingSources) || 0;
  const favoritesFailed = mode === 'favorites' && Boolean(codex?._favoritesFailedCount);
  const missingBooks = mode === 'site' ? Number(codex?._siteSearchFailedSources) || 0 : 0;
  // 收藏键全部命中也不能证明书里的目录完整。独立保存来源状态，不伪造失败条数。
  const partial = (mode === 'site' && (missingBooks > 0 || codex?._siteSearchComplete === false))
    || (mode === 'favorites' && hasPartialFavoriteSources(codex))
    || (mode === 'codex' && (codex?.dataStatus === '发布回退数据'
      || (codex?.id === COMMUNITY_CODEX_ID && Boolean(codex.dataNotice))));
  const communityFailed = mode === 'codex' && codex?.id === COMMUNITY_CODEX_ID
    && (codex.communityStamp === 'unavailable' || Boolean(codex.dataNotice && !codex.entries?.length));
  return { head, pending, favoritesFailed, missingBooks, partial, communityFailed };
}

// 目录是否失效要看它所属的书。其它册离线不妨碍就绪来源报错，绘集的失败占位树不能证明目录已消失。
export function canVerifyDirectory(codex, sourceId, progress) {
  if (progress.head || progress.pending || progress.communityFailed) return false;
  if (!progress.favoritesFailed && !progress.partial) return true;
  if (sourceId === COMMUNITY_CODEX_ID && codex.communityStamp === 'unavailable') return false;
  return Boolean(codex._sourceDirectoryTrees?.some(source => source.codexId === sourceId && !source.partial));
}

export function searchOutcome(plan, progress, searchZh, scope, hasResults) {
  const result = { active: plan.hasActiveSearch, valid: !plan.hasErrors, scope, hasResults };
  const failed = progress.favoritesFailed || progress.communityFailed || progress.head?.status === 'failed';
  // 来源或译名读取失败时，有命中仍可用。没有命中则无法确认查空，沿用现有失败通知。
  const uncertainEmpty = !hasResults && (progress.partial || searchZh?.failed);
  if (searchZh?.pending || progress.pending || (progress.head && !failed)) result.pending = true;
  else if (failed || uncertainEmpty) result.failed = true;
  else if (progress.partial || searchZh?.failed) result.degraded = true;
  return result;
}

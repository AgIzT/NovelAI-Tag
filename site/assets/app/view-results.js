import { entryMatchesUpdateFilter } from './data.js';
import { sortCategoryEntries } from './category-order.js';
import { matchSearchPlan, rankSearchResults } from './search.js';
import { findRelatedDirectories } from './search-directories.js';
import { SINGLE_ROOT, selectStyleEntries, deduplicateStyleEntries, pickedArtistEntries, preparedArtistOrder, sortStyleEntries } from './artist-style.js';
import { pinFeatured } from './featured.js';

function byPath(entries, path, singleSection) {
  if (singleSection) return selectStyleEntries(entries, path, { deduplicate: false });
  return entries.filter(entry => path.every((segment, i) => entry.path?.[i] === segment));
}

// 单画师根目录包含每人的全部来源，只有未收窄、未经屏蔽的列表可以复用整书代表图。
function cachedArtistList(codex, visible, candidates, path, singleSection) {
  if (visible === candidates) return preparedArtistOrder(visible, codex);
  if (!singleSection || path.length !== 1) return null;
  const all = preparedArtistOrder(visible, codex);
  return all ? selectStyleEntries(all, path, { deduplicate: false }) : null;
}

// 只计算，不提交状态、写地址、画页面或上报。scope 和 order 由收藏或绘集为本次筛选提供。
// 输入的 entries 经过访问检查。先在原词条上确定范围，屏蔽后再按人选代表图。
export function calculateViewResults({
  codex, entries, plan, mode, activePath = [], updateFilter, singleSection = false,
  artistStyles = false, picked = null, favoriteKeys, blocked, collection,
  prepared, unavailableDirectory = false, directoryNodes = [], pin = pinFeatured,
}) {
  const book = mode === 'codex';
  const mergeArtists = book && artistStyles;
  const styleBrowse = mergeArtists && !plan.hasActiveSearch;
  const pickOnly = styleBrowse && picked?.size > 0;
  let candidates = entries;
  if (plan.hasActiveSearch) {
    const context = { codex, favorites: favoriteKeys };
    candidates = plan.hasErrors || unavailableDirectory ? []
      : prepared?.list || entries.filter(entry => matchSearchPlan(entry, plan, context));
  }
  // 本书与收藏搜索不继承浏览目录。全站搜索可在保留条件的同时按来源收窄。
  if (pickOnly) candidates = selectStyleEntries(candidates, [SINGLE_ROOT], { deduplicate: false });
  else if (activePath.length && (mode === 'site' || (book && !plan.hasActiveSearch))) {
    candidates = byPath(candidates, activePath, singleSection);
  }
  if (updateFilter) candidates = candidates.filter(entry => entryMatchesUpdateFilter(entry, updateFilter));
  if (collection) candidates = collection.scope(candidates);

  const remaining = candidates.filter(entry => !blocked(entry));
  const unchanged = remaining.length === candidates.length;
  const cached = styleBrowse && !pickOnly && !updateFilter && unchanged
    ? cachedArtistList(codex, entries, candidates, activePath, singleSection) : null;
  let list = cached || (mergeArtists ? deduplicateStyleEntries(remaining, codex) : remaining);
  const before = !mergeArtists ? candidates.length
    : unchanged ? list.length : deduplicateStyleEntries(candidates, codex).length;
  const blockedCount = before - list.length;

  if (book) {
    if (styleBrowse) list = cached || (pickOnly ? pickedArtistEntries(list, picked) : sortStyleEntries(list, codex));
    else list = sortCategoryEntries(list, codex?.tree, codex?.categoryOrder);
  }
  if (mode === 'favorites') list = collection.order(list);
  else {
    if (!(prepared?.ranked && mode === 'site')) list = rankSearchResults(list, plan);
    if (collection) list = collection.order(list, plan.hasActiveSearch);
  }
  if (book && !plan.hasActiveSearch && !activePath.length && !updateFilter && !pickOnly) list = pin(list, codex);

  const relatedDirectories = !plan.hasErrors && plan.positiveTerms.length
    ? findRelatedDirectories({
      codex, siteSearchView: !book, directories: directoryNodes,
      positiveTerms: plan.positiveTerms, queryText: plan.text,
    }) : [];
  const relatedDirectoryCount = Number(relatedDirectories.totalCount) || relatedDirectories.length;
  return { list, candidates, blockedCount, relatedDirectories, relatedDirectoryCount };
}

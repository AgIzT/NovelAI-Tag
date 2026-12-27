import { state } from './state.js';
import { samePath } from './utils.js';
import { isNsfwPathSegment, isR18gPath } from './access.js';
import { normalizeCodexRoutePath } from './codex-route-compat.js';
import { codexUpdateFilters, resolveUpdateFilter } from './data.js';

export const requestedUpdateFilter = route => String(route?.updateFilter || (route?.onlyNew ? 'latest' : ''));

// 浏览动作只管已经生效的路径与更新批次。输入草稿、菜单焦点和历史写入由调用方处理。
export function createBrowseState(model) {
  function setBrowsePath(path = []) {
    const next = model.favoritesView || (!model.allowR18g && isR18gPath(path)) ? [] : path;
    if (!model.activePath || !samePath(model.activePath, next)) model.activePath = [...next];
  }

  // 并册前的旧书 ID 也参与解码。当前树上的点击和画师落点已经是展示路径，无需再迁移。
  function restoreBrowsePath(path, sourceId) {
    setBrowsePath(normalizeCodexRoutePath(model.codex, path || [], sourceId));
  }

  function directoryAction(path, searching) {
    if (samePath(model.activePath, path) && (model.siteSearchView || !searching)) return '';
    return model.siteSearchView ? 'narrow' : 'clear-search';
  }

  function setReturnPath(path = [], sourceId) {
    const next = path.length ? normalizeCodexRoutePath(model.browseCodex || model.codex, path, sourceId) : [];
    model.searchReturnPath = restricted(next) ? [] : next;
  }

  function restricted(path) {
    return (!model.allowR18g && isR18gPath(path)) || (!model.allowNsfw && path?.some(isNsfwPathSegment));
  }

  function clearRestrictedPaths() {
    if (restricted(model.activePath)) setBrowsePath();
    if (restricted(model.searchReturnPath)) setReturnPath();
  }

  function setBrowseUpdate(requested = '', { toggle = false } = {}) {
    const next = model.favoritesView || model.siteSearchView || (toggle && requested === model.updateFilter)
      ? '' : resolveUpdateFilter(model.codex, requested);
    if (model.updateFilter === next) return false;
    model.updateFilter = next;
    return true;
  }

  function activeUpdateFilter() {
    if (!model.updateFilter) return null;
    return codexUpdateFilters(model.codex).find(filter => filter.id === model.updateFilter) || null;
  }

  // 清空搜索也会重新进入单画师浏览。先确定可用条件，列表计算和结果栏只读取最终值。
  function reconcileBrowseUpdate(singleSection) {
    if (!model.updateFilter) return null;
    const filter = activeUpdateFilter();
    if (filter && (!singleSection || filter.latest)) return filter;
    setBrowseUpdate();
    return null;
  }

  return { setBrowsePath, restoreBrowsePath, directoryAction, setReturnPath, clearRestrictedPaths,
    setBrowseUpdate, activeUpdateFilter, reconcileBrowseUpdate };
}

export const {
  setBrowsePath, restoreBrowsePath, directoryAction, setReturnPath, clearRestrictedPaths,
  setBrowseUpdate, activeUpdateFilter, reconcileBrowseUpdate,
} = createBrowseState(state);

import { state } from './state.js';
import { isCodexLocked, firstUnlockedCodex } from './access.js';
import { findCodexMeta, fetchCodex } from './data.js';
import { applyUrlSearchScope, commitPreparedSearch, compileSearchState, searchFilterValues, setSearchScope } from './search-state.js';
import { requestedUpdateFilter, restoreBrowsePath, setBrowseUpdate, setReturnPath } from './browse-state.js';
import { decodeCodexPathCode } from './codex-route-compat.js';
import { startBookStyles, attachArtistStyles } from './artist-style.js';

export const virtualView = () => state.favoritesView || state.siteSearchView;

function routeFor(codex, route) {
  if (!route) return null;
  if (codex.view === 'favorites') return route.favorites || route.codex === codex.id ? route : null;
  if (codex.view === 'site-search') return route.scope === 'site' ? route : null;
  return !route.codex || route.codex === codex.id || codex.aliases?.includes(route.codex) ? route : null;
}

// 首次进入、换书、恢复和退出搜索都在最后一次校验通过后同步调用。准备期间不动底书和返回位置。
export function enterView(codex, { baseCodex = codex, urlState, searchReturnPath, returning = false } = {}) {
  const route = routeFor(codex, urlState);
  const favorites = codex.view === 'favorites';
  const site = codex.view === 'site-search';
  const sourceId = route?.codex || baseCodex.id;
  // 短码要等目录树到手才能解。旧链接有明文 path 时仍按明文处理。
  const path = returning ? state.searchReturnPath
    : route?.path?.length ? route.path : decodeCodexPathCode(codex, route?.pathCode);
  state.codex = codex;
  state.browseCodex = baseCodex;
  state.favoritesView = favorites;
  state.siteSearchView = site;
  setReturnPath(site ? searchReturnPath : [], sourceId);
  restoreBrowsePath(path, route?.codex || codex.id);
  setBrowseUpdate(requestedUpdateFilter(route));
  if (!returning) {
    if (site) {
      if (!route) commitPreparedSearch();
      setSearchScope('site');
    } else applyUrlSearchScope(route);
    compileSearchState(route?.q ?? (site ? state.query : ''),
      site && !route ? state.searchFilterValues : searchFilterValues(route));
  }
  state.seenAnimated.clear();
  state.recentRandomIds = [];
  return route;
}

// 已在浏览中的数据更新不能重新应用入口参数。原书在虚拟页背后时，只替换返回目标。
export function replaceBrowseBook(book) {
  state.browseCodex = book;
}

export function replaceViewBook(book) {
  const previous = state.codex;
  state.codex = book;
  if (!virtualView()) replaceBrowseBook(book);
  return previous;
}

/* 虚拟视图的底书只是返回上下文。准备阶段只取数据，不借 loadCodex
   发布一张临时普通书；DOM、browseCodex 与返回目录都在最终 render 中提交。 */
export async function prepareViewBaseCodex(options) {
  const base = state.codex && !virtualView() ? state.codex : state.browseCodex;
  const requested = findCodexMeta(options.browseCodexId || options.urlState?.codex || '');
  if (requested && isCodexLocked(requested)) return null;
  if (base && !isCodexLocked(base) && (!requested || base.id === requested.id)) return base;
  const meta = requested || firstUnlockedCodex();
  if (!meta) return null;
  // 冷启动跨书续读和普通换书共用画风加载规则。返回目录要等展示树就绪再校验。
  const { signal } = options;
  const styles = startBookStyles(meta, signal);
  const codex = await fetchCodex(meta, { signal });
  if (styles && await styles) await attachArtistStyles(codex, { signal });
  signal?.throwIfAborted();
  return isCodexLocked(codex) ? null : codex;
}

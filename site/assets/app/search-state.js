import { t as uiText } from './ui-language.js';
import { state, normalizeSearchScope } from './state.js';
import { parseSearchQuery } from './search.js';

// f= 也是一个待纠正的条件，读链接和恢复历史都不能丢掉它。
export function searchFilterValues(route) {
  return Array.isArray(route?.searchFilters) ? route.searchFilters.map(value => String(value ?? '')) : [];
}

function hasConditions(query, filters) {
  return Boolean(String(query ?? '').trim() || (Array.isArray(filters) && filters.length));
}

export function hasActiveSearchRoute(route) {
  return hasConditions(route?.q, route?.searchFilters);
}

// 每个页面只使用下方绑定到 state 的一份。输入法和未提交的语法草稿仍由输入框保管。
export function createSearchState(model) {
  // 未输入条件时也能预选全站。首批结果提交前保留收藏墙和返回位置。
  let favoritesScope = 'favorites';
  // 草稿留在输入框。已提交但还在等来源的条件单独保存，原列表补书或撤权时只读已显示的条件。
  let pendingSearch = null;
  function requestedSearch() { return pendingSearch || model; }
  function discardPreparedSearch() { pendingSearch = null; }

  function commitPreparedSearch() {
    if (!pendingSearch) return;
    model.query = pendingSearch.query;
    model.searchFilterValues = pendingSearch.searchFilterValues;
    model.searchPlan = pendingSearch.searchPlan;
    model.searchHistorySessionId = pendingSearch.searchHistorySessionId;
    pendingSearch = null;
  }

  function compileSearchState(query = model.query, filters = model.searchFilterValues,
    { canonicalize = true, preparing = false, repaint = false } = {}) {
    const plan = parseSearchQuery(query, filters);
    const text = canonicalize && plan.canCanonicalize ? plan.canonicalQuery : String(query ?? '');
    const values = [...plan.filterValues];
    if (preparing && plan.hasActiveSearch) {
      pendingSearch = { query: text, searchFilterValues: values, searchPlan: plan,
        searchHistorySessionId: requestedSearch().searchHistorySessionId };
    } else {
      if (!repaint) discardPreparedSearch();
      model.query = text;
      model.searchFilterValues = values;
      model.searchPlan = plan;
    }
    return plan;
  }

  // 对当前这次解析补充依赖数据的部分。上一轮的错误和高亮不能沿用到新输入。
  function completeSearchPlan(plan, { unavailable, translated }) {
    if (unavailable) {
      const issue = { code: 'directory_unavailable', message: uiText('所选目录不存在、已改名或当前无权访问') };
      plan = { ...plan, issues: [...plan.issues, issue], hasErrors: true };
    }
    if (translated?.size) {
      plan = { ...plan, translatedTerms: translated,
        promptHighlightTerms: [...new Set([...plan.highlightTerms, ...[...translated.values()].flat()])] };
    }
    model.searchPlan = plan;
    return plan;
  }

  function hasActiveSearchState(search = model) {
    return hasConditions(search.query, search.searchFilterValues);
  }

  // 按钮、下一次查询和计时共用这个选择。当前已经显示的列表仍由视图本身决定。
  function currentSearchScope() {
    return model.favoritesView ? favoritesScope : model.searchScope;
  }

  // 空框保存下次搜索的偏好。有结果页时，地址、续读和反馈都以实际显示的列表为准。
  function displayedSearchScope() {
    if (model.siteSearchView) return 'site';
    if (!model.favoritesView && hasActiveSearchState()) return 'codex';
    return model.searchScope;
  }

  function shouldSearchSite() {
    return currentSearchScope() === 'site' && hasActiveSearchState(requestedSearch());
  }

  function nextSearchScope() {
    if (currentSearchScope() !== 'site') return 'site';
    return model.favoritesView ? 'favorites' : 'codex';
  }

  function setSearchScope(scope) {
    if (model.favoritesView) favoritesScope = scope === 'site' ? 'site' : 'favorites';
    if (scope !== 'favorites') model.searchScope = normalizeSearchScope(scope);
  }

  function applyUrlSearchScope(route) {
    // 收藏内搜索由 fav=1 确定。旧链接即使还带 scope=site，也不应跳出收藏。
    favoritesScope = 'favorites';
    if (route?.scope === 'site' || route?.scope === 'codex') model.searchScope = route.scope;
    // 旧普通搜索链接没有 scope 时一直是本书搜索。
    else if (!route?.favorites && hasActiveSearchRoute(route)) model.searchScope = 'codex';
  }

  function setSearchSession(id, { preparing = false } = {}) {
    if (preparing && pendingSearch) pendingSearch.searchHistorySessionId = String(id || '');
    else model.searchHistorySessionId = String(id || '');
  }

  return {
    compileSearchState, completeSearchPlan, requestedSearch, commitPreparedSearch, discardPreparedSearch,
    hasActiveSearchState, shouldSearchSite, currentSearchScope, displayedSearchScope, nextSearchScope,
    setSearchScope, applyUrlSearchScope, setSearchSession,
  };
}

export const {
  compileSearchState, completeSearchPlan, requestedSearch, commitPreparedSearch, discardPreparedSearch,
  hasActiveSearchState, shouldSearchSite, currentSearchScope, displayedSearchScope, nextSearchScope,
  setSearchScope, applyUrlSearchScope, setSearchSession,
} = createSearchState(state);

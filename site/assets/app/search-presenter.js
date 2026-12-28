import { uiMsg } from './ui-language.js';
import { t as uiText, uiCount } from './ui-language.js';
import { state } from './state.js';
import { isCodexLocked } from './access.js';
import { findCodexMeta } from './data.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { parseSearchFilter, splitSearchPhrases } from './search.js';
import { currentSearchScope } from './search-state.js';
import { listSearchDirectories } from './search-directories.js';
import { renderRelatedDirectories, renderSearchFilters, renderSearchStatus } from './search-ui.js';
import { virtualView } from './view-state.js';

let searchDirectoryOptionCache = { directories: null, sourceView: false, options: [] };

function searchDirectoryOptions(directories) {
  const sourceView = Boolean(virtualView());
  if (searchDirectoryOptionCache.directories === directories
    && searchDirectoryOptionCache.sourceView === sourceView) {
    return searchDirectoryOptionCache.options;
  }
  const options = directories.map(item => ({
    ...item,
    value: item.id,
    label: sourceView ? `${item.codexTitle} · ${item.breadcrumb}` : item.breadcrumb,
  }));
  searchDirectoryOptionCache = { directories, sourceView, options };
  return options;
}

function searchFilterViewModels(directoryOptions) {
  return state.searchFilterValues.map(rawValue => {
    const parsed = parseSearchFilter(rawValue);
    if (!parsed.filter) {
      const raw = String(rawValue ?? '');
      return {
        field: 'invalid',
        invalid: true,
        issue: parsed.issues[0],
        label: uiMsg('无效条件：{0}', raw || uiText('（空值）')),
        value: raw,
      };
    }
    const filter = { ...parsed.filter };
    if (filter.field === 'directory') {
      const option = directoryOptions.find(item => item.codexId === filter.codexId && item.pathCode === filter.pathCode);
      if (option) filter.valueLabel = option.label;
    }
    return filter;
  });
}

export function renderSearchExperience({ plan, directoryNodes, searchZh, progress, relatedDirectories, relatedDirectoryCount }) {
  const directoryOptions = plan.hasActiveSearch ? searchDirectoryOptions(directoryNodes) : [];
  const active = Boolean(plan?.hasActiveSearch);
  renderSearchFilters({
    filters: searchFilterViewModels(directoryOptions),
    queryConditions: plan?.queryConditions,
    issues: plan.issues,
    activeCount: (plan?.queryConditions?.length || 0) + state.searchFilterValues.length,
    hasActiveSearch: active,
    // 普通浏览不需要先扫几万条生成一个还没打开的筛选下拉框。
    directoryOptions: active ? directoryOptions : () => searchDirectoryOptions(listSearchDirectories({
      entries: isCodexLocked(state.codex) ? [] : state.codex?.entries || [],
      codex: state.codex, sourceView: virtualView(),
    })),
  });
  renderRelatedDirectories(relatedDirectories, { totalCount: relatedDirectoryCount });
  // 读取中不报零命中，也不把还没到的目录判作用户输错。
  const pending = (active || state.siteSearchView) && progress.pending;
  const head = active && progress.head;
  const { missingBooks, partial } = progress;
  const zhNotice = searchZh?.pending ? uiText('正在补充中文对照匹配…')
    : (searchZh?.failed ? uiText('部分中文对照未加载。') : '');
  const missingNotice = missingBooks ? uiMsg('结果不完整：{0} 本法典没有加载完。', missingBooks)
    : partial && !pending ? uiText('部分来源尚未加载完整。') : '';
  const retryActions = [];
  if (partial && state.siteSearchView) retryActions.push({ id: 'reload-site-search', label: uiText('重新加载') });
  if (searchZh?.failed && !searchZh.pending) retryActions.push({ id: 'retry-search-zh', label: uiText('重试中文对照') });
  if (head && !plan?.hasErrors && !state.list.length) {
    // 还没查完不能说没有结果；底部和列表位置已经写着在加载
    renderSearchStatus(null);
  } else if (pending && !plan?.hasErrors) {
    const last = state.codex._siteSearchLastTitle;
    const message = last ? uiText('正在搜索「{book}」…').replace('{book}', () => last) : uiCount('正在搜索剩余 {count} 本法典…', pending);
    renderSearchStatus({
      kind: 'info', pending: true,
      message: state.list.length ? uiText('已显示部分结果，') + message : message,
      detail: zhNotice,
    });
  } else if (plan?.hasErrors) {
    renderSearchStatus({
      kind: 'error',
      message: uiText('查询条件有误。'),
      detail: plan.issues.map(issue => issue.message).filter(Boolean).join('；'),
      actions: [{ id: 'clear-all', label: uiText('清空整个搜索'), primary: true }],
    });
  } else if (active && progress.favoritesFailed) {
    renderSearchStatus({ kind: 'info', message: uiText('部分收藏还未读到，可在上方重试。'), detail: zhNotice });
  } else if (active && state.list.length === 0) {
    if (progress.communityFailed) {
      renderSearchStatus(null);
      return;
    }
    const count = relatedDirectoryCount;
    const siteEmpty = state.siteSearchView && !partial && !zhNotice && !count && findCodexMeta(COMMUNITY_CODEX_ID);
    const actions = retryActions.map((action, index) => ({ ...action, primary: index === 0 }));
    if (splitSearchPhrases(plan)) actions.push({ id: 'split-phrases', label: uiText('拆词搜索') });
    if (state.searchFilterValues.length) actions.push({ id: 'clear-filters', label: uiText('清除筛选条件') });
    actions.push({ id: 'clear-all', label: uiText('清空整个搜索'), primary: !retryActions.length });
    if (currentSearchScope() !== 'site' && !state.siteSearchView) actions.push({ id: 'scope-site', label: uiText('切换到全站搜索') });
    if (siteEmpty) {
      const query = state.query.trim();
      renderSearchStatus({
        kind: 'empty',
        title: query ? uiText('法典与共创里暂时没有「{query}」').replace('{query}', () => query) : uiText('法典与共创里暂时没有符合筛选条件的作品'),
        actions,
      });
      return;
    }
    renderSearchStatus({
      kind: 'empty',
      message: missingBooks
        ? uiMsg('已加载的法典里没有结果，还有 {0} 本没有加载完。', missingBooks)
        : (zhNotice || partial ? uiText('已加载的数据中没有匹配结果。') : uiMsg('0 条图片结果{0}。', count ? uiMsg('，找到 {0} 个相关目录', count) : '')),
      detail: [!missingBooks && missingNotice, zhNotice, count ? uiText('可打开下方相关目录，或调整搜索条件。')
        : (partial || zhNotice ? '' : uiText('调整关键词或减少筛选条件。'))].filter(Boolean).join(' '),
      actions,
      pending: Boolean(searchZh?.pending),
    });
  } else if (active && (partial || zhNotice)) {
    renderSearchStatus({
      kind: 'info',
      message: [missingNotice, zhNotice].filter(Boolean).join(' '),
      actions: retryActions,
      pending: Boolean(searchZh?.pending),
    });
  } else {
    renderSearchStatus(null);
  }
}

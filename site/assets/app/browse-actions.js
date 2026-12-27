import { state, SEARCH_SCOPE_STORAGE_KEY } from './state.js';
import { $ } from './utils.js';
import { setBrowsePath, setBrowseUpdate } from './browse-state.js';
import { virtualView } from './view-state.js';
import { hasActiveSearchState } from './search-state.js';
import { codexUpdateFilters } from './data.js';
import { SINGLE_ROOT, STYLE_CODEX_ID, inSingleSection, setArtistDivision } from './artist-style.js';
import { encodePathCode } from './path-code.js';
import { writePreference } from './preferences-storage.js';

// 普通书跳转需要同时协调目录、筛选和历史。数据就绪后才交还给调用方更新控件。
export function createBrowseActions({ loadCodex, applyFilter, renderTree, syncUrlState, saveScope = writePreference }) {
  async function openRelatedDirectory(item, options = {}) {
    const codexId = String(item?.codexId || '').trim();
    const path = Array.isArray(item?.path) ? item.path.map(part => String(part || '').trim()).filter(Boolean) : [];
    if (!codexId || !path.length) return;
    // 来源目录不在画风展示树中；主动点选建议时，用现有精确目录筛选保留来源范围。
    const sourceDirectory = codexId === STYLE_CODEX_ID && path[0] === SINGLE_ROOT && path.length > 1;
    const filters = sourceDirectory ? [`dir:${codexId}:${encodePathCode(path)}`] : [];
    let rendered = false;
    await loadCodex(codexId, {
      // 准备或取消期间保留旧搜索，成功时仍由普通书的 urlState 一次设置筛选和范围。
      activate: () => {
        if (!saveScope(SEARCH_SCOPE_STORAGE_KEY, 'codex')) return false;
      },
      onViewRendered: () => { rendered = true; },
      urlState: { codex: codexId, path: sourceDirectory ? [SINGLE_ROOT] : path, q: '', searchFilters: filters, scope: 'codex' },
      historyMode: options.historyMode || 'push',
      transition: 'route',
      consumeLayer: options.consumeLayer !== false,
      parentScrollY: options.parentScrollY ?? Math.max(0, window.scrollY || 0),
    });
    if (!rendered) return;
    requestAnimationFrame(() => {
      const result = $('#resultInfo');
      if (!result || state.codex?.id !== codexId || virtualView()) return;
      result.tabIndex = -1;
      result.focus({ preventScroll: true });
    });
  }

  /* 更新时间线的行点击：换书 + 落到该批次的筛选，等于替用户按了一次结果栏里的
     「NEW x.xx更新」。换书时把批次当作路由状态交给 loadCodex（换书本身会重置 updateFilter），
     首次渲染就落在这一批——换书接力只落地一次，不会刚显影完又整屏换一遍。同一本书直接改筛选。 */
  async function openUpdateBatch({ codexId, batchId, consumeLayer = false }) {
    if (!codexId || !batchId) return;
    const sameCodex = state.codex?.id === codexId && !state.favoritesView && !state.siteSearchView;
    if (!sameCodex) {
      await loadCodex(codexId, {
        historyMode: 'push', transition: 'route', consumeLayer, urlState: { codex: codexId, updateFilter: batchId },
      });
      return;
    }
    // 从全站更新时间线点开往期批次时，和换书一样看全书的那批更新。
    if (inSingleSection() && !hasActiveSearchState()
      && codexUpdateFilters(state.codex).some(filter => filter.id === batchId && !filter.latest)) {
      setBrowsePath();
      renderTree();
    }
    setBrowseUpdate(batchId);
    applyFilter({ resetScroll: true, transition: 'filter' });
    syncUrlState({ historyMode: 'push', transition: 'route', consumeLayer });
  }

  function changeArtistDivision(mode) {
    if (setArtistDivision(state.codex, mode)) refreshArtistDirectory();
  }

  // 切换画师分法和进入 / 退出本机编辑都会更换展示树，旧树的深层选择不再适用。
  function refreshArtistDirectory() {
    if (state.activePath[0] === SINGLE_ROOT && state.activePath.length > 1) setBrowsePath([SINGLE_ROOT]);
    renderTree();
    applyFilter({ resetScroll: true });
    syncUrlState({ historyMode: 'replace' });
  }

  return { openRelatedDirectory, openUpdateBatch, changeArtistDivision, refreshArtistDirectory };
}

import { uiMsg } from './ui-language.js';
import { openUiSection, t as uiText } from './ui-language.js';
import { state, ADULT_CONFIRMATION_STORAGE_KEY, DENSITY_PRESETS, DENSITY_STORAGE_KEY, THEME_STORAGE_KEY, DEFAULT_THEME, THEMES, FONT_STORAGE_KEY, FONTS, DARK_MODE_STORAGE_KEY, LEGACY_DARK_STORAGE_KEY, DARK_MODES, NSFW_STORAGE_KEY, R18G_STORAGE_KEY, SEARCH_SCOPE_STORAGE_KEY, CARD_ZOOM_STORAGE_KEY, PAGE_GLOW_STORAGE_KEY } from './state.js';
import { normalizeDensity, densityConfig, SIDEBAR_DRAWER_MEDIA } from './state.js';
import { $, updateSearchClear, updateScrollProgress, prefersReducedMotion } from './utils.js';
import { dismissToast, toast } from './feedback.js';
import { pageVersion } from './page-version.js';
import { readPreference, writePreference, writePreferences } from './preferences-storage.js';
import { animateUi, bindChipRail, setPanelOpen, settlePanelMotion, shakeInvalid } from './ui-motion.js';
import { ATLAS_ICONS, pulseIcon } from './icons.js';
import { bindRecentClearConfirm } from './recent-clear-confirm.js';
import { setPageGlowEnabled, syncPageGlow } from './page-glow.js';
import { firstUnlockedCodex } from './access.js';
import { clearRestrictedPaths } from './browse-state.js';
import { closeBannerAbout, normalizeAboutGroup, renderCodexArchive, renderTree, randomExplore, setCodexUiActions, setUpdateFilter, updateCodexPickerState, updateReadingSpy } from './codex-ui.js';
import { openBlockingManager, refreshBlockingAccess } from './content-blocking-ui.js';
import { beginAtlasLayeredSearch, syncUrlState } from './router.js';
import { parseSearchFilter, parseSearchQuery, removeSearchQueryTerm, serializeSearchFilter, splitSearchPhrases } from './search.js';
import { compileSearchState, requestedSearch, currentSearchScope, hasActiveSearchState, nextSearchScope, setSearchScope, setSearchSession } from './search-state.js';
import { closeSearchFilterPanel, renderSearchStatus, setSearchUiActions, setupSearchUi } from './search-ui.js';
import { renderHistoryPanel, resumeLastBrowse, openRecentEntry, scheduleBrowseStateSave } from './history.js';
import { captureMasonryAnchor, restoreMasonryAnchor, relayoutVisible, refreshCardPrompts, refreshCopyHints, updateVirtualCards, scheduleVirtualUpdate, scheduleRelayout, relayoutForPanelChange } from './masonry.js';
import { bindLightboxControls, refreshLightboxAccess, refreshLightboxNavigation } from './lightbox.js';
import { refreshArtistStripAccess } from './artist-strip.js';
import { isTagZhEnabled, onTagZhChange, setTagZhEnabled } from './tag-zh.js';
import { writeClipboardText } from './clipboard.js';
import { scrubClipboardFallback, showClipboardFallback } from './clipboard-fallback.js';
import { bindBackdropDismiss, bindOutsideDismiss, openMask, closeMask, registerMaskHistory, configureMask, trapFocus, topInteractionLayer, isGlobalShortcutBlocked } from './modal.js';
import { setupAnnouncements, openAnnouncementsPanel, updateAnnouncementBadge } from './announcements.js';
import { loadUpdates, renderUpdatesDigest, handleUpdateRowClick } from './updates.js';
import { setupReport, openReportDialog, refreshReportAccess } from './report.js';
import { openOnboarding, setupOnboarding } from './onboarding.js';
import { closeRelayRail, isRelayRailModal, setRelayRailLayoutActions } from './tag-relay-rail.js';
import { refreshRelayAccess } from './tag-relay.js';
import { bindResumePromptToggle, dismissResumePrompt } from './resume-prompt.js';
import {
  closeHistoryLayer,
  forgetHistoryLayer,
  getManagedHistoryEntry,
  goBackFromSearch,
  openHistoryLayer,
  registerHistoryLayer,
  retireHistoryLayer,
  scheduleHistoryScrollCheckpoint,
  topHistoryLayerId,
} from './browser-history.js';

/* 深浅色图标：统一 1.85px 线稿双色日月变形 SVG（icons.js），形状只由 body.dark 决定，
   换色时 CSS 过渡接得上且与顶栏其余线稿图标保持完全一致的视觉重量。 */
const themeMorphIcon = () => ATLAS_ICONS.theme;

const uiActions = {
  loadCodex: async () => {},
  toggleFavoritesFolders: () => false,
  openFavoritesView: async () => {},
  resumeInitialView: async () => {},
  stopFavoritesLoad: () => false,
  openSiteSearchView: async () => {},
  exitSiteSearchView: () => {},
  applyFilter: () => {},
  applySearch: async () => {},
  cancelSearchObservation: () => {},
  cancelSearchWork: () => {},
  openRelatedDirectory: async () => {},
  refreshAccessView: () => {},
};

export function setUiActions(actions = {}) {
  Object.assign(uiActions, actions);
}

/* 首次搜索可能要等全站法典异步汇总后才真正写入历史。把“首条记录是否仍待写”
   收在一个小状态机里，确保输入、chip 和范围切换共用同一份 push/replace 语义。 */
export function createSearchHistoryIntentTracker() {
  let pending = false;
  let revision = 0;
  return {
    begin({ previous, next, mobileLayered = false } = {}) {
      if (!next) pending = false;
      if (next && !previous) pending = true;
      const needsInitialHistory = Boolean(next && pending);
      const layered = Boolean(needsInitialHistory && mobileLayered);
      return {
        revision: ++revision,
        needsInitialHistory,
        layered,
        historyMode: needsInitialHistory ? (layered ? 'none' : 'push') : 'replace',
      };
    },
    settle({ revision: completed, needsInitialHistory, layered, sessionMatches, siteViewReady = true, beginLayeredSearch } = {}) {
      // 同一搜索会话内的快速切范围也会使上次操作过期，不能把收藏夹地址留给新全站列表。
      if (completed !== revision) return false;
      if (needsInitialHistory && layered && pending && sessionMatches && siteViewReady) {
        if (beginLayeredSearch?.()) pending = false;
      } else if (needsInitialHistory && !layered && sessionMatches) {
        pending = false;
      }
      return !pending;
    },
    // 未提交的语法和输入法草稿也会中止旧调用，但下一次真正提交仍需登记首条历史。
    interrupt() { revision++; },
    get pending() { return pending; },
  };
}

export function updateDensityControls() {
  for (const btn of document.querySelectorAll('[data-density]')) {
    const active = btn.dataset.density === state.density;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

const searchScopeNames = { codex: '当前法典', site: '全站', favorites: '收藏' };

export function updateSearchScopeControl() {
  const btn = $('#searchScopeBtn');
  if (!btn) return;
  const scope = currentSearchScope();
  const name = uiText(searchScopeNames[scope]);
  const text = scope === 'codex' ? uiText('本书') : name;
  let label = btn.querySelector('.search-scope-label');
  const changed = Boolean(label && label.textContent !== text);
  if (!label) {
    label = document.createElement('span');
    label.className = 'search-scope-label';
    btn.replaceChildren(label);
  }
  label.textContent = text;
  if (changed) animateUi(label, [
    { opacity: 0, translate: '0 4px' },
    { opacity: 1, translate: '0 0' },
  ], { duration: 180 });
  btn.dataset.scope = scope;
  btn.title = uiText('当前搜索范围：{scope}。点击切到{next}').replace('{scope}', name).replace('{next}', uiText(searchScopeNames[nextSearchScope()]));
  btn.setAttribute('aria-label', uiText('搜索范围：{scope}').replace('{scope}', name));
}

export function applyDensity(value, { render = true, announce = false, persist = true } = {}) {
  const next = normalizeDensity(value);
  if (persist && !writePreference(DENSITY_STORAGE_KEY, next)) return false;
  const changed = state.density !== next;
  const anchor = changed && render ? captureMasonryAnchor() : null;
  state.density = next;
  document.body.classList.remove(...Object.keys(DENSITY_PRESETS).map(k => `density-${k}`));
  document.body.classList.add(`density-${next}`);
  updateDensityControls();
  if (!changed || !render || !state.codex) return true;
  relayoutVisible({ animate: true });
  restoreMasonryAnchor(anchor);
  updateVirtualCards(true);
  updateScrollProgress();
  if (announce) toast(uiMsg('卡片密度：{0}', uiText(densityConfig().label)));
  return true;
}

// 动态加载的账号界面从更多菜单里打开弹窗前，先用它收起菜单（与动态气泡的做法一致）。
let closeMoreMenuRef = () => {};
export function closeMoreMenu(options = { historyMode: 'none' }) { closeMoreMenuRef(options); }

// 这些面板可能由点击、快捷键或历史回放开合。只观察面板自己，避免瀑布流每换一张卡
// 都要重新判断 body:has(...)。动态挂载的底部弹窗由 modal.js 统一同步。
function bindPanelStyles() {
  const menus = [$('#codexMenu'), $('#moreMenu'), $('#searchFilterPanel')].filter(Boolean);
  const sidebar = $('#sidebar');
  const settings = $('#settings');
  const peek = $('#artistPeek');
  const lightbox = $('#lightbox');
  const sync = () => {
    const body = document.body.classList;
    body.toggle('top-menu-open', menus.some(menu => !menu.hidden));
    body.toggle('sidebar-open', Boolean(sidebar && !sidebar.classList.contains('closed')));
    body.toggle('settings-open', Boolean(settings?.classList.contains('show')));
    body.toggle('artist-sheet-open', Boolean(peek?.classList.contains('is-sheet') && lightbox?.classList.contains('artist-peeking')));
  };
  sync();
  const observer = new MutationObserver(sync);
  for (const node of menus) observer.observe(node, { attributeFilter: ['hidden'] });
  for (const node of [sidebar, settings, peek, lightbox]) {
    if (node) observer.observe(node, { attributeFilter: ['class'] });
  }
}

export function bindUI() {
  setRelayRailLayoutActions({ change: relayoutForPanelChange });
  document.querySelectorAll('.settings-mask[id], .favorites-backup-mask[id]')
    .forEach(registerMaskHistory);
  let st;
  const searchInput = $('#search');
  // 首书还没落地时用户就可以输入。保留草稿和输入法状态，只延后已经提交的搜索。
  let awaitingBook = true;
  let earlySearch = document.activeElement === searchInput && searchInput.value
    ? () => scheduleSearchInput(searchInput.value) : null;
  const keepDraft = () => {
    if (awaitingBook && !state.codex) earlySearch = () => {}; // 防抖或组字仍由原事件接手
  };
  const searchClear = $('#searchClear');
  const searchExit = $('#searchExit');
  const searchScopeBtn = $('#searchScopeBtn');
  const mobileSearchBtn = $('#mobileSearchBtn');
  const mobileQuery = window.matchMedia('(max-width:600px)');
  const drawerQuery = window.matchMedia(SIDEBAR_DRAWER_MEDIA);
  const mobileSearchInertState = new Map();
  const setMobileSearchSiblingsInert = inert => {
    if (inert) {
      document.querySelectorAll('.topbar > :not(.search-wrap)').forEach(node => {
        if (mobileSearchInertState.has(node)) return;
        mobileSearchInertState.set(node, Boolean(node.inert));
        node.inert = true;
      });
      return;
    }
    mobileSearchInertState.forEach((wasInert, node) => { node.inert = wasInert; });
    mobileSearchInertState.clear();
  };
  const applySearchMode = (on, { focus = false, restoreButton = false } = {}) => {
    const shouldOpen = on && mobileQuery.matches;
    document.body.classList.toggle('search-mode', shouldOpen);
    setMobileSearchSiblingsInert(shouldOpen);
    if (shouldOpen) {
      setTopbarHidden(false);
      if (focus) requestAnimationFrame(() => searchInput.focus());
    } else {
      searchInput.blur();
      if (restoreButton) mobileSearchBtn?.focus({ preventScroll: true });
    }
  };
  registerHistoryLayer('mobile-search', {
    isOpen: () => document.body.classList.contains('search-mode'),
    open: () => applySearchMode(true),
    close: () => {
      closeSearchFilterPanel();
      applySearchMode(false, { restoreButton: mobileQuery.matches });
    },
  });
  const setSearchMode = (on, { focus = false, restoreButton = false, historyMode = on ? 'push' : 'back' } = {}) => {
    if (!mobileQuery.matches) {
      applySearchMode(false, { restoreButton });
      return;
    }
    const replaceLayer = on && topHistoryLayerId() === 'banner-about';
    if (replaceLayer) closeBannerAbout();
    if (!on && historyMode !== 'none' && closeHistoryLayer('mobile-search')) return;
    applySearchMode(on, { focus, restoreButton });
    if (historyMode === 'none') return;
    if (on) openHistoryLayer('mobile-search', { mode: replaceLayer || historyMode === 'replace' ? 'replace' : 'push' });
    else forgetHistoryLayer('mobile-search');
  };
  const nextSearchSessionId = () => `search-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const searchHistoryIntent = createSearchHistoryIntentTracker();
  const applySearchConditions = async ({ query = requestedSearch().query, filterValues = requestedSearch().searchFilterValues } = {},
    { canonicalize = true, startedAt = performance.now() } = {}) => {
    uiActions.cancelSearchObservation();
    if (awaitingBook && !state.codex) {
      earlySearch = () => applySearchConditions({ query, filterValues }, { canonicalize, startedAt });
      return parseSearchQuery(query, filterValues);
    }
    const parentScrollY = Math.max(0, window.scrollY || 0);
    const scope = currentSearchScope();
    const previous = hasActiveSearchState(requestedSearch());
    const plan = compileSearchState(query, filterValues, { canonicalize, preparing: true });
    const next = plan.hasActiveSearch;
    searchInput.value = requestedSearch().query;
    updateSearchClear();
    const firstQuery = Boolean(next && !previous);
    if (firstQuery) {
      setSearchSession(nextSearchSessionId(), { preparing: true });
    }
    // 全站法典异步汇总期间，较早查询可能被更新查询取消。直到某一轮真正写入首条
    // search 记录前，后续查询也必须保留 push 意图，不能提前退化成 replace。
    const historyIntent = searchHistoryIntent.begin({
      previous,
      next,
      mobileLayered: mobileQuery.matches && topHistoryLayerId() === 'mobile-search',
    });
    const { needsInitialHistory, layered, historyMode } = historyIntent;
    if (!next) uiActions.cancelSearchWork();
    if (!next && previous && !mobileQuery.matches && goBackFromSearch()) return plan;
    const sessionId = requestedSearch().searchHistorySessionId || getManagedHistoryEntry()?.sessionId || undefined;
    await uiActions.applySearch({
      interactive: true,
      startedAt, clearTiming: previous && !next,
      timingScope: scope,
      resetScroll: true,
      transition: next ? 'search' : 'route',
      historyMode,
      sessionId,
      parentScrollY,
    });
    searchHistoryIntent.settle({
      ...historyIntent,
      sessionMatches: layered
        ? sessionId === state.searchHistorySessionId
        : getManagedHistoryEntry()?.sessionId === sessionId,
      siteViewReady: scope !== 'site' || state.siteSearchView,
      beginLayeredSearch: () => beginAtlasLayeredSearch(sessionId),
    });
    if (!next && !getManagedHistoryEntry()?.sessionId) setSearchSession('');
    return plan;
  };
  const pendingSyntax = value => {
    const raw = String(value || '').replace(/[：]/g, ':').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    if (!raw || /\s$/.test(raw)) return false;
    const plan = parseSearchQuery(raw, state.searchFilterValues);
    if (plan.issues.some(issue => issue.code === 'unclosed_quote')) return true;
    const field = '(?:title|标题|prompt|prompts|tag|tags|标签|正向|提示词|negative|neg|负面|负面词|note|备注|raw|rawtag|rawtags|原始|原始词|author|作者|codex|book|source|法典|书|type|类型|path|路径|目录|has|image|图片|fav|favorite|favourite|收藏|dir|directory)';
    const valuePattern = '(?:"[^"]*"|\'[^\']*\'|[^\\s]*)';
    return new RegExp(`(?:^|\\s)-?${field}:${valuePattern}$`, 'i').test(raw)
      || /(?:^|\s)-(?:"[^"]*"|'[^']*'|[^\s]+)$/.test(raw);
  };
  let searchComposing = false;
  const changeSearchScope = async next => {
    if (searchComposing) return;
    if (next !== 'favorites' && !writePreference(SEARCH_SCOPE_STORAGE_KEY, next)) return;
    setSearchScope(next);
    updateSearchScopeControl();
    if (hasActiveSearchState(requestedSearch())) await applySearchConditions();
    else if (!state.favoritesView) syncUrlState({ historyMode: 'replace' });
  };
  updateSearchScopeControl();
  if (searchScopeBtn) {
    searchScopeBtn.onclick = () => {
      void changeSearchScope(nextSearchScope());
      searchInput.focus();
    };
  }
  mobileSearchBtn?.addEventListener('click', () => setSearchMode(true, { focus: true }));
  searchExit?.addEventListener('click', () => setSearchMode(false, { restoreButton: true }));
  if (mobileQuery.addEventListener) {
    mobileQuery.addEventListener('change', ev => {
      if (ev.matches) {
        if (document.body.classList.contains('search-filters-open')) {
          setSearchMode(true, { historyMode: 'push' });
        }
      } else {
        const searchWasOpen = document.body.classList.contains('search-mode');
        closeSearchFilterPanel();
        applySearchMode(false);
        if (searchWasOpen) closeHistoryLayer('mobile-search');
        else forgetHistoryLayer('mobile-search');
      }
    });
  }
  const scheduleSearchInput = (value, { commitSyntax = /\s$/.test(String(value || '')), startedAt = performance.now() } = {}) => {
    clearTimeout(st);
    st = setTimeout(() => {
      if (searchComposing || searchInput.value !== value) return;
      if (!commitSyntax && pendingSyntax(value)) {
        renderSearchStatus({ kind: 'info', message: uiText('继续输入，或按 Enter 添加筛选条件') });
        return;
      }
      if (value.trim()) {
        if (!state.siteSearchView) document.querySelectorAll('.tree-row.active').forEach(r => r.classList.remove('active'));   // 全站搜索保留目录收窄的高亮
      } else if (!state.siteSearchView) {
        renderTree();
      }
      void applySearchConditions({ query: value }, { canonicalize: commitSyntax || !pendingSyntax(value), startedAt });
    }, 180);
  };
  searchInput.addEventListener('compositionstart', () => {
    searchComposing = true;
    keepDraft();
    searchHistoryIntent.interrupt();
    uiActions.cancelSearchObservation();
    uiActions.cancelSearchWork(true);
    clearTimeout(st);
  });
  searchInput.addEventListener('compositionend', e => {
    searchComposing = false;
    updateSearchClear();
    scheduleSearchInput(e.currentTarget.value, { startedAt: e.timeStamp });
  });
  searchInput.oninput = e => {
    keepDraft();
    searchHistoryIntent.interrupt();
    uiActions.cancelSearchObservation();
    uiActions.cancelSearchWork(true);
    updateSearchClear();
    if (searchComposing || e.isComposing) {
      clearTimeout(st);
      return;
    }
    // 从本次输入发生算起，包括主线程等待和防抖。输入法组合中、被替换的输入不参与。
    scheduleSearchInput(e.target.value, { startedAt: e.timeStamp });
  };
  searchInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || searchComposing || event.isComposing) return;
    event.preventDefault();
    clearTimeout(st);
    // 按回车时条件写错了，搜索框摇一下；边打边搜的中途不摇，写到一半的条件本来就不完整
    void applySearchConditions({ query: searchInput.value }, { canonicalize: true }).then(() => {
      if (state.searchPlan?.hasErrors) shakeInvalid(searchInput.closest('.search-wrap') || searchInput);
    }, () => {});
  });
  searchInput.addEventListener('blur', () => {
    if (searchComposing || searchInput.value === requestedSearch().query) return;
    clearTimeout(st);
    void applySearchConditions({ query: searchInput.value }, { canonicalize: true });
  });
  searchInput.addEventListener('paste', () => {
    clearTimeout(st);
    setTimeout(() => {
      clearTimeout(st); // input 事件会安排一次防抖；粘贴完成后只提交这一轮，避免重复 replace/render
      if (!searchComposing) void applySearchConditions({ query: searchInput.value }, { canonicalize: true });
    }, 0);
  });
  if (searchClear) {
    searchClear.onclick = () => {
      if (!searchInput.value) return;
      clearTimeout(st);
      searchInput.value = '';
      updateSearchClear();
      void applySearchConditions({ query: '' });
      searchInput.focus();
    };
  }

  const normalizedFilterValue = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
  const addSearchFilter = async candidate => {
    const parsed = parseSearchFilter(candidate);
    if (!parsed.filter) throw new Error(parsed.issues[0]?.message || uiText('筛选条件无效'));
    const nextFilter = parsed.filter;
    const serialized = serializeSearchFilter(nextFilter);
    let values = [...requestedSearch().searchFilterValues];
    const parsedValues = values.map(value => parseSearchFilter(value));
    if (parsedValues.some(item => item.filter && serializeSearchFilter(item.filter) === serialized)) return true;
    const singleValueFields = new Set(['directory', 'has', 'fav', 'codex', 'type']);
    if (singleValueFields.has(nextFilter.field)) {
      values = values.filter((value, index) => parsedValues[index].filter?.field !== nextFilter.field);
    } else {
      const conflict = parsedValues.some(item => item.filter
        && item.filter.field === nextFilter.field
        && item.filter.op !== nextFilter.op
        && normalizedFilterValue(item.filter.value) === normalizedFilterValue(nextFilter.value));
      if (conflict) throw new Error(uiText('同一个条件不能同时包含和排除'));
    }
    values.push(serialized);
    await applySearchConditions({ filterValues: values });
    return true;
  };
  const removeSearchFilter = async (filter, index) => {
    const values = [...requestedSearch().searchFilterValues];
    const value = filter?.invalid ? String(filter.value ?? '') : serializeSearchFilter(filter);
    // 全站索引尚在加载时，前一次删除已改状态而 chips 可能还未重绘；按身份复核旧索引。
    const currentIndex = values[index] === value ? index : values.indexOf(value);
    if (currentIndex < 0) return;
    values.splice(currentIndex, 1);
    await applySearchConditions({ filterValues: values });
  };
  const removeQueryTerm = async value => {
    if (searchComposing) return;
    clearTimeout(st);
    const query = removeSearchQueryTerm(searchInput.value, value);
    await applySearchConditions({ query });
  };
  const clearAllSearch = async () => {
    clearTimeout(st);
    searchInput.value = '';
    await applySearchConditions({ query: '', filterValues: [] });
    closeSearchFilterPanel();
  };
  setSearchUiActions({
    addFilter: addSearchFilter,
    removeFilter: removeSearchFilter,
    removeQueryTerm,
    clearAll: clearAllSearch,
    useExample: async query => {
      if (searchComposing) return;
      clearTimeout(st);
      const combined = [searchInput.value.trim(), String(query || '').trim()].filter(Boolean).join(', ');
      searchInput.value = combined;
      await applySearchConditions({ query: combined }, { canonicalize: true });
    },
    openRelatedDirectory: async item => {
      closeSearchFilterPanel();
      await uiActions.openRelatedDirectory(item);
    },
    runStatusAction: async action => {
      if (action?.id === 'split-phrases') {
        if (searchComposing) return;
        clearTimeout(st);
        const plan = parseSearchQuery(searchInput.value, requestedSearch().searchFilterValues);
        const query = splitSearchPhrases(plan);
        if (query) await applySearchConditions({ query, filterValues: plan.filterValues }, { canonicalize: true });
      } else if (action?.id === 'clear-filters') {
        await applySearchConditions({ filterValues: [] });
      } else if (action?.id === 'clear-all') {
        await clearAllSearch();
      } else if (action?.id === 'scope-site') {
        await changeSearchScope('site');
      } else if (action?.id === 'reload-site-search') {
        // 结束本轮后再试缺失来源，已投影的静态书走缓存。
        uiActions.cancelSearchWork();
        await applySearchConditions();
      } else if (action?.id === 'retry-search-zh' && !searchComposing && searchInput.value === state.query) {
        uiActions.applyFilter({ retrySearchZh: true });
      }
    },
  });
  setupSearchUi();

  const updateFilterControls = $('#updateFilterControls');
  if (updateFilterControls) {
    updateFilterControls.onclick = event => {
      const btn = event.target.closest?.('[data-update-filter]');
      if (!btn || !updateFilterControls.contains(btn)) return;
      setUpdateFilter(btn.dataset.updateFilter, { toggle: true });
    };
  }
  $('#onlyFav').onchange = e => {
    if (e.target.checked) {
      pulseIcon(e.target.closest?.('.filter-btn'), 'is-popping', 460);
      uiActions.openFavoritesView();
    } else {
      if (!state.favoritesView && uiActions.stopFavoritesLoad() && state.codex) return;
      if (!state.codex) {
        uiActions.resumeInitialView();
        return;
      }
      const target = state.browseCodex?.id || firstUnlockedCodex()?.id || state.codex.id;
      if (target) uiActions.loadCodex(target, { historyMode: 'push', transition: 'route' });
    }
  };

  const themeBtn = $('#themeBtn');
  const themeMenuBtn = $('#themeMenuBtn');
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  /* 深浅色三档：auto 跟随系统，light / dark 是用户拍板。
     旧版只有 fadian-dark 布尔值——读到它就迁成对应的显式档，老用户手感一点不变；
     只有从没设置过的新访客才落到 auto。 */
  const readDarkMode = () => {
    const saved = readPreference(DARK_MODE_STORAGE_KEY);
    if (DARK_MODES.some(m => m.id === saved)) return saved;
    const legacy = readPreference(LEGACY_DARK_STORAGE_KEY);
    return legacy === '1' ? 'dark' : legacy === '0' ? 'light' : 'auto';
  };
  let darkMode = readDarkMode();
  const applyTheme = (mode, { persist = true } = {}) => {
    const next = DARK_MODES.some(m => m.id === mode) ? mode : 'auto';
    const d = next === 'auto' ? systemDark.matches : next === 'dark';
    if (persist && !writePreferences([
      { key: DARK_MODE_STORAGE_KEY, value: next },
      { key: LEGACY_DARK_STORAGE_KEY, value: d ? '1' : '0' },
    ])) return false;
    darkMode = next;
    document.body.classList.toggle('dark', d);
    document.documentElement.style.colorScheme = d ? 'dark' : 'light';   // 滚动条等原生控件跟随深浅色
    const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (colorSchemeMeta) colorSchemeMeta.content = next === 'auto' ? 'light dark' : (d ? 'dark' : 'light');
    const label = uiText(d ? '切换浅色模式' : '切换深色模式');
    if (!themeBtn.querySelector('.theme-morph')) themeBtn.innerHTML = themeMorphIcon();
    themeBtn.setAttribute('aria-label', label);
    if (themeMenuBtn) {
      // 只换文字、不重建图标，变形过渡才接得上；还没建过（或节点不全）就整块写一次
      const text = themeMenuBtn.querySelector('.theme-morph') && themeMenuBtn.querySelector('b');
      if (text) text.textContent = label;
      else {
        themeMenuBtn.innerHTML = `${themeMorphIcon()}<span><b></b></span>`;
        const caption = themeMenuBtn.querySelector('b');
        if (caption) caption.textContent = label;
      }
    }
    for (const b of document.querySelectorAll('#darkModeControl [data-dark-mode]'))
      b.setAttribute('aria-pressed', b.dataset.darkMode === darkMode ? 'true' : 'false');
    syncPageGlow();
    return true;
  };
  /* 圆形扩散换肤（2026-11-19 原型方案 D）：新主题从被点的按钮处画圆铺满整屏，图标同时日月变形。
     只给用户亲手点的翻面；进站、跟随系统、设置里的三档选择都直接换。applyTheme 纯同步，不会把等待包进过渡。
     vt-theme 只存活于本次过渡：root 关掉默认交叉淡化，顶栏 / 横幅退出独立成组（理由同 vt-codex），
     整页只剩 root 一层，圆才能把整屏一起揭开。减弱动态效果、motion-off、老浏览器、起点不可见 → 直接换。 */
  let themeTransition = null;   // 连点时新过渡会顶掉旧的；只有最后一次负责摘掉 vt-theme
  const revealTheme = (origin, apply) => {
    const root = document.documentElement;
    const rect = origin?.getBoundingClientRect();
    if (!rect?.width || typeof document.startViewTransition !== 'function'
      || prefersReducedMotion() || root.classList.contains('motion-off')) { apply(); return; }
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.classList.add('vt-theme');
    const vt = themeTransition = document.startViewTransition(apply);
    vt.ready.then(() => root.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 650, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' },
    )).catch(() => {});
    vt.finished.catch(() => {}).finally(() => {
      if (themeTransition !== vt) return;
      themeTransition = null;
      root.classList.remove('vt-theme');
    });
  };
  /* 非扩散换肤 1 帧防闪锁（借鉴 hub #8）：从设置抽屉切皮肤/深浅色或跟随系统变色时，
     短挂 1 帧 html.theme-instant 禁掉各元素不同步的过渡，整页齐刷刷切完，不拖影。 */
  const withInstantThemeLock = fn => {
    const root = document.documentElement;
    if (!root?.classList || prefersReducedMotion() || root.classList.contains('motion-off')) return fn();
    root.classList.add('theme-instant');
    let result;
    try {
      result = fn();
    } finally {
      void root.offsetWidth;
      requestAnimationFrame(() => root.classList.remove('theme-instant'));
    }
    return result;
  };
  /* 顶栏按钮只管「现在翻到反面」，按下就脱离 auto——用户点它要的是确定结果，不是继续跟系统走 */
  const toggleTheme = origin => revealTheme(origin, () => applyTheme(document.body.classList.contains('dark') ? 'light' : 'dark'));
  themeBtn.onclick = () => toggleTheme(themeBtn);
  applyTheme(darkMode, { persist: false });
  // 其它页面只读旧布尔键；首次 auto 也同步派生结果，不改三档偏好。
  writePreference(LEGACY_DARK_STORAGE_KEY, document.body.classList.contains('dark') ? '1' : '0', { announce: false });
  systemDark.addEventListener('change', () => {
    if (darkMode === 'auto') {
      withInstantThemeLock(() => applyTheme('auto', { persist: false }));
      // 系统变化不改 auto 偏好；404 和审核页的旧镜像尽力跟随。
      writePreference(LEGACY_DARK_STORAGE_KEY, systemDark.matches ? '1' : '0', { announce: false });
    }
  });
  for (const b of document.querySelectorAll('#darkModeControl [data-dark-mode]')) {
    b.onclick = () => {
      if (withInstantThemeLock(() => applyTheme(b.dataset.darkMode))) toast(uiMsg('深浅色：{0}', uiText(DARK_MODES.find(m => m.id === darkMode).name)));
    };
  }

  /* 界面风格（换肤）：与深浅色正交；默认梦境，旧紫调空值也回退到梦境。 */
  const applySkin = (id, { persist = true } = {}) => {
    const t = THEMES.find(x => x.id === id) || THEMES[0];
    if (persist && !writePreference(THEME_STORAGE_KEY, t.id)) return null;
    for (const x of THEMES) if (x.id) document.body.classList.remove('theme-' + x.id);
    if (t.id) document.body.classList.add('theme-' + t.id);
    for (const b of document.querySelectorAll('#themeControl [data-theme]'))
      b.setAttribute('aria-pressed', b.dataset.theme === t.id ? 'true' : 'false');
    syncPageGlow();
    return t;
  };
  for (const b of document.querySelectorAll('#themeControl [data-theme]'))
    b.onclick = () => { const selected = withInstantThemeLock(() => applySkin(b.dataset.theme)); if (selected) toast(uiMsg('界面风格：{0}', uiText(selected.name))); };
  applySkin(readPreference(THEME_STORAGE_KEY, DEFAULT_THEME), { persist: false });

  /* 界面字体（换嗓子）：与配色、深浅色同样正交；默认=不加类。
     只换 UI / 展示 / 目录三支，prompt 框永远留着等宽体。 */
  const applyFont = (id, { persist = true } = {}) => {
    const f = FONTS.find(x => x.id === id) || FONTS[0];
    if (persist && !writePreference(FONT_STORAGE_KEY, f.id)) return null;
    for (const x of FONTS) if (x.id) document.body.classList.remove('font-' + x.id);
    if (f.id) document.body.classList.add('font-' + f.id);
    for (const b of document.querySelectorAll('#fontControl [data-font]'))
      b.setAttribute('aria-pressed', b.dataset.font === f.id ? 'true' : 'false');
    return f;
  };
  for (const b of document.querySelectorAll('#fontControl [data-font]'))
    b.onclick = () => { const selected = applyFont(b.dataset.font); if (selected) toast(uiMsg('站内字体：{0}', uiText(selected.name))); };
  applyFont(readPreference(FONT_STORAGE_KEY, ''), { persist: false });

  /* SD 复制模式：设置里的开关 + 顶栏常驻角标（开着才显示，点角标可关），状态存 localStorage */
  const sdToggle = $('#sdModeToggle');
  const sdBadge = $('#sdBadge');
  let sdBadgeTimer;
  const showSdBadge = (on, animate) => {
    if (!sdBadge) return;
    clearTimeout(sdBadgeTimer);
    if (on) {
      sdBadge.hidden = false;
      if (animate) void sdBadge.offsetWidth;   // 强制回流，让淡入过渡生效
      sdBadge.classList.add('show');
    } else {
      sdBadge.classList.remove('show');
      if (animate && !prefersReducedMotion()) {
        sdBadgeTimer = setTimeout(() => { sdBadge.hidden = true; }, 240);  // 等淡出动画结束再收起占位
      } else {
        sdBadge.hidden = true;
      }
    }
  };
  const applySdMode = (on, animate = true, { persist = true } = {}) => {
    if (persist && !writePreference('fadian-sdmode', on ? '1' : '0')) {
      if (sdToggle) sdToggle.checked = state.sdMode;
      return false;
    }
    const changed = state.sdMode !== on;
    state.sdMode = on;
    if (sdToggle) sdToggle.checked = on;
    document.body.classList.toggle('sd-mode', on);
    showSdBadge(on, animate);
    if (changed) refreshCardPrompts();
    return true;
  };
  if (sdToggle) sdToggle.onchange = e => applySdMode(e.target.checked);
  if (sdBadge) sdBadge.onclick = () => applySdMode(false);
  applySdMode(readPreference('fadian-sdmode') === '1', false, { persist: false });  // 初始化不做动画

  /* 点击卡片放大：电脑端点卡片改开大图；手机本来就开大图，设置行在窄屏隐藏 */
  const cardZoomToggle = $('#cardZoomToggle');
  const applyCardZoom = (on, { persist = true } = {}) => {
    if (persist && !writePreference(CARD_ZOOM_STORAGE_KEY, on ? '1' : '0')) {
      if (cardZoomToggle) cardZoomToggle.checked = state.cardZoom;
      return false;
    }
    state.cardZoom = on;
    if (cardZoomToggle) cardZoomToggle.checked = on;
    refreshCopyHints();
    return true;
  };
  if (cardZoomToggle) cardZoomToggle.onchange = e => applyCardZoom(e.target.checked);
  applyCardZoom(readPreference(CARD_ZOOM_STORAGE_KEY) === '1', { persist: false });

  /* 背景动效：作用于各皮肤的浅色档（page-glow.js）。关掉回到静态光晕；动画本身由 startup.js 启动时按同一偏好起好 */
  const pageGlowToggle = $('#pageGlowToggle');
  let pageGlowOn = readPreference(PAGE_GLOW_STORAGE_KEY) !== '0';
  const applyPageGlow = on => {
    if (!writePreference(PAGE_GLOW_STORAGE_KEY, on ? '1' : '0')) {
      if (pageGlowToggle) pageGlowToggle.checked = pageGlowOn;
      return false;
    }
    pageGlowOn = on;
    if (pageGlowToggle) pageGlowToggle.checked = on;
    setPageGlowEnabled(on);
    return true;
  };
  if (pageGlowToggle) {
    pageGlowToggle.checked = pageGlowOn;
    pageGlowToggle.onchange = e => applyPageGlow(e.target.checked);
  }

  /* tag 中文对照：设置开关与灯箱「中文对照」按钮是同一个偏好，任一处改另一处跟着变 */
  const tagZhSetting = $('#tagZhSettingToggle');
  if (tagZhSetting) {
    tagZhSetting.checked = isTagZhEnabled();
    tagZhSetting.onchange = e => {
      if (!setTagZhEnabled(e.target.checked)) e.target.checked = isTagZhEnabled();
    };
    onTagZhChange(on => { tagZhSetting.checked = on; });
  }

  for (const btn of document.querySelectorAll('[data-density]')) {
    btn.onclick = () => applyDensity(btn.dataset.density, { render: true, announce: true });
  }
  updateDensityControls();

  const sidebar = $('#sidebar');
  const sidebarBackdrop = $('#sidebarBackdrop');
  const menuBtn = $('#menuBtn');
  const savedSidebar = readPreference('fadian-sidebar');
  setPanelOpen(sidebar, savedSidebar === 'open' || (savedSidebar !== 'closed' && !drawerQuery.matches), { animate: false });
  bindPanelStyles();
  const isMobileSidebarOpen = () => drawerQuery.matches && !state.favoritesView && !sidebar.classList.contains('closed');
  const setSidebarOpenDirect = (open, { animate = true } = {}) => {
    if (sidebar.classList.contains('closed') === !open) return;
    const heldFocus = !open && sidebar.contains(document.activeElement);
    const updatePanel = () => {
      setPanelOpen(sidebar, open, { direction: 'left', animate });
      // 收起期间不读目录行的尺寸；展开时按当下阅读位置重新定位。
      if (open) requestAnimationFrame(() => updateReadingSpy());
      if (document.body.classList.contains('community-view')) {
        document.querySelector('[data-hub-drawer]')?.setAttribute('aria-expanded', String(open));
      }
    };
    if (drawerQuery.matches) updatePanel();
    else relayoutForPanelChange(updatePanel);
    if (heldFocus) menuBtn.focus({ preventScroll: true });
  };
  registerHistoryLayer('mobile-sidebar', {
    followRoute: true,
    isOpen: isMobileSidebarOpen,
    open: () => setSidebarOpenDirect(true),
    close: () => setSidebarOpenDirect(false),
  });
  const syncSidebarMode = mobile => {
    settlePanelMotion(sidebar);
    if (!mobile) {
      if (topHistoryLayerId() === 'mobile-sidebar' && !topInteractionLayer()) closeHistoryLayer('mobile-sidebar');
      else retireHistoryLayer('mobile-sidebar');
      return;
    }
    if (!isMobileSidebarOpen()) return;
    if (topInteractionLayer() || document.body.classList.contains('search-mode')) {
      setSidebarOpenDirect(false, { animate: false });
      return;
    }
    openHistoryLayer('mobile-sidebar');
  };
  drawerQuery.addEventListener?.('change', ev => syncSidebarMode(ev.matches));
  const closeMobileSidebar = ({ consumeLayer = false } = {}) => {
    if (!isMobileSidebarOpen()) return;
    if (!writePreference('fadian-sidebar', 'closed') && !consumeLayer) return;
    if (!consumeLayer && closeHistoryLayer('mobile-sidebar')) return;
    setSidebarOpenDirect(false);
    if (!consumeLayer) forgetHistoryLayer('mobile-sidebar');
  };
  setCodexUiActions({ closeMobileSidebar });
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => settlePanelMotion(sidebar));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') settlePanelMotion(sidebar);
  });
  sidebarBackdrop?.addEventListener('click', () => closeMobileSidebar());
  menuBtn.onclick = () => {
    // 收藏视图窄屏时这颗按钮唤起收藏夹抽屉；宽屏仍是折叠/展开左栏。
    if (uiActions.toggleFavoritesFolders(menuBtn)) return;
    const opening = sidebar.classList.contains('closed');
    if (drawerQuery.matches && !opening) return closeMobileSidebar();
    if (!writePreference('fadian-sidebar', opening ? 'open' : 'closed')) return;
    const replaceLayer = drawerQuery.matches && opening && topHistoryLayerId() === 'banner-about';
    if (replaceLayer) closeBannerAbout();
    setSidebarOpenDirect(opening);
    if (drawerQuery.matches) openHistoryLayer('mobile-sidebar', { mode: replaceLayer ? 'replace' : 'push' });
  };

  const moreBtn = $('#moreBtn');
  const moreMenu = $('#moreMenu');
  const aboutSub = $('#aboutMenuSub');
  const version = pageVersion();
  if (aboutSub && version) {
    aboutSub.textContent = uiText('网页版本 {version}').replace('{version}', version);
    aboutSub.classList.add('more-version');
  }
  // 账号卡（≤900px 出现在菜单顶部）里的按钮也参与上下键切换。
  const moreItems = () => [...moreMenu.querySelectorAll('.more-item, .more-account-card button')]
    .filter(item => item.offsetParent !== null);
  const closeMoreDirect = ({ focusButton = false } = {}) => {
    if (!moreMenu || moreMenu.hidden) return;
    moreMenu.hidden = true;
    moreBtn.classList.remove('open');
    moreBtn.setAttribute('aria-expanded', 'false');
    if (focusButton) moreBtn.focus({ preventScroll: true });
  };
  const openMoreDirect = ({ focus = false } = {}) => {
    closeBannerAbout();
    openUiSection(moreMenu);
    moreMenu.hidden = false;
    moreBtn.classList.add('open');
    moreBtn.setAttribute('aria-expanded', 'true');
    if (focus) requestAnimationFrame(() => moreItems()[0]?.focus());
  };
  registerHistoryLayer('more-menu', {
    isOpen: () => mobileQuery.matches && !moreMenu.hidden,
    open: () => openMoreDirect(),
    close: () => closeMoreDirect(),
  });
  const closeMore = ({ focusButton = false, historyMode = 'back' } = {}) => {
    if (mobileQuery.matches && historyMode !== 'none' && closeHistoryLayer('more-menu')) return;
    closeMoreDirect({ focusButton });
    if (mobileQuery.matches && historyMode !== 'none') forgetHistoryLayer('more-menu');
  };
  closeMoreMenuRef = closeMore;
  if (themeMenuBtn) {
    themeMenuBtn.onclick = () => {
      toggleTheme(themeMenuBtn);
      closeMore({ focusButton: true });
      moreBtn.focus({ preventScroll: true });
    };
  }
  const openMore = ({ focus = false, historyMode = 'push' } = {}) => {
    const replaceLayer = mobileQuery.matches && topHistoryLayerId() === 'banner-about';
    openMoreDirect({ focus });
    if (mobileQuery.matches && historyMode !== 'none') {
      openHistoryLayer('more-menu', { mode: replaceLayer ? 'replace' : historyMode });
    }
  };
  if (moreBtn && moreMenu) {
    moreBtn.onclick = ev => {
      ev.stopPropagation();
      if (moreMenu.hidden) openMore({ focus: true });
      else closeMore({ focusButton: true });
    };
    moreBtn.onkeydown = ev => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      openMore({ focus: true });
    };
    moreMenu.onkeydown = ev => {
      const list = moreItems();
      const i = list.indexOf(document.activeElement);
      if (ev.key === 'Escape') { ev.preventDefault(); closeMore({ focusButton: true }); }
      else if (ev.key === 'Tab') closeMore();
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); list[(i + 1 + list.length) % list.length]?.focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
      else if (ev.key === 'Home') { ev.preventDefault(); list[0]?.focus(); }
      else if (ev.key === 'End') { ev.preventDefault(); list[list.length - 1]?.focus(); }
    };
    bindOutsideDismiss([moreMenu, moreBtn], () => {
      if (!moreMenu.hidden) closeMore();
    });
  }
  setupReport();
  setupAnnouncements({
    closeMore: () => closeMore({ historyMode: 'none' }),
    historyMode: () => mobileQuery.matches ? 'replace' : 'push',
  });

  /* 顶栏动态气泡：只回答「有没有更新、多少条」，重内容一律交给下面的三页签面板。
     故意不进 openMask/history 层——它是轻量 popover，移动端点一下就该直接进面板。 */
  const announceBtn = $('#announcementsBtn');
  const updatesPopover = $('#updatesPopover');
  if (announceBtn && updatesPopover) {
    let popoverRequest = 0;
    let popoverPending = false;
    updatesPopover.inert = updatesPopover.hidden;
    const closePopover = ({ focusButton = false } = {}) => {
      popoverRequest += 1;
      popoverPending = false;
      announceBtn.removeAttribute('aria-busy');
      updatesPopover.inert = true;
      updatesPopover.hidden = true;
      announceBtn.classList.remove('open');
      announceBtn.setAttribute('aria-expanded', 'false');
      if (focusButton) announceBtn.focus({ preventScroll: true });
    };
    const openPanelAt = tab => {
      closePopover();
      openAnnouncementsPanel(announceBtn, {
        historyMode: mobileQuery.matches ? 'replace' : 'push',
        tab,
      });
    };
    announceBtn.onclick = async ev => {
      ev.stopPropagation();
      pulseIcon(announceBtn, 'is-ringing', 580);
      closeMore({ historyMode: 'none' });
      if (!updatesPopover.hidden || popoverPending) {
        closePopover({ focusButton: true });
        return;
      }
      const request = ++popoverRequest;
      popoverPending = true;
      announceBtn.setAttribute('aria-busy', 'true');
      await loadUpdates();
      if (request !== popoverRequest) return;
      popoverPending = false;
      announceBtn.removeAttribute('aria-busy');
      /* 加载期间的取消/再次点击优先；按此时的断点决定入口。 */
      if (mobileQuery.matches) {
        openPanelAt('');
        return;
      }
      renderUpdatesDigest(updatesPopover);
      updateAnnouncementBadge();
      updatesPopover.inert = false;
      updatesPopover.hidden = false;
      announceBtn.classList.add('open');
      announceBtn.setAttribute('aria-expanded', 'true');
    };
    updatesPopover.onclick = ev => {
      const open = ev.target.closest?.('[data-updates-open]');
      if (open && updatesPopover.contains(open)) {
        openPanelAt(String(open.dataset.updatesOpen || ''));
        return;
      }
      if (handleUpdateRowClick(ev, { consumeLayer: false })) closePopover();
    };
    document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape' || (updatesPopover.hidden && !popoverPending)) return;
      ev.preventDefault();
      closePopover({ focusButton: true });
    });
    mobileQuery.addEventListener('change', () => closePopover());
    bindOutsideDismiss([updatesPopover, announceBtn], () => {
      if (!updatesPopover.hidden || popoverPending) {
        closePopover();
      }
    });
  }
  setupOnboarding();
  const globalReportBtn = $('#globalReportBtn');
  if (globalReportBtn) {
    globalReportBtn.onclick = () => {
      closeMore({ historyMode: 'none' });
      openReportDialog({
        source: 'global',
        trigger: moreBtn || globalReportBtn,
        historyMode: mobileQuery.matches ? 'replace' : 'push',
      });
    };
  }

  /* 动态面板「反馈」页签里的两个入口：原先是公告列表上方的一条横幅，
     2026-09 提成独立页签。沿用灯箱→反馈的既有做法（叠层打开、不手动关动态面板），
     保持历史栈一致。 */
  const feedbackEntries = [
    ['#announcementsFeedbackLink', 'progress'],
    ['#announcementsFeedbackSubmit', 'submit'],
  ];
  for (const [selector, tab] of feedbackEntries) {
    const node = $(selector);
    if (!node) continue;
    node.onclick = () => {
      openReportDialog({
        source: 'announcement',
        tab,
        trigger: node,
        historyMode: mobileQuery.matches ? 'replace' : 'push',
      });
    };
  }

  /* 设置 / 关于 悬浮框：开关三件套（按钮/遮罩/Esc），带淡入淡出 */
  const settingsMask = $('#settings');
  const nsfwMask = $('#nsfwConfirm');
  const shortcutMask = $('#shortcutHelp');
  const historyMask = $('#historyPanel');
  const recentClearMask = $('#recentClearConfirm');
  const aboutMask = $('#about');
  const groupMask = $('#groupPanel');
  const archiveMask = $('#codexArchive');
  const announcementsMask = $('#announcementsPanel');
  const feedbackMask = $('#feedbackPanel');
  const onboardingMask = $('#onboarding');
  const nsfwToggle = $('#nsfwToggle');
  const scrubRestrictedSurfaces = () => {
    /* 不能只让之后的点击被 guard 拦住：已经写进 DOM 的标题、缩略图和 prompt
       也属于撤权范围，跨标签页关闭权限时尤其容易残留。 */
    renderHistoryPanel();
    dismissResumePrompt();
    scrubClipboardFallback();
    dismissToast({ clear: true });
  };
  // 本页设置和跨标签页 storage 都走同一轮撤权，先清已打开的内容，再刷新列表和选择器。
  const refreshContentAccess = ({ revoked = false } = {}) => {
    refreshLightboxAccess(undefined, { scrub: revoked });
    refreshArtistStripAccess();
    refreshReportAccess();
    refreshBlockingAccess();
    refreshRelayAccess();
    uiActions.refreshAccessView({ revoked });
    refreshLightboxNavigation();
    updateCodexPickerState({ refreshContent: true });
    if (revoked) scrubRestrictedSurfaces();
  };
  const setNsfwAccess = (on, { announce = false, persist = true } = {}) => {
    const next = Boolean(on);
    const writes = next ? [
      { key: ADULT_CONFIRMATION_STORAGE_KEY, value: '1' },
      { key: NSFW_STORAGE_KEY, value: '1' },
    ] : [
      { key: NSFW_STORAGE_KEY, value: '0' },
      { key: R18G_STORAGE_KEY, value: '0' },
    ];
    if (persist && !writePreferences(writes)) {
      if (nsfwToggle) nsfwToggle.checked = state.allowNsfw;
      return false;
    }
    state.allowNsfw = next;
    document.body.classList.toggle('nsfw-unlocked', state.allowNsfw);
    if (nsfwToggle) nsfwToggle.checked = state.allowNsfw;
    if (!state.allowNsfw) setR18gAccess(false, { persist: false, refresh: false });  // 两档同次保存，关闭后只清场一次
    updateR18gToggleState();
    refreshContentAccess({ revoked: !state.allowNsfw });
    // 刚开启：词条详情里的社区返图按新的可见范围重查（收回时 refreshLightboxAccess 已经清过）。
    if (state.allowNsfw) document.dispatchEvent(new CustomEvent('community:detail-access', { detail: { granted: true } }));
    if (announce) toast(state.allowNsfw ? uiText('NSFW 法典已解锁') : uiText('NSFW 法典已锁定'));
    return true;
  };
  // 社区绘集的 NSFW 区、投稿选区等处要求先开 NSFW：确认后接着做原来那一步。
  let nsfwGranted = null;
  const cancelNsfwConfirm = () => {
    nsfwGranted = null;
    if (nsfwToggle) nsfwToggle.checked = false;
    closeMask(nsfwMask);
  };
  document.addEventListener('atlas:request-nsfw', ({ detail }) => {
    const next = typeof detail?.onGranted === 'function' ? detail.onGranted : null;
    if (state.allowNsfw) { next?.(); return; }
    nsfwGranted = next;
    // 可能从投稿弹窗这类更高一层的弹窗里打开，抬到它们上面。
    nsfwMask.classList.add('is-stacked');
    openMask(nsfwMask, detail?.trigger || null);
  });
  if (nsfwToggle) {
    nsfwToggle.checked = state.allowNsfw;
    nsfwToggle.onchange = e => {
      if (e.target.checked) {
        e.target.checked = false;
        nsfwGranted = null;
        openMask(nsfwMask, nsfwToggle);
      } else {
        setNsfwAccess(false, { announce: true });
      }
    };
  }
  $('#nsfwAccept').onclick = () => {
    if (!setNsfwAccess(true, { announce: true })) return;
    closeMask(nsfwMask);
    const next = nsfwGranted;
    nsfwGranted = null;
    next?.();
  };
  $('#nsfwCancel').onclick = cancelNsfwConfirm;
  $('#nsfwCancelX').onclick = cancelNsfwConfirm;
  bindBackdropDismiss(nsfwMask, cancelNsfwConfirm);
  nsfwMask.onkeydown = ev => trapFocus(ev, nsfwMask);

  /* R18G / 重口：默认完全隐藏；需先开 NSFW，再走多重恐吓式确认才能开启 */
  const r18gToggle = $('#r18gToggle');
  const r18gMask = $('#r18gConfirm');
  const R18G_STEPS = [
    {
      title: uiText('⚠ 重口 / R18G 内容警告'),
      text: uiText('即将开启「R18G / 重口」内容。它与普通 R18 不同，包含血腥、暴力、猎奇等极端画面，多数人会感到强烈不适。'),
      next: uiText('我已年满 18 岁，继续'),
    },
    {
      title: uiText('⚠⚠ 第二次确认：可能引起强烈不适'),
      text: uiText('内容包括杀害、肢解、人棍、刑罚、内脏、排泄物等极端猎奇画面，可能引起恶心或长期的心理不适。能接受 R18 不代表能接受这些。'),
      next: uiText('我已了解，继续'),
    },
    {
      title: uiText('⚠⚠⚠ 最后确认'),
      text: uiText('这类内容不以娱乐为目的。开启即表示你自愿观看并自行承担后果，与本站及法典作者无关。'),
      next: uiText('确认开启'),
    },
  ];
  let r18gStep = 0;
  const renderR18gStep = () => {
    const s = R18G_STEPS[r18gStep];
    const titleEl = $('#r18gConfirmTitle');
    const textEl = $('#r18gWarnText');
    const nextBtn = $('#r18gNext');
    const backBtn = $('#r18gBack');
    if (titleEl) titleEl.textContent = s.title;
    if (textEl) textEl.textContent = s.text;
    if (nextBtn) nextBtn.textContent = s.next;
    if (backBtn) backBtn.textContent = r18gStep === 0 ? uiText('退出') : uiText('上一步');
  };
  const openR18gConfirm = () => { r18gStep = 0; renderR18gStep(); openMask(r18gMask, r18gToggle); };
  const cancelR18gConfirm = () => { if (r18gToggle) r18gToggle.checked = false; closeMask(r18gMask); };
  const setR18gAccess = (on, { announce = false, persist = true, refresh = true } = {}) => {
    const wasAllowed = state.allowR18g;
    const next = Boolean(on) && state.allowNsfw;
    if (persist && !writePreference(R18G_STORAGE_KEY, next ? '1' : '0')) {
      if (r18gToggle) r18gToggle.checked = state.allowR18g;
      return false;
    }
    state.allowR18g = next;
    document.body.classList.toggle('r18g-unlocked', state.allowR18g);
    if (r18gToggle) r18gToggle.checked = state.allowR18g;
    if (!state.allowR18g) clearRestrictedPaths();
    // 本来就关着（如别的标签页开 NSFW 时补读 R18G）不算撤权，不清场。
    if (refresh) refreshContentAccess({ revoked: wasAllowed && !state.allowR18g });
    if (announce) toast(state.allowR18g ? uiText('已开启 R18G / 重口') : uiText('R18G / 重口内容已隐藏'));
    return true;
  };
  const updateR18gToggleState = () => {
    if (!r18gToggle) return;
    const row = r18gToggle.closest('.set-row');
    r18gToggle.disabled = !state.allowNsfw;
    if (row) row.classList.toggle('disabled', !state.allowNsfw);
    r18gToggle.checked = state.allowR18g;
  };
  if (r18gToggle) {
    r18gToggle.checked = state.allowR18g;
    r18gToggle.onchange = e => {
      if (!state.allowNsfw) { e.target.checked = false; toast(uiText('先开启「显示 NSFW 内容」'), '!'); return; }
      if (e.target.checked) {
        e.target.checked = false;
        openR18gConfirm();
      } else {
        setR18gAccess(false, { announce: true });
      }
    };
  }
  if (r18gMask) {
    $('#r18gNext').onclick = () => {
      if (r18gStep < R18G_STEPS.length - 1) { r18gStep++; renderR18gStep(); }
      else if (setR18gAccess(true, { announce: true })) closeMask(r18gMask);
    };
    $('#r18gBack').onclick = () => {
      if (r18gStep > 0) { r18gStep--; renderR18gStep(); }
      else cancelR18gConfirm();
    };
    $('#r18gCancelX').onclick = cancelR18gConfirm;
    bindBackdropDismiss(r18gMask, cancelR18gConfirm);
    r18gMask.onkeydown = ev => trapFocus(ev, r18gMask);
  }
  updateR18gToggleState();
  /* 两个开关是同源持久化偏好，不应在多标签页里各自保留一套权限状态。
     storage 事件不回发当前页，所以本地确认流程仍只走上面的 setter。 */
  window.addEventListener('storage', event => {
    let storage;
    try { storage = globalThis.localStorage; } catch { /* 撤权仍按事件执行。 */ }
    if (event.storageArea && storage && event.storageArea !== storage) return;
    if (event.key === null) {
      setNsfwAccess(false, { persist: false });
      return;
    }
    if (event.key === NSFW_STORAGE_KEY) {
      const on = event.newValue === '1';
      setNsfwAccess(on, { persist: false });
      /* setNsfwAccess 只认 NSFW 这一个键：开启时它不会去补读 R18G，于是对端只写了
         NSFW 键（「先开 R18G → 关 NSFW → 再开 NSFW」就走这条）时，本页 R18G 会停在
         false 而对端是 true。方向是 fail-closed 不算漏，但两页状态不一致，这里补一次
         读盘对齐。关闭方向不用补：setNsfwAccess(false) 内部已强制关掉 R18G。 */
      if (on) setR18gAccess(readPreference(R18G_STORAGE_KEY) === '1', { persist: false });
      return;
    }
    if (event.key === R18G_STORAGE_KEY) {
      if (event.newValue === '1' && !state.allowNsfw && readPreference(NSFW_STORAGE_KEY) === '1') {
        setNsfwAccess(true, { persist: false });
      }
      setR18gAccess(event.newValue === '1', { persist: false });
    }
  });
  const recheckAccess = () => {
    const allowed = readPreference(NSFW_STORAGE_KEY) === '1';
    if (allowed !== state.allowNsfw) setNsfwAccess(allowed, { persist: false });
    const explicit = allowed && readPreference(R18G_STORAGE_KEY) === '1';
    if (explicit !== state.allowR18g) setR18gAccess(explicit, { persist: false });
  };
  window.addEventListener('pageshow', recheckAccess);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recheckAccess(); });
  const openFromMore = (mask, trigger = moreBtn) => {
    const topLayer = topHistoryLayerId();
    const replaceLayer = topLayer === 'more-menu' || topLayer === 'banner-about';
    closeMore({ historyMode: 'none' });
    if (topLayer === 'banner-about') closeBannerAbout();
    openMask(mask, trigger, { historyMode: replaceLayer ? 'replace' : 'push' });
  };
  const onboardingBtn = $('#onboardingBtn');
  $('#communityInspectorMenu')?.addEventListener('click', () => {
    const historyMode = topHistoryLayerId() === 'more-menu' ? 'replace' : 'push';
    closeMore({ historyMode: 'none' });
    document.dispatchEvent(new CustomEvent('community:inspect', { detail: { trigger: moreBtn, historyMode } }));
  });
  if (onboardingBtn) {
    onboardingBtn.onclick = () => {
      const topLayer = topHistoryLayerId();
      const replaceLayer = topLayer === 'more-menu' || topLayer === 'banner-about';
      closeMore({ historyMode: 'none' });
      if (topLayer === 'banner-about') closeBannerAbout();
      openOnboarding({
        trigger: moreBtn || onboardingBtn,
        historyMode: replaceLayer ? 'replace' : 'push',
      });
    };
  }
  $('#shortcutBtn').onclick = () => openFromMore(shortcutMask);
  $('#shortcutClose').onclick = () => closeMask(shortcutMask);
  bindBackdropDismiss(shortcutMask, () => closeMask(shortcutMask));
  shortcutMask.onkeydown = ev => trapFocus(ev, shortcutMask);
  configureMask(historyMask, { onOpen: () => renderHistoryPanel({ opening: true }) });
  $('#historyBtn').onclick = () => {
    bindResumePromptToggle($('#resumePromptToggle'));
    openFromMore(historyMask);
  };
  $('#blockingMenuBtn').onclick = () => openBlockingManager(moreBtn, openFromMore);
  $('#historyClose').onclick = () => closeMask(historyMask);
  bindBackdropDismiss(historyMask, () => closeMask(historyMask));
  historyMask.onkeydown = ev => trapFocus(ev, historyMask);
  $('#resumeBrowse').onclick = async () => {
    dismissResumePrompt();
    await resumeLastBrowse({ historyMode: 'push', consumeLayer: true });
  };
  if (recentClearMask) bindRecentClearConfirm(recentClearMask, historyMask);
  document.addEventListener('openRecentEntry', async ev => {
    await openRecentEntry(ev.detail, { historyMode: 'push', consumeLayer: true, landOnCard: true });
  });
  const settingsBtn = $('#settingsBtn');
  if (settingsBtn) settingsBtn.onclick = () => openFromMore(settingsMask, settingsBtn);
  const settingsMenuBtn = $('#settingsMenuBtn');
  if (settingsMenuBtn) settingsMenuBtn.onclick = () => openFromMore(settingsMask);
  $('#settingsClose').onclick = () => closeMask(settingsMask);
  bindBackdropDismiss(settingsMask, () => closeMask(settingsMask));
  settingsMask.onkeydown = ev => trapFocus(ev, settingsMask);
  $('#aboutBtn').onclick = () => openFromMore(aboutMask);
  $('#aboutClose').onclick = () => closeMask(aboutMask);
  bindBackdropDismiss(aboutMask, () => closeMask(aboutMask));
  aboutMask.onkeydown = ev => trapFocus(ev, aboutMask);
  if (groupMask) {
    let groupCopyTimer = 0;
    const groupCopyBtn = $('#groupCopyBtn');
    const resetGroupCopyBtn = () => {
      clearTimeout(groupCopyTimer);
      groupCopyTimer = 0;
      if (groupCopyBtn) groupCopyBtn.textContent = uiText('复制群号');
    };
    const activeGroup = () => (
      document.body?.classList.contains('local-edition') ? null : normalizeAboutGroup(state.about?.group)
    );
    const closeGroupPanel = () => {
      resetGroupCopyBtn();
      closeMask(groupMask);
    };
    $('#groupMenuBtn')?.addEventListener('click', () => {
      if (!activeGroup()) return;
      resetGroupCopyBtn();
      openFromMore(groupMask);
    });
    $('#aboutGroupCard')?.addEventListener('click', ev => {
      if (!activeGroup()) return;
      resetGroupCopyBtn();
      openMask(groupMask, ev.currentTarget, { historyMode: 'push' });
    });
    $('#groupClose')?.addEventListener('click', closeGroupPanel);
    $('#groupCancelBtn')?.addEventListener('click', closeGroupPanel);
    bindBackdropDismiss(groupMask, closeGroupPanel);
    groupMask.onkeydown = ev => trapFocus(ev, groupMask);
    groupCopyBtn?.addEventListener('click', async () => {
      const number = activeGroup()?.number;
      if (!number) return;
      const result = await writeClipboardText(number);
      if (result.ok) {
        clearTimeout(groupCopyTimer);
        groupCopyBtn.textContent = uiText('已复制');
        groupCopyTimer = setTimeout(() => {
          groupCopyTimer = 0;
          groupCopyBtn.textContent = uiText('复制群号');
        }, 1800);
        toast(uiMsg('已复制群号：{0}', number));
      } else if (!result.blocked) {
        showClipboardFallback(number, { trigger: groupCopyBtn });
      }
    });
  }
  $('#archiveClose').onclick = () => closeMask(archiveMask);
  bindBackdropDismiss(archiveMask, () => closeMask(archiveMask));
  archiveMask.onkeydown = ev => trapFocus(ev, archiveMask);
  document.addEventListener('openCodexArchive', ev => {
    renderCodexArchive();
    const opener = document.querySelector('.banner-about-btn') || ev.detail?.trigger || document.activeElement;
    const replaceLayer = topHistoryLayerId() === 'banner-about';
    closeBannerAbout();
    openMask(archiveMask, opener, { historyMode: replaceLayer ? 'replace' : 'push' });
  });
  bindOutsideDismiss(() => [
    document.querySelector('.banner-about-btn.open'),
    document.querySelector('.banner-pop:not([hidden])'),
  ], () => {
    closeBannerAbout({ historyMode: 'back' });
  });
  // 这里只登记本模块拥有的关闭动作；模态识别与顶层顺序统一由 modal 管理。
  const dismissMasks = new Map([
    [nsfwMask, cancelNsfwConfirm], [r18gMask, cancelR18gConfirm],
    ...[settingsMask, shortcutMask, historyMask, recentClearMask, aboutMask, groupMask, archiveMask, announcementsMask, feedbackMask, onboardingMask]
      .filter(Boolean).map(mask => [mask, () => closeMask(mask)]),
  ]);
  window.addEventListener('keydown', ev => {
    if (ev.key !== 'Escape' || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
    const top = topInteractionLayer(ev);
    if (top) {
      const dismiss = dismissMasks.get(top);
      if (dismiss) { ev.preventDefault(); dismiss(); }
      else if (top === $('#tagRelayRail') && isRelayRailModal()) { ev.preventDefault(); closeRelayRail(); }
      return;
    }
    if (document.body.classList.contains('search-mode')) {
      ev.preventDefault();
      setSearchMode(false, { restoreButton: true });
      return;
    }
    if (isMobileSidebarOpen() && topHistoryLayerId() === 'mobile-sidebar') {
      ev.preventDefault();
      closeMobileSidebar();
      return;
    }
    if (!moreMenu.hidden) { closeMore({ focusButton: true }); return; }
    closeBannerAbout({ historyMode: 'back' });
  });
  bindLightboxControls({ mobileQuery });

  window.addEventListener('scroll', scheduleVirtualUpdate, { passive: true });

  /* 智能顶栏：下滑隐藏、上滑立现；搜索聚焦/移动端目录打开时锁定不收 */
  const randomBtn = $('#randomBtn');
  const backTopBtn = $('#backTop');
  const setTopbarHidden = hide => document.body.classList.toggle('tb-hidden', hide);
  const scrollToTop = () => {
    setTopbarHidden(false);
    backTopBtn.classList.remove('show');
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    updateScrollProgress();
  };
  let lastScrollY = Math.max(0, window.scrollY);
  window.addEventListener('scroll', () => {
    const y = Math.max(0, window.scrollY);
    const dy = y - lastScrollY;
    lastScrollY = y;
    backTopBtn.classList.toggle('show', y > 800);
    updateScrollProgress();
    scheduleBrowseStateSave();
    scheduleHistoryScrollCheckpoint();
    if (Math.abs(dy) < 4) return;
    if (document.body.classList.contains('search-filters-open')) { setTopbarHidden(false); return; }
    if (document.activeElement === searchInput) { setTopbarHidden(false); return; }
    if (drawerQuery.matches && !sidebar.classList.contains('closed')) { setTopbarHidden(false); return; }
    setTopbarHidden(dy > 0 && y > 120);
  }, { passive: true });
  searchInput.addEventListener('focus', () => {
    setTopbarHidden(false);
    if (mobileQuery.matches && !document.body.classList.contains('search-mode')) {
      setSearchMode(true);
    }
  });
  const typingTarget = () => {
    const el = document.activeElement;
    const tag = el && el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable;
  };
  window.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || typingTarget() || isGlobalShortcutBlocked(ev)) return;
    if (ev.key === '?') {
      ev.preventDefault();
      openMask(shortcutMask);
      return;
    }
    if (ev.key.toLowerCase() === 'g') {
      ev.preventDefault();
      scrollToTop();
      return;
    }
    if (ev.key === '/') {
      ev.preventDefault();
      if (mobileQuery.matches) setSearchMode(true);
      searchInput.focus();
    }
  });

  const rail = $('#chipRail');

  /* 手机选择栏吸顶判定：零高度哨兵越过顶栏下沿就算吸顶，目前只有梦境浅色用（styles.css）。
     顶栏收起时吸顶线会上移，这里按展开时算：蒙层最多早出现一小段，那时选择栏下面还没有内容。 */
  if (rail) {
    bindChipRail(rail);
    const sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    rail.before(sentinel);
    const topbarHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 64;
    new IntersectionObserver(([entry]) => {
      rail.classList.toggle('is-stuck', !entry.isIntersecting);
    }, { rootMargin: `-${topbarHeight + 2}px 0px 0px 0px` }).observe(sentinel);
  }

  backTopBtn.onclick = () => {
    pulseIcon(backTopBtn, 'is-launching', 480);
    scrollToTop();
  };
  if (randomBtn) {
    randomBtn.onclick = () => {
      pulseIcon(randomBtn, 'is-rolling', 580);
      setTopbarHidden(false);
      randomExplore();
    };
  }

  // 1px 也可能跨过列数或手机断点。纯高度变化（如手机地址栏伸缩）只刷新虚拟渲染范围。
  let lastWindowWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    const width = window.innerWidth;
    if (width !== lastWindowWidth) {
      lastWindowWidth = width;
      settlePanelMotion(sidebar);
      scheduleRelayout(true);
    } else {
      scheduleVirtualUpdate();
    }
    updateScrollProgress();
  }, { passive: true });

  if ('ResizeObserver' in window) {
    let lastMainWidth = 0;
    const ro = new ResizeObserver(entries => {
      const width = Math.round(entries[0]?.contentRect?.width || 0);
      if (!width || width === lastMainWidth) return;
      lastMainWidth = width;
      scheduleRelayout(true);
    });
    ro.observe($('#main'));
  }
  return () => {
    awaitingBook = false;
    const apply = earlySearch;
    earlySearch = null;
    return apply;
  };
}

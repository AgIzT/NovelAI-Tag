import { atlasModule, virtualViewsFixture } from './atlas-module-fixture.mjs';
import { enterView, replaceViewBook, replaceBrowseBook } from '../site/assets/app/view-state.js';
import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import { createBrowseState } from '../site/assets/app/browse-state.js';
// 加载实际来源与虚拟视图模块，替换 DOM/网络边界以精确控制在途时序。
import assert from 'node:assert/strict';
import { state } from '../site/assets/app/state.js';
import { SEARCH_HAN } from '../site/assets/app/search.js';
import { isEntryAccessBlocked } from '../site/assets/app/access.js';
import { normalizeCodex, buildTreeFromEntries } from '../site/assets/app/data.js';
import { hasEntryImage } from '../site/assets/app/media.js';
import { adaptCommunityCodex, COMMUNITY_META, COMMUNITY_CODEX_ID } from '../site/assets/app/community-codex.js';
import * as favoriteBooks from '../site/assets/app/fav-codex.js';
import { FAVORITES_CODEX_ID, syncFavoriteSourceStatus } from '../site/assets/app/fav-codex.js';
import { replaceCommunityEntries } from '../site/assets/app/community-refresh.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const post = (fields = {}) => ({
  id: '1234abcd', title: '原投稿', prompt: 'safe prompt', category: ['场景'], nsfw: false,
  images: [0, 1].map(index => ({ file: `https://images.example.test/${index}.webp`, original: `https://images.example.test/${index}.png` })),
  ...fields,
});
const book = entries => normalizeCodex(adaptCommunityCodex({ entries, features: { likes: true } }), COMMUNITY_META);
const oldBook = () => book([post()]);

const preview = [{ id: 'old', _srcCodexId: COMMUNITY_CODEX_ID }];
async function runtime({ view = oldBook(), next = oldBook(), favorites = [], initialBuilt = favorites, cached = next, beforePreview = preview,
  virtualResult = view, transitionGate = null, onTransition = () => {} } = {}) {
  Object.assign(state, {
    codex: view, codexes: [COMMUNITY_META], browseCodex: view.id === COMMUNITY_CODEX_ID ? view : oldBook(),
    favoritesView: view.view === 'favorites', siteSearchView: view.view === 'site-search',
    favs: new Set(favorites), allowNsfw: false, allowR18g: false,
    activePath: [], searchReturnPath: [], seenAnimated: new Set(), searchFilterValues: [], searchPlan: null,
    lightbox: { entry: null, images: [], index: 0 },
  });
  const events = [], viewTimings = [];
  let pendingResult = next;
  let currentSnapshot = cached;
  let currentVirtual = virtualResult;
  const dependencies = {
    document: { dispatchEvent(event) { events.push(['event', event.type, event.detail]); } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    state, SEARCH_HAN, ...createBrowseState(state), enterView, replaceViewBook, replaceBrowseBook, syncViewIdentity() {}, updateSearchScopeControl() {}, isCodexLocked: () => false, COMMUNITY_META, COMMUNITY_CODEX_ID, isEntryAccessBlocked, buildTreeFromEntries, normalizeCodex,
    communitySource: { peek: () => currentSnapshot },
    hasEntryImage, replaceCommunityEntries, syncFavoriteSourceStatus, FAVORITES_CODEX_ID, isContentBlocked: () => false,
    findCodexMeta: () => COMMUNITY_META,
    fetchCodex: async (_meta, options) => {
      events.push(['fetch', options]);
      return typeof pendingResult === 'function' ? pendingResult() : pendingResult;
    },
    virtualView: () => state.favoritesView || state.siteSearchView,
    isFav: entry => state.favs.has(`${entry._srcCodexId || COMMUNITY_CODEX_ID}:${entry.id}`),
    invalidateSiteSearchCodex: () => events.push(['invalidate-search']),
    renderTree: () => events.push(['tree']), renderCodexHeader: () => events.push(['header']),
    syncCommunityActions: () => events.push(['actions']),
    updateCodexPickerState() {},
    syncCodexPickerCounts() {},
    applyFilter: options => events.push(['filter', options]), setLoading: message => events.push(['loading', message]),
    closeLightbox: options => {
      events.push(['close', options]);
      state.lightbox = { entry: null, images: [], index: 0 };
    },
    renderLightbox: () => events.push(['lightbox', state.lightbox.entry, state.lightbox.index]),
    window: { scrollY: 0 },
    $: () => ({ textContent: '', value: '' }),
    viewNavigation: createViewNavigation(), SITE_SEARCH_CODEX_ID: 'site-search', cancelInteractiveSearch() {}, cancelSiteSearchObservation() {}, cancelCodexSwitch() {}, invalidateOrganizeRequest() {},
    beginSiteViewTiming: kind => status => viewTimings.push([kind, status]),
    prepareViewBaseCodex: async () => state.browseCodex || state.codex,
    parseSearchQuery: () => ({ filters: [] }), prepareSearchZh() {}, recordSiteEvent() {},
    commitCodexView: (_seq, _options, render) => render(),
    showSkeleton() {}, hideSkeleton() {}, clearMasonry() {},
    showBookPending: () => () => {},
    replaceSkeleton: (_seq, render) => render(),
    runCodexViewTransition: async (_seq, render) => {
      onTransition();
      if (transitionGate) await transitionGate;
      return render();
    },
    buildFavoritesCodex: async options => typeof currentVirtual === 'function' ? currentVirtual(options) : currentVirtual,
    buildSiteSearchCodex: async () => currentVirtual,
    shouldSearchSite: () => true,
    renderCodexView: (codex, _seq, args) => {
      enterView(codex, { ...args, baseCodex: dependencies.reconcileCommunityBook(args.baseCodex), urlState: args.options.urlState });
      args.onEnter?.();
    },
    setOnlyFavControl() {}, firstUnlockedCodex: () => COMMUNITY_META,
    normalizeCodexRoutePath: (_codex, path) => path || [], codexPickerTitle: () => '',
    historyModeFor: () => 'replace', syncUrlState() {},
    emptyFavoritesCodex: favoriteBooks.emptyFavoritesCodex,
    restoreFavoritesRoute() { state.favFolder = ''; state.favSource = ''; state.favSort = 'recent'; },
    syncFavoritesView() {}, refreshLightboxNavigation() {}, notifyCodexDataStatus() {},
    libraryKeys: () => [...state.favs], librarySnapshot: () => ({}),
    refreshOpenOrganize: options => events.push(['organize', options]),
  };
  Object.assign(dependencies, await atlasModule('view-refresh', dependencies));
  const { createViewSources } = await atlasModule('view-sources', dependencies, ['./pending-search.js']);
  const sources = createViewSources(dependencies, {
    favoritesBuiltKeys: new Set(initialBuilt), favoritesPreviewStamp: 'old', favoritesPreviewEntries: beforePreview,
  });
  const views = await virtualViewsFixture({ ...dependencies, sources });
  const api = {
    refresh: sources.refreshCommunityView,
    preparePreview: sources.prepareFavoritesEntries,
    enterSearch: views.openSiteSearchView, enterFavorites: views.openFavoritesView, exitSearch: views.exitSiteSearchView,
    refreshFavorites: views.refreshFavoritesView, stopFavorites: views.stopFavoritesLoad,
    beginSwitch() { return dependencies.viewNavigation.begin({ id: 'other' }); },
    switchView(view) { dependencies.viewNavigation.interrupt(); state.codex = view; },
    builtKeys: () => [...sources.builtKeys],
    previews: () => ({ stamp: sources.previewStamp, entries: sources.previewEntries }),
  };
  return { ...api, events, viewTimings, setResult: value => { pendingResult = value; }, setSnapshot: value => { currentSnapshot = value; } };
}

// 适配对象和 normalize 后对象字段不同，但同一内容不得重建瀑布流或重载原图。
{
  const view = oldBook();
  const test = await runtime({ view });
  state.lightbox = { entry: view.entries[0], images: view.entries[0].images, index: 1 };
  const lightboxBefore = state.lightbox.entry;
  await test.refresh();
  assert.equal(state.codex, view);
  assert.equal(state.lightbox.entry, lightboxBefore);
  assert.deepEqual(test.events.map(event => event[0]), ['fetch']);
  assert.deepEqual(test.previews(), { stamp: 'old', entries: preview });
}

// 全站搜索中打开整理层后，共创下架或刷新失败都不能使普通书的收藏失效。
for (const fresh of [book([]), () => Promise.reject(new Error('offline'))]) {
  const stable = { id: 'saved', _srcCodexId: 'atlas', title: '原书' };
  const test = await runtime({ next: fresh, beforePreview: [stable, ...preview], favorites: ['atlas:saved', 'community:old'] });
  await test.refresh();
  assert.deepEqual(test.previews().entries, [stable]);
  assert.equal(test.events.filter(event => event[0] === 'organize').length, 1);
}

// 共创先到，其他书还没到时审核下架。慢书返回后不得重新引入已撤下的封面。
for (const fresh of [book([]), null]) {
  const stale = oldBook();
  const stable = { id: 'saved', _srcCodexId: 'atlas', title: '普通书' };
  const pending = deferred();
  const test = await runtime({ next: fresh || (() => Promise.reject(new Error('offline'))), beforePreview: [],
    cached: stale, virtualResult: pending.promise, favorites: ['atlas:saved', 'community:1234abcd'] });
  const loading = test.preparePreview();
  test.setSnapshot(fresh);
  await test.refresh();
  pending.resolve({ view: 'favorites', communityStamp: stale.communityStamp, entries: [
    stable, { ...stale.entries[0], _srcCodexId: COMMUNITY_CODEX_ID },
  ] });
  await loading;
  assert.deepEqual(test.previews().entries, [stable], '整理预览不能恢复过期的社区快照');
}

// 查看和复制数单独变化，沿用卡片和灯箱。统计缺失时不显示假零。
{
  const view = book([post({ workStats: { views: 0, copies: 0 } })]);
  const counts = { views: 1234, copies: 56 };
  const next = book([post({ workStats: counts })]);
  assert.equal(view.communityContentStamp, next.communityContentStamp);
  assert.notEqual(view.communityContentStamp, oldBook().communityContentStamp);
  assert.equal(book([post({ workStats: { views: -1, copies: 2 } })]).entries[0].workStats, null);
  const test = await runtime({ view, next });
  state.lightbox = { entry: { ...view.entries[0] }, images: view.entries[0].images, index: 1 };
  await test.refresh();
  assert.equal(state.codex, view);
  assert.deepEqual(view.entries[0].workStats, counts);
  assert.deepEqual(state.lightbox.entry.workStats, counts);
  assert.ok(!test.events.some(([name]) => name === 'filter' || name === 'lightbox'));
  const detail = test.events.find(([name, type]) => name === 'event' && type === 'community:updated')[2];
  assert.deepEqual(detail.updatedStats.get('1234abcd'), counts);
  assert.deepEqual(detail.updatedEntries, []);
}

// 一般内容更新原地替换灯箱条目，仍停在同一张图，并失效跨书/收藏预览。
{
  const view = oldBook();
  const next = book([post({ title: '审核后标题', comment: '审核后说明' })]);
  const test = await runtime({ view, next });
  state.lightbox = { entry: view.entries[0], images: view.entries[0].images, index: 1 };
  await test.refresh();
  assert.equal(state.codex.entries[0].title, '审核后标题');
  assert.equal(state.lightbox.entry.note, '审核后说明');
  const order = test.events.map(([name]) => name);
  assert.ok(order.indexOf('lightbox') > order.indexOf('filter'), '邻图预取必须使用最新审核结果筛选后的列表');
  assert.equal(state.lightbox.index, 1, '刷新不能回到第一张');
  assert.equal(state.lightbox.images[1].original, 'https://images.example.test/1.png');
  assert.equal(test.events.filter(([name]) => name === 'filter').length, 1);
  assert.deepEqual(test.events.find(([name]) => name === 'filter')[1], { transition: 'none', preserveAnchor: true }, '后台内容更新必须带 preserveAnchor 保位');
  assert.ok(!test.events.some(([name]) => name === 'invalidate-search'), '实时社区变更保留静态法典的搜索缓存');
  assert.deepEqual(test.previews(), { stamp: '', entries: [] });
}

// 已公开译名变化只触发正在使用中文检索的视图重新匹配。
for (const term of ['青瓷色眼睛','safe prompt','']) {
  const view = oldBook();
  const next = book([post({ zhRevision:2, zh:[[[0],'positive',[[0,11,0,'m','青瓷色眼睛']]]] })]);
  const test = await runtime({view,next});
  state.searchPlan = { positiveTerms:term?[term]:[] };
  await test.refresh();
  assert.equal(view.entries[0].zhRevision,2);
  assert.equal(test.events.filter(([name])=>name==='filter').length,Number(term==='青瓷色眼睛'));
}

// 同一聚合版本下仅 D1 喜欢变化：就地同步喜欢数与状态、刷新社区 stamp，不重建瀑布流或重画灯箱。
{
  const view = oldBook();
  const next = book([post({ likeCount: 2, liked: true })]);
  const test = await runtime({ view, next });
  state.lightbox = { entry: view.entries[0], images: view.entries[0].images, index: 1 };
  const lightboxBefore = state.lightbox.entry;
  await test.refresh();
  assert.equal(state.codex, view, '仅喜欢变化不得替换整本法典对象');
  assert.equal(state.codex.entries[0].likeCount, 2);
  assert.equal(state.codex.entries[0].liked, true);
  assert.equal(state.lightbox.entry, lightboxBefore, '仅喜欢变化不打断当前灯箱');
  assert.equal(test.events.some(([name]) => name === 'filter'), false, '仅喜欢变化不得重建瀑布流');
  assert.equal(test.events.some(([name]) => name === 'lightbox'), false, '仅喜欢变化不得重画灯箱');
  const updatedEvent = test.events.find(([name, type]) => name === 'event' && type === 'community:updated');
  assert.equal(updatedEvent?.[2]?.likesOnly, true);
  assert.deepEqual(updatedEvent?.[2]?.updatedEntries?.map(item => [item.communityId, item.liked, item.likeCount]), [['1234abcd', true, 2]]);
  const beforeRepeat = test.events.length;
  await test.refresh();
  assert.deepEqual(test.events.slice(beforeRepeat).map(event => event[0]), ['fetch'], '同步 stamp 后重复轮询直接跳过');
}

// 本机已先乐观更新过同一赞数，随后轮询读到相同结果时同步 stamp 且不重建列表、不重复重刷按钮。
{
  const view = oldBook();
  view.entries[0].liked = true;
  view.entries[0].likeCount = 1;
  const next = book([post({ likeCount: 1, liked: true })]);
  const test = await runtime({ view, next });
  await test.refresh();
  assert.equal(state.codex, view);
  assert.equal(test.events.some(([name]) => name === 'filter'), false);
  const updatedEvent = test.events.find(([name, type]) => name === 'event' && type === 'community:updated');
  assert.equal(updatedEvent?.[2]?.likesOnly, true);
  assert.deepEqual(updatedEvent?.[2]?.updatedEntries, []);
}

for (const fields of [{ nsfw: true }, { images: [{ file: 'https://images.example.test/a.webp', label: 'nsfw' }] }, { rating: 'r18g' }]) {
  const view = oldBook();
  const test = await runtime({ view, next: book([post(fields)]) });
  state.lightbox = { entry: view.entries[0], images: view.entries[0].images, index: 1 };
  await test.refresh();
  assert.equal(state.lightbox.entry, null, '审核改级后立即关闭当前失权灯箱');
  assert.equal(isEntryAccessBlocked(state.codex.entries[0]), true);
  const closure = test.events.find(([name]) => name === 'close');
  assert.deepEqual(closure[1], { historyMode: 'replace', immediate: true });
}

for (const failure of [false, true]) {
  const view = oldBook();
  const test = await runtime({ view, next: failure ? () => Promise.reject(new DOMException('Timed out', 'AbortError')) : book([]) });
  state.lightbox = { entry: view.entries[0], images: view.entries[0].images, index: 1 };
  await test.refresh();
  assert.equal(state.codex.entries.length, 0, failure ? '请求超时须撤掉旧内容' : '下架须撤掉旧内容');
  assert.equal(state.browseCodex.entries.length, 0, '返回浏览书不能复活旧内容');
  assert.equal(state.lightbox.entry, null);
  if (failure) {
    assert.equal(state.codex.communityStamp, 'unavailable');
    assert.ok(test.events.some(([name, message]) => name === 'loading' && /无法更新/.test(message)));
    test.setResult(oldBook());
    await test.refresh();
    assert.equal(state.codex.entries.length, 1, '失败后可再次取到现行内容');
  }
}

// 仍在显示的书必须响应下架。切书尚未落地或已经取消，都不能跳过当前有效快照。
for (const action of ['waiting', 'cancel', 'stale']) {
  const request = deferred();
  const view = oldBook();
  const withdrawn = book([]);
  const test = await runtime({ view, next: request.promise, cached: action === 'stale' ? view : withdrawn });
  state.lightbox.entry = view.entries[0];
  const refreshing = test.refresh();
  const navigation = test.beginSwitch();
  if (action === 'cancel') navigation.controller.abort();
  request.resolve(withdrawn);
  await refreshing;
  assert.equal(state.codex.entries.length, action === 'stale' ? 1 : 0, action);
  assert.equal(Boolean(state.lightbox.entry), action === 'stale', action);
  navigation.finish();
}

// 正在重验时切换到别本，完成只更新在线来源/缓存，不覆盖新视图及其灯箱。
{
  const request = deferred();
  const test = await runtime({ next: request.promise });
  const first = test.refresh();
  const duplicate = test.refresh();
  const other = { id: 'other', entries: [{ id: 'other-entry' }] };
  test.switchView(other);
  request.resolve(book([]));
  await Promise.all([first, duplicate]);
  assert.equal(state.codex, other);
  assert.equal(test.events.filter(([name]) => name === 'fetch').length, 1, '同时触发只读一次 API');
  assert.equal(test.events.some(([name]) => name === 'filter' || name === 'lightbox' || name === 'header'), false);
}

// 轮询已发出后提交资料变更，仍须补一次真正的写后刷新。
{
  const previousRead = deferred();
  const test = await runtime({ next: previousRead.promise });
  const polling = test.refresh();
  test.setResult(book([post({ submitter: '新署名' })]));
  const edited = test.refresh({ afterCurrent: true });
  const deleted = test.refresh({ afterCurrent: true });
  previousRead.resolve(book([post({ submitter: '写入前的旧署名' })]));
  await Promise.all([polling, edited, deleted]);
  assert.equal(state.codex.entries[0].author, '新署名', '已在途的旧响应不能代替写入后的读取');
  assert.equal(test.events.filter(([name]) => name === 'fetch').length, 2, '同一请求期间的多次写入只需补读一次');
  assert.equal(test.events.filter(([name]) => name === 'filter').length, 1, '跳过已知过时的响应');
}

// 虚拟视图清理下架稿件时保留其它法典对象，传播版本；收藏撤销基线随实际构建键更新。
for (const kind of ['site-search', 'favorites']) {
  const previous = oldBook();
  const other = { id: 'other-entry', _srcCodexId: 'other', path: ['其它书'], images: [] };
  const clone = { ...previous.entries[0], _srcCodexId: COMMUNITY_CODEX_ID };
  const view = { id: kind, view: kind, communityStamp: previous.communityStamp, entries: [other, clone] };
  const test = await runtime({ view, next: book([]), favorites: [], initialBuilt: [`community:${clone.id}`] });
  await test.refresh();
  assert.deepEqual(state.codex.entries, [other]);
  assert.equal(state.codex.entries[0], other);
  assert.equal(state.codex.communityStamp, book([]).communityStamp);
  if (kind === 'favorites') assert.deepEqual(test.builtKeys(), [], '取消后刷新不能保留过期的已构建收藏键');
  const changedEvents = test.events.length;
  await test.refresh();
  assert.deepEqual(test.events.slice(changedEvents).map(event => event[0]), ['fetch'], '虚拟视图未变也不重建');
}

// 虚拟视图先读到新快照：即使当前 stamp 未变，返回共创书仍须同步，不能复活下架稿。
{
  const fresh = book([]);
  const view = { id: 'site-search', view: 'site-search', communityStamp: fresh.communityStamp, entries: [] };
  const test = await runtime({ view, next: fresh });
  assert.equal(state.browseCodex.entries.length, 1);
  await test.refresh();
  assert.equal(state.codex, view, '未变的当前视图不必重建');
  assert.equal(state.browseCodex.entries.length, 0, '早退之前也须同步返回书');
  assert.deepEqual(test.events.map(event => event[0]), ['fetch']);
}

// 还没等首次轮询：进入搜索/收藏后与退出搜索时都以共享源最新快照为准。
for (const kind of ['site-search', 'favorites']) {
  const fresh = book([post({ nsfw: true })]);
  const virtual = { id: kind, view: kind, communityStamp: fresh.communityStamp, entries: fresh.entries };
  const test = await runtime({ cached: fresh, virtualResult: virtual });
  if (kind === 'site-search') await test.enterSearch();
  else {
    await test.enterFavorites();
    assert.deepEqual(test.viewTimings, [['fav', 'full']], '收藏视图落地时来源已齐');
  }
  assert.equal(state.browseCodex.entries[0].rating, 'nsfw', `${kind} 进入后返回书必须沿用当前分级`);
  assert.equal(isEntryAccessBlocked(state.browseCodex.entries[0]), true);
}
for (const fresh of [book([]), null]) {
  const view = { id: 'site-search', view: 'site-search', entries: [] };
  const test = await runtime({ view, cached: fresh });
  test.exitSearch();
  assert.equal(state.codex.id, COMMUNITY_CODEX_ID);
  assert.equal(state.codex.entries.length, 0, '退出搜索不依赖轮询，也不得返回下架/失败前的旧稿');
  if (!fresh) assert.equal(state.codex.communityStamp, 'unavailable');
}

// 社区先返回 F0、外部书迟迟未完成：构建结束不能盖回期间已重验的 F1。
const virtualBook = (kind, community = oldBook()) => ({
  id: kind, view: kind, communityStamp: community.communityStamp, communityContentStamp: community.communityContentStamp,
  entries: [{ id: 'other-entry', _srcCodexId: 'other', images: [], path: ['其它书'] },
    ...community.entries.map(entry => ({ ...entry, _srcCodexId: COMMUNITY_CODEX_ID }))],
});
// 焦点触发的审核刷新可能刚好跨过虚拟页提交。只有仍属于现行在线快照的响应可以更新新页面。
for (const kind of ['site-search', 'favorites']) {
  for (const result of ['withdrawn', 'changed', 'superseded', 'offline']) {
    const before = oldBook();
    const gate = deferred();
    const view = virtualBook(kind, before);
    const test = await runtime({ view: before, next: gate.promise, cached: before, virtualResult: view,
      favorites: ['community:1234abcd', 'other:other-entry'] });
    const updating = test.refresh({ force: false, checkMeta: true });
    await (kind === 'favorites' ? test.enterFavorites() : test.enterSearch());
    const active = state.codex.entries.find(item => item.communityId);
    state.lightbox = { entry: active, images: active.images, index: 1 };
    const next = result === 'changed' ? book([post({ nsfw: true })]) : book([]);
    if (result === 'offline') {
      test.setSnapshot(null);
      gate.reject(new Error('offline'));
    } else {
      test.setSnapshot(result === 'superseded' ? before : next);
      gate.resolve(next);
    }
    await updating;
    const stale = result === 'superseded';
    assert.equal(Boolean(state.lightbox.entry), stale, kind + '/' + result);
    assert.equal(state.codex.entries.filter(e => e.communityId && !isEntryAccessBlocked(e)).length, Number(stale));
    assert.equal(state.browseCodex.entries.filter(e => !isEntryAccessBlocked(e)).length, Number(stale));
    assert.equal(state.codex.entries[0], view.entries[0]);
    assert.equal(test.events.some(([type, event]) => type === 'event' && event === 'community:updated'), !stale);
  }
}

// 写后读取晚于收藏或搜索落地时，新视图也要收到已提交的署名。
for (const kind of ['site-search', 'favorites']) {
  const before = book([post({ submitter: '旧署名' })]);
  const after = book([post({ submitter: '新署名' })]);
  const pending = deferred();
  const view = virtualBook(kind, before);
  const test = await runtime({ view: before, next: pending.promise, cached: before, virtualResult: view, favorites: ['community:1234abcd'] });
  const updated = test.refresh({ afterCurrent: true });
  await (kind === 'favorites' ? test.enterFavorites() : test.enterSearch());
  assert.equal(state.codex.entries.find(entry => entry.communityId)?.author, '旧署名');
  test.setSnapshot(after);
  pending.resolve(after);
  await updated;
  assert.equal(state.codex.entries.find(entry => entry.communityId)?.author, '新署名', `${kind} 已落地后仍收到写后快照`);
  assert.equal(state.codex.entries[0], view.entries[0], '写后刷新保留当前虚拟视图的其它法典词条');
}
for (const kind of ['site-search', 'favorites']) {
  const waitingBook = deferred();
  const previous = virtualBook(kind);
  const test = await runtime({ virtualResult: waitingBook.promise, cached: oldBook(), favorites: ['community:1234abcd'] });
  const entering = kind === 'favorites' ? test.enterFavorites() : test.enterSearch();
  test.setSnapshot(book([]));
  waitingBook.resolve(previous);
  await entering;
  assert.deepEqual(state.codex.entries.map(entry => entry.id), ['other-entry'], `${kind} 慢构建不能复活下架稿`);
  assert.equal(state.codex.entries[0], previous.entries[0], '其它法典对象身份不变');
  assert.equal(state.codex.entryCount, 1);
  assert.equal(state.codex.communityStamp, book([]).communityStamp);
}

// 数据已构建，但过渡尚未落地；重验发生在动画等待期间也必须参与最终呈现。
for (const kind of ['site-search', 'favorites']) {
  for (const snapshot of [book([post({ nsfw: true })]), null]) {
    const transition = deferred();
    const arrived = deferred();
    const previous = virtualBook(kind);
    const test = await runtime({ virtualResult: previous, cached: oldBook(), favorites: ['community:1234abcd'],
      transitionGate: transition.promise, onTransition: () => arrived.resolve() });
    const entering = kind === 'favorites' ? test.enterFavorites() : test.enterSearch();
    await arrived.promise;
    test.setSnapshot(snapshot);
    transition.resolve();
    await entering;
    const community = state.codex.entries.find(entry => entry._srcCodexId === COMMUNITY_CODEX_ID);
    if (snapshot) {
      assert.equal(community.rating, 'nsfw', `${kind} 过渡结束时必须使用当前审核分级`);
      assert.equal(isEntryAccessBlocked(community), true);
    } else {
      assert.equal(community, undefined, `${kind} 过渡结束时失效源必须清空`);
    }
  }
}

// 收藏视图内异步增量重建也走同一核对，不能绕过首次进入视图的保护。
{
  const waitingBook = deferred();
  const previous = virtualBook('favorites');
  const test = await runtime({ view: previous, virtualResult: waitingBook.promise, cached: oldBook(),
    initialBuilt: [], favorites: ['community:1234abcd', 'other:other-entry'] });
  const refreshing = test.refreshFavorites();
  test.setSnapshot(book([]));
  waitingBook.resolve(previous);
  await refreshing;
  assert.deepEqual(state.codex.entries.map(entry => entry.id), ['other-entry']);
}

// 首批等待期间旧书仍可操作。点亮的新星要被纳入，用户取消则禁止迟到的来源接管。
{
  const arrived = deferred(), gate = deferred();
  const target = virtualBook('favorites');
  const test = await runtime({ favorites: ['community:1234abcd'], virtualResult: target,
    onTransition: () => arrived.resolve(), transitionGate: gate.promise });
  const entering = test.enterFavorites();
  await arrived.promise;
  state.favs = new Set([...state.favs, 'other:other-entry']);
  gate.resolve();
  await entering;
  assert.deepEqual(test.builtKeys(), [...state.favs]);
}
{
  const arrived = deferred(), gate = deferred();
  const test = await runtime({ favorites: ['community:1234abcd'], virtualResult: ({ signal }) => {
    arrived.resolve(signal);
    return gate.promise;
  } });
  const original = state.codex;
  const entering = test.enterFavorites();
  const signal = await arrived.promise;
  assert.equal(test.stopFavorites(), true);
  assert.equal(signal.aborted, true);
  gate.resolve(virtualBook('favorites'));
  await entering;
  assert.equal(state.codex, original);
  assert.equal(state.favoritesView, false);
}

// 重试或跨页增量会绕开轮询。重建时灯箱仍可打开，必须按落地时的新审核状态重验。
for (const retrySources of [true, false]) {
  for (const changed of [book([]), book([post({ nsfw: true })]),
    book([post({ title: '修订', images: post().images.slice(0, 1) })])]) {
    const view = virtualBook('favorites');
    const gate = deferred();
    const test = await runtime({ view, cached: oldBook(), virtualResult: gate.promise,
      favorites: ['community:1234abcd', 'other:other-entry'], initialBuilt: [] });
    const applying = test.refreshFavorites({ retrySources });
    const active = view.entries.find(entry => entry.communityId);
    state.lightbox = { entry: active, images: active.images, index: 1 };
    test.setSnapshot(changed);
    gate.resolve(virtualBook('favorites', changed));
    await applying;
    if (changed.entries[0]?.title === '修订') {
      assert.equal(state.lightbox.entry.title, '修订');
      assert.equal(state.lightbox.index, 0);
      assert.equal(state.lightbox.images.length, 1);
      assert.ok(test.events.some(([key]) => key === 'lightbox'));
    } else {
      assert.equal(state.lightbox.entry, null, '收藏来源变化时立即清除下架或刚被限制的旧详情');
      assert.ok(test.events.some(([key, action]) => key === 'close' && action.immediate));
    }
  }
}

// 跨标签页增星又撤销时，必须保留负责补齐剩余书的重建，不能让局部结果永远挂起。
{
  const partial = { ...virtualBook('favorites'), _favoritesPendingSources: 1 };
  partial.entries = partial.entries.filter(entry => entry.communityId);
  const gate = deferred();
  const test = await runtime({ view: partial, favorites: ['community:1234abcd', 'other:other-entry'], virtualResult: gate.promise });
  state.favs.add('more:new');
  const adding = test.refreshFavorites();
  state.favs.delete('more:new');
  const undoing = test.refreshFavorites();
  gate.resolve(virtualBook('favorites'));
  await Promise.all([adding, undoing]);
  assert.ok(!state.codex._favoritesPendingSources);
  assert.ok(state.codex.entries.some(entry => entry.id === 'other-entry'));
}

// 只改变互动统计时，不重置正在进行的缩放、原图请求和标签选择。
{
  const view = virtualBook('favorites');
  const next = book([post({ likeCount: 6, liked: true })]);
  const test = await runtime({ view, favorites: ['community:1234abcd'], cached: next, virtualResult: virtualBook('favorites', next) });
  const active = view.entries.find(entry => entry.communityId);
  state.lightbox = { entry: active, images: active.images, index: 1 };
  await test.refreshFavorites({ retrySources: true });
  assert.equal(state.lightbox.entry, active);
  assert.equal(state.lightbox.images, active.images);
  assert.equal(active.likeCount, 6);
  assert.equal(active.liked, true);
  assert.ok(!test.events.some(([name]) => name === 'lightbox'));
  assert.ok(test.events.some(([name, type, detail]) => name === 'event' && type === 'community:updated' && detail?.likesOnly));
}

// 部分来源缺席的收藏不能推断为已下架；可用内容照常展示，补齐后移除重试。
for (const source of ['static', 'community']) {
  const live = source === 'community';
  const meta = live ? COMMUNITY_META : { id: source, title: 'Book' };
  const item = live ? '1234abcd' : 'one';
  const absent = live ? '5678abcd' : 'two';
  const available = live ? oldBook() : { ...meta, entries: [{ id: item, path: [] }] };
  const partial = { ...available, ...(live ? { dataNotice: '部分作品仍在加载' } : { dataStatus: '发布回退数据' }) };
  Object.assign(state, { codexes: [meta], allowNsfw: false, codexCache: new Map(),
    favs: new Set([source + ':' + item, source + ':' + absent]) });
  const { buildFavoritesCodex } = await atlasModule('fav-codex', {
    state, fetchCodex: async () => partial, readBookSelection: async () => null,
    buildTreeFromEntries, hasEntryImage,
  }, ['./view-work.js', './favorites-backup-core.js', './access.js', './media.js']);
  const view = await buildFavoritesCodex();
  assert.equal(view.entries.length, 1);
  assert.doesNotMatch(view.dataNotice, /已不存在/);
  assert.equal(view._favoritesFailedCount, 1);
  assert.ok(view._sourceDirectoryTrees[0].partial);
  state.favs.delete(source + ':' + absent);
  syncFavoriteSourceStatus(view);
  assert.equal(view._favoritesFailedCount, 0);
  state.favs.add(source + ':' + absent);
  syncFavoriteSourceStatus(view);
  assert.equal(view._favoritesFailedCount, 1);
  if (live) {
    const full = replaceCommunityEntries(view, book([post(), post({ id: absent })]));
    syncFavoriteSourceStatus(full);
    assert.equal(full._favoritesFailedCount, 0);
    assert.equal(full.entries.length, 2);
    const missing = replaceCommunityEntries(full, oldBook());
    syncFavoriteSourceStatus(missing);
    assert.match(missing.dataNotice, /1 条收藏的源词条已不存在/);
    const again = replaceCommunityEntries(missing, partial);
    syncFavoriteSourceStatus(again);
    assert.equal(again._favoritesFailedCount, 1);
    assert.doesNotMatch(again.dataNotice, /已不存在/);
    const restored = replaceCommunityEntries(again, book([post(), post({ id: absent })]));
    syncFavoriteSourceStatus(restored);
    assert.equal(restored.dataNotice, '');
  }
}

// 回源期间另页新增的键不在第一份投影范围内，首批缺项不能算上它。
{
  const reading = deferred(), gate = deferred();
  const source = book([post(), post({ id: '5678abcd' })]);
  Object.assign(state, { codexes: [COMMUNITY_META], codexCache: new Map(), favs: new Set(['community:1234abcd']) });
  const { buildFavoritesCodex } = await atlasModule('fav-codex', {
    state, fetchCodex: async () => { reading.resolve(); await gate.promise; return source; },
    readBookSelection: async () => null, buildTreeFromEntries, hasEntryImage,
  }, ['./view-work.js', './favorites-backup-core.js', './access.js', './media.js']);
  const pending = buildFavoritesCodex();
  await reading.promise;
  state.favs = new Set([...state.favs, 'community:5678abcd']);
  gate.resolve();
  const first = await pending;
  assert.doesNotMatch(first.dataNotice, /已不存在/);
  assert.equal((await buildFavoritesCodex()).entries.length, 2);
}

// 初次成功，聚焦时社区失败，再恢复。其它来源的失败不能被吞掉。
for (const staticFailure of [false, true]) {
  const view = virtualBook('favorites');
  if (staticFailure) view._favoriteFailures = { items: [{ source: 'B', keys: ['B:1'] }] };
  const test = await runtime({ view, favorites: ['community:1234abcd', 'B:1'],
    next: () => { throw new Error('offline'); } });
  await test.refresh();
  assert.equal(state.codex._favoritesFailedCount, 1 + Number(staticFailure));
  assert.match(state.codex.dataNotice, /加载失败/);
  assert.ok(!state.codex.entries.some(entry => entry.communityId));
  test.setResult(oldBook());
  await test.refresh();
  assert.ok(state.codex.entries.some(entry => entry.communityId));
  assert.equal(state.codex._favoritesFailedCount, Number(staticFailure));
}

// 多来源失败后，重取社区只清除社区提示。别页删除、撤销、别名归并都按实时库重算。
{
  const view = { ...virtualBook('favorites'), communityStamp: 'unavailable', communityContentStamp: '',
    _favoriteFailures: { lockedCount: 1, missingCount: 2, items: [
      { source: 'community', keys: ['community:1234abcd'] }, { source: 'B', keys: ['B:1', 'B:old'] },
    ] }, _favoritesFailedCount: 2 };
  view.entries = view.entries.filter(entry => !entry.communityId);
  const test = await runtime({ view, next: oldBook(), favorites: ['community:1234abcd', 'B:1', 'B:old'] });
  await test.refresh();
  assert.ok(state.codex.entries.some(entry => entry.communityId));
  assert.equal(state.codex._favoritesFailedCount, 1);
  assert.match(state.codex.dataNotice, /1 条收藏所在的法典加载失败/);
  state.favs.delete('B:1');
  await test.refreshFavorites();
  assert.equal(state.codex._favoritesFailedCount, 1);
  state.favs.delete('B:old');
  await test.refreshFavorites();
  assert.equal(state.codex._favoritesFailedCount, 0);
  assert.doesNotMatch(state.codex.dataNotice, /加载失败/);
  assert.match(state.codex.dataNotice, /另有 1 条.+2 条收藏的源词条/);
  state.favs.add('B:1');
  await test.refreshFavorites();
  assert.equal(state.codex._favoritesFailedCount, 1);
}

// 没有社区来源的收藏视图保持完整原对象；不得因后台已加载社区而注入另一份条目。
{
  const unrelated = { id: 'favorites', view: 'favorites', communityStamp: '', entries: [{ id: 'other-entry', _srcCodexId: 'other' }] };
  const test = await runtime({ virtualResult: unrelated, cached: oldBook(), favorites: ['other:other-entry'] });
  await test.enterFavorites();
  assert.equal(state.codex, unrelated);
}

// 独立冻结旧收藏墙，再让新库的来源保持未决。旧用户的列表、详情、夹筛选均需立即清空。
{
  const view = virtualBook('favorites');
  const gate = deferred();
  const test = await runtime({ view, cached: oldBook(), virtualResult: gate.promise,
    favorites: ['other:other-entry'] });
  state.lightbox.entry = view.entries[0];
  state.favFolder = 'private';
  state.favSource = 'other';
  state.favs = new Set(['second:new']);
  const loading = test.refreshFavorites({ libraryChanged: true });
  assert.deepEqual(state.codex.entries, [], '新库的第一册还没到也不能保留旧收藏候选');
  assert.deepEqual(test.builtKeys(), []);
  assert.equal(state.lightbox.entry, null);
  assert.equal(state.favFolder, '');
  assert.equal(state.favSource, '');
  gate.resolve({ ...view, entries: [{ id: 'new', _srcCodexId: 'second' }] });
  await loading;
  assert.deepEqual(state.codex.entries.map(row => row.id), ['new']);
}

console.log('community refresh runtime: PASS');

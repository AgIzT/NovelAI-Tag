import { virtualViewsFixture, bookNavigationFixture, resultFixture, searchControllerFixture } from './atlas-module-fixture.mjs';
import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import { createBrowseState } from '../site/assets/app/browse-state.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSiteAnalytics } from '../site/assets/app/site-analytics.js';
import { prepareSearchZh } from '../site/assets/app/search-zh.js';
import { parseSearchQuery } from '../site/assets/app/search.js';
import { encodePathCode } from '../site/assets/app/path-code.js';
import { createSearchState } from '../site/assets/app/search-state.js';
import { waitForConsumer } from '../site/assets/app/view-work.js';

function fixture() {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const calls = [];
  const host = {
    navigator: {}, location: { protocol: 'https:', origin: 'https://metrics.example.test' },
    Date: { now: () => now }, AbortController,
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url, options) { calls.push(options); return Response.json({ enabled: true }); },
  };
  for (const key of ['localStorage', 'sessionStorage', 'crypto']) {
    Object.defineProperty(host, key, { get() { throw new Error(`Forbidden analytics access: ${key}`); } });
  }
  const analytics = createSiteAnalytics({ enabled: true, host });
  return {
    analytics,
    async tick(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) { timers.delete(id); timer.fn(); }
      }
      await Promise.resolve();
    },
    events: () => calls.filter(call => call.method === 'POST').flatMap(call => JSON.parse(call.body).events),
  };
}

const result = (scope = 'codex', hasResults = true) => ({ active: true, valid: true, hasResults, scope });
for (const scope of ['codex', 'site', 'favorites']) {
  for (const hasResults of [false, true]) {
    const f = fixture();
    await f.analytics.start();
    const settle = f.analytics.beginSearch();
    settle(result(scope, hasResults));
    await f.tick(799); await f.analytics.flush();
    assert.deepEqual(f.events(), []);
    await f.tick(1); await f.analytics.flush();
    assert.deepEqual(f.events(), [{ name: hasResults ? 'search_success' : 'search_empty', detail: scope }]);
    settle(result(scope, hasResults));
    await f.tick(800); await f.analytics.flush();
    assert.equal(f.events().length, 1, 'a completed observation cannot count twice');
    f.analytics.stop();
  }
}

for (const invalid of [{ active: false }, { valid: false }, { scope: 'unknown' }]) {
  const f = fixture();
  await f.analytics.start();
  const settle = f.analytics.beginSearch();
  settle(result());
  await f.tick(799);
  settle({ ...result(), ...invalid });
  await f.tick(1); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'an invalid/inactive callback cancels its already scheduled result');
  settle(result());
  await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'a canceled callback cannot resurrect its observation');
  f.analytics.stop();
}

{
  const f = fixture();
  await f.analytics.start();
  const old = f.analytics.beginSearch();
  old(result('codex', false));
  await f.tick(799);
  const latest = f.analytics.beginSearch();
  latest(result('site'));
  old({ ...result(), valid: false });
  await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'site' }], 'an obsolete callback cannot cancel a newer search');
  f.analytics.stop();
}

{
  const f = fixture();
  await f.analytics.start();
  const settle = f.analytics.beginSearch();
  settle(result('favorites', false));
  await f.tick(400);
  settle(result('favorites', true));
  await f.tick(400); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'updated results restart only the metrics settling timer');
  await f.tick(400); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'favorites' }]);
  f.analytics.cancelSearch(); await f.analytics.flush();
  assert.equal(f.events().length, 1, 'canceling does not erase already completed events');
  f.analytics.stop();
}

async function source(path) { return readFile(new URL(`../site/assets/${path}`, import.meta.url), 'utf8'); }
function between(text, start, end) {
  const left = text.indexOf(start);
  const right = text.indexOf(end, left + start.length);
  assert.ok(left >= 0 && right > left, `Missing action boundary: ${start}`);
  return text.slice(left, right);
}
function bindFunction(text, deps) {
  if (deps.state) deps = { ...createSearchState(deps.state), ...deps };
  return new Function(...Object.keys(deps), `return (${text.replace(/^export /, '')});`)(...Object.values(deps));
}

const app = await source('app.js');
const ui = await source('app/ui.js');
function filterDependencies(state, plan, analytics) {
  return {
    state, compileSearchState: () => plan,
    cancelSiteSearchObservation: () => analytics.cancelSearch(),
  };
}

// 改选后若取消，原查询仍需要译名补算。换页、改词或输入草稿后则不能再补。
for (const action of ['cancel', 'replace', 'edit', 'draft']) {
  const state = { codex: { id: 'a', entries: [{ id: 'match', tags: 'cat' }] }, searchScope: 'codex',
    activePath: [], query: '猫', searchFilterValues: [] };
  const navigation = createViewNavigation();
  const input = { value: state.query };
  let resolve, ready = false;
  const pending = new Promise(done => { resolve = done; });
  const events = [];
  const apply = await resultFixture({
    state, viewNavigation: navigation, window: { scrollY: 0 }, $: () => input,
    prepareSearchZh: () => ready ? { translated: new Map([['猫', ['cat']]]) } : { pending },
  });
  apply({ onSearchSettled: result => events.push(result) });
  assert.equal(events[0].pending, true);
  assert.deepEqual(state.list, []);
  const request = navigation.begin({ id: 'b' });
  if (action === 'replace') state.codex = { id: 'b', entries: [] };
  if (action === 'edit') createSearchState(state).compileSearchState('dog');
  if (action === 'draft') input.value = 'dog';
  if (action === 'cancel') request.controller.abort();
  else request.finish();
  ready = true;
  resolve();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(state.list.map(entry => entry.id), action === 'cancel' ? ['match'] : [], action);
  assert.equal(events.length, action === 'cancel' ? 2 : 1, action);
  if (action === 'cancel') assert.equal(events.at(-1).hasResults, true);
}

// 失败的来源可能含唯一命中。已就绪的另一册仍能独立判断目录已改名或不可访问。
for (const cause of ['pending', 'missing', 'ready', 'community', 'complete']) {
  const pathCode = encodePathCode(['Group']);
  const state = { siteSearchView: true, activePath: [], query: '', searchScope: 'site',
    searchFilterValues: ['dir:' + (cause === 'community' ? 'community' : 'a') + ':' + pathCode],
    codex: { id: 'site-search', view: 'site-search', entries: [],
      _siteSearchComplete: cause === 'complete', _siteSearchPendingSources: Number(cause === 'pending'),
      _siteSearchFailedSources: Number(!['complete', 'pending'].includes(cause)),
      communityStamp: cause === 'community' ? 'unavailable' : '',
      _sourceDirectoryTrees: [{ codexId: cause === 'ready' ? 'a' : cause === 'community' ? 'community' : 'b' }] } };
  const statuses = [], results = [];
  const f = fixture(); await f.analytics.start();
  const observer = f.analytics.beginSearch();
  const apply = await resultFixture({ state, renderSearchStatus: value => statuses.push(value) });
  apply({ onSearchSettled(value) { results.push(value); observer(value); } });
  const invalid = ['ready', 'complete'].includes(cause);
  assert.deepEqual(state.searchPlan.issues.map(issue => issue.code), invalid ? ['directory_unavailable'] : [], cause);
  assert.equal(results[0].valid, !invalid, cause);
  if (cause === 'pending') assert.equal(statuses.at(-1).pending, true);
  if (cause === 'missing' || cause === 'community') {
    assert.ok(statuses.at(-1).actions.some(action => action.id === 'reload-site-search'), cause);
  }
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), [], cause + ' must not count as a confirmed empty result');
  f.analytics.stop();
}

// 收藏键都能读到，也不能用不完整的来源目录判定筛选条件错误。
for (const source of ['a', 'community']) {
  for (const partial of [true, false]) {
    const state = { favoritesView: true, activePath: [], query: '', searchScope: 'codex',
      searchFilterValues: ['dir:' + source + ':' + encodePathCode(['Group'])],
      codex: { id: 'favorites', view: 'favorites', entries: [], _favoritesFailedCount: 0,
        _sourceDirectoryTrees: [{ codexId: source, partial }, { codexId: 'other', partial: true }] } };
    const results = [], statuses = [];
    const apply = await resultFixture({ state, renderSearchStatus: status => statuses.push(status) });
    apply({ onSearchSettled: value => results.push(value) });
    assert.equal(state.searchPlan.hasErrors, !partial);
    if (partial) {
      assert.equal(results[0].failed, true);
      assert.doesNotMatch(statuses.at(-1).message, /0 条图片结果|查询条件有误/);
    }
  }
}

// 无法读取整个绘集、译名或最后一本时，不能上报已确认的零命中。正常查空和有命中的部分结果分别保留原语义。
for (const cause of ['community', 'translation', 'failed', 'partial-hit', 'empty']) {
  const site = ['failed', 'partial-hit'].includes(cause);
  const state = { siteSearchView: site, activePath: [], query: 'cat', searchScope: site ? 'site' : 'codex',
    searchFilterValues: [], codex: { id: cause === 'community' ? 'community' : site ? 'site-search' : 'a',
      entries: cause === 'partial-hit' ? [{ id: 'one', title: 'cat' }] : [],
      communityStamp: cause === 'community' ? 'unavailable' : '', _siteSearchFailedSources: Number(site),
      _siteSearchComplete: !site } };
  const f = fixture(); await f.analytics.start();
  const apply = await resultFixture({ state, prepareSearchZh: () => cause === 'translation' ? { failed: true } : null });
  apply({ onSearchSettled: f.analytics.beginSearch() });
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), cause === 'empty' ? [{ name: 'search_empty', detail: 'codex' }]
    : cause === 'partial-hit' ? [{ name: 'search_success', detail: 'site' }] : [], cause);
  f.analytics.stop();
}

for (const site of [true, false]) {
  const state = { siteSearchView: site, activePath: [], query: 'cat', searchScope: site ? 'site' : 'codex',
    searchFilterValues: [], codex: site
      ? { id: 'site-search', view: 'site-search', entries: [], _siteSearchComplete: false, _siteSearchFailedSources: 0 }
      : { id: 'community', dataSource: 'community', dataNotice: 'partial', entries: [{ title: 'dog' }] } };
  const statuses = [], results = [];
  const apply = await resultFixture({ state, renderSearchStatus: status => statuses.push(status),
    communitySelection: () => ({ scope: list => list, order: list => list }) });
  apply({ onSearchSettled: value => results.push(value) });
  assert.equal(results.at(-1).failed, true, '部分来源可用时不能确认查空');
  assert.doesNotMatch(statuses.at(-1)?.message || '', /0 条图片结果/);
  if (site) assert.ok(statuses.at(-1).actions.some(action => action.id === 'reload-site-search'));
}

// 收藏中的慢书可能含有唯一命中。慢于统计窗口也不能显示或记录假零结果。
for (const delay of [500, 900]) {
  const f = fixture(); await f.analytics.start();
  const state = { codex: { entries: [], _favoritesPendingSources: 1 }, favoritesView: true,
    siteSearchView: false, activePath: [], query: 'cat', searchScope: 'codex', searchFilterValues: [], updateFilter: '' };
  const plan = parseSearchQuery('cat');
  const statuses = [];
  const deps = { ...filterDependencies(state, plan, f.analytics), window: { scrollY: 0 },
    renderSearchFilters() {}, renderRelatedDirectories() {}, searchFilterViewModels: () => [],
    renderSearchStatus: v => statuses.push(v), splitSearchPhrases: () => '', COMMUNITY_CODEX_ID: 'community',
    installRefreshedCodex: next => { state.codex = next; },
    notifyCodexDataStatus() {}, reconcileCommunityView: view => view };
  const applyFilter = await resultFixture(deps);
  const { updateFavoriteSources: update } = await virtualViewsFixture({ ...deps, applyFilter });
  applyFilter({ onSearchSettled: f.analytics.beginSearch() });
  assert.equal(statuses.at(-1)?.pending, true);
  await f.tick(delay); await f.analytics.flush();
  assert.deepEqual(f.events(), []);
  update({ entries: [{ id: 'cat', title: 'cat' }], _favoritesPendingSources: 0 });
  await f.tick(900); await f.analytics.flush();
  assert.equal(statuses.at(-1), null);
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'favorites' }]);
  f.analytics.stop();
}

// 全站首查仍在准备时，收藏先补进另一条卡片。取消后显示最新收藏，不残留未落地的词与筛选。
{
  const state = { codex: { id: 'favorites', view: 'favorites', entries: [{ id: 'cat', title: 'cat' }] },
    favoritesView: true, activePath: [], query: '', searchFilterValues: [], searchScope: 'site' };
  const search = createSearchState(state);
  const apply = await resultFixture({ state, ...search });
  apply();
  search.compileSearchState('dog', ['title:dog'], { preparing: true });
  state.codex = { ...state.codex, entries: [...state.codex.entries, { id: 'fox', title: 'fox' }] };
  apply({ transition: 'blocking', updatingSources: true });
  assert.deepEqual(state.list.map(item => item.id), ['cat', 'fox']);
  assert.equal(search.requestedSearch().query, 'dog');
  search.discardPreparedSearch();
  assert.equal(state.query, '');
  assert.deepEqual(state.searchFilterValues, []);
}

// 切换权限后只重启首批未完成的查询。原调用者要等新的结果，不能提前结算首条搜索历史。
for (const favoritesView of [true, false]) {
  const codex = { id: favoritesView ? 'favorites' : 'a' };
  const state = { codex, browseCodex: { id: 'a' }, query: 'dog', favoritesView, searchFilterValues: [],
    activePath: [], searchScope: 'site', siteSearchView: false };
  const requests = [], committed = [];
  const search = createSearchState(state);
  search.setSearchScope('site');
  search.compileSearchState(state.query);
  const deps = {
    state, ...search, viewNavigation: createViewNavigation(), $: () => ({ value: state.query }),
    prepareSearchZh: () => null, prepareAccessView: async () => null, stopFavoritesLoad() {},
    reconcileCommunityView: view => view,
    startSiteSearchFeed() {
      const gate = Promise.withResolvers();
      const feed = {
        current: () => !feed.stopped, ready: gate.promise,
        stop() { feed.stopped = true; gate.resolve(null); },
        publish() { gate.resolve(feed.latest = { id: 'site-search', _siteSearchComplete: true, entries: [{ id: 'hit' }] }); },
      };
      requests.push(feed);
      return feed;
    },
    openSiteSearchView: async options => { committed.push(options); state.siteSearchView = true; },
    cancelSiteSearchObservation() {}, refreshOpenOrganize() {}, invalidateAccessViewMemo() {}, isCodexLocked: () => false, tryDeferredCommunityDetail() {},
    renderTree() {}, renderCodexHeader() {}, applyFilter() {}, syncUrlState() {},
  };
  const controller = await searchControllerFixture(deps);
  const nav = await bookNavigationFixture({ ...deps, ...controller });
  let finished = false;
  const pending = controller.applyInteractiveSearch({ historyMode: 'push', sessionId: 'first' }).then(() => { finished = true; });
  assert.equal(requests.length, 1);
  nav.refreshAccessView({ revoked: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests[0].stopped && !finished);
  assert.equal(requests.length, 2);
  requests[1].publish();
  await pending;
  assert.equal(committed.length, 1);
  assert.equal(committed[0].historyMode, 'push');
  assert.equal(committed[0].sessionId, 'first');
  assert.deepEqual(committed[0].snapshot.entries, [{ id: 'hit' }]);
}

// 不需要下载的本书和已齐全站也可能仍在计算。后来点选收藏时，让收藏先落地或取消。
for (const site of [false, true]) for (const cancel of [false, true]) {
  const state = { codex: { id: site ? 'site-search' : 'a', _siteSearchComplete: true }, siteSearchView: site,
    query: '', searchScope: site ? 'site' : 'codex', searchFilterValues: [] };
  const search = createSearchState(state);
  search.compileSearchState('dog', [], { preparing: true });
  const viewNavigation = createViewNavigation();
  const ready = Promise.withResolvers();
  const events = [];
  const controller = await searchControllerFixture({
    state, ...search, viewNavigation, window: { scrollY: 0 }, $: () => ({ value: 'dog' }),
    prepareSearchZh: () => null, prepareAccessView: () => ready.promise,
    stopFavoritesLoad() { events.push('stop'); }, cancelSiteSearchObservation() {},
    applyFilter() { events.push('list'); }, syncUrlState() { events.push('history'); },
  });
  const loading = controller.applyInteractiveSearch({ historyMode: 'push' });
  const opening = viewNavigation.begin({ id: 'favorites' });
  ready.resolve(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['stop'], '收藏尚未决时，旧搜索不得提前发布');
  if (cancel) opening.controller.abort();
  else { controller.cancelInteractiveSearch(); opening.finish(); }
  await loading;
  assert.deepEqual(events, cancel ? ['stop', 'list', 'history'] : ['stop']);
  assert.equal(state.query, cancel ? 'dog' : '');
}

// The search box can change before the older request has even entered the site view.
// A later book choice wins. Cancelling that choice must leave the original query usable.
for (const keepBook of [true, false]) {
  const state = { query: 'cat', searchScope: 'site', searchFilterValues: [], siteSearchView: false };
  let publish, finish, rendered = 0, stopped = false;
  let skeleton, message;
  const classes = new Set();
  const feed = {
    current: () => !stopped, stop() { stopped = true; },
    ready: new Promise(resolve => { publish = resolve; }),
    complete: new Promise(() => {}),
  };
  const deps = {
    state, viewNavigation: createViewNavigation(), ...createSearchState(state), parseSearchQuery, prepareSearchZh: () => null,
    $: () => ({ value: state.query, textContent: message, classList: {
      add: value => classes.add(value), remove: value => classes.delete(value),
    } }),
    showSkeleton: token => { skeleton = token; },
    replaceSkeleton: (token, fn) => { if (skeleton === token) { skeleton = null; fn(); } },
    renderSearchStatus: status => { message = status?.message; },
    prepareAccessView: async () => null, stopFavoritesLoad() {},
    waitForConsumer, reconcileCommunityView: view => view, startSiteSearchFeed: () => feed,
    openSiteSearchView: async ({ snapshot }) => {
      rendered++;
      assert.strictEqual(snapshot, feed.latest);
      state.siteSearchView = true;
    },
    recordSiteEvent() { assert.fail('unexpected search error'); },
  };
  const controller = await searchControllerFixture(deps);
  const actions = {
    run: controller.applyInteractiveSearch,
    choose(settled) {
      const pending = deps.viewNavigation.begin({ id: 'another' });
      settled.then(pending.finish);
    },
    complete(changed) { if (changed) controller.cancelInteractiveSearch(); },
  };
  let cancelled = false;
  actions.run({ waitForSources: true }).then(() => { cancelled = true; });
  assert.ok(skeleton && classes.has('is-restoring-search') && message);
  state.query = 'dog';
  const work = actions.run({});
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!skeleton && !classes.size && !message, '取消后退出等待态');
  assert.ok(cancelled, '改词不必等旧链接的全部来源，且保留共享下载');
  assert.equal(stopped, false);
  actions.choose(new Promise(resolve => { finish = resolve; }));
  feed.latest = { view: 'site-search', entries: [], _siteSearchComplete: true };
  publish(feed.latest);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rendered, 0);
  actions.complete(keepBook);
  finish();
  await work;
  assert.equal(rendered, keepBook ? 0 : 1);
  assert.equal(stopped, keepBook);
}

{
  const f = fixture(); await f.analytics.start();
  const state = { codex: { entries: [], _siteSearchPendingSources: 1 }, siteSearchView: true,
    activePath: [], updateFilter: '', searchScope: 'site' };
  const filter = await resultFixture(filterDependencies(state, parseSearchQuery('cat'), f.analytics));
  const onSearchSettled = f.analytics.beginSearch();
  filter({ onSearchSettled });
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'no zero-result event while a source is still pending');
  state.codex = { entries: [{ id: 'cat', title: 'cat' }], _siteSearchComplete: true };
  filter({ onSearchSettled });
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'site' }]);
  f.analytics.stop();
}

for (const scope of ['codex', 'site', 'favorites']) {
  const f = fixture(); await f.analytics.start();
  const plan = { hasActiveSearch: true, hasErrors: false, filters: [], positiveTerms: [] };
  const state = { codex: { entries: [{}] }, favoritesView: scope === 'favorites', siteSearchView: scope === 'site', activePath: [],
    query: 'cat', searchFilterValues: [], updateFilter: '', searchScope: scope === 'codex' ? 'codex' : 'site' };
  const filter = await resultFixture(filterDependencies(state, plan, f.analytics));
  const { applyObservedSearch: observed } = await searchControllerFixture({
    beginSiteSearchObservation: () => f.analytics.beginSearch(),
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    applyFilter: filter, syncUrlState() {},
  });
  await observed(); await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: scope }], 'real search/filter bodies preserve scope and valid completion');
  f.analytics.stop();
}

{
  const f = fixture(); await f.analytics.start();
  const plan = { hasActiveSearch: true, hasErrors: false, filters: [], positiveTerms: [] };
  const state = { codex: { entries: [] }, favoritesView: false, siteSearchView: false, searchScope: 'site',
    query: 'cat', searchFilterValues: [], activePath: [], updateFilter: '' };
  const filter = await resultFixture(filterDependencies(state, plan, f.analytics));
  const pending = [];
  let renders = 0;
  const deps = {
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    viewNavigation: createViewNavigation(), SITE_SEARCH_CODEX_ID: 'site-search', stopFavoritesLoad() {}, cancelInteractiveSearch() {}, cancelCodexSwitch() {}, virtualView: () => state.siteSearchView, invalidateOrganizeRequest() {},
    parseSearchQuery, prepareSearchZh, prepareViewBaseCodex: async () => state.codex,
    syncCommunityBrowseCodex() {}, reconcileCommunityView: codex => codex,
    ...createBrowseState(state), commitCodexView: (_seq, _options, render) => render(),
    showSkeleton() {}, hideSkeleton() {}, setLoading() {}, clearMasonry() {}, setOnlyFavControl() {},
    buildSiteSearchCodex: () => new Promise(resolve => pending.push(resolve)),
    prepareFilter: async () => null, shouldSearchSite: createSearchState(state).shouldSearchSite,
    runCodexViewTransition: async (seq, render) => render(), replaceSkeleton: (seq, render) => render(),
    renderCodexView(codex, seq, args) {
      renders++;
      state.codex = codex;
      state.siteSearchView = true;
      args.onEnter?.();
      filter({ onSearchSettled: args.options.onSearchSettled });
    },
    recordSiteEvent() { assert.fail('no data error expected'); },
  };
  const { openSiteSearchView: open } = await virtualViewsFixture(deps);
  const { applySearch: apply, applyObservedSearch: observed } = await searchControllerFixture({
    beginSiteSearchObservation: () => f.analytics.beginSearch(),
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    openSiteSearchView: open, applyFilter: filter,
    syncUrlState() {}, historyModeFor: () => 'replace',
  });
  const old = observed();
  await Promise.resolve();
  const latest = observed();
  await Promise.resolve();
  pending[0]({ entries: [] }); await old;
  assert.equal(renders, 0, 'real async site search rejects the obsolete load generation');
  await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), []);
  pending[1]({ entries: [{}] }); await latest;
  await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'site' }]);
  state.siteSearchView = false;
  const departed = observed();
  await Promise.resolve();
  state.searchScope = 'codex';
  await apply();
  pending[2]({ entries: [] }); await departed;
  await f.tick(800); await f.analytics.flush();
  assert.equal(renders, 1, 'departing rejects the late site-search render');
  assert.equal(f.events().length, 1, 'departing never counts the late async callback');
  f.analytics.stop();
}

for (const operation of ['raw-search', 'raw-results', 'invalid-results']) {
  const f = fixture(); await f.analytics.start();
  const plan = { hasActiveSearch: true, hasErrors: false, filters: [], positiveTerms: [] };
  const state = { codex: { entries: [{}] }, favoritesView: false, siteSearchView: false, activePath: [], updateFilter: '' };
  const filter = await resultFixture(filterDependencies(state, plan, f.analytics));
  const settle = f.analytics.beginSearch();
  filter({ onSearchSettled: settle });
  await f.tick(799);
  if (operation === 'raw-search') {
    const { applySearch: apply } = await searchControllerFixture({
      state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
      applyFilter: filter, syncUrlState() {}, historyModeFor: () => 'replace',
    });
    await apply();
  } else if (operation === 'raw-results') {
    state.codex.entries = [];
    filter();
  } else {
    plan.hasErrors = true;
    filter({ onSearchSettled: settle });
  }
  await f.tick(1); await f.analytics.flush();
  assert.deepEqual(f.events(), [], `${operation} cancels the previous pending result`);
  f.analytics.stop();
}

{
  const f = fixture(); await f.analytics.start();
  const settle = f.analytics.beginSearch(); settle(result('codex', false));
  await f.tick(799);
  let returnedByHistory = false;
  const state = { query: 'example', searchFilterValues: [] };
  const text = between(ui, '  const applySearchConditions = async ', '\n  const pendingSyntax');
  const body = text.trim().replace(/^const applySearchConditions = /, '').replace(/;$/, '');
  const clear = bindFunction(body, {
    awaitingBook: false,
    state, window: { scrollY: 0 },
    searchInput: { value: state.query }, updateSearchClear() {},
    searchHistoryIntent: { begin: () => ({ needsInitialHistory: false, layered: false, historyMode: 'replace' }) },
    mobileQuery: { matches: false }, topHistoryLayerId: () => '',
    goBackFromSearch() { returnedByHistory = true; return true; },
    uiActions: { cancelSearchWork() {}, cancelSearchObservation: () => f.analytics.cancelSearch(), applySearch() { assert.fail('history early return must remain unchanged'); } },
  });
  await clear({ query: '' });
  assert.equal(returnedByHistory, true);
  await f.tick(1); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'real clear/history early return cancels before the old 800 ms deadline');
  settle(result()); await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'a late async callback after clear is also obsolete');
  f.analytics.stop();
}

// Execute navigation entry bodies until their first existing business operation.
// A sentinel avoids loading content or changing routes while proving early cancellation.
for (const start of ['loadCodex', 'openFavoritesView', 'openSiteSearchView', 'exitSiteSearchView', 'refreshFavoritesView']) {
  for (const observed of [false, true]) {
    const f = fixture(); await f.analytics.start();
    const settle = f.analytics.beginSearch(); settle(result()); await f.tick(799);
    const sentinel = new Error('stop before business action');
    const deps = {
      cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
      window: { get scrollY() { throw sentinel; } }, state: new Proxy({}, { get() { throw sentinel; } }),
    };
    const action = start === 'loadCodex'
      ? (await bookNavigationFixture(deps)).loadCodex
      : (await virtualViewsFixture(deps))[start];
    const options = observed ? { onSearchSettled: settle } : {};
    try {
      if (start === 'loadCodex') await action('next-book', options);
      else await action(options);
      assert.fail('expected business sentinel');
    } catch (error) { assert.equal(error, sentinel); }
    await f.tick(1); await f.analytics.flush();
    assert.equal(f.events().length, observed ? 1 : 0, `${start}: raw navigation cancels, observed forwarding preserves the callback`);
    f.analytics.stop();
  }
}

assert.ok(app.includes('cancelSearchObservation: cancelSiteSearchObservation'));
console.log('PASS search observation cancellation: 800 ms clear/history, raw search/results, invalid callbacks, navigation, scopes, latest-only completion');

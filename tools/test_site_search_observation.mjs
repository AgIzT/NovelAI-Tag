import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createSiteAnalytics } from '../site/assets/app/site-analytics.js';
import { prepareSearchZh } from '../site/assets/app/search-zh.js';
import { parseSearchQuery } from '../site/assets/app/search.js';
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
  return new Function(...Object.keys(deps), `return (${text.replace(/^export /, '')});`)(...Object.values(deps));
}

const app = await source('app.js');
const ui = await source('app/ui.js');
const applyBody = between(app, 'export async function applySearch(', '\nfunction searchDirectoryOptions(');
const filterBody = between(app, 'export function applyFilter(', '\n/* 取消、撤销');
const observedBody = between(app, 'async function applyObservedSearch(', '\nexport async function applySearch(');
function filterDependencies(state, plan, analytics) {
  return {
    state, accessibleEntries: () => state.codex.entries, cancelSiteSearchObservation: () => analytics.cancelSearch(), compileSearchState: () => plan,
    prepareSearchZh,
    isHeadCodex: () => false, hurryHead() {}, isCodexLocked: () => false, isEntryAccessBlocked: () => false,
    listSearchDirectories: () => [], searchDirectoryOptions: () => [], virtualView: () => state.siteSearchView || state.favoritesView,
    matchSearchPlan: () => true, codexUpdateFilters: () => [], entryMatchesUpdateFilter: () => true,
    filterFavoritesScope: value => value, isContentBlocked: () => false, filterFavoritesEntries: value => value,
    sortCategoryEntries: value => value,
    rankSearchResults: value => value, pinFeatured: value => value, findRelatedDirectories: () => [],
    // 单画师按画风重排（原型）：普通法典视图不进单画师分支
    inSingleSection: () => false, selectStyleEntries: list => list, styleLocation: () => null,
    sortStyleEntries: list => list, deduplicateStyleEntries: list => list, styleActive: () => false,
    renderSearchExperience() {}, updateResultBar() {}, syncFavoritesView() {}, renderFavoritesRail() {},
    renderFavoritesHeader() {}, refreshFavoriteBadges() {}, renderList() {}, updateBlockingSummary() {},
  };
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
  deps.renderSearchExperience = bindFunction(between(app, 'function renderSearchExperience(', '\nlet searchFeed ='), deps);
  const applyFilter = bindFunction(filterBody, deps);
  const update = bindFunction(between(app, 'function updateFavoriteSources(', '\nexport async function openFavoritesView('),
    { ...deps, applyFilter });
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
    state, parseSearchQuery, prepareSearchZh: () => null, hasActiveSearchState: () => true,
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
  const actions = new Function(...Object.keys(deps), `
    let codexLoadSeq = 1, pendingCodexLoad = null;
    ${between(app, 'let searchFeed = null;', '\nexport function applyFilter(')}
    return { run: applyInteractiveSearch, choose(settled) { pendingCodexLoad = { seq: ++codexLoadSeq, settled }; },
      complete(changed) { if (changed) cancelInteractiveSearch(); pendingCodexLoad = null; } };
  `)(...Object.values(deps));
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
  const filter = bindFunction(filterBody, filterDependencies(state, parseSearchQuery('cat'), f.analytics));
  const onSearchSettled = f.analytics.beginSearch();
  filter({ onSearchSettled });
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), [], 'no zero-result event while a source is still pending');
  state.codex = { entries: [{}], _siteSearchComplete: true };
  filter({ onSearchSettled });
  await f.tick(900); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: 'site' }]);
  f.analytics.stop();
}

for (const scope of ['codex', 'site', 'favorites']) {
  const f = fixture(); await f.analytics.start();
  const plan = { hasActiveSearch: true, hasErrors: false, filters: [], positiveTerms: [] };
  const state = { codex: { entries: [{}] }, favoritesView: scope === 'favorites', siteSearchView: scope === 'site', activePath: [], updateFilter: '', searchScope: scope };
  const filter = bindFunction(filterBody, filterDependencies(state, plan, f.analytics));
  const apply = bindFunction(applyBody, {
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    hasActiveSearchState: () => true, applyFilter: filter, syncUrlState() {}, historyModeFor: () => 'replace',
  });
  const observed = bindFunction(observedBody, { beginSiteSearchObservation: () => f.analytics.beginSearch(), applySearch: apply });
  await observed(); await f.tick(800); await f.analytics.flush();
  assert.deepEqual(f.events(), [{ name: 'search_success', detail: scope }], 'real search/filter bodies preserve scope and valid completion');
  f.analytics.stop();
}

{
  const f = fixture(); await f.analytics.start();
  const plan = { hasActiveSearch: true, hasErrors: false, filters: [], positiveTerms: [] };
  const state = { codex: { entries: [] }, favoritesView: false, siteSearchView: false, searchScope: 'site', active: true, activePath: [], updateFilter: '' };
  const filter = bindFunction(filterBody, filterDependencies(state, plan, f.analytics));
  const pending = [];
  let renders = 0;
  const deps = {
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    pendingCodexLoad: null, stopFavoritesLoad() {}, cancelInteractiveSearch() {}, cancelCodexSwitch() {}, virtualView: () => state.siteSearchView, invalidateOrganizeRequest() {},
    parseSearchQuery, prepareSearchZh, prepareViewBaseCodex: async () => state.codex,
    syncCommunityBrowseCodex() {}, reconcileCommunityView: codex => codex,
    normalizeCodexRoutePath: () => [], commitCodexView: (_seq, _options, render) => render(),
    showSkeleton() {}, hideSkeleton() {}, setLoading() {}, clearMasonry() {}, setOnlyFavControl() {},
    buildSiteSearchCodex: () => new Promise(resolve => pending.push(resolve)),
    siteSearchStillWanted: () => state.searchScope === 'site' && state.active,
    runCodexViewTransition: async (seq, render) => render(), replaceSkeleton: (seq, render) => render(),
    renderCodexView(codex, seq, args) {
      renders++;
      state.codex = codex;
      args.enterView();
      filter({ onSearchSettled: args.options.onSearchSettled });
    },
    recordSiteEvent() { assert.fail('no data error expected'); },
  };
  const openBody = between(app, 'export async function openSiteSearchView(', '\nexport function exitSiteSearchView(');
  const open = new Function(...Object.keys(deps), `let codexLoadSeq = 0; return (${openBody.replace(/^export /, '')});`)(...Object.values(deps));
  const apply = bindFunction(applyBody, {
    state, window: { scrollY: 0 }, cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
    hasActiveSearchState: () => state.active, openSiteSearchView: open, applyFilter: filter,
    syncUrlState() {}, historyModeFor: () => 'replace',
  });
  const observed = bindFunction(observedBody, { beginSiteSearchObservation: () => f.analytics.beginSearch(), applySearch: apply });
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
  const filter = bindFunction(filterBody, filterDependencies(state, plan, f.analytics));
  const settle = f.analytics.beginSearch();
  filter({ onSearchSettled: settle });
  await f.tick(799);
  if (operation === 'raw-search') {
    const apply = bindFunction(applyBody, {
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
    state, window: { scrollY: 0 }, searchIsActive: () => Boolean(state.query),
    compileSearchState(query) { state.query = query; return { hasActiveSearch: Boolean(query) }; },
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
for (const [start, end] of [
  ['export async function loadCodex(', '\n/* 换书接力'],
  ['export async function openFavoritesView(', '\nexport async function openSiteSearchView('],
  ['export async function openSiteSearchView(', '\nexport function exitSiteSearchView('],
  ['export function exitSiteSearchView(', '\nexport async function openRelatedDirectory('],
  ['async function refreshFavoritesView(', '\nasync function applyAtlasHistoryRoute('],
]) {
  for (const observed of [false, true]) {
    const f = fixture(); await f.analytics.start();
    const settle = f.analytics.beginSearch(); settle(result()); await f.tick(799);
    const sentinel = new Error('stop before business action');
    const action = bindFunction(between(app, start, end), {
      cancelSiteSearchObservation: () => f.analytics.cancelSearch(),
      window: { get scrollY() { throw sentinel; } }, state: new Proxy({}, { get() { throw sentinel; } }),
    });
    const options = observed ? { onSearchSettled: settle } : {};
    try {
      if (start.includes('loadCodex(')) await action('next-book', options);
      else await action(options);
      assert.fail('expected business sentinel');
    } catch (error) { assert.equal(error, sentinel); }
    await f.tick(1); await f.analytics.flush();
    assert.equal(f.events().length, observed ? 1 : 0, `${start}: raw navigation cancels, observed forwarding preserves the callback`);
    f.analytics.stop();
  }
}

assert.ok(app.includes('cancelSearchObservation: cancelSiteSearchObservation'));
assert.ok(app.includes('applyFilter({ resetScroll: true, initialEntry, onSearchSettled: options.onSearchSettled, prepared: options.prepared })'));
console.log('PASS search observation cancellation: 800 ms clear/history, raw search/results, invalid callbacks, navigation, scopes, latest-only completion');

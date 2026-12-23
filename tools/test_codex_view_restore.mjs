import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 可传冻结的 app.js 文件，复现同一组断言在修复前的结果。
const source = await readFile(process.argv[2] || new URL('../site/assets/app.js', import.meta.url), 'utf8');
const start = source.indexOf('function renderCodexView(');
const end = source.indexOf('\nfunction commitCodexView(', start);
assert.ok(start >= 0 && end > start);
const renderSource = source.slice(start, end);
const installStart = source.indexOf('function installRefreshedCodex(');
const installSource = installStart < 0 ? '' : source.slice(installStart, source.indexOf('async function refreshCommunityView(', installStart));
const communityStart = source.indexOf('function unavailableCommunityCodex(');
const communityEnd = source.indexOf('function reconcileCommunityView(', communityStart);
assert.ok(communityStart >= 0 && communityEnd > communityStart);
const communitySource = source.slice(communityStart, communityEnd);

function harness() {
  const state = { favoritesView: false, allowR18g: false, lightbox: { entry: null }, seenAnimated: new Set() };
  const timers = [];
  const opened = [];
  let urlEntry = '';
  let snapshot = null;
  let renderedRoute = null, cancellations = 0;
  const nodes = new Map();
  const noop = () => {};
  const deps = {
    state,
    window: { setTimeout: callback => timers.push(callback) },
    $: key => {
      if (!nodes.has(key)) nodes.set(key, {});
      return nodes.get(key);
    },
    isHeadCodex: () => false, hurryHead() {}, followHead() {}, virtualView: () => false,
    isCodexLocked: () => false,
    closeLightbox: ({ immediate }) => { assert.equal(immediate, true); state.lightbox.entry = null; },
    isContentBlocked: () => false, isEntryAccessBlocked: entry => Boolean(entry.nsfw),
    renderLightbox: noop, refreshLightboxNavigation: noop,
    stopFavoritesLoad: () => { cancellations++; },
    primeResourceHints: noop,
    COMMUNITY_CODEX_ID: 'community', COMMUNITY_META: { id: 'community' }, syncCommunityActions: noop, syncCodexPickerCounts: noop,
    communitySource: { peek: () => snapshot },
    findCodexMeta: () => null,
    normalizeCodex: book => book,
    codexPickerTitle: () => '',
    updateCodexPickerState: noop,
    decodeCodexPathCode: () => [],
    normalizeCodexRoutePath: (_, path) => path,
    isR18gPath: () => false,
    compileSearchState: noop,
    updateSearchClear: noop,
    syncFavoritesView: noop,
    renderTree: noop,
    renderCodexHeader: noop,
    suppressBrowseStateSave: noop,
    applyFilter: noop,
    historyModeFor: () => 'replace',
    syncUrlState: ({ entry }) => { urlEntry = entry; },
    readUrlState: () => ({ entry: urlEntry }),
    openEntryDeepLink: entry => opened.push(entry),
    setLoading: noop,
    notifyCodexDataStatus: noop,
    announceCodexLoaded: noop,
  };
  const api = new Function(...Object.keys(deps), `
    let codexLoadSeq = 1;
    let communityDeferredDeepLink = null;
    let favoritesFolderHistoryActive = false;
    ${communitySource}
    ${installSource}
    ${renderSource}
    return { renderCodexView, nextLoad: () => ++codexLoadSeq };
  `)(...Object.values(deps));
  const codex = { id: 'site-search', title: 'search', tree: [] };
  const render = (autoOpenEntry = true, book = codex) => api.renderCodexView(book, 1, {
    options: { autoOpenEntry, onViewRendered: value => { renderedRoute = value; } },
    parentScrollY: 0,
    enterView: noop,
    selectedCodexId: book => book.id,
    buttonCodex: () => null,
    buttonFallback: () => '',
    resolveUrlState: () => ({ entry: 'old-example' }),
    applyViewUrlState: noop,
    resolveQuery: () => '',
    resolveFilters: () => [],
  });
  return { state, opened, timers, render, renderedRoute: () => renderedRoute, cancellations: () => cancellations, nextLoad: api.nextLoad, setEntry: entry => { urlEntry = entry; },
    setSnapshot: book => { snapshot = book; } };
}

for (const id of ['favorites', 'site-search']) {
  const test = harness();
  const entry = { communityId: '1234abcd', images: [{}] };
  test.state.codex = { id, communityStamp: 'old', entries: [entry] };
  test.state.lightbox.entry = entry;
  test.render(false, { id, view: id, communityStamp: 'new', entries: [{ ...entry, nsfw: true }] });
  assert.equal(test.state.lightbox.entry, null, '重开同一聚合视图时同步撤下已失权的社区详情');
}
{
  const test = harness();
  test.render();
  test.timers[0]();
  assert.deepEqual(test.opened, ['old-example'], '当前深链正常打开');
  assert.deepEqual(test.renderedRoute(), { entry: 'old-example' }, '只向启动入口回报已实际渲染的路由');
  assert.equal(test.cancellations(), 1, '切出收藏后停止增量来源');
}
{
  const test = harness();
  test.render();
  test.nextLoad();
  test.timers[0]();
  assert.deepEqual(test.opened, [], '新视图尚未到齐时，旧视图也不能继续开详情');
}
{
  const test = harness();
  test.render();
  test.nextLoad();
  test.state.codex = { id: 'artist_nai5_personal' };
  test.timers[0]();
  assert.deepEqual(test.opened, [], '从搜索跳到真实词典后，旧延迟动作不能盖回旧图');
}
{
  const test = harness();
  test.render();
  test.setEntry('rank-example');
  test.timers[0]();
  assert.deepEqual(test.opened, [], '同一视图改开另一详情后，旧延迟动作失效');
}
{
  const test = harness();
  test.render();
  test.setEntry('');
  test.timers[0]();
  assert.deepEqual(test.opened, [], '关闭详情后，旧延迟动作不能重开');
}
{
  const test = harness();
  test.render(false);
  assert.equal(test.timers.length, 0, '历史恢复调用者可自行打开详情');
}
{
  const test = harness();
  const stale = { id: 'community', communityStamp: 'before', entries: [{ author: '旧署名' }] };
  const updated = { id: 'community', communityStamp: 'after', entries: [{ author: '当前署名' }] };
  test.setSnapshot(updated);
  test.render(false, stale);
  assert.equal(test.state.codex, updated, '换书动画落地时不能覆盖途中写后刷新的现行署名');
}

console.log('codex view delayed detail: PASS (7 cases)');

import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import { state } from '../site/assets/app/state.js';
import { enterView, replaceViewBook, replaceBrowseBook, virtualView } from '../site/assets/app/view-state.js';
import assert from 'node:assert/strict';
import { atlasModule } from './atlas-module-fixture.mjs';

async function harness(overrides = {}) {
  Object.assign(state, { codex: null, favoritesView: false, allowR18g: false, lightbox: { entry: null }, seenAnimated: new Set() });
  const timers = [];
  const opened = [], observed = [];
  let urlEntry = '';
  let snapshot = null;
  let renderedRoute = null, cancellations = 0;
  const nodes = new Map();
  const noop = () => {};
  const viewNavigation = createViewNavigation();
  viewNavigation.interrupt();
  const deps = {
    state, viewNavigation, enterView, replaceViewBook, replaceBrowseBook, restoreFavoritesRoute() {}, applyCommunityRouteState() {},
    window: { setTimeout: callback => timers.push(callback) },
    $: key => {
      if (!nodes.has(key)) nodes.set(key, {});
      return nodes.get(key);
    },
    isHeadCodex: () => false, followHead() {}, virtualView,
    firstUnlockedCodex: () => state.codexes?.[0], isCodexLocked: () => false,
    closeLightbox: ({ immediate }) => { assert.equal(immediate, true); state.lightbox.entry = null; },
    isContentBlocked: () => false, isEntryAccessBlocked: entry => Boolean(entry.nsfw),
    renderLightbox: noop, refreshLightboxNavigation: noop,
    stopFavoritesLoad: () => { cancellations++; },
    primeResourceHints: noop,
    COMMUNITY_CODEX_ID: 'community', COMMUNITY_META: { id: 'community' }, syncCommunityActions: noop, syncCodexPickerCounts: noop,
    communitySource: { peek: () => snapshot },
    findCodexMeta: () => null,
    normalizeCodex: book => book,
    updateCodexPickerState: noop, updateSearchScopeControl: noop,
    document: { dispatchEvent: noop }, CustomEvent: class {},
    showSkeleton: noop, replaceSkeleton: (_token, render) => render(), prefersReducedMotion: () => false,
    toast: noop,
    updateSearchClear: noop,
    syncFavoritesView: noop,
    renderTree: noop,
    renderCodexHeader: noop,
    suppressBrowseStateSave: noop,
    applyFilter: options => observed.push(['filter', options]),
    syncUrlState: options => { urlEntry = options.entry; observed.push(['url', options]); },
    readUrlState: () => ({ entry: urlEntry }),
    openEntryDeepLink: entry => opened.push(entry),
    setLoading: noop,
    notifyCodexDataStatus: noop,
    ...overrides,
  };
  Object.assign(deps, await atlasModule('view-refresh', deps));
  const { createViewRenderer, runCodexViewTransition, commitCodexView } = await atlasModule('view-render', deps, ['./browse-state.js', './view-state.js']);
  const renderCodexView = createViewRenderer(deps);
  const codex = { id: 'site-search', title: 'search', tree: [] };
  const render = (autoOpenEntry = true, book = codex) => renderCodexView(book, 1, {
    options: { autoOpenEntry, urlState: { entry: 'old-example' }, onViewRendered: value => { renderedRoute = value; } },
    parentScrollY: 0,
  });
  return { state, opened, timers, observed, runCodexViewTransition, renderCodexView, commitCodexView, render, renderedRoute: () => renderedRoute, cancellations: () => cancellations, nextLoad: viewNavigation.interrupt, setEntry: entry => { urlEntry = entry; },
    setSnapshot: book => { snapshot = book; } };
}

for (const id of ['favorites', 'site-search']) {
  const test = await harness();
  const entry = { communityId: '1234abcd', images: [{}] };
  test.state.codex = { id, communityStamp: 'old', entries: [entry] };
  test.state.lightbox.entry = entry;
  test.render(false, { id, view: id, communityStamp: 'new', entries: [{ ...entry, nsfw: true }] });
  assert.equal(test.state.lightbox.entry, null, '重开同一聚合视图时同步撤下已失权的社区详情');
}
{
  const test = await harness();
  test.render();
  test.timers[0]();
  assert.deepEqual(test.opened, ['old-example'], '当前深链正常打开');
  assert.deepEqual(test.renderedRoute(), { entry: 'old-example' }, '只向启动入口回报已实际渲染的路由');
  assert.equal(test.cancellations(), 1, '切出收藏后停止增量来源');
}
{
  const test = await harness();
  test.render();
  test.nextLoad();
  test.timers[0]();
  assert.deepEqual(test.opened, [], '新视图尚未到齐时，旧视图也不能继续开详情');
}
{
  const test = await harness();
  test.render();
  test.nextLoad();
  test.state.codex = { id: 'artist_nai5_personal' };
  test.timers[0]();
  assert.deepEqual(test.opened, [], '从搜索跳到真实词典后，旧延迟动作不能盖回旧图');
}
{
  const test = await harness();
  test.render();
  test.state.lightbox.entry = { id: 'old-example', _srcCodexId: 'another' };
  test.timers[0]();
  assert.deepEqual(test.opened, [], '同 ID 的新来源或图序也要阻止旧定位');
}
{
  const test = await harness();
  test.render();
  test.setEntry('rank-example');
  test.timers[0]();
  assert.deepEqual(test.opened, [], '同一视图改开另一详情后，旧延迟动作失效');
}
{
  const test = await harness();
  test.render();
  test.setEntry('');
  test.timers[0]();
  assert.deepEqual(test.opened, [], '关闭详情后，旧延迟动作不能重开');
}
{
  const test = await harness();
  test.render(false);
  assert.equal(test.timers.length, 0, '历史恢复调用者可自行打开详情');
}
{
  const test = await harness();
  const stale = { id: 'community', communityStamp: 'before', entries: [{ author: '旧署名' }] };
  const updated = { id: 'community', communityStamp: 'after', entries: [{ author: '当前署名' }] };
  test.setSnapshot(updated);
  test.render(false, stale);
  assert.equal(test.state.codex, updated, '换书动画落地时不能覆盖途中写后刷新的现行署名');
}

{
  const test = await harness();
  const onSearchSettled = () => {};
  const prepared = () => {};
  test.renderCodexView({ id: 'site-search', view: 'site-search', entries: [] }, 1, {
    baseCodex: { id: 'ordinary' },
    options: { sessionId: 'from-input', onSearchSettled, prepared, urlState: { scope: 'site', q: 'cat' } },
  });
  assert.equal(state.siteSearchView, true);
  assert.equal(state.browseCodex.id, 'ordinary');
  assert.equal(state.query, 'cat');
  const [[, filter], [, route]] = test.observed;
  assert.equal(route.sessionId, 'from-input', '冷全站首次提交必须保留搜索 session');
  assert.equal(filter.onSearchSettled, onSearchSettled);
  assert.equal(filter.prepared, prepared);
}
{
  const unhandled = [];
  const capture = reason => unhandled.push(reason);
  process.on('unhandledRejection', capture);
  try {
    for (const failRender of [false, true]) {
      const classes = new Set();
      const aborted = new Error('Transition was aborted: Document hidden');
      const renderError = new Error('synthetic render failure');
      let renders = 0;
      const context = {
        prefersReducedMotion: () => false,
        setTimeout: callback => queueMicrotask(callback),
        document: {
          documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
          startViewTransition(render) {
            const updateCallbackDone = Promise.resolve().then(render);
            return {
              ready: Promise.reject(aborted),
              finished: updateCallbackDone.then(() => { throw aborted; }),
              updateCallbackDone,
            };
          },
        },
      };
      const { runCodexViewTransition } = await harness(context);
      const result = runCodexViewTransition(1, () => {
        renders += 1;
        if (failRender) throw renderError;
      }, { wasSwitching: true, transition: 'route' });
      if (failRender) await assert.rejects(result, error => error === renderError);
      else await result;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(renders, 1, 'skipped animation still renders exactly once');
      assert.equal(classes.has('vt-codex'), false, 'aborted transition clears its CSS state');
    }
  } finally {
    process.off('unhandledRejection', capture);
    assert.deepEqual(unhandled, [], '转场被跳过时不得残留未处理的 Promise');
  }
}

// 两次转场重叠时，前一次动画完成不能移掉后一次仍在使用的样式。
{
  const classes = new Set(), finish = [];
  let renders = 0;
  const { runCodexViewTransition } = await harness({
    document: {
      documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
      startViewTransition(render) {
        return { ready: Promise.resolve(), finished: new Promise(done => finish.push(done)),
          updateCallbackDone: Promise.resolve().then(render) };
      },
    },
  });
  const run = () => runCodexViewTransition(1, () => { renders++; }, { wasSwitching: true, waitForPanel: false });
  await run();
  await run();
  finish[0]();
  await new Promise(done => setImmediate(done));
  assert.equal(classes.has('vt-codex'), true);
  finish[1]();
  await new Promise(done => setImmediate(done));
  assert.equal(classes.has('vt-codex'), false);
  assert.equal(renders, 2);
}
// 浏览器拒绝创建转场时仍可正常换书，不留下全局样式。
{
  const classes = new Set();
  const { runCodexViewTransition } = await harness({
    document: {
      documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
      startViewTransition() { throw new DOMException('Transition unavailable', 'InvalidStateError'); },
    },
  });
  let renders = 0;
  await runCodexViewTransition(1, () => { renders++; }, { wasSwitching: true, waitForPanel: false });
  assert.equal(classes.size, 0);
  assert.equal(renders, 1);
}

console.log('codex view delayed detail: PASS (13 cases)');

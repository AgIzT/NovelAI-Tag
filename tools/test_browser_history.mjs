import assert from 'node:assert/strict';
import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import {
  beginLayeredSearch,
  checkpointHistoryScroll,
  closeHistoryLayer,
  commitHistoryRoute,
  configureBrowserHistory,
  createManagedHistoryEntry,
  discardHistoryLayer,
  getManagedHistoryEntry,
  goBackFrom,
  goBackFromSearch,
  initializeBrowserHistory,
  isManagedHistoryEntry,
  isRestoringHistory,
  managedHistoryReady,
  openHistoryLayer,
  registerHistoryLayer,
  replaceManagedHistoryEntry,
  retireHistoryLayer,
  getHistoryNavigationVersion,
} from '../site/assets/app/browser-history.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

class FakeWindow extends EventTarget {
  constructor() {
    super();
    this.scrollY = 0;
    this.setTimeout = setTimeout;
    this.clearTimeout = clearTimeout;
    this.queueMicrotask = queueMicrotask;
    this.history = new FakeHistory(this);
  }
}

class FakeHistory {
  constructor(window) {
    this.window = window;
    this.entries = [{ state: null, url: '/page.html' }];
    this.index = 0;
  }

  get state() { return this.entries[this.index]?.state ?? null; }
  get length() { return this.entries.length; }

  replaceState(state, _title, url) {
    this.entries[this.index] = {
      state: structuredClone(state),
      url: url === undefined ? this.entries[this.index].url : url,
    };
  }

  pushState(state, _title, url) {
    this.entries.splice(this.index + 1);
    this.entries.push({
      state: structuredClone(state),
      url: url === undefined ? this.entries[this.index].url : url,
    });
    this.index += 1;
  }

  back() { this.go(-1); }
  forward() { this.go(1); }

  go(delta) {
    const next = this.index + delta;
    if (next < 0 || next >= this.entries.length) return;
    this.index = next;
    const event = new Event('popstate');
    Object.defineProperty(event, 'state', { value: structuredClone(this.state) });
    this.window.dispatchEvent(event);
  }
}

function configure(page = 'atlas', applyRoute = async () => undefined) {
  const window = new FakeWindow();
  let route = { view: 'all', q: '' };
  configureBrowserHistory({
    window,
    page,
    captureRoute: () => route,
    applyRoute,
    restoreScroll: async top => { window.scrollY = top; },
    isEmptySearchRoute: value => !String(value?.q || '').trim()
      && !(Array.isArray(value?.searchFilters) && value.searchFilters.length),
  });
  return {
    window,
    get route() { return route; },
    set route(value) { route = value; },
  };
}

// State construction and validation stay deterministic and clone caller-owned values.
const sourceRoute = { view: 'all', nested: { value: 1 } };
const entry = createManagedHistoryEntry({
  page: 'atlas',
  id: 'entry-1',
  parentId: 'entry-0',
  transition: 'route',
  sessionId: 'search-1',
  route: sourceRoute,
  layers: [{ id: 'menu' }],
  scrollY: 12.6,
});
sourceRoute.nested.value = 9;
assert.equal(entry.route.nested.value, 1);
assert.equal(entry.scrollY, 13);
assert.ok(isManagedHistoryEntry(entry, 'atlas'));
assert.equal(isManagedHistoryEntry(entry, 'community'), false);
const replaced = replaceManagedHistoryEntry(entry, { route: { view: 'favorites' } });
assert.equal(replaced.id, entry.id);
assert.equal(replaced.parentId, entry.parentId);
assert.equal(Object.hasOwn(entry, 'retiredLayerIds'), false, 'legacy history keeps its original shape');
const malformedRetirement = createManagedHistoryEntry({ page: 'atlas', retiredLayerOpening: true,
  retiredLayerIds: [null, {}, 7, '', 'x'.repeat(129), 'rail', 'rail'] });
assert.deepEqual(malformedRetirement.retiredLayerIds, ['rail']);
assert.equal(Object.hasOwn(malformedRetirement, 'retiredLayerOpening'), false, 'opening flag requires a layer record with a parent');
const boundedRetirement = createManagedHistoryEntry({ page: 'atlas',
  retiredLayerIds: Array.from({ length: 100 }, (_, n) => 'layer-' + n) });
assert.equal(boundedRetirement.retiredLayerIds.length, 32, 'retirement metadata has a fixed per-record bound');

// A click during the first request must be reversible before and after the route lands.
// The previous page is outside the app. A second Back must still reach it.
for (const when of ['before', 'after', 'pending-back']) {
  const calls = [];
  const env = configure('atlas', () => { calls.push('replayed'); });
  const win = env.window;
  win.history.pushState(null, '', '/?c=community&q=sky');
  let login = true;
  registerHistoryLayer('accountDialog', {
    isOpen: () => login, close: () => { login = false; }, open: () => { login = true; },
  });
  const landed = { codex: 'community', q: 'sky' };
  assert.equal(openHistoryLayer('accountDialog'), true, 'opening before the first route must own a Back step');
  assert.equal(managedHistoryReady(), false, 'normal route writes still wait for the first view');
  assert.equal(commitHistoryRoute({ mode: 'push' }), false);
  const child = win.history.state;
  assert.equal(win.history.length, 3);
  assert.equal(child.parentId, win.history.entries[1].state.id);
  assert.deepEqual(child.layers, [{ id: 'accountDialog' }]);
  assert.equal(win.history.entries[2].url, '/?c=community&q=sky');

  if (when === 'before') {
    win.history.back();
    assert.equal(login, false);
    win.history.forward();
    assert.equal(login, true);
    win.history.back();
    assert.equal(login, false);
  } else if (when === 'pending-back') {
    win.history.back = () => { calls.push('back'); };
    assert.equal(closeHistoryLayer('accountDialog'), true);
    assert.equal(closeHistoryLayer('accountDialog'), true);
    assert.deepEqual(calls.splice(0), ['back']);
  }
  env.route = landed;
  const ready = initializeBrowserHistory({ route: landed });
  await tick();
  assert.equal(managedHistoryReady(), true);
  assert.equal(win.history.length, 3, 'initialization cannot add another entry');
  if (when !== 'before') {
    assert.equal(ready.id, child.id);
    assert.deepEqual(win.history.state.layers, child.layers);
    assert.equal(login, true, 'keep the layer opened in this document');
    win.history.go(-1);
  }
  assert.equal(login, false);
  assert.equal(win.history.state.id, child.parentId);
  assert.deepEqual(win.history.state.layers, []);
  assert.deepEqual(win.history.state.route, landed);
  win.history.forward();
  await tick();
  assert.equal(login, true);
  assert.deepEqual(win.history.state.route, landed, 'Forward cannot restore an empty startup route');
  assert.deepEqual(calls, [], 'Back and Forward through a startup layer must not interrupt loading');
  win.history.go(-1);
  win.history.go(-1);
  assert.equal(win.history.index, 0);
}

// Mobile more → login replaces the menu, and a nested dialog keeps its own Back step.
{
  const win = new FakeWindow();
  const active = new Set();
  const url = '/share/sample/entry?image=2';
  win.history.replaceState(null, '', url);
  const route = { codex: 'sample', entry: 'entry', imageIndex: 1 };
  configureBrowserHistory({
    window: win, page: 'atlas', captureRoute: () => ({}),
    urlForRoute: r => r.entry ? url : '/wrong',
  });
  for (const id of ['more-menu', 'accountDialog', 'confirm']) registerHistoryLayer(id, {
    isOpen: () => active.has(id), open: () => active.add(id), close: () => active.delete(id),
  });
  active.add('more-menu');
  openHistoryLayer('more-menu');
  active.add('accountDialog');
  openHistoryLayer('accountDialog', { mode: 'replace' });
  openHistoryLayer('accountDialog');
  assert.deepEqual([...active], ['accountDialog']);
  assert.equal(win.history.length, 2);
  active.add('confirm');
  openHistoryLayer('confirm');
  assert.ok(win.history.entries.every(e => e.url === url), 'no pre-landing URL rewrite');
  initializeBrowserHistory({ route });
  await tick();
  assert.deepEqual(win.history.state.layers, [{ id: 'accountDialog' }, { id: 'confirm' }]);
  win.history.back();
  assert.deepEqual([...active], ['accountDialog']);
  win.history.back();
  assert.equal(active.size, 0);
  assert.equal(win.history.index, 0);
  assert.deepEqual(win.history.state.route, route);
}

// Refresh can leave a stale layer chain under the new login. It must not be
// resurrected on Back, even if its top layer also had the name accountDialog.
for (const closeFirst of [false, true]) {
  const window = new FakeWindow();
  const route = { codex: 'community', q: 'morning' };
  const restores = [];
  const options = {
    page: 'atlas', window, captureRoute: () => route,
    restoreScroll(top) { restores.push(top); window.scrollY = top; },
    applyRoute() { assert.fail('closing the new login must not replay the underlying route'); },
  };
  const visible = new Set();
  const configurePage = () => {
    configureBrowserHistory(options);
    for (const id of ['settings', 'accountDialog']) registerHistoryLayer(id, {
      isOpen: () => visible.has(id), open: () => visible.add(id), close: () => visible.delete(id),
    });
  };
  configurePage();
  const root = initializeBrowserHistory();
  window.scrollY = 345;
  for (const id of ['settings', 'accountDialog']) {
    visible.add(id);
    openHistoryLayer(id);
  }
  const stale = getManagedHistoryEntry();
  visible.clear();
  window.scrollY = 0;
  configurePage();
  visible.add('accountDialog');
  openHistoryLayer('accountDialog');
  assert.notEqual(getManagedHistoryEntry().id, stale.id);
  assert.equal(getManagedHistoryEntry().scrollY, 345);
  if (closeFirst) {
    window.history.back();
    await tick();
  }
  initializeBrowserHistory({ route });
  await tick();
  if (!closeFirst) {
    assert.deepEqual([...visible], ['accountDialog']);
    window.history.back();
    await tick();
  }
  assert.deepEqual(restores, [345]);
  assert.equal(visible.size, 0);
  assert.equal(window.history.index, 0);
  assert.equal(getManagedHistoryEntry().id, root.id);
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  assert.deepEqual(getManagedHistoryEntry().route, route);
}

// Only Back to a parent known to have no search conditions, including after reload.
{
  const env = configure();
  const browse = initializeBrowserHistory();
  env.route = { view: 'all', q: '', searchFilters: ['has:image'] };
  commitHistoryRoute({ mode: 'push', transition: 'search', sessionId: 's1' });
  const firstSearch = getManagedHistoryEntry();

  env.route = { ...env.route, view: 'source' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });
  env.route = { ...env.route, q: 'fox' };
  commitHistoryRoute({ mode: 'replace', transition: 'search', sessionId: 's1' });
  const edited = initializeBrowserHistory();
  assert.equal(goBackFromSearch(), false, 'filter-only parent still has active search');
  assert.equal(getManagedHistoryEntry().id, edited.id);

  env.window.history.back();
  await tick();
  assert.equal(getManagedHistoryEntry().id, firstSearch.id);
  initializeBrowserHistory({ route: firstSearch.route });
  assert.equal(goBackFromSearch(), true, 'reload preserves a known empty search parent');
  await tick();
  assert.equal(getManagedHistoryEntry().id, browse.id);

  env.window.history.pushState(createManagedHistoryEntry({
    page: 'atlas', parentId: browse.id, transition: 'search', route: { q: 'fox' },
  }), '');
  initializeBrowserHistory({ route: { q: 'fox' } });
  assert.equal(goBackFromSearch(), false, 'legacy entries lack proof of an empty search parent');
}

// Initial entries have no parent; push creates a child and replace keeps its identity.
{
  const env = configure();
  const initial = initializeBrowserHistory();
  assert.equal(initial.parentId, null);
  assert.equal(env.window.history.length, 1);

  env.route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route', parentScrollY: 77 });
  const child = getManagedHistoryEntry();
  assert.equal(child.parentId, initial.id);
  assert.equal(env.window.history.entries[0].state.scrollY, 77);
  assert.equal(env.window.history.length, 2);

  env.route = { view: 'category', q: 'fox' };
  commitHistoryRoute({ mode: 'replace', transition: 'search', sessionId: 's1' });
  const search = getManagedHistoryEntry();
  assert.equal(search.id, child.id);
  assert.equal(search.parentId, initial.id);
  assert.equal(search.route.q, 'fox');
  assert.equal(env.window.history.length, 2);
}

// Swapping a transient layer consumes the current menu record instead of adding depth.
{
  const env = configure();
  let menuOpen = false;
  let dialogOpen = false;
  registerHistoryLayer('menu', {
    isOpen: () => menuOpen,
    open: () => { menuOpen = true; },
    close: () => { menuOpen = false; },
  });
  registerHistoryLayer('dialog', {
    isOpen: () => dialogOpen,
    open: () => { dialogOpen = true; },
    close: () => { dialogOpen = false; },
  });
  initializeBrowserHistory();
  menuOpen = true;
  openHistoryLayer('menu');
  assert.equal(env.window.history.length, 2);
  dialogOpen = true;
  openHistoryLayer('dialog', { mode: 'replace' });
  assert.equal(env.window.history.length, 2);
  assert.deepEqual(getManagedHistoryEntry().layers, [{ id: 'dialog' }]);
  assert.equal(menuOpen, false);
}

// Closing a direct layer carries route changes made inside that layer back to
// its parent record, so settings toggles are not reverted as the dialog closes.
{
  const env = configure();
  let settingsOpen = false;
  registerHistoryLayer('settings-filter', {
    isOpen: () => settingsOpen,
    open: () => { settingsOpen = true; },
    close: () => { settingsOpen = false; },
  });
  const initial = initializeBrowserHistory();
  settingsOpen = true;
  openHistoryLayer('settings-filter');
  env.route = { view: 'all', q: '', updateFilter: '2026.8.14' };
  env.window.scrollY = 180;
  commitHistoryRoute({ mode: 'replace' });

  env.window.history.back();
  await tick();
  assert.equal(settingsOpen, false);
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.equal(getManagedHistoryEntry().route.updateFilter, '2026.8.14');
  assert.equal(getManagedHistoryEntry().scrollY, 180);
}

// A persistent drawer can stay open across a listing change. Closing it must
// not undo that change, even when a picker above it supplied the new route.
for (const withPicker of [false, true]) {
  const calls = [];
  const env = configure('atlas', async route => { calls.push(route); env.route = route; });
  const initial = initializeBrowserHistory();
  const opened = new Set(['drawer']);
  for (const id of ['drawer', 'picker']) {
    registerHistoryLayer(id, {
      followRoute: id === 'drawer',
      isOpen: () => opened.has(id),
      open: () => opened.add(id),
      close: () => opened.delete(id),
    });
  }
  env.window.scrollY = 420;
  openHistoryLayer('drawer');
  if (withPicker) {
    opened.add('picker');
    openHistoryLayer('picker');
  }
  const landing = { view: 'new', q: '' };
  env.route = landing;
  env.window.scrollY = 0;
  commitHistoryRoute({ mode: 'push', transition: withPicker ? 'route' : 'filter', consumeLayer: withPicker });
  const drawer = getManagedHistoryEntry();
  assert.deepEqual(drawer.layers, [{ id: 'drawer' }]);
  assert.deepEqual([...opened], ['drawer']);
  env.window.scrollY = 190;
  assert.equal(closeHistoryLayer('drawer'), true);
  await tick();
  const list = getManagedHistoryEntry();
  assert.deepEqual(list.route, landing, 'closing the drawer kept the new listing');
  assert.equal(list.id, drawer.parentId);
  assert.equal(list.scrollY, 190);
  assert.deepEqual(list.layers, []);
  assert.equal(opened.size, 0);
  assert.deepEqual(calls, [], 'closing the drawer should not replay a page');
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.equal(env.window.scrollY, 420);
  assert.equal(opened.size, 0, 'Back should not revive the old drawer');
  env.window.history.forward(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, list.id);
  assert.equal(opened.size, 0);
  env.window.history.forward(); await tick();
  assert.equal(opened.has('drawer'), true);
  env.window.history.back(); await tick();
  assert.deepEqual(getManagedHistoryEntry().route, landing);
  assert.equal(opened.size, 0);
}

// A detail opens above the drawer. It must still own the first Back.
{
  const env = configure();
  initializeBrowserHistory();
  let drawer = true;
  registerHistoryLayer('drawer-under-detail', {
    followRoute: true, isOpen: () => drawer, close() { drawer = false; },
  });
  openHistoryLayer('drawer-under-detail');
  const before = getManagedHistoryEntry();
  env.route = { ...env.route, entry: 'detail' };
  commitHistoryRoute({ mode: 'push', transition: 'detail' });
  assert.equal(goBackFrom('detail'), true);
  await tick();
  assert.equal(getManagedHistoryEntry().id, before.id);
  assert.equal(drawer, true);
  closeHistoryLayer('drawer-under-detail');
  assert.equal(drawer, false);
}

// Typing into search above a drawer creates two independently closable layers
// above the results. The previous listing stays one Back away after both close.
{
  const env = configure('atlas', async route => { env.route = route; });
  const initial = initializeBrowserHistory();
  const shown = new Set();
  for (const id of ['sidebar', 'search-above-sidebar']) {
    registerHistoryLayer(id, {
      followRoute: id === 'sidebar', isOpen: () => shown.has(id),
      open: () => shown.add(id), close: () => shown.delete(id),
    });
    shown.add(id);
    openHistoryLayer(id);
  }
  env.route = { view: 'all', q: 'sky' };
  beginLayeredSearch('search-above-sidebar', 'sidebar-search');
  env.route = { ...env.route, q: 'sky blue' };
  commitHistoryRoute({ mode: 'replace', transition: 'search', sessionId: 'sidebar-search' });
  env.window.history.back(); await tick();
  assert.deepEqual([...shown], ['sidebar']);
  closeHistoryLayer('sidebar'); await tick();
  assert.equal(shown.size, 0);
  assert.equal(getManagedHistoryEntry().route.q, 'sky blue');
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.equal(shown.size, 0);
}

// A layered search keeps one stable session: back closes the search layer while
// retaining the latest query, then a second back restores the pre-search route.
{
  const env = configure();
  let searchOpen = false;
  registerHistoryLayer('mobile-search', {
    isOpen: () => searchOpen,
    open: () => { searchOpen = true; },
    close: () => { searchOpen = false; },
  });
  const initial = initializeBrowserHistory();
  searchOpen = true;
  openHistoryLayer('mobile-search');
  env.route = { view: 'all', q: 'f' };
  beginLayeredSearch('mobile-search', 'stable-search');
  env.route = { view: 'all', q: 'fox' };
  env.window.scrollY = 240;
  commitHistoryRoute({ mode: 'replace', transition: 'search', sessionId: 'stable-search' });
  assert.equal(env.window.history.length, 3);

  env.window.history.back();
  await tick();
  assert.equal(searchOpen, false);
  assert.equal(getManagedHistoryEntry().route.q, 'fox');
  assert.equal(getManagedHistoryEntry().scrollY, 240);
  assert.deepEqual(getManagedHistoryEntry().layers, []);

  env.window.history.back();
  await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.equal(getManagedHistoryEntry().route.q, '');
}

// Route adapters can downgrade stale records (for example a deleted community post).
{
  const applied = [];
  const env = configure('community', async route => {
    applied.push(route);
    if (route.entry === 'missing') return { ...route, entry: '', imageIndex: 0 };
    return undefined;
  });
  initializeBrowserHistory();
  env.route = { view: 'all', q: '', entry: 'missing', imageIndex: 4 };
  commitHistoryRoute({ mode: 'push', transition: 'detail' });
  env.route = { view: 'other', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });

  env.window.history.back();
  await tick();
  assert.equal(applied.at(-1).entry, 'missing');
  assert.equal(getManagedHistoryEntry().route.entry, '');
  assert.equal(getManagedHistoryEntry().transition, 'route');
  assert.equal(env.window.history.state.route.imageIndex, 0);
}

// Reload adoption: a visible route record persisted in history.state keeps its
// identity, transition, and scroll across re-init, so back navigation and
// scroll restoration survive a page reload / cross-document return.
{
  const win = new FakeWindow();
  let route = { view: 'all', q: '' };
  let restored = -1;
  const options = {
    window: win,
    page: 'atlas',
    captureRoute: () => route,
    applyRoute: async () => undefined,
    restoreScroll: async top => { restored = top; win.scrollY = top; },
  };
  configureBrowserHistory(options);
  const initial = initializeBrowserHistory();
  route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });
  const before = getManagedHistoryEntry();
  win.scrollY = 320;
  checkpointHistoryScroll();

  configureBrowserHistory(options);   // simulated reload: same window, same history
  const adopted = initializeBrowserHistory();
  assert.equal(adopted.id, before.id);
  assert.equal(adopted.parentId, initial.id);
  assert.equal(adopted.transition, 'route');
  assert.equal(adopted.scrollY, 320);
  assert.equal(restored, 320);
  assert.deepEqual(adopted.layers, []);

  win.history.back();
  await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id);
}

// Reload discards transient layer UI. Initialization therefore walks back to
// the nearest visible parent before the user can press Back, carrying route
// changes and scroll through nested layers without replaying the route.
{
  const win = new FakeWindow();
  win.history.entries = [
    { state: null, url: '/before.html' },
    { state: null, url: '/page.html' },
  ];
  win.history.index = 1;
  let route = { view: 'all', q: '', updateFilter: '' };
  const calls = { applyRoute: 0, restoreScroll: 0 };
  const options = {
    window: win,
    page: 'atlas',
    captureRoute: () => route,
    applyRoute: async () => { calls.applyRoute += 1; },
    restoreScroll: async top => { calls.restoreScroll += 1; win.scrollY = top; },
  };
  let settingsOpen = false;
  let confirmOpen = false;
  configureBrowserHistory(options);
  registerHistoryLayer('reload-settings', {
    isOpen: () => settingsOpen,
    open: () => { settingsOpen = true; },
    close: () => { settingsOpen = false; },
  });
  registerHistoryLayer('reload-confirm', {
    isOpen: () => confirmOpen,
    open: () => { confirmOpen = true; },
    close: () => { confirmOpen = false; },
  });
  const initial = initializeBrowserHistory();
  settingsOpen = true;
  openHistoryLayer('reload-settings');
  confirmOpen = true;
  openHistoryLayer('reload-confirm');
  route = { view: 'all', q: '', updateFilter: '2026.8.14' };
  win.scrollY = 320;
  commitHistoryRoute({ mode: 'replace' });
  checkpointHistoryScroll();

  // Simulated DOM reload: both overlays are gone, while session history stays.
  settingsOpen = false;
  confirmOpen = false;
  configureBrowserHistory(options);
  const adopted = initializeBrowserHistory();
  assert.equal(adopted.parentId != null, true);
  await tick();
  assert.equal(win.history.index, 1);
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  assert.equal(getManagedHistoryEntry().route.updateFilter, '2026.8.14');
  assert.equal(getManagedHistoryEntry().scrollY, 320);
  assert.equal(calls.applyRoute, 0);
  assert.equal(calls.restoreScroll, 1);

  // The first user Back now reaches the previous document, not a ghost layer.
  win.history.back();
  assert.equal(win.history.index, 0);
}

// A detail intentionally not restored after reload (community list policy) is
// collapsed, while a detail that remains visible (atlas deep link) is retained.
{
  const win = new FakeWindow();
  win.history.entries = [
    { state: null, url: '/before.html' },
    { state: null, url: '/page.html' },
  ];
  win.history.index = 1;
  let route = { view: 'all', q: '', entry: '', imageIndex: 0 };
  const applied = [];
  const options = {
    window: win,
    page: 'community',
    captureRoute: () => route,
    applyRoute: async value => { applied.push(value); },
  };
  configureBrowserHistory(options);
  const list = initializeBrowserHistory();
  route = { view: 'all', q: '', entry: 'post-1', imageIndex: 2 };
  commitHistoryRoute({ mode: 'push', transition: 'detail' });

  route = { view: 'all', q: '', entry: '', imageIndex: 0 };
  configureBrowserHistory(options);
  initializeBrowserHistory();
  await tick();
  assert.equal(win.history.index, 1);
  assert.equal(getManagedHistoryEntry().id, list.id);
  assert.equal(applied.length, 0);

  const atlasWin = new FakeWindow();
  let atlasRoute = { view: 'all', q: '', entry: '', imageIndex: 0 };
  const atlasOptions = {
    window: atlasWin,
    page: 'atlas',
    captureRoute: () => atlasRoute,
    applyRoute: async () => undefined,
  };
  configureBrowserHistory(atlasOptions);
  initializeBrowserHistory();
  atlasRoute = { view: 'all', q: '', entry: 'entry-1', imageIndex: 2 };
  commitHistoryRoute({ mode: 'push', transition: 'detail' });
  configureBrowserHistory(atlasOptions);
  atlasRoute = { view: 'all', q: '', entry: 'entry-1', imageIndex: 0 };
  const visibleDetail = initializeBrowserHistory();
  await tick();
  assert.equal(atlasWin.history.index, 1);
  assert.equal(getManagedHistoryEntry().id, visibleDetail.id);
  assert.equal(getManagedHistoryEntry().transition, 'detail');
}

// While a back() is still in flight, further close requests are treated as
// handled instead of popping extra records (rapid double-tap / double Escape).
{
  const env = configure();
  let layerOpen = false;
  registerHistoryLayer('guard-layer', {
    isOpen: () => layerOpen,
    open: () => { layerOpen = true; },
    close: () => { layerOpen = false; },
  });
  initializeBrowserHistory();
  env.route = { view: 'detail', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'detail' });

  const history = env.window.history;
  const realBack = history.back.bind(history);
  let backs = 0;
  history.back = () => { backs += 1; };   // swallow traversal: popstate stays pending
  assert.equal(goBackFrom('detail'), true);
  assert.equal(goBackFrom('detail'), true);
  assert.equal(backs, 1);
  history.back = realBack;
  history.back();                          // deliver the pending traversal
  await tick();
  assert.equal(getManagedHistoryEntry().transition, 'initial');
  assert.equal(goBackFrom('detail'), false);   // pendingBack cleared by popstate

  layerOpen = true;
  openHistoryLayer('guard-layer');
  backs = 0;
  history.back = () => { backs += 1; };
  assert.equal(closeHistoryLayer('guard-layer'), true);
  assert.equal(closeHistoryLayer('guard-layer'), true);
  assert.equal(backs, 1);
  history.back = realBack;
  history.back();
  await tick();
  assert.equal(layerOpen, false);
}

// A pure layer close only reconciles overlays: no route replay, no scroll
// restore — the page must not flash to the top when a dialog closes.
{
  const win = new FakeWindow();
  let route = { view: 'all', q: '' };
  const calls = { applyRoute: 0, restoreScroll: 0 };
  configureBrowserHistory({
    window: win,
    page: 'atlas',
    captureRoute: () => route,
    applyRoute: async () => { calls.applyRoute += 1; },
    restoreScroll: async () => { calls.restoreScroll += 1; },
  });
  let dialogOpen = false;
  registerHistoryLayer('flash-dialog', {
    isOpen: () => dialogOpen,
    open: () => { dialogOpen = true; },
    close: () => { dialogOpen = false; },
  });
  const initial = initializeBrowserHistory();
  win.scrollY = 260;
  dialogOpen = true;
  openHistoryLayer('flash-dialog');

  win.history.back();
  await tick();
  assert.equal(dialogOpen, false);
  assert.equal(calls.applyRoute, 0);
  assert.equal(calls.restoreScroll, 0);
  assert.equal(win.scrollY, 260);
  assert.equal(getManagedHistoryEntry().id, initial.id);

  // A real route pop still replays the route and restores scroll.
  route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });
  win.history.back();
  await tick();
  assert.equal(calls.applyRoute, 1);
  assert.equal(calls.restoreScroll, 1);
}

// A route-backed detail dialog shares the modal registry but is not a transient
// history layer. Closing a clipboard/settings layer above it must preserve the
// detail UI and its route while still skipping route replay.
{
  const calls = { applyRoute: 0, restoreScroll: 0 };
  const env = configure('community', async () => { calls.applyRoute += 1; });
  let detailOpen = true;
  let clipboardFallbackOpen = false;
  registerHistoryLayer('route-backed-detail', {
    isOpen: () => detailOpen,
    open: () => { detailOpen = true; },
    close: () => { detailOpen = false; },
  });
  registerHistoryLayer('clipboard-fallback-test', {
    isOpen: () => clipboardFallbackOpen,
    open: () => { clipboardFallbackOpen = true; },
    close: () => { clipboardFallbackOpen = false; },
  });
  env.route = { view: 'all', q: '', entry: 'post-1', imageIndex: 0 };
  const detail = initializeBrowserHistory({ transition: 'detail' });
  clipboardFallbackOpen = true;
  openHistoryLayer('clipboard-fallback-test');

  env.window.history.back();
  await tick();
  assert.equal(clipboardFallbackOpen, false);
  assert.equal(detailOpen, true);
  assert.equal(getManagedHistoryEntry().id, detail.id);
  assert.equal(getManagedHistoryEntry().route.entry, 'post-1');
  assert.equal(calls.applyRoute, 0);
  assert.equal(calls.restoreScroll, 0);
  detailOpen = false; // avoid leaking a deliberately visible registered modal into later cases
}

// Forward 仍在等面板退场，用户先打开第三本、改去收藏或取消新选择。旧回放不再拥有滚动和历史。
for (const destination of ['book', 'favorites', 'cancel']) {
  const gate = deferred();
  const nav = createViewNavigation();
  const env = configure('atlas', async route => {
    if (route.view === 'slow') {
      const old = nav.begin({ id: 'slow' }, { replay: true });
      await gate.promise;
      old.finish();
      return { ...route, stale: true };
    }
  });
  initializeBrowserHistory();
  env.window.scrollY = 1777;
  commitHistoryRoute({ mode: 'push', route: { view: 'slow' } });
  env.window.history.back();
  await tick();
  env.window.scrollY = 0;
  env.window.history.forward();
  assert.equal(isRestoringHistory(), true);
  const next = nav.begin({ id: destination });
  assert.equal(isRestoringHistory(), false);
  if (destination === 'cancel') next.controller.abort();
  else {
    env.route = { view: destination };
    assert.equal(commitHistoryRoute({ mode: 'push' }), true);
    next.finish();
  }
  gate.resolve();
  await tick();
  assert.deepEqual(getManagedHistoryEntry().route, env.route);
  assert.equal(env.window.scrollY, 0);
}

// Every managed popstate invalidates an older async restore, including the
// pure-layer-close fast path. The stale restore must neither overwrite the
// parent slot nor leave history writes permanently locked.
{
  const applyStarted = deferred();
  const finishApply = deferred();
  const env = configure('atlas', async route => {
    applyStarted.resolve();
    await finishApply.promise;
    return { ...route, staleRestore: true };
  });
  let dialogOpen = false;
  registerHistoryLayer('restore-race-dialog', {
    isOpen: () => dialogOpen,
    open: () => { dialogOpen = true; },
    close: () => { dialogOpen = false; },
  });
  const parent = initializeBrowserHistory();
  dialogOpen = true;
  openHistoryLayer('restore-race-dialog');
  env.route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });

  env.window.history.back();
  await applyStarted.promise;
  assert.equal(isRestoringHistory(), true);
  env.window.history.back();
  await tick();
  assert.equal(isRestoringHistory(), false);
  assert.equal(dialogOpen, false);
  assert.equal(getManagedHistoryEntry().id, parent.id);

  env.route = { view: 'fresh', q: '' };
  assert.equal(commitHistoryRoute({ mode: 'replace' }), true);
  finishApply.resolve();
  await tick();
  assert.equal(getManagedHistoryEntry().id, parent.id);
  assert.deepEqual(getManagedHistoryEntry().route, { view: 'fresh', q: '' });
  assert.equal(env.window.history.state.route.staleRestore, undefined);
}

// A layer opened by the user during a slow route restore remains visible and
// is adopted into managed history once restoration finishes.
{
  const applyStarted = deferred();
  const finishApply = deferred();
  const env = configure('atlas', async () => {
    applyStarted.resolve();
    await finishApply.promise;
  });
  let userLayerOpen = false;
  registerHistoryLayer('opened-during-restore', {
    isOpen: () => userLayerOpen,
    open: () => { userLayerOpen = true; },
    close: () => { userLayerOpen = false; },
  });
  const parent = initializeBrowserHistory();
  env.route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });

  env.window.history.back();
  await applyStarted.promise;
  userLayerOpen = true;
  assert.equal(openHistoryLayer('opened-during-restore'), false);
  finishApply.resolve();
  await tick();

  assert.equal(userLayerOpen, true);
  assert.equal(isRestoringHistory(), false);
  assert.equal(getManagedHistoryEntry().parentId, parent.id);
  assert.deepEqual(getManagedHistoryEntry().layers, [{ id: 'opened-during-restore' }]);
  env.window.history.back();
  await tick();
  assert.equal(userLayerOpen, false);
  assert.equal(getManagedHistoryEntry().id, parent.id);
}

// If that provisional layer is no longer open by the time restoration ends,
// do not create a history record and therefore keep the existing Forward slot.
{
  const applyStarted = deferred();
  const finishApply = deferred();
  const env = configure('atlas', async () => {
    applyStarted.resolve();
    await finishApply.promise;
  });
  let provisionalOpen = false;
  registerHistoryLayer('closed-during-restore', {
    isOpen: () => provisionalOpen,
    open: () => { provisionalOpen = true; },
    close: () => { provisionalOpen = false; },
  });
  const parent = initializeBrowserHistory();
  env.route = { view: 'category', q: '' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });
  const forward = getManagedHistoryEntry();

  env.window.history.back();
  await applyStarted.promise;
  provisionalOpen = true;
  openHistoryLayer('closed-during-restore');
  provisionalOpen = false;
  finishApply.resolve();
  await tick();

  assert.equal(env.window.history.index, 0);
  assert.equal(env.window.history.length, 2);
  assert.equal(env.window.history.entries[1].state.id, forward.id);
  assert.equal(getManagedHistoryEntry().id, parent.id);
  assert.deepEqual(getManagedHistoryEntry().layers, []);
}

// A filter-only search is still an active search session. Closing the mobile
// layer keeps its latest chips; only the following Back restores pre-search.
{
  const env = configure();
  let searchOpen = false;
  registerHistoryLayer('mobile-filter-search', {
    isOpen: () => searchOpen,
    open: () => { searchOpen = true; },
    close: () => { searchOpen = false; },
  });
  const initial = initializeBrowserHistory();
  searchOpen = true;
  openHistoryLayer('mobile-filter-search');
  env.route = { view: 'all', q: '', searchFilters: ['has:image'] };
  beginLayeredSearch('mobile-filter-search', 'filter-only-search');

  env.window.history.back();
  await tick();
  assert.equal(searchOpen, false);
  assert.deepEqual(getManagedHistoryEntry().route.searchFilters, ['has:image']);

  env.window.history.back();
  await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id);
  assert.deepEqual(getManagedHistoryEntry().route.searchFilters, undefined);
}

// An organizer invalidated by a permission change must not add an invisible Back step.
for (const nested of [false, true]) {
  const env = configure('atlas', async route => route);
  const first = initializeBrowserHistory();
  commitHistoryRoute({ mode: 'push', transition: 'directory' });
  const parent = getManagedHistoryEntry();
  const ids = nested ? ['expired-organize', 'expired-new'] : ['expired-organize'];
  const shown = new Set();
  for (const id of ids) {
    registerHistoryLayer(id, { isOpen: () => shown.has(id), close: () => shown.delete(id),
      open() { discardHistoryLayer(id); } });
    shown.add(id);
    openHistoryLayer(id);
  }
  shown.clear();
  for (const id of ids) discardHistoryLayer(id);
  await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, parent.id);
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  if (!nested) {
    env.window.history.forward(); await tick(); await tick();
    assert.equal(getManagedHistoryEntry().id, parent.id, 'Forward cannot restore obsolete targets');
    assert.deepEqual(getManagedHistoryEntry().layers, []);
  }
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, first.id, 'A single Back must reach the previous page');
}

// A responsive rail retired underneath a route detail cannot consume that
// foreground. Its obsolete opening record must disappear in both directions.
{
  let visibleEntry = '';
  const env = configure('atlas', async route => { env.route = route; visibleEntry = route.entry || ''; return route; });
  const initial = initializeBrowserHistory();
  let modal = true;
  registerHistoryLayer('retiring-rail', { isOpen: () => modal, open() {}, close() {} });
  openHistoryLayer('retiring-rail');
  env.route = { view: 'all', q: '', entry: 'detail' };
  visibleEntry = 'detail';
  commitHistoryRoute({ mode: 'push', transition: 'detail' });
  const detail = getManagedHistoryEntry();
  modal = false;
  retireHistoryLayer('retiring-rail');
  assert.equal(getManagedHistoryEntry().id, detail.id);
  assert.equal(visibleEntry, 'detail');
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  const version = getHistoryNavigationVersion();
  checkpointHistoryScroll();
  assert.equal(getHistoryNavigationVersion(), version, 'scroll checkpoints do not invalidate navigation');
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id, 'one Back skips the retired layer record');
  assert.equal(visibleEntry, '');
  env.window.history.forward(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, detail.id, 'one Forward also skips the retired layer record');
  assert.equal(visibleEntry, 'detail');
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  assert.ok(getHistoryNavigationVersion() > version);
}

// Retirement must survive a document reload without reviving the old rail.
// Keep a real route between the rail opener and detail so only obsolete layer
// records collapse; legitimate list navigation must retain its own Back step.
{
  let visibleEntry = '';
  const applyRoute = async route => { env.route = route; visibleEntry = route.entry || ''; return route; };
  const env = configure('atlas', applyRoute);
  const initial = initializeBrowserHistory();
  let modal = true;
  registerHistoryLayer('reload-retiring-rail', { isOpen: () => modal, open() { modal = true; }, close() { modal = false; } });
  openHistoryLayer('reload-retiring-rail');
  env.route = { view: 'all', q: 'directory' };
  commitHistoryRoute({ mode: 'push', transition: 'route' });
  const directory = getManagedHistoryEntry();
  env.route = { ...env.route, entry: 'detail' };
  visibleEntry = 'detail';
  commitHistoryRoute({ mode: 'push', transition: 'detail' });
  const detail = getManagedHistoryEntry();
  modal = false;
  retireHistoryLayer('reload-retiring-rail');
  const reload = () => {
    configureBrowserHistory({ window: env.window, page: 'atlas', captureRoute: () => env.route, applyRoute });
    initializeBrowserHistory();
  };
  reload();
  assert.equal(getManagedHistoryEntry().id, detail.id);
  assert.equal(visibleEntry, 'detail');
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, directory.id, 'the intervening real route remains navigable');
  assert.deepEqual(getManagedHistoryEntry().layers, [], 'reload restores retirement for non-opening ancestors');
  assert.equal(visibleEntry, '');
  reload();
  env.window.history.back(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, initial.id, 'retirement propagates across a second reload and skips its opener');
  reload();
  env.window.history.forward(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, directory.id, 'Forward skips the retired opener after reloading its parent');
  env.window.history.forward(); await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, detail.id);
  assert.equal(visibleEntry, 'detail');
  assert.deepEqual(getManagedHistoryEntry().layers, []);
  modal = true;
  openHistoryLayer('reload-retiring-rail');
  const reopened = getManagedHistoryEntry();
  assert.deepEqual(reopened.layers, [{ id: 'reload-retiring-rail' }], 'same layer id can be opened as a new record');
  assert.equal(Object.hasOwn(reopened, 'retiredLayerIds'), false, 'new records do not copy the parent retirement list');
  assert.equal(closeHistoryLayer('reload-retiring-rail'), true);
  await tick(); await tick();
  assert.equal(getManagedHistoryEntry().id, detail.id, 'closing the new rail consumes only its own record');
}

console.log('browser history tests passed');

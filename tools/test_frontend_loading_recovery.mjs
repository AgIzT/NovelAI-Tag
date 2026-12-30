// Real ES module graphs, synthetic fetch and a controlled clock; no network or user storage.
// node --experimental-vm-modules tools/test_frontend_loading_recovery.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve('site/assets');
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const shard = (shards = [], m = {}) => ({ schema: 1, shards, m });
const book = id => ({ id, title: id, entries: [{ id: `${id}-entry`, title: id, tags: 'cat' }] });
const watch = promise => {
  const observed = { settled: false };
  promise.then(value => Object.assign(observed, { settled: true, value }),
    error => Object.assign(observed, { settled: true, error }));
  return observed;
};

async function environment(handler, hostname = 'localhost') {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const calls = [];
  const context = vm.createContext({
    URL, URLSearchParams, AbortController, DOMException, Response, Promise, TextEncoder, TransformStream,
    console: { warn() {}, error() {}, log() {} },
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    location: { hostname, protocol: 'https:', href: `https://${hostname}/` },
    fetch(url, options = {}) {
      const call = { url: String(url), options, aborted: false };
      calls.push(call);
      options.signal?.addEventListener('abort', () => { call.aborted = true; }, { once: true });
      return handler(call, calls);
    },
  });
  const modules = new Map();
  function moduleFor(filename) {
    if (!modules.has(filename)) modules.set(filename, new vm.SourceTextModule(readFileSync(filename, 'utf8'), {
      context, identifier: filename,
    }));
    return modules.get(filename);
  }
  async function load(name) {
    const mod = moduleFor(path.join(root, name));
    if (mod.status === 'unlinked') await mod.link((specifier, parent) => moduleFor(path.resolve(path.dirname(parent.identifier), specifier)));
    if (mod.status === 'linked') await mod.evaluate();
    return mod.namespace;
  }
  async function advance(ms) {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    await flush();
  }
  return { load, calls, advance, timers, context };
}

function hanging(call) {
  return new Promise((resolve, reject) => {
    if (call.options.signal?.aborted) reject(call.options.signal.reason);
    else call.options.signal?.addEventListener('abort', () => reject(call.options.signal.reason), { once: true });
  });
}

const cases = [];
const test = (name, run) => cases.push({ name, run });

test('Chinese search: exact buckets, shared download deadline and explicit retry', async () => {
  let attempts = 0;
  const env = await environment(call => {
    attempts++;
    if (attempts === 1) return hanging(call);
    return response({ schema: 1, bucket: call.url.slice(-7, -5), terms: { 长发: ['long hair'] } });
  });
  const zh = await env.load('app/search-zh.js');
  const search = await env.load('app/search.js');
  assert.equal(zh.prepareSearchZh(search.parseSearchQuery('long hair')), null);
  assert.equal(zh.prepareSearchZh(search.parseSearchQuery('title:长发')), null);
  assert.equal(zh.prepareSearchZh(search.parseSearchQuery('长发, has:wrong')), null);
  assert.equal(env.calls.length, 0);
  const plan = search.parseSearchQuery('长发');
  const first = zh.prepareSearchZh(plan);
  const same = zh.prepareSearchZh(plan);
  await flush();
  assert.equal(env.calls.length, 1);
  await env.advance(2000);
  assert.equal(env.calls[0].aborted, false, '2s is too short for slow shared bandwidth');
  await env.advance(6000);
  await Promise.all([first.pending, same.pending]);
  assert.equal(env.calls[0].aborted, true);
  assert.equal(zh.prepareSearchZh(plan).failed, true);
  await zh.prepareSearchZh(plan, { retry: true }).pending;
  assert.equal(env.calls.length, 2);
  assert.deepEqual([...zh.prepareSearchZh(plan).translated.get('长发')], ['long hair']);
  const missing = search.parseSearchQuery('长头发');
  await zh.prepareSearchZh(missing).pending;
  assert.equal(zh.prepareSearchZh(missing).translated.size, 0);
});

test('Chinese search: queue time is separate, the next fresh search recovers after a bounded failure', async () => {
  const replies = [];
  const env = await environment(call => new Promise(resolve => {
    replies.push((status = 200) => resolve(response({ schema: 1, bucket: call.url.slice(-7, -5), terms: {} }, status)));
  }));
  const zh = await env.load('app/search-zh.js');
  const terms = [...new Map([...'白发女孩蓝眼天空猫狗山川'].map(t => [zh.searchZhBucket(t), t])).values()].slice(0, 5);
  const plan = { positiveTerms: terms };
  const first = zh.prepareSearchZh(plan);
  await flush();
  assert.equal(replies.length, 4);
  assert.ok(env.calls.every(c => c.options.priority === 'high'));
  await env.advance(7500);
  for (const reply of replies.slice(0, 4)) reply();
  await flush();
  assert.equal(replies.length, 5);
  await env.advance(2200);
  assert.equal(env.calls[4].aborted, false);
  replies[4](503);
  await first.pending;
  const inputAt = env.context.Date.now();
  assert.equal(zh.prepareSearchZh(plan, { inputAt }).failed, true);
  await env.advance(10000);
  assert.equal(zh.prepareSearchZh(plan).failed, true, 'a repaint alone must not reissue the request');
  assert.equal(zh.prepareSearchZh(plan, { inputAt }).failed, true, 'a late directory refresh is still the original input');
  const retry = zh.prepareSearchZh(plan, { inputAt: env.context.Date.now() });
  await flush();
  assert.equal(replies.length, 6);
  assert.equal(env.calls[4].url, env.calls[5].url);
  replies[5]();
  await retry.pending;
  assert.equal(zh.prepareSearchZh(plan).failed, false);
  assert.equal(env.timers.size, 0);
});

test('Chinese search: an expired ninth shard never starts later and retry uses a free slot', async () => {
  const env = await environment(hanging);
  const zh = await env.load('app/search-zh.js');
  const terms = [...new Map([...'白发女孩蓝眼天空猫狗山川红黄绿'].map(t => [zh.searchZhBucket(t), t])).values()].slice(0, 9);
  assert.equal(terms.length, 9);
  const first = zh.prepareSearchZh({ positiveTerms: terms });
  await flush();
  assert.equal(env.calls.length, 4);
  await env.advance(8000);
  assert.equal(env.calls.length, 8);
  await env.advance(4000);
  const ninth = { positiveTerms: terms.slice(-1) };
  assert.equal(zh.prepareSearchZh(ninth).failed, true);
  await env.advance(4000);
  await first.pending;
  assert.equal(env.calls.length, 8);
  assert.ok(env.calls.every(c => c.aborted));
  const next = zh.prepareSearchZh(ninth, { retry: true });
  await flush();
  assert.equal(env.calls.length, 9);
  await env.advance(8000);
  await next.pending;
  assert.equal(env.timers.size, 0);
});

test('Chinese search: held new downloads never hold cached results, survive retyping or outlive cancellation', async () => {
  for (const mode of ['cancel', 'release', 'timeout']) {
    const env = await environment(call => response(book(call.url.endsWith('/a.json') ? 'a' : 'b')));
    const { state } = await env.load('app/state.js');
    const data = await env.load('app/data.js');
    const search = await env.load('app/site-search.js');
    state.codexes = [{ id: 'a' }, { id: 'b' }];
    await data.fetchCodex(state.codexes[0]);
    let resolve;
    const translation = new Promise(r => { resolve = r; });
    const feed = search.startSiteSearchFeed(() => {}, { preferCached: true, translation });
    await flush();
    assert.equal(feed.latest.entries[0].title, 'a');
    feed.release();
    await env.advance(1799);
    assert.equal(env.calls.length, 1);
    if (mode === 'cancel') feed.stop();
    if (mode === 'timeout') await env.advance(1);
    else resolve();
    await flush();
    const full = await feed.complete;
    assert.equal(env.calls.length, mode === 'cancel' ? 1 : 2);
    if (mode === 'cancel') assert.equal(full, null);
    else assert.equal(full._siteSearchComplete, true);
    assert.equal(env.timers.size, 0);
  }
});

test('book deadline: progress, separate post-download grace, hard stop and shared consumer ownership', async () => {
  for (const mode of ['active', 'stall', 'hard', 'processing', 'slow-processing', 'shared']) {
    let reply;
    const env = await environment(call => new Promise((resolve, reject) => {
      call.options.signal.addEventListener('abort', () => reject(call.options.signal.reason));
      reply = () => resolve(response(book('slow')));
    }));
    const { state } = await env.load('app/state.js');
    const data = await env.load('app/data.js');
    const search = await env.load('app/site-search.js');
    const meta = { id: 'slow' };
    state.codexes = [meta];
    const shared = mode === 'shared' && data.fetchCodex(meta);
    const feed = search.startSiteSearchFeed(() => {});
    await flush();
    const progress = data.codexReadProgress(meta);
    await env.advance(59856);
    if (mode !== 'shared') progress.transfer.last = 59856;
    if (mode.includes('processing')) progress.transfer.end = 59856;
    await env.advance(144);
    if (mode === 'shared') {
      assert.equal((await feed.complete)._siteSearchFailedSources, 1);
      assert.equal(env.calls[0].aborted, false);
      reply();
      assert.equal((await shared).id, 'slow');
    } else {
      assert.equal(env.calls[0].aborted, false);
      if (mode === 'hard') {
        for (const at of [75000, 90000, 105000]) {
          progress.transfer.last = at - 10;
          await env.advance(15000);
        }
      } else if (mode === 'stall' || mode === 'slow-processing') await env.advance(15000);
      else { await env.advance(300); reply(); }
      const ok = mode === 'active' || mode === 'processing';
      assert.equal((await feed.complete)._siteSearchComplete, ok, mode);
      assert.equal(env.calls[0].aborted, !ok, mode);
      assert.equal(state.codexCache.has('slow'), ok);
    }
    assert.equal(env.timers.size, 0);
  }
});

test('book deadline: real streamed response continues past a minute without a second GET', async () => {
  let stream;
  const env = await environment(() => new Response(new ReadableStream({ start(c) { stream = c; } })));
  const { state } = await env.load('app/state.js');
  const data = await env.load('app/data.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'stream' }];
  const feed = search.startSiteSearchFeed(() => {});
  await flush();
  const request = data.codexReadProgress(state.codexes[0]);
  await env.advance(57000);
  const content = new TextEncoder().encode(JSON.stringify(book('stream')));
  stream.enqueue(content.slice(0, 9));
  await new Promise(setImmediate);
  assert.equal(request.transfer.last, 57000, 'progress must come from the actual response body');
  await env.advance(5000);
  assert.equal(env.calls[0].aborted, false);
  stream.enqueue(content.slice(9));
  stream.close();
  const result = await feed.complete;
  assert.equal(request.transfer.end, 62000);
  assert.equal(result._siteSearchComplete, true);
  assert.equal(result.entries[0].title, 'stream');
  assert.equal(env.calls.length, 1);
  assert.equal(env.timers.size, 0);
});

test('Chinese search: missing old index differs from a missing new shard', async () => {
  for (const newIndex of [false, true]) {
    const env = await environment(call => call.url.endsWith('/meta.json') && newIndex
      ? response({ schema: 1, buckets: 64 }) : response(null, 404));
    const zh = await env.load('app/search-zh.js');
    const search = await env.load('app/search.js');
    const plan = search.parseSearchQuery('长发');
    await zh.prepareSearchZh(plan).pending;
    assert.equal(zh.prepareSearchZh(plan).failed, newIndex);
    assert.equal(env.calls.length, 2);
  }
});

async function relayTranslationCaller(env) {
  const tag = await env.load('app/tag-zh.js');
  const source = readFileSync(path.join(root, 'app/tag-relay-compose.js'), 'utf8');
  const start = source.indexOf('function warmTranslations(');
  const end = source.indexOf('\nfunction translate(', start);
  assert.ok(start >= 0 && end > start);
  let renders = 0;
  const context = vm.createContext({
    requestedZh: new Set(), loadTagZh: tag.loadTagZh, isTagZhComplete: tag.isTagZhComplete,
    isTagZhEnabled: () => true, isRelayRailOpen: () => true,
    editor: { render() { renders++; vm.runInContext("warmTranslations('a')", context); } },
  });
  vm.runInContext(source.slice(start, end), context);
  return { tag, warm: () => vm.runInContext("warmTranslations('a')", context), renders: () => renders };
}

// Execute the production compose setup/callers, replacing only DOM, editor and storage.
// Requests still pass through the real tag-zh and data-source modules above.
async function relayDemandCaller(env, { visible = false, enabled = true, positive = '', negative = '', folds = {} } = {}) {
  const tag = await env.load('app/tag-zh.js');
  const text = await env.load('app/tag-relay-text.js');
  const v4 = await env.load('app/tag-relay-v4.js');
  const source = readFileSync(path.join(root, 'app/tag-relay-compose.js'), 'utf8')
    .replace(/^import\s[\s\S]*?;\r?\n/gm, '').replace(/^export\s+/gm, '');
  const nodes = new Map(), renders = [], listeners = [];
  let session, translate, change;
  const plan = { id: 'test-plan', revision: 0, positive: { text: positive, folds }, negative: { text: negative, folds: {} } };
  const element = () => {
    const classes = new Set(), attributes = new Map();
    return {
      hidden: false, inert: false, isConnected: true, children: [],
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name); },
        toggle(name, force) { const on = force ?? !classes.has(name); on ? classes.add(name) : classes.delete(name); return on; },
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) ?? null; },
      append(...children) { this.children.push(...children); }, before() {},
      replaceChildren(...children) { this.children = children; },
      contains() { return false; }, addEventListener() {},
      getClientRects() { return visible ? [{}] : []; },
      closest(selector) { return selector.includes('tag-relay-rail') ? rail : selector.includes('relay-pane') ? pane : null; },
      querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
      querySelectorAll() { return []; },
    };
  };
  const rail = element(), pane = element();
  const setVisible = value => {
    visible = value; pane.hidden = !value; rail.inert = !value;
    rail.classList.toggle('closed', !value); rail.setAttribute('aria-hidden', String(!value));
  };
  setVisible(visible);
  const editor = {
    loadPlan(value) {
      session = { ...structuredClone(value), channel: 'positive' };
      for (const channel of ['positive', 'negative']) session[channel].folds = new Map(Object.entries(value[channel].folds));
    },
    getSnapshot() { return structuredClone(session); },
    getSession() { return session; },
    getChannelTokens() { return text.tokens(session[session.channel].text); },
    render() { renders.push({ positive: session.positive.text, negative: session.negative.text,
      zh: translate({ name: session[session.channel].text, codexId: 'a' }) }); },
  };
  const {t:uiText, uiMsg} = await import('../site/assets/app/ui-language.js');
  const context = vm.createContext({
    uiText, uiMsg, uiReloadChecks: {}, structuredClone, console, Promise, setTimeout, clearTimeout,
    state: { codex: { id: 'a' } },
    document: { createElement: element, addEventListener() {} },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
    isTagZhEnabled: () => enabled, isRelayRailOpen: () => visible, isTagZhComplete: tag.isTagZhComplete,
    loadTagZh: tag.loadTagZh, lookupLoadedTagZh: tag.lookupLoadedTagZh,
    communitySource: { peek: () => null }, // 离线接口没有在线列表订阅
    onTagZhChange(listener) { listeners.push(listener); },
    createRelayEditor(options) { translate = options.translate; change = options.onChange; return editor; },
    createSelectMenu: () => ({ element: element(), button: element(), list: element() }),
    initializeRelay: async () => {}, subscribeRelay() {}, relayState: () => ({ plans: [plan], activePlanId: plan.id }),
    getActivePlan: () => plan, getPlan: (_, id) => id === plan.id ? plan : null,
    planFolds: v4.planFolds, planForSession: (value, snapshot) => ({ ...value, ...snapshot }),
    snapshotLocked: fold => Boolean(fold.locked), cancelRelayAction() {},
    tokens: text.tokens, foldRanges: text.foldRanges,
    readPreference: (_key, fallback = null) => fallback, writePreference: () => true,
  });
  vm.runInContext(`${source}\n
    renderOutput = () => {}; renderManager = () => {}; renderSaveState = () => {};
    renderHistory = () => {}; setupPlanActions = () => {};
    globalThis.composeTest = { setupRelayCompose, renderCompose };
  `, context);
  context.composeTest.setupRelayCompose(pane);
  await flush();
  return {
    tag, renders, render: () => context.composeTest.renderCompose(), setVisible,
    setEnabled(value) { enabled = value; for (const listener of listeners) listener(value); },
    input(value, nextNegative = '') {
      session.positive.text = value; session.negative.text = nextNegative;
      change({ content: false });
    },
    setChannel(channel) { session.channel = channel; change({ content: false }); },
  };
}

test('translation demand: hidden homepage compose does not fetch even with a saved draft', async () => {
  const env = await environment(() => response(shard(['a'], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { positive: 'cat' });
  caller.render(); await flush();
  assert.equal(env.calls.length, 0, 'hidden compose must not compete with homepage resources');
});

test('translation demand: disabled Chinese annotations never start a compose request', async () => {
  const env = await environment(() => response(shard(['a'], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { visible: true, enabled: false, positive: 'cat' });
  caller.render(); await flush();
  assert.equal(env.calls.length, 0, 'disabled annotations must gate network loading, not only painting');
});

test('translation demand: visible empty compose waits for meaningful content', async () => {
  const env = await environment(() => response(shard(['a'], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { visible: true, positive: '  ', negative: '\n' });
  caller.render(); await flush();
  assert.equal(env.calls.length, 0, 'opening an empty editor is not translation demand');
});

test('translation demand: opening populated compose loads core and current book once', async () => {
  const env = await environment(call => response(call.url.endsWith('/core.json') ? shard(['a']) : shard([], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { positive: 'cat' });
  assert.equal(env.calls.length, 0);
  caller.setVisible(true);
  for (let i = 0; i < 25; i++) caller.render();
  await flush();
  assert.deepEqual(env.calls.map(call => new URL(call.url).pathname).sort(), ['/data/tag_zh/a.json', '/data/tag_zh/core.json']);
  assert.equal(caller.renders.at(-1).zh, '猫');
  caller.render(); await flush();
  assert.equal(env.calls.length, 2, 'already loaded translation sources stay cached');
});

test('translation demand: enabling annotations starts current visible content without reopening', async () => {
  const env = await environment(() => response(shard([], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { visible: true, enabled: false, positive: 'cat' });
  assert.equal(env.calls.length, 0);
  caller.setEnabled(true); await flush();
  assert.equal(env.calls.length, 1);
  assert.equal(caller.renders.at(-1).zh, '猫');
});

test('translation demand: input and channel changes load only the current visible channel', async () => {
  const env = await environment(() => response(shard([], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { visible: true, negative: 'cat' });
  assert.equal(env.calls.length, 0, 'inactive negative text does not start positive-channel translation');
  caller.setChannel('negative'); await flush();
  assert.equal(env.calls.length, 1);
  assert.equal(caller.renders.at(-1).zh, '猫');

  const inputEnv = await environment(() => response(shard([], { cat: '猫' })));
  const inputCaller = await relayDemandCaller(inputEnv, { visible: true });
  assert.equal(inputEnv.calls.length, 0);
  inputCaller.input('cat'); await flush();
  assert.equal(inputEnv.calls.length, 1, 'typing into an empty visible channel creates demand');
  assert.equal(inputCaller.renders.at(-1).zh, '猫');
});

test('translation demand: folded source waits until its text is expanded', async () => {
  const env = await environment(() => response(shard([], { cat: '猫' })));
  const caller = await relayDemandCaller(env, { visible: true, positive: '\u200b#source\u200b',
    folds: { source: { name: 'source', body: 'cat', codexId: 'a' } } });
  assert.equal(env.calls.length, 0, 'collapsed source paints a count instead of translated tags');
  caller.input('cat'); await flush();
  assert.equal(env.calls.length, 1);
  assert.equal(caller.renders.at(-1).zh, '猫');
});

test('translation demand: reopening a saved plan loads its unlocked source shard', async () => {
  const env = await environment(call => response(call.url.endsWith('/core.json') ? shard(['a', 'old-book', 'locked-book'])
    : shard([], call.url.endsWith('/old-book.json') ? { cat: '旧书译名' } : {})));
  const caller = await relayDemandCaller(env, { positive: 'cat', folds: {
    source: { name: 'source', body: 'cat', codexId: 'old-book' },
    locked: { name: 'locked', body: 'cat', codexId: 'locked-book', locked: true },
  } });
  assert.equal(env.calls.length, 0, 'saved plan source metadata alone is not homepage demand');
  caller.setVisible(true); caller.render(); await flush();
  assert.deepEqual(env.calls.map(call => new URL(call.url).pathname).sort(),
    ['/data/tag_zh/a.json', '/data/tag_zh/core.json', '/data/tag_zh/old-book.json']);
  assert.equal(caller.renders.at(-1).zh, '旧书译名', 'expanded old source still contributes its own translations');
});

test('translation demand: delayed response repaints current input instead of the requesting snapshot', async () => {
  let release;
  const env = await environment(() => new Promise(resolve => { release = resolve; }));
  const caller = await relayDemandCaller(env, { visible: true, positive: 'cat' });
  assert.equal(env.calls.length, 1);
  caller.input('dog');
  release(response(shard([], { cat: '猫', dog: '狗' }))); await flush();
  assert.equal(caller.renders.at(-1).positive, 'dog');
  assert.equal(caller.renders.at(-1).zh, '狗');
});

for (const stop of ['close', 'disable']) {
  test(`translation demand: ${stop} suppresses a late asynchronous repaint`, async () => {
    let release;
    const env = await environment(() => new Promise(resolve => { release = resolve; }));
    const caller = await relayDemandCaller(env, { visible: true, positive: 'cat' });
    if (stop === 'close') caller.setVisible(false);
    else caller.setEnabled(false);
    const painted = caller.renders.length;
    release(response(shard([], { cat: '猫' }))); await flush();
    assert.equal(caller.renders.length, painted, 'finished fetch must not redraw hidden/disabled annotations');
    caller.setVisible(true); caller.setEnabled(true); caller.render(); await flush();
    assert.equal(caller.renders.at(-1).zh, '猫');
    assert.equal(env.calls.length, 1, 'late data remains usable after returning to the editor');
  });
}

for (const failingPath of ['core.json', 'a.json']) {
  test(`translation demand: real compose retries ${failingPath} on later demand`, async () => {
    let fail = true;
    const env = await environment(call => fail && call.url.endsWith('/' + failingPath) ? response({}, 503)
      : response(call.url.endsWith('/core.json') ? shard(['a']) : shard([], { cat: '猫' })));
    const caller = await relayDemandCaller(env, { visible: true, positive: 'cat' });
    assert.equal(caller.tag.isTagZhComplete('a'), false);
    const failedCalls = env.calls.length;
    for (let i = 0; i < 25; i++) caller.render();
    await flush();
    assert.equal(env.calls.length, failedCalls, 'immediate demand respects loader cooldown');
    fail = false; await env.advance(1000);
    for (let i = 0; i < 25; i++) caller.render();
    await flush();
    assert.equal(caller.tag.isTagZhComplete('a'), true);
    assert.equal(caller.renders.at(-1).zh, '猫');
    assert.equal(env.calls.length, 3, 'failed source retries once; successful core is reused');
  });
}

for (const failingPath of ['core.json', 'a.json']) {
  test(`AUD-003 relay caller retries ${failingPath} after transient failure`, async () => {
    let fail = true;
    const env = await environment(call => fail && call.url.endsWith('/' + failingPath) ? response({}, 503)
      : response(call.url.endsWith('/core.json') ? shard(['a']) : shard([], { cat: '猫' })));
    const caller = await relayTranslationCaller(env);
    for (let i = 0; i < 25; i++) caller.warm();
    await flush();
    assert.equal(caller.renders(), 1, 'concurrent calls and synchronous render reentry stay single flight');
    assert.equal(caller.tag.isTagZhComplete('a'), false);
    const failedCalls = env.calls.length;
    for (let i = 0; i < 25; i++) caller.warm();
    await flush();
    assert.equal(env.calls.length, failedCalls, 'loader cooldown still bounds failed rerenders');
    fail = false;
    await env.advance(1000);
    for (let i = 0; i < 25; i++) caller.warm();
    await flush();
    assert.equal(caller.tag.lookupLoadedTagZh('cat', ['a'])?.zh, '猫');
    assert.equal(caller.tag.isTagZhComplete('a'), true);
    const completeCalls = env.calls.length, completeRenders = caller.renders();
    for (let i = 0; i < 25; i++) caller.warm();
    await env.advance(60000);
    assert.equal(env.calls.length, completeCalls);
    assert.equal(caller.renders(), completeRenders, 'completed source does not loop through loading or repaint');
  });
}

for (const [name, source] of [['missing', () => response({}, 404)], ['empty', () => response(shard())]]) {
  test(`AUD-003 relay caller retains terminal ${name} result`, async () => {
    const env = await environment(source);
    const caller = await relayTranslationCaller(env);
    caller.warm(); await flush();
    assert.equal(caller.tag.isTagZhComplete('a'), true);
    for (let i = 0; i < 25; i++) caller.warm();
    await env.advance(60000);
    assert.equal(env.calls.length, 1);
    assert.equal(caller.renders(), 1);
  });
}

test('AUD-003 core transient failure recovers without page reload', async () => {
  const env = await environment((_, calls) => calls.length === 1 ? Promise.reject(new TypeError('offline')) : response(shard([], { cat: '猫' })));
  const tag = await env.load('app/tag-zh.js');
  assert.equal(await tag.loadTagZh(''), null);
  assert.equal(tag.isTagZhUnavailable(), false, 'temporary failure is not a permanently unavailable table');
  assert.equal(tag.isTagZhComplete(''), false);
  await env.advance(1000);
  assert.equal((await tag.loadTagZh(''))[0].m.get('cat'), '猫');
  assert.equal(env.calls.length, 2);
});

test('AUD-003 shard retry preserves core and isolates another shard', async () => {
  let broken = true;
  const env = await environment(call => {
    if (call.url.endsWith('/core.json')) return response(shard(['a', 'b'], { dog: '狗' }));
    if (call.url.endsWith('/a.json') && broken) return response({}, 503);
    return response(shard([], { cat: '猫' }));
  });
  const tag = await env.load('app/tag-zh.js');
  assert.equal((await tag.loadTagZh('a')).length, 1);
  assert.equal(tag.isTagZhComplete('a'), false);
  assert.equal((await tag.loadTagZh('b')).length, 2);
  broken = false;
  await env.advance(1000);
  assert.equal((await tag.loadTagZh('a')).length, 2);
  assert.equal(env.calls.length, 4);
});

test('AUD-003 retries have cooldown, single flight and bounded demand', async () => {
  const env = await environment(() => Promise.reject(new TypeError('offline')));
  const tag = await env.load('app/tag-zh.js');
  await Promise.all(Array.from({ length: 25 }, () => tag.loadTagZh('a')));
  assert.equal(env.calls.length, 1);
  await Promise.all(Array.from({ length: 25 }, () => tag.loadTagZh('a')));
  assert.equal(env.calls.length, 1, 'immediate rerenders must not hammer a broken endpoint');
  await env.advance(1000);
  await Promise.all(Array.from({ length: 25 }, () => tag.loadTagZh('a')));
  assert.equal(env.calls.length, 2, 'one retry per cooldown and no hidden automatic loop');
});

for (const [name, makeResponse] of [
  ['404', () => response({}, 404)],
  ['invalid schema', () => response({ schema: 999 })],
  ['broken JSON', () => new Response('{')],
]) test(`AUD-003 ${name} is terminal in this immutable release`, async () => {
  const env = await environment(makeResponse);
  const tag = await env.load('app/tag-zh.js');
  await tag.loadTagZh('a');
  await env.advance(60000);
  await tag.loadTagZh('a');
  assert.equal(tag.isTagZhUnavailable(), true);
  assert.equal(env.calls.length, 1);
});

test('AUD-003 valid empty shards remain successful cached results', async () => {
  const env = await environment(call => response(shard(call.url.endsWith('/core.json') ? ['a'] : [])));
  const tag = await env.load('app/tag-zh.js');
  assert.equal((await tag.loadTagZh('a')).length, 2);
  assert.equal(tag.isTagZhComplete('a'), true);
  assert.equal(tag.isTagZhUnavailable(), false);
  await tag.loadTagZh('a');
  assert.equal(env.calls.length, 2);
});

test('AUD-003 a missing book shard is cached without disabling core or another book', async () => {
  const env = await environment(call => call.url.endsWith('/core.json') ? response(shard(['a', 'b'], { dog: '狗' }))
    : call.url.endsWith('/a.json') ? response({}, 404) : response(shard([], { cat: '猫' })));
  const tag = await env.load('app/tag-zh.js');
  assert.equal((await tag.loadTagZh('a')).length, 1);
  assert.equal(tag.isTagZhComplete('a'), true);
  assert.equal(tag.isTagZhUnavailable(), false);
  await tag.loadTagZh('a');
  assert.equal((await tag.loadTagZh('b')).length, 2);
  assert.equal(env.calls.length, 3);
});

test('leaving favorites needs an actual source, even when the first timer fires or a book fails', async () => {
  for (const failure of [false, true]) {
    const release = {};
    const env = await environment(call => new Promise(resolve => {
      const id = call.url.endsWith('/a.json') ? 'a' : 'b';
      release[id] = () => resolve(id === 'a' && failure ? response({}, 503) : response(book(id)));
    }));
    const { state } = await env.load('app/state.js');
    const { startSiteSearchFeed } = await env.load('app/site-search.js');
    state.codexes = [{ id: 'a' }, { id: 'b' }];
    const feed = startSiteSearchFeed(() => {}, { waitForSource: true });
    await flush();
    await env.advance(100);
    assert.equal(feed.latest, null, '不得仅凭到达计时窗口切出收藏');
    release.a();
    await flush();
    await env.advance(100);
    if (failure) assert.equal(feed.latest, null, '失败来源不能当作可用的第一册');
    else assert.equal(feed.latest.entries[0].id, 'a-entry');
    release.b();
    await flush();
    assert.equal((await feed.complete).entries.at(-1).id, 'b-entry');
    assert.equal(env.timers.size, 0);
  }
});

test('interactive search publishes early, retains entry identity and restores catalog order after a slow book', async () => {
  let release;
  const env = await environment(call => call.url.endsWith('/slow.json')
    ? new Promise(resolve => { release = () => resolve(response(book('slow'))); }) : response(book('fast')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'slow', entryCount: 100 }, { id: 'fast', entryCount: 1 }, { id: 'locked', nsfw: true }];
  const updates = [];
  const feed = search.startSiteSearchFeed(view => updates.push(view));
  await flush();
  await env.advance(100);
  const partial = await feed.ready;
  assert.deepEqual(Array.from(partial.entries, entry => entry.id), ['fast-entry']);
  assert.equal(partial._siteSearchPendingSources, 1);
  assert.equal(partial._siteSearchComplete, false);
  assert.equal(partial._siteSearchFailedSources, 0);
  await env.advance(11000);
  assert.equal(env.calls.length, 2);
  assert.equal(env.calls[0].url.endsWith('/fast.json'), true);
  assert.ok(env.calls.every(call => !call.aborted && !call.url.endsWith('/locked.json')));
  release();
  await flush();
  assert.equal(updates.length, 1);
  const final = feed.latest;
  assert.deepEqual(Array.from(final.entries, entry => entry.id), ['slow-entry', 'fast-entry']);
  assert.equal(final._siteSearchComplete, true);
  assert.strictEqual(final.entries[1], partial.entries[0]);
  assert.strictEqual(await search.buildSiteSearchCodex(), final);
  assert.equal(env.timers.size, 0);
});

test('cached search publishes first while downloads run, and releases deferred parsing on settle, abort or timeout', async () => {
  for (const how of ['settled', 'timeout', 'cancel']) {
    const env = await environment(call => response(book(call.url.endsWith('/cold.json') ? 'cold' : 'warm')));
    const { state } = await env.load('app/state.js');
    const { fetchCodex } = await env.load('app/data.js');
    const search = await env.load('app/site-search.js');
    state.codexes = [{ id:'cold' },{ id:'warm' }];
    await fetchCodex(state.codexes[1]);
    const updates = [];
    const feed = search.startSiteSearchFeed(view => updates.push(view), { preferCached:true });
    await flush();
    assert.equal(env.calls.length,2);
    assert.deepEqual(Array.from((await feed.ready).entries, e => e.id), ['warm-entry']);
    assert.equal(updates.length,0);
    if (how === 'cancel') {
      feed.stop();
      assert.equal(await feed.complete,null);
      await flush();
      assert.equal(updates.length,0);
    } else {
      if (how === 'timeout') await env.advance(800);
      else feed.release();
      const whole = await feed.complete;
      assert.deepEqual(Array.from(whole.entries, e => e.id),['cold-entry','warm-entry']);
      assert.equal(updates.length,1);
    }
    assert.equal(env.timers.size,0);
  }
});

test('the first cached search batch includes a second ready book without waiting for a stalled one', async () => {
  for (const stalledInCache of [false, true]) {
    const env = await environment(call => {
      if (call.url.endsWith('/slow.json')) return hanging(call);
      return response(book(call.url.endsWith('/second.json') ? 'second' : 'first'));
    });
    const { state } = await env.load('app/state.js');
    const { fetchCodex } = await env.load('app/data.js');
    const search = await env.load('app/site-search.js');
    state.codexes = [{ id: 'first' }, { id: 'second' }, { id: 'slow' }];
    await Promise.all(state.codexes.slice(0, 2).map(meta => fetchCodex(meta)));
    const pending = new AbortController();
    if (stalledInCache) watch(fetchCodex(state.codexes[2], { signal: pending.signal }));
    const updates = [];
    const feed = search.startSiteSearchFeed(view => updates.push(view), { preferCached: true });
    await flush();
    await env.advance(90);
    assert.deepEqual(Array.from((await feed.ready).entries, e => e.title), ['first', 'second']);
    assert.equal(updates.length, 0);
    feed.stop();
    pending.abort();
    await flush();
    assert.equal(env.timers.size, 0);
  }
});

test('cached search preserves the short first download window after a cache-only batch', async () => {
  const env = await environment(call => call.url.endsWith('/slow.json') ? hanging(call)
    : response(book(call.url.endsWith('/new.json') ? 'new' : 'cached')));
  const { state } = await env.load('app/state.js');
  const { fetchCodex } = await env.load('app/data.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'cached' }, { id: 'new' }, { id: 'slow' }];
  await fetchCodex(state.codexes[0]);
  const feed = search.startSiteSearchFeed(() => {}, { preferCached: true });
  await flush();
  assert.deepEqual(Array.from((await feed.ready).entries, e => e.title), ['cached']);
  feed.release();
  await flush();
  await env.advance(90);
  assert.deepEqual(Array.from(feed.latest.entries, e => e.title), ['cached', 'new']);
  feed.stop();
  await flush();
  assert.equal(env.timers.size, 0);
});

test('cached search does not treat an in-flight full book as a ready result', async () => {
  for (const withReadyBook of [false, true]) {
    const env = await environment(call => call.url.endsWith('/slow.json') ? hanging(call)
      : response(book(call.url.endsWith('/new.json') ? 'new' : 'cached')));
    const { state } = await env.load('app/state.js');
    const { fetchCodex } = await env.load('app/data.js');
    const search = await env.load('app/site-search.js');
    state.codexes = [{ id:'slow' }, { id:'new' }, ...(withReadyBook ? [{ id:'cached' }] : [])];
    const controller = new AbortController();
    watch(fetchCodex(state.codexes[0], { signal: controller.signal }));
    if (withReadyBook) await fetchCodex(state.codexes[2]);
    const feed = search.startSiteSearchFeed(() => {}, { preferCached: true });
    feed.ready.then(() => feed.release());
    await flush();
    await env.advance(90);
    assert.ok(feed.latest?.entries.some(e => e.title === 'new'), '原书还在回源时也尽快给出新命中');
    feed.stop();
    controller.abort();
    await flush();
    assert.equal(env.timers.size, 0);
  }
});

test('interactive search leaves an overdue book retryable without reloading good sources', async () => {
  let hangingBook = true;
  const env = await environment(call => call.url.endsWith('/ok.json') ? response(book('ok'))
    : hangingBook ? hanging(call) : response(book('slow')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'ok' }, { id: 'slow' }];
  const feed = search.startSiteSearchFeed(() => {});
  await flush();
  await env.advance(100);
  const good = feed.latest.entries[0];
  await env.advance(60000);
  assert.equal(feed.latest._siteSearchFailedSources, 1);
  assert.equal(feed.latest._siteSearchComplete, false);
  assert.equal(state.codexCache.has('slow'), false);
  assert.ok(env.calls.find(call => call.url.endsWith('/slow.json')).aborted);
  hangingBook = false;
  const recovered = await search.startSiteSearchFeed(() => {}).ready;
  assert.equal(recovered._siteSearchComplete, true);
  assert.strictEqual(recovered.entries[0], good);
  assert.equal(recovered.entryCount, 2);
  assert.equal(env.calls.length, 3);
  assert.equal(env.timers.size, 0);
});

test('cached search does not spend its first download window on an empty community refresh', async () => {
  const env = await environment(call => {
    if (call.url.endsWith('/slow.json')) return hanging(call);
    if (call.url.includes('/api/')) return response({ available: true, entries: [], items: [] });
    return response(book(call.url.endsWith('/new.json') ? 'new' : 'cached'));
  });
  const { state } = await env.load('app/state.js');
  const { fetchCodex } = await env.load('app/data.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'cached' }, { id: 'new' }, { id: 'slow' }, { id: 'community' }];
  await fetchCodex(state.codexes[0]);
  const feed = search.startSiteSearchFeed(() => {}, { preferCached: true });
  await flush();
  await env.advance(90);
  assert.deepEqual(Array.from(feed.latest.entries, e => e.title), ['cached']);
  await env.advance(30);
  feed.release();
  await flush();
  await env.advance(90);
  assert.ok(feed.latest.entries.some(e => e.title === 'new'), '社区先回不应拖慢新书的首次匹配');
  feed.stop();
  await flush();
  assert.equal(env.timers.size, 0);
});

test('interactive search stops queued work, never cancels a shared reader and rejects stale permissions', async () => {
  let release;
  const env = await environment(call => call.url.endsWith('/a.json')
    ? new Promise(resolve => { release = () => resolve(response(book('a'))); }) : hanging(call));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  const { fetchCodex } = await env.load('app/data.js');
  state.codexes = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }));
  const feed = search.startSiteSearchFeed(() => assert.fail('abandoned snapshot published'));
  const shared = fetchCodex(state.codexes[0]);
  await flush();
  assert.equal(env.calls.length, 3);
  feed.stop();
  release();
  assert.equal((await shared).id, 'a');
  assert.equal(await feed.ready, null);
  assert.equal(env.calls.filter(call => call.aborted).length, 2);
  assert.equal(env.calls.length, 3);
  state.allowNsfw = true;
  state.codexes = [{ id: 'a' }, { id: 'adult', nsfw: true }];
  const old = search.startSiteSearchFeed(() => assert.fail('stale snapshot published'));
  await flush();
  state.allowNsfw = false;
  await env.advance(100);
  assert.equal(await old.ready, null);
  assert.equal(old.current(), false);
  assert.ok(env.calls.find(call => call.url.endsWith('/adult.json')).aborted);
  assert.equal(env.timers.size, 0);
});

test('AUD-011 permanent source hang ends at 10 seconds and retry recovers', async () => {
  let broken = true;
  const env = await environment(call => call.url.endsWith('/slow.json') && broken ? hanging(call) : response(book(call.url.endsWith('/slow.json') ? 'slow' : 'ok')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'ok', entryCount: 1 }, { id: 'slow', entryCount: 1 }];
  const result = watch(search.buildSiteSearchCodex());
  await flush();
  await env.advance(9999);
  assert.equal(result.settled, false);
  await env.advance(1);
  assert.equal(result.settled, true, 'search must finish despite an unresolved open source');
  assert.deepEqual(Array.from(result.value.entries, entry => entry.id), ['ok-entry']);
  assert.match(result.value.dataNotice, /加载失败/);
  assert.equal(state.codexCache.has('slow'), false);
  assert.equal(env.calls.find(call => call.url.endsWith('/slow.json')).aborted, true);
  broken = false;
  const recovered = await search.buildSiteSearchCodex();
  assert.equal(recovered.entryCount, 2);
  assert.equal(recovered.dataNotice, '');
  assert.equal(env.calls.length, 3, 'completed source is reused; only failed source is retried');
  assert.strictEqual(await search.buildSiteSearchCodex(), recovered);
});

test('AUD-011 response body hang is canceled and never fills cache late', async () => {
  let releaseBody;
  const env = await environment(() => ({ ok: true, json: () => new Promise(resolve => { releaseBody = resolve; }) }));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'slow' }];
  const result = watch(search.buildSiteSearchCodex());
  await flush();
  await env.advance(10000);
  assert.equal(result.settled, true);
  assert.equal(result.value.entryCount, 0);
  assert.match(result.value.dataNotice, /加载失败/, 'unknown entry count must still report source failure');
  releaseBody(book('late'));
  await flush();
  assert.equal(state.codexCache.has('slow'), false);
});

test('AUD-011 concurrent search builds share requests and clear their deadline', async () => {
  let release;
  const env = await environment(() => new Promise(resolve => { release = resolve; }));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'slow' }];
  const first = search.buildSiteSearchCodex();
  const second = search.buildSiteSearchCodex();
  await flush();
  await env.advance(9000);
  release(response(book('slow')));
  const [a, b] = await Promise.all([first, second]);
  assert.strictEqual(a, b);
  assert.equal(env.calls.length, 1);
  assert.equal(env.timers.size, 0);
});

test('full search releases only its own waiter and never publishes an orphaned build', async () => {
  const env = await environment((call, calls) => calls.length === 1 ? hanging(call) : response(book('fresh')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'slow' }];
  const first = new AbortController(), second = new AbortController();
  const a = search.buildSiteSearchCodex({ signal: first.signal });
  const b = search.buildSiteSearchCodex({ signal: second.signal });
  await flush();
  first.abort();
  await assert.rejects(a, error => error.name === 'AbortError');
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].aborted, false);
  second.abort();
  await assert.rejects(b, error => error.name === 'AbortError');
  await flush();
  assert.equal(env.calls[0].aborted, true);
  assert.equal(env.timers.size, 0);
  await assert.rejects(search.buildSiteSearchCodex({ signal: first.signal }), error => error.name === 'AbortError');
  const fresh = await search.buildSiteSearchCodex();
  assert.equal(env.calls.length, 2);
  assert.equal(fresh.entries[0].id, 'fresh-entry');
});

test('AUD-011 pre-aborted consumer creates no request or cache entry', async () => {
  const env = await environment(() => { throw new Error('must not fetch'); });
  const { state } = await env.load('app/state.js');
  const { fetchCodex } = await env.load('app/data.js');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchCodex({ id: 'a' }, { signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(state.codexCache.size, 0);
  assert.equal(env.calls.length, 0);
});

test('AUD-011 canceling search does not abort another view sharing the source', async () => {
  let resolveFetch;
  const env = await environment(() => new Promise(resolve => { resolveFetch = resolve; }));
  const { state } = await env.load('app/state.js');
  const data = await env.load('app/data.js');
  const search = await env.load('app/site-search.js');
  const meta = { id: 'slow' };
  state.codexes = [meta];
  const view = data.fetchCodex(meta);
  const result = watch(search.buildSiteSearchCodex());
  await flush();
  await env.advance(10000);
  assert.equal(result.settled, true);
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].aborted, false, 'another live consumer owns the shared request');
  resolveFetch(response(book('slow')));
  assert.equal((await view).id, 'slow');
  assert.equal((await search.buildSiteSearchCodex()).entryCount, 1);
});

test('AUD-011 permission change cancels old generation without exposing locked source', async () => {
  const env = await environment(call => call.url.endsWith('/locked.json') ? hanging(call) : response(book('ok')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.allowNsfw = true;
  state.codexes = [{ id: 'ok' }, { id: 'locked', nsfw: true, entryCount: 1 }];
  const old = watch(search.buildSiteSearchCodex());
  await flush();
  state.allowNsfw = false;
  const current = await search.buildSiteSearchCodex();
  await flush();
  assert.equal(old.settled, true, 'superseded build must stop waiting');
  assert.equal(env.calls.find(call => call.url.endsWith('/locked.json')).aborted, true);
  for (const result of [old.value, current]) assert.deepEqual(Array.from(result.entries, entry => entry.id), ['ok-entry']);
});

test('AUD-011 invalidation cancels ignored fetches and old completions cannot replace new data', async () => {
  let releaseOld;
  const env = await environment((_, calls) => calls.length === 1
    ? new Promise(resolve => { releaseOld = resolve; }) : response(book('new')));
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'a' }];
  const old = watch(search.buildSiteSearchCodex());
  await flush();
  search.invalidateSiteSearchCodex();
  const current = await search.buildSiteSearchCodex();
  await flush();
  assert.equal(old.settled, true);
  assert.equal(current.entries[0].id, 'new-entry');
  releaseOld(response(book('old')));
  await flush();
  assert.strictEqual(await search.buildSiteSearchCodex(), current);
  assert.equal((await state.codexCache.get('a')).entries[0].id, 'new-entry');
});

test('AUD-011 cancellation does not start an external snapshot fallback', async () => {
  const env = await environment(hanging);
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'a', dataUrl: 'https://external.test/a.json', fallbackDataUrl: 'data/a.json' }];
  const result = watch(search.buildSiteSearchCodex());
  await flush();
  await env.advance(10000);
  assert.equal(result.settled, true);
  assert.equal(env.calls.length, 1);
  assert.equal(result.value.entryCount, 0);
});

test('AUD-011 actual applySearch retries an incomplete active site view', async () => {
  const calls = [];
  const state = { siteSearchView: true, searchScope: 'site', query: 'cat', searchFilterValues: [], codex: { _siteSearchComplete: false } };
  const { searchControllerFixture } = await import('./atlas-module-fixture.mjs');
  const { applySearch } = await searchControllerFixture({
    state, window: { scrollY: 0 }, cancelSiteSearchObservation() {},
    openSiteSearchView: async options => calls.push(['rebuild', options]),
    applyFilter: () => calls.push(['filter']), syncUrlState() {},
  });
  await applySearch({ onSearchSettled() {} });
  assert.equal(calls[0]?.[0], 'rebuild', 'a new search must retry the missing source, not filter the partial index forever');
  calls.length = 0;
  state.codex._siteSearchComplete = true;
  await applySearch();
  assert.equal(calls[0]?.[0], 'filter', 'a complete site view keeps the existing cheap filtering path');
});

test('AUD-011 R2 failure retries only the same immutable release through proxy', async () => {
  const release = 'r-0123456789abcdefabcd';
  const env = await environment(call => {
    if (call.url.endsWith('/data-source.json')) return response({ schemaVersion: 1, baseUrl: 'https://r2.test/data', remoteHosts: ['app.test'] });
    if (call.url.endsWith('/current.json')) return response({ release });
    if (call.url.startsWith('https://r2.test/')) return response({}, 503);
    assert.equal(call.url, `https://app.test/data/releases/${release}/a.json`);
    return response(book('a'));
  }, 'app.test');
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'a' }];
  const result = await search.buildSiteSearchCodex();
  assert.equal(result.entries[0].id, 'a-entry');
  assert.equal(env.calls.filter(call => call.url.endsWith('/current.json')).length, 1);
  assert.ok(env.calls.filter(call => call.url.endsWith('/a.json')).every(call => call.url.includes(`/releases/${release}/`)));
});

test('AUD-011 R2 primary timeout neither demotes source nor requests another release', async () => {
  const release = 'r-0123456789abcdefabcd';
  const env = await environment(call => {
    if (call.url.endsWith('/data-source.json')) return response({ schemaVersion: 1, baseUrl: 'https://r2.test/data', remoteHosts: ['app.test'] });
    if (call.url.endsWith('/current.json')) return response({ release });
    return hanging(call);
  }, 'app.test');
  const source = await env.load('data-source.js');
  await source.initializeDataSource();
  const { state } = await env.load('app/state.js');
  const search = await env.load('app/site-search.js');
  state.codexes = [{ id: 'a' }];
  const result = watch(search.buildSiteSearchCodex());
  await flush();
  await env.advance(10000);
  assert.equal(result.settled, true);
  assert.equal(result.value.entryCount, 0);
  assert.equal(state.codexCache.size, 0);
  assert.equal(source.getDataSource().release, release);
  assert.equal(source.getDataSource().mode, 'r2');
  assert.equal(env.calls.length, 3, 'timeout does not start a snapshot/proxy retry outside its budget');
});

test('AUD-011 pointer change stays pinned within page; fresh page uses the new release', async () => {
  const oldRelease = 'r-0123456789abcdefabcd';
  const newRelease = 'r-aaaaaaaaaaaaaaaaaaaa';
  let pointer = oldRelease;
  const handler = call => {
    if (call.url.endsWith('/data-source.json')) return response({ schemaVersion: 1, baseUrl: 'https://r2.test/data', remoteHosts: ['app.test'] });
    if (call.url.endsWith('/current.json')) return response({ release: pointer });
    return response(book(call.url.includes(oldRelease) ? 'old-release' : 'new-release'));
  };
  const firstPage = await environment(handler, 'app.test');
  const { state } = await firstPage.load('app/state.js');
  const search = await firstPage.load('app/site-search.js');
  state.codexes = [{ id: 'a' }];
  assert.equal((await search.buildSiteSearchCodex()).entries[0].id, 'old-release-entry');
  pointer = newRelease;
  search.invalidateSiteSearchCodex();
  state.codexCache.clear();
  assert.equal((await search.buildSiteSearchCodex()).entries[0].id, 'old-release-entry');
  assert.equal(firstPage.calls.filter(call => call.url.endsWith('/current.json')).length, 1);
  const nextPage = await environment(handler, 'app.test');
  const nextState = (await nextPage.load('app/state.js')).state;
  nextState.codexes = [{ id: 'a' }];
  const nextSearch = await nextPage.load('app/site-search.js');
  assert.equal((await nextSearch.buildSiteSearchCodex()).entries[0].id, 'new-release-entry');
});

let failed = 0;
for (const { name, run } of cases) {
  let watchdog;
  try {
    await Promise.race([run(), new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('test still unresolved after controlled clock/cancel')), 1500);
    })]);
    console.log(`PASS ${name}`);
  }
  catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  finally { clearTimeout(watchdog); }
}
console.log(`frontend loading recovery: ${cases.length - failed}/${cases.length} PASS; ${failed} FAIL`);
if (failed) process.exitCode = 1;

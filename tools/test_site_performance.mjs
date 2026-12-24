import assert from 'node:assert/strict';
import { createSiteAnalytics } from '../site/assets/app/site-analytics.js';
import { createSitePerformance, performanceContext } from '../site/assets/app/site-performance.js';
import {
  performanceBucket, performanceRowFor, validPerformanceEvent, validPerformanceMetric, validStoredPerformance, withPerformanceLine,
  PERF_BUCKETS, PERF_PREFIX, PERF_NAMES, PERF_ROW_LIMIT, PERF2_NAMES, PERF2_PREFIX, PERF2_ROW_LIMIT, PERF_SAMPLE_PERCENT,
} from '../site/assets/performance-contract.js';
import { parseSiteMetrics } from '../site/assets/site-metrics-contract.js';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { onRequestGet, onRequestPost } from '../functions/api/site-metrics.js';
import { onRequest as report } from '../functions/api/site-metrics/report.js';
import { readPerformanceReport, readSiteMetricsReport, writeSiteMetrics } from '../functions/_site_metrics.js';

const origin = 'https://metrics.example.test';
const event = { name: 'perf1_site_full', detail: 'pl.s.c.14' };
const business = { name: 'copy_success', detail: 'text' };
const payload = (...events) => ({ v: 1, events });
const parse = (...events) => parseSiteMetrics(payload(...events), { performance: true });
assert.equal(parseSiteMetrics(payload(event)), null);
assert.deepEqual(parse(business, event), [business, event]);
for (const extra of [
  { duration: 987 }, { detail: 'pl.s.c.14.12' }, { detail: 'pl.s.c.01' }, { detail: 'pl.s.c.28' },
  { detail: 'pl.s.c.14\n' }, { detail: 'pl.s.c.-1' }, { detail: 'query' }, { detail: 'pl.s.id.3' },
  { name: 'perf1_term' }, { name: 'perf1_long_task', detail: 'pl.s.c.12' },
  { name: 'perf1_scroll_p95', detail: 'pl.s.c.failed' }, { name: 'perf1_site_first', detail: 'pl.s.c.timeout' },
]) assert.equal(parse(business, { ...event, ...extra }), null);
assert.equal(parse(...Array(9).fill(event)), null);
assert.equal(parse(...Array(8).fill(event), ...Array(8).fill(business)).length, 16);
assert.equal(performanceBucket(-1), null);
assert.equal(performanceBucket(Infinity), null);
for (const [i, v] of PERF_BUCKETS.entries()) {
  assert.equal(performanceBucket(v), String(i));
  assert.equal(performanceBucket(v + 0.01), String(i + 1));
}
const bins = [...PERF_BUCKETS.keys(), PERF_BUCKETS.length, 'timeout', 'failed'];
const validBins = PERF_NAMES.reduce((n, key) => n + bins.filter(b => validPerformanceMetric(PERF_PREFIX + key, 'wu.u.u.' + b)).length, 0);
assert.ok(PERF_ROW_LIMIT >= validBins * 6 * 3 * 3, 'a single day always fits');

// v2：浏览器只报时区类别，接口换成线路后入库
const sent = { name: 'perf2_boot_image', detail: 'pl.s.n.c.17' };
assert.deepEqual(parse(business, event, sent), [business, event, sent], '已经打开的旧页面和新页面都收');
for (const extra of [
  { detail: 'pl.s.n.17' }, { detail: 'pl.s.n.d.17' }, { detail: 'pl.s.n.v.17' }, { detail: 'pr.s.n.c.17' }, { detail: 'pl.s.n.CN.17' },
  { detail: 'pl.s.n.c.28' }, { detail: 'pl.s.n.c.17\n' }, { detail: 'pl.s.n.c.Asia/Shanghai' }, { name: 'perf2_term' }, { name: 'perf1_detail_image', detail: 'pl.s.n.17' },
  { name: 'perf2_boot_full', detail: 'pl.s.n.c.left' }, { name: 'perf2_site_first', detail: 'pl.s.n.c.left' }, { name: 'perf1_boot_ready', detail: 'pl.s.n.left' },
]) assert.equal(parse(business, { ...sent, ...extra }), null, JSON.stringify(extra));
for (const key of ['boot_ready', 'boot_image', 'switch_ready', 'switch_image', 'fav_ready', 'detail_image']) {
  assert.ok(validPerformanceEvent(PERF2_PREFIX + key, 'wu.u.u.u.left'));
}
for (const [country, zone, line] of [
  ['CN', 'c', 'd'], ['CN', 'o', 'd'], ['CN', 'u', 'd'], ['HK', 'c', 'v'], ['JP', 'c', 'v'], ['US', 'o', 'a'], ['HK', 'o', 'a'], ['TW', 'o', 'a'],
  ['US', 'u', 'u'], ['XX', 'c', 'u'], ['T1', 'c', 'u'], [undefined, 'c', 'u'], ['', 'o', 'u'],
]) {
  const saved = withPerformanceLine({ name: sent.name, detail: `pl.s.n.${zone}.17` }, country);
  assert.equal(saved.detail, `pl.s.n.${line}.17`, `${country} ${zone}`);
  assert.ok(validStoredPerformance(saved.name, saved.detail));
}
assert.deepEqual(withPerformanceLine(event, 'CN'), event);
assert.equal(validStoredPerformance(sent.name, sent.detail), false, '时区类别不直接入库');
assert.deepEqual(performanceRowFor(1, 'perf2_boot_image', 'pl.s.n.d.17'), ['perf1_boot_image', 'pl.s.n.17']);
assert.equal(performanceRowFor(1, 'perf2_boot_image', 'pl.s.n.d.left'), null);
assert.equal(performanceRowFor(1, 'perf2_detail_image', 'pl.s.n.d.17'), null);
assert.deepEqual(performanceRowFor(2, 'perf1_boot_image', 'pr.s.n.17'), ['perf2_boot_image', 'pu.s.n.u.17']);
assert.deepEqual(performanceRowFor(2, 'perf1_boot_image', 'wl.s.n.timeout'), ['perf2_boot_image', 'wl.s.n.u.timeout']);
const bins2 = PERF2_NAMES.reduce((n, key) => n + [...bins, 'left'].filter(b => validStoredPerformance(PERF2_PREFIX + key, 'wu.u.u.u.' + b)).length, 0);
assert.ok(PERF2_ROW_LIMIT >= bins2 * 4 * 3 * 3 * 4 + validBins * 6 * 3 * 3, 'a single mixed day always fits');

function clock() {
  let now = 100, sequence = 0;
  const timeouts = new Map(), listeners = new Map(), samples = [], requests = [];
  const on = (type, handler) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(handler); };
  const off = (type, handler) => listeners.get(type)?.delete(handler);
  const fire = (type, data = {}) => { for (const fn of listeners.get(type) || []) fn(data); };
  const grid = { inert: false, classList: { contains: () => false }, querySelector: () => grid };
  const img = { complete: true, naturalWidth: 12, getBoundingClientRect: () => ({ top: 10, bottom: 20, width: 10, height: 10 }) };
  const doc = {
    visibilityState: 'visible', documentElement: grid, addEventListener: on, removeEventListener: off,
    querySelector: id => id === '#masonry' ? grid : id.endsWith('.card-img') ? img : null,
    querySelectorAll: () => [img],
  };
  let observe = null;
  const host = {
    document: doc, innerWidth: 390, innerHeight: 845,
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'Asia/Shanghai' }) }) },
    navigator: { deviceMemory: 4, hardwareConcurrency: 8, connection: { downlink: 1 } },
    performance: { now: () => now, getEntriesByType: () => [{ name: origin + '/assets/dist/main-ffff1234.js', decodedBodySize: 10, transferSize: 0 }] },
    addEventListener: on, removeEventListener: off,
    PerformanceObserver: class {
      static supportedEntryTypes = ['longtask'];
      constructor(fn) { observe = fn; }
      observe() {}
      disconnect() { observe = null; }
    },
    Date: { now: () => now }, location: { origin, protocol: 'https:' }, AbortController,
    setTimeout(fn, ms) { timeouts.set(++sequence, { fn, at: now + ms }); return sequence; },
    clearTimeout: key => timeouts.delete(key),
    requestAnimationFrame: fn => host.setTimeout(fn, 16), cancelAnimationFrame: key => timeouts.delete(key),
    async fetch(url, opts) {
      requests.push({ url, ...opts });
      return Response.json({ enabled: true, performance: 1, accepted: true });
    },
  };
  for (const prop of ['localStorage', 'sessionStorage', 'crypto']) {
    Object.defineProperty(host, prop, { get() { assert.fail('no ' + prop); } });
  }
  function tick(ms) {
    const until = now + ms;
    for (;;) {
      const [key, next] = [...timeouts].sort((a, b) => a[1].at - b[1].at)[0] || [];
      if (!next || next.at > until) break;
      timeouts.delete(key);
      now = next.at;
      next.fn();
    }
    now = until;
  }
  const monitor = createSitePerformance({ host, allowed: () => true, record(name, detail) { samples.push([name.slice(6), detail.slice(9)]); } });
  return { host, monitor, samples, tick, fire, grid, img, requests, listeners, timeouts,
    tasks: entries => observe?.({ getEntries: () => entries }), watched: () => Boolean(observe) };
}
{
  const f = clock();
  assert.equal(performanceContext(f.host), 'pl.s.c.c');
  for (const [timeZone, zone] of [['Asia/Urumqi', 'c'], ['Asia/Hong_Kong', 'o'], ['UTC', 'o'], [undefined, 'u']]) {
    f.host.Intl = { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone }) }) };
    assert.equal(performanceContext(f.host), 'pl.s.c.' + zone);
  }
  delete f.host.Intl; f.host.navigator.deviceMemory = 16;
  f.host.navigator = {}; f.host.innerWidth = 900;
  f.host.performance.getEntriesByType = () => [];
  assert.equal(performanceContext(f.host), 'wu.u.u.u');
  const boot = f.monitor.beginView('boot');
  boot('partial'); f.tick(100);
  assert.equal(f.samples.length, 0, 'no capability yet');
  f.grid.inert = true; f.img.complete = false; f.monitor.start(); f.tick(100);
  assert.equal(f.samples.length, 0, 'old book still inert');
  f.grid.inert = false; f.tick(80); f.img.complete = true; f.tick(200);
  boot('full'); f.tick(40); boot('full'); f.tick(100);
  assert.deepEqual(f.samples.map(x => x[0]), ['boot_ready', 'boot_image', 'boot_full', 'head_fill']);
  const old = f.monitor.beginView('switch');
  const current = f.monitor.beginView('switch');
  old('full'); f.tick(30); current('cancel'); f.tick(50);
  f.monitor.beginView('switch')('timeout');
  f.monitor.beginView('fav')('incomplete', false); f.tick(16);
  assert.deepEqual(f.samples.slice(4), [['switch_ready', 'timeout'], ['fav_ready', '1'], ['fav_full', 'failed']]);
  f.monitor.stop(); assert.equal(f.timeouts.size, 0); assert.equal(f.watched(), false);
}
{
  const f = clock(); f.monitor.start(); f.tick(200);
  const result = { scope: 'site', hasResults: true, active: true, valid: true };
  const first = f.monitor.beginSearch(120, false, 'site');
  first({ ...result, pending: true, hasResults: false }); f.tick(16);
  first({ ...result, pending: true }); f.tick(16);
  first({ ...result, pending: true }); f.tick(16); f.tick(900);
  first(result); f.tick(16);
  assert.deepEqual(f.samples, [['site_first', performanceBucket(212)], ['site_full', performanceBucket(1144)]]);
  const stale = f.monitor.beginSearch(0);
  f.monitor.beginSearch()({ ...result, scope: 'codex', hasResults: false });
  stale(result); f.tick(16);
  f.monitor.beginSearch()({ ...result, scope: 'favorites', degraded: true }); f.tick(16);
  f.monitor.beginSearch(undefined, true)({ ...result, active: false }); f.tick(16);
  f.monitor.beginSearch(0, false, 'codex'); f.tick(121000);
  assert.deepEqual(f.samples.slice(2), [['codex_full', '1'], ['favorites_first', '1'], ['favorites_full', 'failed'],
    ['search_clear', '1'], ['peak_30s', '0'], ['codex_full', 'timeout']]);
}
{
  const f = clock(); f.monitor.start();
  f.tasks([500, 501, 700].map(duration => ({ startTime: 90, duration })));
  f.fire('click', { timeStamp: 40, isTrusted: false });
  f.fire('keydown', { timeStamp: 40, isTrusted: true });
  f.fire('keydown', { timeStamp: 41, isTrusted: true });
  for (let i = 0; i < 15; i++) { f.fire('scroll'); f.tick(16); }
  f.tick(31000);
  assert.deepEqual(f.samples, [['long_task', '13'], ['long_task', '13'], ['input_wait', '5'], ['scroll_p95', '1'], ['peak_30s', '13']]);
  const view = f.monitor.beginView('switch'); f.host.document.visibilityState = 'hidden'; f.fire('visibilitychange');
  f.tick(1000); f.host.document.visibilityState = 'visible'; f.fire('visibilitychange'); view('full');
  f.tasks([{ startTime: 100, duration: 700 }]); f.tick(120001);
  assert.deepEqual(f.samples.slice(5), [['switch_ready', 'left']], '切走只记一次没等到，回来不再补记');
}
{
  // 没等到就走：列表前、第一张图前各算一种，都看到了就不算；主动换书也不算
  const run = steps => { const f = clock(); f.monitor.start(); steps(f); f.fire('pagehide'); f.host.document.visibilityState = 'hidden'; f.fire('visibilitychange'); return f.samples; };
  assert.deepEqual(run(f => f.monitor.beginView('boot')), [['boot_ready', 'left']]);
  assert.deepEqual(run(f => { f.img.complete = false; f.monitor.beginView('boot')('full'); f.tick(40); }).slice(-1), [['boot_image', 'left']]);
  assert.deepEqual(run(f => { f.monitor.beginView('boot')('partial'); f.tick(40); }).map(x => x[1]).includes('left'), false);
  assert.deepEqual(run(f => { f.monitor.beginView('switch'); f.monitor.beginView('switch')('cancel'); }), []);
  assert.deepEqual(run(() => {}), []);
}
{
  // 看大图：换上、取不到、翻走、超时、五秒内不重复记
  const f = clock(); f.monitor.start();
  const first = f.monitor.beginDetail(); f.tick(900); first('ready'); first('ready');
  assert.equal(f.monitor.beginDetail(), undefined, '五秒内翻的图不记');
  f.tick(5000); f.monitor.beginDetail()('failed');
  f.tick(5000); const gone = f.monitor.beginDetail(); f.tick(100); f.monitor.beginDetail(); gone('ready');
  f.tick(5000); f.monitor.beginDetail(); f.tick(121000);
  f.monitor.beginDetail(); f.host.document.visibilityState = 'hidden'; f.fire('visibilitychange');
  assert.deepEqual(f.samples.filter(x => x[0] === 'detail_image'), [['detail_image', performanceBucket(900)],
    ['detail_image', 'failed'], ['detail_image', 'left'], ['detail_image', 'timeout'], ['detail_image', 'left']]);
  f.monitor.stop(); assert.equal(f.timeouts.size, 0);
}
{
  const f = clock();
  delete f.host.PerformanceObserver;
  f.monitor.start(); f.tick(31000);
  assert.deepEqual(f.samples, [], 'no fabricated zero when the observer is missing');
  f.monitor.stop();
  const g = clock(); g.monitor.start(); g.fire('pagehide'); g.tick(31000);
  assert.deepEqual(g.samples, [], 'no peak from a partial foreground interval');
}

for (const mode of ['not-selected', 'gpc', 'off', 'random-failed', 'selected']) {
  const f = clock();
  if (mode === 'gpc') f.host.navigator.globalPrivacyControl = true;
  if (mode === 'off') f.host.fetch = async () => Response.json({ enabled: true });
  const analytics = createSiteAnalytics({ enabled: true, host: f.host, sample() {
    if (mode === 'random-failed') throw new Error('unsupported');
    return mode === 'not-selected' ? PERF_SAMPLE_PERCENT / 100 : 0;
  } });
  const startup = analytics.start();
  analytics.beginView('boot')?.('full');
  await startup;
  assert.equal(f.watched(), mode === 'selected');
  assert.equal(analytics.canReport(), mode !== 'gpc');
  if (mode === 'gpc') assert.equal(f.requests.length, 0);
  if (mode === 'selected') {
    f.tick(16);
    f.tasks(Array(50).fill({ duration: 512, startTime: 0 }));
    for (let i = 0; i < 12; i++) analytics.record(business.name, business.detail);
    await analytics.flush(); await analytics.flush(); await analytics.flush();
    const batches = f.requests.slice(1).map(r => {
      assert.equal(r.url, origin + '/api/site-metrics');
      assert.equal(r.referrerPolicy, 'no-referrer'); assert.equal(r.credentials, 'omit');
      assert.ok(r.body.length < 2048);
      const events = JSON.parse(r.body).events; assert.deepEqual(parse(...events), events);
      return events;
    });
    assert.deepEqual(batches.map(b => b.length), [16, 8, 4]);
    assert.deepEqual(batches[0].slice(0, 12), Array(12).fill(business));
    f.host.navigator.doNotTrack = '1'; f.fire('scroll'); await analytics.flush();
    assert.equal(f.watched(), false);
  }
  analytics.stop();
}
{
  const f = clock();
  const analytics = createSiteAnalytics({ enabled: true, host: f.host, sample: () => 0 });
  await analytics.start();
  const normal = f.host.fetch;
  f.host.fetch = async () => new Response(null, {status:429});
  analytics.beginView('switch')('full');
  f.tick(16);
  await analytics.flush();
  assert.equal(f.watched(),false,'a rejected performance-only batch stops performance observations');
  assert.equal(analytics.canReport(),true);
  f.host.fetch = normal;
  analytics.record(business.name,business.detail);
  await analytics.flush();
  assert.deepEqual(JSON.parse(f.requests.at(-1).body).events,[business]);
  analytics.stop();
}
{
  const f = clock();
  const analytics = createSiteAnalytics({ enabled:true,host:f.host,sample:()=>0 });
  await analytics.start(() => true);
  for(let i=0; i<24; i++) { f.fire('scroll'); f.tick(16); }
  f.tick(240);
  await analytics.flush();
  assert.deepEqual(JSON.parse(f.requests.at(-1).body).events,[{name:'perf2_compact_p95',detail:'pl.s.c.c.1'}]);
  analytics.stop();
}
{
  // 关页面时「没等到」那一批要能送出去，平时的请求不变
  const f = clock();
  const analytics = createSiteAnalytics({ enabled: true, host: f.host, sample: () => 0 });
  await analytics.start();
  analytics.record(business.name, business.detail); await analytics.flush();
  assert.equal(f.requests.at(-1).keepalive, false);
  analytics.beginView('switch'); f.host.document.visibilityState = 'hidden'; f.fire('visibilitychange');
  assert.equal(f.requests.at(-1).keepalive, true);
  assert.deepEqual(JSON.parse(f.requests.at(-1).body).events, [{ name: 'perf2_switch_ready', detail: 'pl.s.c.c.left' }]);
  analytics.stop();
}
const db = new SqliteD1(await readMigrations('0005_site_metrics.sql'));
const env = {
  COMMUNITY_DB: db, SITE_METRICS_ENABLED: 'true', SITE_PERFORMANCE_ENABLED: 'true',
  SITE_METRICS_READ_TOKEN: 'a'.repeat(43), SITE_METRICS_READ_TOKEN_EXPIRES_AT: '2027-01-01T00:00:00Z',
};
const off = { ...env, SITE_PERFORMANCE_ENABLED: 'false' };
const post = (events, ctx = env, headers = {}, country) => {
  const request = new Request(origin + '/api/site-metrics',
    { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload(...events)) });
  if (country) Object.defineProperty(request, 'cf', { value: { country } });
  return onRequestPost({ env: ctx, request });
};
const read = (headers = {}, ctx = env) => report({ env: ctx, request: new Request(origin + '/api/site-metrics/report',
  { headers: { authorization: 'Bearer ' + env.SITE_METRICS_READ_TOKEN, 'x-atlas-report': 'performance-v1', ...headers } }) });
const savedNow = Date.now;
try {
  const now = Date.parse('2026-12-24T06:00:00Z'); Date.now = () => now;
  const get = async env => (await onRequestGet({ env, request: new Request(origin + '/api/site-metrics') })).json();
  assert.deepEqual(await get(off), { enabled: true });
  assert.deepEqual(await get(env), { enabled: true, performance: 1 });
  assert.equal((await (await post([event], off)).json()).accepted, false);
  assert.equal((await (await post([event], env, { 'sec-gpc': '1' })).json()).enabled, false);
  assert.equal((await post([{ ...event, detail: 'private' }])).status, 400);
  assert.equal(db.rows('SELECT * FROM site_metric_counts').length, 0);
  assert.equal((await post([event, event])).status, 200);
  assert.equal((await readSiteMetricsReport(env, now)).startedDay, null);
  await post([business, event], off);
  await post([business, event]);
  const product = await readSiteMetricsReport(env, now);
  assert.deepEqual(product.totals, { copy_success: 2 });
  assert.equal(product.daily.length, 1);
  assert.equal((await read({ authorization: 'Bearer ' + 'b'.repeat(43) })).status, 401);
  for (const before of ['2026-12-25', '2026-11-31', '2025-01-01', 'bad']) {
    assert.equal((await read({ 'x-atlas-before': before })).status, 400);
  }
  assert.equal((await read({ 'x-atlas-report': 'other' })).status, 400);
  assert.equal((await (await read({}, off)).json()).enabled, false);
  const response = await read(); const recent = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(recent.start, '2026-12-18');
  assert.deepEqual(recent.rows, [['2026-12-24', event.name, event.detail, 3]]);
  await writeSiteMetrics(env, [event], now - 7 * 86400000);
  const previous = await (await read({ 'x-atlas-before': recent.start })).json();
  assert.equal(previous.end, '2026-12-17');
  assert.deepEqual(previous.rows, [['2026-12-17', event.name, event.detail, 1]]);
  db.sqlite.exec("INSERT INTO site_metric_counts VALUES ('2026-12-24','perf1_site_full','invalid',1)");
  assert.equal((await readPerformanceReport(env, now)).unavailable, true, 'corrupt aggregate never escapes');
  {
    // 同一天里旧页面和三种线路混着来。旧接口折回旧格式，新接口分开，都不含国家和时区
    const ctx = { ...env, COMMUNITY_DB: new SqliteD1(await readMigrations('0005_site_metrics.sql')) };
    const old = { name: 'perf1_boot_image', detail: 'pr.s.n.17' };
    const away = { ...sent, detail: 'pl.s.n.o.17' }, left = { ...sent, detail: 'pl.s.n.c.left' }, big = { name: 'perf2_detail_image', detail: 'pl.s.n.c.19' };
    await post([old, { ...old, detail: 'pl.s.n.17' }], ctx, {}, 'CN');
    await post([sent, sent, left, big, business], ctx, {}, 'CN');
    await post([sent, away], ctx, {}, 'JP');
    await post([sent], ctx);
    const stored = JSON.stringify(ctx.COMMUNITY_DB.rows('SELECT name, detail FROM site_metric_counts'));
    assert.doesNotMatch(stored, /CN|JP|Asia|\.c\.|\.o\./);
    const v1 = await (await read({}, ctx)).json(), v2 = await (await read({ 'x-atlas-report': 'performance-v2' }, ctx)).json();
    assert.equal(v1.version, 1); assert.equal(v2.version, 2); assert.equal(v2.samplePercent, 20);
    assert.deepEqual(Object.keys(v1).sort(), Object.keys(v2).sort());
    assert.deepEqual(v1.rows, [['2026-12-24', 'perf1_boot_image', 'pl.s.n.17', 6], ['2026-12-24', 'perf1_boot_image', 'pr.s.n.17', 1]]);
    assert.ok(v1.rows.every(([, name, detail]) => validPerformanceMetric(name, detail)));
    assert.deepEqual(v2.rows.map(row => row.slice(1)), [
      ['perf2_boot_image', 'pl.s.n.a.17', 1], ['perf2_boot_image', 'pl.s.n.d.17', 2], ['perf2_boot_image', 'pl.s.n.d.left', 1],
      ['perf2_boot_image', 'pl.s.n.u.17', 2], ['perf2_boot_image', 'pl.s.n.v.17', 1], ['perf2_boot_image', 'pu.s.n.u.17', 1], ['perf2_detail_image', 'pl.s.n.d.19', 1]]);
    assert.deepEqual((await readSiteMetricsReport(ctx, now)).totals, { copy_success: 1 }, '产品统计不混进耗时');
  }
  const busy = { ...env, COMMUNITY_DB: new SqliteD1(await readMigrations('0005_site_metrics.sql')) };
  busy.COMMUNITY_DB.sqlite.prepare('INSERT INTO site_metric_rate VALUES (?, ?, ?)').run(now, 178, now + 120000);
  assert.equal((await post([event], busy)).status, 200);
  for (let i = 0; i < 3; i++) assert.equal((await post([event], busy)).status, 429);
  assert.equal(busy.COMMUNITY_DB.rows('SELECT request_count FROM site_metric_rate')[0].request_count, 180);
  for (let i = 0; i < 60; i++) assert.equal((await post([business], busy)).status, 200);
  assert.equal((await post([business], busy)).status, 429);
  assert.deepEqual((await readSiteMetricsReport(busy, now)).totals, { copy_success:60 });
  assert.deepEqual((await readPerformanceReport(busy,now)).rows, [['2026-12-24', event.name, event.detail, 1]]);
} finally { Date.now = savedNow; }
console.log('PASS performance telemetry: private buckets, foreground timings, cancellation, quotas, independent switches and isolated SQLite reports');

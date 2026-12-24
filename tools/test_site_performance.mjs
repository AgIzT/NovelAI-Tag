import assert from 'node:assert/strict';
import { createSiteAnalytics } from '../site/assets/app/site-analytics.js';
import { createSitePerformance, performanceContext } from '../site/assets/app/site-performance.js';
import { performanceBucket, validPerformanceMetric, PERF_BUCKETS, PERF_PREFIX, PERF_NAMES, PERF_ROW_LIMIT } from '../site/assets/performance-contract.js';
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
  const monitor = createSitePerformance({ host, allowed: () => true, record(name, detail) { samples.push([name.slice(6), detail.slice(7)]); } });
  return { host, monitor, samples, tick, fire, grid, img, requests, listeners, timeouts,
    tasks: entries => observe?.({ getEntries: () => entries }), watched: () => Boolean(observe) };
}
{
  const f = clock();
  assert.equal(performanceContext(f.host), 'pl.s.c');
  f.host.navigator = {}; f.host.innerWidth = 900;
  f.host.performance.getEntriesByType = () => [];
  assert.equal(performanceContext(f.host), 'wu.u.u');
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
  assert.equal(f.samples.length, 5);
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
    return mode === 'not-selected' ? 0.1 : 0;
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
  assert.deepEqual(JSON.parse(f.requests.at(-1).body).events,[{name:'perf1_compact_p95',detail:'pl.s.c.1'}]);
  analytics.stop();
}
const db = new SqliteD1(await readMigrations('0005_site_metrics.sql'));
const env = {
  COMMUNITY_DB: db, SITE_METRICS_ENABLED: 'true', SITE_PERFORMANCE_ENABLED: 'true',
  SITE_METRICS_READ_TOKEN: 'a'.repeat(43), SITE_METRICS_READ_TOKEN_EXPIRES_AT: '2027-01-01T00:00:00Z',
};
const off = { ...env, SITE_PERFORMANCE_ENABLED: 'false' };
const post = (events, ctx = env, headers = {}) => onRequestPost({ env: ctx, request: new Request(origin + '/api/site-metrics',
  { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload(...events)) }) });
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

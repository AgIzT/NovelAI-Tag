import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requireSiteMetricsRead } from '../functions/_site_metrics_read.js';
import { onRequest } from '../functions/api/site-metrics/report.js';
import { onRequestGet as adminGet } from '../functions/api/admin/site-metrics.js';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { cleanSiteMetrics } from './site-metrics-maintenance/worker.js';
import { onRequestGet, onRequestPost } from '../functions/api/site-metrics.js';

const now = Date.parse('2026-10-12T12:00:00Z');
const originalNow = Date.now;
try {
  // HTTP handlers and retention fixtures must share a clock. Wall time would
  // discard the cutoff row, and eventually expire the synthetic read token.
  Date.now = () => now;

  const token = 'a'.repeat(43);
  const env = { SITE_METRICS_ENABLED: 'true', SITE_METRICS_READ_TOKEN: token, SITE_METRICS_READ_TOKEN_EXPIRES_AT: '2027-04-12T00:00:00Z', ADMIN_TOKEN: 'separate-admin-test' };
  const request = (suffix = '', method = 'GET', bearer = token) => new Request(`https://metrics.example.test/api/site-metrics/report${suffix}`, { method, headers: { authorization: `Bearer ${bearer}` } });
  assert.equal(await requireSiteMetricsRead({ env, request: request() }, Date.parse('2026-10-12')), null);
  assert.equal((await requireSiteMetricsRead({ env, request: request('', 'GET', 'b'.repeat(43)) })).status, 401);
  assert.equal((await requireSiteMetricsRead({ env, request: request() }, Date.parse('2027-04-12'))).status, 401);
  assert.equal((await requireSiteMetricsRead({ env: {}, request: request() })).status, 503);
  assert.equal((await adminGet({ env, request: request() })).status, 401, 'read token cannot authenticate administrator routes');
  assert.equal((await onRequest({ env, request: request('', 'POST') })).status, 405);
  assert.equal((await onRequest({ env, request: request('?token=not-accepted') })).status, 400);
  const sql = await readMigrations('0005_site_metrics.sql');
  const db = new SqliteD1(sql + 'CREATE TABLE unrelated_community (id TEXT); INSERT INTO unrelated_community VALUES (\'keep\');');
  const cutoff = '2026-07-15';
  db.sqlite.prepare('INSERT INTO site_metric_counts VALUES (?, ?, ?, ?)').run('2026-07-14', 'copy_success', 'text', 5);
  db.sqlite.prepare('INSERT INTO site_metric_counts VALUES (?, ?, ?, ?)').run(cutoff, 'copy_success', 'text', 2);
  db.sqlite.prepare('INSERT INTO site_metric_rate VALUES (?, ?, ?)').run(1, 1, now);
  db.sqlite.prepare('INSERT INTO site_metric_rate VALUES (?, ?, ?)').run(2, 1, now + 1);
  const cleanup = await cleanSiteMetrics({ METRICS_DB: db }, now);
  assert.equal(cleanup.cutoff, cutoff);
  assert.deepEqual(db.rows('SELECT day FROM site_metric_counts'), [{ day: cutoff }]);
  assert.deepEqual(db.rows('SELECT window_start FROM site_metric_rate'), [{ window_start: 2 }]);
  assert.deepEqual(db.rows('SELECT * FROM unrelated_community'), [{ id: 'keep' }]);
  assert.equal(db.rows('SELECT started_day FROM site_metric_meta')[0].started_day, null);
  assert.equal((await onRequest({ env: { ...env, COMMUNITY_DB: db }, request: request() })).status, 200);
  const body = await (await onRequest({ env: { ...env, COMMUNITY_DB: db }, request: request() })).json();
  assert.equal(body.enabled, true);
  assert.equal(body.startedDay, null);
  assert.equal(body.searchHitRate, null);
  assert.equal(body.totals.copy_success, 2);
  assert.equal(body.capturedAtUtc, '2026-10-12T12:00:00.000Z');
  assert.deepEqual(Object.keys(body).sort(), ['capturedAtUtc','daily','enabled','retentionDays','searchHitRate','startedDay','totals']);
  const ctx = { env: { ...env, COMMUNITY_DB: db } };
  const endpoint = 'https://metrics.example.test/api/site-metrics';
  const config = await onRequestGet({ ...ctx, request: new Request(endpoint) });
  const version = config.headers.get('x-atlas-diagnostics');
  assert.match(version, /^\d{4}\.\d\d\.\d\d-[a-f0-9]{4}$/);
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.equal(version, JSON.parse(read('../site/assets/dist.json')).version);
  // Node 和新版 Wrangler 都能通过，Pages 的 Functions 构建器仍会在 with 处报语法错误。
  assert.ok(!/from\s*['"][^'"]+\.json['"]\s*with\s*\{/.test(read('../functions/_site_metrics.js')),
    'Pages Wrangler 3 不支持 JSON import 属性');
  const send = (...details) => onRequestPost({ ...ctx, request: new Request(endpoint, {
    method: 'POST', headers: { origin: new URL(endpoint).origin, 'content-type': 'application/json' },
    body: JSON.stringify({ v: 1, events: details.map(detail => ({ name: 'diag1', detail })) }),
  }) });
  const report = (day, key = token) => {
    const req = request('', 'GET', key);
    req.headers.set('x-atlas-report', 'diagnostics-v1');
    if (day) req.headers.set('x-atlas-day', day);
    return onRequest({ ...ctx, request: req });
  };
  assert.equal((await send('first.boot.private')).status, 400);
  assert.equal((await report(null, 'b'.repeat(43))).status, 401);
  assert.equal((await report('2026-02-30')).status, 400);
  assert.equal((await report('2026-10-13')).status, 400);
  assert.equal((await report('2026-07-14')).status, 400);
  assert.equal((await send('page.code', 'first.boot.type', 'search.zh_timeout', 'search.zh_timeout')).status, 200);
  assert.deepEqual((await (await report()).json()).rows, ['first.boot.type', 'page.code', 'search.zh_timeout']
    .map((category, i) => ({ category, count: i === 2 ? 2 : 1, minuteUtc: 720, serverVersion: version })));
  Date.now = () => now + 15 * 60000;
  assert.equal((await send('old.page.code')).status, 200);
  assert.equal((await (await report()).json()).rows.at(-1).minuteUtc, 735);
  Date.now = () => Date.parse('2026-10-12T01:44:59Z');
  assert.equal((await send('page.resource')).status, 200);
  assert.equal((await (await report()).json()).rows[0].minuteUtc, 90, '按 15 分钟段数值排序');
  assert.equal((await (await report('2026-10-11')).json()).rows.length, 0);
  Date.now = () => now;
  const old = await (await onRequest({ ...ctx, request: request() })).json();
  assert.deepEqual(old.daily, body.daily, 'legacy daily consumers receive no diagnostic rows');
  assert.deepEqual(old.totals, body.totals);
  await cleanSiteMetrics({ METRICS_DB: db }, now);
  assert.deepEqual(db.rows('SELECT * FROM unrelated_community'), [{ id: 'keep' }]);
  await assert.rejects(cleanSiteMetrics({ METRICS_DB: { batch: async () => [{ success: false }], prepare: () => ({ bind: () => ({}) }) } }), /transaction failed/);
  const expiry = Date.parse(env.SITE_METRICS_READ_TOKEN_EXPIRES_AT);
  Date.now = () => expiry - 1;
  assert.equal((await onRequest({ env: { ...env, COMMUNITY_DB: db }, request: request() })).status, 200);
  Date.now = () => expiry;
  assert.equal((await onRequest({ env: { ...env, COMMUNITY_DB: db }, request: request() })).status, 401);
} finally {
  Date.now = originalNow;
}
console.log('PASS metrics read-only authorization, expiry, no administrator privileges, report schema, retention boundaries and unrelated-table preservation');

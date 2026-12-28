import { enabledFlag } from './_engagements.js';
import bundle from '../site/assets/dist.json' with { type: 'json' };
import { parseSiteMetrics, validSiteMetric } from '../site/assets/site-metrics-contract.js';
import {
  PERF_PAGE_DAYS, PERF_ROW_LIMIT, PERF2_ROW_LIMIT, PERF_SAMPLE_PERCENT,
  performanceRowFor, validPerformanceEvent, validStoredPerformance, withPerformanceLine,
} from '../site/assets/performance-contract.js';

export const SITE_METRIC_BODY_BYTES = 2048;
export const SITE_METRIC_BUILD = bundle.version;
export const SITE_METRIC_RETENTION_DAYS = 90;
export const SITE_METRIC_GLOBAL_REQUEST_LIMIT = 240;
// 纯性能包不能用掉最后 60 个写入名额。越限的第一次还要占一格作为拒绝标记。
const PERFORMANCE_ONLY_LIMIT = SITE_METRIC_GLOBAL_REQUEST_LIMIT - 60 - 1;
export const SITE_METRICS_CACHE_TTL_S = 60;
const AVAILABILITY_CACHE_MS = SITE_METRICS_CACHE_TTL_S * 1000;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const availabilityCache = new WeakMap();

export function sitePerformanceEnabled(env) {
  return enabledFlag(env?.SITE_PERFORMANCE_ENABLED) && Boolean(siteMetricBinding(env));
}

export function siteMetricPrivacyBlocked(request) {
  return request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1';
}

export function siteMetricBinding(env) {
  return enabledFlag(env?.SITE_METRICS_ENABLED) && env?.COMMUNITY_DB
    && typeof env.COMMUNITY_DB.prepare === 'function' && typeof env.COMMUNITY_DB.batch === 'function'
    ? env.COMMUNITY_DB : null;
}

export async function siteMetricsAvailable(env, now = Date.now()) {
  const db = siteMetricBinding(env);
  if (!db) return false;
  const cached = availabilityCache.get(db);
  if (cached && now >= cached.at && now - cached.at < AVAILABILITY_CACHE_MS) return true;
  try {
    const results = await db.batch([
      db.prepare('SELECT schema_version FROM site_metric_meta WHERE singleton = 1'),
      db.prepare('SELECT day, name, detail, event_count FROM site_metric_counts LIMIT 0'),
      db.prepare('SELECT window_start, request_count, expires_at FROM site_metric_rate LIMIT 0'),
    ]);
    const ok = results.every(result => result.success !== false)
      && results[0].results?.[0]?.schema_version === 1;
    if (ok) availabilityCache.set(db, { at: now });
    return ok;
  } catch { return false; }
}

export async function readSiteMetricBody(request, parse = parseSiteMetrics) {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > SITE_METRIC_BODY_BYTES)) {
    return { status: 413 };
  }
  if (!request.body) return { status: 400 };
  const reader = request.body.getReader();
  let bytes = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > SITE_METRIC_BODY_BYTES) {
        await reader.cancel();
        return { status: 413 };
      }
      chunks.push(value);
    }
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
    const events = parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(joined)));
    return events ? { events } : { status: 400 };
  } catch { return { status: 400 }; }
  finally { reader.releaseLock(); }
}

export function siteMetricCutoff(now) {
  return new Date(Math.floor(now / DAY_MS) * DAY_MS - (SITE_METRIC_RETENTION_DAYS - 1) * DAY_MS)
    .toISOString().slice(0, 10);
}

// 专用只读凭据取最近一周，可按 UTC 日期向前翻页。只传非空的固定桶。
// version 2 带线路；version 1 是旧格式，把各线路加总、去掉新增的内容，还没升级的读取方不用改。
export async function readPerformanceReport(env, now = Date.now(), before = null, version = 1) {
  const base = { kind: 'performance', version, enabled: false };
  const db = siteMetricBinding(env);
  if (!enabledFlag(env?.SITE_PERFORMANCE_ENABLED) || !enabledFlag(env?.SITE_METRICS_ENABLED)) return base;
  if (!db) return { ...base, unavailable: true };
  if (!await siteMetricsAvailable(env, now)) return { ...base, unavailable: true };
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const cutoff = siteMetricCutoff(now);
  const today = iso(now);
  if (before !== null && (!/^\d{4}-\d\d-\d\d$/.test(before) || !Number.isFinite(Date.parse(before))
    || iso(Date.parse(before)) !== before || before <= cutoff || before > today)) {
    return { error: 'Invalid report window' };
  }
  const end = before === null ? today : iso(Date.parse(before) - DAY_MS);
  let start = iso(Math.max(Date.parse(cutoff), Date.parse(end) - (PERF_PAGE_DAYS - 1) * DAY_MS));
  try {
    const { results, success } = await db.prepare(`SELECT day, name, detail, event_count FROM site_metric_counts
      WHERE day BETWEEN ? AND ? AND name GLOB 'perf[12]_*' ORDER BY day DESC LIMIT ?`)
      .bind(start, end, PERF2_ROW_LIMIT + 1).all();
    if (success === false || !Array.isArray(results)
      || results.some(row => !validStoredPerformance(row.name, row.detail)
        || !Number.isSafeInteger(row.event_count) || row.event_count <= 0)) throw new Error('Invalid aggregate');
    const days = new Map();
    for (const { day, name, detail, event_count: count } of results) {
      if (!days.has(day)) days.set(day, new Map());
      const key = performanceRowFor(version, name, detail)?.join('|');
      if (key) days.get(day).set(key, (days.get(day).get(key) || 0) + count);
    }
    // 单页过大时只交付完整日期，不能截掉某一天的尾巴造成分位数偏低。
    const cut = results.length > PERF2_ROW_LIMIT ? results[PERF2_ROW_LIMIT].day : '';
    const limit = version === 1 ? PERF_ROW_LIMIT : PERF2_ROW_LIMIT;
    const rows = [];
    for (const [day, values] of days) {
      if (day === cut || rows.length + values.size > limit) {
        if (day >= end) throw new Error('Oversized day');
        start = iso(Date.parse(day) + DAY_MS);
        break;
      }
      for (const [key, count] of values) rows.push([day, ...key.split('|'), count]);
    }
    const order = row => row.slice(0, 3).join('|');
    return { ...base, enabled: true, start, end, cutoff, samplePercent: PERF_SAMPLE_PERCENT,
      rows: rows.sort((a, b) => (order(a) < order(b) ? -1 : 1)) };
  } catch {
    return { ...base, unavailable: true };
  }
}

// country 只用来判断线路，不入库。
export async function writeSiteMetrics(env, events, now = Date.now(), country = '') {
  const db = siteMetricBinding(env);
  if (!db) return { enabled: false };
  const day = new Date(now).toISOString().slice(0, 10);
  const windowStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const grouped = new Map();
  let product = false;
  for (let event of events) {
    if (validSiteMetric(event.name, event.detail)) product = true;
    else if (!sitePerformanceEnabled(env) || !validPerformanceEvent(event.name, event.detail)) continue;
    else event = withPerformanceLine(event, country);
    // 只接受协议中固定的类别。版本和 15 分钟段从服务端取，不能由请求决定维度。
    if (event.name === 'diag1') {
      const slot = Math.floor(now % DAY_MS / 900000);
      event = { ...event, detail: `${slot}|${SITE_METRIC_BUILD}|${event.detail}` };
    }
    const key = `${event.name}:${event.detail}`;
    const item = grouped.get(key) || { ...event, count: 0 };
    item.count += 1;
    grouped.set(key, item);
  }
  if (!grouped.size) return { enabled: true, skipped: true };
  const requestLimit = product ? SITE_METRIC_GLOBAL_REQUEST_LIMIT : PERFORMANCE_ONLY_LIMIT;
  // D1 batch is transactional: the global quota and all counts settle together.
  const statements = [
    db.prepare('DELETE FROM site_metric_rate WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM site_metric_counts WHERE day < ?').bind(siteMetricCutoff(now)),
    db.prepare(`INSERT INTO site_metric_rate (window_start, request_count, expires_at)
      VALUES (?, 1, ?) ON CONFLICT (window_start) DO UPDATE SET
      request_count = site_metric_rate.request_count + 1
      WHERE site_metric_rate.request_count <= ?`)
      .bind(windowStart, windowStart + 2 * MINUTE_MS, requestLimit),
    db.prepare('SELECT request_count FROM site_metric_rate WHERE window_start = ?').bind(windowStart),
  ];
  if (product) statements.push(
    db.prepare(`UPDATE site_metric_meta SET started_day = COALESCE(started_day, ?)
      WHERE singleton = 1 AND schema_version = 1 AND
      (SELECT request_count FROM site_metric_rate WHERE window_start = ?) <= ?`)
      .bind(day, windowStart, SITE_METRIC_GLOBAL_REQUEST_LIMIT),
  );
  for (const { name, detail, count } of grouped.values()) {
    statements.push(db.prepare(`INSERT INTO site_metric_counts (day, name, detail, event_count)
      SELECT ?, ?, ?, ? WHERE
      (SELECT request_count FROM site_metric_rate WHERE window_start = ?) <= ?
      ON CONFLICT (day, name, detail) DO UPDATE SET
      event_count = site_metric_counts.event_count + excluded.event_count`)
      .bind(day, name, detail, count, windowStart, requestLimit));
  }
  try {
    const results = await db.batch(statements);
    if (results.some(result => result.success === false)) {
      availabilityCache.delete(db);
      return { enabled: false };
    }
    const limited = Number(results[3].results?.[0]?.request_count) > requestLimit;
    return { enabled: true, limited, retryAfter: Math.ceil((windowStart + MINUTE_MS - now) / 1000) };
  } catch {
    availabilityCache.delete(db);
    return { enabled: false };
  }
}

// 与旧产品报表隔离。每次只读一个 UTC 日，沿用现有报表鉴权、保留窗口和清理任务。
export async function readDiagnostics(env, now, day) {
  const today = new Date(now).toISOString().slice(0, 10);
  day ??= today;
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))
    || new Date(day).toISOString().slice(0, 10) !== day || day < siteMetricCutoff(now) || day > today) {
    return { error: 'Invalid report day' };
  }
  const db = siteMetricBinding(env);
  if (!db || !await siteMetricsAvailable(env, now)) return { enabled: false };
  try {
    const { results, success } = await db.prepare(`SELECT detail, event_count FROM site_metric_counts
      WHERE day = ? AND name = 'diag1' ORDER BY CAST(detail AS INTEGER), detail`).bind(day).all();
    if (success === false) throw new Error('Diagnostic report unavailable');
    const rows = results.map(({ detail, event_count: count }) => {
      const [slot, serverVersion, category] = detail.split('|');
      return { minuteUtc: Number(slot) * 15, serverVersion, category, count };
    });
    return { enabled: true, version: 1, day, rows };
  } catch { return { enabled: false, unavailable: true }; }
}

export async function readSiteMetricsReport(env, now = Date.now()) {
  const db = siteMetricBinding(env);
  if (!db || !await siteMetricsAvailable(env)) return { enabled: false };
  try {
    const results = await db.batch([
      db.prepare('SELECT started_day FROM site_metric_meta WHERE singleton = 1'),
      db.prepare(`SELECT day, name, detail, event_count FROM site_metric_counts
        WHERE day >= ? AND name <> 'diag1' AND name NOT GLOB 'perf[0-9]_*' ORDER BY day, name, detail`).bind(siteMetricCutoff(now)),
    ]);
    if (results.some(result => result.success === false)) return { enabled: false };
    const daily = results[1].results || [];
    const totals = {};
    for (const row of daily) totals[row.name] = (totals[row.name] || 0) + row.event_count;
    const searches = (totals.search_success || 0) + (totals.search_empty || 0);
    return {
      enabled: true, startedDay: results[0].results?.[0]?.started_day || null,
      retentionDays: SITE_METRIC_RETENTION_DAYS, totals, daily,
      searchHitRate: searches ? (totals.search_success || 0) / searches : null,
    };
  } catch { return { enabled: false }; }
}

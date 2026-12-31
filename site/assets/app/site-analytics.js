import { MAX_SITE_METRIC_EVENTS, validSiteMetric } from '../site-metrics-contract.js';
import { PERF_MAX_PER_BATCH, PERF_SAMPLE_PERCENT } from '../performance-contract.js';
import { createSitePerformance } from './site-performance.js';

export const SITE_ANALYTICS_ENABLED = true;

const MINUTE_MS = 60_000;
const QUEUE_LIMIT = 48;
const EVENT_LIMIT = 60;
const REQUEST_LIMIT = 6;
const FLUSH_MS = 15_000;
const TIMEOUT_MS = 3_000;

function privacyBlocked(host) {
  try {
    const nav = host.navigator;
    const dnt = nav?.doNotTrack ?? host.doNotTrack;
    return nav?.globalPrivacyControl === true || dnt === '1' || dnt === 'yes'
      || host.doNotTrack === '1' || host.doNotTrack === 'yes';
  } catch { return true; }
}

// The factory is injectable for offline tests. No storage or identity exists.
export function createSiteAnalytics({ enabled = false, host = globalThis, sample = Math.random } = {}) {
  let ready = false;
  let stopped = false;
  let started = false;
  let queue = [];
  let monitor = null;
  let perfQueue = [];
  let perfTimes = [];
  let timer = null;
  let controller = null;
  let sending = false;
  let eventTimes = [];
  let requestTimes = [];
  const listeners = [];
  let endpoint = '';
  let searchObservation = null;
  let searchTimer = null;
  let diagnostics = false;
  let loaded = false;
  const seen = new Set();

  function cancelSearch() {
    monitor?.cancelSearch();
    const pending = searchTimer;
    searchTimer = null;
    searchObservation = null;
    try { if (pending !== null) host.clearTimeout(pending); }
    catch { /* Cancellation must not interrupt navigation. */ }
  }

  function stop() {
    stopped = true;
    ready = false;
    queue = [];
    stopPerformance();
    if (timer !== null) host.clearTimeout(timer);
    timer = null;
    cancelSearch();
    controller?.abort();
    for (const [target, type, handler, capture] of listeners.splice(0)) {
      target.removeEventListener(type, handler, capture);
    }
  }

  function allowed() {
    if (!enabled || stopped) return false;
    if (privacyBlocked(host)) { stop(); return false; }
    return true;
  }

  function listen(target, type, handler, capture = false) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, handler, capture);
    listeners.push([target, type, handler, capture]);
  }

  async function request(options) {
    controller = new host.AbortController();
    const current = controller;
    const timeout = host.setTimeout(() => current.abort(), TIMEOUT_MS);
    try {
      const response = await host.fetch(endpoint, {
        ...options, credentials: 'omit', referrerPolicy: 'no-referrer',
        cache: 'no-store', signal: current.signal,
      });
      if (!response.ok) return { ok: false };
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
        throw new Error('Unexpected metrics response');
      }
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 256) { await reader.cancel(); throw new Error('Metrics response too large'); }
          chunks.push(new TextDecoder().decode(value));
        }
        return { ok: true, data: JSON.parse(chunks.join('')), version: response.headers.get('x-atlas-diagnostics'),
          cards: response.headers.get('x-atlas-cards') };
      } finally { reader.releaseLock(); }
    } finally {
      host.clearTimeout(timeout);
      if (controller === current) controller = null;
    }
  }

  function schedule() {
    if (timer !== null || (!queue.length && !perfQueue.length) || !ready || stopped) return;
    timer = host.setTimeout(() => {
      timer = null;
      void flush();
    }, FLUSH_MS);
  }

  function stopPerformance() {
    monitor?.stop();
    monitor = null;
    perfQueue = [];
  }

  function recordPerformance(name, detail) {
    if (!ready || !allowed() || !monitor || perfQueue.length >= 16) return;
    const now = host.Date.now();
    perfTimes = perfTimes.filter(time => time > now - MINUTE_MS);
    if (perfTimes.length >= 24) return;
    perfTimes.push(now);
    perfQueue.push({ name, detail });
    schedule();
  }

  function record(name, detail) {
    try {
      if (!allowed() || !ready || !validSiteMetric(name, detail)) return;
      if (name === 'diag1') {
        if (diagnostics === false) return;
        detail = diagnostics + detail;
      }
      const now = host.Date.now();
      eventTimes = eventTimes.filter(time => time > now - MINUTE_MS);
      if (eventTimes.length >= EVENT_LIMIT || queue.length >= QUEUE_LIMIT) return;
      eventTimes.push(now);
      queue.push({ name, detail });
      schedule();
    } catch { /* Metrics must never break a product action. */ }
  }

  // 仅本页的固定分类，既不保留异常对象，也不读取错误文本或资源地址。
  // 原报表每类每页最多一次；新报表另记受影响页面、异常类型首次和首次重复。
  function pageError(detail, family) {
    const page = detail === 'resource' ? 'page.resource' : 'page.code';
    if (!seen.has(page)) {
      seen.add(page);
      record('diag1', page);
    }
    if (!seen.has('category:' + detail)) {
      seen.add('category:' + detail);
      record('frontend_error', detail);
    }
    if (seen.has('repeat:' + family)) return;
    const repeat = seen.has(family);
    seen.add(repeat ? 'repeat:' + family : family);
    const stage = searchObservation?.running ? 'search' : loaded ? 'view' : 'boot';
    record('diag1', (repeat ? 'repeat.' : 'first.') + stage + '.' + family);
  }

  function beginSearch(startedAt, clear = false, scope) {
    try {
      cancelSearch();
      if (!allowed() || !ready) return () => {};
      const observation = { running: true };
      searchObservation = observation;
      const measure = monitor?.beginSearch(startedAt, clear, scope);
      return (result = {}) => {
        try {
          if (searchObservation !== observation) return;
          if (!allowed()) return;
          // 结果落定后即恢复浏览阶段。清空和失败也会结束等待，不依赖成功计数的防抖定时器。
          observation.running = result.pending && !clear;
          measure?.(result);
          if (!observation.counted && !result.pending && result.scope === 'site' && (result.failed || result.degraded)) {
            observation.counted = true;
            record('diag1', result.hasResults ? 'search.partial' : 'search.uncertain');
          }
          if (result.pending || result.failed || clear) {
            if (searchTimer !== null) host.clearTimeout(searchTimer);
            searchTimer = null;
            return;
          }
          const { active, valid, hasResults, scope } = result;
          if (!active || !valid || !allowed() || !validSiteMetric('search_success', scope)) {
            cancelSearch();
            return;
          }
          if (searchTimer !== null) host.clearTimeout(searchTimer);
          searchTimer = host.setTimeout(() => {
            searchTimer = null;
            if (searchObservation !== observation) return;
            searchObservation = null;
            record(hasResults ? 'search_success' : 'search_empty', scope);
          }, 800);
        } catch { if (searchObservation === observation) cancelSearch(); }
      };
    } catch { return () => {}; }
  }

  async function flush() {
    let onlyPerformance = false;
    try {
      if (!allowed() || !ready || sending || (!queue.length && !perfQueue.length)) return;
      if (timer !== null) host.clearTimeout(timer);
      timer = null;
      const now = host.Date.now();
      requestTimes = requestTimes.filter(time => time > now - MINUTE_MS);
      if (requestTimes.length >= REQUEST_LIMIT) { queue = []; perfQueue = []; return; }
      if (!queue.length && requestTimes.length >= REQUEST_LIMIT - 2) { perfQueue = []; return; }
      requestTimes.push(now);
      const events = queue.splice(0, MAX_SITE_METRIC_EVENTS);
      onlyPerformance = !events.length;
      events.push(...perfQueue.splice(0, Math.min(PERF_MAX_PER_BATCH, MAX_SITE_METRIC_EVENTS - events.length)));
      sending = true;
      const response = await request({
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, events }),
        // 关页面时普通请求会被浏览器取消，「没等到就走」这一批要送得出去。
        keepalive: events.some(event => event.detail.endsWith('.left')),
      });
      // No replay/retry IDs: failed batches are dropped, never resent.
      if (!response.ok && onlyPerformance) stopPerformance();
      else if (!response.ok || response.data.enabled !== true) stop();
      else if (response.data.accepted === false) stopPerformance();
    } catch { if (onlyPerformance) stopPerformance(); else stop(); }
    finally { sending = false; if (!stopped) schedule(); }
  }

  async function start(isCompact) {
    try {
      if (started || !allowed()) return;
      // 独立本地版也通过 HTTP 浏览，但没有站点统计接口。不要发出探测或排队等待。
      if (host.document?.body?.classList?.contains('local-edition') || !/^https?:$/.test(host.location?.protocol || '')) return;
      started = true;
      endpoint = new URL('/api/site-metrics', host.location.origin).href;
      // 采样只按本次文档掷一次。配置返回前只留起点，不注册观察器或发送。
      try {
        if (host.performance?.now && host.requestAnimationFrame && sample() * 100 < PERF_SAMPLE_PERCENT) {
          monitor = createSitePerformance({ host, record: recordPerformance, allowed, isCompact });
        }
      } catch { /* 浏览器或抽样异常不影响产品计数。 */ }
      listen(host.document, 'codex:loaded', () => { loaded = true; });
      const response = await request({ method: 'GET' });
      if (!allowed() || !response.ok || response.data.enabled !== true) { stop(); return; }
      ready = true;
      if (response.version) diagnostics = response.version === host.document?.querySelector?.('meta[name="site-version"]')?.content ? '' : 'old.';
      if (response.data.performance === 1) monitor?.start();
      else stopPerformance();
      listen(host, 'error', event => {
        // Read no resource URL, filename, stack or message.
        try {
          if (event.target && event.target !== host) return pageError('resource', 'resource');
          const name = event.error?.name;
          const family = name === 'TypeError' ? 'type' : name === 'ReferenceError' ? 'reference'
            : name === 'RangeError' ? 'range' : name === 'SyntaxError' ? 'syntax' : name ? 'other' : 'unknown';
          pageError(family === 'syntax' ? 'syntax' : 'runtime', family);
        } catch { /* A hostile error getter must not recurse through this listener. */ }
      }, true);
      listen(host, 'unhandledrejection', () => pageError('promise', 'promise'));
      listen(host.document, 'visibilitychange', () => {
        if (host.document.visibilityState === 'hidden') void flush();
      });
      return response.cards;
    } catch { stop(); }
  }

  // 深链可能先于开关响应打开详情。允许短暂排队，发送前必须确认服务已启用。
  function canReport(pending = false) { return started && (ready || pending) && allowed(); }
  const beginView = kind => monitor?.beginView(kind);
  const beginDetail = () => monitor?.beginDetail();
  return { start, record, beginSearch, cancelSearch, beginView, beginDetail, flush, stop, canReport };
}

const siteAnalytics = createSiteAnalytics({ enabled: SITE_ANALYTICS_ENABLED });
export function setupSiteAnalytics(isCompact, bindCards) {
  void siteAnalytics.start(isCompact).then(bindCards).catch(() => {});
}
export function canReportWorkStats(pending) { return siteAnalytics.canReport(pending); }
export function recordSiteEvent(name, detail) { siteAnalytics.record(name, detail); }
export function beginSiteSearchObservation(at, clear, scope) { return siteAnalytics.beginSearch(at, clear, scope); }
export function beginSiteViewTiming(kind) { return siteAnalytics.beginView(kind); }
export function beginSiteDetailTiming() { return siteAnalytics.beginDetail(); }
export function cancelSiteSearchObservation() { siteAnalytics.cancelSearch(); }

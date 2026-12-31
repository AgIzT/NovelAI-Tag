import { CARD_BATCH_LIMIT, validCardKey } from '../card-metrics-contract.js';
import { isV2Release } from '../data-release.js';

export function createCardQueue(allowed, host = globalThis) {
  const pending = new Map();
  const inFlight = new Set();
  let stopped = false, release, actions = 0, timer = null, times = [];

  function empty() {
    if (timer !== null) host.clearTimeout(timer);
    timer = null;
    pending.clear();
    actions = 0;
  }

  function clear() {
    empty();
    for (const controller of inFlight) controller.abort();
  }

  async function send(body) {
    const controller = new host.AbortController();
    inFlight.add(controller);
    const timeout = host.setTimeout(() => controller.abort(), 6000);
    try {
      const result = await host.fetch('/api/card-metrics', {
        method: 'POST', body, headers: { 'content-type': 'application/json' },
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        cache: 'no-store', keepalive: true, signal: controller.signal,
      });
      if (result.status !== 204) stopped = true;
    } catch {
      // 不重放可能已经记入的批次。撤回偏好再开启时可以从新动作开始。
      if (allowed()) stopped = true;
    } finally {
      host.clearTimeout(timeout);
      inFlight.delete(controller);
      if (stopped) empty();
    }
  }

  function flush() {
    try {
      if (!actions || stopped || !allowed()) return;
      const now = host.Date.now();
      times = times.filter(t => now - t < 60000);
      if (times.length >= 6) return;
      // 排序后发送，服务端只需要每张卡的两个总数。
      const a = [...pending.keys()].sort().map(key => pending.get(key));
      const body = JSON.stringify({ v: 1, r: release, a });
      if (body.length > 2048) return;
      times.push(now);
      void send(body).catch(() => { stopped = true; });
    } catch { stopped = true; }
    finally { empty(); }
  }

  function add([r, book, entry], star) {
    try {
      if (stopped || !allowed()) { clear(); return; }
      if (!isV2Release(r) || !validCardKey(book, entry)) return;
      if (release !== r) { empty(); release = r; }
      const key = book + '/' + entry;
      if (!pending.has(key)) pending.set(key, [book, entry, 0, 0]);
      pending.get(key)[star ? 3 : 2]++;
      if (++actions >= CARD_BATCH_LIMIT || host.document.visibilityState === 'hidden') flush();
      else if (timer === null) timer = host.setTimeout(flush, 15000);
    } catch { empty(); }
  }

  host.document.addEventListener('visibilitychange', () => {
    if (host.document.visibilityState === 'hidden') flush();
  });
  host.addEventListener('pagehide', flush);
  return { add, clear, flush };
}

import * as analytics from '../app/site-analytics.js';

// 独立于全站日汇总。只在内存暂存，掉线、限流或关页发送失败均不重试。
export function initWorkStats(host = window, allowed = analytics.canReportWorkStats) {
  if (!allowed) return; // 旧标签页的统计模块尚未更新。
  const doc = host.document;
  let current = '', timer = null;
  let events = [], requests = [];

  function flush() {
    if (timer !== null) host.clearTimeout(timer);
    timer = null;
    const batch = events;
    events = [];
    try {
      if (!batch.length || !allowed()) return;
      const now = Date.now();
      requests = requests.filter(time => time > now - 60000);
      if (requests.length >= 6) return;
      requests.push(now);
      void host.fetch('/api/community-work-stats', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch),
      }).catch(() => {});
    } catch { /* 不影响浏览和复制。 */ }
  }

  function record(id, kind) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{8,40}$/i.test(id) || !allowed(true)) return;
    events.push({ id, kind });
    if (events.length === 16) flush();
    else if (timer === null) timer = host.setTimeout(flush, 10000);
  }

  doc.addEventListener('lightbox:rendered', ({ detail }) => {
    const id = detail?.entry?.communityId || '';
    if (current === id) return; // 套图翻页和重绘都沿用本次查看。
    current = id;
    if (id) record(id, 'view');
  });
  doc.addEventListener('community:clear-detail', () => { current = ''; });
  doc.addEventListener('community:prompt-copied', event => record(event.detail, 'copy'));
  doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') flush(); });
  host.addEventListener('pagehide', flush);
}

/* 本地只保留当前操作的起点和固定分类。交给统计队列前，时间一律换成区间。
   与业务状态隔离，不接收词条、搜索文本、法典编号或错误对象。 */
import { PERF2_PREFIX, performanceBucket, validPerformanceEvent } from '../performance-contract.js';

const CHINA_ZONES = ['Asia/Shanghai', 'Asia/Urumqi', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin', 'Asia/Kashgar', 'PRC'];
const DETAIL_GAP_MS = 5000;
const nowOf = host => host.performance.now();
const safe = fn => (...args) => { try { return fn(...args); } catch { /* 统计失败不打断界面 */ } };

export function performanceContext(host) {
  let device = 'wu', network = 'u', cache = 'u', zone = 'u';
  try {
    const screen = host.innerWidth <= 768 ? 'p' : 'w';
    const memory = host.navigator.deviceMemory;
    const cores = host.navigator.hardwareConcurrency;
    // 只保留粗分组。
    const low = memory > 0 && memory <= 4 || cores > 0 && cores <= 4;
    device = screen + (low ? 'l' : 'u');
  } catch {}
  try {
    const c = host.navigator.connection;
    if (c?.saveData || ['slow-2g', '2g', '3g'].includes(c?.effectiveType)
      || c?.downlink > 0 && c.downlink <= 2) network = 's';
    else if (c?.effectiveType === '4g' || c?.downlink > 2) network = 'n';
  } catch {}
  try {
    // 仅表示入口脚本是否命中缓存，不能据此判断整本数据是否命中。
    const main = host.performance.getEntriesByType('resource').find(e =>
      /\/assets\/(?:app|dist\/main-[a-z0-9]+)\.js(?:\?|$)/.test(e.name) && e.decodedBodySize > 0);
    if (main) cache = main.transferSize === 0 ? 'c' : main.transferSize > 0 ? 'n' : 'u';
  } catch {}
  try {
    // 只报是不是中国大陆的时区，用来分开直连、走节点和海外访客。具体时区不离开浏览器。
    const name = host.Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (name) zone = CHINA_ZONES.includes(name) ? 'c' : 'o';
  } catch {}
  return [device, network, cache, zone].join('.');
}

export function createSitePerformance({ host, record, allowed, isCompact = () => false }) {
  const doc = host.document;
  const now = () => nowOf(host);
  const listeners = [];
  let active = false;
  let closed = false;
  let view = null;
  let search = null;
  let detail = null;
  let lastDetail = -Infinity;
  let context;
  let observer;
  let peak = 0;
  let peakTimer;
  let visibleFrom = 0;
  let scrollFrame = null;
  let scrollAt = 0;
  let lastFrame = 0;
  let lastInput = -Infinity;
  let lastScroll = -Infinity;
  let compact = false;
  const frames = [];
  const foreground = () => !closed && doc.visibilityState !== 'hidden' && allowed();
  const enabled = () => active && foreground();

  // leaving：页面正要切走或关掉，这时已不算前台，但还要记下没等到的那一次。
  const emit = safe((key, duration, leaving = false) => {
    if (leaving ? !active || closed || !allowed() : !enabled()) return;
    const bin = typeof duration === 'string' ? duration : performanceBucket(duration);
    if (bin === null) return;
    const name = PERF2_PREFIX + key;
    const group = context + '.' + bin;
    if (validPerformanceEvent(name, group)) record(name, group);
  });

  function cancel(job) {
    if (!job) return;
    host.clearTimeout(job.timeout);
    host.clearTimeout(job.next);
    if (job.frame != null) host.cancelAnimationFrame(job.frame);
    job.canceled = true;
  }

  function finish(job, status) {
    if (!job || job.canceled) return;
    if (status) emit(job.target, status);
    cancel(job);
  }

  // 列表或第一张图还没出来就切走、关掉。主动换别的书或改词不算。
  function leave() {
    if (view && !view.canceled && !(view.ready && view.image)) emit(view.kind + (view.ready ? '_image' : '_ready'), 'left', true);
    endDetail('left', true);
  }

  /* 看大图：从点开或翻到这张算起，到原图换上。翻走、关掉也记一次 left。
     隔 5 秒才再记，快速翻图不会挤掉别的记录。 */
  function endDetail(result, leaving = false) {
    if (!detail) return;
    const { start, timeout } = detail;
    detail = null;
    host.clearTimeout(timeout);
    emit('detail_image', result === 'ready' ? now() - start : result, leaving);
  }

  function beginDetail() {
    endDetail('left');
    const start = now();
    if (!enabled() || start - lastDetail < DETAIL_GAP_MS) return;
    lastDetail = start;
    const job = detail = { start, timeout: host.setTimeout(safe(() => endDetail('timeout')), 120000) };
    return safe(result => { if (detail === job) endDetail(result); });
  }

  function gridReady(hasRows) {
    const grid = doc.querySelector('#masonry');
    if (!grid || grid.inert || grid.classList.contains('is-filtering') || doc.querySelector('#skeletonGrid')?.hidden === false) return false;
    if (doc.documentElement.classList.contains('intro-arm')
      && !doc.querySelector('#introStage')?.classList.contains('is-opening')) return false;
    return !hasRows || Boolean(grid.querySelector('.card:not(.card-retiring)'));
  }

  function imageReady() {
    for (const img of doc.querySelectorAll('#masonry .card:not(.card-retiring) .card-img.is-loaded')) {
      if (!img.complete || !img.naturalWidth) continue;
      const rect = img.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= host.innerHeight || !rect.width || !rect.height) continue;
      if (img.checkVisibility && !img.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      return true;
    }
    return false;
  }

  // 只在收到渲染通知后检查下一帧。动画尚未交互或图片未到达时降低检查频率。
  function schedule(job) {
    if (!active || job.canceled || job.frame != null || job.next != null) return;
    job.frame = host.requestAnimationFrame(safe(() => {
      job.frame = null;
      if (!enabled() || job.canceled) return;
      if (job.check()) return;
      const interval = job.ready ? (now() - job.readyAt > 1500 ? 500 : 120) : 60;
      job.next = host.setTimeout(safe(() => { job.next = null; schedule(job); }), interval);
    }));
  }

  function arm(job) {
    if (!active || !job || job.canceled) return;
    job.timeout = host.setTimeout(safe(() => finish(job, 'timeout')), Math.max(0, 120000 - (now() - job.start)));
    if (job.rendered) schedule(job);
  }

  function beginView(kind) {
    cancel(view);
    view = null;
    if (!['boot', 'switch', 'fav'].includes(kind) || !foreground()) return;
    const start = kind === 'boot' ? 0 : now();
    const job = { kind, start, target: kind + '_ready', ready: false, image: kind === 'fav' };
    view = job;
    job.check = () => {
      if (!gridReady(job.hasRows)) return false;
      const t = now();
      if (!job.ready) {
        emit(kind + '_ready', t - start);
        job.ready = true;
        job.readyAt = t;
        job.target = kind + '_full';
      }
      if (job.full && !job.complete) {
        emit(kind + '_full', job.failed ? 'failed' : t - start);
        if (!job.failed && job.partialAt != null && kind !== 'fav') emit('head_fill', t - job.partialAt);
        job.complete = true;
        job.target = kind + '_image';
      }
      if (!job.image && job.hasRows) {
        if (imageReady()) {
          emit(kind + '_image', now() - start);
          job.image = true;
        } else if (t - job.readyAt >= 15000) {
          if (doc.querySelector('#masonry .card:not(.card-retiring) .card-img')) emit(kind + '_image', 'timeout');
          job.image = true;
        }
      }
      if (job.complete && (job.image || !job.hasRows)) cancel(job);
      // 列表首批已能使用，后续由整本接入通知唤醒。
      return job.image || !job.hasRows;
    };
    arm(job);
    return safe((status, hasRows = true) => {
      if (view !== job || job.canceled) return;
      if (status === 'cancel') return cancel(job);
      if (status === 'timeout' || status === 'failed') return finish(job, status);
      if (status !== 'partial' && status !== 'full' && status !== 'incomplete') return;
      job.rendered = true;
      job.hasRows = hasRows;
      job.failed = status === 'incomplete';
      job.full = status !== 'partial';
      if (!job.full) job.partialAt ??= now();
      schedule(job);
    });
  }

  function beginSearch(at, clear, scopeHint) {
    cancel(search);
    search = null;
    if (!enabled()) return;
    // 输入后再到的图片可能属于另一个列表，不继续归属到原书。
    if (view && view.kind !== 'fav') cancel(view);
    const t = now();
    const start = Number.isFinite(at) && at > 0 && at <= t ? at : t;
    const known = ['codex', 'site', 'favorites'].includes(scopeHint);
    const job = { start, target: clear ? 'search_clear' : known ? scopeHint + '_full' : null };
    search = job;
    if (job.target) arm(job);
    job.check = () => {
      if (!gridReady(job.rows)) return false;
      const elapsed = now() - start;
      if (clear) {
        emit('search_clear', job.failed ? 'failed' : elapsed);
        cancel(job);
      } else {
        if (!job.first && job.rows) {
          emit(job.scope + '_first', elapsed);
          job.first = true;
        }
        if (job.full) {
          emit(job.target, job.failed ? 'failed' : elapsed);
          cancel(job);
        }
      }
      return true;
    };
    return safe(({ scope, active: hasQuery, valid, hasResults, pending, failed, degraded }) => {
      if (job.canceled || job !== search) return;
      if (!valid || (!hasQuery && !clear) || !['codex', 'site', 'favorites'].includes(scope)) return cancel(job);
      job.scope = scope;
      job.target = clear ? 'search_clear' : scope + '_full';
      if (failed && !hasResults) return finish(job, 'failed');
      job.full = !pending;
      job.failed = failed || degraded;
      job.rows = hasResults;
      if (job.timeout == null) arm(job);
      job.rendered = true;
      if (hasResults || job.full || clear) schedule(job);
    });
  }

  function listen(target, type, callback, options) {
    const handler = safe(callback);
    target.addEventListener(type, handler, options);
    listeners.push(() => target.removeEventListener(type, handler, options));
  }

  function input(event) {
    const t = now();
    if (!event.isTrusted || event.repeat || t - lastInput < 1500 || !enabled()) return;
    lastInput = t;
    // 输入事件进入 JS 处理前的等待，不把它称作 INP。
    if (event.timeStamp > 0) emit('input_wait', t - event.timeStamp);
  }

  function stopScroll() {
    if (scrollFrame !== null) host.cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
    frames.length = 0;
    lastFrame = 0;
  }

  const onFrame = safe(() => {
    scrollFrame = null;
    if (!enabled()) return stopScroll();
    const t = now();
    if (lastFrame && t > lastFrame) frames.push(t - lastFrame);
    lastFrame = t;
    if (frames.length >= 120 || t - scrollAt > 140) {
      if (frames.length >= 12 && compact === isCompact()) {
        frames.sort((a, b) => a - b);
        emit(compact ? 'compact_p95' : 'scroll_p95', frames[Math.ceil(frames.length * 0.95) - 1]);
        lastScroll = t;
      }
      stopScroll();
    } else scrollFrame = host.requestAnimationFrame(onFrame);
  });

  function watchTasks() {
    if (!host.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) return;
    observer = new host.PerformanceObserver(safe(list => {
      if (!enabled()) return;
      for (const entry of list.getEntries()) {
        if (!Number.isFinite(entry.duration) || entry.startTime < visibleFrom) continue;
        if (entry.startTime <= 30000) peak = Math.max(peak, entry.duration);
        if (entry.duration > 500) emit('long_task', entry.duration);
      }
    }));
    observer.observe({ type: 'longtask', buffered: true });
    // 只对连续可见满 30 秒且支持长任务观测的页面提供分母。零表示未观测到 ≥50ms 的任务。
    if (now() < 30000 && !doc.wasDiscarded && !doc.prerendering) {
      peakTimer = host.setTimeout(safe(() => {
        for (const task of observer.takeRecords?.() || []) {
          if (task.startTime <= 30000 && task.startTime >= visibleFrom) peak = Math.max(peak, task.duration);
          if (task.duration > 500 && task.startTime >= visibleFrom) emit('long_task', task.duration);
        }
        emit('peak_30s', peak);
      }), 30000 - now());
    }
  }

  function interrupt() {
    leave();
    cancel(view);
    cancel(search);
    stopScroll();
    host.clearTimeout(peakTimer);
  }

  function start() {
    if (closed || active || !foreground()) return;
    context = performanceContext(host);
    active = true;
    arm(view);
    listen(doc, 'visibilitychange', () => {
      if (doc.visibilityState === 'hidden') interrupt();
      else visibleFrom = now();
    });
    listen(host, 'pagehide', interrupt);
    listen(doc, 'click', input, true);
    listen(doc, 'keydown', input, true);
    listen(host, 'scroll', () => {
      if (!enabled()) return;
      scrollAt = now();
      if (scrollFrame === null && scrollAt - lastScroll > 3000) {
        compact = isCompact();
        scrollFrame = host.requestAnimationFrame(onFrame);
      }
    }, { passive: true });
    safe(watchTasks)();
  }

  function stop() {
    closed = true;
    host.clearTimeout(detail?.timeout);
    interrupt();
    observer?.disconnect();
    for (const remove of listeners.splice(0)) remove();
  }

  return {
    start: safe(start), stop: safe(stop),
    beginView: safe(beginView), beginSearch: safe(beginSearch), beginDetail: safe(beginDetail),
    cancelSearch: safe(() => cancel(search)),
  };
}

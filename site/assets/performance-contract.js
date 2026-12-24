/* 匿名性能直方图 v1。只允许下列组合，不接收原始时长、任意标签或客户端日期。 */
export const PERF_NAMES = Object.freeze([
  'boot_ready', 'boot_image', 'boot_full', 'head_fill',
  'switch_ready', 'switch_image', 'switch_full',
  'fav_ready', 'fav_full', 'search_clear',
  'site_first', 'site_full', 'codex_first', 'codex_full', 'favorites_first', 'favorites_full',
  'input_wait', 'scroll_p95', 'compact_p95', 'long_task', 'peak_30s',
]);
export const PERF_BUCKETS = Object.freeze([
  0, 16, 24, 33, 50, 65, 80, 100, 150, 200, 300, 400, 500, 750, 1000, 1500,
  2000, 3000, 5000, 8000, 12000, 16000, 20000, 30000, 45000, 60000, 90000,
]);
export const PERF_PREFIX = 'perf1_';
export const PERF_SAMPLE_PERCENT = 10;
export const PERF_PAGE_DAYS = 7;
export const PERF_ROW_LIMIT = 36000; // 至少能容纳单日全部合法组合
export const PERF_MAX_PER_BATCH = 8;

// p/w 为窄屏和宽屏。l/r/u 为设备资源偏低、其他、未知。网络与主脚本缓存也允许未知。
const suffix = /^(?:p|w)[lru]\.[snu]\.[cnu]\.(?:0|[1-9][0-9]?|timeout|failed)$/;
export function validPerformanceMetric(name, detail) {
  if (typeof name !== 'string' || !name.startsWith(PERF_PREFIX)
    || typeof detail !== 'string' || detail.length > 16 || !suffix.test(detail)) return false;
  const key = name.slice(PERF_PREFIX.length);
  if (!PERF_NAMES.includes(key)) return false;
  const bin = detail.slice(7);
  if (bin === 'timeout' || bin === 'failed') {
    return key.endsWith('_ready') || key.endsWith('_full') || key.endsWith('_image') || key === 'search_clear';
  }
  const n = Number(bin);
  return Number.isInteger(n) && n <= PERF_BUCKETS.length
    && (key !== 'long_task' || n > PERF_BUCKETS.indexOf(500));
}

export function performanceBucket(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const i = PERF_BUCKETS.findIndex(upper => ms <= upper);
  return String(i < 0 ? PERF_BUCKETS.length : i);
}

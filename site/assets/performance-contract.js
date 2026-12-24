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
export const PERF_SAMPLE_PERCENT = 20;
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

/* v2 在 v1 的分类后面多一位线路，另多一项「看大图」和一种结局 left（没等到就切走或关掉）。
   浏览器只报时区是不是中国大陆（c 是、o 不是、u 未知）；接口再按请求来自哪个国家换成线路，
   d 国内直连、v 国内用户走节点、a 海外、u 未知。国家和时区本身都不入库。
   已经打开的旧页面仍发 v1，两种都收。 */
export const PERF2_PREFIX = 'perf2_';
export const PERF2_NAMES = Object.freeze([...PERF_NAMES, 'detail_image']);
export const PERF2_ROW_LIMIT = 150000; // 同上，单日全部合法组合（含当天旧页面发的 v1）
const suffix2 = /^([pw][lu]\.[snu]\.[cnu])\.([a-z])\.(0|[1-9][0-9]?|timeout|failed|left)$/;

function valid2(name, detail, lines) {
  if (typeof name !== 'string' || !name.startsWith(PERF2_PREFIX) || typeof detail !== 'string' || detail.length > 16) return false;
  const key = name.slice(PERF2_PREFIX.length);
  const [, group, line, bin] = suffix2.exec(detail) || [];
  if (!group || !lines.includes(line) || !PERF2_NAMES.includes(key)) return false;
  if (bin === 'left') return key.endsWith('_ready') || key.endsWith('_image');
  // 看大图的取值规则和其它「第一张图」一样
  return validPerformanceMetric(PERF_PREFIX + (key === 'detail_image' ? 'boot_image' : key), `${group}.${bin}`);
}
/** 浏览器可以上报的 */
export const validPerformanceEvent = (name, detail) => validPerformanceMetric(name, detail) || valid2(name, detail, 'cou');
/** 库里可以有的 */
export const validStoredPerformance = (name, detail) => validPerformanceMetric(name, detail) || valid2(name, detail, 'dvau');

/** 入库前把时区换成线路。v1 原样返回 */
export function withPerformanceLine({ name, detail }, country) {
  if (!name.startsWith(PERF2_PREFIX)) return { name, detail };
  const zone = detail[7];
  const known = /^[A-Z]{2}$/.test(country || '') && country !== 'XX';
  const line = !known ? 'u' : country === 'CN' ? 'd' : { c: 'v', o: 'a' }[zone] || 'u';
  return { name, detail: detail.slice(0, 7) + line + detail.slice(8) };
}

/** 库里的一行换成某一版报表的写法。这一版没有的内容返回 null */
export function performanceRowFor(version, name, detail) {
  const old = name.startsWith(PERF_PREFIX), key = name.slice(PERF_PREFIX.length);
  if (version === 1) {
    if (old) return [name, detail];
    if (!PERF_NAMES.includes(key) || detail.endsWith('.left')) return null;
    return [PERF_PREFIX + key, detail.slice(0, 7) + detail.slice(9)];
  }
  return old ? [PERF2_PREFIX + key, detail[0] + (detail[1] === 'l' ? 'l' : 'u') + detail.slice(2, 7) + 'u.' + detail.slice(7)] : [name, detail];
}

export function performanceBucket(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const i = PERF_BUCKETS.findIndex(upper => ms <= upper);
  return String(i < 0 ? PERF_BUCKETS.length : i);
}

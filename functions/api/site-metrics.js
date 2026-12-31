import { json } from '../_lib.js';
import { isSameOriginWrite } from '../_engagements.js';
import { cardMode } from '../_card_metrics.js';
import { defaultWorkerCache } from '../_community-hub.js';
import { parseSiteMetrics } from '../../site/assets/site-metrics-contract.js';
import {
  readSiteMetricBody, siteMetricBinding, siteMetricPrivacyBlocked, SITE_METRIC_BUILD,
  siteMetricsAvailable, sitePerformanceEnabled, SITE_METRICS_CACHE_TTL_S, writeSiteMetrics,
} from '../_site_metrics.js';

const SITE_METRICS_ENABLED_CACHE_KEY = 'https://site-metrics-cache.internal/v1/enabled';
const ENABLED_JSON = '{"enabled":true}';

function cleanRequestUrl(request) {
  try { return new URL(request.url).search === ''; } catch { return false; }
}

export async function onRequestGet(context = {}) {
  const { request, env } = context;
  if (!cleanRequestUrl(request) || siteMetricPrivacyBlocked(request) || !siteMetricBinding(env)) {
    return json({ enabled: false });
  }
  const cache = defaultWorkerCache();
  // 旧的能力缓存只代表基础表可用。性能开关每次从当前绑定读取，关停不等缓存过期。
  const cards = cardMode(env, request);
  const enabledResponse = () => json(sitePerformanceEnabled(env) ? { enabled: true, performance: 1 } : { enabled: true },
    200, { 'x-atlas-diagnostics': SITE_METRIC_BUILD, ...(cards && { 'x-atlas-cards': cards }) });
  const cached = cache ? await cache.match(SITE_METRICS_ENABLED_CACHE_KEY).catch(() => null) : null;
  if (cached) {
    return enabledResponse();
  }
  const enabled = await siteMetricsAvailable(env);
  if (!enabled) return json({ enabled: false });
  if (cache) {
    const put = cache.put(SITE_METRICS_ENABLED_CACHE_KEY, new Response(ENABLED_JSON, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': `public, max-age=${SITE_METRICS_CACHE_TTL_S}`,
      },
    })).catch(() => {});
    if (typeof context.waitUntil === 'function') context.waitUntil(put);
    else await put;
  }
  return enabledResponse();
}

export async function onRequestPost({ request, env }) {
  if (!cleanRequestUrl(request) || !isSameOriginWrite(request)
    || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) {
    return json({ enabled: false }, 403);
  }
  if (siteMetricPrivacyBlocked(request) || !await siteMetricsAvailable(env)) return json({ enabled: false });
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')
    || request.headers.has('content-encoding')) return json({ enabled: true, accepted: false }, 415);
  const body = await readSiteMetricBody(request, value => parseSiteMetrics(value, { performance: true }));
  if (!body.events) return json({ enabled: true, accepted: false }, body.status);
  const result = await writeSiteMetrics(env, body.events, Date.now(), request.cf?.country);
  if (!result.enabled) return json({ enabled: false });
  if (result.skipped) return json({ enabled: true, accepted: false });
  if (result.limited) return json({ enabled: true, accepted: false }, 429, { 'retry-after': String(result.retryAfter) });
  return json({ enabled: true, accepted: true });
}

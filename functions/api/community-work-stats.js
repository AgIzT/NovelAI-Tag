import { isSameOriginWrite } from '../_engagements.js';
import { readSiteMetricBody, siteMetricBinding, siteMetricPrivacyBlocked } from '../_site_metrics.js';
import { countWorkEvents, parseWorkEvents } from '../_work-stats.js';

const empty = status => new Response(null, { status, headers: { 'cache-control': 'no-store' } });

export async function onRequestPost({ request, env }) {
  if (!isSameOriginWrite(request) || new URL(request.url).search
    || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) return empty(403);
  if (!siteMetricBinding(env) || siteMetricPrivacyBlocked(request)) return empty(204);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')
    || request.headers.has('content-encoding')) return empty(415);
  const { events, status } = await readSiteMetricBody(request, parseWorkEvents);
  if (!events) return empty(status);
  try {
    await countWorkEvents(env, events);
    return empty(204);
  } catch { return empty(503); }
}

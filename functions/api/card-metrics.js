import { isSameOriginWrite } from '../_engagements.js';
import { siteMetricPrivacyBlocked, readSiteMetricBody } from '../_site_metrics.js';
import { parseCardBatch } from '../../site/assets/card-metrics-contract.js';
import { cardMode, writeCardBatch } from '../_card_metrics.js';

const reply = status => new Response(null, { status, headers: { 'cache-control': 'no-store', allow: 'POST' } });

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return reply(405);
  const now = Date.now();
  const mode = cardMode(env, request);
  if (!mode || siteMetricPrivacyBlocked(request)) return reply(403);
  if (new URL(request.url).search || !isSameOriginWrite(request) || request.headers.has('cookie')
    || request.headers.has('authorization') || request.headers.has('referer')
    || ['same-site', 'cross-site'].includes(request.headers.get('sec-fetch-site'))) return reply(403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')
    || request.headers.has('content-encoding')) return reply(415);
  const body = await readSiteMetricBody(request, parseCardBatch);
  if (!body.events) return reply(body.status);
  try {
    return reply(await writeCardBatch(env, mode, body.events, now));
  } catch {
    // 不输出请求、单卡内容或存储异常。关停这页的单卡计数不影响其它业务。
    return reply(503);
  }
}

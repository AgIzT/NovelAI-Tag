import { json } from '../../_lib.js';
import { requireSiteMetricsRead } from '../../_site_metrics_read.js';
import { readCardDay } from '../../_card_metrics.js';
import { readSiteMetricsReport, readPerformanceReport, readDiagnostics } from '../../_site_metrics.js';

export async function onRequest(context) {
  if (context.request.method !== 'GET') return json({ error: 'Method not allowed' }, 405, { allow: 'GET' });
  if (new URL(context.request.url).search) return json({ error: 'Query parameters are not accepted' }, 400);
  const now = Date.now();
  const denied = await requireSiteMetricsRead(context, now);
  if (denied) return denied;
  const view = context.request.headers.get('x-atlas-report');
  if (view === 'card-daily-v1') {
    const page = await readCardDay(context.env, context.request.headers, now);
    return json({ ...page, capturedAtUtc: new Date(now).toISOString() }, page.error ? 400 : page.available ? 200 : 503);
  }
  if (view === 'diagnostics-v1') {
    const page = await readDiagnostics(context.env, now, context.request.headers.get('x-atlas-day'));
    return json({ ...page, capturedAtUtc: new Date(now).toISOString() }, page.error ? 400 : 200);
  }
  if (view === 'performance-v1' || view === 'performance-v2') {
    const page = await readPerformanceReport(context.env, now, context.request.headers.get('x-atlas-before'), Number(view.at(-1)));
    return json({ ...page, capturedAtUtc: new Date(now).toISOString() }, page.error ? 400 : 200);
  }
  if (view !== null) return json({ error: 'Unknown report' }, 400);
  const report = await readSiteMetricsReport(context.env, now);
  return json({ ...report, capturedAtUtc: new Date(now).toISOString() });
}

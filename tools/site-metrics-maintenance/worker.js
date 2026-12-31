import { firstCardDay } from '../../functions/_card_time.js';

export async function cleanSiteMetrics(env, now = Date.now()) {
  if (!env?.METRICS_DB || typeof env.METRICS_DB.batch !== 'function') throw new Error('Metrics maintenance binding unavailable');
  const cutoff = new Date(Math.floor(now / 86400000) * 86400000 - 89 * 86400000).toISOString().slice(0, 10);
  const results = await env.METRICS_DB.batch([
    env.METRICS_DB.prepare('DELETE FROM site_metric_counts WHERE day < ?').bind(cutoff),
    env.METRICS_DB.prepare('DELETE FROM site_metric_rate WHERE expires_at <= ?').bind(now),
  ]);
  if (results.some(result => result.success === false)) throw new Error('Metrics maintenance transaction failed');
  return { cutoff, changedRows: results.reduce((sum, result) => sum + (result.meta?.changes || 0), 0) };
}

// 一次只处理一小段，避免过期清理长期占住统计库。独立的库之间不共享事务。
export async function cleanCardMetrics(env, now = Date.now()) {
  const db = env.CARD_DB;
  const cutoff = firstCardDay(now);
  const windows = await db.prepare('DELETE FROM card_window WHERE minute < ?').bind(Math.floor(now / 60000) - 1).run();
  if (windows.success === false) throw new Error('Card window cleanup failed');
  let changedRows = 0;
  for (let i = 0; i < 40; i++) {
    const result = await db.prepare(`DELETE FROM card_daily WHERE (day, book, entry) IN
      (SELECT day, book, entry FROM card_daily WHERE day < ? ORDER BY day, book, entry LIMIT 2000)`)
      .bind(cutoff).run();
    if (result.success === false) throw new Error('Card cleanup failed');
    changedRows += result.meta.changes;
    if (result.meta.changes < 2000) return { cutoff, changedRows };
  }
  throw new Error('Card cleanup exceeded budget');
}

export default {
  async scheduled(controller, env) {
    let failed = false;
    try {
      // Use execution time rather than a delayed scheduled time for expiry.
      const result = await cleanSiteMetrics(env);
      console.log(JSON.stringify({ event: 'site_metrics_expiry', scheduledTime: controller.scheduledTime, ...result }));
    } catch {
      console.error(JSON.stringify({ event: 'site_metrics_expiry_failed', scheduledTime: controller.scheduledTime }));
      failed = true;
    }
    if (env.CARD_DB) {
      try {
        const result = await cleanCardMetrics(env);
        console.log(JSON.stringify({ event: 'card_metrics_expiry', scheduledTime: controller.scheduledTime, ...result }));
      } catch {
        console.error(JSON.stringify({ event: 'card_metrics_expiry_failed', scheduledTime: controller.scheduledTime }));
        failed = true;
      }
    }
    if (failed) throw new Error('Metrics expiry failed');
  },
  fetch() { return new Response('Not found', { status: 404 }); },
};

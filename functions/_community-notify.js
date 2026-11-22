import { hasNotificationChannel, sendNotification } from './_notification.js';

const NOTICE_KEY = 'community/notifications/latest.json';
const cooldown = 15 * 60 * 1000;

export async function queueCommunityNotification(env, record) {
  if (!hasNotificationChannel(env)) return;
  const bucket = env.STRINGS_BUCKET;
  try {
    const now = Date.now();
    const current = await bucket.get(NOTICE_KEY);
    if (current && Number((await current.json()).until) > now) return;
    const pending = { until: now + cooldown, status: 'sending' };
    const claim = await bucket.put(NOTICE_KEY, JSON.stringify(pending), {
      onlyIf: current ? { etagMatches: current.etag } : new Headers({ 'if-none-match': '*' }),
    });
    if (!claim) return;
    let result;
    try {
      await sendNotification(env, {
        id: record.id, type: 'community_submission', receivedAt: new Date(now).toISOString(),
        title: '法典图鉴 · 有新的共创投稿',
        desp: '共创广场有新作品等待审核。\n\nhttps://novelai.quicktagcloud.com/review.html',
      });
      result = { ...pending, status: 'sent' };
    } catch {
      result = { ...pending, status: 'failed', until: 0 };
      console.warn(JSON.stringify({ event: 'community_notification_failed', id: record.id }));
    }
    await bucket.put(NOTICE_KEY, JSON.stringify(result), { onlyIf: { etagMatches: claim.etag } });
  } catch {
    console.warn(JSON.stringify({ event: 'community_notification_state_unavailable', id: record.id }));
  }
}

import { hasNotificationChannel, sendNotification } from './_notification.js';
import { moderationDefersNotice } from './_community-moderation.js';

const NOTICE_KEY = 'community/notifications/latest.json';
const cooldown = 15 * 60 * 1000;

const NOTICES = {
  submission: { type: 'community_submission', title: '法典图鉴 · 有新的共创投稿', text: '社区绘集有新作品等待审核。' },
  hold: { type: 'community_moderation_hold', title: '法典图鉴 · 有投稿需要人工审核', text: '机审把一篇共创投稿转给人工，待审列表里排在最前。' },
  appeal: { type: 'community_appeal', title: '法典图鉴 · 有作者请求人工复审', text: '一篇被机审退回的共创投稿，作者请求人工复审，已排到待审列表最前。' },
  amendment: { type: 'community_amendment', title: '法典图鉴 · 有作品修改等待审核', text: '作者修改了已公开作品的标题、话题标签或创作说明，广场仍显示原版。' },
  amendment_hold: { type: 'community_amendment_hold', title: '法典图鉴 · 有作品修改需要人工审核', text: '机审把一份作品修改转给人工，在后台审核页「修改」里。' },
  amendment_appeal: { type: 'community_amendment_appeal', title: '法典图鉴 · 有作者请求人工复审修改', text: '一份被机审退回的作品修改，作者请求人工复审，在后台审核页「修改」里排最前。' },
};

// 作者请求复审每篇只有一次，不走 15 分钟冷却，免得被刚推过的投稿提醒吞掉。
const URGENT = new Set(['appeal', 'amendment_appeal']);

export async function queueCommunityNotification(env, record, kind = 'submission') {
  if (!hasNotificationChannel(env)) return;
  const notice = NOTICES[kind] || NOTICES.submission;
  if (URGENT.has(kind)) {
    try {
      await sendNotification(env, {
        id: record.id, type: notice.type, receivedAt: new Date().toISOString(), title: notice.title,
        desp: `${notice.text}\n\nhttps://novelai.quicktagcloud.com/review.html`,
      });
    } catch {
      console.warn(JSON.stringify({ event: 'community_notification_failed', id: record.id }));
    }
    return;
  }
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
        id: record.id, type: notice.type, receivedAt: new Date(now).toISOString(),
        title: notice.title,
        desp: `${notice.text}\n\nhttps://novelai.quicktagcloud.com/review.html`,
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

// 机审自动降档这类少见的提醒不走 15 分钟冷却，免得被刚推过的投稿通知吞掉。
export async function sendModerationAlert(env, text) {
  if (!hasNotificationChannel(env)) return;
  try {
    await sendNotification(env, {
      id: 'community-moderation', type: 'community_moderation_alert', receivedAt: new Date().toISOString(),
      title: '法典图鉴 · 共创机审已改成只给建议',
      desp: `${text}\n\nhttps://novelai.quicktagcloud.com/review.html`,
    });
  } catch {
    console.warn(JSON.stringify({ event: 'community_moderation_alert_failed' }));
  }
}

// 新投稿或改说明退回待审时调用。机审在自动处理且服务器在线时先不推，等转人工再推。
// 请求过人工复审的稿机审不再看，没有「转人工」那一下，所以照常推。
export async function notifyCommunitySubmission(env, record) {
  try {
    if (!record?.appeal && await moderationDefersNotice(env, Date.now(), record)) return;
  } catch { /* 读不到开关就照旧推 */ }
  await queueCommunityNotification(env, record, 'submission');
}

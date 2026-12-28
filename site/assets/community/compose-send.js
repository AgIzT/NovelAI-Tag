import { uiServiceMessage } from '../app/ui-service-message.js';
import { t as uiText, uiMsg } from '../app/ui-language.js';
// 套图一次成稿，逐张投稿逐篇保存回执。图片续传协议由 upload-client 处理。
import { rememberOwnedRecord } from '../app/local-ownership.js';
import { COMMUNITY_SUBMISSIONS_KEY } from './dialog-shared.js';
import { saveOwnerRecord } from './owner-records.js';
import { titleFor } from './compose-core.js';
import { DAILY_SUBMISSIONS } from './submission-limits.js';
import { uploadedBody, uploadImages } from './upload-client.js';

export function dailyReminder(todays) {
  const last = todays.at(-1);
  if (!last || last.limit !== DAILY_SUBMISSIONS.account || !todays.some(today => today.count === DAILY_SUBMISSIONS.remindAt)) return '';
  return uiMsg('今天已经投了 {0} 篇，谢谢分享！为了防止刷稿，目前每个账号每天最多投 {1} 篇，撤回的也算在内。', last.count, last.limit) +
    (last.remaining ? uiMsg('今天还可以投 {0} 篇。', last.remaining) : uiText('明天 0 点后可以继续投。'));
}

function saveReceipt(first, body, result, deferNotice) {
  const record = { id: result.id, title: body.get('title'), createdAt: Date.now() };
  rememberOwnedRecord(COMMUNITY_SUBMISSIONS_KEY, record);
  if (result.ownerToken) {
    const thumbnail = body.get('nsfw') === '1' || first.nsfw ? '' : first.receiptThumbnail;
    const receipt = { ...record, ownerToken: result.ownerToken, thumbnail };
    first.unlinkedReceipt = result.accountLinked ? null : receipt;
    first.unsavedReceipt = !saveOwnerRecord(receipt, { deferNotice });
  }
  return record;
}

async function sendOne(p, group, common, expectedUserId, index, total, deferNotice) {
  const split = p.mode === 'batch', first = group[0];
  const entry = split ? first : p.shared;
  const choice = split ? first.returnChoice : p.returnChoice;
  const requestKey = split ? first.requestKey : p.groupKey;
  const retryLabel = p.actionLabel || uiText('提交投稿');
  const frozen = split ? first.frozen : p.frozenGroup;
  const beforeSend = () => {
    if ((common.nsfw || frozen?.get('nsfw') === '1') && (!p.zoneOpen || !p.consent)) {
      throw new Error(uiText('NSFW 区设置已变更，请核对分区后重新确认授权'));
    }
  };
  let body = frozen;
  // 未收到明确结果时，保留原表单、账号和请求键，重试跳过传图。
  if (!body) {
    let sending = false;
    try {
      await uploadImages(group, { requestKey, expectedUserId, retryLabel, beforeSend,
        check: today => {
          const left = total - index;
          if (today.remaining >= left) return;
          const canGroup = !p.files.some(image => image.submitted || image.frozen);
          throw new Error(uiMsg('今天还可以投 {0} 篇，这里有 {1} 张。移除几张{2}', today.remaining, left, canGroup ? uiText('，或改成「合为套图」') : uiText('再提交')));
        },
        onProgress: (done, count) => {
          sending = true;
          p.busyNote = split
            ? (total > 1 ? uiMsg('正在提交 {0} / {1}', index + 1, total) : '')
            : (count > 1 ? uiMsg('正在上传 {0} / {1}', done, count) : uiText('正在上传…'));
        },
      });
    } catch (error) {
      if (split && sending) first.error = error.message;
      throw error;
    }
    beforeSend();
    if (!split) p.busyNote = '';
    body = uploadedBody(group, { ...common, title: entry.title || titleFor(first), category: entry.category, requestKey,
      returnSourceIds: choice?.ids });
    body.set('expectedUserId', expectedUserId);
    if (split) first.frozen = body;
    else p.frozenGroup = body;
  }
  try {
    beforeSend();
    const response = await fetch('/api/submit', { method: 'POST', headers: { 'Idempotency-Key': requestKey }, body })
      .catch(() => { throw new Error(uiMsg('网络中断了，点「{0}」重试', retryLabel)); });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.ok && result.id) {
      for (const item of group) { item.submitted = true; item.frozen = null; item.error = ''; }
      if (result.today) p.todays.push(result.today);
      return saveReceipt(first, body, result, deferNotice);
    }
    // 请求结果不明后不能直接改稿。后台明确图没传完时才解锁，接着补传缺失文件。
    const rejected = typeof result.error === 'string' && response.status >= 400 && response.status < 500 &&
      response.status !== 408 && (response.status !== 409 || result.code === 'ACCOUNT_CHANGED');
    if ((!frozen && rejected) || result.code === 'UPLOAD_INCOMPLETE') {
      if (split) first.frozen = null;
      else p.frozenGroup = null;
    }
    if (result.code === 'NSFW_CLOSED') {
      p.zoneOpen = false;
      p.consent = false;
    }
    if (result.code === 'UPLOAD_INCOMPLETE') throw new Error(uiMsg('图片还没传完，点「{0}」继续上传', retryLabel));
    throw new Error(uiServiceMessage(result.error) || uiMsg('提交没成功，点「{0}」重试', retryLabel));
  } catch (error) {
    first.error = error.message || uiText('网络中断，请重试');
    throw error;
  }
}

export async function sendDraft(p, { account, nsfw, onSubmitted, onReturnFeedback, finish }) {
  if (p.busy || p.parsing || !p.files.length) return false;
  const current = p.generation;
  const jobs = p.mode === 'batch' ? p.files.filter(item => !item.submitted).map(item => [item]) : [p.files.slice()];
  // 未确认账号时界面承诺匿名。两步都明确要求游客身份，有会话的浏览器须先核对署名。
  const expectedUserId = account.user?.id || '';
  const common = {
    anonymous: !expectedUserId || p.anonymous, comment: p.comment.trim(), tags: p.tags.trim(),
    consent: p.consent, refEntry: p.context.refEntry, nsfw: nsfw || p.zone === 'nsfw',
  };
  p.groupKey ||= crypto.randomUUID();
  for (const item of p.files) item.error = '';
  p.error = '';
  p.busy = true;
  // 仍逐篇持久化，成功、部分失败或关闭后统一通知角标，避免每篇都重新查全部归属。
  let notifyReceipts;
  const deferNotice = notify => { notifyReceipts = notify; };
  try {
    for (const [index, group] of jobs.entries()) {
      const record = await sendOne(p, group, common, expectedUserId, index, jobs.length, deferNotice);
      const choice = p.mode === 'batch' ? group[0].returnChoice : p.returnChoice;
      if (choice?.shown) onReturnFeedback?.(choice.outcome || 'skip');
      onSubmitted?.(record);
    }
    p.frozenGroup = null;
    if (current === p.generation) finish();
    else {
      // 关闭期间完成也要保留作者回执。重开的表单不能让旧请求切到成功页。
      for (const image of p.files) if (image.submitted) URL.revokeObjectURL(image.url);
      p.files = p.files.filter(image => !image.submitted);
      p.activeIndex = 0;
      p.groupKey = '';
      p.todays = [];
    }
    return true;
  } catch (error) {
    if (current === p.generation) p.error = error.message || uiText('网络错误，点提交可重试');
    return false;
  } finally {
    p.busy = false;
    p.busyNote = '';
    notifyReceipts?.();
  }
}

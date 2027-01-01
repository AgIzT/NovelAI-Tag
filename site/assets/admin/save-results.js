// 两个后台共用。HTTP 成功不足以确认保存；只读回同一条记录，绝不自动重放写请求。
import { FEEDBACK_PROGRESS } from '../app/feedback-progress.js';
import { normalizeCommunityCategory } from '../community/constants.js';

export function unknownResult() {
  return Object.assign(new Error('保存结果未确认，请核对后重试'), { uncertain: true });
}

const clean = value => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
const line = (value, max) => clean(value).replace(/\s+/g, ' ').trim().slice(0, max);
const text = value => clean(value).replace(/\r\n?/g, '\n').trim();
const sameReply = (a, b) => a === text(b);

function matchesFeedback(data, body) {
  const item = data?.item;
  return item?.id === body.id && item.status === FEEDBACK_PROGRESS[body.progressStatus]?.status
    && item.progressStatus === body.progressStatus && sameReply(item.adminReply, body.adminReply)
    && item.publicVisible === body.publicVisible && typeof item.editVersion === 'string' && !!item.editVersion;
}

export async function confirmFeedback(body, send, read) {
  try {
    const data = await send();
    // 尚无版本的老接口只回传归档状态，新旧页混用时仍认带 ID 的回执。
    if (body.expectedEditVersion === undefined && data.item?.id === body.id
      && data.item.status === FEEDBACK_PROGRESS[body.progressStatus]?.status) return data;
    if (!matchesFeedback(data, body)) throw unknownResult();
    return data;
  } catch (error) {
    if (!(error.uncertain || error.status >= 500)) throw error;
    const data = await read('/api/admin/feedback?id=' + encodeURIComponent(body.id));
    if (matchesFeedback(data, body) && data.item.editVersion !== body.expectedEditVersion && data.publicSynced === true) return data;
    throw error.uncertain ? unknownResult() : error;
  }
}

const targets = { approve: 'approved', publish: 'approved', reject: 'rejected', unpublish: 'hidden', delete: 'deleted' };

// 对照 applyCommunityEdits 的实际落库格式。标题空白、重复标签和账号锁定的署名不能造成误报。
function matchesEdits(item, edits) {
  return Object.entries(edits || {}).every(([key, value]) => {
    if (key === 'editFirstImagePrompts') return true;
    if (key === 'title') return !line(value, 60) || item.title === line(value, 60);
    if (['nsfw', 'featured', 'nominate', 'returnOnly'].includes(key)) return !!item[key] === !!value;
    if (['prompt', 'negative', 'comment', 'adminNote'].includes(key)) {
      const next = text(value).slice(0, ['prompt', 'negative'].includes(key) ? 8000 : 500);
      if (edits.editFirstImagePrompts && ['prompt', 'negative'].includes(key)) {
        const first = item.images[0];
        const field = key === 'prompt' ? 'rawTag' : 'negative';
        if (first && (item.perImagePrompts || field in first) && first[field] !== next) return false;
      }
      return item[key] === next;
    }
    if (['submitter', 'authorUrl'].includes(key)) {
      if (item.authorUid || item.anonymous || item.anonymizedAt || item.accountByline) return true;
      if (key === 'submitter') return item.submitter === line(value, 20);
      try { return item.authorUrl === (value ? new URL(value).href : ''); } catch { return false; }
    }
    if (key === 'category') return item.category?.[0] === normalizeCommunityCategory(Array.isArray(value) ? value[0] : String(value).split('/')[0]);
    if (key === 'tags') {
      const tags = (Array.isArray(value) ? value : String(value).split(/[,，]/)).map(tag => line(tag, 30)).filter(Boolean);
      return JSON.stringify(item.tags) === JSON.stringify([...new Set(tags)].slice(0, 8));
    }
    if (key === 'refEntry') return item.refEntry?.codexId === value?.codexId && item.refEntry?.entryId === value?.entryId;
    const actual = key === 'models' ? item.images.map(image => image.model || '') : item[key];
    return JSON.stringify(actual) === JSON.stringify(value);
  });
}

function matchesParams(item, body) {
  const image = item.images?.[body.imageIndex];
  if (!image || image.origKey !== body.origKey) return false;
  if (body.params === null) return !image.params;
  return image.params?.verified === true && image.params.source === line(body.params?.source, 20)
    && image.params.via === body.params?.via && image.params.derived === body.params?.derived;
}

function nextVersion(version) {
  if (version?.startsWith('legacy:')) return 'r1';
  const previous = /^r(\d+)$/.exec(version);
  return previous && 'r' + (Number(previous[1]) + 1);
}

export function checkSubmission(action, body, data) {
  if (action === 'batch') {
    if (!Array.isArray(data.succeeded) || !Array.isArray(data.failed)) throw unknownResult();
    const missing = new Set(body.ids);
    for (const result of data.succeeded) {
      if (!missing.delete(result?.id)) throw unknownResult();
      checkSubmission(body.action, { ...body, id: result.id, expectedReviewVersion: body.expectedReviewVersions?.[result.id] }, result);
    }
    for (const result of data.failed) if (!missing.delete(result?.id)) throw unknownResult();
    if (missing.size) throw unknownResult();
  } else if (action === 'purge') {
    if (data.id !== body.id || data.action !== action) throw unknownResult();
  } else if (action === 'topic') {
    if (typeof data.topic?.revision !== 'string' || !data.topic.revision || data.topic.revision === body.revision
      || data.topic.title !== line(body.title, 80) || data.topic.tag !== line(body.tag, 30).replace(/^#+/, '')) throw unknownResult();
  } else if (!['moderation', 'rebuild-public-index'].includes(action)) {
    const status = targets[action] || (action === 'restore' ? body.targetStatus : body.status);
    if (data.item?.id !== body.id || (status && data.item.status !== status)) throw unknownResult();
    if (body.expectedReviewVersion) {
      const next = nextVersion(body.expectedReviewVersion);
      const migrated = data.item.reviewMigratedFrom === body.expectedReviewVersion;
      if (!next || !Array.isArray(data.item.images) || data.item.reviewVersion !== (migrated ? nextVersion(next) : next)) {
        throw unknownResult();
      }
    }
    if (['approve', 'publish'].includes(action) && !body.expectedReviewVersion) throw unknownResult();
    if (action === 'params' && !matchesParams(data.item, body)) throw unknownResult();
    if (!matchesEdits(data.item, body.edits)) throw unknownResult();
  }
  return data;
}

export function matchesMutation(action, data, body) {
  if (data.publicSynced !== true || !body.expectedReviewVersion) return false;
  try { checkSubmission(action, body, data); return true; } catch { return false; }
}

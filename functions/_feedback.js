'use strict';

import { readCanonical, listRecordMetadata, readListedRecords, storageError } from './_record-store.js';
import { cleanLine, cleanText, listAll } from './_lib.js';
import { readRecord, storeMode, publicStoreMode, listPublicFeedback, frozenError } from './_store.js';

export const FEEDBACK_STATUSES = Object.freeze(['pending', 'resolved', 'ignored']);
export const FEEDBACK_REPLY_LIMIT = 2000;
export const FEEDBACK_PUBLIC_INDEX_KEY = 'feedback/public.json';
export const FEEDBACK_PUBLIC_LIMIT = 200;

export const FEEDBACK_PROGRESS = Object.freeze({
  unread: Object.freeze({
    label: '待查看',
    description: '维护者尚未查看这条反馈。',
    status: 'pending',
  }),
  accepted: Object.freeze({
    label: '已受理',
    description: '已经查看并纳入处理队列。',
    status: 'pending',
  }),
  investigating: Object.freeze({
    label: '调查中',
    description: '正在复现问题、确认原因和影响范围。',
    status: 'pending',
  }),
  in_progress: Object.freeze({
    label: '处理中',
    description: '已经开始修复、调整或实施。',
    status: 'pending',
  }),
  verifying: Object.freeze({
    label: '待验证',
    description: '处理方案已经完成，正在验证结果。',
    status: 'pending',
  }),
  deferred: Object.freeze({
    label: '暂缓处理',
    description: '反馈有效，但当前暂不排期处理。',
    status: 'pending',
  }),
  completed: Object.freeze({
    label: '已完成',
    description: '处理结果已经完成并确认。',
    status: 'resolved',
  }),
  declined: Object.freeze({
    label: '暂不采纳',
    description: '',
    status: 'ignored',
  }),
});
export const FEEDBACK_PROGRESS_STATUSES = Object.freeze(Object.keys(FEEDBACK_PROGRESS));

export const FEEDBACK_TYPE_LABELS = Object.freeze({
  site_bug: '站点 Bug / 使用问题',
  card_content: '卡片内容错误',
  image_error: '图片加载 / 配图问题',
  copy_error: '复制结果问题',
  suggestion: '建议 / 想法',
});

export function normalizeFeedbackStatus(value, fallback = '') {
  const status = cleanLine(value, 20);
  return FEEDBACK_STATUSES.includes(status) ? status : fallback;
}

export function normalizeFeedbackProgressStatus(value, fallback = '') {
  const status = cleanLine(value, 30);
  return FEEDBACK_PROGRESS_STATUSES.includes(status) ? status : fallback;
}

export function feedbackStatusForProgress(progressStatus) {
  const progress = FEEDBACK_PROGRESS[normalizeFeedbackProgressStatus(progressStatus)];
  return progress?.status || '';
}

export function defaultFeedbackProgressStatus(status) {
  const normalized = normalizeFeedbackStatus(status, 'pending');
  if (normalized === 'resolved') return 'completed';
  if (normalized === 'ignored') return 'declined';
  return 'unread';
}

export function feedbackRecordKey(status, id, date = new Date()) {
  const normalized = normalizeFeedbackStatus(status, 'pending');
  return `feedback/${normalized}/${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${id}.json`;
}

export async function findFeedbackRecord(bucket, id, preferredStatus = '') {
  const preferred = normalizeFeedbackStatus(preferredStatus);
  const current = await readCanonical(bucket, 'feedback', id);
  if (current) return !current.deleted && (!preferred || current.status === preferred) ? current : null;
  const statuses = preferred ? [preferred] : FEEDBACK_STATUSES;
  for (const status of statuses) {
    const keys = await listAll(bucket, `feedback/${status}/`);
    const key = keys.find(item => item.endsWith(`/${id}.json`));
    if (!key) continue;
    const object = await bucket.get(key);
    if (object) return { status, key, etag: object.etag, record: await object.json() };
  }
  return null;
}

// 按存储开关找反馈：D1 下只查表，R2 下沿用旧目录兼容。
export async function findFeedback(env, id, preferredStatus = '') {
  if (await storeMode(env) !== 'd1') return findFeedbackRecord(env.STRINGS_BUCKET, id, preferredStatus);
  const preferred = normalizeFeedbackStatus(preferredStatus);
  const current = await readRecord(env, 'feedback', id);
  return current && !current.deleted && (!preferred || current.status === preferred) ? current : null;
}

// 公开进度列表：R2 下维护 feedback/public.json；D1 下公开页直接查表，这里不用做事。
export async function syncPublicFeedback(env, options) {
  const mode = await storeMode(env);
  if (mode === 'freeze') throw frozenError();
  if (mode === 'd1') return null;
  return updatePublicFeedbackIndex(env.STRINGS_BUCKET, options);
}

export async function readPublicFeedback(env) {
  if (await publicStoreMode(env) === 'd1') {
    const items = (await listPublicFeedback(env))
      .map(({ record, status }) => sanitizePublicFeedbackRecord(record, status)).filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, FEEDBACK_PUBLIC_LIMIT);
    await publicStoreMode(env, 'd1');
    return { updatedAt: Date.now(), items };
  }
  const result = await readLegacyFeedbackProjection(env);
  await publicStoreMode(env, 'r2');
  return result;
}

// 管理员在停写期仍需核对旧备份中的反馈回执。
export async function readLegacyFeedbackProjection(env) {
  const object = await env.STRINGS_BUCKET.get(FEEDBACK_PUBLIC_INDEX_KEY);
  let index = null;
  if (object) try { index = await object.json(); } catch { index = null; }
  return {
    updatedAt: Number(index?.updatedAt || 0),
    items: (Array.isArray(index?.items) ? index.items : []).map(sanitizePublicFeedbackProjection).filter(Boolean),
  };
}

export function sanitizeAdminFeedbackRecord(record, status) {
  const source = record && typeof record === 'object' ? record : {};
  const type = String(source.type || 'site_bug');
  const currentStatus = normalizeFeedbackStatus(status)
    || normalizeFeedbackStatus(source.status, 'pending');
  const storedProgressStatus = normalizeFeedbackProgressStatus(
    source.progressStatus,
    defaultFeedbackProgressStatus(currentStatus),
  );
  const progressStatus = feedbackStatusForProgress(storedProgressStatus) === currentStatus
    ? storedProgressStatus
    : defaultFeedbackProgressStatus(currentStatus);
  return {
    id: String(source.id || ''),
    editVersion: String(source.editVersion || ''),
    status: currentStatus,
    previousStatus: normalizeFeedbackStatus(source.previousStatus),
    progressStatus,
    progressStatusLabel: FEEDBACK_PROGRESS[progressStatus].label,
    previousProgressStatus: normalizeFeedbackProgressStatus(source.previousProgressStatus),
    type,
    typeLabel: FEEDBACK_TYPE_LABELS[type] || type,
    description: String(source.description || ''),
    contact: String(source.contact || ''),
    context: source.context && typeof source.context === 'object' ? source.context : {},
    createdAt: Number(source.createdAt || Date.parse(source.receivedAt) || 0),
    receivedAt: String(source.receivedAt || ''),
    statusUpdatedAt: Number(source.statusUpdatedAt || source.handledAt || source.createdAt || 0),
    statusUpdatedAtIso: String(source.statusUpdatedAtIso || source.handledAtIso || ''),
    progressStatusUpdatedAt: Number(
      source.progressStatusUpdatedAt
      || source.statusUpdatedAt
      || source.handledAt
      || source.createdAt
      || 0
    ),
    progressStatusUpdatedAtIso: String(
      source.progressStatusUpdatedAtIso
      || source.statusUpdatedAtIso
      || source.handledAtIso
      || ''
    ),
    adminReply: cleanText(source.adminReply, FEEDBACK_REPLY_LIMIT),
    replyUpdatedAt: Number(source.replyUpdatedAt || 0),
    replyUpdatedAtIso: String(source.replyUpdatedAtIso || ''),
    publicVisible: source.publicVisible === true,
    publicVisibleUpdatedAt: Number(source.publicVisibleUpdatedAt || 0),
    publicVisibleUpdatedAtIso: String(source.publicVisibleUpdatedAtIso || ''),
    handledAt: Number(source.handledAt || 0),
    handledAction: String(source.handledAction || ''),
    commitSha: String(source.commitSha || ''),
    cfRay: String(source.cfRay || ''),
    notification: sanitizeNotification(source.notification),
  };
}

export function sanitizePublicFeedbackRecord(record, status) {
  const source = record && typeof record === 'object' ? record : {};
  if (source.publicVisible !== true) return null;
  const item = sanitizeAdminFeedbackRecord(source, status);
  if (!item.id) return null;
  const progress = FEEDBACK_PROGRESS[item.progressStatus] || FEEDBACK_PROGRESS.unread;
  return sanitizePublicFeedbackProjection({
    id: item.id,
    type: item.type,
    typeLabel: item.typeLabel,
    description: item.description,
    progressStatus: item.progressStatus,
    progressStatusLabel: progress.label,
    progressDescription: progress.description,
    adminReply: item.adminReply,
    createdAt: item.createdAt,
    progressStatusUpdatedAt: item.progressStatusUpdatedAt,
    replyUpdatedAt: item.replyUpdatedAt,
    updatedAt: Math.max(
      item.progressStatusUpdatedAt,
      item.replyUpdatedAt,
      item.publicVisibleUpdatedAt,
      item.createdAt,
    ),
    context: sanitizePublicContext(item.context),
  });
}

export function sanitizePublicFeedbackProjection(value) {
  const source = value && typeof value === 'object' ? value : {};
  const progressStatus = normalizeFeedbackProgressStatus(source.progressStatus, 'unread');
  const progress = FEEDBACK_PROGRESS[progressStatus];
  const id = cleanLine(source.id, 120);
  const type = cleanLine(source.type, 40) || 'site_bug';
  if (!id) return null;
  return {
    id,
    type,
    typeLabel: cleanLine(source.typeLabel, 80) || FEEDBACK_TYPE_LABELS[type] || type,
    description: cleanText(source.description, 1000),
    progressStatus,
    progressStatusLabel: progress.label,
    progressDescription: progress.description,
    adminReply: cleanText(source.adminReply, FEEDBACK_REPLY_LIMIT),
    createdAt: positiveTime(source.createdAt),
    progressStatusUpdatedAt: positiveTime(source.progressStatusUpdatedAt),
    replyUpdatedAt: positiveTime(source.replyUpdatedAt),
    updatedAt: positiveTime(source.updatedAt),
    context: sanitizePublicContext(source.context),
  };
}

// 每轮必须先读索引版本，再读当前权威记录，最后 CAS。冲突从头重读，不能重放旧调用者意图。
const PUBLIC_INDEX_WRITE_ATTEMPTS = 5;

async function readPublicFeedbackIndex(bucket) {
  const object = await bucket.get(FEEDBACK_PUBLIC_INDEX_KEY);
  if (!object) return { index: null, etag: null };
  try { return { index: await object.json(), etag: object.etag }; } catch { return { index: null, etag: object.etag }; }
}

function publicIndexConflict() {
  return storageError('公开反馈列表更新冲突，请刷新核对后重试');
}

export async function updatePublicFeedbackIndex(
  bucket,
  { upsertRecord = null, upsertStatus = '', removeIds = [] } = {},
) {
  for (let attempt = 0; attempt < PUBLIC_INDEX_WRITE_ATTEMPTS; attempt += 1) {
    const { index, etag } = await readPublicFeedbackIndex(bucket);
    const byId = publicFeedbackMap(index?.items);
    const ids = new Set([...removeIds, upsertRecord?.id].filter(Boolean).map(String));
    let removed = false;
    for (const id of ids) {
      const current = await findFeedbackRecord(bucket, id);
      const item = current && sanitizePublicFeedbackRecord(current.record, current.status);
      if (item) byId.set(id, item);
      else removed = byId.delete(id) || removed;
    }
    if (removed && index?.items?.length >= FEEDBACK_PUBLIC_LIMIT) return rebuildPublicFeedbackIndex(bucket);
    const written = await writePublicFeedbackIndex(bucket, byId.values(), etag);
    if (written) return written;
  }
  throw publicIndexConflict();
}

export async function rebuildPublicFeedbackIndex(bucket) {
  for (let attempt = 0; attempt < PUBLIC_INDEX_WRITE_ATTEMPTS; attempt += 1) {
    const { etag } = await readPublicFeedbackIndex(bucket);
    const metadata = await listRecordMetadata(bucket, 'feedback', FEEDBACK_STATUSES);
    const records = await readListedRecords(bucket, metadata);
    const items = records.map(({ record, status }) => sanitizePublicFeedbackRecord(record, status)).filter(Boolean);
    // 旧状态迁移可能留下同 ID 的多个副本，沿用 updatedAt 取最新，去重后再截取公开上限。
    const written = await writePublicFeedbackIndex(bucket, publicFeedbackMap(items).values(), etag);
    if (written) return written;
  }
  throw publicIndexConflict();
}

function publicFeedbackMap(items) {
  const byId = new Map();
  for (const value of Array.isArray(items) ? items : []) {
    const item = sanitizePublicFeedbackProjection(value);
    if (!item) continue;
    const current = byId.get(item.id);
    if (!current || item.updatedAt >= current.updatedAt) byId.set(item.id, item);
  }
  return byId;
}

// 首建也必须条件写；随机 revision 防止同内容/同毫秒 ETag 的 ABA。
async function writePublicFeedbackIndex(bucket, items, etag) {
  const now = new Date();
  const payload = {
    version: 1,
    revision: crypto.randomUUID(),
    updatedAt: now.getTime(),
    updatedAtIso: now.toISOString(),
    items: [...items]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, FEEDBACK_PUBLIC_LIMIT),
  };
  const written = await bucket.put(FEEDBACK_PUBLIC_INDEX_KEY, JSON.stringify(payload), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    onlyIf: etag ? { etagMatches: etag } : new Headers({ 'if-none-match': '*' }),
  });
  return written ? payload : null;
}

function sanitizePublicContext(value) {
  const source = value && typeof value === 'object' ? value : {};
  const codexSource = source.codex && typeof source.codex === 'object' ? source.codex : {};
  const entrySource = source.entry && typeof source.entry === 'object' ? source.entry : {};
  const codex = {
    id: cleanLine(codexSource.id, 120),
    title: cleanLine(codexSource.title, 160),
  };
  const entry = {
    id: cleanLine(entrySource.id, 160),
    title: cleanLine(entrySource.title, 200),
    path: Array.isArray(entrySource.path)
      ? entrySource.path.map(value => cleanLine(value, 120)).filter(Boolean).slice(0, 12)
      : [],
  };
  return {
    codex: codex.id || codex.title ? codex : null,
    entry: entry.id || entry.title || entry.path.length ? entry : null,
  };
}

function positiveTime(value) {
  const time = Number(value || 0);
  return Number.isFinite(time) && time > 0 ? time : 0;
}

function sanitizeNotification(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    provider: String(value.provider || ''),
    status: String(value.status || ''),
    attemptedAt: String(value.attemptedAt || ''),
    completedAt: String(value.completedAt || ''),
    httpStatus: Number(value.httpStatus || 0),
    code: value.code == null ? null : Number(value.code),
    message: String(value.message || ''),
  };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

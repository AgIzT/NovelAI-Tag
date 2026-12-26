'use strict';

// 仅供已鉴权的 V2 后台按确认结果逐稿补标或解除。读写只返回关系和版本，不返回署名、账号或投稿凭据。
import { MAX_RECORD_BYTES, rebuildCommunityAfterWrite, validId } from './_lib.js';
import { nsfwZoneEnabled, publicCommunityEntry, safeForActivity } from './_community-hub.js';
import { parseReturnSources, setReturnSources, validateReturnSources } from './_community-return-sources.js';
import { commitCommunityBatch, readRecord } from './_store.js';

const fields = new Set(['id', 'expectedRevision', 'expectedUpdatedAt', 'expectedReturnUpdatedAt',
  'expectedReturnSourceIds', 'returnSourceIds']);
const same = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
const isTime = value => Number.isSafeInteger(value) && value >= 0;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function strictIds(value) {
  const ids = parseReturnSources(value);
  return ids && ids.length === value.length ? ids : null;
}

function state({ id, revision, record }) {
  const updatedAt = Number(record.updatedAt ?? 0);
  const returnUpdatedAt = Number(record.returnUpdatedAt ?? 0);
  const returnSourceIds = strictIds(record.returnSourceIds ?? []);
  if (!returnSourceIds || !isTime(updatedAt) || !isTime(returnUpdatedAt)) fail(409, '原稿来源或时间异常，请先核对');
  return { id, revision, updatedAt, returnUpdatedAt, returnSourceIds };
}

async function approved(env, id) {
  if (typeof id !== 'string' || !validId(id)) fail(400, '投稿 ID 无效');
  const found = await readRecord(env, 'community', id);
  if (!found || found.deleted) fail(404, '这篇投稿不存在或已永久删除');
  const { record } = found;
  if (!found.d1 || found.status !== 'approved' || record.withdrawnAt || record.mergedInto || record.catalogSource
    || !publicCommunityEntry(record, !safeForActivity(record) && await nsfwZoneEnabled(env))) {
    fail(409, '只能处理当前已公开的投稿');
  }
  return found;
}

export async function readAdminReturnSources(env, id) {
  return state(await approved(env, id));
}

export async function editAdminReturnSources(env, body) {
  const before = strictIds(body.expectedReturnSourceIds);
  const ids = strictIds(body.returnSourceIds);
  if (Object.keys(body).some(key => !fields.has(key)) || !before || !ids
    || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1
    || !isTime(body.expectedUpdatedAt) || !isTime(body.expectedReturnUpdatedAt)) {
    fail(400, '请提供原稿版本、时间、原来源和新的来源列表，不可附带其他修改');
  }
  const found = await approved(env, body.id);
  const current = state(found);
  if (current.revision !== body.expectedRevision || current.updatedAt !== body.expectedUpdatedAt
    || current.returnUpdatedAt !== body.expectedReturnUpdatedAt || !same(current.returnSourceIds, before)) {
    fail(409, '投稿或来源已经变化，请重新核对');
  }
  if (same(before, ids)) return { ...current, changed: false };
  if (ids.some(id => !before.includes(id)) && !env.USER_DB?.prepare) fail(503, '暂时无法核对作品归属');

  // 使用原始正文，避免把后台读到的账号署名或规范化后的旧稿字段写回。仅改变返图字段。
  const watch = [];
  const error = await validateReturnSources(env, { ...found.record, status: found.status }, ids, { edit: true, watch });
  if (error) fail(400, error);
  const record = { ...found.record };
  setReturnSources(record, ids, Date.now());
  if (new TextEncoder().encode(JSON.stringify(record)).length > MAX_RECORD_BYTES) fail(413, '补标后超出投稿记录大小限制');
  const [saved] = await commitCommunityBatch(env, {
    writes: [{ found, status: found.status, record }], watch,
    log: {
      action: 'return-sources', target: found.id, summary: `调整返图来源（${before.length} 篇 → ${ids.length} 篇）`,
      detail: { before: current, after: ids, returnUpdatedAt: record.returnUpdatedAt || 0 },
    },
  });
  await rebuildCommunityAfterWrite(env);
  return { ...state(saved), changed: true };
}

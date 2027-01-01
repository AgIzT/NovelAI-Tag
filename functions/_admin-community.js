'use strict';

// 后台的投稿动作（通过、退回、上下架、删除、编辑、批量……），旧审核页 /api/admin/community 和新后台 /api/admin/v2 共用。
// 每个成功的动作在这里写一条操作记录；自动隐写复检（params）不记，免得刷屏。

import { invalidateCommunityPublicCache, updateTopic } from './_community-hub.js';
import {
  validId, cleanLine, normImageParams, setImageModel, COMMUNITY_STATUSES,
  toAdminEntry, findCommunityRecord, writeCommunityRecord,
  moveCommunityRecord, applyCommunityEdits, hasPublicHistory, rebuildCommunity, rebuildCommunityAfterWrite, recoverLegacyPublicHistory, deleteImages,
} from './_lib.js';
import { readRecord, writeRecord, cleanupTombstone, deleteLegacyCopies, requireTombstoneStore } from './_store.js';
import { purgeCommunityLikes } from './_engagements.js';
import { writeModerationSettings } from './_community-moderation.js';
import { logOp } from './_admin-ops.js';
import { attachAdminAuthors } from './_account-submissions.js';
import { assertNotMergeLocked } from './_community-merge.js';
import { LOCAL_UNKNOWN, isKnownModel } from '../site/assets/community/constants.js';

// 审核只认读到正文时的版本。R2 旧目录还没有 revision，首次写入才迁到权威记录的第 1 版。
export const reviewVersion = row => row.revision ? 'r' + row.revision : 'legacy:' + row.etag;

// 条件写成功一定递增一次。不能另查最新版本并把它配到这次提交的旧正文上。
async function adminItem(env, record, status, found, written = true) {
  const item = toAdminEntry(env, record, status);
  item.reviewVersion = written ? reviewVersion({ revision: Number(found.revision || 0) + 1 }) : reviewVersion(found);
  // 老式 R2 重审稿可能要先独立补写公开历史，此次操作多跨一版。只在本次管理回执说明。
  if (found.reviewMigratedFrom) item.reviewMigratedFrom = found.reviewMigratedFrom;
  return (await attachAdminAuthors(env, [item]))[0];
}

// 署名跟随账号资料或已转匿名时，后台改署名、主页的那两项不生效，其余照改。
async function applyAdminEdits(env, record, edits) {
  if (edits && (Object.hasOwn(edits, 'submitter') || Object.hasOwn(edits, 'authorUrl'))) {
    const [item] = await attachAdminAuthors(env, [record]);
    if (item.anonymous || item.anonymizedAt || item.authorUid) {
      const { submitter: _name, authorUrl: _url, ...unlocked } = edits;
      return applyCommunityEdits(record, unlocked);
    }
  }
  return applyCommunityEdits(record, edits);
}

export const COMMUNITY_MUTATIONS = new Set([
  'update', 'approve', 'reject', 'publish', 'unpublish',
  'topic', 'delete', 'restore', 'purge', 'batch', 'moveCategory', 'updateCategory', 'params',
]);

const ACTION_NAMES = {
  approve: '通过', reject: '退回', publish: '上架', unpublish: '下架', delete: '删除', restore: '恢复',
  purge: '永久删除', update: '修改', moveCategory: '移动分类', updateCategory: '移动分类',
};
const MODERATION_NAMES = { off: '关', shadow: '只给建议', enforce: '自动处理' };
// 修改记录里写改了哪几项；勾选类按界面上的说法写开还是关。
const EDIT_NAMES = {
  title: '标题', submitter: '投稿人', authorUrl: '主页链接', category: '分类', tags: '标签', comment: '作品说明',
  prompt: '正向提示词', negative: '负面提示词', coverIndex: '封面', models: '模型', adminNote: '管理备注', refEntry: '法典词条',
};
const EDIT_FLAGS = { nsfw: ['标为 NSFW', '取消 NSFW'], featured: ['设为精选', '取消精选'], nominate: ['设为待入典', '移出待入典'],
  returnOnly: ['仅作返图', '在绘集展示'] };

function editSummary(edits) {
  if (!edits || typeof edits !== 'object') return '';
  const parts = [];
  for (const [key, [on, off]] of Object.entries(EDIT_FLAGS)) if (key in edits) parts.push(edits[key] ? on : off);
  for (const [key, label] of Object.entries(EDIT_NAMES)) if (key in edits) parts.push(label);
  return parts.join('、');
}

// 跑一个投稿动作并留痕。出错照旧抛出带 status 的错误，由路由转成响应。
export async function runCommunityMutation(env, action, body = {}, source) {
  // 两代人工后台共用同一个入口。旧页面漏传版本时，绝不能默认同意当前正文。
  const operation = action === 'batch' ? cleanLine(body.action, 40) : action;
  const restorePublic = operation === 'restore' && cleanLine(body.targetStatus || body.toStatus, 20) === 'approved';
  if (operation === 'approve' || operation === 'publish' || restorePublic) {
    if (!(action === 'batch' ? body.expectedReviewVersions : body.expectedReviewVersion)) {
      throw httpError('缺少审阅版本，请刷新后重新确认', 409);
    }
  }
  const data = await mutate(env, action, body);
  await logMutation(env, action, body, data, source);
  return data;
}

export async function setModerationMode(env, mode, source) {
  await writeModerationSettings(env.STRINGS_BUCKET, mode);
  await logOp(env, { source, action: 'moderation', summary: `切换机审为「${MODERATION_NAMES[mode] || mode}」` });
}

export async function rebuildPublicList(env, source) {
  await rebuildCommunity(env);
  await logOp(env, { source, action: 'rebuild', summary: '重建公开列表' });
}

async function logMutation(env, action, body, data, source) {
  if (action === 'params') return;
  if (action === 'topic') {
    const topic = data.topic || {};
    await logOp(env, { source, action, summary: topic.title ? `征集话题改为「${topic.title}」#${topic.tag}` : '关闭本期征集' });
    return;
  }
  if (action === 'batch') {
    const ids = data.succeeded.map(item => item.id);
    if (!ids.length) return;
    const edits = data.batchAction === 'update' ? editSummary(body.edits) : '';
    const name = data.batchAction === 'moveCategory' || data.batchAction === 'updateCategory'
      ? `移动 ${ids.length} 篇投稿到「${cleanLine(body.category, 60)}」`
      : `${edits || ACTION_NAMES[data.batchAction] || data.batchAction} ${ids.length} 篇投稿`;
    const reason = data.batchAction === 'reject' ? cleanLine(body.publicReason, 200) : '';
    await logOp(env, { source, action: `batch:${data.batchAction}`, target: ids.length === 1 ? ids[0] : '',
      summary: name + (reason ? `：${reason}` : '') + (data.failed.length ? `（${data.failed.length} 篇未成功）` : ''),
      detail: { ids, failed: data.failed.map(item => item.id) } });
    return;
  }
  const item = data.item || {};
  const id = item.id || data.id || cleanLine(body.id, 40);
  const title = item.title || data.title || id;
  let summary = `${ACTION_NAMES[action] || action}「${title}」`;
  if (action === 'reject' && cleanLine(body.publicReason, 200)) summary += `：${cleanLine(body.publicReason, 200)}`;
  if (action === 'unpublish' && cleanLine(body.reason || body.adminNote, 200)) summary += `：${cleanLine(body.reason || body.adminNote, 200)}`;
  if (action === 'moveCategory' || action === 'updateCategory') summary = `移动「${title}」到「${(item.category || [])[0] || ''}」`;
  if (editSummary(body.edits)) summary += `：${editSummary(body.edits)}`;
  await logOp(env, { source, action, target: id, summary });
}

async function mutate(env, action, body, operation) {
  if (action === 'topic') {
    const topic = await updateTopic(env.STRINGS_BUCKET, body);
    await invalidateCommunityPublicCache(env);
    return { topic };
  }
  if (action === 'batch') return batchMutate(env, body);
  if (action === 'moveCategory' || action === 'updateCategory') {
    const category = body.category != null ? body.category : body.edits && body.edits.category;
    return updateItem(env, { ...body, edits: { ...(body.edits || {}), category } }, operation);
  }
  if (action === 'params') return updateImageParams(env, body, operation);
  if (action === 'update') return updateItem(env, body, operation);
  if (action === 'approve') return approveItem(env, body, operation);
  if (action === 'reject') return rejectItem(env, body, operation);
  if (action === 'publish') return publishItem(env, body, operation);
  if (action === 'unpublish') return unpublishItem(env, body, operation);
  if (action === 'delete') return deleteItem(env, body, operation);
  if (action === 'restore') return restoreItem(env, body, operation);
  if (action === 'purge') return purgeItem(env, body, operation);
  throw httpError('未知管理操作', 404);
}

// 审核端隐写复检结果落库：params=null 表示复检未检出、移除标注；否则覆盖为复检结论
async function updateImageParams(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status), operation, body);
  const index = body.imageIndex;
  const images = found.record.images || [];
  if (!Number.isInteger(index) || index < 0 || index >= images.length) throw httpError('图片序号无效');
  // 机审核出原图被改过的图不收复检结论：读得出参数也不能再标回已验证。
  if (images[index].params?.tampered) return { action: 'params', item: await adminItem(env, found.record, found.status, found, false) };
  if (!body.expectedReviewVersion || !images[index].origKey || body.origKey !== images[index].origKey) {
    throw httpError('图片或投稿版本已变化，请刷新后重新复检', 409);
  }
  if (body.params === undefined || (body.params !== null && body.params?.verified !== true)) throw httpError('复检未完成');
  const params = body.params == null ? null : normImageParams(body.params);
  if (body.params != null && !params) throw httpError('参数标注格式无效');
  if (params) {
    images[index].params = params;
    // 复检只认出「本地模型」时，保留作者自己选的底模。
    const keepPick = images[index].modelBy === 'author' && body.model === LOCAL_UNKNOWN;
    if (isKnownModel(body.model) && !keepPick) setImageModel(found.record, index, body);
  } else {
    delete images[index].params;
    // 逐图提示词也可能由作者手填或由合并生成，单图复检不能撤销整篇的逐图模式。
    // 原图里没有这份参数，跟着它报上来的模型也不算数；作者自己选的留着。
    if (images[index].modelBy !== 'author') setImageModel(found.record, index);
  }
  const saved = await writeCommunityRecord(env, found.status, found.record, found);
  await refreshCommunity(env, operation, found.status === 'approved' || hasPublicHistory(saved));
  return { action: 'params', item: await adminItem(env, saved, found.status, found) };
}

async function updateItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status), operation, body);
  const result = await applyAdminEdits(env, found.record, body.edits || {});
  if (result.error) throw httpError(result.error);
  result.record.status = found.status;
  const saved = await writeCommunityRecord(env, found.status, result.record, found);
  await refreshCommunity(env, operation, found.status === 'approved' || hasPublicHistory(saved));
  return { action: 'update', item: await adminItem(env, saved, found.status, found) };
}

async function approveItem(env, body, operation, pending) {
  const found = pending || await requireItem(env, body.id, ['pending'], operation, body);
  const result = await applyAdminEdits(env, found.record, body.edits || {});
  if (result.error) throw httpError(result.error);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'approved', {
    now,
    fields: { ...result.record, reviewedAt: now, publishedAt: now, hiddenAt: 0, deletedAt: 0 },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'approve', item: await adminItem(env, record, 'approved', found) };
}

// 待审、已公开、已下架的稿都能退回，作者看得到退回原因；公开中的退回后从广场撤下。
async function rejectItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['pending', 'approved', 'hidden'], operation, body);
  await editBeforeMove(env, found, body.edits);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'rejected', {
    now,
    fields: { adminNote: cleanLine(body.reason || body.adminNote, 200) || found.record.adminNote,
      publicReason: cleanLine(body.publicReason, 200) },
    rebuild: false,
  });
  await refreshCommunity(env, operation, hasPublicHistory(record));
  return { action: 'reject', item: await adminItem(env, record, 'rejected', found) };
}

async function publishItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status, ['hidden', 'deleted', 'rejected', 'pending']), operation, body);
  if (found.record.withdrawnAt) throw httpError('作者已经撤回此投稿', 409);
  if (found.status === 'pending') return approveItem(env, body, operation, found);
  await assertNotMergeLocked(env, found.record);
  const result = body.edits ? await applyAdminEdits(env, found.record, body.edits) : { record: found.record };
  if (result.error) throw httpError(result.error);
  const now = Date.now();
  const record = await moveCommunityRecord(env, { ...found, record: result.record }, 'approved', {
    now,
    fields: { hiddenAt: 0, deletedAt: 0, publishedAt: now, ...unmerged(found.record) },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'publish', item: await adminItem(env, record, 'approved', found) };
}

async function unpublishItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['approved', 'hidden'], operation, body);
  if (found.status === 'hidden') {
    await refreshCommunity(env, operation, true);
    return { action: 'unpublish', item: await adminItem(env, found.record, 'hidden', found, false) };
  }
  await editBeforeMove(env, found, body.edits);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'hidden', {
    now,
    fields: { hiddenAt: now, adminNote: cleanLine(body.reason || body.adminNote, 200) || found.record.adminNote },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'unpublish', item: await adminItem(env, record, 'hidden', found) };
}

async function deleteItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status, ['pending', 'approved', 'hidden', 'rejected']), operation, body);
  await editBeforeMove(env, found, body.edits);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'deleted', {
    now,
    fields: { deletedAt: now, previousStatus: found.status },
    rebuild: false,
  });
  await refreshCommunity(env, operation, hasPublicHistory(record));
  return { action: 'delete', item: await adminItem(env, record, 'deleted', found) };
}

async function restoreItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['deleted'], operation, body);
  if (found.record.withdrawnAt) throw httpError('作者已经撤回此投稿', 409);
  await assertNotMergeLocked(env, found.record);
  const target = statusParam(body.targetStatus || body.toStatus, 'hidden');
  if (!target || target === 'deleted' || target === 'pending') throw httpError('恢复目标状态无效');
  await editBeforeMove(env, found, body.edits);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, target, {
    now,
    fields: { deletedAt: 0, hiddenAt: target === 'hidden' ? now : 0, ...unmerged(found.record) },
    rebuild: false,
  });
  await refreshCommunity(env, operation, target === 'approved' || hasPublicHistory(record));
  return { action: 'restore', status: target, item: await adminItem(env, record, target, found) };
}

// 抽屉里的编辑和状态操作共用一次条件写。校验失败时两者都不生效。
async function editBeforeMove(env, found, edits) {
  if (!edits) return;
  const result = await applyAdminEdits(env, found.record, edits);
  if (result.error) throw httpError(result.error);
  found.record = result.record;
}

async function purgeItem(env, body, operation) {
  const id = String(body.id || '');
  if (!validId(id)) throw httpError('无效的内容 id');
  let found = await readRecord(env, 'community', id);
  if (found?.deleted) await cleanupTombstone(env, 'community', found);
  let title = '';
  if (!found?.deleted) {
    found = await requireItem(env, id, statusSearch(body.status), operation, body);
    await assertNotMergeLocked(env, found.record);
    title = found.record.title || '';
    found = await writeRecord(env, 'community', id, found, { status: found.status, deleted: true });
  }
  // 先封存权威状态并撤下公开投影，再清理；失败保留无正文墓碑，同 ID 可重试。
  await refreshCommunity(env, operation, true);
  // D1 已绑定时先清互动；清理失败必须中止，避免 R2 永久删除后留下孤儿计数。
  await requireTombstoneStore(env, found);
  try {
    await purgeCommunityLikes(env, id);
  } catch (error) {
    console.error(JSON.stringify({
      message: 'community engagement purge failed',
      id: id,
      error: error instanceof Error ? error.message : String(error || 'unknown error'),
    }));
    throw httpError('记录已封存，互动数据清理失败；请重试永久删除', 503);
  }
  await deleteImages(env, found);
  await deleteLegacyCopies(env, 'community', found, COMMUNITY_STATUSES);
  return { action: 'purge', id: id, status: found.status, ...(title && { title }) };
}

async function batchMutate(env, body) {
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(validId).slice(0, 100) : [];
  const action = cleanLine(body.action, 40);
  if (!ids.length) throw httpError('选择要操作的内容');
  if (!action || ['batch', 'topic'].includes(action) || !COMMUNITY_MUTATIONS.has(action)) throw httpError('批量操作无效');
  const succeeded = [];
  const failed = [];
  const operation = { deferCommunityRebuild: true, needsCommunityRebuild: false };
  for (const id of ids) {
    try {
      const expectedReviewVersion = body.expectedReviewVersions === undefined ? undefined : body.expectedReviewVersions?.[id] || '';
      const result = await mutate(env, action, { ...body, id, ids: undefined, expectedReviewVersion }, operation);
      succeeded.push({ id, ...result });
    } catch (e) {
      failed.push({ id, error: e.message || '操作失败', status: e.status || 503 });
    }
  }
  if (operation.needsCommunityRebuild) await rebuildCommunityAfterWrite(env);
  const errors = failed.map(({ id, error }) => ({ id, error }));
  return {
    action: 'batch',
    batchAction: action,
    succeeded,
    failed,
    changed: succeeded.length,
    errors,
  };
}

async function refreshCommunity(env, operation, needed) {
  if (!needed) return;
  if (operation && operation.deferCommunityRebuild) {
    operation.needsCommunityRebuild = true;
    return;
  }
  await rebuildCommunityAfterWrite(env);
}

async function requireItem(env, id, statuses = COMMUNITY_STATUSES, operation, body) {
  const itemId = String(id || '');
  if (!validId(itemId)) throw httpError('无效的内容 id');
  const found = await findCommunityRecord(env, itemId, statuses);
  if (!found) {
    const current = await readRecord(env, 'community', itemId);
    if (current) {
      // 上次源状态可能已提交而公开投影失败。只修投影，不重放旧编辑；
      // 批量请求沿用整批 defer，全部项目处理完后再统一重建并确认结果。
      await recoverLegacyPublicHistory(env, current);
      await refreshCommunity(env, operation, true);
      throw httpError('内容状态已变化，公开列表已同步；请刷新后重试', 409);
    }
    throw httpError('这条投稿不存在或状态已变化，点「刷新」重新加载', 404);
  }
  if (body.expectedReviewVersion !== undefined && body.expectedReviewVersion !== reviewVersion(found)) {
    // 已公开的稿件单改分区、正文或图片参数，版本变化但状态不变。重试仍要修复之前失败的公开列表。
    await refreshCommunity(env, operation, found.status === 'approved' || hasPublicHistory(found.record));
    throw httpError('投稿已更新，请刷新后重新核对', 409);
  }
  const current = await recoverLegacyPublicHistory(env, found);
  return current === found ? current : { ...current, reviewMigratedFrom: reviewVersion(found) };
}

// 套图已被永久删除或拆回后，原来并进去的稿可以照常恢复；恢复时去掉过期的合并标记。
function unmerged(record) {
  return record.mergedInto ? { mergedInto: undefined } : {};
}

function statusSearch(status, fallback = COMMUNITY_STATUSES) {
  if (status == null || status === '') return fallback;
  const s = statusParam(status, '');
  if (!s) throw httpError('内容状态无效');
  return [s];
}

export function statusParam(value, fallback) {
  const raw = cleanLine(value, 20);
  if (!raw) return fallback;
  return COMMUNITY_STATUSES.includes(raw) ? raw : '';
}

export function httpError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

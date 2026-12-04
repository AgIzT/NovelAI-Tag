'use strict';

import { readTopic, updateTopic } from '../../../_community-hub.js';
import { mergePreviewEntries, previewAdminEntry, readFeaturedProductionCatalog, updatePreviewFeature, usesProductionCatalog } from '../../../_community-preview.js';
import { cleanRecordMarkers } from '../../../_record-index.js';

import {
  json, err, requireAdmin, requireStorage, validId, cleanLine, normImageParams,
  COMMUNITY_STATUSES, DEFAULT_COMMUNITY_STATUS,
  communityDuplicateHints, listCommunityRecords, toAdminEntry, findCommunityRecord, writeCommunityRecord,
  moveCommunityRecord, applyCommunityEdits, hasPublicHistory, rebuildCommunity, rebuildCommunityAfterWrite, recoverLegacyPublicHistory, deleteImages,
} from '../../../_lib.js';
import { readCanonical, writeCanonical, deleteLegacyRecords } from '../../../_record-store.js';
import { getCommunityLikesStats, purgeCommunityLikes } from '../../../_engagements.js';
import { attachAdminAuthors } from '../../../_account-submissions.js';
import { moderationStatus, writeModerationSettings, serveCommunityAsset } from '../../../_community-moderation.js';

const MUTATIONS = new Set([
  'update', 'approve', 'reject', 'publish', 'unpublish',
  'topic', 'delete', 'restore', 'purge', 'batch', 'moveCategory', 'updateCategory', 'params',
]);

export async function onRequestGet(context) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const noStorage = requireStorage(context.env);
  if (noStorage) return noStorage;

  const route = routeName(context);
  if (route === 'nominations') {
    const records = await listCommunityRecords(context.env, 'approved');
    // 投稿时已同意在本站公开展示并提供原图及参数，收录进静态法典不再另要授权（2026-11-30 维护者定）。
    const rawItems = records.filter(record => record.nominate && !record.withdrawnAt).map(record => {
      const item = toAdminEntry(context.env, record, 'approved');
      return { id: item.id, title: item.title, submitter: item.submitter, authorUrl: item.authorUrl,
        ...(item.anonymous ? { anonymous: true } : {}), ...(item.anonymizedAt ? { anonymizedAt: item.anonymizedAt } : {}),
        ...(item.accountByline === true ? { accountByline: true } : {}),
        category: item.category, rating: item.rating || item.level || '', nsfw: item.nsfw,
        coverIndex: item.coverIndex, createdAt: record.createdAt,
        status: 'approved', nominate: true, updatedAt: item.updatedAt, refEntry: item.refEntry,
        images: item.images.map((im, i) => ({ index: i, origKey: im.origKey, sha256: record.images[i].contentHash || '',
          label: im.label, rawTag: im.rawTag ?? (i === 0 ? item.prompt : undefined),
          negative: im.negative ?? (i === 0 ? item.negative : undefined),
          characterPrompts: im.characterPrompts ?? (i === 0 ? item.characterPrompts : undefined) })) };
    });
    // 静态法典保留历史公开署名。当前账号资料只在实时绘集投影中使用。
    const authored = await attachAdminAuthors(context.env, rawItems, { includeProfile: false });
    if (!authored) return err('暂时无法核对投稿署名，请稍后重试', 503);
    const items = authored.map(({ anonymous: _anonymous, anonymizedAt: _deleted, accountByline: _mode, ...item }) => item);
    return json({ ok: true, items });
  }
  if (route === 'topic') return json({ ok: true, topic: await readTopic(context.env.STRINGS_BUCKET) });
  if (route === 'stats') return getStats(context.env);
  if (route === 'asset') return serveCommunityAsset(context.env, String(new URL(context.request.url).searchParams.get('key') || ''));
  if (route === 'moderation') return json({ ok: true, moderation: await moderationStatus(context.env) });
  if (route) return err('未知管理接口', 404);

  const url = new URL(context.request.url);
  const status = statusParam(url.searchParams.get('status'), DEFAULT_COMMUNITY_STATUS);
  if (!status) return err('内容状态无效');
  return json({ ok: true, ...await communityList(context.env, status, true) });
}

export async function onRequestPost(context) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const noStorage = requireStorage(context.env);
  if (noStorage) return noStorage;

  let body;
  try { body = await context.request.json(); } catch { return err('请求格式错误'); }
  const route = routeName(context) || cleanLine(body && body.action, 40);
  try {
    if (route === 'preview-feature' && usesProductionCatalog(context.env)) {
      return json({ ok: true, action: route, item: await updatePreviewFeature(context.env, body) });
    }
    if (route === 'moderation') {
      await writeModerationSettings(context.env.STRINGS_BUCKET, cleanLine(body?.mode, 20));
      return json({ ok: true, action: route, moderation: await moderationStatus(context.env) });
    }
    if (route === 'rebuild-public-index') {
      await rebuildCommunity(context.env);
      return json({ ok: true, action: route });
    }
    if (!MUTATIONS.has(route)) return err('未知管理操作', 404);
    const data = await mutate(context.env, route, body || {});
    return json({ ok: true, ...data });
  } catch (e) {
    return err(e.message || '操作失败', e.status || 503);
  }
}

async function communityList(env, status, withHints = false) {
  const local = listCommunityItems(env, status, withHints);
  if (!usesProductionCatalog(env)) return { status, items: await local };
  if (status !== 'approved') return { status, items: await local, previewCatalog: true };

  const [items, catalog] = await Promise.all([local, readFeaturedProductionCatalog(env).catch(() => null)]);
  if (!catalog) return { status, items, previewCatalog: true, dataNotice: '正式站公开作品暂时无法加载，当前仅显示预览投稿。' };
  const localIds = new Set(items.map(item => item.id));
  const historical = mergePreviewEntries([], catalog.entries).map(previewAdminEntry).filter(item => !localIds.has(item.id));
  return { status, items: [...items, ...historical].sort((a, b) => sortTime(status, a) - sortTime(status, b)),
    previewCatalog: true, ...(catalog.dataNotice && { dataNotice: catalog.dataNotice }) };
}

async function listCommunityItems(env, status, withHints = false) {
  let records = await listCommunityRecords(env, status);
  if (withHints) records = await communityDuplicateHints(env, records, records, status === 'pending');
  const items = records
    .filter(Boolean)
    .map(r => toAdminEntry(env, r, status))
    .sort((a, b) => sortTime(status, a) - sortTime(status, b));
  return attachAdminAuthors(env, items);
}

async function adminItem(env, record, status) {
  return (await attachAdminAuthors(env, [toAdminEntry(env, record, status)]))[0];
}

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

async function getStats(env) {
  const counts = {};
  const categories = {};
  let nsfw = 0;
  let images = 0;
  let total = 0;
  const allItems = [];
  const groups = await Promise.all(COMMUNITY_STATUSES.map(status => communityList(env, status)));
  for (const { status, items } of groups) {
    allItems.push(...items);
    counts[status] = items.length;
    total += items.length;
    for (const item of items) {
      images += (item.images || []).length;
      if (item.nsfw) nsfw += 1;
      const cat = (item.category || [])[0] || '随手分享';
      categories[cat] = (categories[cat] || 0) + 1;
    }
  }
  const likes = await getCommunityLikesStats(env, allItems);
  const dataNotice = groups.find(group => group.dataNotice)?.dataNotice;
  return json({ ok: true, counts, categories, nsfw, images, total, likes, generatedAt: Date.now(),
    ...(usesProductionCatalog(env) && { previewCatalog: true }), ...(dataNotice && { dataNotice }) });
}

async function mutate(env, action, body, operation) {
  if (action === 'topic') return { topic: await updateTopic(env.STRINGS_BUCKET, body) };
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
  const found = await requireItem(env, body.id, statusSearch(body.status), operation);
  const index = Math.floor(Number(body.imageIndex));
  const images = found.record.images || [];
  if (!Number.isFinite(index) || index < 0 || index >= images.length) throw httpError('图片序号无效');
  const params = body.params == null ? null : normImageParams(body.params);
  if (body.params != null && !params) throw httpError('参数标注格式无效');
  if (params) images[index].params = params;
  else {
    delete images[index].params;
    found.record.perImagePrompts = false;
  }
  const saved = await writeCommunityRecord(env, found.status, found.record, found);
  await refreshCommunity(env, operation, found.status === 'approved' || hasPublicHistory(saved));
  return { action: 'params', item: await adminItem(env, saved, found.status) };
}

async function updateItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status), operation);
  const result = await applyAdminEdits(env, found.record, body.edits || {});
  if (result.error) throw httpError(result.error);
  result.record.status = found.status;
  const saved = await writeCommunityRecord(env, found.status, result.record, found);
  await refreshCommunity(env, operation, found.status === 'approved' || hasPublicHistory(saved));
  return { action: 'update', item: await adminItem(env, saved, found.status) };
}

async function approveItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['pending'], operation);
  const result = await applyAdminEdits(env, found.record, body.edits || {});
  if (result.error) throw httpError(result.error);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'approved', {
    now,
    fields: { ...result.record, reviewedAt: now, publishedAt: now, hiddenAt: 0, deletedAt: 0 },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'approve', item: await adminItem(env, record, 'approved') };
}

async function rejectItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['pending'], operation);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'rejected', {
    now,
    fields: { adminNote: cleanLine(body.reason || body.adminNote, 200) || found.record.adminNote,
      publicReason: cleanLine(body.publicReason, 200) },
    rebuild: false,
  });
  await refreshCommunity(env, operation, hasPublicHistory(record));
  return { action: 'reject', item: await adminItem(env, record, 'rejected') };
}

async function publishItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status, ['hidden', 'deleted', 'rejected', 'pending']), operation);
  if (found.record.withdrawnAt) throw httpError('作者已经撤回此投稿', 409);
  if (found.status === 'pending') return approveItem(env, body, operation);
  const result = body.edits ? await applyAdminEdits(env, found.record, body.edits) : { record: found.record };
  if (result.error) throw httpError(result.error);
  const now = Date.now();
  const record = await moveCommunityRecord(env, { ...found, record: result.record }, 'approved', {
    now,
    fields: { hiddenAt: 0, deletedAt: 0, publishedAt: now },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'publish', item: await adminItem(env, record, 'approved') };
}

async function unpublishItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['approved', 'hidden'], operation);
  if (found.status === 'hidden') {
    await refreshCommunity(env, operation, true);
    return { action: 'unpublish', item: await adminItem(env, found.record, 'hidden') };
  }
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'hidden', {
    now,
    fields: { hiddenAt: now, adminNote: cleanLine(body.reason || body.adminNote, 200) || found.record.adminNote },
    rebuild: false,
  });
  await refreshCommunity(env, operation, true);
  return { action: 'unpublish', item: await adminItem(env, record, 'hidden') };
}

async function deleteItem(env, body, operation) {
  const found = await requireItem(env, body.id, statusSearch(body.status, ['pending', 'approved', 'hidden', 'rejected']), operation);
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, 'deleted', {
    now,
    fields: { deletedAt: now, previousStatus: found.status },
    rebuild: false,
  });
  await refreshCommunity(env, operation, hasPublicHistory(record));
  return { action: 'delete', item: await adminItem(env, record, 'deleted') };
}

async function restoreItem(env, body, operation) {
  const found = await requireItem(env, body.id, ['deleted'], operation);
  if (found.record.withdrawnAt) throw httpError('作者已经撤回此投稿', 409);
  const target = statusParam(body.targetStatus || body.toStatus, 'hidden');
  if (!target || target === 'deleted' || target === 'pending') throw httpError('恢复目标状态无效');
  const now = Date.now();
  const record = await moveCommunityRecord(env, found, target, {
    now,
    fields: { deletedAt: 0, hiddenAt: target === 'hidden' ? now : 0 },
    rebuild: false,
  });
  await refreshCommunity(env, operation, target === 'approved' || hasPublicHistory(record));
  return { action: 'restore', status: target, item: await adminItem(env, record, target) };
}

async function purgeItem(env, body, operation) {
  const id = String(body.id || '');
  if (!validId(id)) throw httpError('无效的内容 id');
  let found = await readCanonical(env.STRINGS_BUCKET, 'community', id);
  if (found?.deleted) await cleanRecordMarkers(env.STRINGS_BUCKET, 'community', found);
  if (!found?.deleted) {
    found = await requireItem(env, id, statusSearch(body.status), operation);
    found = await writeCanonical(env.STRINGS_BUCKET, 'community', id, found, { status: found.status, deleted: true });
  }
  // 先封存权威状态并撤下公开投影，再清理；失败保留无正文墓碑，同 ID 可重试。
  await refreshCommunity(env, operation, true);
  // D1 已绑定时先清互动；清理失败必须中止，避免 R2 永久删除后留下孤儿计数。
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
  await deleteImages(env, id);
  await deleteLegacyRecords(env.STRINGS_BUCKET, 'community', id, COMMUNITY_STATUSES);
  return { action: 'purge', id: id, status: found.status };
}

async function batchMutate(env, body) {
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(validId).slice(0, 100) : [];
  const action = cleanLine(body.action, 40);
  if (!ids.length) throw httpError('选择要操作的内容');
  if (!action || ['batch', 'topic'].includes(action) || !MUTATIONS.has(action)) throw httpError('批量操作无效');
  const succeeded = [];
  const failed = [];
  const operation = { deferCommunityRebuild: true, needsCommunityRebuild: false };
  for (const id of ids) {
    try {
      const result = await mutate(env, action, { ...body, id, ids: undefined }, operation);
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

async function requireItem(env, id, statuses = COMMUNITY_STATUSES, operation) {
  const itemId = String(id || '');
  if (!validId(itemId)) throw httpError('无效的内容 id');
  const found = await findCommunityRecord(env, itemId, statuses);
  if (!found) {
    const current = await readCanonical(env.STRINGS_BUCKET, 'community', itemId);
    if (current) {
      // 上次源状态可能已提交而公开投影失败。只修投影，不重放旧编辑；
      // 批量请求沿用整批 defer，全部项目处理完后再统一重建并确认结果。
      await recoverLegacyPublicHistory(env, current);
      await refreshCommunity(env, operation, true);
      throw httpError('内容状态已变化，公开列表已同步；请刷新后重试', 409);
    }
    throw httpError('这条投稿不存在或状态已变化，点「刷新」重新加载', 404);
  }
  return recoverLegacyPublicHistory(env, found);
}

function statusSearch(status, fallback = COMMUNITY_STATUSES) {
  if (status == null || status === '') return fallback;
  const s = statusParam(status, '');
  if (!s) throw httpError('内容状态无效');
  return [s];
}

function statusParam(value, fallback) {
  const raw = cleanLine(value, 20);
  if (!raw) return fallback;
  return COMMUNITY_STATUSES.includes(raw) ? raw : '';
}

function sortTime(status, a) {
  if (status === 'pending') return Number(a.createdAt || 0);
  return -Number(a.updatedAt || a.publishedAt || a.hiddenAt || a.deletedAt || a.createdAt || 0);
}

function routeName(context) {
  const raw = context.params && context.params.path;
  const parts = Array.isArray(raw) ? raw : (raw == null ? [] : String(raw).split('/'));
  return parts.filter(Boolean).join('/').replace(/^\/+|\/+$/g, '');
}

function httpError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

'use strict';

import { readTopic } from '../../../_community-hub.js';
import { mergePreviewEntries, previewAdminEntry, readFeaturedProductionCatalog, updatePreviewFeature, usesProductionCatalog } from '../../../_community-preview.js';

import {
  json, err, requireAdmin, requireStorage, cleanLine,
  COMMUNITY_STATUSES, DEFAULT_COMMUNITY_STATUS, normCategoryName,
  communityDuplicateHints, listCommunityRecords, toAdminEntry,
} from '../../../_lib.js';
import { getCommunityLikesStats } from '../../../_engagements.js';
import { moderationStatus, serveCommunityAsset } from '../../../_community-moderation.js';
import { COMMUNITY_MUTATIONS, runCommunityMutation, setModerationMode, rebuildPublicList, statusParam, reviewVersion } from '../../../_admin-community.js';
import { listRecords, requireWritable } from '../../../_store.js';
import { attachAdminAuthors } from '../../../_account-submissions.js';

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
    // freeze 仍能读旧 R2 记录，不能据此重建公开列表或改动机审与征集设置。
    await requireWritable(context.env);
    if (route === 'preview-feature' && usesProductionCatalog(context.env)) {
      return json({ ok: true, action: route, item: await updatePreviewFeature(context.env, body) });
    }
    if (route === 'moderation') {
      await setModerationMode(context.env, cleanLine(body?.mode, 20), 'legacy');
      return json({ ok: true, action: route, moderation: await moderationStatus(context.env) });
    }
    if (route === 'rebuild-public-index') {
      await rebuildPublicList(context.env, 'legacy');
      return json({ ok: true, action: route });
    }
    if (!COMMUNITY_MUTATIONS.has(route)) return err('未知管理操作', 404);
    const data = await runCommunityMutation(context.env, route, body || {}, 'legacy');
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
  const rows = await listRecords(env, 'community', [status]);
  let records = rows.filter(row => row.status === status && row.record)
    .map(row => ({ ...row.record, reviewVersion: reviewVersion(row) }));
  if (withHints) records = await communityDuplicateHints(env, records, records, status === 'pending');
  const items = records
    .filter(Boolean)
    .map(r => toAdminEntry(env, r, status))
    .sort((a, b) => sortTime(status, a) - sortTime(status, b));
  return attachAdminAuthors(env, items);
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
      const cat = normCategoryName((item.category || [])[0]);
      categories[cat] = (categories[cat] || 0) + 1;
    }
  }
  const likes = await getCommunityLikesStats(env, allItems);
  const dataNotice = groups.find(group => group.dataNotice)?.dataNotice;
  return json({ ok: true, counts, categories, nsfw, images, total, likes, generatedAt: Date.now(),
    ...(usesProductionCatalog(env) && { previewCatalog: true }), ...(dataNotice && { dataNotice }) });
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

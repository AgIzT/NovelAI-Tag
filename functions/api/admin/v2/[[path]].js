'use strict';

// 新后台接口（site/admin.html）。只在存储开关为 d1 时可用：r2 / freeze 下回 409，页面提示继续用旧后台。
// 反馈保存与删除、受保护图片、待入典导出仍走旧接口（/api/admin/feedback-*、community/asset、community/nominations）。

import { json, err, requireAdmin, requireStorage, cleanLine, toAdminEntry } from '../../../_lib.js';
import { previewMerge, mergeSubmissions, splitSubmission } from '../../../_community-merge.js';
import { storeMode } from '../../../_store.js';
import { adminModels } from '../../../_ai-models.js';
import { adminTranslations } from '../../../_zh-words.js';
import { adminFeedbackList } from '../../../_feedback-list.js';
import { styleReviewIndex } from '../../../_admin-style-reviews.js';
import { moderationStatus, countRelayFailedHolds, requestModerationRerun, MODERATION_NSFW_PROTOCOL } from '../../../_community-moderation.js';
import { invalidateCommunityPublicCache, readNsfwZoneSettings, writeNsfwZoneSettings } from '../../../_community-hub.js';
import { COMMUNITY_MUTATIONS, runCommunityMutation, setModerationMode, rebuildPublicList, reviewVersion } from '../../../_admin-community.js';
import { readAdminReturnSources, editAdminReturnSources } from '../../../_admin-return-sources.js';
import { logOp as writeOp, listOps } from '../../../_admin-ops.js';
import {
  overview, listFilters, listSubmissions, readSubmission, readReviewResults, readStyleReviewItems, search, accountDetail, listAccounts, linkCandidates, linkToAccount, unlinkFromAccount,
  decorate, feedbackTabCounts, topicSummary, listAmendments, aiResultFilters, listAiResults, uidStatus, changeUid, publicSyncSummary,
} from '../../../_admin-v2.js';
import { decideAmendment, readAmendmentSettings, writeAmendmentSettings } from '../../../_community-amendment.js';

const NOT_D1 = '新后台在存储切到 D1 后启用，切换前继续用旧后台';
const FEEDBACK_STATUSES = new Set(['pending', 'resolved', 'ignored']);
const logOp = (env, entry) => writeOp(env, { ...entry, source: 'v2' });

async function guard(context, fresh = false) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const noStorage = requireStorage(context.env);
  if (noStorage) return noStorage;
  return checkD1(context.env, fresh);
}

async function checkD1(env, fresh) {
  const mode = await storeMode(env, { fresh });
  if (mode !== 'd1') return json({ ok: false, error: NOT_D1, storeMode: mode }, 409);
  return null;
}

export async function onRequestGet(context) {
  try {
    const blocked = await guard(context);
    if (blocked) return blocked;
    const { env } = context;
    const route = routeName(context);
    const params = new URL(context.request.url).searchParams;
    if (route === 'return-sources') return json({ ok: true, ...await readAdminReturnSources(env, params.get('id')) });
    if (route === 'models') return await aiResponse(adminModels(env,route,null,params));
    if (route === 'translations' || route === 'translations/words') return await aiResponse(adminTranslations(env,route,null,params));
    if (route === 'overview') return json({ ok: true, ...await overview(env), generatedAt: Date.now() });
    if (route === 'style-reviews') {
      const data = params.has('ids') ? await readStyleReviewItems(env, params.get('ids').split(',')) : await styleReviewIndex(env);
      return json({ ok: true, ...data });
    }
    if (route === 'submissions') {
      const filters = listFilters(params);
      if (filters.error) return err(filters.error);
      return json({ ok: true, ...await listSubmissions(env, filters) });
    }
    if (route === 'ai-results') {
      const filters = aiResultFilters(params);
      if (filters.error) return err(filters.error);
      return json({ ok: true, ...await listAiResults(env, filters) });
    }
    if (route === 'submission') {
      const found = await readSubmission(env, String(params.get('id') || ''), params.get('checkPublic') === '1');
      return found ? json({ ok: true, ...found }) : err('这篇投稿不存在或已永久删除', 404);
    }
    if (route === 'review-results') {
      return json({ ok: true, ...await readReviewResults(env, String(params.get('ids') || '').split(',')) });
    }
    if (route === 'merge-preview') {
      const ids = [...params.getAll('id'), ...String(params.get('ids') || '').split(',')].filter(Boolean);
      const preview = await previewMerge(env, ids, (record, status) => toAdminEntry(env, record, status));
      const decorated = await decorate(env, preview.members);
      return json({ ok: true, ...preview, members: decorated.map((item, index) => ({ ...item, effectiveImages: preview.members[index].effectiveImages })) });
    }
    if (route === 'search') return json({ ok: true, ...await search(env, params.get('q')) });
    if (route === 'account') return json({ ok: true, ...await accountDetail(env, params.get('q')) });
    if (route === 'accounts') {
      return json({ ok: true, ...await listAccounts(env, { q: params.get('q'), offset: params.get('offset'), limit: params.get('limit'),
        confirm: params.get('confirm') === '1' }) });
    }
    if (route === 'uid') return json({ ok: true, ...await uidStatus(env, params.get('uid'), params.get('to')) });
    if (route === 'link-candidates') return json({ ok: true, items: await linkCandidates(env, params.get('q')) });
    if (route === 'public-sync') return json({ ok: true, publicSync: await publicSyncSummary(env) });
    if (route === 'ops') return json({ ok: true, items: await listOps(env, params.get('limit')) });
    if (route === 'moderation') return json({ ok: true, ...await moderationSummary(env) });
    if (route === 'amendments') return json({ ok: true, ...await listAmendments(env) });
    if (route === 'amendment-moderation') return json({ ok: true, amendmentModeration: await amendmentSummary(env) });
    if (route === 'nsfw-zone') return json({ ok: true, nsfwZone: await nsfwZoneSummary(env) });
    if (route === 'topic') return json({ ok: true, ...await topicSummary(env) });
    if (route === 'feedback') {
      const status = String(params.get('status') || 'pending');
      if (!FEEDBACK_STATUSES.has(status)) return err('反馈状态无效');
      const [page, counts] = await Promise.all([
        adminFeedbackList(env, status, { cursor: String(params.get('cursor') || '') }),
        feedbackTabCounts(env),
      ]);
      return json({ ok: true, status, ...page, counts });
    }
    return err('未知管理接口', 404);
  } catch (error) {
    return failure(error);
  }
}

export async function onRequestPost(context) {
  try {
    const blocked = await guard(context, true);
    if (blocked) return blocked;
    const { env } = context;
    let body;
    try { body = await context.request.json(); } catch { return err('请求格式错误'); }
    // 请求体可能晚到。开关变化后，不能写设置，也不能继续清理上一次留下的墓碑。
    const changed = await checkD1(env, true);
    if (changed) return changed;
    body = body && typeof body === 'object' ? body : {};
    const route = routeName(context);
    if (route.startsWith('models/')) return await aiResponse(adminModels(env,route,body));
    if (route.startsWith('translations/')) return await aiResponse(adminTranslations(env,route,body));
    if (route === 'return-sources') return json({ ok: true, ...await editAdminReturnSources(env, body) });
    if (route.startsWith('submissions/')) {
      const action = route.slice('submissions/'.length);
      if (!COMMUNITY_MUTATIONS.has(action) || action === 'topic') return err('未知管理操作', 404);
      const data = await runCommunityMutation(env, action, body, 'v2');
      return json({ ok: true, ...await withOwners(env, data) });
    }
    // 合并、拆回的操作记录和记录本身同批写入（见 _community-merge.js），这里不再另记。
    if (route === 'merge' || route === 'split') {
      const result = route === 'merge' ? await mergeSubmissions(env, body) : await splitSubmission(env, body);
      const items = await decorate(env, [result.target, ...result.sources].map(row => ({
        ...toAdminEntry(env, row.record, row.status), reviewVersion: reviewVersion(row),
      })));
      return json({ ok: true, item: items[0], items, ...(result.warning && { warning: result.warning }) });
    }
    if (route === 'link') {
      const result = await linkToAccount(env, body.uid, Array.isArray(body.ids) ? body.ids : [], body);
      if (result.linked.length) {
        await logOp(env, { action: 'link', target: result.linked.length === 1 ? result.linked[0] : '',
          summary: `关联${result.linked.map(id => `「${result.titles[id] || id}」`).join('')}到 UID ${result.account.uid}`,
          detail: { uid: result.account.uid, ids: result.linked } });
      }
      return json({ ok: true, ...result });
    }
    if (route === 'unlink') {
      const result = await unlinkFromAccount(env, body.uid, body.id, body.confirmation);
      await logOp(env, { action: 'unlink', target: result.id,
        summary: `解除「${result.title || result.id}」和 UID ${result.account.uid} 的关联`, detail: { uid: result.account.uid } });
      return json({ ok: true, ...result });
    }
    if (route === 'uid') {
      const result = await changeUid(env, body.uid, body.to, { reuse: body.reuse === true, confirmation: body.confirmation });
      const owner = result.account.named ? `「${result.account.name}」的` : '';
      await logOp(env, { action: 'uid', summary: `把${owner} UID ${result.from} 改为 ${result.to}`, detail: { from: result.from, to: result.to } });
      return json({ ok: true, ...result });
    }
    if (route === 'moderation') {
      await setModerationMode(env, cleanLine(body.mode, 20), 'v2');
      return json({ ok: true, ...await moderationSummary(env) });
    }
    if (route === 'moderation/rerun') {
      const ids = await requestModerationRerun(env);
      if (ids.length) {
        await logOp(env, { action: 'moderation-rerun', target: ids.length === 1 ? ids[0] : '',
          summary: `重新机审 ${ids.length} 篇因中转站断线转人工的稿`, detail: { ids } });
      }
      return json({ ok: true, rerun: ids, ...await moderationSummary(env) });
    }
    if (route === 'amendments/approve' || route === 'amendments/reject') {
      const decision = route.endsWith('approve') ? 'approve' : 'reject';
      const record = await decideAmendment(env, { id: body.id, amendmentId: body.amendmentId, decision, reason: body.reason,
        artworkReviewed: body.artworkReviewed === true });
      await logOp(env, { action: 'amendment-' + decision, target: record.id,
        summary: `${decision === 'approve' ? '通过' : '退回'}「${record.title || record.id}」的修改`,
        detail: decision === 'reject' ? { reason: cleanLine(body.reason, 200) } : {} });
      return json({ ok: true, id: record.id, ...await listAmendments(env) });
    }
    if (route === 'amendment-moderation') {
      const settings = await writeAmendmentSettings(env.STRINGS_BUCKET, cleanLine(body.mode, 20));
      await logOp(env, { action: 'amendment-moderation',
        summary: `修改审切换为「${{ off: '关', shadow: '只给建议', enforce: '自动处理' }[settings.mode]}」` });
      return json({ ok: true, amendmentModeration: await amendmentSummary(env) });
    }
    if (route === 'nsfw-zone') {
      const settings = await writeNsfwZoneSettings(env.STRINGS_BUCKET, body.enabled);
      await invalidateCommunityPublicCache(env);
      await logOp(env, { action: 'nsfw-zone', summary: settings.enabled ? '开放 NSFW 区' : '关闭 NSFW 区' });
      return json({ ok: true, nsfwZone: await nsfwZoneSummary(env) });
    }
    if (route === 'topic') return json({ ok: true, ...await runCommunityMutation(env, 'topic', body, 'v2') });
    if (route === 'rebuild') {
      await rebuildPublicList(env, 'v2');
      return json({ ok: true });
    }
    return err('未知管理操作', 404);
  } catch (error) {
    return failure(error);
  }
}

// 修改审和投稿机审是同一个服务，在线状态看同一份心跳。
async function amendmentSummary(env) {
  const [{ etag: _etag, ...settings }, moderation] = await Promise.all([readAmendmentSettings(env.STRINGS_BUCKET), moderationStatus(env)]);
  return { ...settings, online: moderation.online };
}

// serverReady：机审服务认得 NSFW 区规则（协议 3）。没升级时 NSFW 稿全部人工审核。
async function nsfwZoneSummary(env) {
  const [{ etag: _etag, ...settings }, moderation] = await Promise.all([readNsfwZoneSettings(env.STRINGS_BUCKET), moderationStatus(env)]);
  return { ...settings, serverReady: Number(moderation.heartbeat?.protocol) >= MODERATION_NSFW_PROTOCOL };
}

async function moderationSummary(env) {
  const [moderation, relayHeld] = await Promise.all([moderationStatus(env), countRelayFailedHolds(env)]);
  return { moderation, relayHeld };
}

// 保存后前端用返回的条目覆盖本地那一条，所以带上所属账号。
async function withOwners(env, data) {
  if (data.item) {
    const [item] = await decorate(env, [data.item]);
    return { ...data, item };
  }
  if (Array.isArray(data.succeeded)) {
    const items = await decorate(env, data.succeeded.map(entry => entry.item).filter(Boolean));
    const byId = new Map(items.map(item => [item.id, item]));
    return { ...data, succeeded: data.succeeded.map(entry => (byId.has(entry.id) ? { ...entry, item: byId.get(entry.id) } : entry)) };
  }
  return data;
}

// 不把执行器或数据库返回的正文交给浏览器。
async function aiResponse(result) {
  try { return json({ ok:true,...await result }); }
  catch (error) {
    if (error?.aiError) return err(error.message,error.status);
    return err(/no such table/i.test(String(error?.message))
      ? '模型与翻译功能尚未完成数据库迁移' : '模型管理暂不可用，请刷新核对结果',503);
  }
}

function failure(error) {
  const status = Number(error?.status) || 503;
  if (status >= 500) console.error(JSON.stringify({ message: 'admin v2 failed', error: String(error?.message || error) }));
  return json({ ok: false, error: error?.message || '操作失败', ...(error?.resetPagination && { resetPagination: true }),
    ...(Array.isArray(error?.problems) && { problems: error.problems }) }, status);
}

function routeName(context) {
  const raw = context.params && context.params.path;
  const parts = Array.isArray(raw) ? raw : (raw == null ? [] : String(raw).split('/'));
  return parts.filter(Boolean).join('/');
}

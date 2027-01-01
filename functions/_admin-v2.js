'use strict';

// 新后台（site/admin.html）的查询：列表、计数、搜索、账号与关联。只在存储开关为 d1 时用，直接查 COMMUNITY_DB 的
// submissions / feedback 表；账号在 USER_DB，两个库不跨库联查，先查一边再拿 id 去另一边。

import {
  COMMUNITY_STATUSES, COMMUNITY_CATEGORIES, normalizeCommunityRecord, toAdminEntry, toEntry, communityDuplicateHints, validId,
  resolveCommunityCategory, normCategoryName, categoryQueryValues, PARAMS_VIAS,
} from './_lib.js';
import { normalizeEmail, emailHash, accountsReady, uidRange, readMailUsage } from './_account.js';
import { effectiveDisplayName, validateDisplayName } from '../site/assets/app/account-profile.js';
import { linkSubmissions, attachAdminAuthors } from './_account-submissions.js';
import { communityLikesAvailable, getCommunityLikesStats, rateIdentifier, verifyIdentifier } from './_engagements.js';
import { reviewVersion } from './_admin-community.js';
import { moderationStatus } from './_community-moderation.js';
import { readTopic, invalidateCommunityPublicCache } from './_community-hub.js';
import { listAmendmentRecords } from './_store.js';
import { readAmendmentSettings } from './_community-amendment.js';
import { mergeLock } from './_community-merge.js';
import { filterReturnSources } from './_community-return-sources.js';
import { readPublicSync } from './_community-public-sync.js';

export const PAGE_SIZE = 60;
const ACCOUNT_PAGE = 50;
const IN_CHUNK = 90;
const MODERATION_FILTERS = new Set(['hold', 'approve', 'reject', 'none']);
// 这几档属于「进行中」；其余（含没写、写错、不属于当前分组的）一律按「待查看」算，与 sanitizeAdminFeedbackRecord 一致。
const STARTED_PROGRESS = ['accepted', 'investigating', 'in_progress', 'verifying', 'deferred'];

const db = env => env.COMMUNITY_DB;
const userDb = env => (env.USER_DB && typeof env.USER_DB.prepare === 'function' ? env.USER_DB : null);
const catalog = env => env.ACCOUNT_SUBMISSION_CATALOG || null;
const num = value => Math.max(0, Math.floor(Number(value) || 0));

function parse(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

const likeTerm = q => `%${String(q).replace(/[\\%_]/g, char => '\\' + char)}%`;

function chunks(list, size = IN_CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/* ---- 所属账号 ---- */

// id → { uid, name, emailMasked, via, linkedAt, deleting }。没绑账号库返回空表。
export async function ownersFor(env, ids) {
  const users = userDb(env);
  const owners = new Map();
  if (!users || !ids.length) return owners;
  for (const part of chunks([...new Set(ids)])) {
    const { results } = await users.prepare(`
      SELECT o.submission_id AS id, o.via, o.linked_at, o.user_id, n.uid, u.email_masked, d.mode AS deleting, p.display_name
      FROM submission_owners AS o
      LEFT JOIN account_numbers AS n ON n.user_id = o.user_id
      LEFT JOIN users AS u ON u.id = o.user_id
      LEFT JOIN account_deletions AS d ON d.user_id = o.user_id
      LEFT JOIN account_profiles AS p ON p.user_id = o.user_id
      WHERE o.submission_id IN (${part.map(() => '?').join(', ')}) AND (o.catalog IS NULL OR o.catalog = ?)
    `).bind(...part, catalog(env)).all();
    for (const row of results) {
      const uid = row.uid == null ? null : Number(row.uid);
      owners.set(row.id, { uid, ...accountName(row.display_name, uid), emailMasked: String(row.email_masked || ''),
        via: String(row.via || ''), linkedAt: num(row.linked_at), deleting: Boolean(row.deleting) });
    }
  }
  return owners;
}

// 后台条目：toAdminEntry 再补所属账号、是否带作者凭据（新程序上线后的投稿才有，有凭据的作者能自己认领）。
// 署名与旧审核页一致：账号资料同步的作者带 authorUid、显示账号名；注销中的转匿名。
// 已并进套图的稿另带 mergeLocked：套图还在、还认它，就只能到套图那里拆回（界面据此不显示恢复、永久删除）。
export async function decorate(env, items) {
  const list = await attachAdminAuthors(env, items.filter(Boolean));
  const [owners, locks] = await Promise.all([
    ownersFor(env, list.map(item => item.id)),
    Promise.all(list.map(item => (item.mergedInto && item.status === 'deleted' ? mergeLock(env, item) : null))),
  ]);
  return list.map((item, index) => ({ ...item, owner: owners.get(item.id) || null, ...(locks[index] && { mergeLocked: true }) }));
}

// 行 → 规范化记录。重复图提示要用记录里的 contentHash，toAdminEntry 之后就没有了，所以分两步。
function rowRecord(row) {
  const record = parse(row.record);
  return record ? { ...normalizeCommunityRecord(record, row.status), reviewVersion: reviewVersion(row) } : null;
}

function toItem(env, rec) {
  return { ...toAdminEntry(env, rec, rec.status), hasOwnerToken: Boolean(rec.ownerDigest) };
}

function adminItem(env, row) {
  const rec = rowRecord(row);
  return rec ? toItem(env, rec) : null;
}

// 待审稿查重：本批之间、以及和已公开稿比图片摘要。
async function withHints(env, records, status) {
  return status === 'pending' && records.length ? communityDuplicateHints(env, records, records, true) : records;
}

// 重复图提示里的 id 换成标题，前端直接显示「和已公开的『…』是同一张图」。
async function duplicateTitles(env, items) {
  const ids = [...new Set(items.flatMap(item => (item.duplicateImages || []).flatMap(dup => dup.ids)))];
  const titles = {};
  for (const part of chunks(ids)) {
    const { results } = await db(env).prepare(`SELECT id, title, status FROM submissions WHERE id IN (${part.map(() => '?').join(', ')})`)
      .bind(...part).all();
    for (const row of results) titles[row.id] = { title: row.title, status: row.status };
  }
  return titles;
}

/* ---- 投稿列表 ---- */

export function listFilters(params) {
  const status = String(params.get('status') || 'pending');
  if (!COMMUNITY_STATUSES.includes(status)) return { error: '内容状态无效' };
  const category = String(params.get('category') || '');
  const nsfw = String(params.get('nsfw') || '');
  const moderation = String(params.get('moderation') || '');
  const flag = String(params.get('flag') || '');
  const sort = params.get('sort');
  return {
    status,
    category: resolveCommunityCategory(category),
    nsfw: ['sfw', 'nsfw'].includes(nsfw) ? nsfw : '',
    moderation: MODERATION_FILTERS.has(moderation) ? moderation : '',
    flag: ['featured', 'unfeatured', 'nominate'].includes(flag) ||
      (status === 'approved' && !sort && ['returnOnly', 'gallery'].includes(flag)) ? flag : '',
    original: params.get('original') === '1',
    sort: status === 'approved' && ['published', 'oldest', 'likes'].includes(sort) ? sort : '',
    q: String(params.get('q') || '').trim().slice(0, 80),
    offset: Math.min(100000, num(params.get('offset'))),
    limit: Math.min(100, Math.max(1, num(params.get('limit')) || PAGE_SIZE)),
  };
}

function searchClause(q) {
  if (!q) return { sql: '', binds: [] };
  const term = likeTerm(q);
  return {
    sql: " AND (id = ? OR title LIKE ? ESCAPE '\\' OR submitter LIKE ? ESCAPE '\\' OR record LIKE ? ESCAPE '\\')",
    binds: [q, term, term, term],
  };
}

export async function listSubmissions(env, filters) {
  const where = ['purged_at = 0', 'status = ?'];
  const binds = [filters.status];
  if (filters.category) {
    const values = categoryQueryValues(filters.category);
    where.push(`category IN (${values.map(() => '?').join(', ')})`);
    binds.push(...values);
  }
  if (filters.nsfw) { where.push('nsfw = ?'); binds.push(filters.nsfw === 'nsfw' ? 1 : 0); }
  if (filters.moderation) { where.push('moderation = ?'); binds.push(filters.moderation === 'none' ? '' : filters.moderation); }
  // 精选页按公开时间翻页。点星会更新 updated_at，不能让刚选过的稿因此跑到第一页。
  const gallery = !!filters.sort;
  if (gallery) where.push('withdrawn_at = 0');
  // 精选给整篇加星，套图须逐张有已验证参数。先筛再统计页签、分页，只查已公开版本的 images。
  if (gallery && filters.original) {
    where.push(`image_count > 0 AND image_count = (
      SELECT COUNT(*) FROM json_each(submissions.record, '$.images') AS im
      WHERE im.type = 'object' AND json_type(im.value, '$.params.verified') = 'true'
        AND json_type(im.value, '$.params.tampered') IS NOT 'true'
        AND json_extract(im.value, '$.params.via') IN (${PARAMS_VIAS.map(() => '?').join(', ')})
        AND trim(json_extract(im.value, '$.params.source')) <> ''
        AND (json_extract(im.value, '$.key') <> '' OR json_extract(im.value, '$.file') <> '')
    )`);
    binds.push(...PARAMS_VIAS);
  }
  const search = searchClause(filters.q);
  const scope = where.join(' AND ') + search.sql;
  if (filters.flag === 'unfeatured') where.push('featured = 0');
  if (filters.flag === 'featured') where.push('featured = 1');
  if (filters.flag === 'nominate') where.push('nominate = 1');
  if (filters.flag === 'returnOnly') where.push("json_type(record, '$.returnOnly') = 'true'");
  if (filters.flag === 'gallery') where.push("json_type(record, '$.returnOnly') IS NOT 'true'");
  const condition = where.join(' AND ') + search.sql;
  const likes = gallery && communityLikesAvailable(env);
  const likeField = likes ? `, COALESCE((SELECT like_count FROM engagement_stats
    WHERE scope = 'community' AND kind = 'like' AND item_id = submissions.id), 0) AS likes` : '';
  const published = 'COALESCE(NULLIF(published_at, 0), created_at)';
  const order = gallery
    ? `ORDER BY ${likes && filters.sort === 'likes' ? 'likes DESC, ' : ''}${published} ${filters.sort === 'oldest' ? 'ASC' : 'DESC'}, id`
    : filters.status === 'pending'
    ? "ORDER BY (moderation = 'hold') DESC, created_at ASC, id"
    : 'ORDER BY updated_at DESC, id';
  // 同一组搜索和筛选只统计一次，页签计数覆盖所有页。
  const totals = gallery
    ? `SELECT COUNT(*) AS n, SUM(featured) AS featured, SUM(nominate) AS nominate FROM submissions WHERE ${scope}`
    : `SELECT COUNT(*) AS n FROM submissions WHERE ${condition}`;
  const [page, total, counts] = await db(env).batch([
    db(env).prepare(`SELECT id, status, revision, record${likeField} FROM submissions WHERE ${condition} ${order} LIMIT ? OFFSET ?`)
      .bind(...binds, ...search.binds, filters.limit, filters.offset),
    db(env).prepare(totals).bind(...binds, ...search.binds),
    db(env).prepare('SELECT status, COUNT(*) AS n FROM submissions WHERE purged_at = 0 GROUP BY status'),
  ]);
  const records = await withHints(env, page.results.map(rowRecord).filter(Boolean), filters.status);
  const items = records.map(rec => toItem(env, rec));
  const decorated = await decorate(env, items);
  const row = total.results[0];
  const all = num(row?.n);
  const featured = num(row?.featured);
  const groups = { all, featured, unfeatured: all - featured, nominate: num(row?.nominate) };
  const n = gallery && filters.flag ? groups[filters.flag] : all;
  return {
    items: decorated,
    ...(gallery && { groups }),
    ...(likes && { likes: Object.fromEntries(page.results.map(item => [item.id, num(item.likes)])) }),
    total: n,
    offset: filters.offset,
    nextOffset: filters.offset + decorated.length < n ? filters.offset + filters.limit : null,
    counts: statusCounts(counts.results),
    duplicates: await duplicateTitles(env, items),
  };
}

/* ---- 机审结果：自动处理档下 AI 自己通过、退回的稿，一处看（2026-12-07） ---- */

export const AI_VIEWS = ['reject', 'approve', 'hold', 'zone', 'overturned'];
const AI_APPLIED = "json_extract(record, '$.moderation.applied')";
const AI_APPEALED = "COALESCE(json_extract(record, '$.appeal.at'), 0) > 0";
const AI_CHECKED = "COALESCE(json_extract(record, '$.moderation.checkedAt'), 0)";
// 作者请求复审时机审结论换成转人工，原来的退回只留在 appeal 里，所以「AI 退回」也认 appeal。
const AI_VIEW_SQL = {
  reject: `(${AI_APPLIED} = 'reject' OR ${AI_APPEALED})`,
  approve: `${AI_APPLIED} = 'approve'`,
  hold: "(status = 'pending' AND moderation = 'hold')",
  zone: "COALESCE(json_extract(record, '$.zoneMovedAt'), 0) > 0",
  overturned: `(((${AI_APPLIED} = 'reject' OR ${AI_APPEALED}) AND status = 'approved')`
    + ` OR (${AI_APPLIED} = 'approve' AND status IN ('hidden', 'rejected', 'deleted')))`,
};

export function aiResultFilters(params) {
  const view = String(params.get('view') || 'reject');
  if (!AI_VIEWS.includes(view)) return { error: '机审结果分组无效' };
  return {
    view,
    since: num(params.get('since')),
    offset: Math.min(100000, num(params.get('offset'))),
    limit: Math.min(100, Math.max(1, num(params.get('limit')) || PAGE_SIZE)),
  };
}

// 按机审时间倒序；counts 是同一时间范围里五组各几篇。
export async function listAiResults(env, filters) {
  const base = `purged_at = 0 AND ${AI_CHECKED} >= ?`;
  const d = db(env);
  const [page, ...counts] = await d.batch([
    d.prepare(`SELECT id, status, revision, record FROM submissions WHERE ${base} AND ${AI_VIEW_SQL[filters.view]}
      ORDER BY ${AI_CHECKED} DESC, id LIMIT ? OFFSET ?`).bind(filters.since, filters.limit, filters.offset),
    ...AI_VIEWS.map(view => d.prepare(`SELECT COUNT(*) AS n FROM submissions WHERE ${base} AND ${AI_VIEW_SQL[view]}`).bind(filters.since)),
  ]);
  const items = await decorate(env, page.results.map(row => adminItem(env, row)).filter(Boolean));
  const tally = Object.fromEntries(AI_VIEWS.map((view, index) => [view, num(counts[index].results[0]?.n)]));
  const total = tally[filters.view];
  return {
    items, total, counts: tally, offset: filters.offset,
    nextOffset: filters.offset + items.length < total ? filters.offset + filters.limit : null,
  };
}

/* ---- 作品修改（已公开作品改标题、话题标签、创作说明，审过才替换） ---- */

// 作者请求过人工复审的排最前，其次机审转人工或建议退回的，再按提交先后。
export async function listAmendments(env) {
  const records = (await listAmendmentRecords(env)).map(record => normalizeCommunityRecord(record, 'approved')).filter(rec => rec.amendment);
  const rank = rec => rec.amendment.appeal ? 0 : ['hold', 'reject'].includes(rec.amendment.moderation?.decision) ? 1 : 2;
  records.sort((a, b) => rank(a) - rank(b) || a.amendment.at - b.amendment.at);
  const items = await decorate(env, records.map(rec => {
    const item = toItem(env, rec);
    if (rec.amendment.artwork) {
      const proposal = toItem(env, { ...rec, ...rec.amendment.artwork, amendment: undefined });
      item.amendment.artwork.images = proposal.images;
    }
    return item;
  }));
  const settings = await readAmendmentSettings(env.STRINGS_BUCKET);
  return { items, total: items.length, mode: settings.mode };
}

export async function amendmentCount(env) {
  const row = await db(env).prepare(`SELECT COUNT(*) AS n FROM submissions WHERE purged_at = 0 AND status = 'approved'
    AND json_extract(record, '$.amendment.state') = 'pending'`).first();
  return num(row?.n);
}

function statusCounts(rows) {
  const counts = Object.fromEntries(COMMUNITY_STATUSES.map(status => [status, 0]));
  for (const row of rows) if (row.status in counts) counts[row.status] = num(row.n);
  return counts;
}

export async function readSubmission(env, id, checkPublic = false) {
  if (!validId(id)) return null;
  const row = await db(env).prepare('SELECT id, status, record, revision FROM submissions WHERE id = ? AND purged_at = 0').bind(id).first();
  if (!row) return null;
  const rec = rowRecord(row);
  if (!rec) return null;
  const items = (await withHints(env, [rec], row.status)).map(record => toItem(env, record));
  const [item] = await decorate(env, items);
  const result = { item, duplicates: await duplicateTitles(env, items) };
  if (checkPublic) result.publicSynced = (await syncedIds(env, [row])).includes(id);
  return result;
}

// 多画风提醒只读取已公开的绘集稿。复用审阅版本和账号署名，不读取待审队列。
export async function readStyleReviewItems(env, ids) {
  const wanted = [...new Set(ids)];
  if (!wanted.length || wanted.length > PAGE_SIZE || !wanted.every(validId)) {
    throw Object.assign(new Error('返图编号无效'), { status: 400 });
  }
  const { results } = await db(env).prepare(
    "SELECT id, status, record, revision FROM submissions WHERE purged_at = 0 AND withdrawn_at = 0"
    + " AND status = 'approved' AND anonymized_at = 0 AND json_type(record,'$.returnOnly') IS NOT 'true'"
    + " AND json_type(record,'$.styleOriginal') IS NOT 'object' AND json_type(record,'$.moderation.styleReview.series') = 'text'"
    + " AND json_type(record,'$.merge') IS NOT 'object' AND json_extract(record,'$.mergedInto') IS NULL"
    + " AND id IN (" + wanted.map(() => '?').join(',') + ')'
  ).bind(...wanted).all();
  const items = results.map(rowRecord).filter(Boolean).map(rec => toItem(env, rec));
  return { items: await decorate(env, items) };
}

// 设置页同时核对 R2 标记，避免把被旧程序覆盖或缺失的快照显示成「已同步」。
export async function publicSyncSummary(env) {
  const state = await readPublicSync(env);
  if (!state) return { tracked: false };
  const head = await env.STRINGS_BUCKET.head('community/community.json');
  const verified = Number(head?.customMetadata?.publicVersion) === state.publishedVersion;
  return { tracked: true, pending: state.pending || !verified, changed: state.changed, publishedAt: state.publishedAt };
}

// 只在保存结果不明时读取汇总，整批共用一次 R2。公开稿比对完整投影，非公开稿确认没有残留。
async function syncedIds(env, rows) {
  const [snapshot, sync] = await Promise.all([env.STRINGS_BUCKET.get('community/community.json'), readPublicSync(env)]);
  const { entries, entryAliases } = snapshot ? await snapshot.json() : { entries: [] };
  if (!Array.isArray(entries)) return [];
  const projected = new Map();
  for (const row of rows) {
    const record = parse(row.record);
    if (record && !record.withdrawnAt && row.status === 'approved') projected.set(row.id, toEntry(env, record));
  }
  // 和公开汇总一样过滤已失效、被合并或不在同区的返图来源。保留原始快照用于比对。
  const byId = new Map(entries.map(item => [item.id, item]));
  if ([...projected.values()].some(item => item.returnSourceIds)) {
    filterReturnSources(entries.map(item => projected.get(item.id) || { ...item }), entryAliases);
  }
  return rows.filter(row => {
    if (row.status !== 'approved') return !byId.has(row.id);
    return !sync?.hidden.has(row.id) && projected.has(row.id) && JSON.stringify(byId.get(row.id)) === JSON.stringify(projected.get(row.id));
  }).map(row => row.id);
}

export async function readReviewResults(env, ids) {
  const wanted = [...new Set(ids)];
  if (!wanted.length || wanted.length > 100 || !wanted.every(validId)) throw Object.assign(new Error('投稿编号无效'), { status: 400 });
  const rows = [];
  for (const part of chunks(wanted)) {
    const result = await db(env).prepare(`SELECT id, status, record, revision FROM submissions
      WHERE purged_at = 0 AND id IN (${part.map(() => '?').join(', ')})`).bind(...part).all();
    rows.push(...result.results);
  }
  const items = await decorate(env, rows.map(row => adminItem(env, row)));
  const seen = new Set(rows.map(row => row.id));
  return { items, publicSynced: await syncedIds(env, rows), missing: wanted.filter(id => !seen.has(id)) };
}

/* ---- 总览 ---- */

export async function overview(env, now = Date.now()) {
  const d = db(env);
  const [statusRows, categoryRows, totals, feedbackRows, holdRow, likeItems, aiRejectRow] = await d.batch([
    d.prepare('SELECT status, COUNT(*) AS n FROM submissions WHERE purged_at = 0 GROUP BY status'),
    d.prepare("SELECT category, COUNT(*) AS n FROM submissions WHERE purged_at = 0 AND status = 'approved' GROUP BY category"),
    d.prepare('SELECT COALESCE(SUM(nsfw), 0) AS nsfw, COALESCE(SUM(image_count), 0) AS images, COUNT(*) AS total FROM submissions WHERE purged_at = 0'),
    d.prepare(`SELECT status, SUM(CASE WHEN status = 'pending' AND progress_status NOT IN (${STARTED_PROGRESS.map(() => '?').join(', ')})
      THEN 1 ELSE 0 END) AS unread, COUNT(*) AS n FROM feedback WHERE purged_at = 0 GROUP BY status`).bind(...STARTED_PROGRESS),
    d.prepare("SELECT COUNT(*) AS n FROM submissions WHERE purged_at = 0 AND status = 'pending' AND moderation = 'hold'"),
    d.prepare('SELECT id, title, status, category FROM submissions WHERE purged_at = 0'),
    d.prepare(`SELECT COUNT(*) AS n FROM submissions WHERE purged_at = 0 AND ${AI_CHECKED} >= ? AND ${AI_VIEW_SQL.reject}`)
      .bind(now - 7 * 86400000),
  ]);
  const categories = Object.fromEntries(COMMUNITY_CATEGORIES.map(cat => [cat, 0]));
  for (const row of categoryRows.results) {
    const cat = normCategoryName(row.category);
    categories[cat] = (categories[cat] || 0) + num(row.n);
  }
  const [likes, moderation, accounts, amendments] = await Promise.all([
    getCommunityLikesStats(env, likeItems.results.map(row => ({ ...row, category: [normCategoryName(row.category)] })), now),
    moderationStatus(env),
    accountOverview(env, now),
    amendmentCount(env),
  ]);
  return {
    submissions: { counts: statusCounts(statusRows.results), categories, nsfw: num(totals.results[0]?.nsfw),
      images: num(totals.results[0]?.images), total: num(totals.results[0]?.total), hold: num(holdRow.results[0]?.n), amendments,
      aiRejectedWeek: num(aiRejectRow.results[0]?.n) },
    feedback: feedbackCounts(feedbackRows.results),
    likes, moderation, accounts,
  };
}

function feedbackCounts(rows) {
  const counts = { pending: 0, resolved: 0, ignored: 0, unread: 0 };
  for (const row of rows) {
    if (row.status in counts) counts[row.status] = num(row.n);
    counts.unread += num(row.unread);
  }
  return counts;
}

export async function feedbackTabCounts(env) {
  const { results } = await db(env).prepare(`SELECT status, SUM(CASE WHEN status = 'pending' AND progress_status NOT IN
    (${STARTED_PROGRESS.map(() => '?').join(', ')}) THEN 1 ELSE 0 END) AS unread, COUNT(*) AS n FROM feedback WHERE purged_at = 0 GROUP BY status`)
    .bind(...STARTED_PROGRESS).all();
  return feedbackCounts(results);
}

async function accountOverview(env, now) {
  const users = userDb(env);
  if (!users || !accountsReady(env)) return { enabled: false };
  const [registered, linked, sequence] = await users.batch([
    users.prepare('SELECT COUNT(*) AS n FROM users'),
    users.prepare('SELECT COUNT(*) AS n FROM submission_owners WHERE catalog IS NULL OR catalog = ?').bind(catalog(env)),
    users.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers'"),
  ]);
  const range = uidRange(env);
  const next = Math.max(range?.first || 1, num(sequence.results[0]?.seq) + 1);
  return {
    enabled: true,
    registered: num(registered.results[0]?.n),
    linked: num(linked.results[0]?.n),
    mail: await readMailUsage(env, now),
    range: range ? { first: range.first, last: range.last, remaining: Math.max(0, range.last - next + 1) } : null,
  };
}

/* ---- 账号 ---- */

const ACCOUNT_COLUMNS = 'u.id, u.email_masked, u.created_at, n.uid, d.mode AS deleting, p.display_name';
const ACCOUNT_FROM = `FROM users AS u LEFT JOIN account_numbers AS n ON n.user_id = u.id
  LEFT JOIN account_deletions AS d ON d.user_id = u.id LEFT JOIN account_profiles AS p ON p.user_id = u.id`;
const ACCOUNT_BASE = `SELECT ${ACCOUNT_COLUMNS} ${ACCOUNT_FROM}`;

// 账号名称与前台署名一致：没起名（或存的名称不合规）的显示「用户 #UID」，named 为 false。
function accountName(displayName, uid) {
  const check = validateDisplayName(displayName || '');
  const custom = check.ok ? check.value : '';
  return { name: effectiveDisplayName(custom, uid), named: Boolean(custom) };
}

function accountFromRow(row) {
  const uid = row.uid == null ? null : Number(row.uid);
  return { userId: String(row.id), uid, ...accountName(row.display_name, uid), emailMasked: String(row.email_masked),
    createdAt: num(row.created_at), deleting: Boolean(row.deleting) };
}

// 「用户 #10023」「#10023」也按 UID 认，方便照着前台署名查。
const uidQuery = q => /^(?:用户\s*)?#?\s*(\d{1,12})$/.exec(q)?.[1] || '';

// 纯数字按 UID 查，带 @ 按邮箱查（服务端算摘要，不存明文）。返回 { account } 或 { miss }。
export async function lookupAccount(env, query) {
  const users = userDb(env);
  if (!users || !accountsReady(env)) return { miss: '账号功能没有开启' };
  const q = String(query || '').trim();
  let row = null;
  if (uidQuery(q)) {
    row = await users.prepare(`${ACCOUNT_BASE} WHERE n.uid = ?`).bind(Number(uidQuery(q))).first();
    if (!row) return { miss: `没有 UID ${uidQuery(q)} 的账号` };
  } else if (q.includes('@')) {
    const email = normalizeEmail(q);
    if (!email) return { miss: '邮箱格式不对' };
    row = await users.prepare(`${ACCOUNT_BASE} WHERE u.email_hash = ?`).bind(await emailHash(env, email)).first();
    if (!row) return { miss: '没有这个邮箱的账号' };
  } else {
    return { miss: '输入 UID 或邮箱' };
  }
  return { account: accountFromRow(row) };
}

const publicAccount = ({ userId, ...account }) => account;

// 号码会复用。确认标识只在后台短期有效，绑定当时看到的账号资料、内部身份和当前目录。
const ACCOUNT_CONFIRMATION = 'admin-account-confirm-v1';
const confirmationData = (env, account, expires) => JSON.stringify([catalog(env), account, expires]);
async function confirmedAccount(env, account) {
  const result = publicAccount(account);
  if (account.deleting || !account.uid) return result;
  const expires = Date.now() + 15 * 60 * 1000;
  const proof = await rateIdentifier(env.ACCOUNT_SECRET, ACCOUNT_CONFIRMATION, confirmationData(env, account, expires));
  return { ...result, confirmation: expires + '.' + proof };
}

async function requireConfirmation(env, account, confirmation) {
  const match = /^(\d{13})\.([a-zA-Z0-9_-]{43})$/.exec(String(confirmation || ''));
  if (!match || Number(match[1]) <= Date.now() || !await verifyIdentifier(env.ACCOUNT_SECRET, ACCOUNT_CONFIRMATION,
    confirmationData(env, account, Number(match[1])), match[2])) {
    throw uidError('账号已变化或确认已过期，请重新选择账号并确认', 409);
  }
}

// 全部账号：新注册的在前，一页 50 个。q 按名称包含查，也认 UID（含「用户 #UID」）和完整邮箱；
// 默认名称没有存进库，「用户」两个字查不出没起名的账号，要查就输 UID。
export async function listAccounts(env, { q = '', offset = 0, limit = ACCOUNT_PAGE, confirm = false } = {}) {
  const users = userDb(env);
  if (!users || !accountsReady(env)) return { enabled: false, items: [], total: 0, nextOffset: null };
  const text = String(q || '').trim().slice(0, 80);
  const where = [];
  const binds = [];
  if (text) {
    where.push("p.display_name LIKE ? ESCAPE '\\'");
    binds.push(likeTerm(text));
    if (uidQuery(text)) { where.push('n.uid = ?'); binds.push(Number(uidQuery(text))); }
    const email = text.includes('@') ? normalizeEmail(text) : '';
    if (email) { where.push('u.email_hash = ?'); binds.push(await emailHash(env, email)); }
  }
  const filter = where.length ? ` WHERE ${where.join(' OR ')}` : '';
  const size = Math.min(ACCOUNT_PAGE, Math.max(1, num(limit) || ACCOUNT_PAGE));
  const start = num(offset);
  const [rows, count] = await users.batch([
    users.prepare(`SELECT ${ACCOUNT_COLUMNS}, (SELECT COUNT(*) FROM submission_owners AS o
      WHERE o.user_id = u.id AND (o.catalog IS NULL OR o.catalog = ?)) AS owned ${ACCOUNT_FROM}${filter}
      ORDER BY u.created_at DESC, n.uid DESC, u.id LIMIT ? OFFSET ?`).bind(catalog(env), ...binds, size, start),
    users.prepare(`SELECT COUNT(*) AS n ${ACCOUNT_FROM}${filter}`).bind(...binds),
  ]);
  const total = num(count.results[0]?.n);
  const items = await Promise.all(rows.results.map(async row => {
    const account = accountFromRow(row);
    return { ...(confirm ? await confirmedAccount(env, account) : publicAccount(account)), owned: num(row.owned) };
  }));
  return { enabled: true, items, total, nextOffset: start + items.length < total ? start + items.length : null };
}

/* ---- 改 UID：把预留的小号给指定账号 ---- */

const uidError = (message, status) => Object.assign(new Error(message), { status });

// 看一个号能不能给。state：free 没人用过；used 以前有人用过、现在空着；taken 有人在用；same 就是现在的号；
// out 超出能给的范围。能给的是号段起点以前、以及已经发到的号：再往后的会自动发给新注册，给出去会撞号。
// 登录、收藏、投稿和喜欢都按内部 user_id 认人，UID 只存在 account_numbers 一处。
async function checkUid(env, uid, wanted) {
  const found = await lookupAccount(env, String(uid ?? ''));
  if (!found.account) throw uidError(found.miss, 404);
  const text = String(wanted ?? '').trim();
  const to = /^\d{1,8}$/.test(text) ? Number(text) : 0;
  const users = userDb(env);
  let sequence, holder, retired;
  try {
    [sequence, holder, retired] = await users.batch([
      users.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers'"),
      users.prepare(`${ACCOUNT_BASE} WHERE n.uid = ?`).bind(to),
      users.prepare('SELECT uid FROM retired_numbers WHERE uid = ?').bind(to),
    ]);
  } catch (error) {
    if (!/no such table/i.test(String(error?.message || error))) throw error;
    throw uidError('账号库还没升级，先运行「账号数据库迁移」', 503);
  }
  const last = Math.max((uidRange(env)?.first || 1) - 1, num(sequence.results[0]?.seq));
  const base = { found, to, last };
  if (to < 1 || to > last) return { ...base, state: 'out' };
  if (to === found.account.uid) return { ...base, state: 'same' };
  if (holder.results[0]) return { ...base, state: 'taken', holder: publicAccount(accountFromRow(holder.results[0])) };
  return { ...base, state: retired.results[0] ? 'used' : 'free' };
}

// 给接口用：去掉内部 user id。
export async function uidStatus(env, uid, wanted) {
  const { found, ...status } = await checkUid(env, uid, wanted);
  return { account: publicAccount(found.account), ...status };
}

// 改号。reuse：后台已经看到「以前有人用过」，仍然要用。换下来的旧号由触发器记进 retired_numbers。
export async function changeUid(env, uid, wanted, { reuse = false, confirmation } = {}) {
  const status = await checkUid(env, uid, wanted);
  const { account } = status.found;
  const { to } = status;
  if (account.deleting) throw uidError('账号正在注销，不能改 UID', 409);
  if (status.state === 'out') throw uidError(`填 1 到 ${status.last} 之间的号`, 400);
  if (status.state === 'same') throw uidError(`现在就是 UID ${to}`, 400);
  if (status.state === 'taken') throw uidError(`UID ${to} 已有人在用`, 409);
  if (status.state === 'used' && !reuse) throw uidError(`UID ${to} 以前有人用过，确认后再改`, 409);
  await requireConfirmation(env, account, confirmation);
  const users = userDb(env);
  // 核对和改号在同一句里：期间号被占、账号又改过号或开始注销，就一行也不改。
  const { results } = await users.prepare(`UPDATE account_numbers SET uid = ? WHERE user_id = ? AND uid = ?
    AND NOT EXISTS (SELECT 1 FROM account_numbers WHERE uid = ?)
    AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ?) RETURNING uid`)
    .bind(to, account.userId, account.uid, to, account.userId).all();
  if (!results.length) throw uidError('账号或号码刚有变化，没有改，重新打开账号再试', 409);
  await invalidateCommunityPublicCache(env);
  const after = await lookupAccount(env, String(to));
  return { from: account.uid, to, account: publicAccount(after.account) };
}

// 名下投稿：关联行按关联时间倒序；投稿已永久删除的也列出来，方便解除。
export async function accountDetail(env, query) {
  const found = await lookupAccount(env, query);
  if (!found.account) return found;
  const { results: links } = await userDb(env).prepare(`
    SELECT submission_id AS id, via, linked_at FROM submission_owners
    WHERE user_id = ? AND (catalog IS NULL OR catalog = ?) ORDER BY linked_at DESC, submission_id DESC
  `).bind(found.account.userId, catalog(env)).all();
  const rows = new Map();
  for (const part of chunks(links.map(link => link.id))) {
    const { results } = await db(env).prepare(`SELECT id, status, record, revision FROM submissions WHERE purged_at = 0 AND id IN (${part.map(() => '?').join(', ')})`)
      .bind(...part).all();
    for (const row of results) rows.set(row.id, row);
  }
  const submissions = links.map(link => {
    const row = rows.get(link.id);
    const item = row ? adminItem(env, row) : null;
    return { ...(item ? summaryItem(item) : { id: link.id, title: '', status: 'purged' }), via: String(link.via), linkedAt: num(link.linked_at) };
  });
  return { account: await confirmedAccount(env, found.account), submissions };
}

// 列表、关联对话框、账号页只要这些字段。
function summaryItem(item) {
  const cover = item.images[item.coverIndex] || item.images[0] || null;
  return { id: item.id, title: item.title, status: item.status, reviewVersion: item.reviewVersion, submitter: item.submitter, authorUrl: item.authorUrl,
    category: item.category, nsfw: item.nsfw, createdAt: item.createdAt, withdrawnAt: Number(item.withdrawnAt) || 0,
    anonymizedAt: Number(item.anonymizedAt) || 0, hasOwnerToken: item.hasOwnerToken,
    ...(item.anonymous ? { anonymous: true } : {}), ...(item.accountByline === true ? { accountByline: true } : {}),
    cover: cover ? { file: cover.file, width: cover.width, height: cover.height } : null };
}

export async function linkCandidates(env, query) {
  const search = searchClause(String(query || '').trim().slice(0, 80));
  const { results } = await db(env).prepare(`SELECT id, status, record, revision FROM submissions
    WHERE purged_at = 0 AND status <> 'deleted'${search.sql} ORDER BY created_at ASC, id LIMIT 300`).bind(...search.binds).all();
  const items = await decorate(env, results.map(row => adminItem(env, row)).filter(Boolean).map(summaryItem));
  items.sort((a, b) => (a.owner ? 1 : 0) - (b.owner ? 1 : 0) || a.createdAt - b.createdAt);
  return items.slice(0, 50);
}

/* ---- 全局搜索 ---- */

export async function search(env, query) {
  const q = String(query || '').trim().slice(0, 80);
  if (!q) return { submissions: [], feedback: [], account: null };
  const sub = searchClause(q);
  const term = likeTerm(q);
  const [subs, feedback] = await db(env).batch([
    db(env).prepare(`SELECT id, status, title FROM submissions WHERE purged_at = 0${sub.sql} ORDER BY updated_at DESC, id LIMIT 6`)
      .bind(...sub.binds),
    db(env).prepare(`SELECT id, status, record FROM feedback WHERE purged_at = 0 AND (id = ? OR record LIKE ? ESCAPE '\\')
      ORDER BY sort_time DESC, id LIMIT 4`).bind(q, term),
  ]);
  const account = uidQuery(q) || q.includes('@') ? (await lookupAccount(env, q)).account : null;
  return {
    submissions: subs.results.map(row => ({ id: row.id, status: row.status, title: row.title })),
    feedback: feedback.results.map(row => {
      const record = parse(row.record) || {};
      return { id: row.id, status: row.status, progressStatus: String(record.progressStatus || ''),
        description: String(record.description || '').slice(0, 60) };
    }),
    account: account ? publicAccount(account) : null,
  };
}

/* ---- 关联与解除 ---- */

const linkError = (message, status) => Object.assign(new Error(message), { status });

async function linkRows(env, ids, includeRecord = false) {
  const rows = new Map();
  for (const part of chunks(ids)) {
    const { results } = await db(env).prepare(`SELECT id, title, revision${includeRecord ? ', status, record' : ''} FROM submissions
      WHERE purged_at = 0 AND id IN (${part.map(() => '?').join(', ')})`)
      .bind(...part).all();
    for (const row of results) rows.set(row.id, row);
  }
  return rows;
}

// 游客稿关联或解除后，署名可能从匿名变成账号名，也可能保留原署名。按后台列表的相同规则投影。
async function linkAuthors(env, rows) {
  const items = [...rows.values()].map(row => adminItem(env, row)).filter(Boolean);
  return Object.fromEntries((await attachAdminAuthors(env, items)).map(item => [item.id, {
    reviewVersion: item.reviewVersion, authorUid: item.authorUid || null, anonymous: !!item.anonymous,
    submitter: item.submitter || '', authorUrl: item.authorUrl || '', authorAvatar: item.authorAvatar || '',
  }]));
}

// 两个 D1 库不能共用事务。只补偿本次 INSERT RETURNING 的行，完整比对当时写入的每一列。
async function undoLinks(env, account, receipts, ids) {
  if (!ids.length) return;
  const users = userDb(env);
  try {
    await users.batch(ids.map(id => users.prepare(`DELETE FROM submission_owners WHERE submission_id = ? AND user_id = ?
      AND via = 'admin' AND linked_at = ? AND catalog IS ?`).bind(id, account.userId, receipts.get(id).linkedAt, catalog(env))));
    await invalidateCommunityPublicCache(env);
  } catch {
    throw linkError('关联已变化，自动撤回结果未确认，请刷新核对稿件和账号归属', 503);
  }
}

export async function linkToAccount(env, uid, ids, { confirmation, expectedReviewVersions } = {}) {
  const found = await lookupAccount(env, String(uid));
  if (!found.account) throw linkError(found.miss, 404);
  const account = found.account;
  if (account.deleting) throw linkError('账号正在注销，不能关联', 409);
  const wanted = [...new Set(ids.map(String))].filter(validId).slice(0, 50);
  if (!wanted.length) throw linkError('选择要关联的投稿', 400);
  await requireConfirmation(env, account, confirmation);
  const before = await ownersFor(env, wanted);
  const rows = await linkRows(env, wanted);
  const blocked = [];
  const eligible = [];
  for (const id of wanted) {
    const owner = before.get(id);
    if (!rows.has(id)) blocked.push({ id, reason: 'missing', message: '投稿不存在或已永久删除' });
    else if (owner && owner.uid !== account.uid) blocked.push({ id, reason: 'other', message: `已在 UID ${owner.uid ?? '?'} 下，先解除才能改` });
    else if (owner) blocked.push({ id, reason: 'already', message: '已在这个账号下' });
    else if (expectedReviewVersions?.[id] !== reviewVersion(rows.get(id))) throw linkError('投稿已变化，请重新选择投稿并确认', 409);
    else eligible.push(id);
  }
  const receipts = new Map();
  let current, owners;
  try {
    await linkSubmissions(env, eligible, account.userId, 'admin', account.uid, receipts);
    current = await linkRows(env, wanted, true);
    owners = await ownersFor(env, wanted);
  } catch {
    // 提交后丢回执、核对中断时，不能推断哪些行可以撤回，也不能自动补写。
    await invalidateCommunityPublicCache(env).catch(() => {});
    throw linkError('关联结果未确认，请刷新账号归属再操作', 503);
  }
  const linked = [];
  const stale = [];
  for (const id of eligible) {
    const owner = owners.get(id);
    const receipt = receipts.get(id);
    if (!receipt && owner?.uid === account.uid) blocked.push({ id, reason: 'already', message: '已在这个账号下' });
    else if (!receipt && owner) blocked.push({ id, reason: 'other', message: '刚被别的账号认领' });
    else if (receipt && current.get(id)?.revision === rows.get(id).revision && owner?.uid === account.uid
      && !owner.deleting && owner.via === 'admin' && owner.linkedAt === receipt.linkedAt) linked.push(id);
    else {
      if (receipt) stale.push(id);
      blocked.push({ id, reason: 'changed', message: '投稿或账号已变化，请刷新后重新确认' });
    }
  }
  if (stale.length) {
    await undoLinks(env, account, receipts, stale);
    owners = await ownersFor(env, wanted);
  }
  return { account: publicAccount(account), linked, blocked, titles: Object.fromEntries([...rows].map(([id, row]) => [id, row.title])),
    owners: Object.fromEntries(owners), authors: await linkAuthors(env, current) };
}

export async function unlinkFromAccount(env, uid, id, confirmation) {
  if (!validId(String(id || ''))) throw linkError('无效的投稿 id', 400);
  const found = await lookupAccount(env, String(uid));
  if (!found.account) throw linkError(found.miss, 404);
  if (found.account.deleting) throw linkError('账号正在注销，等注销处理完再改', 409);
  await requireConfirmation(env, found.account, confirmation);
  const { results } = await userDb(env).prepare(`DELETE FROM submission_owners WHERE submission_id = ? AND user_id = ?
    AND (catalog IS NULL OR catalog = ?)
    AND EXISTS (SELECT 1 FROM account_numbers WHERE user_id = submission_owners.user_id AND uid = ?)
    AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = submission_owners.user_id)
    RETURNING submission_id`).bind(id, found.account.userId, catalog(env), found.account.uid).all();
  if (!results.length) throw linkError('这篇投稿不在这个账号下', 404);
  await invalidateCommunityPublicCache(env);
  const current = await linkRows(env, [id], true);
  return { account: publicAccount(found.account), id, title: String(current.get(id)?.title || ''), authors: await linkAuthors(env, current) };
}

/* ---- 征集话题 ---- */

// 本期话题和带这个标签的投稿数（待审与已公开）。
export async function topicSummary(env) {
  const topic = await readTopic(env.STRINGS_BUCKET);
  const tagged = topic.tag ? await db(env).prepare(`SELECT COUNT(*) AS n FROM submissions AS s WHERE s.purged_at = 0
    AND s.status IN ('pending', 'approved') AND EXISTS (SELECT 1 FROM json_each(s.record, '$.tags') WHERE value = ?)`).bind(topic.tag).first('n') : 0;
  return { topic, tagged: num(tagged) };
}

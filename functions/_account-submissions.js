import { accountsReady, isSameOriginWrite, readSession } from './_account.js';
import { publicAuthorFromRow } from './_account-profile.js';
import { enabledFlag } from './_engagements.js';
import { invalidateCommunityPublicCache, safeForActivity, zoneNsfwEntry } from './_community-hub.js';
import { ownerReceipt, withdrawSubmission } from './_community-owner.js';
import { ownerReviewStage } from './_community-moderation.js';
import { findCommunityRecord, hasPublicHistory, imageUrl, normalizeImageFile, rebuildCommunityAfterWrite, recoverLegacyPublicHistory,
  writeCommunityRecord } from './_lib.js';
import { communityEntryId } from '../site/assets/community/constants.js';
import { requireWritable } from './_store.js';

const AUTHOR_QUERY_BATCH = 80;

export async function submissionSession(env, request) {
  return accountsReady(env) && isSameOriginWrite(request) ? readSession(env, request) : null;
}

export async function submissionOwner(env, id) {
  return env.USER_DB.prepare('SELECT user_id FROM submission_owners WHERE submission_id = ? AND (catalog IS NULL OR catalog = ?)')
    .bind(id, env.ACCOUNT_SUBMISSION_CATALOG || null).first('user_id');
}

// 归属账号和关联方式（submit 登录投稿 / claim 作者认领 / admin 后台关联）。没有归属返回 null。
export async function submissionOwnerLink(env, id) {
  const row = await env.USER_DB.prepare('SELECT user_id, via FROM submission_owners WHERE submission_id = ? AND (catalog IS NULL OR catalog = ?)')
    .bind(id, env.ACCOUNT_SUBMISSION_CATALOG || null).first();
  return row ? { userId: row.user_id, via: row.via || '' } : null;
}

// 在同一事务检查归属。注销可能在读会话后完成，所以插入还要检查用户存在。
export async function linkSubmissions(env, ids, userId, via, expectedUid = null, receipts = null) {
  if (!ids.length) return new Map();
  const db = env.USER_DB;
  const placeholders = ids.map(() => '?').join(', ');
  const catalog = env.ACCOUNT_SUBMISSION_CATALOG || null;
  // 后台跨库复核只能补偿本次实际插入的关联。已由同一账号认领的行不在 RETURNING 中。
  const collect = via === 'admin' && expectedUid != null && receipts instanceof Map;
  const results = await db.batch([
    db.prepare(`
      WITH links(id) AS (VALUES ${ids.map(() => '(?)').join(', ')})
      INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog)
      SELECT links.id, users.id, ?, ?, ? FROM links, users WHERE users.id = ?
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM account_numbers WHERE user_id = users.id AND uid = ?))
      ON CONFLICT (submission_id) DO NOTHING
      ${collect ? 'RETURNING submission_id, linked_at' : ''}
    `).bind(...ids, Date.now(), via, catalog, userId, expectedUid, expectedUid),
    db.prepare(`
      SELECT submission_id, user_id FROM submission_owners WHERE submission_id IN (${placeholders})
        AND (catalog IS NULL OR catalog = ?)
    `).bind(...ids, catalog),
  ]);
  if (collect) for (const row of results[0].results) receipts.set(row.submission_id, { linkedAt: row.linked_at });
  if (via !== 'submit') await invalidateCommunityPublicCache(env);
  return new Map(results.at(-1).results.map(row => [row.submission_id, row.user_id]));
}

// nsfwZone：NSFW 区开着时作者能看到自己 NSFW 稿的封面，前端再按成人开关决定是否显示。
// 已并进套图的稿照常给封面：它只是换到套图里公开，没有下架。
export async function accountSubmission(env, found, mode = 'off', amendmentMode = 'off', nsfwZone = false) {
  const receipt = ownerReceipt(found, await ownerReviewStage(found, mode), amendmentMode, mode);
  const record = found.record;
  const cover = record.images[record.coverIndex];
  const nsfw = !safeForActivity(record);
  const showCover = (!nsfw || (nsfwZone === true && zoneNsfwEntry(record))) && ['pending', 'approved', 'merged'].includes(receipt.status) && cover;
  return { ...receipt, createdAt: record.createdAt, nsfw,
    ...(record.nsfw && Number(record.zoneMovedAt) > 0 && { zoneMovedAt: Number(record.zoneMovedAt) }),
    thumbnail: showCover ? (cover.key ? imageUrl(env, cover.key) : normalizeImageFile(cover.file)) : '' };
}

// 注销时不撤回：清掉署名和主页链接，稿件留在原状态。已撤回的稿子不再改。
// 返回 true 表示公开列表里可能有它，需要重建。
export async function anonymizeSubmission(env, found, now = Date.now()) {
  if (found.record.withdrawnAt) return false;
  found = await recoverLegacyPublicHistory(env, found);
  if (!found.record.anonymizedAt || found.record.submitter || found.record.authorUrl) {
    await writeCommunityRecord(env, found.status,
      { ...found.record, anonymizedAt: found.record.anonymizedAt || now, updatedAt: now }, found);
  }
  // 上一次可能已保存匿名状态但未更新公开列表，重试仍需重建。
  return found.status === 'approved' || hasPublicHistory(found.record);
}

// 注销前逐批处理账号下的投稿：mode 为 withdraw 撤回，anonymize 转匿名。
// 公开列表同步成功后游标才前进。遇到 R2 故障时保留账号和全部关联供重试。
export async function settleAccountBatch(env, userId, afterId, mode) {
  const { results } = await env.USER_DB.prepare(
    'SELECT submission_id, catalog FROM submission_owners WHERE user_id = ? AND submission_id > ? ORDER BY submission_id LIMIT 5'
  ).bind(userId, afterId).all();
  const page = results.slice(0, 4);
  if (!page.length) return { count: 0, next: '' };
  if (!env.STRINGS_BUCKET) throw new Error('community storage unavailable');
  const catalogs = new Map([[env.ACCOUNT_SUBMISSION_CATALOG || null, env]]);
  if (env.ACCOUNT_SUBMISSION_CATALOG === 'production') {
    const peerBucket = env.ACCOUNT_PEER_STRINGS_BUCKET;
    const peerPublicBase = env.ACCOUNT_PEER_STRINGS_PUBLIC_BASE;
    if (peerBucket && peerPublicBase) {
      // 内测桶的稿件只在它自己的 R2 里，不读本站 D1 里的投稿表。
      catalogs.set('preview', { ...env, STRINGS_BUCKET: peerBucket, STRINGS_PUBLIC_BASE: peerPublicBase, ADMIN_TOKEN: undefined,
        COMMUNITY_DB: undefined });
    } else if (peerBucket || peerPublicBase || !enabledFlag(env.ACCOUNT_PREVIEW_CATALOG_RETIRED)) {
      throw new Error('preview community storage unavailable');
    }
  }
  if (page.some(({ catalog }) => catalog && !catalogs.has(catalog))) {
    throw new Error('submission catalog unavailable');
  }
  // 旧备份未收录的稿件不能算作已经处理。每批按涉及的存储核对，不能跨库推进注销游标。
  const targetsFor = catalog => catalog ? [catalogs.get(catalog)] : [...catalogs.values()];
  const modes = new Map();
  for (const target of new Set(page.flatMap(row => targetsFor(row.catalog)))) {
    modes.set(target, await requireWritable(target));
  }
  const syncPublic = new Set();
  try {
    for (const { submission_id: id, catalog } of page) {
      const targets = targetsFor(catalog);
      const matches = (await Promise.all(targets.map(async target => ({
        target, found: await findCommunityRecord(target, id),
      })))).filter(match => match.found);
      if (matches.length > 1) throw new Error('submission catalog is ambiguous');
      if (!matches.length) continue;
      const { target, found } = matches[0];
      if (mode === 'withdraw') {
        syncPublic.add(target);
        await withdrawSubmission(target, found);
      } else if (await anonymizeSubmission(target, found)) {
        syncPublic.add(target);
      }
    }
  } finally {
    const rebuilds = await Promise.allSettled([...syncPublic].map(rebuildCommunityAfterWrite));
    const failed = rebuilds.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  for (const [target, expected] of modes) await requireWritable(target, expected);
  return { count: page.length, next: results.length > page.length ? page.at(-1).submission_id : '' };
}

function isMissingProfileColumnOrTable(error) {
  return /no such (?:column:\s*(?:p\.)?author_url|table:\s*account_profiles)/i.test(String(error && error.message || error));
}

async function querySubmissionAuthorBatches(env, idList, mode = 'full') {
  const catalog = env.ACCOUNT_SUBMISSION_CATALOG || null;
  const hasProfile = mode !== 'uid_only';
  const profileColumns = hasProfile ? 'p.display_name, p.avatar_preset, p.avatar_id' : "'' AS display_name, NULL AS avatar_preset, NULL AS avatar_id";
  const authorUrl = mode === 'full' ? 'p.author_url' : "'' AS author_url";
  const statements = [];
  for (let offset = 0; offset < idList.length; offset += AUTHOR_QUERY_BATCH) {
    const part = idList.slice(offset, offset + AUTHOR_QUERY_BATCH);
    const placeholders = part.map(() => '?').join(', ');
    statements.push(env.USER_DB.prepare(`
      SELECT so.submission_id, so.user_id, so.via, n.uid, ${profileColumns}, ${authorUrl}, d.user_id IS NOT NULL AS deleting
      FROM submission_owners so
      LEFT JOIN account_numbers n ON n.user_id = so.user_id
      LEFT JOIN account_deletions d ON d.user_id = so.user_id
      ${hasProfile ? 'LEFT JOIN account_profiles p ON p.user_id = so.user_id' : ''}
      WHERE so.submission_id IN (${placeholders})
        AND (so.catalog IS NULL OR so.catalog = ?)
    `).bind(...part, catalog));
  }
  return env.USER_DB.batch(statements);
}

// 注销状态与账号归属同批读取，让尚未匿名化的 R2 快照也能立即停止公开署名。
async function readSubmissionAuthors(env, entries, includeProfile) {
  const authors = new Map();
  if (!accountsReady(env) || !Array.isArray(entries) || !entries.length) return authors;
  const ids = [...new Set(entries.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    // 匿名稿也要查：游客稿被认领或后台关联后改用账号署名。
    if (entry.anonymizedAt || entry.catalogSource === 'production-public') return [];
    const id = communityEntryId(entry.id);
    return id ? [id] : [];
  }))];
  if (!ids.length) return authors;
  let batches;
  try {
    batches = await querySubmissionAuthorBatches(env, ids, includeProfile ? 'full' : 'uid_only');
  } catch (error) {
    if (!isMissingProfileColumnOrTable(error)) {
      console.warn(JSON.stringify({ event: 'community_authors_read_failed', error: String(error?.message || error).slice(0, 200) }));
      return null;
    }
    try {
      batches = await querySubmissionAuthorBatches(env, ids, /no such table/i.test(String(error?.message || error)) ? 'uid_only' : 'no_url');
    } catch (fallbackError) {
      console.warn(JSON.stringify({ event: 'community_authors_fallback_failed', error: String(fallbackError?.message || fallbackError).slice(0, 200) }));
      return null;
    }
  }
  for (const batch of batches || []) {
    for (const row of batch?.results || []) {
      authors.set(row.submission_id, {
        userId: row.user_id,
        deleting: Boolean(row.deleting),
        linked: row.via !== 'submit',
        profile: includeProfile && !row.deleting ? publicAuthorFromRow(env, row) : null,
      });
    }
  }
  return authors;
}

const ANONYMOUS_AUTHOR = Object.freeze({ anonymous: true });

function submissionAuthor(entry, authors) {
  if (entry.anonymizedAt) return ANONYMOUS_AUTHOR;
  if (entry.catalogSource === 'production-public') return entry.anonymous ? ANONYMOUS_AUTHOR : null;
  // 归属库暂时不可读时，避免把还在注销的作品回退为历史署名。
  if (!authors) return ANONYMOUS_AUTHOR;
  const owner = authors.get(communityEntryId(entry.id));
  if (owner?.deleting) return ANONYMOUS_AUTHOR;
  // 作者认领或后台关联的稿（含游客匿名稿和旧署名稿）改用账号资料署名（2026-12-05 维护者定）。
  // 静态入典不读账号资料，这类稿在那里仍按原署名。
  if (owner?.linked && owner.profile) return owner.profile;
  if (entry.anonymous) return ANONYMOUS_AUTHOR;
  // 旧表单将空署名视为匿名，另填的公开主页仍沿用原地址。
  if (entry.accountByline === true) return owner?.profile || ANONYMOUS_AUTHOR;
  if (owner && !entry.submitter) return { anonymous: true, authorUrl: entry.authorUrl };
  return owner?.profile;
}

// 作者端只说明当前署名方式。原始投稿意图仍供编辑和历史判断，绝不把账号资料放进凭据回执。
export async function attachOwnerBylines(env, records, receipts) {
  const authors = await readSubmissionAuthors(env, records, true);
  records.forEach((record, index) => {
    const receipt = receipts[index];
    const author = submissionAuthor(record, authors);
    receipt.submittedAnonymous = receipt.anonymous;
    receipt.publicByline = !authors && !record.anonymizedAt ? 'unavailable'
      : author?.authorUid ? 'account' : author?.anonymous || !record.submitter ? 'anonymous' : 'custom';
    receipt.anonymous = receipt.publicByline === 'anonymous' || receipt.publicByline === 'unavailable';
  });
}

function applySubmissionAuthor(entry, author) {
  if (!author) return entry;
  const { authorUid: _uid, authorAvatar: _avatar, ...rest } = entry;
  if (author.anonymous) return { ...rest, submitter: '', authorUrl: author.authorUrl || '' };
  const { authorAvatar, ...byline } = author;
  return { ...rest, ...byline, ...(authorAvatar ? { authorAvatar } : {}) };
}

export async function attachPublicAuthorsWithStatus(env, entries) {
  if (!Array.isArray(entries) || !entries.length) return { entries: [], complete: true };
  const authors = await readSubmissionAuthors(env, entries, true);
  return {
    complete: authors !== null,
    entries: entries.map(entry => {
      if (!entry || typeof entry !== 'object') return entry;
      const { anonymous: _anonymous, anonymizedAt: _deleted, accountByline: _mode, ...base } = entry;
      // 游客稿可能在发布后被认领或由后台关联。即使一方匿名，也按归属去掉自己给自己的返图。
      // 账号 ID 只在本次批量查询的映射里比较。查询异常时暂不展示未经核对的关系。
      if (Array.isArray(base.returnSourceIds) && entry.catalogSource !== 'production-public') {
        const owner = authors?.get(communityEntryId(entry.id))?.userId;
        if (!authors) base.returnSourceIds = [];
        else if (owner) base.returnSourceIds = base.returnSourceIds.filter(id => authors.get(id)?.userId !== owner);
        if (!base.returnSourceIds.length) {
          delete base.returnSourceIds;
          delete base.returnUpdatedAt;
        }
      }
      return applySubmissionAuthor(base, submissionAuthor(entry, authors));
    }),
  };
}

export async function attachPublicAuthors(env, entries) {
  return (await attachPublicAuthorsWithStatus(env, entries)).entries;
}

export async function attachAdminAuthors(env, items, { includeProfile = true } = {}) {
  if (!Array.isArray(items) || !items.length) return [];
  const authors = await readSubmissionAuthors(env, items, includeProfile);
  // 静态入典需保留正确的历史署名，等归属库恢复后再重试。
  if (!authors && !includeProfile) return null;
  return items.map(item => {
    if (!item || typeof item !== 'object') return item;
    const author = submissionAuthor(item, authors);
    const projected = applySubmissionAuthor(item, author);
    if (author?.anonymous) return { ...projected, anonymous: true };
    // 关联后的游客稿改用账号署名，后台不再标成匿名。
    if (author?.authorUid) {
      const { anonymous: _anonymous, ...named } = projected;
      return named;
    }
    return projected;
  });
}

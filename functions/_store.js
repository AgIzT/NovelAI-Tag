'use strict';

// 投稿与反馈记录的存储入口。按 COMMUNITY_DB.store_settings 的 community_store 分派：
//   r2      读写 R2 权威记录（_record-store.js，旧实现）
//   freeze  旧后台核对 R2 备份，暂停写入，备份不得作为公开或账号授权依据
//   d1      读写 D1 的 submissions / feedback 表（0009 迁移）
// 旧站缺少绑定或 0009 时兼容 R2。已跟踪的桶若丢失开关，拒绝把旧 R2 重新当成权威。

import { readCanonical, writeCanonical, listRecordMetadata, readListedRecords, countPendingRecords,
  deleteLegacyRecords, canonicalKey, storageError } from './_record-store.js';
import { cleanRecordMarkers } from './_record-index.js';
import { COMMUNITY_PUBLIC_KEY, checkPublicProgress, missingPublicSync, rememberPublicTracking, trackedPublicBucket, requireUntrackedPublication } from './_community-public-sync.js';

export const STORE_MODES = Object.freeze(['r2', 'freeze', 'd1']);
const MODE_TTL_MS = 1000;
const modeCache = new WeakMap();

const HASH_RE = /^[a-f0-9]{64}$/;

const KINDS = {
  community: {
    table: 'submissions',
    statuses: ['pending', 'approved', 'hidden', 'rejected', 'deleted'],
    columns: submissionColumns,
  },
  feedback: {
    table: 'feedback',
    statuses: ['pending', 'resolved', 'ignored'],
    columns: feedbackColumns,
  },
};

function kindOf(kind) {
  const config = KINDS[kind];
  if (!config) throw new Error(`Unknown record kind: ${kind}`);
  return config;
}

function database(env) {
  const db = env?.COMMUNITY_DB;
  return db && typeof db.prepare === 'function' && typeof db.batch === 'function' ? db : null;
}

async function readSetting(env, fresh = false) {
  const db = database(env);
  if (!db) return null;
  const cached = modeCache.get(env);
  if (!fresh && cached?.db === db && Date.now() - cached.at < MODE_TTL_MS) return cached;
  let value, missingTable = false;
  try {
    value = await db.prepare("SELECT value FROM store_settings WHERE name = 'community_store'").first('value');
  } catch (error) {
    if (!/no such table:\s*(?:main\.)?store_settings\b/i.test(String(error?.message || error))) {
      throw storageError('存储开关暂时读不到，稍后再试');
    }
    missingTable = true;
  }
  const setting = { db, mode: STORE_MODES.includes(value) ? value : null, missingTable, at: Date.now() };
  modeCache.set(env, setting);
  return setting;
}

// 只有在缺绑定、缺开关时才查询聚合头。明确切回 R2 的站点不受旧版本标记影响。
export async function storeMode(env, { fresh = false } = {}) {
  const setting = await readSetting(env, fresh);
  if (setting?.mode) return setting.mode;
  const bucket = env.STRINGS_BUCKET;
  if (!trackedPublicBucket(bucket)) {
    // 已绑定但未迁移的旧库仅在原开关缓存的一秒内复用检查结果。无绑定时没有可复用的开关。
    if (setting?.legacyBucket === bucket) return 'r2';
    if (!trackedPublicBucket(bucket, await bucket?.head?.(COMMUNITY_PUBLIC_KEY))) {
      if (setting) setting.legacyBucket = bucket;
      return 'r2';
    }
  }
  throw notAttempted('稿件存储暂时无法确认，稍后再试', 503);
}

// 只有 0009 之前且已验过聚合头的旧站能跳过进度查询。缺开关行、仅缺 0013 均不适用。
export function cachedLegacyStore(env) {
  const cached = modeCache.get(env);
  return cached?.missingTable && cached.db === database(env) && Date.now() - cached.at < MODE_TTL_MS
    && cached.legacyBucket === env.STRINGS_BUCKET && !trackedPublicBucket(env.STRINGS_BUCKET);
}

// 工具和测试改开关后立即生效；线上改开关最多 1 秒后各请求跟上。
export async function setStoreMode(env, mode, now = Date.now()) {
  if (!STORE_MODES.includes(mode)) throw new Error('存储开关只能是 r2、freeze 或 d1');
  await database(env).prepare(`
    INSERT INTO store_settings (name, value, updated_at) VALUES ('community_store', ?, ?)
    ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).bind(mode, now).run();
  modeCache.delete(env);
}

// canonicalNotAttempted：确定没写，调用方可以放心回收已传的图和占的名额。
export function frozenError() {
  return Object.assign(storageError('投稿和反馈正在维护，几分钟后再试', 503), { canonicalNotAttempted: true, frozen: true });
}

const notAttempted = (message, status) => Object.assign(storageError(message, status), { canonicalNotAttempted: true });

// 公开读取、传图、占名额、扣频率和写入前均不能借用上一请求的授权。
// 停写时供管理和迁移核对的旧记录不代表当前仍准许公开。
async function activeStoreMode(env, expected) {
  const mode = await storeMode(env, { fresh: true });
  if (mode === 'freeze') throw frozenError();
  if (expected && mode !== expected) throw notAttempted('存储刚切换，请刷新后重试', 409);
  return mode;
}
export { activeStoreMode as publicStoreMode, activeStoreMode as requireWritable };

// 墓碑重试可能跳过 writeRecord，跨库切换后不能凭旧墓碑清除共享的图片和互动。
export async function requireTombstoneStore(env, found) {
  const mode = await activeStoreMode(env);
  if (!found?.deleted || Boolean(found.d1) !== (mode === 'd1')) {
    throw notAttempted('存储刚切换，请刷新后重试', 409);
  }
  return mode;
}

/* ---- 对外接口：调用方只认这几个，不直接碰 R2 记录或 D1 表 ---- */

// 读一条记录，含永久删除留下的墓碑（deleted: true）。没有返回 null。
// 返回 { id, status, record, revision, deleted, canonical: true, ... }；D1 的另带 d1: true。
export async function readRecord(env, kind, id, { publicRead = false } = {}) {
  kindOf(kind);
  const mode = publicRead ? await activeStoreMode(env) : await storeMode(env);
  if (mode === 'd1') return d1Read(env, kind, id);
  return readCanonical(env.STRINGS_BUCKET, kind, id);
}

// found 是本次编辑实际读到的版本（新建传 null）。版本已变返回 409，不覆盖别人的写入。
export async function writeRecord(env, kind, id, found, payload) {
  kindOf(kind);
  const mode = await activeStoreMode(env);
  if (mode === 'd1') {
    if (found && !found.d1) throw notAttempted('存储刚切换，请刷新后重试', 409);
    return d1Write(env, kind, id, found, payload);
  }
  if (found?.d1) throw notAttempted('存储刚切换，请刷新后重试', 409);
  return writeCanonical(env.STRINGS_BUCKET, kind, id, found, payload);
}

// 按状态列出全部记录：[{ status, record }]，不含墓碑。
export async function listRecords(env, kind, statuses) {
  const config = kindOf(kind);
  const wanted = statuses.filter(status => config.statuses.includes(status));
  if (!wanted.length) return [];
  if (await storeMode(env) === 'd1') {
    const db = database(env);
    const { results } = await db.prepare(`
      SELECT status, record, revision FROM ${config.table}
      WHERE purged_at = 0 AND status IN (${wanted.map(() => '?').join(', ')})
    `).bind(...wanted).all();
    return results.map(row => ({ status: row.status, revision: row.revision, record: parseRecord(row.record) }));
  }
  const metadata = await listRecordMetadata(env.STRINGS_BUCKET, kind, wanted);
  return readListedRecords(env.STRINGS_BUCKET, metadata);
}

const APPROVED_RECORDS = "SELECT id, record FROM submissions WHERE status = 'approved' AND purged_at = 0 AND withdrawn_at = 0";

function publicationRecords(rows) {
  return rows.map(row => {
    const record = parseRecord(row.record);
    if (row.id !== record.id) throw storageError('记录正文不可读取，请核对存储后重试');
    return record;
  });
}

// 仅在进度或快照版本无法确认时读正文核对。与开关同一事务，不能退回旧 R2 记录。
export async function readApprovedForVerification(env, frozen = false) {
  const db = database(env);
  const [mode, rows] = await db.batch([
    db.prepare("SELECT value FROM store_settings WHERE name = 'community_store'"), db.prepare(APPROVED_RECORDS),
  ]);
  if (mode.results[0]?.value !== (frozen ? 'freeze' : 'd1')) throw storageError('公开列表存储已变化，请稍后重试');
  return publicationRecords(rows.results);
}

// 版本和正文必须是同一份快照。只在已切到 D1 且部署了 0013 时启用；
// 其它模式仍走旧的 listRecords，缺表以外的错误不能冒充兼容模式。
export async function readCommunityPublication(env, previous) {
  if (await storeMode(env) !== 'd1') return null;
  const db = database(env);
  let results;
  try {
    results = await db.batch([
      db.prepare(`SELECT version, published_version, (SELECT MAX(version) FROM community_public_changes) AS latest_change
        FROM community_public_sync WHERE singleton = 1
        AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'`),
      db.prepare(APPROVED_RECORDS),
    ]);
  } catch (error) {
    if (!missingPublicSync(error)) throw error;
    await requireUntrackedPublication(env, previous);
    return null;
  }
  const sync = results[0].results[0];
  if (!sync) throw storageError('公开列表同步状态已变化，请稍后重试');
  rememberPublicTracking(env.STRINGS_BUCKET);
  checkPublicProgress(sync, previous);
  const records = publicationRecords(results[1].results);
  return { version: sync.version, pending: sync.version > sync.published_version, records };
}

// 有待审修改的已公开投稿（record.amendment.state = pending）。D1 直接查 JSON，R2 扫一遍已公开记录。
export async function listAmendmentRecords(env) {
  if (await storeMode(env) === 'd1') {
    const { results } = await database(env).prepare(`
      SELECT record FROM submissions
      WHERE purged_at = 0 AND status = 'approved' AND json_extract(record, '$.amendment.state') = 'pending'
    `).all();
    return results.map(row => parseRecord(row.record)).filter(Boolean);
  }
  const records = await listRecords(env, 'community', ['approved']);
  return records.map(item => item.record).filter(record => record?.amendment?.state === 'pending');
}

// 待审条数，数到 limit 为止。
export async function countPending(env, kind, limit) {
  const config = kindOf(kind);
  if (await storeMode(env) === 'd1') {
    const count = await database(env).prepare(`SELECT COUNT(*) AS n FROM ${config.table} WHERE status = 'pending' AND purged_at = 0`).first('n');
    return Math.min(Number(count) || 0, limit);
  }
  return countPendingRecords(env.STRINGS_BUCKET, kind, limit);
}

// 当前版本号；没有记录返回 0。
export async function recordRevision(env, kind, id) {
  const config = kindOf(kind);
  if (await storeMode(env) === 'd1') {
    return Number(await database(env).prepare(`SELECT revision FROM ${config.table} WHERE id = ?`).bind(id).first('revision')) || 0;
  }
  const head = await env.STRINGS_BUCKET.head(canonicalKey(kind, id));
  return Number(head?.customMetadata?.revision) || 0;
}

// found 读到之后记录有没有再被改过（取受保护图片期间用）。
export async function recordUnchanged(env, kind, found) {
  if (found?.d1) {
    const row = await database(env).prepare(`SELECT revision, purged_at FROM ${kindOf(kind).table} WHERE id = ?
      AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'`).bind(found.id).first();
    return Boolean(row && !row.purged_at && row.revision === found.revision);
  }
  const head = await env.STRINGS_BUCKET.head(canonicalKey(kind, found.id));
  return head?.etag === found.etag && await activeStoreMode(env) === 'r2';
}

// 永久删除后的 R2 旧目录收尾；D1 里墓碑就是一行，没有可收的。
export async function cleanupTombstone(env, kind, found) {
  if (await requireTombstoneStore(env, found) === 'd1') return;
  await cleanRecordMarkers(env.STRINGS_BUCKET, kind, found);
}

export async function deleteLegacyCopies(env, kind, found, statuses) {
  if (await requireTombstoneStore(env, found) === 'd1') return;
  await deleteLegacyRecords(env.STRINGS_BUCKET, kind, found.id, statuses);
}

// 与 hashes 相同的已公开投稿（不含 excludeIds），每个摘要最多 6 篇。只在 d1 下可用，r2 返回 null。
export async function approvedDuplicateCandidates(env, hashes, excludeIds) {
  if (await storeMode(env) !== 'd1') return null;
  const list = [...hashes].filter(hash => HASH_RE.test(hash));
  if (!list.length) return [];
  const candidates = [];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const { results } = await database(env).prepare(`
      SELECT DISTINCT i.content_hash AS hash, i.submission_id AS id
      FROM submission_images AS i JOIN submissions AS s ON s.id = i.submission_id
      WHERE i.content_hash IN (${part.map(() => '?').join(', ')})
        AND s.status = 'approved' AND s.withdrawn_at = 0 AND s.purged_at = 0
      ORDER BY i.content_hash, s.created_at DESC
    `).bind(...part).all();
    const perHash = new Map();
    for (const { hash, id } of results) {
      if (excludeIds.has(id)) continue;
      const count = perHash.get(hash) || 0;
      if (count >= 6) continue;
      perHash.set(hash, count + 1);
      candidates.push({ id, images: [{ contentHash: hash }] });
    }
  }
  return candidates;
}

// 后台反馈列表：按排序时间倒序分页。
export async function listFeedbackPage(env, status, { offset = 0, limit = 200 } = {}) {
  const db = database(env);
  const [total, page] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE status = ? AND purged_at = 0").bind(status).first('n'),
    db.prepare(`
      SELECT status, record FROM feedback WHERE status = ? AND purged_at = 0
      ORDER BY sort_time DESC, id LIMIT ? OFFSET ?
    `).bind(status, limit, offset).all(),
  ]);
  return { total: Number(total) || 0, items: page.results.map(row => ({ status: row.status, record: parseRecord(row.record) })) };
}

// 公开进度页：勾了公开展示的反馈。
export async function listPublicFeedback(env) {
  const { results } = await database(env).prepare(`
    SELECT status, record FROM feedback WHERE public_visible = 1 AND purged_at = 0
  `).all();
  return results.map(row => ({ status: row.status, record: parseRecord(row.record) }));
}

/* ---- D1 实现 ---- */

function parseRecord(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* 落到下面报错 */ }
  throw storageError('记录正文不可读取，请核对存储后重试');
}

async function d1Read(env, kind, id) {
  const { table } = kindOf(kind);
  const row = await database(env).prepare(`SELECT id, status, revision, op_id, record, purged_at FROM ${table} WHERE id = ?`).bind(id).first();
  if (!row) return null;
  const base = { id: row.id, status: row.status, revision: row.revision, operationId: row.op_id, canonical: true, d1: true };
  if (row.purged_at) return { ...base, deleted: true };
  const record = parseRecord(row.record);
  if (record.id !== id) throw storageError('记录正文不可读取，请核对存储后重试');
  return { ...base, deleted: false, record };
}

// 账号页一次最多 20 篇，认领一次最多 50 篇。R2 仍走逐稿读取，兼容旧目录与墓碑。
export async function readSubmissionPage(env, ids) {
  if (!ids.length) return [];
  if (await activeStoreMode(env) !== 'd1') return null;
  const { results } = await database(env).prepare(`
    SELECT id, status, revision, record FROM submissions
    WHERE purged_at = 0 AND id IN (${ids.map(() => '?').join(', ')})
  `).bind(...ids).all();
  const byId = new Map(results.map(row => {
    const record = parseRecord(row.record);
    if (record.id !== row.id) throw storageError('记录正文不可读取，请核对存储后重试');
    return [row.id, { status: row.status, revision: row.revision, record }];
  }));
  return ids.map(id => byId.get(id) || null);
}

// 公开列表同步异常时只核对当前状态和版本。D1 批量读索引列，R2 仅查权威记录头。
export async function readWithdrawalVersions(env, ids) {
  if (await storeMode(env) === 'd1') {
    const { results } = await database(env).prepare(`
      SELECT id, status, revision, purged_at, withdrawn_at FROM submissions
      WHERE id IN (${ids.map(() => '?').join(', ')})
    `).bind(...ids).all();
    return new Map(results.map(row => [row.id, { revision: row.revision,
      public: row.status === 'approved' && !row.purged_at && !row.withdrawn_at }]));
  }
  const entries = await Promise.all(ids.map(async id => {
    try {
      const object = await env.STRINGS_BUCKET.head(canonicalKey('community', id));
      if (!object) return [id, null]; // 尚未迁入权威目录的旧稿。
      const meta = object.customMetadata;
      if (meta?.schema === 'moderation-v2' && Number(meta.revision) > 0) {
        return [id, { revision: Number(meta.revision), public: meta.status === 'approved' && meta.deleted === 'false' }];
      }
      const row = await readCanonical(env.STRINGS_BUCKET, 'community', id);
      return [id, { revision: row.revision, public: row.status === 'approved' && !row.deleted && !row.record.withdrawnAt }];
    } catch { return [id, { revision: 0, public: false }]; }
  }));
  return new Map(entries);
}

const time = value => {
  const n = Math.floor(Number(value) || 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export function submissionColumns(record) {
  const images = Array.isArray(record.images) ? record.images : [];
  return {
    columns: {
      title: String(record.title || ''),
      submitter: String(record.submitter || ''),
      category: String((Array.isArray(record.category) ? record.category[0] : record.category) || ''),
      nsfw: record.nsfw ? 1 : 0,
      featured: record.featured === true ? 1 : 0,
      nominate: record.nominate === true ? 1 : 0,
      moderation: String(record.moderation?.decision || ''),
      image_count: images.length,
      created_at: time(record.createdAt),
      updated_at: time(record.updatedAt),
      published_at: time(record.publishedAt),
      withdrawn_at: time(record.withdrawnAt),
      anonymized_at: time(record.anonymizedAt),
    },
    images: images.flatMap((image, idx) => HASH_RE.test(image?.contentHash || '') ? [[idx, image.contentHash]] : []),
  };
}

// sort_time 与旧后台列表排序一致：进度、回复、状态、处理、提交时间取最晚。
export function feedbackColumns(record) {
  const created = time(record.createdAt) || time(Date.parse(record.receivedAt));
  const statusAt = time(record.statusUpdatedAt || record.handledAt || record.createdAt);
  const progressAt = time(record.progressStatusUpdatedAt || record.statusUpdatedAt || record.handledAt || record.createdAt);
  return {
    columns: {
      type: String(record.type || ''),
      progress_status: String(record.progressStatus || ''),
      public_visible: record.publicVisible === true ? 1 : 0,
      sort_time: Math.max(progressAt, time(record.replyUpdatedAt), statusAt, time(record.handledAt), created),
      created_at: created,
    },
    images: null,
  };
}

const EMPTY_COLUMNS = {
  community: submissionColumns({}).columns,
  feedback: feedbackColumns({}).columns,
};

function imageStatements(db, id, opId, images) {
  const owned = 'EXISTS (SELECT 1 FROM submissions WHERE id = ? AND op_id = ?)';
  return [
    db.prepare(`DELETE FROM submission_images WHERE submission_id = ? AND ${owned}`).bind(id, id, opId),
    ...images.map(([idx, hash]) => db.prepare(`
      INSERT INTO submission_images (submission_id, idx, content_hash) SELECT ?, ?, ? WHERE ${owned}
    `).bind(id, idx, hash, id, opId)),
  ];
}

async function d1Write(env, kind, id, found, { status, record = null, deleted = false }) {
  const config = kindOf(kind);
  if (found?.deleted) throw notAttempted('记录已永久删除', 409);
  if (!config.statuses.includes(status)) throw notAttempted('记录状态无效');
  if (!deleted && (!record || typeof record !== 'object' || Array.isArray(record) || record.id !== id)) {
    throw notAttempted('记录内容无效');
  }
  const db = database(env);
  const opId = crypto.randomUUID();
  const revision = (found ? Number(found.revision) : 0) + 1;
  if (!Number.isSafeInteger(revision) || revision < 1) throw notAttempted('记录版本无效');
  const derived = deleted ? { columns: EMPTY_COLUMNS[kind], images: kind === 'community' ? [] : null } : config.columns(record);
  const names = Object.keys(derived.columns);
  const values = names.map(name => derived.columns[name]);
  const body = deleted ? null : JSON.stringify(record);
  const purgedAt = deleted ? Date.now() : 0;
  const main = found
    ? db.prepare(`
        UPDATE ${config.table} SET status = ?, revision = ?, op_id = ?, record = ?, purged_at = ?,
          ${names.map(name => `${name} = ?`).join(', ')}
        WHERE id = ? AND revision = ? AND purged_at = 0
        RETURNING revision
      `).bind(status, revision, opId, body, purgedAt, ...values, id, Number(found.revision))
    : db.prepare(`
        INSERT INTO ${config.table} (id, status, revision, op_id, record, purged_at, ${names.join(', ')})
        VALUES (?, ?, ?, ?, ?, ?, ${names.map(() => '?').join(', ')})
        RETURNING revision
      `).bind(id, status, revision, opId, body, purgedAt, ...values);
  const statements = [main, ...(derived.images ? imageStatements(db, id, opId, derived.images) : [])];
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (!found && /UNIQUE constraint|PRIMARY KEY/i.test(String(error?.message || error))) {
      throw storageError('记录已存在', 409);
    }
    // 超时等结果不明：只认本次 op_id，不重放。
    try {
      const current = await d1Read(env, kind, id);
      if (current?.operationId === opId) return current;
    } catch { /* 读不到也不能推断提交失败 */ }
    throw storageError('记录提交结果未确认，请刷新核对后重试');
  }
  if (!results[0]?.results?.length) throw storageError('记录已被其它操作更新，请刷新后重试', 409);
  return { id, status, revision, operationId: opId, deleted, ...(deleted ? {} : { record }), canonical: true, d1: true };
}

/* ---- 合并 / 拆回、返图补标：投稿记录、附属表和操作记录放进同一批（D1 batch 是一个事务） ---- */

const GUARD_FAILED = /NOT NULL constraint failed: admin_ops\.summary/i;

// writes: [{ found, status, record }]，found 是这次读到的版本。批的第一句是带版本核对的操作记录：
// 任何一条记录已被改过，summary 取 NULL 违反 NOT NULL，整批回滚，返回 409。extra 是附属语句（挪赞等），
// 接在记录之后执行。watch 是只核对版本、不写入的来源稿。只在 d1 下可用。
export async function commitCommunityBatch(env, { writes, watch = [], extra = [], log }) {
  if (await storeMode(env, { fresh: true }) !== 'd1') throw notAttempted('此操作需要 D1 存储', 409);
  if (!writes.length || writes.some(({ found }) => !found?.d1 || found.deleted)) throw notAttempted('记录版本无效', 409);
  const db = database(env);
  const opId = crypto.randomUUID();
  const now = Date.now();
  const versions = [...writes.map(({ found }) => found), ...watch];
  const checks = versions.map(() => '(id = ? AND revision = ?)').join(' OR ');
  const guard = db.prepare(`
    INSERT INTO admin_ops (at, action, target, summary, detail)
    SELECT ?, ?, ?, CASE WHEN (SELECT COUNT(*) FROM submissions WHERE purged_at = 0 AND (${checks})) = ? THEN ? ELSE NULL END, ?
  `).bind(now, String(log.action || ''), String(log.target || ''),
    ...versions.flatMap(found => [found.id, Number(found.revision)]), versions.length,
    String(log.summary || '').slice(0, 300), log.detail == null ? null : JSON.stringify(log.detail).slice(0, 4000));
  const statements = [guard];
  const saved = [];
  for (const { found, status, record } of writes) {
    if (!kindOf('community').statuses.includes(status) || record?.id !== found.id) throw notAttempted('记录内容无效');
    const derived = submissionColumns(record);
    const names = Object.keys(derived.columns);
    const revision = Number(found.revision) + 1;
    statements.push(db.prepare(`
      UPDATE submissions SET status = ?, revision = ?, op_id = ?, record = ?, purged_at = 0,
        ${names.map(name => `${name} = ?`).join(', ')}
      WHERE id = ? AND revision = ? AND purged_at = 0
    `).bind(status, revision, opId, JSON.stringify(record), ...names.map(name => derived.columns[name]), found.id, Number(found.revision)),
    ...imageStatements(db, found.id, opId, derived.images));
    saved.push({ id: found.id, status, revision, operationId: opId, deleted: false, record, canonical: true, d1: true });
  }
  statements.push(...extra,
    db.prepare('DELETE FROM admin_ops WHERE id <= (SELECT MAX(id) FROM admin_ops) - 5000'));
  try {
    await db.batch(statements);
  } catch (error) {
    if (GUARD_FAILED.test(String(error?.message || error))) throw notAttempted('记录已被其它操作更新，请刷新后重试', 409);
    // 超时等结果不明：只认本次 op_id，不重放。
    try {
      const current = await d1Read(env, 'community', writes[0].found.id);
      if (current?.operationId === opId) return saved;
    } catch { /* 读不到也不能推断提交失败 */ }
    throw storageError('记录提交结果未确认，请刷新核对后重试');
  }
  return saved;
}

/* ---- 搬迁工具用：按 R2 里的版本号原样导入，按 id 覆盖，可重复执行 ---- */
export function importStatements(env, kind, { id, status, revision, deleted = false, record = null }) {
  const config = kindOf(kind);
  const db = database(env);
  const opId = crypto.randomUUID();
  const derived = deleted ? { columns: EMPTY_COLUMNS[kind], images: kind === 'community' ? [] : null } : config.columns(record);
  const names = Object.keys(derived.columns);
  const values = names.map(name => derived.columns[name]);
  return [
    db.prepare(`
      INSERT INTO ${config.table} (id, status, revision, op_id, record, purged_at, ${names.join(', ')})
      VALUES (?, ?, ?, ?, ?, ?, ${names.map(() => '?').join(', ')})
      ON CONFLICT (id) DO UPDATE SET status = excluded.status, revision = excluded.revision, op_id = excluded.op_id,
        record = excluded.record, purged_at = excluded.purged_at, ${names.map(name => `${name} = excluded.${name}`).join(', ')}
    `).bind(id, status, revision, opId, deleted ? null : JSON.stringify(record), deleted ? Date.now() : 0, ...values),
    ...(derived.images ? imageStatements(db, id, opId, derived.images) : []),
  ];
}

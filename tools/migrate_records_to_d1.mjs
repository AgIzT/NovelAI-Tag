// 后台重构：把共创投稿与反馈记录从 R2 搬进 D1（方案见 output/admin-rebuild-20261203/D1改造方案.md）。
//
//   python tools/dump_record_objects_r2.py --out output/<新目录>
//     只读：用发布数据的 R2 S3 直连列出、读取记录相关对象，原样存成 <out>/private/raw.json。
//     （wrangler 远程绑定要连 *.workers.dev，本机直连在 TLS 握手处被断开，所以不用它。）
//   node tools/migrate_records_to_d1.mjs export   --out output/<同一目录>
//     本机：用与线上相同的解码规则从 raw.json 选出每条记录的权威版本、补好「曾公开过」旁证，存成 <out>/private/snapshot.json。
//   node tools/migrate_records_to_d1.mjs rehearse --out output/<同一目录>
//     本机：把快照导进本机 workerd 的 D1（假库 ID，不连远程），对账后写 <out>/rehearsal.json（只含条数和 ID）。
//
// private/ 含反馈联系方式、投稿人署名；output/ 不进 Git，演练完删掉 private/。
// 不写任何远程资源。正式 D1 导入（阶段 4）另做，要维护者当次授权。

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { decodeCanonical } from '../functions/_record-store.js';
import { recordIndexPrefix } from '../functions/_record-index.js';
import { hasPublicHistory, normalizeCommunityRecord, rebuildCommunity, COMMUNITY_STATUSES } from '../functions/_lib.js';
import { FEEDBACK_STATUSES, readPublicFeedback, sanitizePublicFeedbackProjection } from '../functions/_feedback.js';
import {
  setStoreMode, importStatements, readRecord, writeRecord, listFeedbackPage, approvedDuplicateCandidates, countPending,
} from '../functions/_store.js';
import { MemoryR2 } from './memory-r2-test-harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const WORKSPACE = resolve(REPO, '..');
const BUCKET = 'novelai-strings';
const PUBLIC_BASE = 'https://novelai-strings.quicktagcloud.com';
const AGGREGATE_KEY = 'community/community.json';
const FEEDBACK_PUBLIC_KEY = 'feedback/public.json';
const ID = /^[0-9a-fA-F-]{8,40}$/;
const CONCURRENCY = 8;
const sha = text => createHash('sha256').update(text).digest('hex');

class MigrationError extends Error {}
function check(condition, message) {
  if (!condition) throw new MigrationError(message);
}

async function each(items, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

function outDir(argv) {
  const index = argv.indexOf('--out');
  check(index >= 0 && argv[index + 1], '需要 --out output/<目录>');
  const dir = resolve(REPO, argv[index + 1]);
  const rel = relative(resolve(REPO, 'output'), dir);
  check(rel && !rel.startsWith('..') && !rel.includes(':') && !rel.startsWith(sep), '--out 必须在仓库 output/ 下');
  return dir;
}

async function wrangler() {
  if (process.env.WRANGLER_PATH) return process.env.WRANGLER_PATH;
  const root = join(WORKSPACE, '.npm-cache', '_npx');
  const found = [];
  for (const name of existsSync(root) ? await readdir(root) : []) {
    const pkg = join(root, name, 'node_modules', 'wrangler', 'package.json');
    if (existsSync(pkg)) found.push({ dir: dirname(pkg), version: JSON.parse(await readFile(pkg, 'utf8')).version });
  }
  found.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  check(found.length, '没找到 wrangler；设 WRANGLER_PATH 指向 node_modules/wrangler');
  return found[0].dir;
}

// 本机 workerd 在 Windows 默认临时目录下建不了缓存目录（内测迁移时踩过），改用工作区 .tmp。
// 只开本机绑定：remoteBindings 固定为 false。
async function withProxy(config, configPath, work) {
  await writeFile(configPath, JSON.stringify(config, null, 2));
  const shortTemp = join(WORKSPACE, '.tmp', 'wr-temp');
  await mkdir(shortTemp, { recursive: true });
  process.env.TEMP = shortTemp;
  process.env.TMP = shortTemp;
  process.env.WRANGLER_LOG_PATH ||= join(dirname(configPath), 'wrangler.log');
  const persist = { path: await mkdtemp(join(shortTemp, 'd1-records-')) };
  const { getPlatformProxy } = createRequire(import.meta.url)(await wrangler());
  const proxy = await getPlatformProxy({ configPath, remoteBindings: false, persist, envFiles: [] });
  try { return await work(proxy.env); }
  finally { await proxy.dispose(); }
}

/* ---- export：从只读转储里选出权威记录 ---- */

// raw.json 里的对象按 R2 的 list / get 形状放出，只读。
function rawBucket(raw) {
  const byKey = new Map(raw.objects.filter(item => !item.missing).map(item => [item.key, item]));
  const keys = [...byKey.keys()].sort();
  const text = item => item.text ?? Buffer.from(item.base64, 'base64').toString('utf8');
  return {
    async list({ prefix }) { return { objects: keys.filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }; },
    async get(key) {
      const item = byKey.get(key);
      return item ? { etag: item.etag, text: async () => text(item) } : null;
    },
  };
}

async function listKeys(bucket, prefix) {
  const keys = [];
  let cursor;
  const seen = new Set();
  do {
    const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) keys.push(object.key);
    cursor = page.truncated ? page.cursor : undefined;
    check(!cursor || !seen.has(cursor), `${prefix} 列表游标未前进`);
    if (cursor) seen.add(cursor);
  } while (cursor);
  return keys;
}

async function readJson(bucket, key) {
  const object = await bucket.get(key);
  if (!object) return { missing: true };
  const text = await object.text();
  try { return { value: JSON.parse(text), etag: object.etag, bytes: Buffer.byteLength(text) }; }
  catch { return { malformed: true, etag: object.etag }; }
}

async function exportKind(bucket, kind, statuses, legacyPattern) {
  const problems = [];
  const canonical = new Map();
  const canonicalKeys = (await listKeys(bucket, `${kind}/records/`)).filter(key => key.endsWith('.json'));
  await each(canonicalKeys, async key => {
    const id = key.slice(`${kind}/records/`.length, -5);
    if (!ID.test(id)) { problems.push({ id, key, problem: '权威记录 ID 不合格' }); return; }
    const read = await readJson(bucket, key);
    if (!read.value) { problems.push({ id, key, problem: read.missing ? '列表有、读不到' : '权威记录 JSON 损坏' }); return; }
    let value;
    try { value = decodeCanonical(read.value, id, kind); }
    catch { problems.push({ id, key, problem: '权威记录格式不认' }); return; }
    canonical.set(id, { id, status: value.status, revision: value.revision, deleted: value.deleted, version: value.version,
      record: value.deleted ? null : value.record, indexCleanupKeys: value.indexCleanupKeys || [], source: 'canonical' });
  });

  // 旧状态目录：只收没有权威记录的 ID；同 ID 多份时按 findCommunityRecord / findFeedbackRecord 的状态顺序取第一份。
  const legacy = new Map();
  const shadowed = [];
  for (const status of statuses) {
    const keys = (await listKeys(bucket, `${kind}/${status}/`)).filter(key => legacyPattern.test(key));
    for (const key of keys) {
      const id = key.split('/').at(-1).slice(0, -5);
      if (canonical.has(id)) { shadowed.push({ id, key }); continue; }
      if (!legacy.has(id)) legacy.set(id, []);
      legacy.get(id).push({ key, status });
    }
  }
  const legacyRecords = [];
  await each([...legacy.entries()], async ([id, copies]) => {
    if (copies.length > 1) problems.push({ id, problem: `旧目录有 ${copies.length} 份`, keys: copies.map(copy => copy.key), chosen: copies[0].key });
    const { key, status } = copies[0];
    const read = await readJson(bucket, key);
    if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) {
      problems.push({ id, key, problem: '旧记录读不到或 JSON 损坏' });
      return;
    }
    const record = { ...read.value };
    if (record.id !== id) {
      if (record.id) { problems.push({ id, key, problem: '旧记录 id 与文件名不符' }); return; }
      record.id = id;
    }
    legacyRecords.push({ id, status, revision: 1, deleted: false, version: 0, record, indexCleanupKeys: [], source: 'legacy', key });
  });
  const legacyApproved = new Set(kind === 'community'
    ? [...shadowed, ...[...legacy.values()].flat()].filter(item => item.key.startsWith('community/approved/')).map(item => item.key.split('/').at(-1).slice(0, -5))
    : []);
  return { records: [...canonical.values(), ...legacyRecords].sort((a, b) => a.id.localeCompare(b.id)), problems,
    shadowed: shadowed.length, legacyApproved };
}

// 与 recoverLegacyPublicHistory 同一套旁证：D1 下不再现场补查，导出时先算好。
function markPublicHistory(items, legacyApproved, liveIds) {
  const approvedPrefix = recordIndexPrefix('community', 'approved');
  const marked = [];
  for (const item of items) {
    if (item.source !== 'canonical' || item.deleted || ![1, 2].includes(item.version) || item.status === 'approved'
      || !item.record.ownerDigest || hasPublicHistory(item.record)) continue;
    const evidence = item.record.previousStatus === 'approved'
      || item.indexCleanupKeys.some(key => key.startsWith(approvedPrefix) && key.endsWith(`/${item.id}.json`))
      || legacyApproved.has(item.id) || liveIds.has(item.id);
    if (!evidence) continue;
    item.record = { ...item.record, wasPublished: true };
    marked.push(item.id);
  }
  return marked;
}

async function runExport(dir) {
  const privateDir = join(dir, 'private');
  check(!existsSync(join(privateDir, 'snapshot.json')), `${privateDir} 已有快照；换一个新目录`);
  const raw = JSON.parse(await readFile(join(privateDir, 'raw.json'), 'utf8'));
  check(raw.version === 1 && raw.bucket === BUCKET && Array.isArray(raw.objects), 'raw.json 不是本工具认得的转储');
  const bucket = rawBucket(raw);
  const parse = item => item && !item.missing ? JSON.parse(item.text ?? Buffer.from(item.base64, 'base64').toString('utf8')) : null;
  const aggregate = parse(raw.aggregateBefore);
  check(aggregate && Array.isArray(aggregate.entries), '转储里没有线上公开列表');
  const community = await exportKind(bucket, 'community', COMMUNITY_STATUSES, /^community\/[a-z]+\/[0-9a-fA-F-]{8,40}\.json$/);
  const feedback = await exportKind(bucket, 'feedback', FEEDBACK_STATUSES, /^feedback\/[a-z]+\/\d{4}\/\d{2}\/[0-9a-fA-F-]{8,40}\.json$/);
  const marked = markPublicHistory(community.records, community.legacyApproved, new Set(aggregate.entries.map(entry => entry.id)));
  const snapshot = {
    version: 1, bucket: BUCKET, finishedAt: new Date().toISOString(),
    aggregate: { etag: raw.aggregateBefore.etag, etagAfterRecords: raw.aggregateAfterEtag, value: aggregate },
    feedbackPublic: raw.feedbackPublic && !raw.feedbackPublic.missing ? { etag: raw.feedbackPublic.etag, value: parse(raw.feedbackPublic) } : null,
    community: { records: community.records, problems: community.problems, shadowedLegacyCopies: community.shadowed, wasPublishedMarked: marked },
    feedback: { records: feedback.records, problems: feedback.problems, shadowedLegacyCopies: feedback.shadowed },
  };
  await writeFile(join(privateDir, 'snapshot.json'), JSON.stringify(snapshot));
  const summary = kind => {
    const counts = {};
    for (const item of snapshot[kind].records) {
      const name = item.deleted ? '已永久删除' : item.status;
      counts[name] = (counts[name] || 0) + 1;
    }
    // 问题清单只给 ID 和原因，不带正文。
    return { counts, legacyOnly: snapshot[kind].records.filter(item => item.source === 'legacy').length,
      shadowedLegacyCopies: snapshot[kind].shadowedLegacyCopies,
      problems: snapshot[kind].problems.map(({ id, problem, keys, chosen }) => ({ id, problem, ...(keys && { keys, chosen }) })) };
  };
  const result = { aggregateChangedDuringDump: snapshot.aggregate.etag !== snapshot.aggregate.etagAfterRecords,
    community: summary('community'), wasPublishedMarked: marked, feedback: summary('feedback') };
  await writeFile(join(dir, 'export-summary.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}

/* ---- rehearse：只在本机 ---- */

function migrationStatements(sql) {
  return sql.split('\n').filter(line => !line.trim().startsWith('--')).join('\n')
    .split(/;\s*(?:\n|$)/).map(statement => statement.trim()).filter(Boolean);
}

function withoutVolatile(value) {
  const { generatedAt, revision, activity, ...rest } = value;
  return rest;
}

async function runRehearse(dir) {
  const snapshot = JSON.parse(await readFile(join(dir, 'private', 'snapshot.json'), 'utf8'));
  const config = { name: 'naitag-records-rehearsal', compatibility_date: '2026-06-07',
    d1_databases: [{ binding: 'COMMUNITY_DB', database_name: 'records-rehearsal', database_id: '00000000-0000-4000-8000-000000000000' }] };
  const report = await withProxy(config, join(dir, 'private', 'local.json'), async proxyEnv => {
    const db = proxyEnv.COMMUNITY_DB;
    check(db, 'wrangler 没给出本机 COMMUNITY_DB');
    const migration = await readFile(join(REPO, 'migrations', '0009_submissions_feedback.sql'), 'utf8');
    for (const statement of migrationStatements(migration)) await db.prepare(statement).run();
    const env = { COMMUNITY_DB: db, STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: PUBLIC_BASE };
    await setStoreMode(env, 'd1');

    // 导入：每 10 条一批，与正式导入同一组语句。
    const timings = {};
    let started = Date.now();
    for (const [kind, table] of [['community', 'submissions'], ['feedback', 'feedback']]) {
      const items = snapshot[kind].records;
      for (let i = 0; i < items.length; i += 10) {
        await db.batch(items.slice(i, i + 10).flatMap(item => importStatements(env, kind, {
          id: item.id, status: item.status, revision: Math.max(1, item.revision || 1), deleted: item.deleted, record: item.record,
        })));
      }
      timings[`导入${table}`] = Date.now() - started;
      started = Date.now();
    }

    // 1. 条数与逐条正文
    const rows = {};
    const mismatches = [];
    for (const [kind, table] of [['community', 'submissions'], ['feedback', 'feedback']]) {
      const { results } = await db.prepare(`SELECT id, status, revision, record, purged_at FROM ${table}`).all();
      const byId = new Map(results.map(row => [row.id, row]));
      rows[kind] = { exported: snapshot[kind].records.length, imported: results.length };
      for (const item of snapshot[kind].records) {
        const row = byId.get(item.id);
        const problems = [];
        if (!row) problems.push('缺行');
        else {
          if (row.status !== item.status) problems.push('状态');
          if (row.revision !== Math.max(1, item.revision || 1)) problems.push('版本号');
          if (Boolean(row.purged_at) !== Boolean(item.deleted)) problems.push('永久删除标记');
          if (!item.deleted && sha(row.record || '') !== sha(JSON.stringify(item.record))) problems.push('正文哈希');
        }
        if (problems.length) mismatches.push({ kind, id: item.id, problems });
      }
    }
    const statusCounts = {};
    for (const [kind, table] of [['community', 'submissions'], ['feedback', 'feedback']]) {
      const { results } = await db.prepare(`SELECT status, purged_at > 0 AS purged, COUNT(*) AS n FROM ${table} GROUP BY 1, 2`).all();
      statusCounts[kind] = Object.fromEntries(results.map(row => [row.purged ? '已永久删除' : row.status, row.n]));
    }

    // 2. 公开列表：从 D1 重建，与导出时的线上 community.json 逐条比
    started = Date.now();
    await rebuildCommunity(env);
    timings['D1 重建公开列表'] = Date.now() - started;
    const rebuilt = JSON.parse(env.STRINGS_BUCKET.objects.get(AGGREGATE_KEY));
    const live = snapshot.aggregate.value;
    const liveById = new Map(live.entries.map(entry => [entry.id, entry]));
    const rebuiltById = new Map(rebuilt.entries.map(entry => [entry.id, entry]));
    const aggregate = {
      liveEntries: live.entries.length, rebuiltEntries: rebuilt.entries.length,
      onlyLive: [...liveById.keys()].filter(id => !rebuiltById.has(id)),
      onlyRebuilt: [...rebuiltById.keys()].filter(id => !liveById.has(id)),
      differentEntries: [...rebuiltById.keys()].filter(id => liveById.has(id) && !isDeepStrictEqual(liveById.get(id), rebuiltById.get(id)))
        .map(id => ({ id, fields: Object.keys({ ...liveById.get(id), ...rebuiltById.get(id) })
          .filter(name => !isDeepStrictEqual(liveById.get(id)[name], rebuiltById.get(id)[name])) })),
      sameOrder: isDeepStrictEqual(live.entries.map(entry => entry.id), rebuilt.entries.map(entry => entry.id)),
      sameCategories: isDeepStrictEqual(live.categories, rebuilt.categories),
      sameImagedCount: live.imagedCount === rebuilt.imagedCount,
      sameReturnIndexAndGroups: isDeepStrictEqual(live.returnIndex, rebuilt.returnIndex) && isDeepStrictEqual(live.returnGroups, rebuilt.returnGroups),
      sameWholeFileExceptTimeAndActivity: isDeepStrictEqual(withoutVolatile(live), withoutVolatile(rebuilt)),
      liveChangedDuringExport: snapshot.aggregate.etag !== snapshot.aggregate.etagAfterRecords,
    };

    // 3. 公开反馈：D1 直接查表的结果与线上 feedback/public.json 比
    const publicD1 = (await readPublicFeedback(env)).items;
    const publicLive = (snapshot.feedbackPublic?.value?.items || []).map(sanitizePublicFeedbackProjection).filter(Boolean);
    const liveFeedback = new Map(publicLive.map(item => [item.id, item]));
    const d1Feedback = new Map(publicD1.map(item => [item.id, item]));
    const feedbackPublic = {
      live: publicLive.length, d1: publicD1.length,
      onlyLive: [...liveFeedback.keys()].filter(id => !d1Feedback.has(id)),
      onlyD1: [...d1Feedback.keys()].filter(id => !liveFeedback.has(id)),
      different: [...d1Feedback.keys()].filter(id => liveFeedback.has(id) && !isDeepStrictEqual(liveFeedback.get(id), d1Feedback.get(id))),
      sameOrder: isDeepStrictEqual(publicLive.map(item => item.id), publicD1.map(item => item.id)),
    };

    // 4. 真 D1 接口冒烟：测试用 node:sqlite 模拟，这里确认 workerd 的 D1 行为一致。
    const smoke = [];
    const step = async (name, work) => { await work(); smoke.push(name); };
    const scratch = 'ffffffff-0000-4000-8000-00000000d1d1';
    const record = normalizeCommunityRecord({ id: scratch, prompt: 'rehearsal', images: [] }, 'pending');
    await step('新建', async () => check((await writeRecord(env, 'community', scratch, null, { status: 'pending', record })).revision === 1, '新建版本号'));
    await step('重复新建回 409', async () => {
      try { await writeRecord(env, 'community', scratch, null, { status: 'pending', record }); check(false, '重复新建没被拒'); }
      catch (error) { check(error.status === 409 && /已存在/.test(error.message), '重复新建的报错不对：' + error.message); }
    });
    const found = await readRecord(env, 'community', scratch);
    await step('按版本更新', async () => check((await writeRecord(env, 'community', scratch, found, { status: 'rejected', record })).revision === 2, '更新版本号'));
    await step('旧版本更新回 409', async () => {
      try { await writeRecord(env, 'community', scratch, found, { status: 'approved', record }); check(false, '旧版本没被拒'); }
      catch (error) { check(error.status === 409, '旧版本报错不对：' + error.message); }
    });
    await step('永久删除留墓碑', async () => {
      await writeRecord(env, 'community', scratch, await readRecord(env, 'community', scratch), { status: 'rejected', deleted: true });
      check((await readRecord(env, 'community', scratch)).deleted, '墓碑');
      await db.prepare('DELETE FROM submissions WHERE id = ?').bind(scratch).run();
    });
    const hash = snapshot.community.records.flatMap(item => item.record?.images || []).find(image => image?.contentHash)?.contentHash;
    if (hash) await step('查重查询', async () => { await approvedDuplicateCandidates(env, new Set([hash]), new Set()); });
    await step('反馈分页查询', async () => { await listFeedbackPage(env, 'pending', { offset: 0, limit: 200 }); });
    await step('待审计数', async () => { await countPending(env, 'community', 300); });

    const sizes = ['community', 'feedback'].map(kind => snapshot[kind].records.filter(item => !item.deleted)
      .map(item => Buffer.byteLength(JSON.stringify(item.record))));
    return { rows, statusCounts, mismatches, aggregate, feedbackPublic, smoke, timings,
      largestRecordBytes: Math.max(0, ...sizes.flat()), totalRecordBytes: sizes.flat().reduce((sum, n) => sum + n, 0) };
  });

  const ok = !report.mismatches.length && report.rows.community.exported === report.rows.community.imported
    && report.rows.feedback.exported === report.rows.feedback.imported
    && !report.aggregate.onlyLive.length && !report.aggregate.onlyRebuilt.length && !report.aggregate.differentEntries.length
    && report.aggregate.sameOrder && report.aggregate.sameWholeFileExceptTimeAndActivity
    && !report.feedbackPublic.onlyLive.length && !report.feedbackPublic.onlyD1.length && !report.feedbackPublic.different.length;
  await writeFile(join(dir, 'rehearsal.json'), JSON.stringify({ ok, exportedAt: snapshot.finishedAt, ...report }, null, 2));
  console.log(JSON.stringify({ ok, ...report }, null, 2));
  if (!ok) process.exitCode = 1;
}

export { exportKind, markPublicHistory, rawBucket, runRehearse };

const [command, ...argv] = process.argv.slice(2);
if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) try {
  if (command === 'export') await runExport(outDir(argv));
  else if (command === 'rehearse') await runRehearse(outDir(argv));
  else throw new MigrationError('用法：export --out output/<目录> | rehearse --out output/<目录>');
} catch (error) {
  console.error(error instanceof MigrationError ? error.message : error);
  process.exitCode = 1;
}

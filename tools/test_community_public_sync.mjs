// 真实处理器、内存 SQLite 事务与 R2 条件写。故障注入仅作用于本文件的合成稿件。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readRecord, writeRecord, commitCommunityBatch, setStoreMode } from '../functions/_store.js';
import { normalizeCommunityRecord, rebuildCommunity, rebuildCommunityAfterWrite } from '../functions/_lib.js';
import { readPublicSync } from '../functions/_community-public-sync.js';
import { withdrawSubmission } from '../functions/_community-owner.js';
import { anonymizeSubmission } from '../functions/_account-submissions.js';
import { withdrawalState } from '../functions/_community-withdrawal.js';
import { prepareModerationPublication, repairModerationPublications } from '../functions/_community-moderation.js';
import { onRequestGet as getCommunity } from '../functions/api/community.js';
import { onRequestGet as getAdmin, onRequestPost as postAdmin } from '../functions/api/admin/v2/[[path]].js';
import { renderShareResponse } from '../functions/_share.js';

const SYNC = await readMigrations('0013_community_public_sync.sql');
const BASE = await readMigrations('0010_admin_ops.sql', '0012_community_work_stats.sql');
const KEY = 'community/community.json';
const ORIGIN = 'https://novelai.quicktagcloud.com';
const A = 'a0000001', B = 'b0000002', C = 'c0000003';

class FaultBucket extends MemoryR2 {
  attempts = 0;
  async put(key, body, options) {
    if (key !== KEY) return super.put(key, body, options);
    this.attempts++;
    assert.ok(options.onlyIf, '任何重建都必须是条件写');
    if (this.beforePut) await this.beforePut(options);
    if (this.fault === 'fail') throw new Error('injected R2 rejection');
    if (this.fault === 'conflict') return null;
    const result = await super.put(key, body, options);
    if (this.fault === 'lost') throw new Error('injected R2 response loss');
    return result;
  }
}

function fixture(t, { mode = 'd1', migrated = true } = {}) {
  const db = storeDb(mode, BASE + (migrated ? SYNC : ''));
  t.after(() => db.sqlite.close());
  return {
    COMMUNITY_DB: db, STRINGS_BUCKET: new FaultBucket(), STRINGS_PUBLIC_BASE: 'https://images.example.test',
    ADMIN_TOKEN: 'test-only', ASSETS: { fetch: async () => new Response('<html><head><title>test</title></head><body></body></html>') },
  };
}

function seed(env, id = A, status = 'approved') {
  const now = Date.now() - 60_000;
  const record = normalizeCommunityRecord({
    id, title: 'fixture-' + id, prompt: 'synthetic', images: [{ key: `community/img/${id}/1.webp` }], createdAt: now,
    refEntry: { codexId: 'sample', entryId: 'entry' }, firstPublishedAt: status === 'approved' ? now : 0,
  }, status);
  return writeRecord(env, 'community', id, null, { status, record });
}

function edit(env, row, fields, status = row.status) {
  return writeRecord(env, 'community', row.id, row, { status, record: { ...row.record, status, ...fields } });
}

async function browse(env, view = 'public', { jobs, etag } = {}) {
  const params = view === 'returns' ? '&codexId=sample&entryId=entry' : '';
  const request = new Request(`${ORIGIN}/api/community?view=${view}${params}`, { headers: etag ? { 'if-none-match': etag } : {} });
  const response = await getCommunity({ env, request, ...(jobs && { waitUntil: task => jobs.push(task) }) });
  assert.equal(response.status, 200, view);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { ...await response.json(), etag: response.headers.get('etag') };
}

async function admin(env, route, body, { code = 200, token = 'test-only', query = '' } = {}) {
  const post = body !== undefined;
  const request = new Request(ORIGIN + '/api/admin/v2/' + route + query, {
    method: post ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(post && { body: JSON.stringify(body) }),
  });
  const response = await (post ? postAdmin : getAdmin)({ env, request, params: { path: route.split('/') } });
  const result = await response.json();
  assert.equal(response.status, code, JSON.stringify(result));
  return result;
}

async function checkCurrent(env) {
  const state = await readPublicSync(env);
  assert.equal(state.pending, false);
  assert.equal(state.version, state.publishedVersion);
  assert.equal((await env.STRINGS_BUCKET.head(KEY)).customMetadata.publicVersion, String(state.version));
  assert.deepEqual(env.COMMUNITY_DB.rows('SELECT * FROM community_public_changes'), []);
}

function cacheFixture(t) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const cache = new Map();
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: {
    match: async key => cache.get(key)?.clone(), put: async (key, value) => cache.set(key, value.clone()),
    delete: async () => false, // 模拟其它机房没收到失效通知。
  } } });
  t.after(() => { if (prev) Object.defineProperty(globalThis, 'caches', prev); else delete globalThis.caches; });
  return cache;
}

test('未迁移、旧 R2 及 freeze 不开启 D1 修复，迁移后首次核对已有快照', async t => {
  const env = fixture(t, { migrated: false });
  await seed(env);
  await rebuildCommunity(env);
  assert.deepEqual((await admin(env, 'public-sync')).publicSync, { tracked: false });
  await admin(env, 'public-sync', undefined, { token: 'invalid', code: 401 });
  const jobs = [];
  assert.equal((await browse(env, 'public', { jobs })).entries.length, 1);
  assert.deepEqual(jobs, []);
  env.COMMUNITY_DB.sqlite.exec(SYNC);
  assert.equal((await admin(env, 'public-sync')).publicSync.pending, true);
  await admin(env, 'rebuild', {});
  await checkCurrent(env);
  const state = await readPublicSync(env);
  env.COMMUNITY_DB.sqlite.exec(SYNC);
  assert.deepEqual(await readPublicSync(env), state, '重复执行迁移不会清空同步进度');
  const old = fixture(t, { mode: 'r2' });
  await seed(old);
  await rebuildCommunity(old);
  assert.equal(await readPublicSync(old), null);
  assert.equal((await browse(old, 'public', { jobs })).entries[0].id, A);
  await setStoreMode(old, 'freeze');
  await assert.rejects(seed(old, B), err => err.frozen);
  await admin(old, 'public-sync', undefined, { code: 409 });
  assert.deepEqual(jobs, []);
});

test('直接补旧稿、重复改同一篇、私有改动、冲突和整批事务回滚', async t => {
  const env = fixture(t), db = env.COMMUNITY_DB;
  const a = await seed(env), b = await seed(env, B);
  await rebuildCommunity(env);
  await seed(env, C, 'pending');
  const original = await readPublicSync(env);
  const changed = await edit(env, a, { amendment: { state: 'pending', fields: { title: '未公开' } }, updatedAt: Date.now() });
  await assert.rejects(edit(env, a, { title: '冲突' }), err => err.status === 409);
  assert.deepEqual(await readPublicSync(env), original);
  assert.equal((await browse(env)).entries.find(item => item.id === A).title, a.record.title);
  const writes = [changed, b].map(found => ({ found, status: 'approved', record: { ...found.record, featured: true } }));
  await assert.rejects(commitCommunityBatch(env, { writes, log: { action: 'probe' },
    extra: [db.prepare('INSERT INTO community_public_sync (singleton) VALUES (2)')] }));
  assert.deepEqual(await readPublicSync(env), original, '事务失败不留待办');
  await commitCommunityBatch(env, { writes, log: { action: 'probe' } });
  db.sqlite.prepare("UPDATE submissions SET record = json_set(record, '$.title', ?) WHERE id = ?").run('补旧稿', A);
  const state = await readPublicSync(env);
  assert.equal(state.version, original.version + 3);
  assert.equal(state.changed, 2);
  assert.equal(state.hidden.size, 0);
  assert.equal((await browse(env)).entries.length, 2, '普通修改不闪空');
  const jobs = [];
  await Promise.all(Array.from({ length: 12 }, () => browse(env, 'public', { jobs })));
  await Promise.all(jobs);
  assert.equal(env.STRINGS_BUCKET.attempts, 2, '首次写入加一次合并补建');
  await checkCurrent(env);
  assert.equal((await browse(env)).entries.find(item => item.id === A).title, '补旧稿');
  assert.equal(db.rows('SELECT * FROM admin_ops').length, 1, '修复不重放原操作');
});

test('下架与分级变更后写失败，旧缓存、304、范围返图、活动与实时分享均不返回旧内容', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const cache = cacheFixture(t);
  const a = await seed(env), b = await seed(env, B);
  await seed(env, C);
  await rebuildCommunity(env);
  const { etag } = await browse(env);
  assert.ok(etag && cache.size);
  const share = async id => (await renderShareResponse({ env, request: new Request(ORIGIN + '/share/community/' + id) })).text();
  assert.ok((await share(A)).includes(a.record.title));
  bucket.fault = 'fail';
  await admin(env, 'submissions/unpublish', { id: A, expectedReviewVersion: 'r1' }, { code: 503 });
  await edit(env, b, { rating: 'unrecognized' });
  assert.equal((await readRecord(env, 'community', A)).status, 'hidden');
  const status = (await admin(env, 'public-sync')).publicSync;
  assert.equal(status.changed, 2);
  assert.equal(status.pending, true);
  assert.ok(!JSON.stringify(status).includes(A), '设置页不带编号或正文');
  const list = await browse(env, 'public', { etag });
  assert.deepEqual(list.entries.map(item => item.id), [C]);
  assert.equal(list.etag, null);
  assert.deepEqual((await browse(env, 'returns')).entries.map(item => item.id), [C]);
  assert.equal((await browse(env, 'activity')).weekCount, 1);
  assert.ok(!(await share(A)).includes(a.record.title));
  assert.ok(!(await share(B)).includes(b.record.title));
  assert.equal((await admin(env, 'submission', undefined, { query: '?checkPublic=1&id=' + A })).publicSynced, false);
  const jobs = [];
  await Promise.all(['public', 'activity', 'returns'].map(view => browse(env, view, { jobs })));
  await Promise.all(jobs);
  assert.equal(bucket.attempts, 3, '多入口共用一次后台重试');
  assert.ok((await readPublicSync(env)).retryAt > Date.now());
  bucket.fault = '';
  await browse(env, 'public', { jobs });
  await Promise.all(jobs);
  assert.equal(bucket.attempts, 3, '重试冷却期不反复扫库');
  await admin(env, 'rebuild', {});
  assert.equal((await admin(env, 'public-sync')).publicSync.pending, false);
  assert.equal((await admin(env, 'submission', undefined, { query: '?checkPublic=1&id=' + A })).publicSynced, true);
  assert.deepEqual((await browse(env, 'public', { etag })).entries.map(item => item.id), [C]);
  await checkCurrent(env);
});

test('作者撤回登记在 D1 不可用时继续挡住旧稿，恢复时两套标记合并补建', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  await withdrawSubmission(env, a);
  bucket.fault = 'fail';
  await assert.rejects(rebuildCommunityAfterWrite(env), err => err.status === 503 && err.publicSyncFailed);
  assert.equal((await withdrawalState(env)).hidden.has(A), true);
  const offline = { ...env, COMMUNITY_DB: { prepare() { throw Error('offline'); }, batch() { throw Error('offline'); } } };
  const cache = cacheFixture(t);
  for (const view of ['public', 'returns']) {
    assert.deepEqual((await browse(offline, view)).entries.map(item => item.id), [B]);
  }
  assert.equal(cache.size, 0, 'D1 故障的降级内容不得缓存');
  bucket.fault = '';
  const jobs = [];
  await browse(env, 'public', { jobs });
  await Promise.all(jobs);
  assert.equal(bucket.attempts, 3);
  assert.equal((await withdrawalState(env)).pending, false);
  await checkCurrent(env);
  assert.deepEqual((await browse(env)).entries.map(item => item.id), [B]);
});

test('匿名化后隐藏旧署名直至重建完成，未迁移 D1 沿用旧快照语义', async t => {
  for (const migrated of [false, true]) {
    const env = fixture(t, { migrated });
    const credit = { submitter: 'test-author', authorUrl: 'https://creator.example.test/' };
    const a = await edit(env, await seed(env), credit);
    await rebuildCommunity(env);
    if (migrated) cacheFixture(t);
    const old = await browse(env);
    assert.equal(old.entries[0].submitter, credit.submitter);
    assert.equal(await anonymizeSubmission(env, a), true);
    env.STRINGS_BUCKET.fault = 'fail';
    await assert.rejects(rebuildCommunityAfterWrite(env), err => err.publicSyncFailed);
    for (const view of ['public', 'returns']) {
      const list = await browse(env, view, { etag: old.etag });
      if (migrated) assert.deepEqual(list.entries, []);
      else assert.equal(list.entries[0].submitter, credit.submitter);
    }
    const html = await (await renderShareResponse({ env, request: new Request(ORIGIN + '/share/community/' + A) })).text();
    assert.ok(!html.includes(credit.submitter) && !html.includes(credit.authorUrl));
    env.STRINGS_BUCKET.fault = '';
    await admin(env, 'rebuild', {});
    for (const view of ['public', 'returns']) {
      const item = (await browse(env, view)).entries[0];
      assert.equal(item.id, A);
      assert.equal(item.submitter, '');
      assert.ok(!item.authorUrl);
    }
  }
});

test('R2 失去回执、条件冲突耗尽、窗口到期后仅重建当前稿件', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await rebuildCommunity(env);
  const b = await edit(env, a, { title: '新标题' });
  bucket.fault = 'lost';
  await assert.rejects(rebuildCommunityAfterWrite(env), err => err.publicSyncFailed);
  assert.equal((await readPublicSync(env)).pending, true, '不凭未确认写入清待办');
  bucket.fault = 'conflict';
  const attempts = bucket.attempts;
  const jobs = [];
  await browse(env, 'public', { jobs });
  await Promise.all(jobs);
  assert.equal(bucket.attempts - attempts, 3);
  assert.equal((await readPublicSync(env)).pending, true);
  bucket.fault = '';
  const latest = await edit(env, b, { title: '再改一次' });
  env.COMMUNITY_DB.sqlite.exec('UPDATE community_public_sync SET retry_at = 0');
  await browse(env, 'returns', { jobs });
  await Promise.all(jobs);
  await checkCurrent(env);
  assert.equal((await browse(env)).entries[0].title, latest.record.title);
  assert.equal((await readRecord(env, 'community', A)).revision, latest.revision);
});

test('扫描后同篇再次改动，第二轮失败也只结清写成的版本', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  const first = await readPublicSync(env);
  bucket.beforePut = async () => {
    await edit(env, a, { nsfw: true });
    bucket.beforePut = () => { bucket.fault = 'fail'; };
  };
  await assert.rejects(rebuildCommunityAfterWrite(env), err => err.publicSyncFailed);
  const state = await readPublicSync(env);
  assert.equal(state.publishedVersion, first.version);
  assert.equal(state.version, first.version + 1);
  assert.deepEqual([...state.hidden], [A]);
  assert.deepEqual((await browse(env)).entries, []);
  bucket.fault = '';
  bucket.beforePut = null;
  await rebuildCommunity(env);
  await checkCurrent(env);
  assert.deepEqual((await browse(env)).entries, []);
});

test('迟到的 R2 条件写与 D1 确认均不能覆盖更晚的快照、清除新待办', async t => {
  const env = fixture(t), db = env.COMMUNITY_DB, bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  let b;
  bucket.beforePut = async () => {
    bucket.beforePut = null;
    b = await edit(env, a, { title: '并发版本' });
    await rebuildCommunity(env);
  };
  await rebuildCommunity(env);
  assert.equal((await browse(env)).entries[0].title, b.record.title);
  await checkCurrent(env);
  const batch = db.batch.bind(db);
  let latest;
  db.batch = async stmts => {
    if (/UPDATE community_public_sync SET published_version/.test(stmts[0].sql)) {
      db.batch = batch;
      const c = await edit(env, b, { title: '胜出的快照' });
      await rebuildCommunity(env);
      latest = await readPublicSync(env);
      await edit(env, c, {}, 'hidden');
    }
    return batch(stmts);
  };
  await rebuildCommunity(env);
  const state = await readPublicSync(env);
  assert.equal(state.publishedVersion, latest.version);
  assert.equal(state.version, latest.version + 1);
  assert.deepEqual([...state.hidden], [A]);
  assert.deepEqual((await browse(env)).entries, []);
  await rebuildCommunity(env);
  await checkCurrent(env);
});

test('D1 确认中断不误报成功，管理端可识别旧快照覆盖并手动重建', async t => {
  const env = fixture(t), db = env.COMMUNITY_DB;
  await seed(env);
  const batch = db.batch.bind(db);
  db.batch = async stmts => {
    if (/UPDATE community_public_sync SET published_version/.test(stmts[0].sql)) throw Error('confirmation failed');
    return batch(stmts);
  };
  await assert.rejects(rebuildCommunityAfterWrite(env), err => err.publicSyncFailed);
  db.batch = batch;
  assert.equal((await admin(env, 'public-sync')).publicSync.pending, true);
  await admin(env, 'rebuild', {});
  await checkCurrent(env);
  await MemoryR2.prototype.put.call(env.STRINGS_BUCKET, KEY, JSON.stringify({ entries: [] }));
  assert.equal((await admin(env, 'public-sync')).publicSync.pending, true);
  await admin(env, 'rebuild', {});
  assert.equal((await browse(env)).entries[0].id, A);
  await checkCurrent(env);
});

test('批量通过与机审恢复只做一次聚合，重试不重复提交稿件', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  await seed(env, A, 'pending');
  await seed(env, B, 'pending');
  const result = await admin(env, 'submissions/batch', {
    action: 'approve', ids: [A, B], expectedReviewVersions: { [A]: 'r1', [B]: 'r1' },
  });
  assert.equal(result.changed, 2, JSON.stringify(result.failed));
  assert.equal(bucket.attempts, 1);
  await checkCurrent(env);
  const c = await seed(env, C, 'pending');
  const key = await prepareModerationPublication(bucket, C, c.revision);
  await edit(env, c, {}, 'approved');
  bucket.fault = 'fail';
  await assert.rejects(repairModerationPublications(env, [key]), err => err.publicSyncFailed);
  assert.ok(await bucket.head(key));
  bucket.fault = '';
  await repairModerationPublications(env);
  await repairModerationPublications(env);
  assert.equal(bucket.attempts, 3);
  assert.equal(await bucket.head(key), null);
  assert.equal((await readRecord(env, 'community', C)).revision, 2);
  await checkCurrent(env);
});

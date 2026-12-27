// 真实处理器、内存 SQLite 事务与 R2 条件写。故障注入仅作用于本文件的合成稿件。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readRecord, writeRecord, commitCommunityBatch, setStoreMode, storeMode, requireWritable } from '../functions/_store.js';
import { normalizeCommunityRecord, rebuildCommunity, rebuildCommunityAfterWrite } from '../functions/_lib.js';
import { readPublicSync } from '../functions/_community-public-sync.js';
import { withdrawSubmission } from '../functions/_community-owner.js';
import { anonymizeSubmission } from '../functions/_account-submissions.js';
import { withdrawalState } from '../functions/_community-withdrawal.js';
import { prepareModerationPublication, repairModerationPublications } from '../functions/_community-moderation.js';
import { onRequestGet as getCommunity } from '../functions/api/community.js';
import { onRequestGet as getAdmin, onRequestPost as postAdmin } from '../functions/api/admin/v2/[[path]].js';
import { onRequestPost as oldAdmin } from '../functions/api/admin/community/[[path]].js';
import { renderShareResponse } from '../functions/_share.js';
import { onRequestGet as getMedia } from '../functions/r2/[[key]].js';
import { onRequestGet as getFeedback } from '../functions/api/feedback-public.js';
import { syncPublicFeedback } from '../functions/_feedback.js';
import { createCommunitySource, COMMUNITY_META_POLL_MS } from '../site/assets/app/community-codex.js';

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

// 已经打开的页面，使用真正的内存缓存、ETag、meta 探测与全量回退。
function openSource(getEnv, jobs) {
  let now = Date.now();
  const source = createCommunitySource({
    storage: null, now: () => now,
    fetcher: (url, init) => getCommunity({ env: getEnv(), request: new Request(url, init), waitUntil: p => jobs.push(p) }),
  });
  return { source, poll() { now += COMMUNITY_META_POLL_MS; return source.load({ checkMeta: true }); } };
}

test('已打开的页面命中旧 meta 缓存后，首轮轮询仍能撤下旧稿、接续补建', async t => {
  const env = fixture(t), jobs = [];
  cacheFixture(t);
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  const { source, poll } = openSource(() => env, jobs);
  assert.equal((await source.load()).entries.length, 2);
  await Promise.all(jobs);
  assert.ok((await browse(env, 'meta')).metaStamp);
  env.STRINGS_BUCKET.fault = 'fail';
  await edit(env, a, {}, 'hidden');
  const next = await poll();
  assert.deepEqual(next.entries.map(item => item.id), [B]);
  assert.equal(next.communityMetaStamp, '');
  await Promise.all(jobs);
  assert.equal(env.STRINGS_BUCKET.attempts, 2, '状态轮询与公开读共用一个补建机会');
  env.STRINGS_BUCKET.fault = '';
  env.COMMUNITY_DB.sqlite.exec('UPDATE community_public_sync SET retry_at = 0');
  await poll();
  await Promise.all(jobs);
  await checkCurrent(env);
  const restored = await poll();
  assert.ok(restored.communityMetaStamp);
  assert.equal((await browse(env, 'meta')).metaStamp, restored.communityMetaStamp);
});

test('已跟踪的 D1 暂不可用时不恢复旧稿，已加载页面清场并可自动恢复', async t => {
  const env = fixture(t), jobs = [];
  cacheFixture(t);
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  let active = env;
  const { source, poll } = openSource(() => active, jobs);
  assert.equal((await source.load()).entries.length, 2);
  await Promise.all(jobs);
  await browse(env, 'meta');
  await edit(env, a, { rating: 'r18g' });
  active = { ...env, COMMUNITY_DB: { prepare() { throw Error('offline'); }, batch() { throw Error('offline'); } } };
  for (const query of ['public', 'returns&codexId=sample&entryId=entry', 'activity']) {
    const request = new Request(ORIGIN + '/api/community?view=' + query);
    const response = await getCommunity({ env: active, request });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('etag'), null);
    assert.ok(!(await response.text()).includes(a.record.title));
  }
  await assert.rejects(poll(), /503/);
  assert.equal(source.peek(), null, '不能把旧列表或故障空列表当作有效资料');
  active = env;
  assert.deepEqual((await poll()).entries.map(item => item.id), [B]);
  await Promise.all(jobs);
  await checkCurrent(env);
});

test('确认后旧程序重新写入过期快照，自动隔离、限时补建且不要求重新审核', async t => {
  const env = fixture(t), jobs = [], bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  const old = await (await bucket.get(KEY)).text();
  await edit(env, a, {}, 'hidden');
  await rebuildCommunity(env);
  await checkCurrent(env);
  await MemoryR2.prototype.put.call(bucket, KEY, old);
  bucket.fault = 'fail';
  assert.equal((await admin(env, 'public-sync')).publicSync.pending, true);
  const views = ['meta', 'public', 'returns', 'activity'];
  const [meta, list, returns, activity] = await Promise.all(views.map(view => browse(env, view, { jobs })));
  assert.equal(meta.metaStamp, '');
  assert.deepEqual(list.entries.map(item => item.id), [B]);
  assert.equal(list.etag, null);
  assert.deepEqual(returns.entries.map(item => item.id), [B]);
  assert.equal(activity.weekCount, 1);
  await Promise.all(jobs);
  assert.equal(bucket.attempts, 3);
  assert.equal((await readPublicSync(env)).pending, true);
  await browse(env, 'public', { jobs });
  await Promise.all(jobs);
  assert.equal(bucket.attempts, 3, '旧快照不绕过补建冷却');
  bucket.fault = '';
  env.COMMUNITY_DB.sqlite.exec('UPDATE community_public_sync SET retry_at = 0');
  await browse(env, 'meta', { jobs });
  await Promise.all(jobs);
  await checkCurrent(env);
  assert.equal(bucket.attempts, 4);
  assert.deepEqual((await browse(env)).entries.map(item => item.id), [B]);
  assert.equal((await readRecord(env, 'community', A)).revision, 2);
});

test('已确认的聚合丢失不能按正常空列表缓存，修复后同一页面可继续读', async t => {
  const env = fixture(t), jobs = [], bucket = env.STRINGS_BUCKET;
  cacheFixture(t);
  await seed(env);
  await rebuildCommunity(env);
  const { source, poll } = openSource(() => env, jobs);
  await source.load();
  await Promise.all(jobs);
  await bucket.delete(KEY);
  bucket.fault = 'fail';
  await assert.rejects(poll(), /503/);
  await Promise.all(jobs);
  assert.equal(source.peek(), null);
  assert.equal((await readPublicSync(env)).pending, true);
  bucket.fault = '';
  await admin(env, 'rebuild', {});
  assert.deepEqual((await poll()).entries.map(item => item.id), [A]);
  await Promise.all(jobs);
  await checkCurrent(env);
});

test('进度单行缺失和读取对象期间旧版本覆盖都不能放行已下架稿', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  const old = await (await bucket.get(KEY)).text();
  await edit(env, a, {}, 'hidden');
  const get = bucket.get.bind(bucket);
  await rebuildCommunity(env);
  bucket.get = async (key, options) => {
    if (key === KEY) {
      bucket.get = get;
      await MemoryR2.prototype.put.call(bucket, KEY, old);
    }
    return get(key, options);
  };
  const list = await browse(env);
  assert.equal(list.metaStamp, '');
  assert.deepEqual(list.entries.map(item => item.id), [B]);
  env.COMMUNITY_DB.sqlite.exec('DELETE FROM community_public_sync');
  await assert.rejects(readPublicSync(env));
  for (const view of ['public', 'returns']) {
    assert.deepEqual((await browse(env, view)).entries.map(item => item.id), [B]);
  }
});

test('同一实例已识别 D1 后，旧快照覆盖同时进度离线也不能退回旧稿', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await rebuildCommunity(env);
  await browse(env);
  const old = await (await bucket.get(KEY)).text();
  await edit(env, a, {}, 'hidden');
  await rebuildCommunity(env);
  await MemoryR2.prototype.put.call(bucket, KEY, old);
  const offline = { ...env, COMMUNITY_DB: { prepare() { throw Error('offline'); }, batch() { throw Error('offline'); } } };
  const response = await getCommunity({ env: offline, request: new Request(ORIGIN + '/api/community?view=public') });
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes(a.record.title));
});

test('绑定丢失时只要聚合仍带 D1 标记，就不能当作独立 R2 部署', async t => {
  const env = fixture(t);
  const a = await seed(env);
  await rebuildCommunity(env);
  await edit(env, a, {}, 'hidden');
  const noDb = { STRINGS_BUCKET: env.STRINGS_BUCKET };
  for (const view of ['public', 'returns&codexId=sample&entryId=entry', 'activity']) {
    const request = new Request(ORIGIN + '/api/community?view=' + view);
    const response = await getCommunity({ env: noDb, request });
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes(a.record.title));
  }
});

const MEDIA_KEY = 'community/protected-img/' + A + '/1.png';
const OLD_TITLE = 'old-r2-only';

function media(env) {
  return getMedia({ env, params: { key: MEDIA_KEY.split('/') }, request: new Request(ORIGIN + '/r2/' + MEDIA_KEY) });
}

async function card(env, id = A) {
  const response = await renderShareResponse({ env, request: new Request(ORIGIN + '/share/community/' + id) });
  assert.ok(response.headers.get('cache-control').includes('no-store'));
  return response.text();
}

// R2 同时留下现用记录与更早的分目录记录，D1 中同 ID 已下架。
async function historicalMedia(t, { tracked = true } = {}) {
  const env = fixture(t, { mode: 'r2' }), bucket = env.STRINGS_BUCKET;
  const legacy = await edit(env, await seed(env), { title: OLD_TITLE, images: [{ key: MEDIA_KEY }] });
  await bucket.put(MEDIA_KEY, 'old-r2-media');
  await bucket.put('community/approved/' + B + '.json', JSON.stringify({ ...legacy.record, id: B }));
  await rebuildCommunity(env);
  if (tracked) {
    await setStoreMode(env, 'd1');
    await edit(env, await seed(env), {}, 'hidden');
    await rebuildCommunity(env);
  }
  const reads = { head: 0, get: 0, media: 0 };
  const get = bucket.get.bind(bucket), head = bucket.head.bind(bucket);
  bucket.get = (key, options) => {
    if (key === KEY) reads.get++;
    if (key === MEDIA_KEY) reads.media++;
    return get(key, options);
  };
  bucket.head = key => {
    if (key === KEY) reads.head++;
    return head(key);
  };
  return { env, bucket, reads, noDb: { ...env, COMMUNITY_DB: undefined } };
}

test('停写期间旧后台仍可读，公开列表、分享、保护图及反馈均不继承旧库可见性', async t => {
  for (const rebuilt of [false, true]) {
    const { env, bucket } = await historicalMedia(t, { tracked: false });
    const item = { id: C, status: 'resolved', progressStatus: 'completed', description: 'old-feedback', publicVisible: true, createdAt: 1000 };
    await writeRecord(env, 'feedback', C, null, { status: 'resolved', record: item });
    await syncPublicFeedback(env, { upsertRecord: item, upsertStatus: item.status });
    assert.equal((await (await getFeedback({ env })).json()).items.length, 1);
    await setStoreMode(env, 'd1');
    await writeRecord(env, 'feedback', C, null, { status: 'resolved', record: { ...item, publicVisible: false } });
    const row = await seed(env);
    await rebuildCommunity(env);
    const { etag } = await browse(env);
    const active = await browse(env, 'activity');
    assert.deepEqual([active.dayCount, active.weekCount], [1, 1]);
    await edit(env, row, {}, 'hidden');
    if (rebuilt) await rebuildCommunity(env);
    await setStoreMode({ ...env }, 'freeze');
    assert.equal((await readRecord({ ...env }, 'community', A)).record.title, OLD_TITLE);
    const before = new Map(bucket.etags);
    const jobs = [];
    for (const view of ['public', 'returns', 'activity', 'meta']) {
      const request = new Request(ORIGIN + '/api/community?view=' + view + '&codexId=sample&entryId=entry',
        { headers: { 'if-none-match': etag } });
      const res = await getCommunity({ env, request, waitUntil: task => jobs.push(task) });
      assert.equal(res.status, 200, view);
      const payload = await res.json();
      if (view === 'activity') assert.deepEqual([payload.dayCount, payload.weekCount], [0, 0]);
      else assert.ok(!payload.entries?.length && !payload.metaStamp && !payload.total, view);
    }
    assert.match(await card({ ...env }), /noindex/);
    assert.equal((await media({ ...env })).status, 503);
    assert.equal((await getFeedback({ env })).status, 503);
    assert.deepEqual(jobs, []);
    assert.deepEqual(bucket.etags, before);
    await setStoreMode({ ...env }, 'r2');
    assert.ok((await card(env)).includes(OLD_TITLE));
    assert.equal((await media(env)).status, 200);
    assert.equal((await (await getFeedback({ env })).json()).items.length, 1);
  }
});

test('重建已确认跟踪后，即使旧写入擦掉标记，本实例缺开关也不能恢复旧库', async t => {
  const { noDb, bucket } = await historicalMedia(t);
  const previous = await bucket.get(KEY);
  await bucket.put(KEY, await previous.text(), { onlyIf: { etagMatches: previous.etag } });
  assert.ok(!(await bucket.head(KEY)).customMetadata?.publicVersion);
  assert.match(await card(noDb), /noindex/);
  assert.equal((await media(noDb)).status, 503);
  assert.equal((await getFeedback({ env: noDb })).status, 503);
});

test('R2 写入后丢失或倒退的同步进度不能被后台记成成功重建', async t => {
  for (const fault of ['DELETE FROM community_public_sync', 'UPDATE community_public_sync SET version=1']) {
    const env = fixture(t), db = env.COMMUNITY_DB;
    await seed(env);
    const execute = db.batch.bind(db);
    db.batch = async statements => {
      if (/UPDATE community_public_sync SET published_version/.test(statements[0].sql)) {
        db.batch = execute;
        db.sqlite.exec(fault);
      }
      return execute(statements);
    };
    await admin(env, 'rebuild', {}, { code: 503 });
    assert.equal((await env.STRINGS_BUCKET.head(KEY)).customMetadata.publicVersion, '2');
    assert.equal(db.rows('SELECT * FROM admin_ops').length, 0);
    assert.equal(db.rows('SELECT * FROM community_public_changes').length, 1);
  }
});

test('切换存储时游客凭据不会误报永久删除，恢复后仍可核对', async t => {
  const { digestHex } = await import('../functions/_community-owner.js');
  const { onRequestPost: owner } = await import('../functions/api/community-owner.js');
  const env = fixture(t), secret = '3'.repeat(64);
  await edit(env, await seed(env), { ownerDigest: await digestHex(secret) });
  async function status() {
    const request = new Request(ORIGIN + '/api/community-owner', { method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify({ id: A, action: 'status' }) });
    const res = await owner({ env, request });
    const body = await res.json();
    assert.notEqual(body.code, 'GONE');
    return [res.status, body.status];
  }
  assert.deepEqual(await status(), [200, 'approved']);
  await setStoreMode({ ...env }, 'freeze');
  assert.equal((await status())[0], 503);
  await setStoreMode(env, 'freeze');
  assert.equal((await status())[0], 503);
  await setStoreMode(env, 'd1');
  assert.deepEqual(await status(), [200, 'approved']);
});

test('上传清单不能授权维护期间继续上传缩略图和原图', async t => {
  const { digestHex } = await import('../functions/_community-owner.js');
  const { onRequestPost, onRequestPut } = await import('../functions/api/submit-upload.js');
  const env = fixture(t), url = ORIGIN + '/api/submit-upload';
  const data = new Uint8Array([255, 216, 255, 224, 0, 4, 1, 2, 255, 217]);
  const file = { size: data.length, ext: 'jpg', sha256: await digestHex(data) };
  const headers = { 'idempotency-key': crypto.randomUUID(), 'cf-connecting-ip': '192.0.2.30' };
  const start = await onRequestPost({ env, request: new Request(url, { method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ images: [{ original: file, preview: file }] }) }) });
  assert.equal(start.status, 200);
  await setStoreMode({ ...env }, 'freeze');
  const before = new Map(env.STRINGS_BUCKET.etags);
  for (const kind of ['preview', 'original']) {
    const res = await onRequestPut({ env, request: new Request(url, { method: 'PUT',
      headers: { ...headers, 'x-upload-part': '0.' + kind, 'content-length': String(data.length) }, body: data }) });
    assert.equal(res.status, 503);
    assert.deepEqual(env.STRINGS_BUCKET.etags, before);
  }
});

test('刚迁移并重建，旧库探测缓存不能遮住随后发生的下架', async t => {
  const env = fixture(t, { migrated: false });
  const a = await seed(env);
  await rebuildCommunity(env);
  const { etag } = await browse(env);
  env.COMMUNITY_DB.sqlite.exec(SYNC);
  await rebuildCommunity(env);
  await edit(env, a, {}, 'hidden');
  assert.equal((await browse(env, 'public', { etag })).entries.length, 0);
  assert.equal((await browse(env, 'meta')).metaStamp, '');
});

test('进度首次核对时对象尚不存在，读头后出现的无版本快照不能放出旧稿', async t => {
  for (const view of ['public', 'returns', 'activity']) {
    const env = fixture(t, { mode: 'r2', migrated: false }), bucket = env.STRINGS_BUCKET;
    await seed(env);
    await rebuildCommunity(env);
    const previous = await bucket.get(KEY);
    await setStoreMode(env, 'd1');
    await seed(env, A, 'hidden');
    env.COMMUNITY_DB.sqlite.exec(SYNC);
    await bucket.delete(KEY);
    const head = bucket.head.bind(bucket);
    let replaced = false;
    bucket.head = async key => {
      const current = await head(key);
      if (key === KEY && !replaced) {
        replaced = true;
        assert.equal(current, null);
        await bucket.put(key, await previous.text(), { customMetadata: previous.customMetadata,
          onlyIf: new Headers({ 'if-none-match': '*' }) });
      }
      return current;
    };
    for (let i = 0; i < 2; i++) {
      const result = await browse(env, view);
      assert.equal(result.entries?.length ?? result.weekCount, 0, view);
    }
    assert.ok(replaced);
  }
});

test('新后台不沿用热缓存中的 D1 写权限，读取请求体期间切换也要拦截', async t => {
  for (const mode of ['freeze', 'r2']) {
    const { env, bucket } = await historicalMedia(t);
    const db = env.COMMUNITY_DB;
    db.sqlite.exec(await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql'));
    await writeRecord(env, 'community', A, await readRecord(env, 'community', A), { status: 'deleted', deleted: true });
    const before = new Map(bucket.etags);
    for (const duringBody of [true, false]) {
      for (const [route, body] of [['nsfw-zone', { enabled: true }], ['submissions/batch', { action: 'purge', ids: [A] }]]) {
        await setStoreMode(env, 'd1');
        assert.equal(await storeMode(env), 'd1');
        const switchMode = () => setStoreMode({ ...env }, mode);
        if (!duringBody) await switchMode();
        const request = new Request(ORIGIN + '/api/admin/v2/' + route, { method: 'POST',
          headers: { authorization: 'Bearer test-only', 'content-type': 'application/json' } });
        request.json = async () => { if (duringBody) await switchMode(); return body; };
        const response = await postAdmin({ env, request, params: { path: route.split('/') } });
        assert.equal(response.status, 409);
        assert.equal((await response.json()).storeMode, mode);
        assert.equal(db.rows('SELECT COUNT(*) n FROM engagement_tombstones')[0].n, 0);
        assert.deepEqual(bucket.etags, before);
      }
    }
  }
});

test('已封存的稿件在列出图片时切回备份，旧删除操作不能清掉共享图片', async t => {
  const { env, bucket } = await historicalMedia(t);
  env.COMMUNITY_DB.sqlite.exec(await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql'));
  await writeRecord(env, 'community', A, await readRecord(env, 'community', A), { status: 'deleted', deleted: true });
  const list = bucket.list.bind(bucket);
  let switched = false;
  bucket.list = async options => {
    const result = await list(options);
    if (MEDIA_KEY.startsWith(options.prefix) && options.prefix.includes(A)) {
      switched = true;
      await setStoreMode({ ...env }, 'r2');
    }
    return result;
  };
  await admin(env, 'submissions/purge', { id: A }, { code: 409 });
  assert.ok(switched);
  assert.equal(await (await media(env)).text(), 'old-r2-media');
});

test('分享卡丢失绑定后不能读取旧 R2 正文，也不能借旧目录绕开撤权', async t => {
  const { env, noDb, reads } = await historicalMedia(t);
  for (const id of [A, B]) {
    for (const target of [env, noDb]) {
      const html = await card(target, id);
      assert.ok(!html.includes(OLD_TITLE) && !html.includes(MEDIA_KEY), id);
      assert.match(html, /noindex/);
    }
  }
  assert.equal(reads.get, 0);
});

test('保护图丢失绑定后不能凭旧 R2 正文提供，读取正文前即拒绝', async t => {
  const { env, noDb, reads } = await historicalMedia(t);
  assert.equal((await media(env)).status, 404);
  const result = await media(noDb);
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
  assert.ok(!(await result.text()).includes('old-r2-media'));
  assert.equal(reads.media, 0);
  assert.equal(reads.get, 0);
});

test('旧 R2 站点与明确回退 R2 均可读分享和保护图，不下载聚合', async t => {
  for (const tracked of [false, true]) {
    const { env, noDb, reads } = await historicalMedia(t, { tracked });
    const target = tracked ? env : noDb;
    if (tracked) await setStoreMode(env, 'r2');
    for (const id of [A, B]) assert.ok((await card(target, id)).includes(OLD_TITLE));
    const result = await media(target);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), 'old-r2-media');
    assert.equal(reads.get, 0);
    if (tracked) assert.equal(reads.head, 0);
  }
});

test('空开关不能冒充明确回退，旧快照覆盖也不能抹掉同一实例的跟踪证据', async t => {
  const { env, bucket, noDb, reads } = await historicalMedia(t);
  await browse(env);
  const snapshot = await (await bucket.get(KEY)).text();
  await MemoryR2.prototype.put.call(bucket, KEY, snapshot);
  env.COMMUNITY_DB.sqlite.exec("DELETE FROM store_settings WHERE name = 'community_store'");
  const unset = { ...env }; // 新请求独立读取开关
  const initial = reads.get;
  for (const target of [unset, noDb]) {
    assert.match(await card(target), /noindex/);
    assert.equal((await media(target)).status, 503);
    const response = await getCommunity({ env: target, request: new Request(ORIGIN + '/api/community?view=public') });
    assert.equal(response.status, 503);
  }
  assert.equal(reads.get, initial);
});

test('真实 D1 分享与图片不必取聚合，取图时若从旧 R2 切到 D1 则停止交付', async t => {
  const { env, bucket, reads } = await historicalMedia(t);
  const current = await readRecord(env, 'community', A);
  const live = await edit(env, current, { images: [{ key: MEDIA_KEY }] }, 'approved');
  assert.ok((await card(env)).includes(live.record.title));
  assert.equal((await media(env)).status, 200);
  await edit(env, live, {}, 'hidden');
  await setStoreMode(env, 'r2');
  bucket.afterGet = async key => { if (key === MEDIA_KEY) await setStoreMode(env, 'd1'); };
  assert.equal((await media(env)).status, 404);
  assert.equal(reads.head + reads.get, 0);
});

test('旧 R2 分享取到正文时已切为 D1，不能发出旧卡', async t => {
  const { env, bucket, reads } = await historicalMedia(t);
  await setStoreMode(env, 'r2');
  bucket.afterGet = async key => {
    if (key === 'community/records/' + A + '.json') await setStoreMode(env, 'd1');
  };
  const html = await card(env);
  assert.ok(!html.includes(OLD_TITLE));
  assert.match(html, /noindex/);
  assert.equal(reads.head + reads.get, 0);
});

test('保护图离开 D1 或授权复核故障时均取消已打开的图片流', async t => {
  for (const failed of [false, true]) {
    const { env, bucket } = await historicalMedia(t);
    await edit(env, await readRecord(env, 'community', A), { images: [{ key: MEDIA_KEY }] }, 'approved');
    let cancelled = false;
    const get = bucket.get.bind(bucket);
    bucket.get = async (key, options) => {
      const object = await get(key, options);
      if (key !== MEDIA_KEY) return object;
      if (failed) env.COMMUNITY_DB = { prepare() { throw Error('offline'); }, batch() {} };
      else await setStoreMode(env, 'r2');
      return { ...object, body: new ReadableStream({ cancel() { cancelled = true; } }) };
    };
    assert.equal((await media(env)).status, failed ? 503 : 404);
    assert.equal(cancelled, true);
  }
});

function manualRebuild(env) {
  const action = 'rebuild-public-index';
  const request = new Request(ORIGIN + '/api/admin/community/' + action, {
    method: 'POST', headers: { authorization: 'Bearer test-only', 'content-type': 'application/json' }, body: '{}',
  });
  return oldAdmin({ env, request, params: { path: [action] } });
}

test('跟踪站点缺绑定时旧后台不能拿同 ID 的 R2 旧稿重建、消除版本证据', async t => {
  const { noDb, env, bucket } = await historicalMedia(t);
  const before = new Map(bucket.etags);
  assert.equal((await manualRebuild(noDb)).status, 503);
  await assert.rejects(rebuildCommunity(noDb), error => error.status === 503);
  await assert.rejects(rebuildCommunityAfterWrite(noDb), error => error.publicSyncFailed);
  assert.deepEqual(bucket.etags, before);
  assert.deepEqual((await browse(env)).entries, []);
});

test('跟踪站点缺绑定时不得直接写入旧记录或绕过入口预检', async t => {
  const { noDb, env, bucket } = await historicalMedia(t);
  const before = new Map(bucket.etags);
  await assert.rejects(seed(noDb, C), error => error.canonicalNotAttempted && error.status === 503);
  await assert.rejects(requireWritable(noDb), error => error.status === 503);
  await assert.rejects(storeMode(noDb), error => error.status === 503);
  await assert.rejects(readRecord(noDb, 'community', A), error => error.status === 503);
  await admin(noDb, 'rebuild', {}, { code: 503 });
  assert.deepEqual(bucket.etags, before);
  assert.equal((await readRecord(env, 'community', A)).status, 'hidden');
});

test('明确回退后即使仍有 D1 标记，旧后台也能从指定 R2 写入并重建', async t => {
  const { env, bucket } = await historicalMedia(t);
  await setStoreMode(env, 'r2');
  await requireWritable(env);
  await seed(env, C);
  assert.equal((await manualRebuild(env)).status, 200);
  assert.equal((await bucket.head(KEY)).customMetadata.publicVersion, undefined);
  assert.deepEqual((await browse(env)).entries.map(row => row.id).sort(), [A, B, C]);
});

test('写入前开关为空不能借用已缓存的回退授权，freeze 仍允许旧读、禁止写', async t => {
  for (const attempt of [requireWritable, env => seed(env, C)]) {
    const { env, bucket } = await historicalMedia(t);
    await setStoreMode(env, 'r2');
    assert.equal(await storeMode(env), 'r2');
    env.COMMUNITY_DB.sqlite.exec("DELETE FROM store_settings WHERE name = 'community_store'");
    const before = new Map(bucket.etags);
    await assert.rejects(attempt(env), error => error.status === 503);
    await setStoreMode(env, 'freeze');
    assert.equal((await readRecord(env, 'community', A)).record.title, OLD_TITLE);
    await assert.rejects(attempt(env), error => error.frozen);
    assert.deepEqual(bucket.etags, before);
  }
});

async function loseSyncTable(t) {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await seed(env, B);
  await rebuildCommunity(env);
  await edit(env, a, {}, 'hidden');
  const [progress] = env.COMMUNITY_DB.rows('SELECT * FROM community_public_sync');
  env.COMMUNITY_DB.sqlite.exec('DROP TABLE community_public_sync');
  return { env, bucket, progress };
}

test('进度表缺失但聚合有标记，列表、活动和返图核对正文，不能放行旧稿', async t => {
  const { env } = await loseSyncTable(t);
  const jobs = [];
  for (const view of ['public', 'returns']) {
    const data = await browse(env, view, { jobs });
    assert.deepEqual(data.entries.map(row => row.id), [B]);
    assert.equal(data.etag, null);
  }
  assert.equal((await browse(env, 'activity')).weekCount, 1);
  assert.equal((await browse(env, 'meta')).metaStamp, '');
  assert.deepEqual(jobs, []);
});

test('进度表缺失时后台不可清掉已发布版本，修复进度后可重建', async t => {
  const { env, bucket, progress } = await loseSyncTable(t);
  const before = new Map(bucket.etags);
  await admin(env, 'rebuild', {}, { code: 503 });
  assert.equal((await manualRebuild(env)).status, 503);
  await admin(env, 'public-sync', undefined, { code: 503 });
  assert.deepEqual(bucket.etags, before);
  env.COMMUNITY_DB.sqlite.exec(SYNC);
  // 单独重建表会把版本号重置为 1，可能比原快照、未结变更都旧。恢复测试使用原进度备份。
  await admin(env, 'rebuild', {}, { code: 503 });
  const jobs = [];
  assert.deepEqual((await browse(env, 'public', { jobs })).entries.map(row => row.id), [B]);
  assert.deepEqual(jobs, []);
  assert.deepEqual(bucket.etags, before);
  env.COMMUNITY_DB.sqlite.prepare('UPDATE community_public_sync SET version=?, published_version=?, published_at=?, retry_at=?')
    .run(progress.version, progress.published_version, progress.published_at, progress.retry_at);
  await admin(env, 'rebuild', {});
  await checkCurrent(env);
  assert.deepEqual((await browse(env)).entries.map(row => row.id), [B]);
});

test('即便没有未结变更，聚合序号高于 D1 版本也不触发降版重建', async t => {
  const env = fixture(t), jobs = [];
  await seed(env);
  await rebuildCommunity(env);
  const before = new Map(env.STRINGS_BUCKET.etags);
  env.COMMUNITY_DB.sqlite.exec('UPDATE community_public_sync SET version=1,published_version=0');
  assert.deepEqual(env.COMMUNITY_DB.rows('SELECT * FROM community_public_changes'), []);
  assert.deepEqual((await browse(env, 'public', { jobs })).entries.map(row => row.id), [A]);
  assert.deepEqual(jobs, []);
  await admin(env, 'rebuild', {}, { code: 503 });
  assert.deepEqual(env.STRINGS_BUCKET.etags, before);
});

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

test('作者撤回登记在进度查询失败时继续挡住旧稿，恢复时两套标记合并补建', async t => {
  const env = fixture(t), bucket = env.STRINGS_BUCKET;
  const a = await seed(env);
  await seed(env, B);
  const c = await seed(env, C);
  await rebuildCommunity(env);
  await withdrawSubmission(env, a);
  await edit(env, c, { anonymous: true });
  bucket.fault = 'fail';
  await assert.rejects(rebuildCommunityAfterWrite(env), err => err.status === 503 && err.publicSyncFailed);
  assert.equal((await withdrawalState(env)).hidden.has(A), true);
  const offline = { ...env, COMMUNITY_DB: {
    prepare(sql) {
      if (/community_public_sync/.test(sql)) throw Error('progress unavailable');
      return env.COMMUNITY_DB.prepare(sql);
    },
    batch: statements => env.COMMUNITY_DB.batch(statements),
  } };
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
  assert.deepEqual((await browse(env)).entries.map(item => item.id).sort(), [B, C]);
});

test('旧库和 R2 权威在 D1 故障时仍沿用撤回登记，不把降级结果写进缓存', async t => {
  const cache = cacheFixture(t);
  for (const mode of ['r2', 'd1']) {
    const env = fixture(t, { mode, migrated: false });
    const a = await seed(env);
    await seed(env, B);
    await rebuildCommunity(env);
    await withdrawSubmission(env, a);
    const offline = { ...env, COMMUNITY_DB: { prepare() { throw Error('offline'); }, batch() { throw Error('offline'); } } };
    for (const view of ['public', 'returns']) {
      assert.deepEqual((await browse(offline, view)).entries.map(item => item.id), [B]);
    }
  }
  assert.equal(cache.size, 0);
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

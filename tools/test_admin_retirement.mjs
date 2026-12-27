// 阶段 5 的切换演练。只在内存中调用实际处理器，既不读取配置或密钥，也不连接正式库。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readRecord, writeRecord, setStoreMode } from '../functions/_store.js';
import { rebuildCommunity, rebuildCommunityAfterWrite } from '../functions/_lib.js';
import { onRequestGet as community } from '../functions/api/community.js';
import * as old from '../functions/api/admin/community/[[path]].js';
import * as v2 from '../functions/api/admin/v2/[[path]].js';
import * as feedback from '../functions/api/admin/feedback.js';
import * as decide from '../functions/api/admin/feedback-decide.js';
import * as removeFeedback from '../functions/api/admin/feedback-delete.js';
import * as birthday from '../functions/api/admin/birthday-messages.js';

const EXTRA = await readMigrations('0006_birthday_wishes.sql', '0007_birthday_messages.sql', '0010_admin_ops.sql',
  '0013_community_public_sync.sql');
const KEY = 'community/community.json';
const ID = 'a0000001', NEXT = 'a0000002', FB = 'f0000001';
const paths = new Map([[old, 'community'], [v2, 'v2'], [feedback, 'feedback'], [decide, 'feedback-decide'], [birthday, 'birthday-messages']]);

function fixture(t, mode = 'd1') {
  const db = storeDb(mode, EXTRA);
  t.after(() => db.sqlite.close());
  return { COMMUNITY_DB: db, STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: '/r2', ADMIN_TOKEN: 'fixture' };
}

function seed(env, status = 'pending', id = ID) {
  const record = { id, status, title: 'fixture', prompt: 'synthetic', createdAt: 100, nominate: true,
    images: [{ key: `community/protected-img/${id}/1.webp` }] };
  return writeRecord(env, 'community', id, null, { status, record });
}

async function call(env, api, route, body, code = 200, token = 'fixture') {
  const path = route.split('?')[0];
  const url = 'https://example.test/api/admin/' + paths.get(api) + (path ? '/' : '') + route;
  const request = new Request(url, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const handler = body === undefined ? api.onRequestGet : api.onRequestPost;
  const response = await handler({ env, request, params: { path: path.split('/') } });
  assert.equal(response.status, code, request.method + ' ' + url);
  return response.headers.get('content-type').startsWith('application/json') ? response.json() : response;
}

async function publicIds(env) {
  const response = await community({ env, request: new Request('https://example.test/api/community?view=public') });
  assert.equal(response.status, 200);
  return (await response.json()).entries.map(item => item.id);
}

const operations = env => env.COMMUNITY_DB.rows('SELECT action, target, detail FROM admin_ops ORDER BY id')
  .map(row => ({ ...row, detail: JSON.parse(row.detail) }));

test('两代后台同读同一稿，过期批准不重放，操作来源不能由前端伪造', async t => {
  const env = fixture(t);
  await seed(env);
  await seed(env, 'pending', NEXT);
  env.COMMUNITY_DB.sqlite.exec("INSERT INTO admin_ops (at, action, summary) VALUES (1, 'approve', 'history')");
  await call(env, old, '?status=pending', undefined, 401, '');
  await call(env, v2, 'submissions?status=pending', undefined, 401, '');
  const { item } = await call(env, v2, 'submission?id=' + ID);
  const approve = { id: ID, expectedReviewVersion: item.reviewVersion, source: 'legacy', detail: { source: 'legacy' } };
  const saved = await call(env, v2, 'submissions/approve', approve);
  assert.deepEqual(await publicIds(env), [ID]);
  const [seen] = (await call(env, old, '?status=approved')).items;
  assert.deepEqual([seen.id, seen.reviewVersion], [ID, saved.item.reviewVersion]);
  await call(env, v2, 'submissions/approve', approve, 409);
  assert.equal((await readRecord(env, 'community', ID)).revision, 2);
  await call(env, old, 'unpublish', { id: ID, expectedReviewVersion: seen.reviewVersion, source: 'v2' });
  const hidden = await call(env, v2, 'submission?id=' + ID + '&checkPublic=1');
  assert.deepEqual([hidden.item.status, hidden.item.reviewVersion, hidden.publicSynced], ['hidden', 'r3', true]);
  assert.deepEqual(await publicIds(env), []);
  await call(env, v2, 'submissions/batch', { action: 'approve', ids: [NEXT], expectedReviewVersions: { [NEXT]: 'r1' } });
  const ops = operations(env);
  assert.deepEqual(ops.map(row => [row.action, row.detail?.source]), [
    ['approve', undefined], ['approve', 'v2'], ['unpublish', 'legacy'], ['batch:approve', 'v2'],
  ]);
  assert.equal(ops[1].target, ID);
  assert.deepEqual(ops[3].detail.ids, [NEXT]);
  const visible = (await call(env, v2, 'ops')).items;
  assert.equal(visible.length, 4);
  assert.ok(visible.every(row => !('source' in row) && !('detail' in row)));
});

test('满批长编号的操作记录仍是完整 JSON，并保留来源和每个成功编号', async t => {
  const env = fixture(t);
  const ids = Array.from({ length: 100 }, (_, i) => String(i + 1).padStart(40, '0'));
  for (const id of ids) await seed(env, 'pending', id);
  const expectedReviewVersions = Object.fromEntries(ids.map(id => [id, 'r1']));
  const batch = await call(env, v2, 'submissions/batch', { action: 'approve', ids, expectedReviewVersions });
  assert.equal(batch.changed, ids.length);
  const [op] = operations(env);
  assert.equal(op.detail.source, 'v2');
  assert.deepEqual(op.detail.ids, ids);
});

test('D1 已保存但 R2 未同步，两个入口同读新版本，重建与过期重试不再审批', async t => {
  const env = fixture(t);
  await seed(env);
  const bucket = env.STRINGS_BUCKET;
  const put = bucket.put.bind(bucket);
  bucket.put = (key, ...args) => {
    if (key === KEY) throw new Error('injected failure');
    return put(key, ...args);
  };
  const approve = { id: ID, expectedReviewVersion: 'r1' };
  await call(env, v2, 'submissions/approve', approve, 503);
  assert.equal((await call(env, old, '?status=approved')).items[0].reviewVersion, 'r2');
  assert.equal((await call(env, v2, 'submission?id=' + ID + '&checkPublic=1')).publicSynced, false);
  assert.deepEqual(operations(env), [], '审核动作没走完时，不能用操作记录推断稿件未保存');
  bucket.put = put;
  await call(env, v2, 'rebuild', {});
  await call(env, old, 'approve', approve, 409);
  assert.deepEqual(await publicIds(env), [ID]);
  assert.equal((await readRecord(env, 'community', ID)).revision, 2);
  assert.deepEqual(operations(env).map(row => [row.action, row.detail.source]), [['rebuild', 'v2']]);
});

test('停写不能用旧备份覆盖 D1 下架结果，恢复后两种模式仍可读取自己的记录', async t => {
  const env = fixture(t, 'r2');
  await seed(env, 'approved');
  await call(env, old, 'rebuild-public-index', {});
  assert.deepEqual(await publicIds(env), [ID]);
  await call(env, v2, 'overview', undefined, 409);
  await setStoreMode(env, 'd1');
  await seed(env, 'hidden');
  await rebuildCommunity(env);
  assert.deepEqual(await publicIds(env), []);
  await setStoreMode(env, 'freeze');
  const before = new Map(env.STRINGS_BUCKET.etags);
  await call(env, v2, 'rebuild', {}, 409);
  await call(env, v2, 'overview', undefined, 409);
  assert.equal((await call(env, old, '?status=approved')).items[0].id, ID, 'freeze 读的是旧 R2 记录');
  for (const route of ['rebuild-public-index', 'topic', 'moderation', 'unpublish']) {
    await call(env, old, route, { id: ID, title: 'sample', tag: 'sample', mode: 'off' }, 503);
  }
  await assert.rejects(rebuildCommunity(env), error => error.frozen && error.status === 503);
  await assert.rejects(rebuildCommunityAfterWrite(env), error => error.status === 503);
  assert.deepEqual(env.STRINGS_BUCKET.etags, before);
  assert.deepEqual(await publicIds(env), []);
  await setStoreMode(env, 'd1');
  assert.equal((await call(env, v2, 'submission?id=' + ID)).item.status, 'hidden');
  assert.deepEqual(await publicIds(env), []);
  await setStoreMode(env, 'r2');
  assert.equal((await call(env, old, '?status=approved')).items[0].id, ID);
  assert.deepEqual(operations(env).map(row => [row.action, row.detail.source]), [['rebuild', 'legacy']]);
});

test('重建读头时转入停写，不能把不同存储模式的记录混在一起发布', async t => {
  const env = fixture(t);
  await seed(env, 'approved');
  await rebuildCommunity(env);
  const bucket = env.STRINGS_BUCKET;
  const head = bucket.head.bind(bucket);
  const previous = (await head(KEY)).etag;
  bucket.head = async key => {
    if (key === KEY) await setStoreMode(env, 'freeze');
    return head(key);
  };
  await assert.rejects(rebuildCommunity(env), error => error.frozen);
  assert.equal((await head(KEY)).etag, previous);
  assert.deepEqual(await publicIds(env), [ID]);
});

test('维护时重试已处理的反馈或已封存的墓碑也不能重写旧反馈快照', async t => {
  const env = fixture(t, 'r2');
  const record = { id: FB, status: 'resolved', editVersion: 'saved', description: 'sample', createdAt: 100,
    progressStatus: 'completed', adminReply: 'ok', publicVisible: true };
  await writeRecord(env, 'feedback', FB, null, { status: 'resolved', record });
  const deleted = await writeRecord(env, 'feedback', NEXT, null, { status: 'pending', record: { id: NEXT } });
  await writeRecord(env, 'feedback', NEXT, deleted, { status: 'pending', deleted: true });
  await setStoreMode(env, 'freeze');
  const before = new Map(env.STRINGS_BUCKET.etags);
  await call(env, decide, '', { id: FB, expectedEditVersion: 'old', progressStatus: 'completed', adminReply: 'ok', publicVisible: true }, 503);
  await call(env, removeFeedback, '', { id: NEXT, status: 'pending' }, 503);
  assert.deepEqual(env.STRINGS_BUCKET.etags, before);
  assert.deepEqual(operations(env), []);
});

test('仍在用的共用接口能读取受保护图片、入典清单、跨组反馈回执和生日留言', async t => {
  const env = fixture(t);
  const item = await seed(env, 'approved');
  const key = item.record.images[0].key;
  await env.STRINGS_BUCKET.put(key, new Uint8Array([1, 2, 3]));
  await call(env, old, 'asset?key=' + key, undefined, 401, '');
  const asset = await call(env, old, 'asset?key=' + key);
  assert.equal(asset.headers.get('cache-control'), 'private, no-store');
  assert.equal((await asset.arrayBuffer()).byteLength, 3);
  assert.equal((await call(env, old, 'nominations')).items[0].id, ID);
  await writeRecord(env, 'feedback', FB, null, { status: 'pending',
    record: { id: FB, type: 'other', message: 'sample', createdAt: 100, status: 'pending' } });
  const form = { id: FB, progressStatus: 'completed', adminReply: 'sample', publicVisible: true, expectedEditVersion: '' };
  const saved = await call(env, decide, '', form);
  const receipt = await call(env, feedback, '?id=' + FB);
  assert.deepEqual([receipt.item.status, receipt.item.editVersion, receipt.publicSynced], ['resolved', saved.item.editVersion, true]);
  assert.equal((await call(env, decide, '', form)).item.editVersion, receipt.item.editVersion);
  assert.equal((await call(env, birthday, '')).enabled, true);
});

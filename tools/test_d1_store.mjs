// 投稿与反馈记录改存 D1：存储开关、搬迁停写、乐观锁、永久删除、查重、反馈分页与公开页，
// 以及同一批操作在 R2 和 D1 下各要几次存储请求（写进验收报告）。
import assert from 'node:assert/strict';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import {
  storeMode, setStoreMode, readRecord, writeRecord, countPending, importStatements, recordRevision, approvedDuplicateCandidates,
} from '../functions/_store.js';
import { findCommunityRecord, moveCommunityRecord, normalizeCommunityRecord } from '../functions/_lib.js';
import { reviewVersion } from '../functions/_admin-community.js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestGet as getFeedback } from '../functions/api/admin/feedback.js';
import { onRequestPost as updateFeedback } from '../functions/api/admin/feedback-decide.js';
import { onRequestPost as deleteFeedback } from '../functions/api/admin/feedback-delete.js';
import { onRequestPost as submitFeedback } from '../functions/api/feedback.js';
import { onRequestGet as getPublicFeedback } from '../functions/api/feedback-public.js';

const origin = 'https://hub.test';
const ADMIN = 'admin-test';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
let passed = 0;

async function check(name, fn) {
  await fn();
  passed += 1;
  console.log('PASS ' + name);
}

// ---- 计数：R2 每次 get/head/put/list/delete 算一次，D1 每次查询或整批算一次 ----
class CountingR2 extends MemoryR2 {
  constructor() { super(); this.calls = 0; }
  async get(...args) { this.calls++; return super.get(...args); }
  async head(...args) { this.calls++; return super.head(...args); }
  async put(...args) { this.calls++; return super.put(...args); }
  async list(...args) { this.calls++; return super.list(...args); }
  async delete(...args) { this.calls++; return super.delete(...args); }
}
const statementProto = Object.getPrototypeOf(new SqliteD1('').prepare('SELECT 1'));
for (const name of ['all', 'run', 'first']) {
  const original = statementProto[name];
  statementProto[name] = function (...args) {
    if (this.owner.trips !== undefined) this.owner.trips += 1;
    return original.apply(this, args);
  };
}
function counted(db) {
  db.trips = 0;
  const batch = db.batch.bind(db);
  db.batch = async statements => { db.trips += 1; return batch(statements); };
  return db;
}

function makeEnv(mode, extra = {}) {
  return { STRINGS_BUCKET: new CountingR2(), STRINGS_PUBLIC_BASE: origin, ADMIN_TOKEN: ADMIN,
    COMMUNITY_DB: counted(storeDb(mode)), ...extra };
}

function record(id, fields = {}) {
  return { id, title: `标题 ${id}`, prompt: `prompt ${id}`, category: ['随手分享'], images: [{ key: `community/img/${id}/1.jpg` }],
    createdAt: 1_700_000_000_000 + parseInt(id.slice(1), 16), ...fields };
}

async function put(env, status, fields, id = 'c' + crypto.randomUUID().replace(/-/g, '').slice(0, 15)) {
  const rec = normalizeCommunityRecord(record(id, fields), status);
  await writeRecord(env, 'community', id, null, { status, record: rec });
  return id;
}

const adminRequest = (path, body) => new Request(origin + path, {
  method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
  headers: { authorization: 'Bearer ' + ADMIN, ...(body ? { 'content-type': 'application/json' } : {}) },
});
const admin = (env, route, body) => (body ? adminPost : adminGet)({ env, params: { path: route ? route.split('/') : [] },
  request: adminRequest('/api/admin/community' + (route ? '/' + route : ''), body) });
const adminList = (env, status) => adminGet({ env, params: {}, request: adminRequest('/api/admin/community?status=' + status) });
const feedbackList = (env, status, cursor = '') => getFeedback({ env,
  request: adminRequest(`/api/admin/feedback?status=${status}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`) });
const feedbackUpdate = (env, body) => updateFeedback({ env, request: adminRequest('/api/admin/feedback-decide', body) });
const feedbackDelete = (env, body) => deleteFeedback({ env, request: adminRequest('/api/admin/feedback-delete', body) });
const publicFeedback = env => getPublicFeedback({ env, request: new Request(origin + '/api/feedback-public') });
const postFeedback = (env, ip = '203.0.113.20') => submitFeedback({ env, waitUntil() {},
  request: new Request(origin + '/api/feedback', { method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
    body: JSON.stringify({ type: 'site_bug', description: '复制按钮点了没有反应，刷新后也一样。', contact: 'qq 12345', context: {} }) }) });
const jpg = new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217]);
function postSubmission(env) {
  const form = new FormData();
  form.set('requestKey', crypto.randomUUID());
  form.set('consent', '1');
  form.set('prompt', '1girl, smile');
  const bytes = Uint8Array.from(jpg);
  bytes[4] = Math.floor(Math.random() * 250);
  form.append('images', new File([bytes], '1.jpg'));
  return submit({ env, request: new Request(origin + '/api/submit', { method: 'POST', body: form,
    headers: { 'cf-connecting-ip': '203.0.113.9' } }) });
}
async function json(response, status = 200) {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}

await check('存储开关：没绑库、没跑 0009、默认值都按 r2；拨到 d1 立即生效；读不到开关时报错不猜', async () => {
  assert.equal(await storeMode({ STRINGS_BUCKET: new MemoryR2() }), 'r2');
  assert.equal(await storeMode({ COMMUNITY_DB: new SqliteD1(await readMigrations('0004_submission_guards.sql')) }), 'r2');
  const env = { COMMUNITY_DB: storeDb('r2') };
  assert.equal(await storeMode(env), 'r2');
  await setStoreMode(env, 'd1');
  assert.equal(await storeMode(env), 'd1');
  await assert.rejects(setStoreMode(env, 'kv'), /只能是/);
  assert.throws(() => env.COMMUNITY_DB.sqlite.exec("UPDATE store_settings SET value = 'kv' WHERE name = 'community_store'"), /CHECK/);
  const broken = { COMMUNITY_DB: { prepare() { throw new Error('D1 network error'); }, batch() {} } };
  await assert.rejects(storeMode(broken), error => error.status === 503);
});

await check('乐观锁：同一版本只有一个写入成功；R2 读到的版本不能写进 D1', async () => {
  const env = makeEnv('d1');
  const id = await put(env, 'pending');
  const found = await findCommunityRecord(env, id);
  const results = await Promise.allSettled([
    moveCommunityRecord(env, found, 'approved', { rebuild: false }),
    moveCommunityRecord(env, found, 'rejected', { rebuild: false }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  const fromR2 = { ...found, d1: undefined };
  await assert.rejects(writeRecord(env, 'community', id, fromR2, { status: 'pending', record: found.record }), error => error.status === 409);
  await assert.rejects(writeRecord(env, 'community', id, null, { status: 'pending', record: found.record }), /已存在/);
});

await check('搬迁版本号接续：按 R2 版本导入，再写一次加一；机审核对的 revision 不断档', async () => {
  const env = makeEnv('d1');
  const rec = normalizeCommunityRecord(record('c0000000000000a1'), 'pending');
  await env.COMMUNITY_DB.batch(importStatements(env, 'community', { id: rec.id, status: 'pending', revision: 7, record: rec }));
  await env.COMMUNITY_DB.batch(importStatements(env, 'community', { id: rec.id, status: 'pending', revision: 7, record: rec }));
  const found = await findCommunityRecord(env, rec.id);
  assert.equal(found.revision, 7);
  await moveCommunityRecord(env, found, 'approved', { rebuild: false });
  assert.equal(await recordRevision(env, 'community', rec.id), 8);
  assert.equal(await countPending(env, 'community', 300), 0);
});

await check('搬迁停写：freeze 下投稿、反馈、后台操作都回「正在维护」，不动 R2；读照常', async () => {
  const env = makeEnv('r2');
  const id = await put(env, 'pending');
  await setStoreMode(env, 'freeze');
  const before = env.STRINGS_BUCKET.objects.size;
  assert.match((await json(await postSubmission(env), 503)).error, /正在维护/);
  assert.match((await json(await postFeedback(env), 503)).error, /正在维护/);
  const expectedReviewVersion = reviewVersion(await findCommunityRecord(env, id));
  assert.match((await json(await admin(env, 'approve', { id, expectedReviewVersion }), 503)).error, /正在维护/);
  assert.equal(env.STRINGS_BUCKET.objects.size, before, '停写期间 R2 里不多不少');
  assert.equal((await json(await adminList(env, 'pending'))).items[0].id, id);
  assert.equal((await findCommunityRecord(env, id)).status, 'pending');
  // 开关在投稿通过检查后、写记录前拨下：确定没写，已传的图要收回。
  await setStoreMode(env, 'r2');
  const write = env.STRINGS_BUCKET.put.bind(env.STRINGS_BUCKET);
  env.STRINGS_BUCKET.put = async (key, ...args) => {
    const result = await write(key, ...args);
    if (key.startsWith('community/img/')) await setStoreMode(env, 'freeze');
    return result;
  };
  const late = await json(await postSubmission(env), 503);
  env.STRINGS_BUCKET.put = write;
  assert.match(late.error, /正在维护/);
  assert.equal([...env.STRINGS_BUCKET.objects.keys()].some(key => key.startsWith('community/img/')), false, '图片已回收');
  assert.equal([...env.STRINGS_BUCKET.objects.keys()].some(key => key.startsWith('community/submission-recovery/')), false);
});

await check('投稿全程走 D1：投稿进表、后台通过后公开列表更新、R2 里没有记录文件', async () => {
  const env = makeEnv('d1');
  const posted = await json(await postSubmission(env), 201);
  const row = env.COMMUNITY_DB.rows('SELECT status, revision, image_count FROM submissions WHERE id = ?', posted.id)[0];
  assert.deepEqual(row, { status: 'pending', revision: 1, image_count: 1 });
  assert.equal((await json(await admin(env, 'approve', { id: posted.id, expectedReviewVersion: reviewVersion(row) }))).item.status, 'approved');
  const aggregate = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
  assert.deepEqual(aggregate.entries.map(entry => entry.id), [posted.id]);
  assert.equal([...env.STRINGS_BUCKET.objects.keys()].some(key => /^community\/(records|record-index|pending|approved)\//.test(key)), false);
});

await check('查重：待审稿和已公开稿同图时给出提示；撤回的公开稿不算', async () => {
  const env = makeEnv('d1');
  const shown = await put(env, 'approved', { images: [{ key: 'community/img/x/1.jpg', contentHash: HASH_A }] });
  await put(env, 'approved', { withdrawnAt: Date.now(), images: [{ key: 'community/img/y/1.jpg', contentHash: HASH_A }] });
  const pending = await put(env, 'pending', { images: [{ key: 'community/img/z/1.jpg', contentHash: HASH_A },
    { key: 'community/img/z/2.jpg', contentHash: HASH_B }] });
  assert.deepEqual(await approvedDuplicateCandidates(env, new Set([HASH_A, HASH_B]), new Set([pending])),
    [{ id: shown, images: [{ contentHash: HASH_A }] }]);
  const listed = await json(await adminList(env, 'pending'));
  assert.deepEqual(listed.items.find(item => item.id === pending).duplicateImages, [{ index: 0, ids: [shown] }]);
  assert.equal(await approvedDuplicateCandidates(makeEnv('r2'), new Set([HASH_A]), new Set()), null, 'r2 下仍用旧索引');
});

await check('永久删除：留无正文的墓碑，清掉图片摘要；中断后可重试；同 ID 不能复活', async () => {
  const env = makeEnv('d1');
  const id = await put(env, 'approved', { submitter: '画师甲', images: [{ key: 'community/img/p/1.jpg', contentHash: HASH_A }] });
  // 互动数据表不可用：正文已封存、清理中断，下次凭墓碑重试。
  assert.match((await json(await admin(env, 'purge', { id }), 503)).error, /重试永久删除/);
  env.COMMUNITY_DB.sqlite.exec(await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql'));
  await json(await admin(env, 'purge', { id }));
  const row = env.COMMUNITY_DB.rows('SELECT record, title, submitter, purged_at FROM submissions WHERE id = ?', id)[0];
  assert.equal(row.record, null);
  assert.equal(row.submitter, '');
  assert.ok(row.purged_at > 0);
  assert.equal(env.COMMUNITY_DB.rows('SELECT COUNT(*) AS n FROM submission_images WHERE submission_id = ?', id)[0].n, 0);
  assert.equal(await findCommunityRecord(env, id), null);
  assert.equal((await readRecord(env, 'community', id)).deleted, true);
  await json(await admin(env, 'purge', { id }));
  await assert.rejects(writeRecord(env, 'community', id, null, { status: 'pending', record: record(id) }), error => error.status === 409);
});

await check('反馈全程走 D1：提交、后台改进度与回复、公开页、换状态、删除', async () => {
  const env = makeEnv('d1');
  const { id } = await json(await postFeedback(env), 201);
  assert.equal((await readRecord(env, 'feedback', id)).record.progressStatus, 'unread');
  let list = await json(await feedbackList(env, 'pending'));
  assert.equal(list.total, 1);
  assert.equal(list.items[0].contact, 'qq 12345');
  await json(await feedbackUpdate(env, { id, sourceStatus: 'pending', progressStatus: 'investigating', adminReply: '在查', publicVisible: true }));
  let shown = await json(await publicFeedback(env));
  assert.deepEqual(shown.items.map(item => [item.id, item.progressStatus, item.adminReply]), [[id, 'investigating', '在查']]);
  assert.doesNotMatch(JSON.stringify(shown), /qq 12345/, '公开页不带联系方式');
  const stale = await json(await feedbackUpdate(env, { id, sourceStatus: 'resolved', progressStatus: 'completed' }), 409);
  assert.match(stale.error, /状态已变化/);
  await json(await feedbackUpdate(env, { id, sourceStatus: 'pending', progressStatus: 'completed' }));
  assert.equal((await json(await feedbackList(env, 'pending'))).total, 0);
  list = await json(await feedbackList(env, 'resolved'));
  assert.equal(list.items[0].progressStatus, 'completed');
  await json(await feedbackDelete(env, { id, status: 'resolved' }));
  assert.equal((await json(await publicFeedback(env))).items.length, 0);
  assert.equal((await readRecord(env, 'feedback', id)).deleted, true);
  assert.equal(env.COMMUNITY_DB.rows('SELECT record FROM feedback WHERE id = ?', id)[0].record, null, '删除后联系方式不留');
  assert.equal([...env.STRINGS_BUCKET.objects.keys()].some(key => key.startsWith('feedback/records/') || key === 'feedback/public.json'), false);
});

await check('反馈分页：按最近变动倒序，每页 200；游标串状态或越界时要求刷新', async () => {
  const env = makeEnv('d1');
  const ids = [];
  for (let i = 0; i < 450; i++) {
    const id = `f${String(i).padStart(7, '0')}`;
    ids.push(id);
    const rec = { id, status: 'pending', type: 'site_bug', description: '反馈内容 ' + i, createdAt: 1000 + i, progressStatus: 'unread' };
    await env.COMMUNITY_DB.batch(importStatements(env, 'feedback', { id, status: 'pending', revision: 1, record: rec }));
  }
  const first = await json(await feedbackList(env, 'pending'));
  assert.equal(first.items.length, 200);
  assert.equal(first.total, 450);
  assert.equal(first.items[0].id, ids.at(-1), '最新的在最前');
  assert.equal(first.previousCursor, '');
  const second = await json(await feedbackList(env, 'pending', first.nextCursor));
  const third = await json(await feedbackList(env, 'pending', second.nextCursor));
  assert.equal(third.items.length, 50);
  assert.equal(third.nextCursor, '');
  assert.equal(new Set([...first.items, ...second.items, ...third.items].map(item => item.id)).size, 450);
  assert.equal((await json(await feedbackList(env, 'resolved', second.nextCursor), 409)).resetPagination, true);
  assert.equal((await feedbackList(env, 'pending', 'not*a*cursor')).status, 400);
  env.COMMUNITY_DB.sqlite.exec("DELETE FROM feedback WHERE id >= 'f0000100'");
  assert.equal((await json(await feedbackList(env, 'pending', second.nextCursor), 409)).resetPagination, true);
});

// ---- 改前改后：同样的数据和操作，各要几次存储请求 ----
async function scenario(mode) {
  const env = makeEnv(mode, { COMMUNITY_DB: counted(storeDb(mode === 'r2' ? 'r2' : 'd1')) });
  for (let i = 0; i < 120; i++) await put(env, 'approved', {}, `a${String(i).padStart(15, '0')}`);
  for (let i = 0; i < 30; i++) await put(env, 'hidden', {}, `h${String(i).padStart(15, '0')}`);
  const pendingIds = [];
  for (let i = 0; i < 10; i++) pendingIds.push(await put(env, 'pending', {}, `b${String(i).padStart(15, '0')}`));
  const feedbackIds = [];
  for (let i = 0; i < 250; i++) {
    const id = `e${String(i).padStart(7, '0')}`;
    feedbackIds.push(id);
    const rec = { id, status: 'pending', type: 'site_bug', description: '反馈 ' + i, createdAt: 1000 + i, progressStatus: 'unread' };
    await writeRecord(env, 'feedback', id, null, { status: 'pending', record: rec });
  }
  await admin(env, 'rebuild-public-index', {});
  // 反馈列表第一次要分几次建加密索引，先热一遍，量的是平时打开的次数。
  for (let i = 0; i < 5; i++) if ((await feedbackList(env, 'pending')).status === 200) break;
  const measure = async (label, run) => {
    await setStoreMode(env, mode); // 清掉开关缓存，开关查询也算进去
    env.STRINGS_BUCKET.calls = 0;
    env.COMMUNITY_DB.trips = 0;
    const response = await run();
    assert.ok(response.status < 300, `${mode} ${label}: ${response.status} ${await response.clone().text()}`);
    return [label, { r2: env.STRINGS_BUCKET.calls, d1: env.COMMUNITY_DB.trips }];
  };
  const expectedReviewVersion = reviewVersion(await findCommunityRecord(env, pendingIds[0]));
  return Object.fromEntries([
    await measure('打开总览统计', () => admin(env, 'stats')),
    await measure('打开待审列表', () => adminList(env, 'pending')),
    await measure('通过一篇', () => admin(env, 'approve', { id: pendingIds[0], expectedReviewVersion })),
    await measure('退回一篇', () => admin(env, 'reject', { id: pendingIds[1], reason: '重复投稿' })),
    await measure('下架一篇', () => admin(env, 'unpublish', { id: 'a000000000000005' })),
    await measure('打开反馈列表', () => feedbackList(env, 'pending')),
    await measure('保存一条反馈', () => feedbackUpdate(env, { id: feedbackIds[3], sourceStatus: 'pending', progressStatus: 'accepted',
      adminReply: '收到', publicVisible: true })),
  ]);
}

await check('存储请求次数：120 篇已公开、30 篇已下架、10 篇待审、250 条反馈', async () => {
  const before = await scenario('r2');
  const after = await scenario('d1');
  const rows = Object.keys(before).map(label => ({ 操作: label,
    改前R2: before[label].r2, 改前D1: before[label].d1, 改后R2: after[label].r2, 改后D1: after[label].d1 }));
  console.table(rows);
  for (const row of rows) {
    assert.ok(row.改后R2 + row.改后D1 < row.改前R2 + row.改前D1, `${row.操作} 应少于改前`);
  }
  assert.ok(after['通过一篇'].r2 <= 4, '通过一篇只剩公开列表的读版本、写入和清旧查重索引');
  assert.equal(after['打开反馈列表'].r2, 0);
});

console.log(`d1 store: PASS (${passed} cases)`);

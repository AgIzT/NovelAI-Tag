// 社区作品间返图关系。真实接口、内存 R2 和 SQLite，不联网、不改生产数据。
import assert from 'node:assert/strict';
import { ORIGIN, advance, callHandler, freezeClock, makeAccountEnv, now, restoreClock, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestGet as community } from '../functions/api/community.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestPost as claim } from '../functions/api/account/submissions/claim.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/v2/[[path]].js';
import { onRequestPost as oldAdminPost } from '../functions/api/admin/community/[[path]].js';
import { readRecord } from '../functions/_store.js';
import { findCommunityRecord, moveCommunityRecord } from '../functions/_lib.js';
import { writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { runCommunityMutation, reviewVersion } from '../functions/_admin-community.js';
import { mergeSubmissions, splitSubmission } from '../functions/_community-merge.js';
import { filterReturnSources, parseReturnSources, validateReturnSources } from '../functions/_community-return-sources.js';
import { MAX_RETURN_SOURCES } from '../site/assets/community/submission-limits.js';

const extra = await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql', '0004_submission_guards.sql',
  '0008_community_submit_rate.sql', '0010_admin_ops.sql', '0011_community_merge.sql', '0012_community_work_stats.sql');
const refEntry = { codexId: 'artist_nai5', entryId: 'p1' };
const env = makeAccountEnv({
  STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2', ADMIN_TOKEN: 'admin-test',
  ACCOUNT_SUBMISSION_CATALOG: 'production', COMMUNITY_DB: storeDb('d1', extra),
});
let nonce = 0;
async function send(user, ids, options = {}) {
  advance(1000);
  const form = new FormData();
  const key = options.key || crypto.randomUUID();
  form.set('consent', '1');
  form.set('requestKey', key);
  form.set('prompt', 'rainy evening');
  form.set('title', '雨夜');
  form.set('refEntry', JSON.stringify(refEntry));
  if (ids !== undefined) form.set('returnSourceIds', typeof ids === 'string' ? ids : JSON.stringify(ids));
  if (options.anonymous) form.set('anonymous', '1');
  if (options.nsfw) form.set('nsfw', '1');
  form.append('images', new File([new Uint8Array([255, 216, 255, 224, 0, ++nonce, 255, 217])], '1.jpg'));
  const headers = { origin: ORIGIN, 'Idempotency-Key': key, ...(user && { cookie: user.cookie }) };
  const response = await submit({ env: options.env || env, request: new Request(ORIGIN + '/api/submit', { method: 'POST', headers, body: form }) });
  const data = await response.json();
  assert.equal(response.status, options.expect ?? 201, JSON.stringify(data));
  return data;
}
async function approve(post, source = env) {
  advance(1000);
  await moveCommunityRecord(source, await findCommunityRecord(source, post.id), 'approved');
  return post;
}
const live = async (who, ids, opts) => approve(await send(who, ids, opts));
async function asOwner(post, action, fields, status = 200) {
  const headers = { authorization: 'Bearer ' + post.ownerToken, 'content-type': 'application/json' };
  const response = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', {
    method: 'POST', headers, body: JSON.stringify({ action, fields, id: post.id,
      ...(action === 'discard' && { amendmentId: (await record(post)).amendment.id, amendmentState: 'pending' }) }),
  }) });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
}
const edit = (post, ids, status) => asOwner(post, 'edit', { returnSourceIds: ids }, status);
const feed = async (source = env) => (await community({ env: source, request: new Request(ORIGIN + '/api/community?view=public') })).json();
const entry = async (post, source = env) => (await feed(source)).entries.find(e => e.id === post.id);
const record = async post => (await findCommunityRecord(env, post.id)).record;

async function adminCall({ id, body, route = 'return-sources', expected = 200, target = env, token = 'admin-test', legacy = false }) {
  const method = body ? 'POST' : 'GET';
  const url = ORIGIN + (legacy ? '/api/admin/community/' : '/api/admin/v2/') + route + (id ? '?id=' + id : '');
  const headers = { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) };
  const handler = legacy ? oldAdminPost : body ? adminPost : adminGet;
  const response = await handler({ env: target, params: { path: route.split('/') },
    request: new Request(url, { method, headers, body: JSON.stringify(body) }) });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}

const replacement = (state, ids) => ({
  id: state.id, expectedRevision: state.revision, expectedUpdatedAt: state.updatedAt,
  expectedReturnUpdatedAt: state.returnUpdatedAt, expectedReturnSourceIds: state.returnSourceIds, returnSourceIds: ids,
});

async function checkAdminEdits(child, source, anon, pending, otherZone) {
  const id = child.id;
  const raw = async () => (await readRecord(env, 'community', id)).record;
  const before = await raw();
  const logs = () => env.COMMUNITY_DB.rows("SELECT detail FROM admin_ops WHERE target = ? AND action = 'return-sources' ORDER BY id", id);
  const state = await adminCall({ id });
  assert.deepEqual(Object.keys(state).sort(), ['id', 'ok', 'returnSourceIds', 'returnUpdatedAt', 'revision', 'updatedAt']);
  assert.deepEqual(state.returnSourceIds, []);
  assert.equal(state.returnUpdatedAt, 0);
  const ids = [source.id, anon.id];
  const body = replacement(state, ids);
  await adminCall({ id, token: '', expected: 401 });
  await adminCall({ body, token: child.ownerToken, expected: 401 });
  await adminCall({ body, legacy: true, expected: 404 });
  await adminCall({ body, route: 'submissions/return-sources', expected: 404 });
  for (const mode of ['freeze', 'r2']) {
    await adminCall({ body, target: { ...env, COMMUNITY_DB: storeDb(mode, extra) }, expected: 409 });
  }
  for (const blocked of [pending, otherZone]) {
    await adminCall({ id: blocked.id, expected: 409 });
    await adminCall({ body: { ...body, id: blocked.id }, expected: 409 });
  }
  assert.equal((await adminCall({ body: replacement(state, []) })).changed, false);
  await adminCall({ body: replacement(await adminCall({ id: anon.id }), [source.id]), expected: 400 });
  for (const value of [null, [source.id, source.id], [id], [pending.id], [otherZone.id], [crypto.randomUUID()]]) {
    await adminCall({ body: replacement(state, value), expected: 400 });
  }
  for (const key of Object.keys(body)) {
    const incomplete = { ...body };
    delete incomplete[key];
    await adminCall({ body: incomplete, expected: 400 });
  }
  await adminCall({ body: { ...body, submitter: '不允许改署名' }, expected: 400 });
  for (const stale of [{ expectedRevision: state.revision + 1 }, { expectedUpdatedAt: state.updatedAt + 1 },
    { expectedReturnUpdatedAt: 1 }, { expectedReturnSourceIds: [source.id] }]) {
    await adminCall({ body: { ...body, ...stale }, expected: 409 });
  }
  // 校验刚通过时有另一位操作者动了来源，版本核对让本稿与操作日志一起回滚。
  const db = env.COMMUNITY_DB;
  const batch = db.batch;
  db.batch = function (statements) {
    db.sqlite.prepare('UPDATE submissions SET revision = revision + 1 WHERE id = ?').run(source.id);
    return batch.call(this, statements);
  };
  try { await adminCall({ body, expected: 409 }); } finally { db.batch = batch; }
  assert.deepEqual(await raw(), before);
  assert.equal(logs().length, 0);

  advance(1000);
  const saved = await adminCall({ body });
  assert.equal(saved.changed, true);
  assert.equal(saved.revision, state.revision + 1);
  assert.deepEqual(await raw(), { ...before, returnSourceIds: ids, returnUpdatedAt: now() }, '只改来源，待审文字、原署名、凭据和法典关联保持原样');
  assert.deepEqual((await entry(child)).returnSourceIds, ids);
  assert.deepEqual((await adminCall({ id })).returnSourceIds, ids);
  assert.deepEqual(JSON.parse(logs()[0].detail).before.returnSourceIds, []);
  await adminCall({ body, expected: 409 });
  const cleared = await adminCall({ body: replacement(saved, []) });
  assert.deepEqual(cleared.returnSourceIds, []);
  assert.deepEqual(await raw(), before);
  assert.equal((await entry(child)).returnSourceIds, undefined);
  assert.equal(logs().length, 2);

  // 权威写已提交，R2 快照写失败。先读回关系，再只重建公开列表，不能照搬旧条件重写。
  const bucket = env.STRINGS_BUCKET;
  const put = bucket.put;
  bucket.put = async function (key, ...args) {
    if (key === 'community/community.json') throw new Error('模拟写聚合失败');
    return put.call(this, key, ...args);
  };
  const retry = replacement(cleared, [source.id]);
  try {
    const failed = await adminCall({ body: retry, expected: 503 });
    assert.match(failed.error, /已保存/);
  } finally { bucket.put = put; }
  const committed = await adminCall({ id });
  assert.deepEqual(committed.returnSourceIds, [source.id]);
  assert.equal((await entry(child)).returnSourceIds, undefined);
  await adminCall({ body: retry, expected: 409 });
  await adminCall({ route: 'rebuild', body: {} });
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id]);
  assert.equal(logs().length, 3);
  await adminCall({ body: replacement(committed, []) });
  assert.deepEqual(await raw(), before);
}

freezeClock(Date.UTC(2026, 11, 25, 2));
try {
  const alice = await signInAs(env, 'author@example.test');
  const bob = await signInAs(env, 'reader@example.test');
  const source = await live(alice);
  assert.deepEqual((await asOwner(source, 'draft')).fields.returnSourceIds, []);
  const anon = await live(alice, [], { anonymous: true });
  const anonymousEntry = await entry(anon);
  assert.equal(anonymousEntry.authorUid, undefined);
  assert.equal(anonymousEntry.submitter, '');
  assert.equal((await record(source)).returnSourceIds, undefined);
  assert.equal((await entry(source)).returnSourceIds, undefined);
  assert.equal(await validateReturnSources(new Proxy({}, { get: () => assert.fail('空来源不访问存储') }), {}, []), '');
  assert.equal(parseReturnSources(Array.from({ length: MAX_RETURN_SOURCES }, () => crypto.randomUUID())).length, MAX_RETURN_SOURCES);

  for (const ids of ['{', null, {}, [1], [source.id + '/x'], [crypto.randomUUID()], Array(MAX_RETURN_SOURCES + 1).fill(source.id)]) {
    await send(bob, ids, { expect: 400 });
  }
  await send(alice, [anon.id], { expect: 400 });
  const pending = await send(alice);
  assert.deepEqual((await asOwner(pending, 'draft')).fields.returnSourceIds, []);
  await send(bob, [pending.id], { expect: 400 });
  await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
  const otherZone = await live(alice, [], { nsfw: true });
  await send(bob, [otherZone.id], { expect: 400 });
  await send(bob, [source.id], { nsfw: true, expect: 400 });
  const zoneChild = await live(bob, [otherZone.id], { nsfw: true });
  assert.deepEqual((await entry(zoneChild)).returnSourceIds, [otherZone.id]);
  await writeNsfwZoneSettings(env.STRINGS_BUCKET, false);
  assert(!JSON.stringify(await feed()).includes(otherZone.id));

  const key = crypto.randomUUID();
  const child = await send(bob, [source.id, source.id, anon.id], { key });
  assert.equal((await send(bob, [], { key })).id, child.id, '重传仍返回首建结果');
  assert.deepEqual((await record(child)).returnSourceIds, [source.id, anon.id]);
  const draft = await asOwner(child, 'draft');
  assert.equal(draft.createdAt, (await record(child)).createdAt);
  assert.deepEqual(draft.fields.returnSourceIds, [source.id, anon.id]);
  await edit(child, [child.id], 400);
  await edit(child, [source.id, 1], 400);
  const beforeEdit = await findCommunityRecord(env, child.id);
  assert.deepEqual((await edit(child, [source.id])).returnSourceIds, [source.id]);
  await assert.rejects(moveCommunityRecord(env, beforeEdit, 'approved'), { status: 409 });
  assert.deepEqual((await record(child)).returnSourceIds, [source.id], '旧版审核不能覆盖新来源');
  await edit(child, [source.id, anon.id]);
  await runCommunityMutation(env, 'approve', { id: child.id, expectedReviewVersion: reviewVersion(await findCommunityRecord(env, child.id)) });
  const visible = await entry(child);
  assert.deepEqual(visible.refEntry, refEntry, '法典返图与社区返图共存');
  assert.deepEqual(visible.returnSourceIds, [source.id, anon.id]);
  assert.equal(visible.returnUpdatedAt, now());
  assert.equal((await entry(anon)).authorUid, undefined);
  await edit(source, [child.id], 400);
  await edit(child, [child.id], 400);
  assert.equal((await callHandler(owner, env, '/api/community-owner', {
    cookie: alice.cookie, body: { action: 'edit', id: child.id, fields: { returnSourceIds: [] } },
  })).status, 403);
  advance(1000);
  await edit(child, [anon.id, source.id]);
  assert.equal((await entry(child)).returnUpdatedAt, visible.returnUpdatedAt, '重排不算新增');
  await asOwner(child, 'edit', { title: '新标题', returnSourceIds: [] });
  const cleared = await entry(child);
  assert.equal(cleared.title, '雨夜');
  assert.equal(cleared.returnSourceIds, undefined);
  assert.equal(cleared.returnUpdatedAt, undefined);
  const amendmentId = (await record(child)).amendment.id;
  await checkAdminEdits(child, source, anon, pending, otherZone);
  await edit(child, [source.id, anon.id]);
  assert.equal((await record(child)).amendment.id, amendmentId);
  assert.equal((await entry(child)).returnUpdatedAt, now());
  await asOwner(child, 'discard');

  // 只隐藏关系，不改作者保存的 ID。来源重新上架恢复，永久删除不再公开。
  await runCommunityMutation(env, 'unpublish', { id: source.id });
  assert.deepEqual((await entry(child)).returnSourceIds, [anon.id]);
  await send(bob, [source.id], { expect: 400 });
  await edit(child, [source.id, anon.id]);
  await runCommunityMutation(env, 'publish', { id: source.id, expectedReviewVersion: reviewVersion(await findCommunityRecord(env, source.id)) });
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id, anon.id]);
  await asOwner(anon, 'withdraw');
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id]);
  assert(!JSON.stringify(await feed()).includes(anon.id));
  await asOwner(anon, 'restore');
  await approve(anon);
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id, anon.id]);
  assert.equal((await entry(anon)).authorUid, undefined);
  await runCommunityMutation(env, 'delete', { id: anon.id });
  await runCommunityMutation(env, 'purge', { id: anon.id, confirm: true });
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id]);
  await writeNsfwZoneSettings(env.STRINGS_BUCKET, true);
  await runCommunityMutation(env, 'update', { id: source.id, status: 'approved', edits: { nsfw: true } });
  assert.equal((await entry(child)).returnSourceIds, undefined, '两区都开也不公开跨区来源');
  assert.equal((await entry(child)).returnUpdatedAt, undefined);
  await runCommunityMutation(env, 'update', { id: source.id, status: 'approved', edits: { nsfw: false } });
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id]);

  const carol = await signInAs(env, 'middle@example.test');
  const middle = await live(carol);
  const lateSource = await live(alice, [middle.id]);
  const next = await live(bob, [lateSource.id]);
  await edit(child, [lateSource.id], 400);
  await edit(next, [child.id], 400);
  // 来源合成套图后，引用经别名重定向。拆开后回到确实参考过的那一篇。
  await mergeSubmissions(env, { ids: [source.id, lateSource.id] });
  assert.deepEqual((await entry(next)).returnSourceIds, [source.id]);
  await adminCall({ id: lateSource.id, expected: 409 });
  await adminCall({ body: replacement(await adminCall({ id: next.id }), [lateSource.id, source.id]), expected: 400 });
  await splitSubmission(env, { id: source.id });
  assert.deepEqual((await entry(next)).returnSourceIds, [lateSource.id]);
  // 两篇返图合并时保留所有可见来源，第二篇的来源可以晚于留下的第一篇。
  const beforeMerge = await findCommunityRecord(env, child.id);
  await mergeSubmissions(env, { ids: [child.id, next.id] });
  await assert.rejects(moveCommunityRecord(env, beforeMerge, 'hidden'), { status: 409 });
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id, lateSource.id]);
  await edit(lateSource, [child.id], 400); // 套图首发更早也不能反指。
  // 套图 → 晚发来源 → 中间稿。中间稿再指向套图会间接成环，必须在写入前拒绝。
  await edit(middle, [child.id], 400);
  await adminCall({ body: replacement(await adminCall({ id: middle.id }), [child.id]), expected: 400 });
  assert.equal((await record(middle)).returnSourceIds, undefined);
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id, lateSource.id]);
  const reads = [];
  const counted = { ...env, STRINGS_BUCKET: {
    head(key) { reads.push('head'); return env.STRINGS_BUCKET.head(key); },
    get(key) { reads.push('get'); return env.STRINGS_BUCKET.get(key); },
  } };
  const newer = { id: crypto.randomUUID(), status: 'approved', createdAt: now() + 1 };
  assert.equal(await validateReturnSources(counted, newer, [child.id]), '');
  assert.equal(await validateReturnSources(counted, newer, [source.id], { edit: true }), '');
  assert.deepEqual(reads, [], '新投稿和无上游的补标都不读聚合');
  assert.equal(await validateReturnSources(counted, newer, [child.id], { edit: true }), '');
  assert.deepEqual(reads, ['head'], '晚于全部套图例外，只读一次头部');

  // 本地和只读目录各有套图，保留各自的旧 ID 映射和后发来源，不跨目录指向。
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json({
      entries: [
        { id: '11111111', createdAt: 1, returnSourceIds: ['33333333', child.id] },
        { id: '33333333', createdAt: 3 },
      ],
      entryAliases: { '22222222': '11111111', '44444444': child.id },
    });
    const preview = await feed({ ...env, COMMUNITY_PREVIEW_CATALOG: 'production-public' });
    assert.deepEqual(preview.entryAliases, { [next.id]: child.id, '22222222': '11111111' });
    assert.deepEqual(preview.entries.find(item => item.id === child.id).returnSourceIds, [source.id, lateSource.id]);
    assert.deepEqual(preview.entries.find(item => item.id === '11111111').returnSourceIds, ['33333333']);
  } finally { globalThis.fetch = originalFetch; }
  const beforeSplit = await findCommunityRecord(env, child.id);
  await splitSubmission(env, { id: child.id });
  await assert.rejects(moveCommunityRecord(env, beforeSplit, 'hidden'), { status: 409 });
  assert.equal((await env.STRINGS_BUCKET.head('community/community.json')).customMetadata.returnForwardThrough, undefined);
  assert.deepEqual((await entry(child)).returnSourceIds, [source.id]);
  assert.deepEqual((await entry(next)).returnSourceIds, [lateSource.id]);

  const conflicting = [
    { id: source.id, createdAt: 1, returnSourceIds: [child.id] },
    { id: child.id, createdAt: 2, returnSourceIds: [source.id] },
    { id: next.id, createdAt: 3, catalogSource: 'production-public', returnSourceIds: [source.id] },
  ];
  filterReturnSources(conflicting, { [lateSource.id]: source.id });
  assert.equal(conflicting[0].returnSourceIds, undefined, '合并例外不能形成回路');
  assert.equal(conflicting[2].returnSourceIds, undefined, '预览和正式目录不串联');

  // 先以游客返图，再认领到来源账号。公开列表按归属剔除同作者，不需要公开匿名稿的署名。
  const privateSource = await live(alice, [], { anonymous: true });
  const mixed = await live(null, [privateSource.id, child.id]);
  const self = await live(null, [privateSource.id]);
  assert.deepEqual((await entry(mixed)).returnSourceIds, [privateSource.id, child.id]);
  const linked = await callHandler(claim, env, '/api/account/submissions/claim', {
    cookie: alice.cookie, body: { items: [mixed, self].map(({ id, ownerToken }) => ({ id, ownerToken })) },
  });
  assert.equal(linked.status, 200);
  assert.deepEqual(linked.body.results.map(item => item.status), ['linked', 'linked']);
  const claimed = await feed();
  const claimedEntry = post => claimed.entries.find(item => item.id === post.id);
  assert.deepEqual(claimedEntry(mixed).returnSourceIds, [child.id]);
  assert.equal(claimedEntry(self).returnSourceIds, undefined);
  assert.equal(claimedEntry(self).returnUpdatedAt, undefined);
  assert.equal(claimedEntry(privateSource).authorUid, undefined);
  assert.equal(claimedEntry(privateSource).submitter, '');
  assert(!JSON.stringify(claimed).includes(alice.userId));
  assert(!JSON.stringify(claimed).includes(bob.userId));
  assert.deepEqual((await record(mixed)).returnSourceIds, [privateSource.id, child.id], '只过滤公开投影');

  const r2 = { STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2' };
  const old = await approve(await send(null, undefined, { env: r2 }), r2);
  const guest = await approve(await send(null, [old.id], { env: r2 }), r2);
  assert.deepEqual((await entry(guest, r2)).returnSourceIds, [old.id]);
  console.log('community return sources: PASS');
} finally {
  restoreClock();
}

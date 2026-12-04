// 真实 Pages 处理函数 + 内存 R2 和 SQLite：两个账号、游客凭据及跨存储重试。
import assert from 'node:assert/strict';
import { advance, callHandler, freezeClock, makeAccountEnv, ORIGIN, restoreClock, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { createSession, sessionCookie } from '../functions/_account.js';
import { digestHex, submissionIdentity } from '../functions/_community-owner.js';
import { findCommunityRecord, moveCommunityRecord } from '../functions/_lib.js';
import { writeRecord } from '../functions/_store.js';
import { seedRecord, storeEnv } from './store-test-env.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestPost as codePost } from '../functions/api/account/code.js';
import { onRequestPost as deletePost } from '../functions/api/account/delete.js';
import { onRequestGet as listGet } from '../functions/api/account/submissions.js';
import { onRequestPost as claimPost } from '../functions/api/account/submissions/claim.js';

freezeClock();
const env = makeAccountEnv({ STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2', ...storeEnv() });
const aliceEmail = 'alice@example.test', bobEmail = 'bob@example.test';
const alice = await signInAs(env, aliceEmail), bob = await signInAs(env, bobEmail);
const list = (who, query = '') => callHandler(listGet, env, '/api/account/submissions' + query, { method: 'GET', cookie: who?.cookie });
const claim = (who, items, extra, origin) => callHandler(claimPost, env, '/api/account/submissions/claim',
  { cookie: who?.cookie, body: { items, ...extra }, origin });
const action = (who, id, action, comment) => callHandler(owner, env, '/api/community-owner',
  { cookie: who?.cookie, body: { id, action, comment } });
const dbRows = id => env.USER_DB.rows('SELECT user_id, via FROM submission_owners WHERE submission_id = ?', id);

async function send(who, key = crypto.randomUUID(), expectedUserId, origin = ORIGIN, fields = {}, target = env) {
  const form = new FormData();
  form.set('consent', '1'); form.set('title', '账号联调'); form.set('prompt', 'landscape');
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  form.set('requestKey', key);
  if (expectedUserId !== undefined) form.set('expectedUserId', expectedUserId);
  form.set('images', new File([new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217])], '1.jpg'));
  const headers = new Headers({ origin, 'Idempotency-Key': key });
  if (who) headers.set('cookie', who.cookie);
  const response = await submit({ env: target, request: new Request(ORIGIN + '/api/submit', { method: 'POST', headers, body: form }) });
  return { status: response.status, ...await response.json() };
}

async function changeStatus(id, status, fields) {
  const found = await findCommunityRecord(env, id);
  await moveCommunityRecord(env, found, status, { fields });
}

const deleteWith = (who, body) => callHandler(deletePost, env, '/api/account/delete', { cookie: who.cookie, body });
async function deletionCode(who, email) {
  advance(61000);
  const sent = await callHandler(codePost, env, '/api/account/code', { cookie: who.cookie, body: { email, purpose: 'delete' } });
  assert.equal(sent.status, 200);
  return /验证码：(\d{6})/.exec(env.ACCOUNT_MAILER.sent.at(-1).text)[1];
}

const signedKey = crypto.randomUUID();
const signed = await send(alice, signedKey, alice.userId);
assert.equal(signed.status, 201);
assert.equal(signed.accountLinked, true);
assert.match(signed.ownerToken, /^[a-f0-9]{64}$/);
assert.deepEqual(dbRows(signed.id), [{ user_id: alice.userId, via: 'submit' }]);
assert.deepEqual(await send(alice, signedKey), signed, '响应丢失时重放保留相同归属和本机凭据');
assert.equal((await send(bob, signedKey)).accountLinked, false, '重放不会抢走另一账号的关联');
assert.equal((await send(bob, crypto.randomUUID(), alice.userId)).code, 'ACCOUNT_CHANGED');
assert.equal((await send(null, crypto.randomUUID(), alice.userId)).code, 'ACCOUNT_CHANGED');
assert.equal((await send(alice, crypto.randomUUID(), '', 'https://else.example.test')).code, 'CROSS_ORIGIN');
env.ACCOUNTS_ENABLED = 'false';
assert.equal((await list(alice)).status, 503);
assert.equal((await action(alice, signed.id, 'withdraw')).status, 403);
assert.equal((await send(null)).accountLinked, false, '账号功能未启用时仍可免登录投稿');
env.ACCOUNTS_ENABLED = 'true';

const guestKey = crypto.randomUUID();
const guest = await send(null, guestKey);
const receipt = { id: guest.id, ownerToken: guest.ownerToken };
assert.equal(guest.accountLinked, false);
assert.equal((await send(alice, guestKey)).accountLinked, false, '登录后重放游客请求还需要手动认领');
assert.deepEqual(dbRows(guest.id), []);
assert.equal((await list()).status, 401);
assert.equal((await claim(null, [receipt])).status, 401);
assert.equal((await claim(alice, [receipt], {}, 'https://else.example.test')).status, 403);
assert.equal((await claim(alice, [receipt], { expectedUserId: bob.userId })).status, 409);
assert.equal((await claim(alice, Array(51).fill(receipt))).status, 400);
assert.deepEqual(dbRows(guest.id), []);
const wrong = { ...receipt, ownerToken: '0'.repeat(64) };
assert.deepEqual((await claim(alice, [wrong, receipt, receipt])).body.results.map(row => row.status), ['invalid', 'linked', 'linked']);
assert.deepEqual(dbRows(guest.id), [{user_id: alice.userId, via: 'claim'}]);
assert.deepEqual((await claim(bob, [wrong, receipt])).body.results.map(row => row.status), ['invalid', 'other_account']);
assert.equal((await claim(alice, Array(50).fill(receipt))).body.results.length, 50);
const contested = await send(null);
const simultaneous = await Promise.all([alice, bob].map(who => claim(who, [{ id: contested.id, ownerToken: contested.ownerToken }])));
assert.deepEqual(simultaneous.map(result => result.body.results[0].status).sort(), ['linked','other_account']);

assert.equal((await action(bob, signed.id, 'withdraw')).status, 403);
assert.equal((await action(bob, signed.id, 'edit', 'other')).status, 403);
assert.equal((await action(alice, signed.id, 'edit', '新的说明')).body.comment, '新的说明');
await changeStatus(signed.id, 'rejected', { adminNote: 'internal-only', publicReason: '补原图' });
const page = await list(alice);
assert.equal(page.headers.get('cache-control'), 'no-store');
assert.equal(page.body.userId, alice.userId);
const returned = page.body.submissions.find(item => item.id === signed.id);
assert.equal(returned.reason, '补原图');
assert.equal(returned.status, 'rejected');
assert.equal(returned.thumbnail, '');
assert.doesNotMatch(JSON.stringify(page.body), /ownerDigest|ownerToken|internal-only|@example/);
assert.match(page.body.submissions.find(item => item.id === guest.id).thumbnail, /\/r2\/community\/img\//);
assert.ok(!(await list(bob)).body.submissions.some(item => item.id === signed.id));
assert.equal((await action(alice, guest.id, 'withdraw')).body.status, 'withdrawn');
assert.equal((await action(alice, guest.id, 'withdraw')).body.status, 'withdrawn');
assert.equal((await list(alice, '?cursor=broken')).status, 400);

// R2 已成功，D1 写关联失败时仍给出凭据，允许手动补认。
const batch = env.USER_DB.batch.bind(env.USER_DB);
env.USER_DB.batch = statements => {
  if (statements.some(statement => statement.sql.includes('INSERT INTO submission_owners'))) throw new Error('test D1 unavailable');
  return batch(statements);
};
const fallback = await send(alice);
env.USER_DB.batch = batch;
assert.equal(fallback.status, 201); assert.equal(fallback.accountLinked, false);
assert.equal((await claim(alice, [{ id: fallback.id, ownerToken: fallback.ownerToken }])).body.results[0].status, 'linked');

// 不勾选注销保留作品并转为匿名（清掉署名和主页），也保留浏览器已有的管理凭据。超过一批时分批续办。
const credit = { submitter: '鲍勃', authorUrl: 'https://example.com/bob' };
const keep = await send(bob, undefined, undefined, ORIGIN, credit);
await changeStatus(keep.id, 'approved');
const bobPending = [];
for (let i = 0; i < 5; i++) bobPending.push((await send(bob, undefined, undefined, ORIGIN, credit)).id);
const bobWithdrawn = await send(bob, undefined, undefined, ORIGIN, credit);
assert.equal((await action(bob, bobWithdrawn.id, 'withdraw')).body.status, 'withdrawn');
const bobDelete = { email: bobEmail, withdrawSubmissions: false };
let deletedBob = await deleteWith(bob, { ...bobDelete, code: await deletionCode(bob, bobEmail) });
assert.equal(deletedBob.status, 202, '超过一批的转匿名要续办');
assert.equal((await deleteWith(bob, { ...bobDelete, withdrawSubmissions: true, continuation: deletedBob.body.continuation })).status, 400,
  '转匿名的续办凭据不能拿去撤回');
let bobPages = 0;
while (deletedBob.status === 202 && bobPages++ < 10) deletedBob = await deleteWith(bob, { ...bobDelete, continuation: deletedBob.body.continuation });
assert.equal(deletedBob.status, 200, JSON.stringify(deletedBob.body)); assert.equal(deletedBob.body.withdrawSubmissions, false);
assert.deepEqual(dbRows(keep.id), []);
const kept = await findCommunityRecord(env, keep.id);
assert.equal(kept.status, 'approved');
assert.equal(kept.record.submitter, ''); assert.equal(kept.record.authorUrl, ''); assert.ok(kept.record.anonymizedAt);
for (const id of bobPending) {
  const found = await findCommunityRecord(env, id);
  assert.equal(found.status, 'pending'); assert.equal(found.record.submitter, ''); assert.equal(found.record.authorUrl, '');
}
assert.equal((await findCommunityRecord(env, bobWithdrawn.id)).record.submitter, '鲍勃', '已撤回的稿子不再改');
const publicList = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
const publicEntry = publicList.entries.find(entry => entry.id === keep.id);
assert.ok(publicEntry, '转匿名后作品仍在公开列表');
assert.doesNotMatch(JSON.stringify(publicEntry), /鲍勃|example\.com\/bob/);
const localReceipt = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', {
  method: 'POST', headers: { authorization: 'Bearer ' + keep.ownerToken }, body: JSON.stringify({ id: keep.id, action: 'status' }),
}) });
assert.equal((await localReceipt.json()).status, 'approved');

// 模拟分页与中途失败。冻结的新关联不进入注销进行中的批次。
for (let i = 0; i < 21; i++) assert.equal((await send(alice)).status, 201);
const first = await list(alice);
assert.equal(first.body.submissions.length, 20);
const second = await list(alice, '?cursor=' + encodeURIComponent(first.body.nextCursor));
assert.equal(second.body.nextCursor, null);
const allIds = [...first.body.submissions, ...second.body.submissions].map(row => row.id);
assert.equal(new Set(allIds).size, allIds.length);
await changeStatus(fallback.id, 'approved');
const get = env.STRINGS_BUCKET.get.bind(env.STRINGS_BUCKET);
env.STRINGS_BUCKET.get = () => { throw new Error('test R2 unavailable'); };
// D1 存储下投稿记录在表里，同时模拟表读不到。
const prepare = env.COMMUNITY_DB?.prepare.bind(env.COMMUNITY_DB);
if (prepare) env.COMMUNITY_DB.prepare = sql => /store_settings/.test(sql) ? prepare(sql) : (() => { throw new Error('test D1 unavailable'); })();
const failed = await deleteWith(alice, { email: aliceEmail, code: await deletionCode(alice, aliceEmail), withdrawSubmissions: true });
env.STRINGS_BUCKET.get = get;
if (prepare) env.COMMUNITY_DB.prepare = prepare;
assert.equal(failed.status, 503);
assert.deepEqual(dbRows(fallback.id), [{user_id: alice.userId, via: 'claim'}]);
assert.equal((await list(alice)).status, 200);
const remove = { email: aliceEmail, withdrawSubmissions: true };
let deleted = await deleteWith(alice, { ...remove, code: await deletionCode(alice, aliceEmail) });
assert.equal(deleted.status, 202);
const continuation = deleted.body.continuation;
assert.equal((await deleteWith(alice, { ...remove, continuation: continuation.replace(/^\d/, '0') })).status, 400);
assert.equal((await deleteWith(alice, { ...remove, withdrawSubmissions: false, continuation })).status, 400);
const otherSession = { cookie: sessionCookie(await createSession(env, alice.userId)).split(';')[0] };
assert.equal((await deleteWith(otherSession, { ...remove, continuation })).status, 400);
const late = await send(alice);
assert.equal(late.code, 'ACCOUNT_DELETING');
const oldId = '00000000', oldToken = '7'.repeat(64);
await seedRecord(env, 'community', 'pending',
  { id: oldId, title: '旧稿', ownerDigest: await digestHex(oldToken), createdAt: Date.now() });
assert.equal((await claim(alice, [{ id: oldId, ownerToken: oldToken }])).body.code, 'ACCOUNT_DELETING');
let pages = 0;
while (deleted.status === 202 && pages++ < 20) {
  deleted = await deleteWith(alice, { ...remove, continuation: deleted.body.continuation });
}
assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
assert.equal(deleted.body.withdrawSubmissions, true);
for (const id of allIds) {
  assert.ok((await findCommunityRecord(env, id)).record.withdrawnAt);
  assert.deepEqual(dbRows(id), []);
}
assert.equal((await list(alice)).status, 401);
assert.equal((await findCommunityRecord(env, keep.id)).status, 'approved');
assert.equal((await findCommunityRecord(env, oldId)).status, 'pending');

{
  const email = 'both-catalogs@example.com';
  const both = await signInAs(env, email);
  // 内测站的稿件只在它自己的桶里。
  const preview = { ...env, STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: '/r2',
    ACCOUNT_DELETE_ON_MAIN: 'true', ACCOUNT_SUBMISSION_CATALOG: 'preview', COMMUNITY_DB: undefined };
  const formal = { ...env, ACCOUNT_SUBMISSION_CATALOG: 'production',
    ACCOUNT_PEER_STRINGS_PUBLIC_BASE: '/r2', ACCOUNT_PEER_STRINGS_BUCKET: preview.STRINGS_BUCKET };
  const fields = { submitter: '两边都有的署名', authorUrl: 'https://example.com/artist' };
  const local = await send(both, undefined, both.userId, ORIGIN, fields, formal);
  const remote = await send(both, undefined, both.userId, ORIGIN, fields, preview);
  assert.equal(local.accountLinked, true);
  assert.equal(remote.accountLinked, true);
  env.USER_DB.sqlite.prepare('UPDATE submission_owners SET catalog = NULL WHERE submission_id = ?').run(remote.id);
  for (const [target, id] of [[formal, local.id], [preview, remote.id]]) {
    await moveCommunityRecord(target, await findCommunityRecord(target, id), 'approved');
  }
  const blocked = await callHandler(codePost, preview, '/api/account/code', {
    cookie: both.cookie, body: { email, purpose: 'delete' },
  });
  assert.equal(blocked.body.code, 'DELETE_ON_MAIN');
  assert.equal(blocked.body.deleteAccountUrl, 'https://novelai.quicktagcloud.com/');
  const request = { cookie: both.cookie, body: { email, code: await deletionCode(both, email) } };
  assert.equal((await callHandler(deletePost, preview, '/api/account/delete', request)).body.code, 'DELETE_ON_MAIN');
  const unavailable = { ...formal, ACCOUNT_PEER_STRINGS_BUCKET: null };
  assert.equal((await callHandler(deletePost, unavailable, '/api/account/delete', request)).status, 503);
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM submission_owners WHERE user_id = ?', both.userId)[0].n, 2);
  request.body.code = await deletionCode(both, email);
  assert.equal((await callHandler(deletePost, { ...formal, ACCOUNT_PREVIEW_CATALOG_RETIRED: 'true' },
    '/api/account/delete', request)).status, 200, '退役标记不能让仍配置齐全的跨桶核对提前失效');
  for (const [target, id] of [[formal, local.id], [preview, remote.id]]) {
    const retained = await findCommunityRecord(target, id);
    assert.equal(retained.record.submitter, '');
    assert.equal(retained.record.authorUrl, '');
    const aggregate = await (await target.STRINGS_BUCKET.get('community/community.json')).json();
    assert.ok(aggregate.entries.some(item => item.id === id));
    assert.doesNotMatch(JSON.stringify(aggregate.entries.find(item => item.id === id)), /两边都有的署名|example\.com\/artist/);
  }
}
{
  const email = 'retired-preview@example.com';
  const account = await signInAs(env, email);
  const formal = { ...env, STRINGS_BUCKET: new MemoryR2(), ACCOUNT_SUBMISSION_CATALOG: 'production',
    ACCOUNT_PREVIEW_CATALOG_RETIRED: 'true' };
  const preview = { ...env, STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: '/r2', ACCOUNT_SUBMISSION_CATALOG: 'preview',
    COMMUNITY_DB: undefined };
  const fields = { submitter: '迁移前署名', authorUrl: 'https://example.com/migrated' };
  const seeds = await Promise.all([crypto.randomUUID(), crypto.randomUUID()].map(async key => ({ key, ...await submissionIdentity(key) })));
  const [localSeed, remoteSeed] = seeds.sort((a, b) => a.id.localeCompare(b.id));
  const local = await send(account, localSeed.key, account.userId, ORIGIN, fields, formal);
  const remote = await send(account, remoteSeed.key, account.userId, ORIGIN, fields, preview);
  assert.ok(local.accountLinked && remote.accountLinked);
  const remove = async target => callHandler(deletePost, target, '/api/account/delete', {
    cookie: account.cookie, body: { email, code: await deletionCode(account, email) },
  });
  assert.equal((await remove(formal)).status, 503, '仍存在内测归属时，正式站不能跳过它完成注销');
  assert.equal((await findCommunityRecord(formal, local.id)).record.submitter, fields.submitter,
    '当前批有未迁移的归属时，先确认全部来源再写本批');
  assert.deepEqual(dbRows(remote.id), [{ user_id: account.userId, via: 'submit' }]);

  const source = await findCommunityRecord(preview, remote.id);
  await writeRecord(formal, 'community', remote.id, null, { status: source.status, record: source.record });
  env.USER_DB.sqlite.prepare("UPDATE submission_owners SET catalog = 'production' WHERE submission_id = ?").run(remote.id);
  env.USER_DB.sqlite.prepare('UPDATE submission_owners SET catalog = NULL WHERE submission_id = ?').run(local.id);
  const partial = { ...formal, ACCOUNT_PEER_STRINGS_PUBLIC_BASE: '/r2' };
  assert.equal((await remove(partial)).status, 503, '只移除一项内测配置时仍拒绝跳过跨桶确认');
  assert.equal((await remove(formal)).status, 200, '显式退役且关联迁完后可仅用正式桶完成注销');
  for (const id of [local.id, remote.id]) {
    const saved = await findCommunityRecord(formal, id);
    assert.equal(saved.record.submitter, '');
    assert.equal(saved.record.authorUrl, '');
    assert.deepEqual(dbRows(id), []);
  }
  assert.equal((await findCommunityRecord(preview, remote.id)).record.submitter, fields.submitter,
    '正式站只处理已经切换来源的正式稿件');
}
restoreClock();
console.log('PASS account submissions: automatic links, explicit claims, scoped management, pagination, withdrawing and anonymizing on deletion');

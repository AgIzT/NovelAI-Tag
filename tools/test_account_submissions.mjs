// 真实 Pages 处理函数 + 内存 R2 和 SQLite：两个账号、游客凭据及跨存储重试。
import assert from 'node:assert/strict';
import { advance, callHandler, freezeClock, makeAccountEnv, ORIGIN, restoreClock, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { beginAccountDeletion, createSession, sessionCookie, userEmailHash } from '../functions/_account.js';
import { digestHex, submissionIdentity } from '../functions/_community-owner.js';
import { findCommunityRecord, moveCommunityRecord } from '../functions/_lib.js';
import { writeRecord } from '../functions/_store.js';
import { seedRecord, storeEnv } from './store-test-env.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestPost as profilePost } from '../functions/api/account/profile.js';
import { onRequestPost as codePost } from '../functions/api/account/code.js';
import { onRequestPost as deletePost } from '../functions/api/account/delete.js';
import { onRequestGet as listGet } from '../functions/api/account/submissions.js';
import { onRequestPost as claimPost } from '../functions/api/account/submissions/claim.js';
import { linkSubmissions } from '../functions/_account-submissions.js';

freezeClock();
const env = makeAccountEnv({
  STRINGS_BUCKET: new MemoryR2(),
  STRINGS_PUBLIC_BASE: ORIGIN + '/r2',
  USER_AVATARS: new MemoryR2(),
  ADMIN_TOKEN: 'test-admin-token',
  ...storeEnv(),
});
const aliceEmail = 'alice@example.test', bobEmail = 'bob@example.test';
const alice = await signInAs(env, aliceEmail), bob = await signInAs(env, bobEmail);
const aliceUid = env.USER_DB.rows('SELECT uid FROM account_numbers WHERE user_id = ?', alice.userId)[0].uid;
const bobUid = env.USER_DB.rows('SELECT uid FROM account_numbers WHERE user_id = ?', bob.userId)[0].uid;
const publicFeed = async (target = env, query = '') => (await communityGet({
  env: target, request: new Request(ORIGIN + '/api/community' + query),
})).json();
const adminCall = (handler, path = [], query = '', body) => handler({
  env, params: { path },
  request: new Request(ORIGIN + '/api/admin/community/' + path.join('/') + query, {
    method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer test-admin-token' }, body: body && JSON.stringify(body),
  }),
});
const sourceRef = { refEntry: JSON.stringify({ codexId: 'book', entryId: 'entry' }) };
const sourceReturns = () => publicFeed(env, '?view=returns&codexId=book&entryId=entry');
const setProfile = (who, body) => callHandler(profilePost, env, '/api/account/profile', { cookie: who.cookie, body: { expectedUserId: who.userId, ...body } });
const list = (who, query = '') => callHandler(listGet, env, '/api/account/submissions' + query, { method: 'GET', cookie: who?.cookie });
const claim = (who, items, extra, origin) => callHandler(claimPost, env, '/api/account/submissions/claim',
  { cookie: who?.cookie, body: { items, ...extra }, origin });
const action = (who, id, action, comment) => callHandler(owner, env, '/api/community-owner',
  { cookie: who?.cookie, body: { id, action, comment } });
const dbRows = id => env.USER_DB.rows('SELECT user_id, via FROM submission_owners WHERE submission_id = ?', id);
async function tokenReceipt(post) {
  const response = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', {
    method: 'POST', headers: { authorization: 'Bearer ' + post.ownerToken }, body: JSON.stringify({ id: post.id, action: 'status' }),
  }) });
  assert.equal(response.status, 200);
  return response.json();
}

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
assert.equal((await send(alice, crypto.randomUUID(), '', ORIGIN, { anonymous: '1' })).code, 'ACCOUNT_CHANGED',
  '表单仍按游客匿名时，已登录会话不能被自动采用');
assert.equal((await send(alice, crypto.randomUUID(), '', 'https://else.example.test')).code, 'CROSS_ORIGIN');
env.ACCOUNTS_ENABLED = 'false';
assert.equal((await list(alice)).status, 503);
assert.equal((await action(alice, signed.id, 'withdraw')).status, 403);
assert.equal((await send(null)).accountLinked, false, '账号功能未启用时仍可免登录投稿');
env.ACCOUNTS_ENABLED = 'true';

const guestKey = crypto.randomUUID();
const guest = await send(null, guestKey, undefined, ORIGIN, { submitter: '游客冒充名', authorUrl: 'https://guest.invalid/' });
const receipt = { id: guest.id, ownerToken: guest.ownerToken };
assert.equal(guest.accountLinked, false);
assert.equal((await findCommunityRecord(env, guest.id)).record.submitter, '', '方案 A：游客投稿强制匿名');
assert.equal((await findCommunityRecord(env, guest.id)).record.authorUrl, '', '方案 A：游客投稿不存主页链接');
assert.equal((await findCommunityRecord(env, guest.id)).record.anonymous, true, '游客公开匿名须持久化');
assert.equal((await send(alice, guestKey)).accountLinked, false, '登录后重放游客请求还需要手动认领');
assert.deepEqual(dbRows(guest.id), []);

// 方案 A：登录投稿实时绑定账号（默认名 用户 #UID、改名/换头像/主页实时联动、显式匿名投稿对外隐藏账号、撞名按 UID 隔离）
{
  const livePost = await send(alice, crypto.randomUUID(), alice.userId, ORIGIN, sourceRef);
  const anonPost = await send(alice, crypto.randomUUID(), alice.userId, ORIGIN, { anonymous: '1' });
  const bobPost = await send(bob, crypto.randomUUID(), bob.userId);
  const guestPost = await send(null, crypto.randomUUID(), undefined, ORIGIN, { submitter: '假署名', ...sourceRef });
  const historicalAnonymous = await send(alice, crypto.randomUUID(), alice.userId, ORIGIN, sourceRef);
  const historicalHomepage = await send(alice, crypto.randomUUID(), alice.userId, ORIGIN, sourceRef);
  const historicalUrl = 'https://anonymous-history.example/';
  for (const [id, authorUrl] of [[historicalAnonymous.id, ''], [historicalHomepage.id, historicalUrl]]) {
    const historicalFound = await findCommunityRecord(env, id);
    const { accountByline: _accountByline, ...historicalRecord } = historicalFound.record;
    await writeRecord(env, 'community', id, historicalFound, {
      status: historicalFound.status, record: { ...historicalRecord, authorUrl },
    });
  }
  const historicalSigned = await send(null, crypto.randomUUID(), undefined, ORIGIN,
    { submitter: '旧署名', authorUrl: 'https://history.example/', ...sourceRef }, { ...env, ACCOUNTS_ENABLED: 'false' });
  for (const id of [livePost.id, anonPost.id, bobPost.id, guestPost.id, historicalAnonymous.id, historicalHomepage.id, historicalSigned.id]) {
    await changeStatus(id, 'approved', { nominate: true });
  }

  // 1) 未改名时默认显示 用户 #UID，显式匿名与游客投稿对外纯匿名
  let feed = await publicFeed();
  const liveEntry1 = feed.entries.find(e => e.id === livePost.id);
  const anonEntry = feed.entries.find(e => e.id === anonPost.id);
  const guestEntry = feed.entries.find(e => e.id === guestPost.id);
  assert.equal(liveEntry1.authorUid, aliceUid);
  assert.equal(liveEntry1.submitter, `用户 #${aliceUid}`);
  assert.equal(liveEntry1.authorUrl, '');
  assert.equal(liveEntry1.authorAvatar, undefined);
  assert.equal(anonEntry.submitter, '');
  assert.equal(anonEntry.authorUid, undefined);
  assert.equal(anonEntry.anonymous, undefined, '公开响应不得泄露内部 anonymous 标志');
  assert.equal(guestEntry.submitter, '');
  assert.equal(guestEntry.authorUid, undefined);
  assert.equal(feed.entries.find(e => e.id === historicalAnonymous.id).authorUid, undefined);

  // 2) 账号设置昵称、预设头像与主页后，无需重建 R2 快照即可实时联动；两个账号允许重名且靠 authorUid 隔离
  assert.equal((await setProfile(alice, { displayName: '撞名画师', avatar: { kind: 'preset', preset: 'aurora' }, authorUrl: 'https://alice.example/', revision: 0 })).status, 200);
  assert.equal((await setProfile(bob, { displayName: '撞名画师', avatar: { kind: 'preset', preset: 'sage' }, authorUrl: 'https://bob.example/', revision: 0 })).status, 200);
  feed = await publicFeed();
  const aliceAfter = feed.entries.find(e => e.id === livePost.id);
  const bobAfter = feed.entries.find(e => e.id === bobPost.id);
  assert.equal(aliceAfter.submitter, '撞名画师');
  assert.equal(aliceAfter.authorUid, aliceUid);
  assert.deepEqual(aliceAfter.authorAvatar, { kind: 'preset', preset: 'aurora' });
  assert.equal(aliceAfter.authorUrl, 'https://alice.example/');
  assert.equal(bobAfter.submitter, '撞名画师');
  assert.equal(bobAfter.authorUid, bobUid);
  assert.notEqual(aliceAfter.authorUid, bobAfter.authorUid);
  assert.deepEqual(bobAfter.authorAvatar, { kind: 'preset', preset: 'sage' });
  assert.equal(feed.entries.find(e => e.id === anonPost.id).authorUid, undefined, '改资料不影响显式匿名投稿');
  for (const listing of [feed, await sourceReturns()]) {
    const historical = listing.entries.find(item => item.id === historicalAnonymous.id);
    assert.equal(historical.submitter, '');
    assert.ok(!historical.authorUid && !historical.authorAvatar && !historical.authorUrl);
    const homepageOnly = listing.entries.find(item => item.id === historicalHomepage.id);
    assert.equal(homepageOnly.submitter, '', '旧空署名稿即使有旧主页也继续匿名署名');
    assert.equal(homepageOnly.authorUrl, historicalUrl);
    assert.ok(!homepageOnly.authorUid && !homepageOnly.authorAvatar);
    const live = listing.entries.find(item => item.id === livePost.id);
    assert.equal(live.authorUid, aliceUid);
    assert.equal(live.accountByline, undefined, '公开响应不返回内部署名状态');
  }

  // 3) 实时审核列表可见当前资料，静态入典只用原有署名。
  const adminItems = (await (await adminCall(adminGet, [], '?status=approved')).json()).items;
  const adminAlice = adminItems.find(item => item.id === livePost.id);
  assert.equal(adminAlice.submitter, '撞名画师');
  assert.equal(adminAlice.authorUid, aliceUid);
  assert.equal(adminItems.find(item => item.id === guestPost.id).anonymous, true);
  assert.equal(adminItems.find(item => item.id === historicalAnonymous.id).anonymous, true);
  const nomRes = await adminCall(adminGet, ['nominations']);
  const nomAlice = (await nomRes.json()).items.find(item => item.id === livePost.id);
  assert.equal(nomAlice.submitter, '');
  assert.equal(nomAlice.authorUrl, '');
  assert.equal(nomAlice.authorUid, undefined);
  for (const id of [guestPost.id, historicalAnonymous.id, livePost.id]) {
    assert.equal((await adminCall(adminPost, ['update'], '', { id, status: 'approved',
      edits: { submitter: '审核误写署名', authorUrl: 'https://review.example/', comment: '新说明' } })).status, 200);
    const { record } = await findCommunityRecord(env, id);
    assert.equal(record.comment, '新说明', '锁定署名不影响维护其他字段');
    assert.equal(record.submitter, '');
    assert.equal(record.authorUrl, '');
  }

  // 4) 游客稿、历史署名稿经作者认领或后台关联后改用账号署名（2026-12-05 维护者定），仍可编辑和撤回；静态入典仍按原署名。
  const receipts = [guestPost, historicalSigned].map(({ id, ownerToken }) => ({ id, ownerToken }));
  assert.deepEqual((await claim(alice, receipts)).body.results.map(row => row.status), ['linked', 'linked']);
  const adminLinked = await send(null, crypto.randomUUID(), undefined, ORIGIN, sourceRef);
  await changeStatus(adminLinked.id, 'approved', { nominate: true });
  await linkSubmissions(env, [adminLinked.id], alice.userId, 'admin');
  for (const listing of [await publicFeed(), await sourceReturns()]) {
    for (const id of [guestPost.id, historicalSigned.id, adminLinked.id]) {
      const linked = listing.entries.find(e => e.id === id);
      assert.equal(linked.submitter, '撞名画师');
      assert.equal(linked.authorUid, aliceUid);
      assert.equal(linked.authorUrl, 'https://alice.example/');
      assert.deepEqual(linked.authorAvatar, { kind: 'preset', preset: 'aurora' });
      assert.equal(linked.anonymous, undefined);
    }
  }
  assert.equal((await publicFeed()).entries.find(e => e.id === anonPost.id).authorUid, undefined, '登录时选匿名的稿仍匿名');
  const linkedAdmin = (await (await adminCall(adminGet, [], '?status=approved')).json()).items.find(item => item.id === guestPost.id);
  assert.equal(linkedAdmin.authorUid, aliceUid);
  assert.equal(linkedAdmin.anonymous, undefined, '关联后的游客稿后台不再标匿名');
  const linkedNominations = (await (await adminCall(adminGet, ['nominations'])).json()).items;
  assert.equal(linkedNominations.find(item => item.id === historicalSigned.id).submitter, '旧署名', '静态入典仍按原署名');
  assert.equal(linkedNominations.find(item => item.id === guestPost.id).submitter, '');
  assert.equal(linkedNominations.find(item => item.id === guestPost.id).authorUid, undefined);
  assert.ok((await list(alice)).body.submissions.some(item => item.id === guestPost.id));
  const bylines = (await list(alice)).body.submissions;
  for (const post of [guestPost, historicalSigned, adminLinked]) {
    for (const row of [bylines.find(item => item.id === post.id), await tokenReceipt(post)]) {
      assert.equal(row.anonymous, false, '认领和后台关联后作者侧与公开署名一致');
      assert.equal(row.publicByline, 'account');
      assert.doesNotMatch(JSON.stringify(row), /@example|authorUid|authorAvatar/);
    }
  }
  assert.equal((await tokenReceipt(guestPost)).submittedAnonymous, true, '保留游客投稿时的原意');
  assert.equal((await tokenReceipt(guest)).publicByline, 'anonymous', '未认领的游客稿仍匿名');
  assert.equal((await tokenReceipt(anonPost)).publicByline, 'anonymous', '登录时主动匿名不变');
  assert.equal((await tokenReceipt(historicalAnonymous)).publicByline, 'anonymous');
  const amended = (await action(alice, guestPost.id, 'edit', '认领后更新说明')).body;
  assert.deepEqual(amended.amendment, { state: 'pending', fields: ['comment'], stage: 'manual', appealedAt: 0 }, '认领后改公开稿的说明另存修改');
  assert.notEqual(amended.comment, '认领后更新说明', '审过之前公开的仍是原说明');

  // 5) 清理本段测试稿件，免干扰后续固定分页计数
  for (const id of [livePost.id, anonPost.id, guestPost.id, historicalAnonymous.id, historicalHomepage.id, historicalSigned.id, adminLinked.id]) {
    assert.equal((await action(alice, id, 'withdraw')).body.status, 'withdrawn');
    env.USER_DB.sqlite.prepare('DELETE FROM submission_owners WHERE submission_id = ?').run(id);
  }
  assert.equal((await tokenReceipt(guestPost)).publicByline, 'anonymous', '解除关联后回到原署名');
  assert.equal((await action(bob, bobPost.id, 'withdraw')).body.status, 'withdrawn');
  env.USER_DB.sqlite.prepare('DELETE FROM submission_owners WHERE submission_id = ?').run(bobPost.id);
}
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
assert.equal(returned.aiRejected, false, '人工退回的不算 AI 审核退回');
assert.equal(returned.appealedAt, 0);
assert.equal(returned.stage, 'manual', '账号投稿列表带审核阶段');
await changeStatus(signed.id, 'rejected', { moderation: { decision: 'reject', rejectCode: 'mismatch', applied: 'reject' }, publicReason: '提示词和图片内容对不上' });
const aiPage = (await list(alice)).body.submissions.find(item => item.id === signed.id);
assert.equal(aiPage.aiRejected, true, '账号投稿列表能看出 AI 审核退回');
assert.equal(aiPage.stage, 'ai');
assert.doesNotMatch(JSON.stringify(aiPage), /moderation|mismatch/);
assert.equal(returned.thumbnail, '');
assert.doesNotMatch(JSON.stringify(page.body), /ownerDigest|ownerToken|internal-only|@example/);
assert.match(page.body.submissions.find(item => item.id === guest.id).thumbnail, /\/r2\/community\/img\//);
assert.ok(!(await list(bob)).body.submissions.some(item => item.id === signed.id));
assert.equal((await action(alice, guest.id, 'withdraw')).body.status, 'withdrawn');
assert.equal((await action(alice, guest.id, 'withdraw')).body.status, 'withdrawn');
// 撤回前在待审的稿可以恢复：回到待审重新审核，再撤回照常。
assert.equal((await list(alice)).body.submissions.find(item => item.id === guest.id).restorable, true);
assert.equal((await action(bob, guest.id, 'restore')).status, 403, '别的账号不能恢复');
assert.equal((await action(alice, guest.id, 'restore')).body.status, 'pending');
assert.equal((await findCommunityRecord(env, guest.id)).record.withdrawnAt, 0);
assert.equal((await action(alice, guest.id, 'restore')).status, 409, '没撤回的稿不能恢复');
assert.equal((await action(alice, guest.id, 'withdraw')).body.status, 'withdrawn');
// 已撤回的稿作者可从「我的投稿」移除：账号列表不再列出，后台记录保留；没撤回的稿不能移除。
assert.equal((await action(alice, signed.id, 'dismiss')).status, 409, '没撤回的稿不能移除');
assert.equal((await action(bob, guest.id, 'dismiss')).status, 403, '别的账号不能移除');
assert.equal((await action(alice, guest.id, 'dismiss')).body.dismissed, true);
assert.equal((await action(alice, guest.id, 'dismiss')).body.dismissed, true, '重复移除照常返回');
assert.ok(!(await list(alice)).body.submissions.some(item => item.id === guest.id), '移除后账号列表不再列出');
const linkedKeys = (await list(alice, '?keys=1')).body.submissions;
assert.ok(linkedKeys.every(item => Object.keys(item).join() === 'id'), '认领角标只传归属键');
assert.ok(linkedKeys.some(item => item.id === guest.id), '已移除的关联稿避免重复认领');
assert.equal((await list(null, '?keys=1')).status, 401);
assert.ok((await findCommunityRecord(env, guest.id)).record.withdrawnAt, '移除只记时间，记录还在');
assert.equal((await action(alice, guest.id, 'restore')).status, 409, '移除后不能恢复');
// 被退回后才撤回的稿只能移除，不能恢复。
assert.equal((await action(alice, signed.id, 'withdraw')).body.status, 'withdrawn');
assert.equal((await action(alice, signed.id, 'status')).body.restorable, undefined);
assert.equal((await action(alice, signed.id, 'restore')).status, 409);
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

// 不勾选注销保留作品并转为匿名（清掉历史署名和主页，实时公开列表也不再带账号身份），超过一批时分批续办。
assert.equal((await setProfile(bob, { displayName: '鲍勃', avatar: null, authorUrl: 'https://example.com/bob', revision: 1 })).status, 200);
const keep = await send(bob, crypto.randomUUID(), bob.userId, ORIGIN, sourceRef);
// 模拟一条历史已自动关联旧稿，其 R2 快照还保留旧文本署名与主页。
const legacyRecord = await findCommunityRecord(env, keep.id);
const { accountByline: _accountByline, ...oldSignedRecord } = legacyRecord.record;
await writeRecord(env, 'community', keep.id, legacyRecord, {
  status: legacyRecord.status,
  record: { ...oldSignedRecord, submitter: '历史旧署名', authorUrl: 'https://legacy.example/bob' },
});
await changeStatus(keep.id, 'approved', { nominate: true });
assert.equal((await publicFeed()).entries.find(entry => entry.id === keep.id).authorUrl, 'https://example.com/bob');
const oldNomination = (await (await adminCall(adminGet, ['nominations'])).json()).items.find(entry => entry.id === keep.id);
assert.equal(oldNomination.authorUrl, 'https://legacy.example/bob');
const bobPending = [];
for (let i = 0; i < 5; i++) bobPending.push((await send(bob)).id);
const bobWithdrawn = await send(bob);
const withdrawnFound = await findCommunityRecord(env, bobWithdrawn.id);
await writeRecord(env, 'community', bobWithdrawn.id, withdrawnFound, {
  status: 'pending',
  record: { ...withdrawnFound.record, submitter: '鲍勃' },
});
assert.equal((await action(bob, bobWithdrawn.id, 'withdraw')).body.status, 'withdrawn');
const bobDelete = { email: bobEmail, withdrawSubmissions: false };
assert.equal(await beginAccountDeletion(env, bob.userId, await userEmailHash(env, bob.userId), 'anonymize'), 'anonymize');
assert.equal((await tokenReceipt(keep)).publicByline, 'anonymous', '注销进行中不能复活旧署名');
// 在第一批 R2 写入之前，列表、返图与静态入典均不得回退公开旧署名。
for (const listing of [await publicFeed(), await sourceReturns()]) {
  const deleting = listing.entries.find(entry => entry.id === keep.id);
  assert.equal(deleting.submitter, '');
  assert.ok(!deleting.authorUid && !deleting.authorAvatar && !deleting.authorUrl);
}
const deletingNomination = (await (await adminCall(adminGet, ['nominations'])).json()).items.find(entry => entry.id === keep.id);
assert.equal(deletingNomination.submitter, '');
assert.equal(deletingNomination.authorUrl, '');
env.USER_DB.batch = statements => {
  if (statements.some(statement => statement.sql.includes('FROM submission_owners so'))) throw new Error('test attribution read unavailable');
  return batch(statements);
};
try {
  for (const listing of [await publicFeed(), await sourceReturns()]) {
    const deleting = listing.entries.find(entry => entry.id === keep.id);
    assert.equal(deleting.submitter, '', '公开作品仍可读，归属查询失败不能复活注销稿的旧署名');
    assert.ok(!deleting.authorUid && !deleting.authorAvatar && !deleting.authorUrl);
  }
  assert.equal((await adminCall(adminGet, ['nominations'])).status, 503, '归属查询失败时静态入典应等待重试');
  assert.equal((await tokenReceipt(keep)).publicByline, 'unavailable', '归属服务故障不推断为原署名');
} finally {
  env.USER_DB.batch = batch;
}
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
const publicList = await publicFeed();
const publicEntry = publicList.entries.find(entry => entry.id === keep.id);
assert.ok(publicEntry, '转匿名后作品仍在公开列表');
assert.equal(publicEntry.authorUid, undefined);
assert.equal(publicEntry.submitter, '');
assert.doesNotMatch(JSON.stringify(publicEntry), /鲍勃|历史旧署名|example\.com\/bob|legacy\.example/);
const localReceipt = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', {
  method: 'POST', headers: { authorization: 'Bearer ' + keep.ownerToken }, body: JSON.stringify({ id: keep.id, action: 'status' }),
}) });
assert.equal((await localReceipt.json()).status, 'approved');

// 模拟分页与中途失败。冻结的新关联不进入注销进行中的批次。
for (let i = 0; i < 21; i++) assert.equal((await send(alice)).status, 201);
if (env.COMMUNITY_DB) {
  const db = env.COMMUNITY_DB, prepare = db.prepare.bind(db);
  const reads = [];
  db.prepare = sql => {
    if (/FROM submissions\b/i.test(sql)) reads.push(sql);
    return prepare(sql);
  };
  try {
    const ids = await list(alice, '?keys=1');
    assert.equal(ids.status, 200);
    assert.equal(reads.length, 0, '只读归属键不触碰投稿表');
    const records = (await list(alice)).body;
    assert.equal(reads.length, 1, '每页批量读取一次稿件');
    assert.deepEqual(records.submissions.map(item => item.id), ids.body.submissions.map(item => item.id));
    assert.equal((await list(alice, '?cursor=' + encodeURIComponent(records.nextCursor))).status, 200);
    assert.equal(reads.length, 2);
  } finally { db.prepare = prepare; }
}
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
  const local = await send(account, localSeed.key, account.userId, ORIGIN, {}, formal);
  const remote = await send(account, remoteSeed.key, account.userId, ORIGIN, {}, preview);
  assert.ok(local.accountLinked && remote.accountLinked);
  // 写入旧文本署名，核验跨桶检查未通过时不会提前改写本批记录。
  for (const [target, id] of [[formal, local.id], [preview, remote.id]]) {
    const existing = await findCommunityRecord(target, id);
    await writeRecord(target, 'community', id, existing, {
      status: existing.status,
      record: { ...existing.record, ...fields },
    });
  }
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
// 固定规模的孤立账号，检查慢分页场景下单页查询次数与归属键投影。
if (env.COMMUNITY_DB) {
  const isolated = makeAccountEnv({ ...storeEnv(), STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2' });
  const author = await signInAs(isolated, 'batch@example.test');
  const db = isolated.COMMUNITY_DB, prepare = db.prepare.bind(db);
  let records = 0;
  db.prepare = sql => {
    if (/FROM submissions\b/i.test(sql)) records++;
    return prepare(sql);
  };
  const summary = [];
  for (let count = 1; count <= 21; count++) {
    const id = count.toString(16).padStart(8, '0');
    await writeRecord(isolated, 'community', id, null,
      { status: 'pending', record: { id, title: '检查', prompt: 'test', createdAt: count, images: [] } });
    await linkSubmissions(isolated, [id], author.userId, 'submit');
    if (![5, 10, 20, 21].includes(count)) continue;
    let cursor = '', read = 0;
    do {
      records = 0;
      const path = '/api/account/submissions' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
      const result = await callHandler(listGet, isolated, path, { method: 'GET', cookie: author.cookie });
      assert.equal(result.status, 200);
      assert.equal(records, 1, count + ' 篇账号每页只查一次投稿');
      assert.equal(result.body.submissions.length, Math.min(count - read, 20));
      summary.push({ count, rows: result.body.submissions.length, recordQueries: records });
      read += result.body.submissions.length;
      cursor = result.body.nextCursor;
    } while (cursor);
    assert.equal(read, count);
  }
  console.log('account page reads:', JSON.stringify(summary));
}
restoreClock();
console.log('PASS account submissions: automatic links, explicit claims, scoped management, pagination, withdrawing and anonymizing on deletion');

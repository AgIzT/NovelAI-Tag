// 停写和回切时只允许后台核对旧记录。使用真实路由、临时账号和有意过期的 R2 备份。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { advance, callHandler, freezeClock, makeAccountEnv, ORIGIN, restoreClock, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { readRecord, setStoreMode, writeRecord } from '../functions/_store.js';
import { normalizeCommunityRecord, rebuildCommunity } from '../functions/_lib.js';
import { digestHex, submissionIdentity } from '../functions/_community-owner.js';
import { linkSubmissions } from '../functions/_account-submissions.js';
import { onRequestPost as sendCode } from '../functions/api/account/code.js';
import { onRequestPost as remove } from '../functions/api/account/delete.js';
import { onRequestGet as list } from '../functions/api/account/submissions.js';
import { onRequestPost as claim } from '../functions/api/account/submissions/claim.js';
import { onRequestPut as like } from '../functions/api/community-likes/[id].js';
import { onRequestGet as queue } from '../functions/api/moderate/community/[[path]].js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as manifest } from '../functions/api/submit-upload.js';

const migrations = await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql',
  '0012_community_work_stats.sql', '0013_community_public_sync.sql');
const ID = 'a0000001';
const secret = '4'.repeat(64);

function fixture(t, mode = 'd1') {
  freezeClock();
  t.after(restoreClock);
  const env = makeAccountEnv({ COMMUNITY_DB: storeDb(mode, migrations), STRINGS_BUCKET: new MemoryR2(),
    STRINGS_PUBLIC_BASE: ORIGIN + '/r2', ACCOUNT_PREVIEW_CATALOG_RETIRED: 'true', ACCOUNT_SUBMISSION_CATALOG: 'production' });
  t.after(() => { env.USER_DB.sqlite.close(); env.COMMUNITY_DB.sqlite.close(); });
  return env;
}

async function seed(env, id = ID, status = 'approved', ownerDigest = null) {
  const record = normalizeCommunityRecord({ id, title: 'sample', prompt: 'example', images: [],
    createdAt: Date.now(), ownerDigest: ownerDigest || await digestHex(secret), submitter: 'old-credit' }, status);
  await writeRecord(env, 'community', id, null, { status, record });
}

for (const withdrawSubmissions of [true, false]) {
  test('停写期间注销保留账号及投稿归属，恢复后能完成' + (withdrawSubmissions ? '撤回' : '匿名'), async t => {
    const env = fixture(t);
    const email = 'owner@example.test';
    const { userId, cookie } = await signInAs(env, email);
    await seed(env);
    await linkSubmissions(env, [ID], userId, 'submit');
    await rebuildCommunity(env);
    const removeAccount = async () => {
      advance(61000);
      const sent = await callHandler(sendCode, env, '/api/account/code', { cookie, body: { email, purpose: 'delete' } });
      assert.equal(sent.status, 200);
      const code = /验证码：(\d{6})/.exec(env.ACCOUNT_MAILER.sent.at(-1).text)[1];
      return callHandler(remove, env, '/api/account/delete', { cookie, body: { email, code, withdrawSubmissions } });
    };
    await setStoreMode({ ...env }, 'freeze');
    assert.equal((await removeAccount()).status, 503);
    assert.equal(env.USER_DB.rows('SELECT * FROM users').length, 1);
    assert.equal(env.USER_DB.rows('SELECT * FROM submission_owners')[0].user_id, userId);
    await setStoreMode(env, 'd1');
    assert.equal((await removeAccount()).status, 200);
    const record = (await readRecord(env, 'community', ID)).record;
    assert.ok(withdrawSubmissions ? record.withdrawnAt : record.anonymizedAt);
    assert.equal(env.USER_DB.rows('SELECT * FROM users').length, 0);
    assert.equal(env.USER_DB.rows('SELECT * FROM submission_owners').length, 0);
    const snapshot = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
    assert.equal(snapshot.entries.length, withdrawSubmissions ? 0 : 1);
    assert.ok(!JSON.stringify(snapshot).includes('old-credit'));
  });
}

test('账号不能认领停写时才重现的旧稿，已关联稿只返回归属键', async t => {
  const env = fixture(t, 'r2');
  const { cookie, userId } = await signInAs(env, 'member@example.test');
  await seed(env);
  await seed(env, 'b0000002');
  await linkSubmissions(env, ['b0000002'], userId, 'submit');
  await setStoreMode({ ...env }, 'freeze');
  const body = { items: [{ id: ID, ownerToken: secret }] };
  assert.equal((await callHandler(claim, env, '/api/account/submissions/claim', { cookie, body })).status, 503);
  assert.equal(env.USER_DB.rows('SELECT * FROM submission_owners').length, 1);
  const get = query => callHandler(list, env, '/api/account/submissions' + query, { method: 'GET', cookie });
  assert.equal((await get('')).status, 503);
  assert.deepEqual((await get('?keys=1')).body.submissions, [{ id: 'b0000002' }]);
  await setStoreMode(env, 'r2');
  assert.equal((await callHandler(claim, env, '/api/account/submissions/claim', { cookie, body })).body.results[0].status, 'linked');
});

test('维护时同一旧稿不能重新被点赞或进入机审队列', async t => {
  const env = fixture(t, 'r2');
  Object.assign(env, { COMMUNITY_LIKES_ENABLED: true, ENGAGEMENT_COOKIE_SECRET: 'q'.repeat(42),
    COMMUNITY_MODERATOR_TOKEN: 'moderation-fixture', RATE_LIMIT_SALT: 'example' });
  await seed(env);
  await setStoreMode(env, 'd1');
  await seed(env, ID, 'hidden');
  const put = () => like({ env, params: { id: ID }, request: new Request(ORIGIN + '/api/community-likes/' + ID,
    { method: 'PUT', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'cf-connecting-ip': '192.0.2.40' } }) });
  assert.equal((await put()).status, 404);
  await setStoreMode(env, 'freeze');
  assert.equal((await put()).status, 503);
  assert.equal(env.COMMUNITY_DB.rows('SELECT * FROM engagements').length, 0);
  const request = new Request(ORIGIN + '/api/moderate/community',
    { headers: { authorization: 'Bearer ' + env.COMMUNITY_MODERATOR_TOKEN } });
  assert.equal((await queue({ env, request, params: { path: [] } })).status, 503);
});

test('同一投稿的重放不能用旧备份确认已提交', async t => {
  const env = fixture(t, 'r2');
  const key = crypto.randomUUID(), identity = await submissionIdentity(key);
  await seed(env, identity.id, 'pending', identity.digest);
  const headers = { 'idempotency-key': key, 'content-type': 'application/json' };
  const replay = (handler, path) => handler({ env, request: new Request(ORIGIN + path, { method: 'POST', headers, body: '{}' }) });
  assert.equal((await replay(submit, '/api/submit')).status, 201);
  assert.equal((await replay(manifest, '/api/submit-upload')).status, 200);
  await setStoreMode({ ...env }, 'freeze');
  assert.equal((await replay(submit, '/api/submit')).status, 503);
  assert.equal((await replay(manifest, '/api/submit-upload')).status, 503);
});

test('账号认领按批核对唯一 ID，不能凭错误凭据共享同一条通过结果', async t => {
  const env = fixture(t), db = env.COMMUNITY_DB;
  const { cookie } = await signInAs(env, 'batch@example.test');
  const items = [];
  for (let i = 1; i <= 49; i++) {
    const id = String(i).padStart(8, '0');
    await seed(env, id);
    items.push({ id, ownerToken: secret });
  }
  items.push({ id: items[0].id, ownerToken: '5'.repeat(64) });
  const prepare = db.prepare.bind(db);
  let reads = 0;
  db.prepare = sql => {
    if (/FROM submissions\b/i.test(sql)) reads++;
    return prepare(sql);
  };
  const res = await callHandler(claim, env, '/api/account/submissions/claim', { cookie, body: { items } });
  assert.equal(res.status, 200);
  assert.equal(reads, 1);
  assert.equal(res.body.results.filter(item => item.status === 'linked').length, 49);
  assert.equal(res.body.results.at(-1).status, 'invalid');
});

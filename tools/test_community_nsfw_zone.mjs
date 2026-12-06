// 社区绘集 NSFW 区（2026-12-06 定）：总开关、公开过滤、投稿门槛、机审改投与协议兼容、新后台开关、我的投稿。
// 真实 Pages 处理函数 + 内存 R2 + SQLite（账号库和 d1 记录表）。
import assert from 'node:assert/strict';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { callHandler, freezeClock, makeAccountEnv, ORIGIN, restoreClock, signInAs } from './account-test-harness.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestGet as modGet, onRequestPost as modPost } from '../functions/api/moderate/community/[[path]].js';
import { onRequestGet as v2Get, onRequestPost as v2Post } from '../functions/api/admin/v2/[[path]].js';
import { onRequestGet as listGet } from '../functions/api/account/submissions.js';
import { applyCommunityEdits, findCommunityRecord, moveCommunityRecord } from '../functions/_lib.js';
import { moderationDefersNotice, moderationDigest, writeModerationSettings } from '../functions/_community-moderation.js';
import { nsfwZoneEnabled, publicCommunityEntry, writeNsfwZoneSettings, zoneNsfwEntry } from '../functions/_community-hub.js';
import { NSFW_SUBMISSIONS_CLOSED, NSFW_ZONE_GUEST_REJECTED, NSFW_ZONE_LOGIN_REQUIRED } from '../site/assets/community/constants.js';

const TOKEN = 'm'.repeat(43);
freezeClock(Date.UTC(2026, 11, 7, 2, 0, 0));
const env = makeAccountEnv({
  STRINGS_BUCKET: new MemoryR2(),
  STRINGS_PUBLIC_BASE: ORIGIN + '/r2',
  ADMIN_TOKEN: 'admin-test',
  COMMUNITY_MODERATOR_TOKEN: TOKEN,
  COMMUNITY_SUBMIT_RATE_LIMIT: 'off',
  COMMUNITY_DB: storeDb('d1', await readMigrations('0010_admin_ops.sql')),
});
const bucket = env.STRINGS_BUCKET;
const alice = await signInAs(env, 'alice@example.test');
let image = 0;

async function send(who, fields = {}) {
  const form = new FormData();
  const key = crypto.randomUUID();
  for (const [name, value] of Object.entries({ consent: '1', prompt: '1girl, smile', requestKey: key, ...fields })) form.set(name, value);
  form.set('images', new File([new Uint8Array([255, 216, 255, 224, 0, ++image, 255, 217])], '1.jpg'));
  const headers = new Headers({ origin: ORIGIN, 'Idempotency-Key': key, 'cf-connecting-ip': '203.0.113.' + (image % 200) });
  if (who) headers.set('cookie', who.cookie);
  const response = await submit({ env, request: new Request(ORIGIN + '/api/submit', { method: 'POST', headers, body: form }) });
  return { status: response.status, ...await response.json() };
}
const feed = async (query = '') => (await communityGet({ env, request: new Request(ORIGIN + '/api/community' + query) })).json();
const moderate = (route, { method = 'GET', protocol = '3', body } = {}) => (method === 'POST' ? modPost : modGet)({
  env, params: { path: route ? route.split('/') : [] },
  request: new Request(ORIGIN + '/api/moderate/community' + (route ? '/' + route : ''), {
    method, body: body && JSON.stringify(body),
    headers: { authorization: 'Bearer ' + TOKEN, 'x-moderation-protocol': protocol, 'x-moderation-runner': 'test' },
  }),
});
const pull = async (protocol = '3') => (await moderate('', { protocol })).json();
const write = async (results, protocol = '3') => (await moderate('', { method: 'POST', protocol, body: { results } })).json();
const scaleReject = item => ({ id: item.id, revision: item.revision, digest: item.digest, decision: 'reject', rejectCode: 'scale',
  reasons: ['图 1：尺度 2 档'], images: [{ index: 0, outcome: 'reject', safety: 2 }], model: 'test', policy: 'v-test' });
const admin = async (method, path, body) => {
  const response = await (method === 'GET' ? v2Get : v2Post)({ env, params: { path: path.split('/') },
    request: new Request(ORIGIN + '/api/admin/v2/' + path, { method, body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer admin-test', ...(body && { 'content-type': 'application/json' }) } }) });
  return { status: response.status, body: await response.json() };
};
const record = async id => findCommunityRecord(env, id, ['pending', 'approved', 'rejected', 'hidden']);
async function publish(id, fields = {}) {
  await moveCommunityRecord(env, await record(id), 'approved', { fields });
}

try {
  /* ---- 公开判定：NSFW 区开着才放行 NSFW；R18G、认不出的分级始终不放 ---- */
  assert.equal(publicCommunityEntry({ nsfw: true }), false);
  assert.equal(publicCommunityEntry({ nsfw: true }, true), true);
  assert.equal(publicCommunityEntry({ images: [{ label: 'nsfw' }] }, true), true);
  assert.equal(publicCommunityEntry({ nsfw: true, rating: 'r18g' }, true), false, 'R18G 开着 NSFW 区也不公开');
  assert.equal(publicCommunityEntry({ rating: 'mystery' }, true), false, '认不出的分级不放行');
  assert.equal(zoneNsfwEntry({ rating: 'safe' }), false);

  /* ---- 维护者改 NSFW 标记：常规改成 NSFW 记改投时间，改回常规就去掉 ---- */
  {
    const base = { id: crypto.randomUUID(), prompt: 'x', nsfw: false, images: [] };
    const moved = applyCommunityEdits(base, { nsfw: true }, 1234).record;
    assert.equal(moved.zoneMovedAt, 1234);
    assert.equal('zoneMovedAt' in applyCommunityEdits(moved, { nsfw: false }, 5678).record, false);
    assert.equal(applyCommunityEdits(moved, { nsfw: true }, 9999).record.zoneMovedAt, 1234, '本来就是 NSFW 的不重记');
  }

  /* ---- 开关关着：和 11-30 起一样，不收 NSFW ---- */
  assert.equal(await nsfwZoneEnabled(env), false);
  let sent = await send(alice, { nsfw: '1' });
  assert.equal(sent.status, 400);
  assert.equal(sent.error, NSFW_SUBMISSIONS_CLOSED);

  /* ---- 新后台拨开关；值只能是布尔 ---- */
  let zone = await admin('GET', 'nsfw-zone');
  assert.equal(zone.status, 200);
  assert.equal(zone.body.nsfwZone.enabled, false);
  assert.equal(zone.body.nsfwZone.serverReady, false, '机审服务还没来过');
  assert.equal((await admin('POST', 'nsfw-zone', { enabled: 'yes' })).status, 400);
  zone = await admin('POST', 'nsfw-zone', { enabled: true });
  assert.equal(zone.status, 200);
  assert.equal(zone.body.nsfwZone.enabled, true);
  assert.equal(await nsfwZoneEnabled(env), true);
  assert.deepEqual(env.COMMUNITY_DB.rows("SELECT summary FROM admin_ops WHERE action = 'nsfw-zone'").map(row => row.summary), ['开放 NSFW 区']);

  /* ---- 开着：游客投 NSFW 被拒，账号可以投 ---- */
  sent = await send(null, { nsfw: '1' });
  assert.equal(sent.status, 403);
  assert.equal(sent.code, 'NSFW_LOGIN_REQUIRED');
  assert.equal(sent.error, NSFW_ZONE_LOGIN_REQUIRED);
  const nsfwPost = await send(alice, { nsfw: '1', title: 'NSFW 区作品' });
  assert.equal(nsfwPost.status, 201, JSON.stringify(nsfwPost));
  assert.equal((await record(nsfwPost.id)).record.nsfw, true);
  const regular = await send(alice, { title: '常规作品' });
  const r18g = await send(alice, { nsfw: '1', title: '重口' });

  /* ---- 公开列表：两区都返回，前端分区；R18G 不返回；关掉后 NSFW 立即下线 ---- */
  await publish(nsfwPost.id);
  await publish(regular.id);
  await publish(r18g.id, { rating: 'r18g' });
  let data = await feed();
  assert.equal(data.features.nsfwZone, true);
  assert.deepEqual(data.entries.map(entry => entry.id).sort(), [nsfwPost.id, regular.id].sort());
  await writeNsfwZoneSettings(bucket, false);
  data = await feed();
  assert.equal(data.features.nsfwZone, false);
  assert.deepEqual(data.entries.map(entry => entry.id), [regular.id]);
  await writeNsfwZoneSettings(bucket, true);

  /* ---- 我的投稿：开着时作者看得到自己 NSFW 稿的封面 ---- */
  let mine = (await callHandler(listGet, env, '/api/account/submissions', { method: 'GET', cookie: alice.cookie })).body;
  const mineNsfw = mine.submissions.find(row => row.id === nsfwPost.id);
  assert.equal(mineNsfw.nsfw, true);
  assert.ok(mineNsfw.thumbnail, 'NSFW 区开着时带封面');
  assert.equal(mine.submissions.find(row => row.id === r18g.id).thumbnail, '', 'R18G 不给封面');

  /* ---- 机审协议：2 和 3 都认，回报服务器自己的协议号；NSFW 稿只给协议 3 ---- */
  await writeModerationSettings(bucket, 'enforce');
  const pendingNsfw = await send(alice, { nsfw: '1', title: '待审 NSFW' });
  const guestRegular = await send(null, { title: '游客常规' });
  const accountRegular = await send(alice, { title: '账号常规' });
  const oldServerAccount = await send(alice, { title: '旧服务器' });
  let beat = await moderate('heartbeat', { method: 'POST', protocol: '2' });
  assert.deepEqual(await beat.json(), { ok: true, protocol: 2, mode: 'enforce' });
  assert.equal(await moderationDefersNotice(env, Date.now(), { nsfw: true }), false, '服务器还不认得 NSFW 区：NSFW 稿照旧推通知');
  assert.equal(await moderationDefersNotice(env, Date.now(), { nsfw: false }), true);
  let pulled = await pull('2');
  assert.equal(pulled.protocol, 2);
  assert.equal(pulled.items.some(item => item.id === pendingNsfw.id), false, '旧服务器拿不到 NSFW 稿');
  assert.ok(pulled.items.every(item => !('nsfw' in item)), '常规稿的送审内容不变');
  // 旧服务器把账号常规稿判成 NSFW：认不得 NSFW 区规则，不改投，转人工并标「建议改投」。
  const oldItem = pulled.items.find(item => item.id === oldServerAccount.id);
  let reply = await write([scaleReject(oldItem)], '2');
  assert.equal(reply.results[0].decision, 'hold');
  let found = await record(oldServerAccount.id);
  assert.equal(found.status, 'pending');
  assert.equal(found.record.nsfw, false);
  assert.equal(found.record.moderation.suggestZone, 'nsfw');
  assert.equal(found.record.moderation.reasons[0], '建议改投 NSFW 区');

  beat = await moderate('heartbeat', { method: 'POST', protocol: '3' });
  assert.deepEqual(await beat.json(), { ok: true, protocol: 3, mode: 'enforce' });
  assert.equal(await moderationDefersNotice(env, Date.now(), { nsfw: true }), true);
  assert.equal((await moderate('heartbeat', { method: 'POST', protocol: '4' })).status, 409, '认不得的协议号要求更新');
  assert.equal((await admin('GET', 'nsfw-zone')).body.nsfwZone.serverReady, true);
  pulled = await pull('3');
  assert.equal(pulled.protocol, 3);
  const nsfwItem = pulled.items.find(item => item.id === pendingNsfw.id);
  assert.equal(nsfwItem.nsfw, true);
  assert.equal(pulled.items.some(item => item.id === oldServerAccount.id), false, '常规稿审过一次就不因协议升级重审');

  // NSFW 稿上的尺度退回一律转人工。
  reply = await write([scaleReject(nsfwItem)]);
  assert.equal(reply.results[0].decision, 'hold');
  assert.equal((await record(pendingNsfw.id)).status, 'pending');

  // 游客常规稿判成 NSFW：退回，理由是 NSFW 区只收账号稿。
  reply = await write([scaleReject(pulled.items.find(item => item.id === guestRegular.id))]);
  assert.equal(reply.results[0].applied, 'reject');
  found = await record(guestRegular.id);
  assert.equal(found.status, 'rejected');
  assert.equal(found.record.publicReason, NSFW_ZONE_GUEST_REJECTED);

  // 账号常规稿判成 NSFW：改投 NSFW 区，仍是待审，下一轮按 NSFW 区规则重审。
  const before = (await record(accountRegular.id)).record;
  const accountItem = pulled.items.find(item => item.id === accountRegular.id);
  reply = await write([scaleReject(accountItem)]);
  assert.equal(reply.results[0].applied, 'zone');
  found = await record(accountRegular.id);
  assert.equal(found.status, 'pending');
  assert.equal(found.record.nsfw, true);
  assert.equal(found.record.zoneMovedAt, found.record.moderation.checkedAt);
  assert.notEqual(await moderationDigest(found.record), await moderationDigest(before), '分区进了摘要');
  pulled = await pull('3');
  const again = pulled.items.find(item => item.id === accountRegular.id);
  assert.equal(again?.nsfw, true, '改投后重新送审');
  mine = (await callHandler(listGet, env, '/api/account/submissions', { method: 'GET', cookie: alice.cookie })).body;
  const moved = mine.submissions.find(row => row.id === accountRegular.id);
  assert.equal(moved.zoneMovedAt, found.record.zoneMovedAt);
  assert.equal(moved.stage, 'machine', '作者看到等待机审');

  /* ---- 只给建议：不改投，只记建议 ---- */
  await writeModerationSettings(bucket, 'shadow');
  const shadowPost = await send(alice, { title: '只给建议' });
  pulled = await pull('3');
  reply = await write([scaleReject(pulled.items.find(item => item.id === shadowPost.id))]);
  found = await record(shadowPost.id);
  assert.equal(found.status, 'pending');
  assert.equal(found.record.nsfw, false);
  assert.equal(found.record.moderation.decision, 'reject');
  assert.equal(found.record.moderation.suggestZone, 'nsfw');

  /* ---- 关着 NSFW 区：尺度退回照旧 ---- */
  await writeNsfwZoneSettings(bucket, false);
  await writeModerationSettings(bucket, 'enforce');
  const closedPost = await send(null, { title: '关着时' });
  pulled = await pull('3');
  reply = await write([scaleReject(pulled.items.find(item => item.id === closedPost.id))]);
  found = await record(closedPost.id);
  assert.equal(found.status, 'rejected');
  assert.equal(found.record.publicReason, NSFW_SUBMISSIONS_CLOSED);
  assert.equal(found.record.moderation.suggestZone, undefined);

  console.log('community NSFW zone: PASS');
} finally {
  restoreClock();
}

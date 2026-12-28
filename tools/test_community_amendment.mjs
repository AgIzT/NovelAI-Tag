// 作者编辑投稿与修改审（2026-12-06）：待审核全改、公开稿另存修改、即时字段、署名权限、
// 修改审三档开关下机审写回、AI 退回后申诉、后台通过 / 退回、修改待审期间广场不变。
import assert from 'node:assert/strict';
import { callHandler, freezeClock, makeAccountEnv, ORIGIN, restoreClock, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { findCommunityRecord, moveCommunityRecord } from '../functions/_lib.js';
import { moderationDigest, writeModerationSettings } from '../functions/_community-moderation.js';
import { AMENDMENT_REJECT_REASONS, AMENDMENT_SETTINGS_KEY } from '../functions/_community-amendment.js';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as startUpload, onRequestPut as putUpload } from '../functions/api/submit-upload.js';
import { describeUpload } from '../site/assets/community/upload-client.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestGet as listGet } from '../functions/api/account/submissions.js';
import { onRequestGet as modGet, onRequestPost as modPost } from '../functions/api/moderate/community/[[path]].js';
import { onRequestGet as v2Get, onRequestPost as v2Post } from '../functions/api/admin/v2/[[path]].js';

const TOKEN = 'm'.repeat(43);
const fetchBefore = globalThis.fetch;
const sent = [];
globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ ok: true }); };

freezeClock(Date.UTC(2026, 11, 6, 2, 0, 0));
const env = makeAccountEnv({
  STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: ORIGIN + '/r2', ADMIN_TOKEN: 'admin-test', COMMUNITY_MODERATOR_TOKEN: TOKEN,
  FEEDBACK_RELAY_URL: 'https://relay.invalid', FEEDBACK_RELAY_SECRET: 'fixture',
  COMMUNITY_DB: storeDb('d1', await readMigrations('0010_admin_ops.sql')),
});
const alice = await signInAs(env, 'alice@example.test');
let imageSeed = 0;

async function send(who, fields = {}) {
  const form = new FormData();
  form.set('consent', '1'); form.set('title', '原标题'); form.set('prompt', '1girl, smile'); form.set('negative', 'lowres');
  form.set('tags', '水彩,淡色'); form.set('comment', '原说明'); form.set('requestKey', crypto.randomUUID());
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  const bytes = new Uint8Array([255, 216, 255, 224, 0, imageSeed++, 255, 217]);
  form.append('images', new File([bytes], '1.jpg'));
  form.append('images', new File([bytes.map((n, i) => i === 4 ? 9 : n)], '2.jpg'));
  const headers = new Headers({ origin: ORIGIN });
  if (who) headers.set('cookie', who.cookie);
  const response = await submit({ env, request: new Request(ORIGIN + '/api/submit', { method: 'POST', headers, body: form }) });
  assert.equal(response.status, 201);
  return response.json();
}
// 游客凭据走 Authorization 头
async function guest(post, body, uploadKey) {
  const response = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', { method: 'POST',
    headers: { authorization: 'Bearer ' + post.ownerToken, 'content-type': 'application/json',
      ...(uploadKey && { 'Idempotency-Key': uploadKey }) }, body: JSON.stringify({ id: post.id, ...body }) }) });
  return { status: response.status, body: await response.json() };
}
// 浏览器里本机凭据和登录 Cookie 会一起带上
async function both(who, post, body) {
  const response = await owner({ env, request: new Request(ORIGIN + '/api/community-owner', { method: 'POST', body: JSON.stringify({ id: post.id, ...body }),
    headers: { authorization: 'Bearer ' + post.ownerToken, cookie: who.cookie, origin: ORIGIN, 'content-type': 'application/json' } }) });
  return { status: response.status, body: await response.json() };
}
const mine = (who, post, body) => callHandler(owner, env, '/api/community-owner', { cookie: who.cookie, body: { id: post.id, ...body } });
const publicEntry = async id => (await (await communityGet({ env, request: new Request(ORIGIN + '/api/community') })).json()).entries.find(e => e.id === id);
const approve = async id => moveCommunityRecord(env, await findCommunityRecord(env, id), 'approved', { now: Date.now() });
const record = async id => (await findCommunityRecord(env, id)).record;
const mod = (route, { method = 'GET', body, query = '' } = {}) => (method === 'POST' ? modPost : modGet)({ env, params: { path: route.split('/') },
  request: new Request(ORIGIN + '/api/moderate/community/' + route + query, { method, body: body && JSON.stringify(body),
    headers: { authorization: 'Bearer ' + TOKEN, 'x-moderation-protocol': '2' } }) });
const pullAmendments = async () => (await mod('amendments')).json();
const writeAmendments = async results => (await mod('amendments', { method: 'POST', body: { results } })).json();
const v2 = (path, body) => (body ? v2Post : v2Get)({ env, params: { path: path.split('/') },
  request: new Request(ORIGIN + '/api/admin/v2/' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { authorization: 'Bearer admin-test', ...(body && { 'content-type': 'application/json' }) } }) });
const setMode = async mode => assert.equal((await v2('amendment-moderation', { mode })).status, 200);

// ---- 待审核：全部可改，含提示词 ----
const draftPost = await send(null);
const before = await record(draftPost.id);
const digestBefore = await moderationDigest(before);
let reply = await guest(draftPost, { action: 'draft' });
assert.equal(reply.status, 200);
assert.equal(reply.body.scope, 'full');
assert.equal(reply.body.canByline, false, '游客稿没有署名一栏');
assert.equal(reply.body.images.length, 2);
assert.deepEqual(reply.body.fields.tags, ['水彩', '淡色']);
reply = await guest(draftPost, { action: 'edit', fields: { title: '新标题', prompt: '1girl, smile, garden', negative: 'bad hands',
  tags: '花园, 午后', comment: '新说明', category: '场景氛围', coverIndex: 1 } });
assert.equal(reply.status, 200, JSON.stringify(reply.body));
assert.equal(reply.body.status, 'pending');
let saved = await record(draftPost.id);
assert.equal(saved.title, '新标题');
assert.equal(saved.prompt, '1girl, smile, garden');
assert.equal(saved.negative, 'bad hands');
assert.deepEqual(saved.tags, ['花园', '午后']);
assert.deepEqual(saved.category, ['场景氛围']);
assert.equal(saved.coverIndex, 1);
assert.equal(saved.amendment, undefined, '待审稿不另存修改');
assert.notEqual(await moderationDigest(saved), digestBefore, '内容摘要变了，机审会重审');
assert.equal((await guest(draftPost, { action: 'edit', fields: { prompt: '  ' } })).status, 400);
assert.match((await guest(draftPost, { action: 'edit', fields: { tags: 'a,b,c,d,e,f,g,h,i' } })).body.error, /最多 8 个/);
assert.equal((await guest(draftPost, { action: 'edit', fields: { images: [] } })).body.error, '这一项不能修改');
assert.equal((await guest(draftPost, { action: 'edit', fields: { category: '不存在' } })).status, 400);
const legacyAliasEdit = await guest(draftPost, { action: 'edit', fields: { category: '构图' } });
assert.equal(legacyAliasEdit.status, 200, '旧前端发来的旧分类别名应兼容映射到新分类');
assert.deepEqual((await record(draftPost.id)).category, ['构图动作']);
assert.equal((await guest(draftPost, { action: 'edit', fields: { anonymous: false } })).status, 403, '游客稿不能改署名');

// ---- 已公开：文字另存修改，广场不变；分类、封面立即生效 ----
const live = await send(null);
await approve(live.id);
assert.equal((await guest(live, { action: 'edit', fields: { prompt: 'changed' } })).body.error, '公开后不能修改提示词');
sent.length = 0;
reply = await guest(live, { action: 'edit', fields: { title: '原标题', tags: ['水彩', '淡色'], comment: '补一句说明', category: '画风', coverIndex: 1 } });
assert.equal(reply.status, 200, JSON.stringify(reply.body));
assert.deepEqual(reply.body.amendment, { state: 'pending', fields: ['comment'], stage: 'manual', appealedAt: 0 });
assert.equal(reply.body.comment, '原说明', '回执里的说明仍是公开版');
let entry = await publicEntry(live.id);
assert.equal(entry.comment, '原说明', '修改待审时广场显示原版');
assert.deepEqual(entry.category, ['画风'], '分类立即生效');
assert.equal(entry.coverIndex, 1, '封面立即生效');
assert.equal(entry.amendment, undefined, '公开列表不带修改');
assert.equal(sent.length, 1, '修改审关着：新修改推提醒');
assert.match(JSON.stringify(sent[0]), /community_amendment/);
reply = await guest(live, { action: 'draft' });
assert.equal(reply.body.scope, 'amend');
assert.equal(reply.body.fields.comment, '补一句说明', '编辑从修改接着改');
// 同样的修改再存一次：不换新修改
const firstId = (await record(live.id)).amendment.id;
assert.equal((await guest(live, { action: 'edit', fields: { comment: '补一句说明' } })).status, 200);
assert.equal((await record(live.id)).amendment.id, firstId);
// 改回原版 = 撤销修改
reply = await guest(live, { action: 'edit', fields: { comment: '原说明' } });
assert.equal(reply.body.amendment, null);
assert.equal((await record(live.id)).amendment, undefined);
// 放弃修改
const older = await guest(live, { action: 'edit', fields: { title: '' } });
assert.deepEqual((await record(live.id)).amendment.fields, { title: '画风分享' }, '标题留空按分类自动命名');
const newer = await guest(live, { action: 'edit', fields: { title: '晨光' } });
assert.deepEqual((await record(live.id)).amendment.fields, { title: '晨光' });
assert.equal((await guest(live, { action: 'discard' })).status, 409, '缺修改版本的旧确认不得放弃新稿');
assert.ok(older.body.amendmentId && newer.body.amendmentId && older.body.amendmentId !== newer.body.amendmentId);
const discard = ({ amendmentId, amendment }) => ({ action: 'discard', amendmentId, amendmentState: amendment.state });
assert.equal((await guest(live, discard(older.body))).status, 409);
assert.equal((await guest(live, { action: 'status' })).body.amendmentId, newer.body.amendmentId);
assert.equal((await guest(live, { action: 'draft' })).body.fields.title, '晨光');
assert.equal((await guest(live, discard(newer.body))).body.amendment, null);
assert.equal((await guest(live, discard(newer.body))).status, 409, '已处理的版本不能再放弃');
assert.equal((await record(live.id)).amendment, undefined);

// ---- 署名：只有投稿时登录、选署名的那个账号能改 ----
const signed = await send(alice);
await approve(signed.id);
reply = await mine(alice, signed, { action: 'draft' });
assert.equal(reply.body.canByline, true);
assert.equal(reply.body.fields.anonymous, false);
assert.equal((await guest(signed, { action: 'edit', fields: { anonymous: true } })).status, 403, '只有凭据、没登录不能改署名');
assert.equal((await both(alice, signed, { action: 'edit', fields: { anonymous: true } })).status, 200, '凭据和登录一起带时认登录会话');
let signedRecord = await record(signed.id);
assert.equal(signedRecord.anonymous, true);
assert.equal(signedRecord.accountByline, false);
assert.equal((await mine(alice, signed, { action: 'edit', fields: { anonymous: false } })).status, 200);
signedRecord = await record(signed.id);
assert.equal(signedRecord.anonymous, false);
assert.equal(signedRecord.accountByline, true);
const accountList = (await callHandler(listGet, env, '/api/account/submissions', { method: 'GET', cookie: alice.cookie })).body;
assert.ok(accountList.submissions.some(row => row.id === signed.id && row.amendment === null), '账号列表回执带修改摘要');

// ---- 修改审：关 → 不给机器；只给建议 → 只记结论 ----
await guest(live, { action: 'edit', fields: { comment: '加个联系方式 QQ 123' } });
let queue = await pullAmendments();
assert.equal(queue.mode, 'off');
assert.deepEqual(queue.items, []);
const amendmentId = (await record(live.id)).amendment.id;
reply = await writeAmendments([{ id: live.id, amendmentId, decision: 'approve' }]);
assert.equal(reply.results[0].status, 409, '关着不写结论');
await setMode('shadow');
assert.equal((await env.STRINGS_BUCKET.get(AMENDMENT_SETTINGS_KEY)) !== null, true);
queue = await pullAmendments();
assert.equal(queue.mode, 'shadow');
assert.deepEqual(queue.items, [{ id: live.id, amendmentId, title: '原标题', tags: ['水彩', '淡色'], comment: '加个联系方式 QQ 123' }],
  '只给机器看三段文字');
reply = await writeAmendments([{ id: live.id, amendmentId, decision: 'reject', code: 'ads', reasons: ['含联系方式'], model: 'gpt-6.2-sol' }]);
assert.equal(reply.results[0].ok, true);
assert.equal(reply.results[0].applied, '');
saved = await record(live.id);
assert.equal(saved.amendment.state, 'pending', '只给建议：不退回');
assert.equal(saved.amendment.moderation.decision, 'reject');
assert.deepEqual((await pullAmendments()).items, [], '出过结论的不再给');
assert.equal((await writeAmendments([{ id: live.id, amendmentId, decision: 'approve' }])).results[0].status, 409, '重复写回作废');
assert.equal((await writeAmendments([{ id: live.id, amendmentId: 'x', decision: 'reject' }])).results[0].status, 400, '退回要带代号');

// ---- 后台：列表、通过、退回 ----
let admin = await (await v2('amendments')).json();
assert.equal(admin.mode, 'shadow');
assert.equal(admin.items[0].id, live.id);
assert.equal(admin.items[0].amendment.moderation.decision, 'reject', '后台看得到机审建议');
assert.equal((await (await v2('overview')).json()).submissions.amendments, 1);
assert.equal((await v2('amendments/reject', { id: live.id, amendmentId, reason: '' })).status, 400, '退回修改要写理由');
assert.equal((await v2('amendments/approve', { id: live.id, amendmentId: 'stale' })).status, 409);
reply = await (await v2('amendments/reject', { id: live.id, amendmentId, reason: '说明里有联系方式' })).json();
assert.equal(reply.items.length, 0);
let receipt = (await guest(live, { action: 'status' })).body;
assert.deepEqual(receipt.amendment, { state: 'rejected', fields: ['comment'], reason: '说明里有联系方式', stage: 'manual', aiRejected: false, appealedAt: 0 });
assert.equal((await guest(live, { action: 'appeal' })).status, 409, '人工退回的修改不能申诉');
assert.equal((await guest(live, { action: 'edit', fields: { comment: '加个联系方式 QQ 123' } })).status, 409, '原样再提交被拦');
const categoryBefore = (await record(live.id)).category[0];
const otherCategory = categoryBefore === '构图动作' ? '场景氛围' : '构图动作';
assert.equal((await guest(live, { action: 'edit', fields: { category: otherCategory } })).status, 200, '未通过的修改挂着，也能只改分类');
saved = await record(live.id);
assert.equal(saved.category[0], otherCategory);
assert.equal(saved.amendment.state, 'rejected', '未通过的修改原样留着');
await guest(live, { action: 'edit', fields: { category: categoryBefore } });
await guest(live, { action: 'edit', fields: { comment: '换了一种画法' } });
const nextId = (await record(live.id)).amendment.id;
assert.equal((await v2('amendments/approve', { id: live.id, amendmentId: nextId })).status, 200);
saved = await record(live.id);
assert.equal(saved.comment, '换了一种画法');
assert.equal(saved.amendment, undefined);
assert.equal((await publicEntry(live.id)).comment, '换了一种画法', '通过后广场更新');

// ---- 自动处理：通过直接替换，退回给作者看理由，可以请求人工复审 ----
await setMode('enforce');
sent.length = 0;
const notices = 'community/notifications/latest.json';
await env.STRINGS_BUCKET.delete(notices);
await guest(live, { action: 'edit', fields: { title: '晨光版' } });
assert.equal((await guest(live, { action: 'status' })).body.amendment.stage, 'machine', '阶段口径同投稿：自动处理就显示等待机审');
assert.equal(sent.length, 1, '机审离线：照常推提醒');
assert.equal((await mod('heartbeat', { method: 'POST' })).status, 200);
await env.STRINGS_BUCKET.delete(notices);
await guest(live, { action: 'edit', fields: { title: '晨光版 2' } });
assert.equal((await guest(live, { action: 'status' })).body.amendment.stage, 'machine');
assert.equal(sent.length, 1, '自动处理且在线：先不推');
let item = (await pullAmendments()).items[0];
reply = await writeAmendments([{ ...item, decision: 'approve', model: 'gpt-6.2-sol' }]);
assert.equal(reply.results[0].applied, 'approve');
assert.equal((await publicEntry(live.id)).title, '晨光版 2', '自动通过后广场更新');

await guest(live, { action: 'edit', fields: { comment: '加群 123456' } });
item = (await pullAmendments()).items[0];
reply = await writeAmendments([{ ...item, decision: 'reject', code: 'ads' }]);
assert.equal(reply.results[0].applied, 'reject');
receipt = (await guest(live, { action: 'status' })).body;
assert.deepEqual(receipt.amendment, { state: 'rejected', fields: ['comment'], reason: AMENDMENT_REJECT_REASONS.ads, stage: 'ai', aiRejected: true, appealedAt: 0 });
assert.equal((await publicEntry(live.id)).comment, '换了一种画法', '退回后广场仍是原版');
sent.length = 0;
receipt = (await guest(live, { action: 'appeal' })).body;
assert.equal(receipt.amendment.state, 'pending');
assert.equal(receipt.amendment.stage, 'appeal');
assert.ok(receipt.amendment.appealedAt > 0);
assert.match(JSON.stringify(sent[0]), /community_amendment_appeal/, '申诉马上推');
assert.deepEqual((await pullAmendments()).items, [], '申诉过的修改机审不再看');
assert.equal((await guest(live, { action: 'appeal' })).status, 409);
assert.equal((await guest(live, { ...discard(receipt), amendmentState: 'rejected' })).status, 409, '申诉后已不是原退回状态');
admin = await (await v2('amendments')).json();
assert.ok(admin.items[0].amendment.appeal, '后台看得到申诉');

// 转人工：推提醒
assert.equal((await guest(live, discard(receipt))).status, 200);
await guest(live, { action: 'edit', fields: { comment: '看不准的说明' } });
sent.length = 0;
await env.STRINGS_BUCKET.delete(notices);
item = (await pullAmendments()).items[0];
reply = await writeAmendments([{ ...item, decision: 'hold', reasons: ['机审没有给出结论'] }]);
assert.equal(reply.results[0].applied, '');
assert.match(JSON.stringify(sent[0]), /community_amendment_hold/);
assert.equal((await guest(live, { action: 'status' })).body.amendment.stage, 'manual');

// 撤回：修改随之作废
assert.equal((await guest(live, { action: 'withdraw' })).body.status, 'withdrawn');
assert.equal((await guest(live, { action: 'edit', fields: { comment: 'x' } })).status, 409);
assert.deepEqual((await pullAmendments()).items, []);

// 逐图编辑和重审使用真实处理器。新稿、待审修改与线上原稿互不覆盖。
const work = await send(null);
const draft = async () => (await guest(work, { action: 'draft' })).body;
const revision = data => ({ action: 'edit', fields: {}, coverIndex: data.editCover, artworks: data.artworks, editVersion: data.editVersion });
let change = revision(await draft());
change.artworks[1].prompt = 'second prompt';
change.artworks[1].negative = 'second negative';
change.artworks[1].characterPrompts = [{ label: 'char1', prompt: 'second role', negative: 'role uc' }];
change.artworks[1].model = 'SDXL';
assert.equal((await guest(work, change)).body.status, 'pending');
assert.equal((await record(work.id)).images[1].modelBy, 'author');
assert.equal((await guest(work, change)).status, 200, '响应丢失可以重试');
assert.equal((await guest(work, { ...change, fields: { comment: '过期的保存' } })).status, 409);
await moveCommunityRecord(env, await findCommunityRecord(env, work.id), 'rejected', { fields: { publicReason: '核对图文' } });
const refusal = await draft();
assert.equal(refusal.reason, '核对图文');
change = revision(refusal);
assert.equal((await guest(work, change)).status, 400);
change.artworks[0].prompt = 'corrected prompt';
assert.equal((await guest(work, change)).body.status, 'pending');
assert.equal((await record(work.id)).publicReason, '');
await approve(work.id);
const originalPublic = await publicEntry(work.id);
assert.equal(originalPublic.prompt, 'corrected prompt');
change = revision(await draft());
change.artworks[1].prompt = 'second prompt v2';
change.fields.title = '新版';
reply = await guest(work, change);
assert.equal(reply.body.amendment.stage, 'manual');
assert.deepEqual(await publicEntry(work.id), originalPublic);
assert.equal((await draft()).artworks[1].prompt, 'second prompt v2');
assert.equal((await pullAmendments()).items.length, 0);
const proposal = (await (await v2('amendments')).json()).items.find(row => row.id === work.id);
assert.ok(proposal.amendment.artwork.images[1].file);
const decision = { id: work.id, amendmentId: proposal.amendment.id };
assert.equal((await writeAmendments([{ ...decision, decision: 'approve' }])).results[0].status, 409);
assert.equal((await v2('amendments/approve', decision)).status, 409);
assert.equal((await v2('amendments/reject', { ...decision, reason: '补充说明' })).status, 200);
assert.deepEqual(await publicEntry(work.id), originalPublic);
change = revision(await draft());
change.fields.comment = '已补充';
assert.equal((await guest(work, change)).body.amendment.state, 'pending');
assert.equal((await v2('amendments/approve', { ...decision, artworkReviewed: true })).status, 409);
async function publishArtwork() {
  const amendmentId = (await record(work.id)).amendment.id;
  assert.equal((await v2('amendments/approve', { id: work.id, amendmentId, artworkReviewed: true })).status, 200);
}
await publishArtwork();
const newPublic = await publicEntry(work.id);
assert.equal(newPublic.images[1].rawTag, 'second prompt v2');
assert.equal(newPublic.images[1].promptEdited, true);
assert.equal(newPublic.images[1].characterPrompts[0].negative, 'role uc');
assert.equal(newPublic.firstPublishedAt, originalPublic.firstPublishedAt);
change = revision(await draft());
change.artworks.reverse();
change.coverIndex = 1;
assert.equal((await guest(work, change)).body.amendment, null, '排序和封面无需审核');
assert.equal((await publicEntry(work.id)).prompt, 'second prompt v2');
change = revision(await draft());
change.artworks[0].index = 1;
assert.equal((await guest(work, change)).status, 409, '不可重复引用序号');
async function uploadEdits(...versions) {
  const key = crypto.randomUUID();
  const uploadHeaders = { 'Idempotency-Key': key, 'X-Upload-Mode': 'edit' };
  const files = versions.map(version => new Uint8Array([255,216,255,224,0,8,74,70,73,70,0,version,255,217]));
  const images = await Promise.all(files.map(bytes => {
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    return describeUpload(blob, blob);
  }));
  const target = ORIGIN + '/api/submit-upload';
  assert.equal((await startUpload({ env, request: new Request(target, { method: 'POST',
    headers: { ...uploadHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ images }) }) })).status, 200);
  for (const [i, bytes] of files.entries()) for (const kind of ['preview', 'original']) {
    const uploaded = await putUpload({ env, request: new Request(target, { method: 'PUT', body: bytes,
      headers: { ...uploadHeaders, 'content-length': String(bytes.length), 'X-Upload-Part': i + '.' + kind } }) });
    assert.equal(uploaded.status, 200, await uploaded.text());
  }
  return { key, rows: images.map(parts => ({ index: null, hash: parts.original.sha256, previewHash: parts.preview.sha256,
    prompt: 'replaced', negative: '', characterPrompts: [], model: '', params: { verified: true, via: 'text', source: 'PNG' } })) };
}
const { key: uploadKey, rows: replacedRows } = await uploadEdits(1);
change = revision(await draft());
change.artworks = replacedRows;
change.coverIndex = 0;
assert.equal((await guest(work, change, uploadKey)).status, 400, '换图需要授权');
change.consent = true;
assert.equal((await guest(work, change, crypto.randomUUID())).status, 409);
assert.equal((await guest(work, change, uploadKey)).body.amendment.stage, 'manual');
const replacement = (await record(work.id)).amendment;
assert.equal(replacement.allReplaced, true);
assert.equal(replacement.artwork.images[0].params, undefined);
assert.ok(replacement.artwork.images[0].origKey.startsWith('community/img/' + work.id + '/'));
assert.ok(await env.STRINGS_BUCKET.head(replacement.artwork.images[0].origKey));
assert.equal((await publicEntry(work.id)).images.length, 2);
await setMode('enforce');
await writeModerationSettings(env.STRINGS_BUCKET, 'enforce');
const findReview = async () => (await (await mod('')).json()).items.find(item => item.id === work.id);
assert.equal(await findReview(), undefined, '全换图不进入自动审核');
await publishArtwork();
assert.equal((await publicEntry(work.id)).images.length, 1);
assert.equal((await publicEntry(work.id)).prompt, 'replaced');

change = revision(await draft());
change.artworks[0].prompt = 'revised prompt';
assert.equal((await guest(work, change)).body.amendment.stage, 'machine');
let pendingRevision = await findReview();
assert.equal(pendingRevision.images[0].rawTag, 'revised prompt');
assert.equal((await publicEntry(work.id)).prompt, 'replaced');
const writeImageReview = async (candidate, images) => (await (await mod('', { method: 'POST', body: {
  results: [{ ...candidate, decision: 'approve', images }],
} })).json()).results[0];
const reviewedImages = [{ index: 0, outcome: 'approve', consistent: 'yes' }];
assert.equal((await writeImageReview({ ...pendingRevision, digest: 'old' }, reviewedImages)).status, 409);
assert.equal((await writeImageReview(pendingRevision, [])).applied, '', '缺逐图结论转人工');
assert.equal((await publicEntry(work.id)).prompt, 'replaced');
change = revision(await draft());
change.artworks[0].prompt = 'second revision';
await guest(work, change);
assert.equal((await writeImageReview(pendingRevision, reviewedImages)).status, 409);
pendingRevision = await findReview();
assert.equal((await writeImageReview(pendingRevision, reviewedImages)).applied, 'approve');
assert.equal((await publicEntry(work.id)).prompt, 'second revision');
assert.equal((await publicEntry(work.id)).firstPublishedAt, originalPublic.firstPublishedAt);

// 单图稿换图：先由机审看图，通过才替换，有疑问留给人工；换成多张新图仍直接交人工。
async function swapImages(...versions) {
  const { key, rows } = await uploadEdits(...versions);
  const next = revision(await draft());
  Object.assign(next, { artworks: rows, coverIndex: 0, consent: true });
  return (await guest(work, next, key)).body.amendment;
}
const beforeSwap = await publicEntry(work.id);
assert.equal((await swapImages(2)).stage, 'machine');
assert.equal((await record(work.id)).amendment.allReplaced, false);
assert.deepEqual(await publicEntry(work.id), beforeSwap, '机审前仍展示原版');
pendingRevision = await findReview();
assert.equal(pendingRevision.images.length, 1);
const swapHold = { ...pendingRevision, decision: 'hold', reasons: ['请人工核对'] };
const held = (await (await mod('', { method: 'POST', body: { results: [{ ...swapHold, images: [{ index: 0, outcome: 'hold' }] }] } })).json()).results[0];
assert.equal(held.applied, '');
assert.equal((await record(work.id)).amendment.moderation.decision, 'hold');
assert.deepEqual(await publicEntry(work.id), beforeSwap, '有疑问时不替换');
assert.equal(await findReview(), undefined, '转人工后不再重复机审');
assert.equal((await swapImages(3)).stage, 'machine');
pendingRevision = await findReview();
assert.equal((await writeImageReview(pendingRevision, reviewedImages)).applied, 'approve');
const swapped = await publicEntry(work.id);
assert.notEqual(swapped.images[0].file, beforeSwap.images[0].file);
assert.equal(swapped.firstPublishedAt, originalPublic.firstPublishedAt);
assert.equal((await swapImages(4, 5)).stage, 'manual');
assert.equal((await record(work.id)).amendment.allReplaced, true);
assert.equal(await findReview(), undefined, '单图换成多张新图不进入自动审核');

globalThis.fetch = fetchBefore;
restoreClock();
console.log('community owner edits and amendment review: PASS');

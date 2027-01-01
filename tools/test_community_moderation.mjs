import assert from 'node:assert/strict';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { seedRecord, storeEnv } from './store-test-env.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { ownerRejectionReason } from '../functions/_community-owner.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestGet as modGet, onRequestPost as modPost } from '../functions/api/moderate/community/[[path]].js';
import { notifyCommunitySubmission } from '../functions/_community-notify.js';
import { findCommunityRecord, moveCommunityRecord, writeCommunityRecord, LIMITS, normImageParams, publicImageParams, toEntry, applyCommunityEdits } from '../functions/_lib.js';
import { mergeAmendment } from '../functions/_community-amendment.js';
import { reviewVersion } from '../functions/_admin-community.js';
import { ownerReceipt } from '../functions/_community-owner.js';
import { compactActivity, returnEntries } from '../functions/_community-hub.js';
import { readStyleReview } from '../functions/_community-style-review.js';
import { styleTokens, styleDigest, checkOriginalStyle } from '../functions/_style-original.js';
import { listFilters, listSubmissions } from '../functions/_admin-v2.js';
import {
  MODERATION_HEARTBEAT_KEY, MODERATION_REJECT_REASONS, MODERATION_SETTINGS_KEY,
  relayFailedHold, countRelayFailedHolds, requestModerationRerun, moderationDigest, normalizeModeration,
} from '../functions/_community-moderation.js';

// 共创机审：审核口令、拉稿、取图、写回结论（三档开关）、降档、通知分支、投稿限频。

const origin = 'https://hub.test';
const TOKEN = 'm'.repeat(43);
const fetchBefore = globalThis.fetch;
const sent = [];
globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ ok: true }); };

function makeEnv(extra = {}) {
  return { STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: origin, ADMIN_TOKEN: 'admin-test',
    COMMUNITY_MODERATOR_TOKEN: TOKEN, FEEDBACK_RELAY_URL: 'https://relay.invalid', FEEDBACK_RELAY_SECRET: 'fixture', ...storeEnv(), ...extra };
}
let env = makeEnv();
const jpg = new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217]);
let fixtureImage = 0;

function request(path, { method = 'GET', body, token, headers = {} } = {}) {
  return new Request(origin + path, { method, body: body && JSON.stringify(body),
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers } });
}
const params = path => ({ path: path ? path.split('/') : [] });
const mod = (route = '', opts = {}) => (opts.method === 'POST' ? modPost : modGet)({ env, params: params(route),
  request: request('/api/moderate/community' + (route ? '/' + route : '') + (opts.query || ''), {
    token: TOKEN, ...opts, headers: { ...(opts.legacy ? {} : { 'x-moderation-protocol': '2' }), ...opts.headers },
  }) });
const admin = (route, body) => (body ? adminPost : adminGet)({ env, params: params(route),
  request: request('/api/admin/community/' + route, { method: body ? 'POST' : 'GET', body, token: env.ADMIN_TOKEN }) });
const adminList = status => adminGet({ env, params: {}, request: request('/api/admin/community?status=' + status, { token: env.ADMIN_TOKEN }) });
const setMode = async mode => assert.equal((await admin('moderation', { mode })).status, 200);

async function post(changes = {}, ip = '203.0.113.9', { image, original = false } = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ requestKey: crypto.randomUUID(), consent: '1', prompt: '1girl, smile', ...changes })) f.set(k, v);
  const bytes = image || Uint8Array.from(jpg);
  if (!image) bytes[4] = fixtureImage++;
  f.append('images', new File([bytes], '1.jpg'));
  if (original) f.append('originals', new File([bytes], '1.jpg'));
  return submit({ env, request: new Request(origin + '/api/submit', { method: 'POST', body: f, headers: { 'cf-connecting-ip': ip } }) });
}
const newPost = async (changes, options) => (await (await post(changes, undefined, options)).json());
const ownerCall = (posted, body) => owner({ env, request: new Request(origin + '/api/community-owner', { method: 'POST',
  body: JSON.stringify({ id: posted.id, ...body }), headers: { authorization: 'Bearer ' + posted.ownerToken, 'content-type': 'application/json' } }) });
const verdict = (item, decision, extra = {}) => ({ id: item.id, revision: item.revision, digest: item.digest, decision, reasons: ['图 1：测试'],
  images: [{ index: 0, outcome: decision, safety: 0, gore: 0, consistent: 'yes', judged: 5, signature: 'none', wdExplicit: 0.01 }],
  model: 'gemini-test', policy: 'v-test', ...extra });
// 作者在「我的投稿」里看到的审核阶段
const stageOf = async posted => (await (await ownerCall(posted, { action: 'status' })).json()).stage;
const pull = async () => (await (await mod('', { headers: { 'x-moderation-runner': 'test', 'x-moderation-model': 'gemini-test' } })).json());
const write = async (results, options = {}) => (await mod('', { method: 'POST', body: { results }, ...options })).json();

// ---- 逐图写回的模型和渠道、签名原图换串 ----
{
  const kept = normalizeModeration({ decision: 'hold', images: [{ index: 0, outcome: 'hold', signature: 'swapped', flags: ['prompt_swapped'],
    model: 'gpt-6.2-sol', channel: '备用渠道 2' }] }, { digest: 'd', mode: 'shadow', now: 1 });
  assert.equal(kept.images[0].signature, 'swapped');
  assert.equal(kept.images[0].model, 'gpt-6.2-sol', '对账要分得清哪条渠道判的');
  assert.equal(kept.images[0].channel, '备用渠道 2');
  assert.equal(normalizeModeration({ images: [{ signature: 'forged' }] }, { digest: 'd', mode: 'shadow' }).images[0].signature, '');
}

// ---- 口令 ----
assert.equal((await modGet({ env: makeEnv({ COMMUNITY_MODERATOR_TOKEN: '' }), params: params(''), request: request('/api/moderate/community', { token: TOKEN }) })).status, 503, '没配口令时关闭');
assert.equal((await modGet({ env, params: params(''), request: request('/api/moderate/community', { token: 'x'.repeat(43) }) })).status, 401);
assert.equal((await modGet({ env, params: params(''), request: request('/api/moderate/community', { token: env.ADMIN_TOKEN }) })).status, 401, '管理口令不能当审核口令用');
const heartbeatRequest = await mod('heartbeat', { method: 'POST', headers: {
  'x-moderation-protocol': '2', 'x-moderation-runner': 'test', 'x-moderation-model': 'gemini-test',
} });
assert.equal(heartbeatRequest.status, 200, '独立心跳不经过取稿');
assert.deepEqual(await heartbeatRequest.json(), { ok: true, protocol: 2, mode: 'off' });
assert.equal((await mod('heartbeat', { method: 'POST', token: '' })).status, 401);
assert.equal((await mod('heartbeat', { method: 'POST', legacy: true })).status, 409);

// ---- 默认关：不给稿件，但记心跳 ----
const first = await newPost({ title: '', category: '整图分享' });
let data = await pull();
assert.equal(data.mode, 'off');
assert.deepEqual(data.items, []);
assert.ok(await env.STRINGS_BUCKET.get(MODERATION_HEARTBEAT_KEY), '关着时也记心跳');
const status = await (await admin('moderation')).json();
assert.equal(status.moderation.mode, 'off');
assert.equal(status.moderation.online, true);
assert.equal(status.moderation.heartbeat.model, 'gemini-test');
assert.equal((await admin('moderation', { mode: 'auto' })).status, 400);

// ---- 只给建议：写结论、不动状态 ----
assert.equal(await stageOf(first), 'manual', '机审关着：等待人工审核');
await setMode('shadow');
assert.equal(await stageOf(first), 'manual', '只给建议时作者看到的是人工审核');
data = await pull();
assert.equal(data.items.length, 1);
let item = data.items[0];
assert.equal(item.id, first.id);
assert.equal(item.images[0].key, `community/img/${first.id}/1.jpg`);
assert.equal(item.submitter, '');
assert.ok(!('ownerDigest' in item) && !('userId' in item));
const asset = await mod('asset', { query: '?key=' + encodeURIComponent(item.images[0].key) });
assert.equal(asset.status, 200);
assert.deepEqual(new Uint8Array(await asset.arrayBuffer()), jpg);
assert.equal((await mod('asset', { query: '?key=' + encodeURIComponent('community/img/' + crypto.randomUUID() + '/1.jpg') })).status, 404);
let reply = await write([verdict(item, 'approve', { suggestedCategory: '构图' })]);
assert.equal(reply.results[0].ok, true);
assert.equal(reply.results[0].applied, '');
let found = await findCommunityRecord(env, first.id);
assert.equal(found.status, 'pending');
assert.equal(found.record.moderation.decision, 'approve');
assert.equal(found.record.moderation.suggestedCategory, '构图动作', '机审返回旧分类名也自动映射到新五分类');
assert.equal(found.record.moderation.mode, 'shadow');
assert.equal((await pull()).items.length, 0, '同一内容不重复送审');
assert.equal(await stageOf(first), 'manual', '只给建议的结论不算机审处理');
const listed = await (await adminList('pending')).json();
assert.equal(listed.items[0].moderation.decision, 'approve', '管理端看得到机审结论');

// 结论里的退回代号不认识 → 降成转人工
reply = await write([{ ...verdict({ ...item, revision: found.revision }, 'reject'), rejectCode: 'whatever' }]);
assert.equal((await findCommunityRecord(env, first.id)).record.moderation.decision, 'hold');

// 稿件变了，旧 revision 的结论作废
found = await findCommunityRecord(env, first.id);
reply = await write([verdict({ id: first.id, revision: found.revision - 1 }, 'approve')]);
assert.equal(reply.results[0].status, 409);

// 改了提示词 → 摘要变化 → 重新送审
assert.equal((await admin('update', { id: first.id, status: 'pending', edits: { prompt: '1girl, smile, hat' } })).status, 200);
data = await pull();
assert.equal(data.items[0].id, first.id);
assert.equal(data.items[0].previous.decision, 'hold');

// 中转站断线没审成、转人工的稿：安排重新机审后重新送审，新结论写回后不再带重审标记
const offline = await newPost({ title: '断线稿' });
const relayHold = (target, flags, reason) => verdict(target, 'hold', { reasons: [`图 1：${reason}`],
  images: [{ index: 0, outcome: 'hold', flags, reason }] });
const pullOne = async postId => (await pull()).items.find(entry => entry.id === postId);
reply = await write([relayHold(await pullOne(offline.id), ['offline'], '调用中转站失败')]);
assert.equal(reply.results[0].ok, true);
assert.equal(await pullOne(offline.id), undefined, '写回转人工后不再送审');
found = await findCommunityRecord(env, offline.id);
assert.equal(relayFailedHold(found.record), true);
const withImage = (flags, reason) => ({ ...found.record, moderation: { ...found.record.moderation, images: [{ flags, reason }] } });
assert.equal(relayFailedHold(withImage(['failed'], '调用中转站失败')), true, '旧版服务器的结论也认');
for (const [flags, reason] of [[['refused'], '模型拒答或输出不合规'], [['daily_cap'], '当日额度用完，没有调用模型'], [['failed'], '读不到图片']]) {
  assert.equal(relayFailedHold(withImage(flags, reason)), false, reason);
}
assert.equal(relayFailedHold({ ...found.record, withdrawnAt: 1 }), false);
assert.equal(await countRelayFailedHolds(env), 1);
assert.deepEqual(await requestModerationRerun(env, 1234), [offline.id]);
assert.deepEqual(await requestModerationRerun(env), [], '已安排的不重复安排');
assert.equal(await countRelayFailedHolds(env), 0);
assert.equal((await findCommunityRecord(env, offline.id)).record.moderation.rerunAt, 1234);
const again = await pullOne(offline.id);
assert.ok(again, '安排后重新送审');
reply = await write([verdict(again, 'approve')]);
assert.equal(reply.results[0].ok, true);
found = await findCommunityRecord(env, offline.id);
assert.equal(found.record.moderation.decision, 'approve');
assert.ok(!('rerunAt' in found.record.moderation), '新结论写回后不再带重审标记');
assert.equal(await pullOne(offline.id), undefined);

// ---- 自动处理 ----
await setMode('enforce');
item = data.items[0];
sent.length = 0;
reply = await write([verdict(item, 'approve', { suggestedCategory: '构图动作' })]);
assert.equal(reply.results[0].applied, 'approve');
found = await findCommunityRecord(env, first.id);
assert.equal(found.status, 'approved');
assert.deepEqual(found.record.category, ['构图动作'], '默认分类换成建议分类');
assert.equal(found.record.title, '构图动作分享', '默认标题跟着换');
assert.equal(found.record.moderation.categoryFrom, '整图分享');
assert.equal(found.record.moderation.applied, 'approve');
assert.equal(await stageOf(first), 'ai', '机审直接公开');
assert.equal(sent.length, 0, '自动通过不推通知');
const auto = await (await adminList('approved')).json();
assert.equal(auto.items[0].moderation.applied, 'approve');

// 投稿人选了具体分类的照旧
const chosen = await newPost({ category: '场景氛围', title: '雨夜' });
assert.equal(await stageOf(chosen), 'machine', '自动处理开着、还没出结论：等待机审');
item = (await pull()).items.find(row => row.id === chosen.id);
await write([verdict(item, 'approve', { suggestedCategory: '服装穿搭' })]);
found = await findCommunityRecord(env, chosen.id);
assert.deepEqual(found.record.category, ['场景氛围']);
assert.equal(found.record.title, '雨夜');

// 自动退回：理由只从固定文案里取
const bad = await newPost();
item = (await pull()).items.find(row => row.id === bad.id);
reply = await write([{ ...verdict(item, 'reject'), rejectCode: 'mismatch', reasons: ['图 1：图文不符，矛盾 tag 9 个'] }]);
assert.equal(reply.results[0].applied, 'reject');
found = await findCommunityRecord(env, bad.id);
assert.equal(found.status, 'rejected');
assert.equal(found.record.publicReason, MODERATION_REJECT_REASONS.mismatch);
assert.match(found.record.adminNote, /^机审退回：/);
const receipt = await (await ownerCall(bad, { action: 'status' })).json();
assert.equal(receipt.stage, 'ai', '作者看得出是机审退回的');
assert.equal(receipt.reason, MODERATION_REJECT_REASONS.mismatch, '作者看到固定的退回理由');
assert.match(receipt.reason, /原稿.*重新提交/);
assert.equal(ownerRejectionReason({ ...found.record, publicReason: '旧版自动提示' }), receipt.reason);
assert.equal(ownerRejectionReason({ ...found.record, rejectedAt: found.record.moderation.checkedAt + 1,
  publicReason: '人工补充说明' }), '人工补充说明');
assert.doesNotMatch(JSON.stringify(receipt), /moderation|机审|矛盾/, '作者回执不带机审细节');
assert.equal(receipt.aiRejected, true, '作者能看出是 AI 审核退回的');
assert.equal(receipt.appealedAt, 0);

// AI 退回的稿：作者可以请求一次人工复审，回到待审最前，机审不再碰
const appealWaits = [];
const appealCall = body => owner({ env, waitUntil: promise => appealWaits.push(promise),
  request: new Request(origin + '/api/community-owner', { method: 'POST', body: JSON.stringify({ id: bad.id, ...body }),
    headers: { authorization: 'Bearer ' + bad.ownerToken, 'content-type': 'application/json' } }) });
sent.length = 0;
await env.STRINGS_BUCKET.put('community/notifications/latest.json', JSON.stringify({ until: Date.now() + 60_000, status: 'sent' }));
let appealReply = await appealCall({ action: 'appeal' });
const appealed = await appealReply.json();
assert.equal(appealReply.status, 200, JSON.stringify(appealed));
await Promise.all(appealWaits);
assert.equal(appealed.status, 'pending');
assert.equal(appealed.aiRejected, false);
assert.ok(appealed.appealedAt > 0);
assert.equal(sent.length, 1, '刚推过别的提醒也照样推申诉');
assert.match(JSON.stringify(sent[0]), /community_appeal/, '提醒维护者有作者请求人工复审');
found = await findCommunityRecord(env, bad.id);
assert.equal(found.status, 'pending');
assert.equal(found.record.moderation.decision, 'hold', '算转人工，待审列表排最前');
assert.equal(found.record.moderation.rejectCode, '');
assert.equal(found.record.moderation.reasons[0], '作者请求人工复审');
assert.deepEqual(found.record.appeal, { at: appealed.appealedAt, rejectCode: 'mismatch', publicReason: MODERATION_REJECT_REASONS.mismatch });
assert.equal((await pull()).items.some(row => row.id === bad.id), false, '机审不再取申诉过的稿');
assert.equal(relayFailedHold(found.record), false);
assert.equal((await ownerCall(bad, { action: 'appeal' })).status, 409, '待审中不能再请求');
assert.equal((await ownerCall(bad, { action: 'edit', comment: '补充说明' })).status, 200);
assert.equal((await pull()).items.some(row => row.id === bad.id), false, '改了说明也不再机审');
assert.equal(await stageOf(bad), 'appeal', '改了说明仍是人工复审中');
const appealedItem = (await (await adminList('pending')).json()).items.find(row => row.id === bad.id);
assert.equal(appealedItem.appeal.rejectCode, 'mismatch', '后台看得到机审原结论');
assert.equal(appealedItem.moderation.decision, 'hold');
// 万一服务器手里还有旧结论：写回只能转人工
found = await findCommunityRecord(env, bad.id);
reply = await write([{ id: bad.id, revision: found.revision, digest: await moderationDigest(found.record), decision: 'approve', reasons: [] }]);
assert.equal((await findCommunityRecord(env, bad.id)).status, 'pending', '申诉过的稿机审不能直接通过');
assert.equal((await findCommunityRecord(env, bad.id)).record.moderation.decision, 'hold');
// 维护者人工复审后退回：作者看到人工理由，不能再请求
assert.equal((await admin('reject', { id: bad.id, publicReason: '人工复审：参数和图对不上' })).status, 200);
const final = await (await ownerCall(bad, { action: 'status' })).json();
assert.equal(final.status, 'rejected');
assert.equal(final.aiRejected, false);
assert.ok(final.appealedAt > 0);
assert.equal(final.reason, '人工复审：参数和图对不上');
assert.equal(final.stage, 'appeal', '人工复审后退回');
assert.equal((await (await ownerCall(bad, { action: 'appeal' })).json()).error, '这篇已经请求过人工复审');
// 人工退回的普通稿不能请求
const manual = await newPost();
assert.equal((await admin('reject', { id: manual.id, publicReason: '请补原图' })).status, 200);
const manualReceipt = await (await ownerCall(manual, { action: 'status' })).json();
assert.equal(manualReceipt.aiRejected, false);
assert.equal(manualReceipt.stage, 'manual');
appealReply = await ownerCall(manual, { action: 'appeal' });
assert.equal(appealReply.status, 409);
assert.equal((await appealReply.json()).error, '只有 AI 审核退回的投稿可以请求人工复审');
// AI 自动通过的稿，维护者后来退回：作者看到人工理由，不能请求复审，广场撤下
const passed = await newPost();
item = (await pull()).items.find(row => row.id === passed.id);
await write([verdict(item, 'approve')]);
assert.equal((await findCommunityRecord(env, passed.id)).status, 'approved');
assert.equal((await admin('reject', { id: passed.id, publicReason: '图和提示词对不上' })).status, 200);
const pulledBack = await (await ownerCall(passed, { action: 'status' })).json();
assert.equal(pulledBack.status, 'rejected');
assert.equal(pulledBack.stage, 'manual', '算人工退回');
assert.equal(pulledBack.reason, '图和提示词对不上');
assert.equal(pulledBack.aiRejected, false);
assert.equal((await findCommunityRecord(env, passed.id)).record.wasPublished, true);
// AI 退回、维护者改判公开后又退回：也算人工退回，不给请求复审
const flipped = await newPost();
item = (await pull()).items.find(row => row.id === flipped.id);
await write([{ ...verdict(item, 'reject'), rejectCode: 'scale' }]);
assert.equal((await admin('publish', { id: flipped.id, expectedReviewVersion: reviewVersion(await findCommunityRecord(env, flipped.id)) })).status, 200);
await new Promise(resolve => setTimeout(resolve, 2));
assert.equal((await admin('reject', { id: flipped.id, publicReason: '请补原图' })).status, 200);
const flippedReceipt = await (await ownerCall(flipped, { action: 'status' })).json();
assert.equal(flippedReceipt.stage, 'manual');
assert.equal(flippedReceipt.aiRejected, false, '不再显示成 AI 退回');
assert.equal((await ownerCall(flipped, { action: 'appeal' })).status, 409);
// 撤回过的 AI 退回稿不能请求
const gone = await newPost();
item = (await pull()).items.find(row => row.id === gone.id);
await write([{ ...verdict(item, 'reject'), rejectCode: 'scale' }]);
assert.equal((await ownerCall(gone, { action: 'withdraw' })).status, 200);
assert.equal((await ownerCall(gone, { action: 'appeal' })).status, 409);
await env.STRINGS_BUCKET.delete('community/notifications/latest.json');

// 转人工：留在待审，推「需要人工」通知
const held = await newPost();
item = (await pull()).items.find(row => row.id === held.id);
sent.length = 0;
reply = await write([{ ...verdict(item, 'hold'), images: [{ index: 0, outcome: 'hold', flags: ['injection'], reason: '注入' }] }]);
assert.equal(reply.results[0].applied, '');
assert.equal((await findCommunityRecord(env, held.id)).status, 'pending');
assert.equal(await stageOf(held), 'held', '机审转人工');
assert.equal(sent.length, 1);
assert.match(JSON.stringify(sent[0]), /community_moderation_hold/);

// 公开过又回到待审的稿（2026-12-06 前作者改说明会这样，库里还留着）：机审只能转人工，不能退回。
// 现在作者改公开稿另存修改，见 test_community_amendment.mjs。
const edited = await newPost();
item = (await pull()).items.find(row => row.id === edited.id);
await write([verdict(item, 'approve')]);
assert.equal((await findCommunityRecord(env, edited.id)).status, 'approved');
sent.length = 0;
await moveCommunityRecord(env, await findCommunityRecord(env, edited.id), 'pending', { fields: { comment: '补一句说明' }, rebuild: false });
assert.equal(await stageOf(edited), 'machine', '回到待审后等机审重看');
item = (await pull()).items.find(row => row.id === edited.id);
assert.ok(item, '回到待审后重新送审');
reply = await write([{ ...verdict(item, 'reject'), rejectCode: 'mismatch' }]);
found = await findCommunityRecord(env, edited.id);
assert.equal(found.status, 'pending');
assert.equal(found.record.moderation.decision, 'hold');
assert.equal(await stageOf(edited), 'held');

// 作者撤回后写回 → 409
const withdrawn = await newPost();
item = (await pull()).items.find(row => row.id === withdrawn.id);
assert.equal((await ownerCall(withdrawn, { action: 'withdraw' })).status, 200);
reply = await write([verdict(item, 'approve')]);
assert.equal(reply.results[0].status, 409);
assert.equal((await mod('asset', { query: '?key=' + encodeURIComponent(item.images[0].key) })).status, 404, '离开待审后读不到图');

// ---- 通知分支 ----
sent.length = 0;
await notifyCommunitySubmission(env, { id: 'x' });
assert.equal(sent.length, 0, '自动处理且服务器在线：投稿时不推');
assert.equal((await mod('heartbeat', { method: 'POST', headers: { 'x-moderation-available': '0' } })).status, 200);
await pull();
assert.equal((await (await admin('moderation')).json()).moderation.heartbeat.available, false, '取稿不覆盖独立心跳的可用状态');
await env.STRINGS_BUCKET.delete('community/notifications/latest.json');
await notifyCommunitySubmission(env, { id: 'provider-unavailable' });
assert.equal(sent.length, 1, '机器在线但看图服务暂不可用时先推通知');
sent.length = 0;
assert.equal((await mod('heartbeat', { method: 'POST', headers: { 'x-moderation-available': '0', 'x-moderation-blocked': '1' } })).status, 200);
assert.equal((await (await admin('moderation')).json()).moderation.heartbeat.blocked, true, '后台看得到自检停审');
await env.STRINGS_BUCKET.delete('community/notifications/latest.json');
await notifyCommunitySubmission(env, { id: 'canary-paused' });
assert.equal(sent.length, 1, '自检停审时新投稿照常推');
sent.length = 0;
assert.equal((await mod('heartbeat', { method: 'POST' })).status, 200);
assert.equal((await (await admin('moderation')).json()).moderation.heartbeat.blocked, false);
await env.STRINGS_BUCKET.delete('community/notifications/latest.json');
await notifyCommunitySubmission(env, { id: 'appealed-edit', appeal: { at: 1 } });
assert.equal(sent.length, 1, '请求过复审的稿机审不再看，改说明后照常推');
sent.length = 0;
await env.STRINGS_BUCKET.put(MODERATION_HEARTBEAT_KEY, JSON.stringify({ at: Date.now() - 11 * 60 * 1000 }));
await env.STRINGS_BUCKET.delete('community/notifications/latest.json');
await notifyCommunitySubmission(env, { id: 'y' });
assert.equal(sent.length, 1, '服务器离线超过 10 分钟：照旧马上推');

// ---- 服务器自检不过：只能降到只给建议 ----
sent.length = 0;
reply = await (await mod('downgrade', { method: 'POST', body: { reason: '每日自检 3/10 条和基准不一致' } })).json();
assert.equal(reply.mode, 'shadow');
assert.equal(sent.length, 1);
const after = (await (await admin('moderation')).json()).moderation;
assert.equal(after.mode, 'shadow');
assert.equal(after.by, 'runner');
assert.equal((await (await mod('downgrade', { method: 'POST', body: {} })).json()).changed, false, '已经不是自动处理时不动');

// ---- 请求人工复审时待审已满：先报满，稿件留在退回 ----
env = makeEnv();
await setMode('enforce');
const full = await newPost();
item = (await pull()).items.find(row => row.id === full.id);
await write([{ ...verdict(item, 'reject'), rejectCode: 'gore' }]);
for (let i = 0; i < LIMITS.pendingMax; i++) {
  await seedRecord(env, 'community', 'pending', { id: `q${String(i).padStart(7, '0')}` }, { key: `community/pending/full-${i}.json` });
}
const fullReply = await ownerCall(full, { action: 'appeal' });
assert.equal(fullReply.status, 429);
assert.equal((await fullReply.json()).error, '待审队列已满，稍后再试');
assert.equal((await findCommunityRecord(env, full.id)).status, 'rejected');
assert.equal((await (await ownerCall(full, { action: 'status' })).json()).aiRejected, true, '没请求成功还能再试');

// ---- 恢复已批准但未发布的稿件 ----
env = makeEnv();
await setMode('enforce');
const publishOnRetry = await newPost();
const publishOnPoll = await newPost();
const candidates = (await pull()).items;
const snapshotKey = 'community/community.json';
const save = env.STRINGS_BUCKET.put.bind(env.STRINGS_BUCKET);
env.STRINGS_BUCKET.put = (key, ...args) => {
  if (key === snapshotKey) throw new Error('fixture unavailable');
  return save(key, ...args);
};
const approvals = candidates.map(candidate => verdict(candidate, 'approve'));
reply = await write(approvals);
assert.match(reply.syncError, /公开列表同步未确认/);
assert.equal((await findCommunityRecord(env, publishOnRetry.id)).status, 'approved');
assert.equal((await findCommunityRecord(env, publishOnPoll.id)).status, 'approved');
assert.equal(await env.STRINGS_BUCKET.get(snapshotKey), null);
env.STRINGS_BUCKET.put = save;
const publication = approvals.find(approval => approval.id === publishOnRetry.id);
const firstRevision = (await findCommunityRecord(env, publication.id)).revision;
reply = await write([publication]);
assert.equal(reply.results[0].applied, 'approve');
assert.equal((await findCommunityRecord(env, publication.id)).revision, firstRevision, '重试只补投影，不重复写稿件');
await pull();
assert.deepEqual((await env.STRINGS_BUCKET.list({ prefix: 'community/moderation-publication/v1/' })).objects, []);
assert.deepEqual((await (await env.STRINGS_BUCKET.get(snapshotKey)).json()).entries.map(row => row.id).sort(),
  [publishOnRetry.id, publishOnPoll.id].sort());

// 模拟服务器没有再次发送同一结果，下一次取稿也能补发。
const pollOnly = await newPost();
const next = (await pull()).items.find(candidate => candidate.id === pollOnly.id);
env.STRINGS_BUCKET.put = (key, ...args) => {
  if (key === snapshotKey) throw new Error('fixture unavailable');
  return save(key, ...args);
};
assert.ok((await write([verdict(next, 'approve')])).syncError);
env.STRINGS_BUCKET.put = save;
await pull();
assert.ok((await (await env.STRINGS_BUCKET.get(snapshotKey)).json()).entries.some(row => row.id === pollOnly.id));

// ---- 人工关停优先于已读取旧状态的自动降档，当批的后续结论也停止 ----
env.STRINGS_BUCKET.afterGet = async key => {
  if (key !== MODERATION_SETTINGS_KEY) return;
  env.STRINGS_BUCKET.afterGet = null;
  await setMode('off');
};
const notDowngraded = await (await mod('downgrade', { method: 'POST', body: {} })).json();
assert.deepEqual(notDowngraded, { ok: true, mode: 'off', changed: false });
await setMode('enforce');
const inProgress = await newPost();
const afterOff = await newPost();
const queued = (await pull()).items;
env.STRINGS_BUCKET.put = async (key, ...args) => {
  const result = await save(key, ...args);
  if (key === `community/records/${inProgress.id}.json`) await setMode('off');
  return result;
};
// D1 存储下记录写进表里，同样在这篇提交后关掉开关。
const saveBatch = env.COMMUNITY_DB?.batch.bind(env.COMMUNITY_DB);
if (saveBatch) env.COMMUNITY_DB.batch = async statements => {
  const result = await saveBatch(statements);
  if (statements[0]?.values?.includes(inProgress.id)) await setMode('off');
  return result;
};
reply = await write([inProgress, afterOff].map(item => verdict(queued.find(candidate => candidate.id === item.id), 'approve')));
env.STRINGS_BUCKET.put = save;
if (saveBatch) env.COMMUNITY_DB.batch = saveBatch;
assert.equal(reply.results[0].applied, 'approve');
assert.equal(reply.results[1].status, 409);
assert.equal((await findCommunityRecord(env, afterOff.id)).status, 'pending');
assert.equal((await pull()).mode, 'off');

// ---- 协议兼容、文本摘要、精确重图及隐写徽标 ----
env = makeEnv();
await setMode('enforce');
const original = await newPost({ title: '甲', submitter: '画师', authorUrl: 'https://artist.example/works', tags: '人像,夜景' });
item = (await pull()).items.find(candidate => candidate.id === original.id);
assert.equal(item.submitter, '画师');
assert.equal(item.authorUrl, 'https://artist.example/works');
assert.deepEqual(item.tags, ['人像', '夜景']);
assert.equal((await admin('update', { id: original.id, status: 'pending',
  edits: { submitter: '新署名', authorUrl: 'https://artist.example/portfolio', tags: ['夜景'] } })).status, 200);
const updated = (await pull()).items.find(candidate => candidate.id === original.id);
assert.notEqual(updated.digest, item.digest);
assert.equal((await write([verdict({ ...updated, digest: item.digest }, 'approve')])).results[0].status, 409);
assert.equal((await admin('update', { id: original.id, status: 'pending', edits: { category: '构图动作' } })).status, 200);
const recategorized = (await pull()).items.find(candidate => candidate.id === original.id);
assert.equal(recategorized.category, '构图动作');
assert.notEqual(recategorized.digest, updated.digest, '模型看到的物件分类也进入摘要');
assert.equal((await write([verdict(recategorized, 'approve')], { legacy: true })).results[0].decision, 'hold');
assert.equal((await findCommunityRecord(env, original.id)).status, 'pending');
assert.ok((await pull()).items.some(candidate => candidate.id === original.id), '旧审核程序的结论不能代替新版核验');

// 摘要按原件服务端计算，后到的相同图片也应在写回时转人工。
const recurring = Uint8Array.from(jpg);
recurring[5] = 42;
const earlier = await newPost({ title: '原稿' }, { image: recurring });
const earlierItem = (await pull()).items.find(candidate => candidate.id === earlier.id);
assert.deepEqual(earlierItem.duplicateImages, []);
const later = await newPost({ title: '重复图片' }, { image: recurring });
const laterItem = (await pull()).items.find(candidate => candidate.id === later.id);
assert.deepEqual(laterItem.duplicateImages, [{ index: 0 }], '机审只需要知晓哪张图重复');
assert.equal((await write([verdict(earlierItem, 'approve')])).results[0].decision, 'hold');
assert.equal((await findCommunityRecord(env, earlier.id)).status, 'pending');
assert.equal((await admin('approve', { id: earlier.id, expectedReviewVersion: reviewVersion(await findCommunityRecord(env, earlier.id)) })).status, 200);
assert.deepEqual((await pull()).items.find(candidate => candidate.id === later.id).duplicateImages, [{ index: 0 }]);

const stealth = { imagesMeta: JSON.stringify([{ model: 'NAI v5', params: { source: 'NovelAI', via: 'stealth' } }]) };
const claimed = await newPost(stealth, { original: true });
item = (await pull()).items.find(candidate => candidate.id === claimed.id);
assert.equal(item.images[0].params?.via, 'stealth');
reply = await write([verdict(item, 'approve', { params: [{ index: 0, params: null }] })]);
assert.equal(reply.results[0].applied, 'approve');
{
  const { record } = await findCommunityRecord(env, claimed.id);
  assert.deepEqual([record.images[0].params, record.images[0].model, record.model], [undefined, undefined, ''], '没读到隐写，跟着报的模型也去掉');
}
const unavailableOriginal = await newPost(stealth, { original: true });
item = (await pull()).items.find(candidate => candidate.id === unavailableOriginal.id);
await write([verdict(item, 'hold', { params: [{ index: 0 }] })]);
assert.equal((await findCommunityRecord(env, unavailableOriginal.id)).record.images[0].params?.via, 'stealth',
  '未得到复检结果时保留尚未验证的标注');

// ---- 原图被改过：去掉「原图参数」标识 ----
{
  const textParams = { source: 'NovelAI', via: 'text', verified: true };
  assert.deepEqual(normImageParams({ ...textParams, tampered: true }), { source: 'NovelAI', via: 'text', verified: false, tampered: true },
    '被改过的原图一律按未验证');
  assert.deepEqual(normImageParams({ ...textParams, derived: 'inpaint', tampered: true }), { source: 'NovelAI', via: 'text', verified: false, tampered: true },
    '被改过同时去掉衍生标记');
  assert.deepEqual(normImageParams({ ...textParams, derived: 'inpaint' }), { ...textParams, derived: 'inpaint' });
  assert.deepEqual(normImageParams({ ...textParams, derived: 'upscale' }), { ...textParams, derived: 'upscale' });
  assert.deepEqual(normImageParams({ ...textParams, derived: 'crop' }), textParams, '未知衍生类型忽略');
  assert.deepEqual(normImageParams({ ...textParams, tampered: 'yes' }), textParams, '只认 true');
  assert.deepEqual(publicImageParams({ ...textParams, tampered: true }), { source: 'NovelAI', via: 'text', verified: false });
  assert.deepEqual(publicImageParams({ ...textParams, derived: 'inpaint' }), { ...textParams, derived: 'inpaint' },
    '已验证参数的衍生类型透出到公开投影');
  assert.deepEqual(publicImageParams({ source: 'NovelAI', via: 'stealth', verified: false, derived: 'upscale' }),
    { source: 'NovelAI', via: 'stealth', verified: false }, '未验证隐写不公开透出衍生类型');

  const hash = 'a'.repeat(64);
  const seedImage = (id, params) => ({ key: `community/img/${id}/1.webp`, origKey: `community/img/${id}/1.orig.png`,
    width: 832, height: 1216, contentHash: hash, params });
  const seed = async (status, params, extra = {}) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    await seedRecord(env, 'community', status, { id, title: '原图签名', prompt: '1girl', status, createdAt: now, updatedAt: now,
      images: [seedImage(id, params)], ...(status === 'approved' && { reviewedAt: now, publishedAt: now, firstPublishedAt: now }), ...extra });
    return id;
  };

  // 机审写回：条目带 tampered 就标上；旧协议不动；隐写复检不会把被改过的图标回已验证
  const tamperedPending = await seed('pending', textParams);
  item = (await pull()).items.find(candidate => candidate.id === tamperedPending);
  await write([verdict(item, 'hold', { params: [{ index: 0, tampered: true }] })], { legacy: true });
  assert.deepEqual((await findCommunityRecord(env, tamperedPending)).record.images[0].params, textParams, '旧协议写回不标');
  item = (await pull()).items.find(candidate => candidate.id === tamperedPending);
  await write([verdict(item, 'hold', { params: [{ index: 0, tampered: true }] })]);
  let saved = (await findCommunityRecord(env, tamperedPending)).record;
  assert.deepEqual(saved.images[0].params, { source: 'NovelAI', via: 'text', verified: false, tampered: true });
  assert.equal(toEntry(env, saved).images[0].params.tampered, undefined, '公开投影不带被改标记');

  const stealthTampered = await seed('pending', { source: 'NovelAI', via: 'stealth', verified: false, tampered: true });
  item = (await pull()).items.find(candidate => candidate.id === stealthTampered);
  await write([verdict(item, 'hold', { params: [{ index: 0, params: { source: 'NovelAI', via: 'stealth' } }] })]);
  assert.equal((await findCommunityRecord(env, stealthTampered)).record.images[0].params.verified, false, '隐写复检不改被改过的图');

  // 后台浏览器复检的结论也不收
  assert.equal((await admin('params', { id: tamperedPending, imageIndex: 0, params: textParams })).status, 200);
  assert.equal((await findCommunityRecord(env, tamperedPending)).record.images[0].params.tampered, true, '后台复检不把被改过的图标回已验证');

  // 补查接口：给已公开稿件标上，重建公开列表
  const published = await seed('approved', textParams);
  const mark = { id: published, index: 0, origKey: `community/img/${published}/1.orig.png`, contentHash: hash };
  const marks = async (list, options = {}) => mod('originals', { method: 'POST', body: { marks: list }, ...options });
  assert.equal((await marks([mark], { token: env.ADMIN_TOKEN })).status, 401, '只认审核口令');
  assert.equal((await marks([])).status, 400);
  let replied = await (await marks([{ ...mark, origKey: 'community/img/other/1.orig.png' }, { ...mark, contentHash: 'b'.repeat(64) }])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.status]), [[false, 409], [false, 409]], '原图换过就不标');
  assert.equal((await findCommunityRecord(env, published)).record.images[0].params.verified, true);
  replied = await (await marks([mark])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, true]]);
  saved = await findCommunityRecord(env, published);
  assert.equal(saved.status, 'approved');
  assert.equal(saved.record.images[0].params.tampered, true);
  const snapshot = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
  assert.deepEqual(snapshot.entries.find(row => row.id === published).images[0].params, { source: 'NovelAI', via: 'text', verified: false },
    '公开列表跟着去掉标识');
  await env.STRINGS_BUCKET.delete('community/community.json');
  const revision = (await findCommunityRecord(env, published)).revision;
  replied = await (await marks([mark])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, false]], '已标过的不重复写');
  assert.equal((await findCommunityRecord(env, published)).revision, revision);
  assert.ok(await env.STRINGS_BUCKET.get('community/community.json'), '重发已标过的已公开稿，补一次公开列表重建');
  const gone = await (await marks([{ ...mark, id: crypto.randomUUID() }])).json();
  assert.equal(gone.results[0].status, 404);

  // 机审写回 & 补查接口：补标重绘 / 放大，重建公开列表并保持幂等，不覆盖已标篡改的图
  const derivedPending = await seed('pending', textParams);
  item = (await pull()).items.find(candidate => candidate.id === derivedPending);
  await write([verdict(item, 'hold', { params: [{ index: 0, derived: 'inpaint' }] })]);
  assert.deepEqual((await findCommunityRecord(env, derivedPending)).record.images[0].params, { ...textParams, derived: 'inpaint' });

  const stealthUpscale = await seed('pending', { source: 'NovelAI', via: 'stealth', verified: false });
  item = (await pull()).items.find(candidate => candidate.id === stealthUpscale);
  await write([verdict(item, 'hold', { params: [{ index: 0, params: { source: 'NovelAI', via: 'stealth', derived: 'upscale' }, derived: 'upscale' }] })]);
  assert.deepEqual((await findCommunityRecord(env, stealthUpscale)).record.images[0].params,
    { source: 'NovelAI', via: 'stealth', verified: true, derived: 'upscale' });

  const derivedPublished = await seed('approved', textParams);
  const derivedMark = { id: derivedPublished, index: 0, origKey: `community/img/${derivedPublished}/1.orig.png`, contentHash: hash, derived: 'upscale' };
  replied = await (await marks([{ ...derivedMark, derived: 'bad' }])).json();
  assert.deepEqual([replied.results[0].ok, replied.results[0].status], [false, 400], '非法 derived 拒绝');
  replied = await (await marks([derivedMark])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, true]]);
  const derivedSnap = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
  assert.deepEqual(derivedSnap.entries.find(row => row.id === derivedPublished).images[0].params,
    { source: 'NovelAI', via: 'text', verified: true, derived: 'upscale' }, '公开列表带出放大标记');
  replied = await (await marks([derivedMark])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, false]], '重复补标幂等');
  replied = await (await marks([{ ...mark, derived: 'inpaint' }])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, false]], '已标篡改的图不被补成重绘');
  assert.equal((await findCommunityRecord(env, published)).record.images[0].params.tampered, true);

  // 补查接口：重读原图，截图、修图 App 当年被误认成 SD-WebUI 的去掉标注；真参数、隐写、被改过的不动
  const exifJpeg = comment => {
    const text = new Uint8Array([...new TextEncoder().encode('ASCII\0\0\0'), ...new TextEncoder().encode(comment)]);
    const tiff = new Uint8Array(26 + text.length); const tv = new DataView(tiff.buffer);
    tiff.set([73, 73]); tv.setUint16(2, 42, true); tv.setUint32(4, 8, true);
    tv.setUint16(8, 1, true); tv.setUint16(10, 0x9286, true); tv.setUint16(12, 7, true);
    tv.setUint32(14, text.length, true); tv.setUint32(18, 26, true); tiff.set(text, 26);
    const exif = new Uint8Array([69, 120, 105, 102, 0, 0, ...tiff]);
    const bytes = new Uint8Array(exif.length + 8); const bv = new DataView(bytes.buffer);
    bv.setUint16(0, 0xffd8); bv.setUint16(2, 0xffe1); bv.setUint16(4, exif.length + 2); bytes.set(exif, 6); bv.setUint16(bytes.length - 2, 0xffd9);
    return bytes;
  };
  const exifParams = { source: 'SD-WEBUI', via: 'exif', verified: true };
  const seedJpeg = async (comment, params, status = 'approved') => {
    const id = await seed(status, params);
    const found = await findCommunityRecord(env, id);
    const origKey = `community/img/${id}/1.orig.jpg`;
    found.record.images[0].origKey = origKey;
    found.record.perImagePrompts = true;
    await writeCommunityRecord(env, found.status, found.record, found);
    if (comment !== null) await env.STRINGS_BUCKET.put(origKey, exifJpeg(comment));
    return { id, index: 0, origKey, contentHash: hash, reread: true };
  };
  const screenshot = await seedJpeg('Screenshot', exifParams);
  const retouch = await seedJpeg(JSON.stringify({ data: { appversion: '11.9.0', os: 'android', product: 'retouch' } }), exifParams);
  const webuiJpeg = await seedJpeg('tree\nNegative prompt: blur\nSteps: 28, Sampler: Euler a, Seed: 1', exifParams);
  const stealthJpeg = await seedJpeg('Screenshot', { source: 'NovelAI', via: 'stealth', verified: true });
  const tamperedJpeg = await seedJpeg('Screenshot', { ...exifParams, verified: false, tampered: true });
  const missing = await seedJpeg(null, exifParams);
  replied = await (await marks([{ ...screenshot, derived: 'inpaint' }])).json();
  assert.deepEqual([replied.results[0].ok, replied.results[0].status], [false, 400], '重读和补标不能同时要');
  assert.equal((await marks(Array.from({ length: 11 }, () => screenshot))).status, 200);
  replied = await (await marks(Array.from({ length: 11 }, () => ({ ...webuiJpeg })))).json();
  assert.deepEqual(replied.results.at(-1).status, 400, '一次最多重读 10 张');
  await env.STRINGS_BUCKET.delete('community/community.json');
  replied = await (await marks([retouch, webuiJpeg, stealthJpeg, tamperedJpeg, missing])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed, row.kept ?? false, row.status]),
    [[true, true, false, undefined], [true, false, true, undefined], [true, false, false, undefined], [true, false, false, undefined], [false, undefined, false, 404]]);
  for (const id of [screenshot.id, retouch.id]) {
    const cleared = (await findCommunityRecord(env, id)).record;
    assert.equal(cleared.images[0].params, undefined, '读不出参数就去掉标注');
    assert.equal(cleared.perImagePrompts, false);
  }
  assert.deepEqual((await findCommunityRecord(env, webuiJpeg.id)).record.images[0].params, exifParams, '真 webui 参数保留');
  assert.equal((await findCommunityRecord(env, stealthJpeg.id)).record.images[0].params.via, 'stealth', '隐写不在重读范围');
  assert.equal((await findCommunityRecord(env, tamperedJpeg.id)).record.images[0].params.tampered, true);
  const rereadSnap = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
  assert.equal(rereadSnap.entries.find(row => row.id === retouch.id).images[0].params ?? null, null, '公开列表跟着去掉标识');
  await env.STRINGS_BUCKET.delete('community/community.json');
  replied = await (await marks([retouch])).json();
  assert.deepEqual(replied.results.map(row => [row.ok, row.changed]), [[true, false]], '重读幂等');
  assert.ok(await env.STRINGS_BUCKET.get('community/community.json'), '重发已去掉的已公开稿，补一次公开列表重建');
}

// ---- 每日投稿篇数（账号、分天、并发见 test_submission_upload.mjs） ----
// 只跑了 0004、没跑 0008：限频写不进去，照常收稿
env = makeEnv({ RATE_LIMIT_SALT: 'fixture', COMMUNITY_DB: new SqliteD1(await readMigrations('0004_submission_guards.sql')) });
const warnBefore = console.warn;
console.warn = () => {};
for (let i = 0; i < 5; i++) assert.equal((await post({}, '198.51.100.6')).status, 201);
console.warn = warnBefore;
env = makeEnv({ RATE_LIMIT_SALT: 'fixture', COMMUNITY_DB: new SqliteD1(await readMigrations('0004_submission_guards.sql', '0008_community_submit_rate.sql')) });
await env.COMMUNITY_DB.prepare("INSERT INTO submission_rate_buckets VALUES ('feedback', 'old', 0, 1, 9999999999999)").run();
for (let i = 0; i < 2; i++) assert.equal((await post({}, '198.51.100.7')).status, 201);
const limited = await post({}, '198.51.100.7');
assert.equal(limited.status, 429);
assert.equal((await limited.json()).error, '未登录每天最多投 2 篇，登录后每天可以投 8 篇');
assert.ok(Number(limited.headers.get('retry-after')) > 0);
assert.equal((await post({}, '198.51.100.8')).status, 201, '不同 IP 各算各的');
assert.equal((await post({ consent: '0' }, '198.51.100.9')).status, 400);
for (let i = 0; i < 2; i++) assert.equal((await post({}, '198.51.100.9')).status, 201, '填错被拒的那次不计数');
env.COMMUNITY_SUBMIT_RATE_LIMIT = 'off';
assert.equal((await post({}, '198.51.100.7')).status, 201, '本机联调预览可以关掉限频');
const kept = await env.COMMUNITY_DB.prepare("SELECT COUNT(*) AS n FROM submission_rate_buckets WHERE scope = 'feedback'").first('n');
assert.equal(kept, 1, '换表时保留反馈限频的旧计数');

// 分流不影响安全判断。模拟已签名纯画师、普通入口加动作、原创、只给建议、人工调回及旧版服务。
{
  const release = 'r-' + 'a'.repeat(20);
  const ref = { codexId: 'artist_nai5_personal', entryId: 'demo_sample' };
  const bucket = new MemoryR2();
  await bucket.put('data/current.json', JSON.stringify({ release }));
  const series = 'a'.repeat(32);
  const record = { images: [{}, {}], refEntry: ref, prompt:'artist:demo, smiling' };
  const proposal = { styleRef: ref, styleRelease: release, styleSeries: series, images: [{ index: 0 }, { index: 1 }] };
  const inspect = (patch, fields) => readStyleReview({ ATLAS_DATA_BUCKET: bucket }, {}, { ...record, ...fields }, { ...proposal, ...patch });
  assert.equal((await inspect()).series, series);
  assert.equal((await inspect()).level, undefined);
  assert.equal(await inspect({ images: [proposal.images[0], proposal.images[0]] }), undefined);
  assert.equal(await inspect({ images: [proposal.images[0]] }), undefined);
  assert.equal(await inspect({ styleRef: { ...ref, entryId: 'wrong' } }), undefined);
  assert.equal(await inspect({ styleRelease: 'older' }), undefined);
  assert.equal(await inspect({}, { wasPublished: true }), undefined);
  assert.equal(await inspect({}, { refEntry: null, returnSourceIds: ['work'] }), undefined);
  assert.equal(await inspect({ styleSeries: 'not-a-series' }), undefined);
  assert.equal(await inspect({ styleExact: true }), undefined, '精确复用和额外内容不能同时成立');
  assert.equal(await inspect({ styleExact: true, styleSeries: null }, {styleChecked:release}), undefined);
  assert.equal(await inspect({ styleExact: true, styleSeries: null }, {characterPrompts:[{prompt:'jumping'}]}), undefined);
  assert.equal(await inspect({styleSeries:undefined, images:[{index:0,styleUse:'same'},{index:1,styleUse:'same'}]}),
    undefined, '旧的逐图评价不能决定展示范围');
  const original = { ...record, prompt: 'artist:demo', returnOnly: true, status: 'approved',
    moderation: { decision: 'hold', styleReview: await inspect({}) } };
  const edit = fields => applyCommunityEdits(original, fields).record;
  assert.equal(edit({ prompt: 'new picture' }).moderation.styleReview, undefined);
  assert.equal(edit({ refEntry: null, returnOnly: false }).moderation.styleReview, undefined);
  assert.equal(edit({ title: '只是改标题' }).moderation.styleReview.series, series);
  const changed = mergeAmendment({ ...original, amendment: { fields: {}, artwork: { images: [{}] } } });
  assert.equal(changed.moderation.styleReview, undefined);
  assert.equal(changed.moderation.decision, 'hold');
  assert.equal(changed.returnOnly, true);
  assert.ok(original.moderation.styleReview, '移除旧建议不改动原对象');
  for (const level of ['same', 'inferred', 'pose', 'named', 'poseShadow', 'poseReject', 'poseHold',
    'scene', 'unknown', 'hold', 'shadow', 'legacy']) {
    env = makeEnv({ ATLAS_DATA_BUCKET: bucket });
    const exact = ['same','inferred','hold','shadow'].includes(level);
    const shadow = ['shadow','poseShadow'].includes(level);
    await setMode(shadow ? 'shadow' : 'enforce');
    const inferred = level === 'inferred' || level === 'pose';
    const prompt = 'artist:demo' + (exact ? '' : level === 'scene' ? ', city, lights, reflections' : ', sitting');
    const posted = await newPost({ prompt, title:'画风测试', returnOnly: 'true', ...(inferred ? {} : { refEntry: JSON.stringify(ref) }) });
    const [item] = (await (await mod('', { headers: { 'x-moderation-style': '1' } })).json()).items;
    assert.equal(item.styleRelease, release);
    assert.equal(item.refEntry?.entryId, inferred ? undefined : ref.entryId);
    const decision = level === 'poseReject' ? 'reject' : ['hold', 'poseHold'].includes(level) ? 'hold' : 'approve';
    const result = verdict(item, decision, level === 'legacy' ? {} : { styleRef: ref, styleRelease: release,
      ...(exact ? { styleExact: true } : level === 'unknown' ? {} : { styleSeries: series }),
      ...(decision === 'reject' && { rejectCode: 'mismatch' }),
      images: [{ index: 0, outcome: decision, signature: level === 'hold' ? 'none' : 'ok',
        ...(level === 'pose' && {styleUse:'simple'}) }] });
    const reply = (await write([result])).results[0];
    assert.equal(reply.ok, true);
    const found = await findCommunityRecord(env, posted.id);
    if (!exact) {
      assert.equal(found.status, shadow || decision === 'hold' ? 'pending' : decision === 'reject' ? 'rejected' : 'approved');
      assert.equal(reply.applied, shadow || decision === 'hold' ? '' : decision);
      assert.equal(reply.decision, decision);
      assert.equal(found.record.returnOnly, undefined);
      assert.equal(found.record.matchedStyle, undefined);
      assert.equal(!!found.record.refEntry, !inferred);
      const m = found.record.moderation;
      assert.deepEqual(m.reasons, result.reasons);
      assert.equal(m.styleReview?.series, ['legacy','unknown'].includes(level) ? undefined : series);
      assert.equal(m.styleReview?.level, undefined);
      assert.equal(m.styleReview?.awaitingDisplay, undefined);
      if (found.status === 'approved') {
        const entry = toEntry(env,found.record);
        assert.equal(compactActivity([entry]).length, 1);
        assert.equal('styleSeries' in entry || 'moderation' in entry, false);
      }
      continue;
    }
    if (level === 'shadow' || level === 'hold') {
      assert.equal(found.status, 'pending');
      assert.equal(found.record.returnOnly, undefined);
      assert.equal(found.record.moderation.styleReview.level, 'same');
      const approve = edits => admin('approve', { id: posted.id, expectedReviewVersion: reviewVersion(found), edits });
      assert.equal((await approve({ returnOnly: false })).status, 400);
      assert.equal((await approve({ featured: true })).status, 400);
      assert.equal((await approve({})).status, 200);
      const only = await findCommunityRecord(env, posted.id);
      assert.equal(only.record.returnOnly, true, '人工批准也只能挂在词条下');
      assert.equal(only.record.refEntry.entryId, ref.entryId);
      assert.equal(await stageOf(posted), 'manual');
      continue;
    }
    const only = ['same', 'inferred'].includes(level);
    assert.equal(found.status, 'approved');
    assert.equal(!!found.record.returnOnly, only, level);
    const publicItem = toEntry(env, found.record);
    assert.equal(!!publicItem.matchedStyle, inferred);
    assert.equal(!!publicItem.returnOnly, only);
    assert.equal('moderation' in publicItem, false);
    assert.equal(!!ownerReceipt(found).returnOnly, only);
    assert.equal(returnEntries([publicItem], ref.codexId, ref.entryId)[0].id, posted.id);
    assert.equal(compactActivity([publicItem]).length, only ? 0 : 1);
    if (!only) continue;
    const update = edits => admin('update', { id: posted.id, status: 'approved', expectedReviewVersion: reviewVersion(found), edits });
    assert.equal((await update({ refEntry: null })).status, 400);
    assert.equal((await update({ featured: true })).status, 400);
    if (env.COMMUNITY_DB) {
      for (const [flag, n] of [['returnOnly', 1], ['gallery', 0]]) {
        const filters = listFilters(new URLSearchParams({ status: 'approved', flag }));
        assert.equal((await listSubmissions(env, filters)).total, n);
      }
    }
    assert.equal((await update({ returnOnly: false })).status, 400);
    assert.equal((await update({ refEntry: null, returnOnly: false })).status, 400);
    assert.equal((await update({ returnOnly: true })).status, 200);
    const restored = await findCommunityRecord(env, posted.id);
    assert.equal(restored.record.returnOnly, true);
    assert.equal(restored.record.refEntry.entryId, ref.entryId);
    assert.equal(restored.record.firstPublishedAt, found.record.firstPublishedAt);
  }
}

// 不依赖标题、指定来源或机审开关。批量通过、重新上架和旧后台的直接操作也必须执行同一条规则。
{
  const release = 'r-' + 'b'.repeat(20);
  const bucket = new MemoryR2();
  await bucket.put('data/current.json', JSON.stringify({ release }));
  const formulas = ['artist:single_test', '1.2::artist:first::, 0.7::artist:second::'];
  const lookup = Object.fromEntries(Array.from('0123456789abcdef', key => [key, {}]));
  const gated = 'artist:limited_example';
  const gatedHash = await styleDigest(styleTokens(gated));
  lookup[gatedHash[0]][gatedHash] = [[1, 'limited', 1]];
  for (const [i, prompt] of formulas.entries()) {
    const key = await styleDigest(styleTokens(prompt));
    lookup[key[0]][key] = [[i, 'entry-' + i, 0]];
  }
  for (const [key, rows] of Object.entries(lookup)) {
    await bucket.put('data/releases/' + release + '/style_returns/' + key + '.json', JSON.stringify(rows));
  }
  env = makeEnv({ ATLAS_DATA_BUCKET: bucket });
  const inRegular = { prompt: gated, images: [{key:'test'}], nsfw: false };
  await checkOriginalStyle(env, inRegular);
  assert.ok(!inRegular.styleOriginal && inRegular.styleChecked);
  const moved = applyCommunityEdits(inRegular, {nsfw:true}).record;
  await checkOriginalStyle(env, moved);
  assert.equal(moved.styleOriginal.restricted, true, '调区后按新区重新核对');
  assert.ok(applyCommunityEdits(moved, {nsfw:false}).error, '受限来源不能随稿件转到常规区');
  const gatedPublic = toEntry(env, applyCommunityEdits({ ...moved, status: 'approved' }).record);
  assert.equal(gatedPublic.refEntry.entryId, 'limited');
  assert.equal('restricted' in gatedPublic.refEntry, false);
  const drafts = [];
  for (const [i, prompt] of formulas.entries()) {
    const posted = await newPost({ title: '我的全新作品', prompt: prompt + ', very aesthetic, masterpiece, no text' });
    const item = await findCommunityRecord(env, posted.id);
    assert.equal(item.record.styleOriginal.entryId, 'entry-' + i);
    assert.equal(item.status, 'pending');
    assert.ok(!item.record.returnOnly, '分流不替代内容审核');
    drafts.push(item);
  }
  const ids = drafts.map(s => s.record.id);
  const expectedReviewVersions = Object.fromEntries(drafts.map(row => [row.record.id, reviewVersion(row)]));
  const batch = await (await admin('batch', { action:'approve', ids, expectedReviewVersions })).json();
  assert.equal(batch.succeeded.length, 2);
  for (const id of ids) {
    const published = await findCommunityRecord(env, id);
    const entry = toEntry(env, published.record);
    assert.equal(entry.returnOnly, true);
    assert.equal(entry.matchedStyle, true);
    assert.equal('styleChecked' in entry || 'styleOriginal' in entry, false);
    assert.equal((await admin('unpublish', { id, expectedReviewVersion: reviewVersion(published) })).status, 200);
    const hidden = await findCommunityRecord(env, id);
    const publish = edits => admin('publish', { id, expectedReviewVersion: reviewVersion(hidden), edits });
    assert.equal((await publish({ returnOnly: false })).status, 400);
    assert.equal((await publish({})).status, 200);
    assert.equal((await findCommunityRecord(env, id)).record.returnOnly, true);
  }
  for (const edits of [
    { prompt: formulas[0], characterPrompts: JSON.stringify([{prompt:'standing, leaning forward'}]) },
    { prompt: formulas[1].replace('0.7', '0.8') },
    { prompt: formulas[0] + ', sunset, close-up' },
  ]) {
    env = makeEnv({ ATLAS_DATA_BUCKET: bucket });
    const posted = await newPost({ title: '画风测试 返图', ...edits });
    const item = await findCommunityRecord(env, posted.id);
    assert.equal(item.record.styleOriginal, undefined);
    assert.equal((await admin('approve', { id: posted.id, expectedReviewVersion: reviewVersion(item) })).status, 200);
    assert.equal((await findCommunityRecord(env, posted.id)).record.returnOnly, undefined);
  }
  const designed = formulas[0] + ', standing in the rain';
  for (const [before, after, only] of [[formulas[0], designed, false], [designed, formulas[0], true],
    [formulas[1], formulas[0], true]]) {
    env = makeEnv({ ATLAS_DATA_BUCKET: bucket });
    const { id } = await newPost({ prompt: before });
    const found = await findCommunityRecord(env, id);
    assert.equal((await admin('approve', { id, expectedReviewVersion: reviewVersion(found), edits: { prompt: after } })).status, 200);
    const { record } = await findCommunityRecord(env, id);
    assert.equal(!!record.returnOnly, only, '改词并批准要按最终正向词判定');
    assert.equal(record.styleOriginal?.entryId, only ? 'entry-0' : undefined);
    assert.equal(record.refEntry?.entryId, only ? 'entry-0' : undefined);
  }
  const mixed = { images: formulas.map(rawTag => ({ rawTag })) };
  await assert.rejects(checkOriginalStyle(env, mixed), { status: 400, splitStyles: true });
  mixed.images.push({ rawTag: designed });
  await checkOriginalStyle(env, mixed);
  assert.equal(mixed.styleOriginal, undefined, '有一张增加构图就不把整套锁为原配方');

  env = makeEnv({ ATLAS_DATA_BUCKET: bucket, ATLAS_DATA_POINTER: 'broken.json' });
  const { id } = await newPost({ prompt: formulas[0] });
  const found = await findCommunityRecord(env, id);
  const approve = () => admin('approve', { id, expectedReviewVersion: reviewVersion(found) });
  assert.equal(found.status, 'pending', '词典暂不可用时仍可投稿');
  assert.equal((await approve()).status, 503, '读取故障不等于本次没有命中');
  assert.equal((await findCommunityRecord(env, id)).status, 'pending');
  delete env.ATLAS_DATA_POINTER;
  assert.equal((await approve()).status, 200);
  assert.equal((await findCommunityRecord(env, id)).record.returnOnly, true);
}
globalThis.fetch = fetchBefore;
console.log('community moderation endpoint, modes, notices, downgrade and submit rate limit: PASS');

import assert from 'node:assert/strict';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { seedRecord, storeDb, TEST_STORE } from './store-test-env.mjs';
import { onRequestPost as submit } from '../functions/api/submit.js';
import { onRequestPost as owner } from '../functions/api/community-owner.js';
import { onRequestGet as community } from '../functions/api/community.js';
import { onRequestGet as adminGet, onRequestPost as admin } from '../functions/api/admin/community/[[path]].js';
import { queueCommunityNotification } from '../functions/_community-notify.js';
import { anonymizeSubmission } from '../functions/_account-submissions.js';
import { findCommunityRecord, moveCommunityRecord, rebuildCommunityAfterWrite, writeCommunityRecord } from '../functions/_lib.js';
import { reviewVersion } from '../functions/_admin-community.js';

const origin = 'https://hub.test';
// D1 模式与生产同库：永久删除会先清点赞表，缺表时按设计中止（503），所以这里一并建上。
const EXTRA_MIGRATIONS = TEST_STORE === 'd1' ? await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql',
  '0013_community_public_sync.sql') : '';
const env = { STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: origin, ADMIN_TOKEN: 'local-test',
  ...(TEST_STORE === 'd1' && { COMMUNITY_DB: storeDb('d1', EXTRA_MIGRATIONS) }) };
const key = crypto.randomUUID();
const approvedAt = Date.now();
const sampleNow = approvedAt + 20 * 86400000;
const jpg = new Uint8Array([255, 216, 255, 224, 0, 0, 255, 217]);
const call = (handler, path, body, token, params) => handler({ env, params,
  request: new Request(origin + path, { method: body ? 'POST' : 'GET',
    headers: token ? { authorization: 'Bearer ' + token } : {}, body: body && JSON.stringify(body) }) });
const settings = async (op, body) => {
  if (['approve', 'publish'].includes(op) || body?.targetStatus === 'approved') {
    body = { ...body, expectedReviewVersion: reviewVersion(await findCommunityRecord(env, body.id)) };
  }
  return call(admin, '/api/admin/community/' + op, body, env.ADMIN_TOKEN, { path: [op] });
};
const own = (id, token, action, extra = {}) => call(owner, '/api/community-owner', { id, action, ...extra }, token);
const browse = async query => (await call(community, '/api/community' + query)).json();
async function post(requestKey, consent = '1', changes = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ requestKey, consent, title: '作品', prompt: 'edited', submitter: '作者',
    authorUrl: 'https://creator.test/', refEntry: JSON.stringify({ codexId: 'book', entryId: 'entry', title: 'private source title' }), ...changes })) f.set(k, v);
  for (let i = 1; i <= 2; i++) f.append('images', new File([jpg], i + '.jpg'));
  f.set('imagesMeta', JSON.stringify([{ rawTag: 'first', negative: 'first neg', characterPrompts: [{ label: 'char2', negative: 'bad' }] },
    { rawTag: 'second', negative: '', characterPrompts: [] }]));
  return submit({ env, request: new Request(origin + '/api/submit', { method: 'POST', body: f, headers: { 'Idempotency-Key': requestKey } }) });
}

assert.equal((await post(crypto.randomUUID(), '0')).status, 400);
assert.equal((await post(crypto.randomUUID(), '1', { authorUrl: 'invalid-url' })).status, 400);
const refusedNsfw = await post(crypto.randomUUID(), '1', { nsfw: '1' });
assert.equal(refusedNsfw.status, 400, '不收 NSFW 投稿');
assert.equal((await refusedNsfw.json()).error, '请谅解，本站不接收 NSFW 类投稿');
const first = await (await post(key)).json();
assert.match(first.ownerToken, /^[a-f0-9]{64}$/);
assert.deepEqual(await (await post(key)).json(), first);
assert.equal((await own(first.id, '0'.repeat(64), 'status')).status, 403);
assert.equal((await (await own(first.id, first.ownerToken, 'status')).json()).status, 'pending');
assert.equal((await settings('topic', { title: '雨夜', tag: '#雨夜' })).status, 200);
const composerMeta = await browse('?view=meta&topic=1');
assert.equal(composerMeta.topic.tag, '雨夜');
assert.equal(composerMeta.nsfwZone, false);
assert.ok(!('entries' in composerMeta));
assert.equal((await settings('topic', { title: '旧', tag: '旧', revision: 'stale' })).status, 409);
const pending = await (await call(adminGet, '/api/admin/community?status=pending', null, env.ADMIN_TOKEN, {})).json();
assert.equal(pending.items[0].duplicateImages.length, 2);
assert.ok(!('ownerDigest' in pending.items[0]));
assert.equal((await settings('approve', { id: first.id, edits: { coverIndex: 1, nominate: true, featured: true } })).status, 200);
const collection = await browse('');
assert.equal(collection.topic.tag, '雨夜');
const item = collection.entries[0];
assert.equal(item.featured, true);
assert.equal(item.coverIndex, 1);
assert.deepEqual(item.images[1].characterPrompts, []);
assert.equal(item.images[1].negative, '');
assert.equal(item.images[0].characterPrompts[0].label, 'char2');
assert.equal(item.authorUrl, 'https://creator.test/');
assert.ok(item.firstPublishedAt > 0);
assert.equal(item.refEntry.title, undefined);
assert.doesNotMatch(JSON.stringify(item), /ownerDigest|adminNote|nominate|consentAt|contentHash/);
const nominations = async () => (await call(adminGet, '/api/admin/community/nominations', null, env.ADMIN_TOKEN, { path: ['nominations'] })).json();
const nominees = await nominations();
assert.equal(nominees.items[0].id, first.id);
const promptValues = row => row.images.map(im => [im.rawTag, im.negative, im.characterPrompts]);
assert.deepEqual(promptValues(nominees.items[0]), promptValues(item), '换封面后入典清单仍按原上传序逐图取词');
assert.equal((await settings('update', { id: first.id, status: 'approved', edits: {
  editFirstImagePrompts: true, prompt: 'reviewed first', negative: '',
} })).status, 200);
const afterEdit = (await browse('')).entries[0];
assert.deepEqual(promptValues(afterEdit), [
  ['reviewed first', '', item.images[0].characterPrompts], ['second', '', []],
]);
assert.deepEqual(promptValues((await nominations()).items[0]), promptValues(afterEdit));
const requestedRanges = [];
const reads = [];
const actualGet = env.STRINGS_BUCKET.get.bind(env.STRINGS_BUCKET);
env.STRINGS_BUCKET.get = (...args) => {
  reads.push(args[0]);
  if (args[0] === 'community/community.json') requestedRanges.push(args[1]?.range);
  return actualGet(...args);
};
const activity = await browse('?view=activity');
assert.equal(activity.dayCount, 1);
assert.deepEqual(reads, ['community/community.json'], '顶栏计数只读快照，不为法典页另取广场话题');
assert.deepEqual(Object.keys(activity).sort(), ['available', 'dayCount', 'weekCount']);
assert.equal((await browse('?view=returns&codexId=book&entryId=entry')).entries.length, 1);
assert.equal(requestedRanges.length, 3, '活动摘要及返图目录/单行各读取一次');
assert.ok(requestedRanges.every(range => range?.length > 0), '首页和原词条不取全量聚合或设备喜欢');
env.STRINGS_BUCKET.get = actualGet;
const featureDate = item.featuredAt;
assert.ok(featureDate >= approvedAt);
assert.equal((await settings('update', { id:first.id, status:'approved', edits:{ featured:true, comment:'no re-feature' } })).status, 200);
assert.equal((await browse('')).entries[0].featuredAt, featureDate);
const amended = await (await own(first.id, first.ownerToken, 'edit', { comment: '修改' })).json();
assert.equal(amended.status, 'approved', '改公开稿的说明不再撤下');
assert.equal(amended.amendment.state, 'pending');
assert.equal((await browse('?view=activity')).dayCount, 1);
// 旧程序留下的「公开过又回到待审」：退回后作者看得到公开理由，重新发布保留首发时间。
await moveCommunityRecord(env, await findCommunityRecord(env, first.id), 'pending', { fields: { comment: '修改' } });
assert.equal((await browse('?view=activity')).dayCount, 0);
assert.equal((await settings('reject', { id: first.id, reason: 'internal only', publicReason: '请补原图' })).status, 200);
const rejected = await (await own(first.id, first.ownerToken, 'status')).json();
assert.equal(rejected.reason, '请补原图');
assert.doesNotMatch(JSON.stringify(rejected), /internal only/);
assert.equal((await settings('publish', { id: first.id, status: 'rejected' })).status, 200);
assert.equal((await browse('')).entries[0].firstPublishedAt, item.firstPublishedAt);
assert.equal((await settings('update', { id: first.id, status:'approved', edits:{ nsfw:true } })).status, 200);
assert.equal((await browse('?view=activity')).weekCount, 0);
assert.equal((await browse('')).entries.length, 0, 'NSFW 作品临时下架：广场列表不出');
assert.deepEqual((await browse('?view=returns&codexId=book&entryId=entry')).entries, [], 'NSFW 作品临时下架：法典词条下的返图不出');
assert.equal((await (await own(first.id, first.ownerToken, 'withdraw')).json()).status, 'withdrawn');
assert.equal((await (await own(first.id, first.ownerToken, 'withdraw')).json()).status, 'withdrawn');
assert.equal((await settings('restore', { id: first.id, status: 'deleted', targetStatus: 'approved' })).status, 409);
assert.deepEqual((await browse('?view=returns&codexId=book&entryId=entry')).entries, []);
// 公开后撤回的稿可以恢复：回到待审、保留首发时间，机审记 rerunAt 重审。
assert.equal((await (await own(first.id, first.ownerToken, 'status')).json()).restorable, true);
const withdrawnFound = await findCommunityRecord(env, first.id);
await writeCommunityRecord(env, 'deleted', { ...withdrawnFound.record, moderation: { decision: 'approve', digest: 'old' } }, withdrawnFound);
const restoredReceipt = await (await own(first.id, first.ownerToken, 'restore')).json();
assert.equal(restoredReceipt.status, 'pending');
const restoredRecord = (await findCommunityRecord(env, first.id)).record;
assert.equal(restoredRecord.withdrawnAt, 0);
assert.equal(restoredRecord.firstPublishedAt, item.firstPublishedAt, '恢复保留首发时间');
assert.ok(restoredRecord.moderation.rerunAt > 0, '恢复后机审重审');
assert.equal((await (await own(first.id, first.ownerToken, 'withdraw')).json()).status, 'withdrawn');
// 已撤回的稿作者凭本机凭据移除：状态回执带 dismissed，别的浏览器据此删掉凭据。
assert.equal((await (await own(first.id, first.ownerToken, 'dismiss')).json()).dismissed, true);
assert.equal((await (await own(first.id, first.ownerToken, 'status')).json()).dismissed, true);
assert.equal((await own(first.id, first.ownerToken, 'restore')).status, 409, '移除后不能恢复');
// 撤回后又在后台永久删除：作者的本机凭据查状态回 GONE，前端据此删掉凭据，不再提示加入账号。
assert.equal((await settings('purge', { id: first.id, status: 'deleted' })).status, 200);
if (TEST_STORE === 'd1') {
  assert.ok(env.COMMUNITY_DB.sqlite.prepare('SELECT 1 FROM engagement_tombstones WHERE item_id = ?').get(first.id), '永久删除留下点赞墓碑');
}
const purgedStatus = await own(first.id, first.ownerToken, 'status');
assert.equal(purgedStatus.status, 410);
assert.equal((await purgedStatus.json()).code, 'GONE');
assert.equal((await own(first.id, null, 'status')).status, 403, '没带凭据仍先回缺少凭据');
const concurrentKey = crypto.randomUUID();
const attempts = await Promise.all([post(concurrentKey), post(concurrentKey)]);
assert.ok(attempts.some(response => response.status === 201));
assert.ok(attempts.every(response => [201, 409].includes(response.status)));
const winning = await attempts.find(response => response.status === 201).json();
assert.equal((await (await post(concurrentKey)).json()).id, winning.id);
const noBinding = await community({ env:{}, request:new Request(origin+'/api/community?view=activity') });
assert.equal(noBinding.status, 503);
assert.equal((await noBinding.json()).available, false);
const broken = new MemoryR2();
await broken.put('community/community.json','broken');
const brokenActivity = await community({ env:{STRINGS_BUCKET:broken}, request:new Request(origin+'/api/community?view=activity') });
assert.equal(brokenActivity.status, 503);
const { compactActivity, activitySummary, returnEntries } = await import('../functions/_community-hub.js');
const fixtures = [0.3,2,3,8].map((n,i) => ({id:String(i),title:'样本'+i,firstPublishedAt:sampleNow-n*86400000,
  images:[{file:'https://sample.invalid/'+i}]}));
const timestamps = compactActivity(fixtures,sampleNow);
assert.deepEqual(timestamps, fixtures.slice(0,3).map(entry => [entry.firstPublishedAt]));
assert.deepEqual(activitySummary(timestamps,sampleNow), { dayCount:1, weekCount:3 });
const previousSnapshot = timestamps.map(([time]) => [time, { title:'旧样图', image:'https://sample.invalid/old' }]);
assert.deepEqual(activitySummary(previousSnapshot,sampleNow), { dayCount:1, weekCount:3 });
assert.deepEqual(returnEntries([{...fixtures[0],images:[{file:'data:text/plain,unsafe'}],refEntry:{codexId:'x',entryId:'y'}}],'x','y')[0].images[0].file,'');
// Legacy filenames and modern snapshot ranges must have the same visibility and source grouping.
const { communitySnapshot } = await import('../functions/_community-hub.js');
const oldFilename = '往期封面 1.jpg';
const sourcePosts = ['a','b','b'].map((entryId, i) => ({ ...fixtures[i],
  refEntry:{codexId:'book',entryId}, images:[{file:oldFilename}], status:i === 2 ? 'pending' : 'approved' }));
const snapshotKey = 'community/community.json';
const isolatedBucket = new MemoryR2();
const putSnapshot = async entries => {
  const snapshot = communitySnapshot({ entries });
  await isolatedBucket.put(snapshotKey, snapshot.body, { customMetadata:snapshot.metadata });
};
const groupRead = async () => (await community({ env:{STRINGS_BUCKET:isolatedBucket},
  request:new Request(origin+'/api/community?view=returns&codexId=book&entryId=a&entryId=b&entryId=b') })).json();
const expectedGroup = JSON.parse(JSON.stringify(returnEntries(sourcePosts, 'book', ['a','b'])));
assert.equal(expectedGroup[0].images[0].file, oldFilename);
const urls = ['javascript:void(0)', 'blob:https://media.invalid/example', '../other.jpg', '/unrelated/image.png',
  'https://name@media.invalid/x.jpg', '//media.invalid/example.jpg', '/r2/community/img/example/1.jpg'];
assert.deepEqual(returnEntries([{...sourcePosts[0],images:urls}], 'book', 'a')[0].images.map(image => image.file),
  ['', '', '', '', '', 'https://media.invalid/example.jpg', '/r2/community/img/example/1.jpg']);
await isolatedBucket.put(snapshotKey, JSON.stringify({ entries:sourcePosts }));
assert.deepEqual((await groupRead()).entries, expectedGroup, 'legacy snapshot without a return index');
const earlier = communitySnapshot({ entries:sourcePosts });
delete earlier.metadata.returnIndexVersion;
await isolatedBucket.put(snapshotKey, earlier.body, { customMetadata:earlier.metadata });
const oldReads = [];
const getSnapshot = isolatedBucket.get.bind(isolatedBucket);
isolatedBucket.get = (key, options) => { oldReads.push(options?.range || null); return getSnapshot(key, options); };
assert.deepEqual((await groupRead()).entries, expectedGroup);
assert.ok(oldReads.includes(null), 'older compact rows are rebuilt from the same snapshot');
isolatedBucket.get = getSnapshot;
await putSnapshot(sourcePosts);
assert.deepEqual((await groupRead()).entries, expectedGroup);
// Replace the snapshot after the index read. Both ranges must fall back to the current object.
isolatedBucket.afterGet = async () => {
  isolatedBucket.afterGet = null;
  await putSnapshot([sourcePosts[1]]);
};
assert.deepEqual((await groupRead()).entries, [expectedGroup[1]]);
const fetchBefore = globalThis.fetch;
const legacy = crypto.randomUUID();
await seedRecord(env, 'community', 'hidden', {
  id: legacy, title: '历史隐藏稿', prompt: 'rain', images: [], publishedAt: 0,
});
assert.equal((await settings('publish', { id: legacy, status: 'hidden' })).status, 200);
assert.equal((await browse('')).entries.find(entry => entry.id === legacy).firstPublishedAt, 0);
const sparse = crypto.randomUUID();
await seedRecord(env, 'community', 'pending', {
  id: sparse, prompt: 'legacy shared', negative: 'legacy negative', characterPrompts: [{ prompt: 'shared role' }],
  codexConsentVersion: 1, codexConsentAt: 1, images: [{ file: 'first.jpg', negative: 'own negative' }, { file: 'second.jpg' }],
});
assert.equal((await settings('approve', { id: sparse, edits: { coverIndex: 1, prompt: 'edited shared', negative: '', nominate: true } })).status, 200);
const sparseItem = (await browse('')).entries.find(row => row.id === sparse);
assert.equal(sparseItem.prompt, 'edited shared');
assert.equal(sparseItem.images[0].negative, '');
const sparseNominee = (await nominations()).items.find(row => row.id === sparse);
assert.deepEqual(promptValues(sparseNominee), [['edited shared', '', sparseItem.characterPrompts], [undefined, undefined, undefined]],
  '历史首图可回退审核词，未记参数的后续图不能伪装成可校验的原图');
const crossover = crypto.randomUUID();
const legacyForm = { title: 'two images', submitter: '', prompt: 'shared', negative: 'shared negative', category: '场景',
  tags: '', comment: 'updated note', adminNote: '', nsfw: false, coverIndex: 1 };
await seedRecord(env, 'community', 'pending', {
  id: crossover, title: legacyForm.title, prompt: legacyForm.prompt, negative: legacyForm.negative,
  images: [{ file: 'first.jpg', rawTag: 'first only', negative: '' }, { file: 'second.jpg', rawTag: 'second', negative: 'second negative' }],
});
// 9b4b7c0 的审核表单仅换封面和说明也会回送这两个未改过的顶层字段。
assert.equal((await settings('approve', { id: crossover, edits: legacyForm })).status, 200);
const current = async () => (await browse('')).entries.find(row => row.id === crossover);
const change = edits => settings('update', { id: crossover, status: 'approved', edits });
const preserved = [['first only', '', undefined], ['second', 'second negative', undefined]];
assert.deepEqual(promptValues(await current()), preserved);
assert.equal((await change({ ...legacyForm, prompt: '  shared\n', negative: 'shared negative\r\n' })).status, 200);
assert.deepEqual(promptValues(await current()), preserved, '旧端提交的等价空白不能擦掉首图');
assert.equal((await change({ ...legacyForm, negative: 'legacy correction' })).status, 200);
assert.deepEqual(promptValues(await current()), [['first only', 'legacy correction', undefined], preserved[1]]);
assert.equal((await change({ editFirstImagePrompts: true, prompt: 'shared' })).status, 200);
assert.deepEqual(promptValues(await current()), [['shared', 'legacy correction', undefined], preserved[1]],
  '新版可明确将首图改成现有顶层值');
let sends = 0;
try {
  globalThis.fetch = async () => { sends++; return Response.json({ ok: true }); };
  const relay = { ...env, FEEDBACK_RELAY_URL: 'https://local.invalid', FEEDBACK_RELAY_SECRET: 'fixture' };
  await Promise.all([queueCommunityNotification(relay, first), queueCommunityNotification(relay, first)]);
  await queueCommunityNotification(relay, first);
  assert.equal(sends, 1);
} finally { globalThis.fetch = fetchBefore; }
// 提示词上限 8000 字：旧版在 2000 字处截断过长提示词；现在约 5000 字照原样存下，超过 8000 字拒收。
const longPrompt = Array(1000).fill('tag').join(', ');
const longPost = await post(crypto.randomUUID(), '1', { prompt: longPrompt });
assert.equal(longPost.status, 201);
const longId = (await longPost.json()).id;
assert.equal((await findCommunityRecord(env, longId)).record.prompt, longPrompt);
assert.equal((await post(crypto.randomUUID(), '1', { prompt: 'a'.repeat(8001) })).status, 400);
assert.equal((await post(crypto.randomUUID(), '1', { characterPrompts: JSON.stringify([{ prompt: 'b'.repeat(8001) }]) })).status, 400);

const retryCredit = { submitter: '测试署名', authorUrl: 'https://creator.test/profile' };
const anonymous = await (await post(crypto.randomUUID(), '1', retryCredit)).json();
assert.equal((await settings('approve', { id: anonymous.id })).status, 200);
const publicWork = async () => (await browse('')).entries.find(row => row.id === anonymous.id);
const save = env.STRINGS_BUCKET.put.bind(env.STRINGS_BUCKET);
try {
  env.STRINGS_BUCKET.put = (name, ...args) => {
    if (name === 'community/community.json') throw new Error('fixture unavailable');
    return save(name, ...args);
  };
  assert.equal(await anonymizeSubmission(env, await findCommunityRecord(env, anonymous.id)), true);
  await assert.rejects(rebuildCommunityAfterWrite(env), { publicSyncFailed: true });
  // 已迁移的 D1 在快照修复前先隐藏带旧署名的作品。旧 R2 与未迁移 D1 仍读上次成功的快照。
  if (TEST_STORE === 'd1') assert.equal(await publicWork(), undefined);
  else assert.equal((await publicWork()).submitter, retryCredit.submitter);
} finally { env.STRINGS_BUCKET.put = save; }
assert.equal(await anonymizeSubmission(env, await findCommunityRecord(env, anonymous.id)), true,
  '匿名已落库而公开列表尚未重建时，重试仍要求重建');
await rebuildCommunityAfterWrite(env);
assert.equal((await publicWork()).submitter, '');
assert.equal((await settings('update', { id: anonymous.id, status: 'approved', edits: { ...retryCredit, category: '服装穿搭' } })).status, 200);
assert.deepEqual((await publicWork()).category, ['服装穿搭']);
assert.equal((await settings('update', { id: anonymous.id, status: 'approved', edits: { ...retryCredit, category: '人物' } })).status, 200);
assert.deepEqual((await publicWork()).category, ['整图分享'], '旧分类人物应归入整图分享');
assert.equal((await publicWork()).submitter, '');
assert.equal((await publicWork()).authorUrl, '');

// 有摘要索引时，候选不读公开稿正文。遗留格式的批准稿也应出现在提示中。
const bucket = env.STRINGS_BUCKET;
const legacyHash = 'a'.repeat(64);
const legacyMatch = crypto.randomUUID();
await seedRecord(env, 'community', 'approved', {
  id: legacyMatch, images: [{ file: 'matching.jpg', contentHash: legacyHash }],
});
const pendingMatch = crypto.randomUUID();
await seedRecord(env, 'community', 'pending', {
  id: pendingMatch, images: [{ file: 'matching.jpg', contentHash: legacyHash }],
});
await rebuildCommunityAfterWrite(env);
const get = bucket.get.bind(bucket);
let readApprovedLegacy = 0;
bucket.get = (name, ...args) => {
  if (name === `community/approved/${legacyMatch}.json`) readApprovedLegacy++;
  return get(name, ...args);
};
const pendingRows = async () => (await (await call(adminGet, '/api/admin/community?status=pending', null, env.ADMIN_TOKEN, {})).json()).items;
const match = rows => rows.find(row => row.id === pendingMatch).duplicateImages;
try {
  assert.deepEqual(match(await pendingRows()), [{ index: 0, ids: [legacyMatch] }]);
  assert.equal(readApprovedLegacy, 0);
  // D1 存储下查重直接查图片摘要表，没有加密索引可测。
  if (TEST_STORE === 'd1') throw Object.assign(new Error(), { skipped: true });
  const snapshot = await bucket.head('community/community.json');
  const hintKey = `community/review-hints/v1/${snapshot.customMetadata.reviewHints}.bin`;
  const index = await bucket.get(hintKey);
  assert.equal(new TextDecoder().decode(index.body).includes(legacyHash), false, '公网桶意外可读时也只有密文');
  await bucket.delete(hintKey);
  assert.deepEqual(match(await pendingRows()), [{ index: 0, ids: [legacyMatch] }]);
  assert.equal(readApprovedLegacy, 1, '旧聚合或缺失索引保留原有查重提示');
} catch (error) {
  if (!error.skipped) throw error;
} finally { bucket.get = get; }
console.log('community hub moderation, private ownership, activity, consent, retries and notification: PASS');

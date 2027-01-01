// 后台「合并为套图」与「拆回」（functions/_community-merge.js，经 /api/admin/v2）：
// 预览与各条拦截、合并后的记录形态与图片副本、点赞按设备去重和墓碑、事件表不留假增减、版本冲突整批回滚并收回副本、
// 来源稿的锁、公开列表别名、分享卡跳转、作者回执，拆回后全部复原，以及套图永久删除后来源解锁；
// 未关联账号的早期稿（署名提示、关联到作者账号、拆回时解除）、匿名稿不因合并公开作者、张数上限。
// 只用内存 R2 与 SQLite，不联网、不写生产。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { freezeClock, restoreClock, makeAccountEnv, signInAs, now } from './account-test-harness.mjs';
import { importStatements, readRecord, commitCommunityBatch } from '../functions/_store.js';
import { linkSubmissions, accountSubmission } from '../functions/_account-submissions.js';
import { setCommunityLike } from '../functions/_engagements.js';
import { ownerReceipt } from '../functions/_community-owner.js';
import { findCommunityRecord, normalizeCommunityRecord } from '../functions/_lib.js';
import { renderShareResponse } from '../functions/_share.js';
import { MERGE_IMAGE_LIMIT } from '../functions/_community-merge.js';
import { onRequestGet as v2Get, onRequestPost as v2Post } from '../functions/api/admin/v2/[[path]].js';
import { onRequestGet as communityGet } from '../functions/api/community.js';

const EXTRA = await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql', '0010_admin_ops.sql',
  '0011_community_merge.sql');

freezeClock(Date.UTC(2026, 11, 14, 4, 0, 0));
const bucket = new MemoryR2();
const env = makeAccountEnv({
  STRINGS_BUCKET: bucket,
  STRINGS_PUBLIC_BASE: 'https://cdn.example.test',
  ADMIN_TOKEN: 'test-token',
  COMMUNITY_DB: storeDb('d1', EXTRA),
  COMMUNITY_LIKES_ENABLED: 'true',
  ENGAGEMENT_COOKIE_SECRET: 'engagement-test-secret-0123456789abcdef',
  RATE_LIMIT_SALT: 'rate-salt',
  ACCOUNT_UID_RANGE: '10001-10100',
  ACCOUNT_SUBMISSION_CATALOG: 'production',
});
const db = env.COMMUNITY_DB;

let seq = 0;
const ids = {};
function id(name) {
  ids[name] ||= `0000${String(++seq).padStart(4, '0')}-aaaa-4bbb-8ccc-${String(seq).padStart(12, '0')}`;
  return ids[name];
}

const bytes = (name, index, kind) => new TextEncoder().encode(`${name}-${index}-${kind}`);

async function seed(name, status, fields = {}, imageCount = 1) {
  const sid = id(name);
  const images = fields.images || Array.from({ length: imageCount }, (_, index) => ({
    key: `community/img/${sid}/${index + 1}.webp`, origKey: `community/img/${sid}/${index + 1}.orig.png`,
    width: 832, height: 1216, params: { source: 'NovelAI', via: 'text', verified: true },
  }));
  for (const [index, image] of images.entries()) {
    await bucket.put(image.key, bytes(name, index, 'webp'), { httpMetadata: { contentType: 'image/webp' } });
    if (image.origKey) await bucket.put(image.origKey, bytes(name, index, 'png'), { httpMetadata: { contentType: 'image/png' } });
  }
  const record = {
    id: sid, status, title: name, prompt: `prompt ${name}`, negative: `neg ${name}`, category: ['画风'],
    createdAt: now(), updatedAt: now(), publishedAt: status === 'approved' ? now() : 0,
    firstPublishedAt: status === 'approved' ? now() : 0, submitter: 'magnum', ...fields, images,
  };
  await db.batch(importStatements(env, 'community', { id: sid, status, revision: 1, record }));
  return sid;
}

function ctx(method, path, { body, query = '' } = {}) {
  const headers = { authorization: 'Bearer test-token' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return {
    env,
    params: { path: path.split('/') },
    request: new Request(`https://admin.example.test/api/admin/v2/${path}${query ? `?${query}` : ''}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }),
  };
}

async function call(method, path, options = {}) {
  const response = await (method === 'GET' ? v2Get : v2Post)(ctx(method, path, options));
  return { status: response.status, body: await response.json() };
}

async function ok(method, path, options) {
  const result = await call(method, path, options);
  assert.equal(result.status, 200, `${method} ${path}: ${JSON.stringify(result.body)}`);
  return result.body;
}

const preview = list => call('GET', 'merge-preview', { query: list.map(one => `id=${one}`).join('&') });
const record = async sid => (await readRecord(env, 'community', sid))?.record;
const likers = sid => db.rows("SELECT actor_id FROM engagements WHERE scope = 'community' AND kind = 'like' AND item_id = ? ORDER BY actor_id", sid)
  .map(row => row.actor_id);
const likeCount = sid => db.rows("SELECT like_count FROM engagement_stats WHERE item_id = ?", sid)[0]?.like_count || 0;
const eventCount = () => db.rows('SELECT COUNT(*) AS n FROM engagement_events')[0].n;
const tombstoned = sid => db.rows('SELECT 1 FROM engagement_tombstones WHERE item_id = ?', sid).length === 1;
const copiesUnder = sid => [...bucket.objects.keys()].filter(key => key.startsWith(`community/img/${sid}/m`));
const like = (sid, actor, at) => db.sqlite.prepare(
  "INSERT INTO engagements (scope, item_id, kind, actor_id, created_at) VALUES ('community', ?, 'like', ?, ?)").run(sid, actor, at);
const lastOp = () => db.rows('SELECT action, target, summary FROM admin_ops ORDER BY id DESC LIMIT 1')[0];

async function readPublic() {
  const response = await communityGet({ env, request: new Request('https://site.example.test/api/community') });
  return response.json();
}

try {
  const alice = await signInAs(env, 'alice@example.com');
  const bob = await signInAs(env, 'bob@example.com');
  const t = now();

  /* ---- 种子：A 最早，B 两张（第 2 张有自己的正向）且是精选，C 有说明和标签 ---- */
  const A = await seed('画风A', 'approved', { createdAt: t - 3000, firstPublishedAt: t - 2900,
    returnOnly: true, matchedStyle: true, refEntry: { codexId: 'artist_nai5_personal', entryId: 'demo_sample' },
    characterPrompts: [{ label: 'char1', prompt: 'char A' }] });
  const B = await seed('画风B', 'approved', { createdAt: t - 2000, firstPublishedAt: t - 3500, comment: 'B 的说明',
    tags: ['tagB'], featured: true, featuredAt: t - 100, model: 'Anima',
    images: [
      { key: `community/img/${id('画风B')}/1.webp`, origKey: `community/img/${id('画风B')}/1.orig.png`, width: 832, height: 1216,
        model: 'Anima', checkpoint: 'Anima Base v1.0' },
      { key: `community/img/${id('画风B')}/2.webp`, origKey: `community/img/${id('画风B')}/2.orig.png`, width: 1216, height: 832,
        rawTag: 'per image B2', negative: 'neg B2' },
    ] });
  const C = await seed('画风C', 'approved', { createdAt: t - 1000, comment: 'C 的说明', tags: ['tagC'], model: 'NAI v5' });
  const D = await seed('别人的', 'approved', { createdAt: t - 900 });
  const E = await seed('没关联', 'approved', { createdAt: t - 800 });
  const F = await seed('NSFW稿', 'approved', { createdAt: t - 700, nsfw: true });
  const G = await seed('修改待审', 'approved', { createdAt: t - 600,
    amendment: { id: 'am1', state: 'pending', at: t - 500, fields: { title: '新标题' } } });
  const H = await seed('很多图', 'approved', { createdAt: t - 500 }, 23);
  const P = await seed('待审稿', 'pending', { createdAt: t - 400 });
  await linkSubmissions(env, [A, B, C, F, G, H, P], alice.userId, 'submit');
  await linkSubmissions(env, [D], bob.userId, 'submit');

  // 喜欢：x 点了 A 和 B，y 点了 B，z 点了 C。合并后去重剩 3。
  like(A, 'actor-x', t - 2800);
  like(B, 'actor-x', t - 1900);
  like(B, 'actor-y', t - 1800);
  like(C, 'actor-z', t - 900);
  const eventsBefore = eventCount();

  /* ---- 预览与拦截 ---- */
  {
    const data = (await preview([C, A, B])).body;
    assert.equal(data.ok, true, JSON.stringify(data));
    assert.equal(data.targetId, A, '留下最早那篇');
    assert.deepEqual(data.members.map(item => item.id), [A, B, C], '按投稿时间排');
    assert.deepEqual(data.problems, []);
    assert.deepEqual(data.likes, { total: 4, merged: 3 });
    assert.equal(data.members[0].effectiveImages[0].rawTag, 'prompt 画风A', '缺省的逐图正向从顶层补齐');
    assert.equal(data.members[1].effectiveImages[1].rawTag, 'per image B2');
    assert.equal(data.members[0].owner.uid > 0, true, '带所属账号');

    const problems = async list => (await preview(list)).body.problems.join('\n');
    assert.match(await problems([A, D]), /不是同一个账号/);
    assert.match(await problems([A, F]), /常规区和 NSFW 区/);
    assert.match(await problems([A, G]), /有待审的修改/);
    assert.match(await problems([A, B, H]), /合并后有 26 张图，超过 25 张上限/);
    assert.match(await problems([A, P]), /不是已公开的稿/);
    assert.equal((await preview([A])).status, 400, '至少两篇');

    const refused = await call('POST', 'merge', { body: { ids: [A, D] } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.problems.join(''), /不是同一个账号/);
    assert.equal((await record(A)).merge, undefined, '被拦下的合并不动记录');
  }

  /* ---- 版本冲突：复制图片期间有一篇被改，整批回滚、副本收回 ---- */
  {
    let bumped = false;
    bucket.afterGet = async key => {
      if (!bumped && key.startsWith(`community/img/${C}/`)) {
        bumped = true;
        db.sqlite.prepare('UPDATE submissions SET revision = revision + 1 WHERE id = ?').run(C);
      }
    };
    const conflict = await call('POST', 'merge', { body: { ids: [A, B, C], cover: { id: B, index: 1 } } });
    bucket.afterGet = null;
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.deepEqual(copiesUnder(A), [], '没提交就收回复制的图');
    assert.equal((await record(A)).images.length, 1);
    assert.equal((await readRecord(env, 'community', B)).status, 'approved');
    assert.deepEqual(likers(B), ['actor-x', 'actor-y'], '点赞也没动');
    assert.equal(eventCount(), eventsBefore);
  }

  // 底层：一批里任一条版本已变，其它记录也不写。
  {
    const staleA = await readRecord(env, 'community', A);
    const freshB = await readRecord(env, 'community', B);
    db.sqlite.prepare('UPDATE submissions SET revision = revision + 1 WHERE id = ?').run(A);
    await assert.rejects(commitCommunityBatch(env, {
      writes: [{ found: staleA, status: 'approved', record: { ...staleA.record, title: 'X' } },
        { found: freshB, status: 'approved', record: { ...freshB.record, title: 'Y' } }],
      log: { action: 'test', summary: 'test' },
    }), error => error.status === 409 && error.canonicalNotAttempted === true);
    assert.equal((await record(B)).title, '画风B', '同批的另一条也没写');
  }

  /* ---- 合并 ---- */
  const merged = await ok('POST', 'merge', { body: { ids: [C, A, B], cover: { id: B, index: 1 }, title: '合并后的画风' } });
  {
    assert.equal(merged.item.id, A);
    assert.deepEqual(merged.items.map(item => item.id), [A, B, C]);
    for (const item of merged.items) assert.equal(item.reviewVersion, 'r' + (await readRecord(env, 'community', item.id)).revision);
    assert.deepEqual(merged.item.merge.sources.map(source => source.id), [B, C]);
    assert.equal(merged.item.merge.backup, undefined, '后台条目不带备份');

    const target = await record(A);
    assert.equal(target.title, '合并后的画风');
    assert.equal(target.comment, 'B 的说明', '说明取封面所在那篇');
    assert.deepEqual(target.tags, ['tagB']);
    assert.equal(target.images.length, 4);
    assert.equal(target.coverIndex, 2, '封面是 B 的第 2 张');
    assert.equal(target.perImagePrompts, true);
    assert.equal(target.prompt, 'prompt 画风A', '顶层仍是首图那组');
    assert.equal(target.featured, true);
    assert.equal(target.returnOnly, undefined, '混合套图保留绘集展示');
    assert.equal(target.featuredAt, t - 100);
    assert.equal(target.firstPublishedAt, t - 3500, '首次公开取最早');
    assert.deepEqual(target.images.map(image => image.rawTag), ['prompt 画风A', 'prompt 画风B', 'per image B2', 'prompt 画风C']);
    assert.deepEqual(target.images.map(image => image.negative), ['neg 画风A', 'neg 画风B', 'neg B2', 'neg 画风C']);
    assert.deepEqual(target.images[0].characterPrompts, [{ label: 'char1', prompt: 'char A', negative: '' }]);
    assert.deepEqual(target.images.map(image => [image.model, image.checkpoint]),
      [[undefined, undefined], ['Anima', 'Anima Base v1.0'], [undefined, undefined], ['NAI v5', undefined]], '没写模型的图不借别张的');
    assert.equal(target.images[0].key, `community/img/${A}/1.webp`, '留下那篇的图不动');
    for (const image of target.images.slice(1)) {
      assert.match(image.key, new RegExp(`^community/img/${A}/m[0-9a-f]{8}-\\d\\.webp$`));
      assert.match(image.origKey, new RegExp(`^community/img/${A}/m[0-9a-f]{8}-\\d\\.orig\\.png$`));
    }
    assert.deepEqual(new TextDecoder().decode(bucket.objects.get(target.images[2].key)), '画风B-1-webp', '副本字节相同');
    assert.equal(bucket.metas.get(target.images[2].origKey).contentType, 'image/png');
    assert.ok(bucket.objects.has(`community/img/${B}/2.webp`), '原目录的图保留');

    for (const [sid, title] of [[B, '画风B'], [C, '画风C']]) {
      const found = await readRecord(env, 'community', sid);
      assert.equal(found.status, 'deleted');
      assert.equal(found.record.title, title);
      assert.deepEqual({ ...found.record.mergedInto, at: 0 }, { id: A, title: '合并后的画风', at: 0, count: 3 });
      assert.equal(found.record.withdrawnAt, undefined, '不是作者撤回');
    }

    assert.deepEqual(likers(A), ['actor-x', 'actor-y', 'actor-z'], '同一设备只算一个');
    assert.deepEqual(likers(B), []);
    assert.equal(likeCount(A), 3);
    assert.equal(likeCount(B), 0);
    assert.ok(tombstoned(B) && tombstoned(C));
    assert.deepEqual(db.rows('SELECT source_id, actor_id, target_created FROM engagement_merge_likes ORDER BY source_id, actor_id'), [
      { source_id: B, actor_id: 'actor-x', target_created: 0 },
      { source_id: B, actor_id: 'actor-y', target_created: 1 },
      { source_id: C, actor_id: 'actor-z', target_created: 1 }]);
    assert.equal(eventCount(), eventsBefore, '挪赞不留假的增减事件');
    assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_merge_marks')[0].n, 0);
    assert.equal((await setCommunityLike(env, B, 'actor-late', true)).tombstoned, true, '合并后迟到的赞被挡住');
    assert.deepEqual(lastOp(), { action: 'merge', target: A, summary: '合并「画风A」「画风B」「画风C」为套图「合并后的画风」' });
  }

  /* ---- 公开列表、分享卡、作者回执 ---- */
  {
    const data = await readPublic();
    assert.deepEqual(data.entries.filter(entry => [A, B, C].includes(entry.id)).map(entry => entry.id), [A]);
    assert.deepEqual(data.entryAliases, { [B]: A, [C]: A });
    const entry = data.entries.find(one => one.id === A);
    assert.equal(entry.images.length, 4);
    assert.equal(entry.coverIndex, 2);
    assert.equal(entry.likeCount, 3);
    assert.equal(entry.images[2].rawTag, 'per image B2');

    const shell = '<!doctype html><html><head><title>首页</title></head><body></body></html>';
    const shareEnv = { ...env,
      ATLAS_DATA_BUCKET: { get: async () => { throw new Error('unexpected immutable dataset read'); } },
      ATLAS_DATA_HOSTS: 'site.example.test',
      ASSETS: { fetch: async () => new Response(shell) } };
    const response = await renderShareResponse({ env: shareEnv, request: new Request(`https://site.example.test/share/community/${B}`) });
    const html = await response.text();
    assert.match(html, /合并后的画风 · 社区绘集/);
    assert.ok(html.includes(`/share/community/${A}`), '旧 ID 的分享卡指向套图');

    const receipt = ownerReceipt(await readRecord(env, 'community', B));
    assert.equal(receipt.status, 'merged');
    assert.deepEqual(receipt.mergedInto, { id: A, title: '合并后的画风', count: 3 });
    const mine = await accountSubmission(env, await findCommunityRecord(env, B));
    assert.equal(mine.thumbnail, `https://cdn.example.test/community/img/${B}/1.webp`, '「我的投稿」里仍显示自己原来的封面');
    const sourceB = await findCommunityRecord(env, B);
    const withdrawn = { ...sourceB, record: { ...sourceB.record, withdrawnAt: now() } };
    assert.equal((await accountSubmission(env, withdrawn)).thumbnail, '', '撤回的稿不给封面');
  }

  /* ---- 来源的锁、不能再合 ---- */
  {
    const expectedReviewVersion = (await ok('GET', 'submission', { query: `id=${B}` })).item.reviewVersion;
    for (const action of ['restore', 'publish', 'purge']) {
      const result = await call('POST', `submissions/${action}`, { body: { id: B, status: 'deleted', expectedReviewVersion } });
      assert.equal(result.status, 409, `${action}: ${JSON.stringify(result.body)}`);
      assert.match(result.body.error, /已合并进套图「合并后的画风」/);
    }
    assert.equal((await ok('GET', 'submission', { query: `id=${B}` })).item.mergeLocked, true, '后台条目标出被锁');
    assert.equal((await ok('GET', 'submission', { query: `id=${A}` })).item.mergeLocked, undefined);
    const batch = await ok('POST', 'submissions/batch', { body: { action: 'restore', ids: [B, C], status: 'deleted' } });
    assert.equal(batch.failed.length, 2);
    assert.match((await preview([A, H])).body.problems.join(''), /已经是合并出来的套图/);
    assert.match((await preview([B, H])).body.problems.join(''), /已经合并进别的套图/);
  }

  // 合并后新点的赞，拆回时留在套图上。
  await setCommunityLike(env, A, 'actor-new', true);
  const eventsBeforeSplit = eventCount();
  const copied = copiesUnder(A);
  assert.equal(copied.length, 6);

  /* ---- 拆回 ---- */
  {
    const data = await ok('POST', 'split', { body: { id: A } });
    assert.deepEqual(data.items.map(item => [item.id, item.status]), [[A, 'approved'], [B, 'approved'], [C, 'approved']]);
    for (const item of data.items) assert.equal(item.reviewVersion, 'r' + (await readRecord(env, 'community', item.id)).revision);
    const target = await record(A);
    assert.equal(target.title, '画风A');
    assert.equal(target.images.length, 1);
    assert.equal(target.coverIndex, 0);
    assert.equal(target.featured, false);
    assert.equal(target.returnOnly, true, '拆回还原展示范围');
    assert.equal(target.matchedStyle, true);
    assert.equal(target.featuredAt, undefined);
    assert.equal(target.firstPublishedAt, t - 2900);
    assert.equal(target.merge, undefined);
    assert.equal(target.perImagePrompts, false);
    for (const sid of [B, C]) {
      const found = await readRecord(env, 'community', sid);
      assert.equal(found.status, 'approved');
      assert.equal(found.record.mergedInto, undefined);
      assert.equal(found.record.deletedAt, 0);
    }
    assert.equal((await record(B)).featured, true, '来源自己的精选原样回来');
    assert.deepEqual(likers(A), ['actor-new', 'actor-x']);
    assert.deepEqual(likers(B), ['actor-x', 'actor-y']);
    assert.deepEqual(likers(C), ['actor-z']);
    assert.ok(!tombstoned(B) && !tombstoned(C));
    assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_merge_likes')[0].n, 0);
    assert.equal(eventCount(), eventsBeforeSplit, '拆回也不留假的增减事件');
    assert.deepEqual(copiesUnder(A), [], '复制出来的图删掉');
    assert.ok(bucket.objects.has(`community/img/${B}/2.orig.png`));
    assert.equal((await readPublic()).entryAliases, undefined);
    assert.match(lastOp().summary, /^拆回套图「合并后的画风」为 3 篇$/);
    assert.equal((await call('POST', 'split', { body: { id: A } })).status, 409, '已经拆过');
  }

  /* ---- 套图被永久删除后，来源解锁、恢复时去掉合并标记 ---- */
  {
    await ok('POST', 'merge', { body: { ids: [A, C], cover: { id: A, index: 0 } } });
    assert.equal((await call('POST', 'submissions/restore', { body: { id: C } })).status, 409);
    await ok('POST', 'submissions/purge', { body: { id: A } });
    assert.equal((await readRecord(env, 'community', A)).deleted, true);
    assert.deepEqual(copiesUnder(A), []);
    assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_merge_likes WHERE target_id = ?', A)[0].n, 0);
    assert.equal((await ok('GET', 'submission', { query: `id=${C}` })).item.mergeLocked, undefined, '套图删掉后解锁');
    const restored = await ok('POST', 'submissions/restore', { body: { id: C } });
    assert.equal(restored.item.status, 'hidden');
    assert.equal((await record(C)).mergedInto, undefined);
  }

  /* ---- 没关联账号的早期稿 ---- */
  {
    const owner = sid => env.USER_DB.rows('SELECT user_id, via FROM submission_owners WHERE submission_id = ?', sid)[0] || null;
    const publicEntry = async sid => (await readPublic()).entries.find(entry => entry.id === sid);
    const aliceUid = env.USER_DB.rows('SELECT uid FROM account_numbers WHERE user_id = ?', alice.userId)[0].uid;
    const O1 = await seed('早期一', 'approved', { createdAt: t - 9000, submitter: '薯条' }, 2);
    const O2 = await seed('早期二', 'approved', { createdAt: t - 8000, submitter: '薯条' });
    const O3 = await seed('早期三', 'approved', { createdAt: t - 7000, submitter: '' });
    const N = await seed('登录后投', 'approved', { createdAt: t - 6000, accountByline: true, submitter: '' });
    const anon = await seed('登录匿名', 'approved', { createdAt: t - 5000, anonymous: true, submitter: '' });
    const gone = await seed('已注销', 'approved', { createdAt: t - 4500, anonymizedAt: t - 10 });
    await linkSubmissions(env, [N, anon], alice.userId, 'submit');
    env.USER_DB.sqlite.prepare("INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, '阿丽', 1)").run(alice.userId);

    // 都没关联、署名相同：只提示核对作者；合并后仍不属于任何账号。
    let data = (await preview([O1, O2])).body;
    assert.deepEqual(data.problems, []);
    assert.deepEqual(data.notes, ['「早期一」「早期二」没有关联账号，核对是不是同一位作者']);
    let result = await ok('POST', 'merge', { body: { ids: [O1, O2] } });
    assert.equal(result.item.images.length, 3);
    assert.equal(owner(O1), null);
    assert.equal((await publicEntry(O1)).submitter, '薯条');
    await ok('POST', 'split', { body: { id: O1 } });

    // 署名不同：列出各篇署名和合并后显示谁。
    data = (await preview([O1, O3])).body;
    assert.deepEqual(data.problems, []);
    assert.deepEqual(data.notes.slice(1), ['各篇署名：「早期一」薯条，「早期三」匿名', '合并后的署名跟留下的那篇：薯条']);

    // 和已关联账号的稿合：留下那篇关联到这个账号，用账号署名；提交没成就收回关联。
    data = (await preview([O1, N])).body;
    assert.deepEqual(data.problems, []);
    assert.deepEqual(data.notes, ['「早期一」没有关联账号，核对是不是同一位作者', `各篇署名：「早期一」薯条，「登录后投」阿丽（UID ${aliceUid}）`,
      `留下的「早期一」会关联到账号 阿丽（UID ${aliceUid}），套图用这个账号署名，拆回时解除`]);
    bucket.afterGet = async key => {
      if (!key.startsWith(`community/img/${N}/`)) return;
      bucket.afterGet = null;
      db.sqlite.prepare('UPDATE submissions SET revision = revision + 1 WHERE id = ?').run(N);
    };
    assert.equal((await call('POST', 'merge', { body: { ids: [O1, N] } })).status, 409);
    assert.equal(owner(O1), null, '没合成就不留关联');
    assert.deepEqual(copiesUnder(O1), []);
    result = await ok('POST', 'merge', { body: { ids: [O1, N] } });
    assert.equal(result.item.owner.uid, aliceUid);
    assert.deepEqual(owner(O1), { user_id: alice.userId, via: 'admin' });
    assert.equal((await publicEntry(O1)).authorUid, aliceUid, '套图用账号署名');
    result = await ok('POST', 'split', { body: { id: O1 } });
    assert.equal(result.warning, undefined);
    assert.equal(owner(O1), null, '拆回时解除关联');
    assert.deepEqual(owner(N), { user_id: alice.userId, via: 'submit' }, '来源自己的关联不动');
    assert.equal((await publicEntry(O1)).submitter, '薯条');

    // 合并期间作者自己认领了这篇：拆回时保留。
    await ok('POST', 'merge', { body: { ids: [O1, N] } });
    env.USER_DB.sqlite.prepare("UPDATE submission_owners SET via = 'claim' WHERE submission_id = ?").run(O1);
    await ok('POST', 'split', { body: { id: O1 } });
    assert.deepEqual(owner(O1), { user_id: alice.userId, via: 'claim' });

    // 登录后选匿名的稿，不能因为合并公开作者；反过来留下的那篇是匿名的，合并后整张匿名。
    assert.match((await preview([O2, anon])).body.problems.join(), /「登录匿名」是作者匿名投的，合进有署名的套图会公开作者/);
    assert.match((await preview([N, anon])).body.problems.join(), /「登录匿名」是作者匿名投的/);
    const late = await seed('后来署名', 'approved', { createdAt: t - 4000, accountByline: true, submitter: '' });
    await linkSubmissions(env, [late], alice.userId, 'submit');
    data = (await preview([anon, late])).body;
    assert.deepEqual(data.problems, []);
    assert.deepEqual(data.notes, [`各篇署名：「登录匿名」匿名，「后来署名」阿丽（UID ${aliceUid}）`, '合并后的署名跟留下的那篇：匿名']);
    assert.match((await preview([O2, gone])).body.problems.join(), /「已注销」的作者已注销账号/);
    env.USER_DB.sqlite.prepare("INSERT INTO account_deletions (user_id, mode) VALUES (?, 'withdraw')").run(alice.userId);
    assert.match((await preview([O2, N])).body.problems.join(), /作者的账号正在注销/);
    env.USER_DB.sqlite.prepare('DELETE FROM account_deletions WHERE user_id = ?').run(alice.userId);
  }

  /* ---- 上限 25 张，和投稿一致 ---- */
  {
    const max = MERGE_IMAGE_LIMIT;
    assert.equal(max, 25);
    const dialog = await readFile(new URL('../admin-ui/src/pages/merge-dialog.js', import.meta.url), 'utf8');
    assert.match(dialog, /MERGE_LIMIT = SUBMISSION_LIMITS\.imageCount;/, '后台按钮和后端用同一个上限');
    const singles = [];
    for (let i = 0; i < max; i += 1) singles.push(await seed(`单图${i + 1}`, 'approved', { createdAt: t - 20000 + i }));
    const result = await ok('POST', 'merge', { body: { ids: singles, cover: { id: singles[max - 1], index: 0 } } });
    assert.equal(result.item.images.length, max);
    assert.equal(result.item.coverIndex, max - 1);
    assert.equal(copiesUnder(singles[0]).length, (max - 1) * 2);
    const entry = (await readPublic()).entries.find(one => one.id === singles[0]);
    assert.deepEqual(entry.images.map(image => image.rawTag), singles.map((_, i) => `prompt 单图${i + 1}`), '每张各带自己的提示词');
    await ok('POST', 'split', { body: { id: singles[0] } });
    assert.deepEqual(copiesUnder(singles[0]), []);
    const extra = await seed('多一张', 'approved', { createdAt: t - 19000 });
    const over = await preview([...singles, extra]);
    assert.equal(over.status, 400);
    assert.match(over.body.error, /一次最多合并 25 篇/);
  }

  /* ---- 开关不是 d1、没跑 0011 ---- */
  {
    const bare = { ...env, COMMUNITY_DB: storeDb('d1', await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql', '0010_admin_ops.sql')) };
    for (const name of ['一', '二']) {
      const sid = id(`bare-${name}`);
      const rec = normalizeCommunityRecord({ id: sid, title: name, prompt: 'p', createdAt: now(), images: [{ key: `community/img/${sid}/1.webp` }] }, 'approved');
      await bare.COMMUNITY_DB.batch(importStatements(bare, 'community', { id: sid, status: 'approved', revision: 1, record: rec }));
    }
    const response = await v2Post({ ...ctx('POST', 'merge', { body: { ids: [id('bare-一'), id('bare-二')] } }), env: bare });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /0011/);
  }

  console.log('community merge backend: PASS');
} finally {
  restoreClock();
}

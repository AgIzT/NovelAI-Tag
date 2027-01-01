// 新后台接口 /api/admin/v2：只在 d1 下可用；总览计数、投稿列表（筛选、排序、分页、搜索、重复图、所属账号）、
// 账号查询、后台关联与解除、操作记录、refEntry 编辑。账号库用真实迁移（含 0006 后台关联）。
import assert from 'node:assert/strict';

import { SqliteD1, readMigrations, readMigrationsFrom } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import { freezeClock, restoreClock, makeAccountEnv, signInAs, now } from './account-test-harness.mjs';
import { importStatements, readRecord } from '../functions/_store.js';
import { writeModerationSettings, moderationDigest } from '../functions/_community-moderation.js';
import { onRequestPost as receiveModeration } from '../functions/api/moderate/community/[[path]].js';
import { linkSubmissions } from '../functions/_account-submissions.js';
import { onRequestGet as v2Get, onRequestPost as v2Post } from '../functions/api/admin/v2/[[path]].js';

const EXTRA = await readMigrations('0001_community_likes.sql', '0010_admin_ops.sql');
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

freezeClock(Date.UTC(2026, 11, 4, 2, 0, 0));
const env = makeAccountEnv({
  STRINGS_BUCKET: new MemoryR2(),
  STRINGS_PUBLIC_BASE: 'https://cdn.example.test',
  ADMIN_TOKEN: 'test-token',
  COMMUNITY_DB: storeDb('d1', EXTRA),
  COMMUNITY_LIKES_ENABLED: 'true',
  ENGAGEMENT_COOKIE_SECRET: 'engagement-test-secret-0123456789abcdef',
  RATE_LIMIT_SALT: 'rate-salt',
  ACCOUNT_UID_RANGE: '10001-10100',
  ACCOUNT_SUBMISSION_CATALOG: 'production',
});

let seq = 0;
const ids = {};
function id(name) {
  ids[name] ||= `0000${String(++seq).padStart(4, '0')}-aaaa-4bbb-8ccc-${String(seq).padStart(12, '0')}`;
  return ids[name];
}

async function seed(name, status, fields = {}, { purged = false } = {}) {
  const record = {
    id: id(name), status, title: fields.title || name, prompt: fields.prompt || `prompt ${name}`,
    category: fields.category || ['随手分享'], createdAt: fields.createdAt || now(), updatedAt: fields.updatedAt || fields.createdAt || now(),
    images: fields.images || [{ key: `community/img/${id(name)}/0.webp`, width: 832, height: 1216 }],
    ...fields,
  };
  await env.COMMUNITY_DB.batch(importStatements(env, 'community', { id: record.id, status, revision: 1, deleted: purged, record: purged ? null : record }));
}

function ctx(method, path, { body, token = 'test-token', query = '', target = env } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  return {
    env: target,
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

const opsSummaries = () => env.COMMUNITY_DB.rows('SELECT summary FROM admin_ops ORDER BY id').map(row => row.summary);

try {
  /* ---- 账号库 0006：在已有归属行的库上重建表，行、catalog 和索引都保留，via 多认一个 admin ---- */
  {
    const legacy = new SqliteD1(await readMigrationsFrom('migrations-users', '0001_accounts.sql', '0002_favorites_sync.sql',
      '0003_account_numbers.sql', '0004_sync_read_costs.sql', '0005_account_deletions.sql'));
    legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES ('s1', 'u1', 1, 'submit', 'production')").run();
    legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES ('s2', 'u1', 2, 'claim', NULL)").run();
    assert.throws(() => legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via) VALUES ('s3', 'u1', 3, 'admin')").run());
    legacy.sqlite.exec(await readMigrationsFrom('migrations-users', '0008_admin_link.sql'));
    assert.deepEqual(legacy.rows('SELECT submission_id, user_id, linked_at, via, catalog FROM submission_owners ORDER BY submission_id'), [
      { submission_id: 's1', user_id: 'u1', linked_at: 1, via: 'submit', catalog: 'production' },
      { submission_id: 's2', user_id: 'u1', linked_at: 2, via: 'claim', catalog: null }]);
    legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via) VALUES ('s3', 'u1', 3, 'admin')").run();
    assert.throws(() => legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via) VALUES ('s4', 'u1', 4, 'other')").run());
    assert.throws(() => legacy.sqlite.prepare("INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES ('s5', 'u1', 5, 'admin', 'x')").run());
    assert.equal(legacy.rows("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'submission_owners_user_idx'")[0].n, 1);
  }

  /* ---- 口令与开关 ---- */
  assert.equal((await call('GET', 'overview', { token: '' })).status, 401);
  assert.equal((await call('GET', 'overview', { token: 'wrong' })).status, 401);
  for (const mode of ['r2', 'freeze']) {
    const other = { ...env, COMMUNITY_DB: storeDb(mode, EXTRA) };
    const response = await v2Get(ctx('GET', 'overview', { target: other }));
    const data = await response.json();
    assert.equal(response.status, 409);
    assert.equal(data.storeMode, mode);
    assert.match(data.error, /切到 D1/);
  }

  /* ---- 种子 ---- */
  const t = now();
  await seed('hold', 'pending', { title: '雨夜霓虹', moderation: { decision: 'hold', reason: '水印' }, createdAt: t - 5000 });
  await seed('early', 'pending', { moderation: { decision: 'approve' }, createdAt: t - 9000 });
  await seed('nsfw', 'pending', { nsfw: true, category: ['画风'], createdAt: t - 8000 });
  await seed('dup', 'pending', { createdAt: t - 7000, ownerDigest: 'f'.repeat(64),
    images: [{ key: `community/img/${id('dup')}/0.webp`, width: 832, height: 1216, contentHash: HASH_A }] });
  await seed('knight', 'approved', { title: '银甲骑士', featured: true, category: ['服装'], updatedAt: t - 100,
    images: [{ key: `community/img/${id('knight')}/0.webp`, width: 832, height: 1216, contentHash: HASH_A },
      { key: `community/img/${id('knight')}/1.webp`, width: 832, height: 1216, contentHash: HASH_B }] });
  await seed('library', 'approved', { title: '星空下的图书馆', nominate: true, category: ['场景'], updatedAt: t - 50 });
  await seed('hidden', 'hidden');
  await seed('rejected', 'rejected', { title: '水彩小镇' });
  await seed('deleted', 'deleted');
  await seed('purged', 'deleted', {}, { purged: true });
  await env.COMMUNITY_DB.batch(importStatements(env, 'feedback', { id: 'fb000001-aaaa-4bbb-8ccc-000000000001', status: 'pending', revision: 1,
    record: { id: 'fb000001-aaaa-4bbb-8ccc-000000000001', status: 'pending', progressStatus: 'unread', type: 'site_bug',
      description: '投稿按钮被导航挡住', contact: 'a7@example.com', createdAt: t - 3000 } }));
  await env.COMMUNITY_DB.batch(importStatements(env, 'feedback', { id: 'fb000002-aaaa-4bbb-8ccc-000000000002', status: 'pending', revision: 1,
    record: { id: 'fb000002-aaaa-4bbb-8ccc-000000000002', status: 'pending', progressStatus: 'investigating', type: 'card_content',
      description: '少了一个右括号', createdAt: t - 2000 } }));
  await env.COMMUNITY_DB.batch(importStatements(env, 'feedback', { id: 'fb000003-aaaa-4bbb-8ccc-000000000003', status: 'resolved', revision: 1,
    record: { id: 'fb000003-aaaa-4bbb-8ccc-000000000003', status: 'resolved', progressStatus: 'completed', type: 'suggestion',
      description: '深色模式搜索框', createdAt: t - 1000 } }));
  env.COMMUNITY_DB.sqlite.prepare(`INSERT INTO engagement_stats (scope, kind, item_id, like_count, updated_at) VALUES ('community', 'like', ?, 7, ?)`)
    .run(id('knight'), t);

  const alice = await signInAs(env, 'alice@example.com');
  const bob = await signInAs(env, 'bob@example.com');
  const gone = await signInAs(env, 'gone@example.com');
  const uid = userId => env.USER_DB.rows('SELECT uid FROM account_numbers WHERE user_id = ?', userId)[0].uid;
  const [aliceUid, bobUid, goneUid] = [alice.userId, bob.userId, gone.userId].map(uid);
  await linkSubmissions(env, [id('early')], alice.userId, 'submit');
  env.USER_DB.sqlite.prepare("INSERT INTO account_deletions (user_id, mode) VALUES (?, 'anonymize')").run(gone.userId);
  env.USER_DB.sqlite.prepare('INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, ?, 1)').run(bob.userId, '小鱼干_50%');

  /* ---- 总览 ---- */
  const overview = await ok('GET', 'overview');
  assert.deepEqual(overview.submissions.counts, { pending: 4, approved: 2, hidden: 1, rejected: 1, deleted: 1 });
  assert.equal(overview.submissions.hold, 1);
  assert.equal(overview.submissions.nsfw, 1);
  assert.equal(overview.submissions.total, 9);
  assert.equal(overview.submissions.categories['服装穿搭'], 1);
  assert.equal(overview.submissions.categories['场景氛围'], 1);
  assert.deepEqual(overview.feedback, { pending: 2, resolved: 1, ignored: 0, unread: 1 });
  assert.equal(overview.likes.available, true);
  assert.equal(overview.likes.top[0].title, '银甲骑士');
  assert.equal(overview.accounts.registered, 3);
  assert.equal(overview.accounts.linked, 1);
  assert.equal(overview.accounts.range.first, 10001);
  assert.equal(overview.accounts.range.remaining, 100 - 3);
  assert.equal(overview.accounts.mail.cap, 300);
  assert.ok(overview.accounts.mail.used >= 3, '三次登录发过三封信');
  assert.equal(overview.moderation.mode, 'off');

  /* ---- 待审列表：转人工在前，其余先投先审；重复图、所属账号 ---- */
  const pending = await ok('GET', 'submissions', { query: 'status=pending' });
  assert.deepEqual(pending.items.map(item => item.id), [id('hold'), id('early'), id('nsfw'), id('dup')]);
  assert.equal(pending.total, 4);
  assert.equal(pending.nextOffset, null);
  assert.equal(pending.counts.approved, 2);
  const dup = pending.items.find(item => item.id === id('dup'));
  assert.deepEqual(dup.duplicateImages, [{ index: 0, ids: [id('knight')] }]);
  assert.equal(pending.duplicates[id('knight')].title, '银甲骑士');
  assert.equal(dup.hasOwnerToken, true);
  assert.equal(dup.images[0].contentHash, undefined, '摘要不发给前端');
  assert.equal(dup.ownerDigest, undefined);
  const early = pending.items.find(item => item.id === id('early'));
  assert.deepEqual(early.owner, { uid: aliceUid, name: `用户 #${aliceUid}`, named: false, emailMasked: 'al***@example.com', via: 'submit',
    linkedAt: early.owner.linkedAt, deleting: false });
  assert.equal(pending.items.find(item => item.id === id('hold')).owner, null);

  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=pending&nsfw=nsfw' })).items.map(item => item.id), [id('nsfw')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=pending&moderation=none' })).items.map(item => item.id), [id('nsfw'), id('dup')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=pending&category=%E7%94%BB%E9%A3%8E' })).items.map(item => item.id), [id('nsfw')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=approved&category=%E6%9C%8D%E8%A3%85%E7%A9%BF%E6%90%AD' })).items.map(item => item.id), [id('knight')], '新分类筛选应命中库中旧分类服装记录');
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=approved&category=%E5%9C%BA%E6%99%AF%E6%B0%9B%E5%9B%B4' })).items.map(item => item.id), [id('library')], '新分类筛选应命中库中旧分类场景记录');
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=pending&q=%E9%9C%93%E8%99%B9' })).items.map(item => item.id), [id('hold')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=pending&q=50%25' })).items, [], 'LIKE 通配符按字面查');
  const page1 = await ok('GET', 'submissions', { query: 'status=pending&limit=3' });
  assert.equal(page1.items.length, 3);
  assert.equal(page1.nextOffset, 3);
  const page2 = await ok('GET', 'submissions', { query: 'status=pending&limit=3&offset=3' });
  assert.deepEqual(page2.items.map(item => item.id), [id('dup')]);
  assert.equal(page2.nextOffset, null);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=approved' })).items.map(item => item.id), [id('library'), id('knight')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=approved&flag=featured' })).items.map(item => item.id), [id('knight')]);
  assert.deepEqual((await ok('GET', 'submissions', { query: 'status=approved&flag=nominate' })).items.map(item => item.id), [id('library')]);
  // 精选管理以公开时间为准，不随标题编辑或点星改序。筛选计数覆盖其他页签。
  const gallery = (query = '', target = env) => ok('GET', 'submissions', { query: 'status=approved&' + query, target });
  const picks = await gallery('sort=published&flag=unfeatured&limit=1');
  assert.deepEqual(picks.items.map(item => item.id), [id('library')]);
  assert.deepEqual(picks.groups, { all: 2, featured: 1, unfeatured: 1, nominate: 1 });
  assert.equal(picks.total, 1);
  assert.equal(picks.nextOffset, null);
  assert.deepEqual((await gallery('sort=published&flag=featured&q=图书馆')).groups,
    { all: 1, featured: 0, unfeatured: 1, nominate: 1 });
  assert.deepEqual((await gallery('sort=published&category=服装穿搭&nsfw=sfw')).groups,
    { all: 1, featured: 1, unfeatured: 0, nominate: 0 });
  const popular = await gallery('sort=likes&limit=1');
  assert.deepEqual(popular.likes, { [id('knight')]: 7 });
  assert.equal(popular.nextOffset, 1);
  assert.deepEqual((await gallery('sort=likes&offset=1')).likes, { [id('library')]: 0 });
  assert.equal((await gallery('sort=published', { ...env, COMMUNITY_LIKES_ENABLED: 'false' })).likes, undefined);
  assert.equal((await gallery('sort=unknown')).groups, undefined);

  // 精选按整篇筛原图，标签计数与分页只统计符合条件的公开作品。
  {
    const target = { ...env, COMMUNITY_DB: storeDb('d1', EXTRA) };
    const original = (extra = {}) => ({ key: 'sample.webp', origKey: 'source.png',
      params: { source: 'NovelAI', via: 'text', verified: true, ...extra } });
    const upload = { key: 'sample.webp', origKey: 'source.png', model: 'NAI v5', modelBy: 'author' };
    const rows = [
      ['原图单张', [original()], { featured: true }],
      ['原图套图', [original({ via: 'stealth', derived: 'upscale' }), original({ via: 'exif', derived: 'inpaint' })], { nominate: true }],
      ['另一分区', [original({ source: 'ComfyUI' })], { nsfw: true }],
      ['混合套图', [original(), upload], { featured: true }],
      ['封面为上传图', [upload, original()]],
      ['待复检', [original({ via: 'stealth', verified: false })]],
      ['已改动', [original({ tampered: true })]],
      ['手填模型', [upload]],
      ['无效标注', [original({ via: 'unknown' })]],
      ['空套图', []],
      ['已撤回', [original()], { withdrawnAt: t }],
    ];
    for (const [i, [title, images, fields]] of rows.entries()) {
      const key = id('original-' + i);
      const record = { id: key, title, images, status: 'approved', category: ['画风'], publishedAt: t + i, ...fields };
      await target.COMMUNITY_DB.batch(importStatements(target, 'community', { id: key, status: 'approved', record, revision: 1 }));
    }
    const first = await gallery('sort=published&original=1&limit=1', target);
    assert.deepEqual(first.groups, { all: 3, featured: 1, unfeatured: 2, nominate: 1 });
    assert.equal(first.nextOffset, 1);
    assert.equal(first.items[0].title, '另一分区');
    const second = await gallery('sort=published&original=1&limit=1&offset=1', target);
    assert.equal(second.items[0].title, '原图套图');
    const scoped = await gallery('sort=likes&original=1&flag=unfeatured&nsfw=sfw&category=画风&q=原图', target);
    assert.deepEqual(scoped.groups, { all: 2, featured: 1, unfeatured: 1, nominate: 1 });
    assert.deepEqual(scoped.items.map(s => s.title), ['原图套图']);
    assert.equal(scoped.nextOffset, null);
    assert.equal((await gallery('sort=oldest&original=1&flag=featured', target)).items[0].title, '原图单张');
    assert.equal((await gallery('sort=published&original=0', target)).total, rows.length - 1);
    assert.equal((await gallery('original=1', target)).total, rows.length, '原图开关不改变普通审核列表');
  }
  assert.equal((await ok('GET', 'submissions', { query: 'status=pending&sort=likes' })).groups, undefined);
  assert.equal((await call('GET', 'submissions', { query: 'status=nope' })).status, 400);
  assert.equal((await ok('GET', 'submission', { query: `id=${id('dup')}` })).item.duplicateImages[0].ids[0], id('knight'));
  assert.equal((await call('GET', 'submission', { query: `id=${id('purged')}` })).status, 404);

  /* ---- 全局搜索 ---- */
  const found = await ok('GET', 'search', { query: 'q=%E9%93%B6%E7%94%B2' });
  assert.deepEqual(found.submissions.map(item => item.id), [id('knight')]);
  assert.equal((await ok('GET', 'search', { query: 'q=a7%40example.com' })).feedback[0].id, 'fb000001-aaaa-4bbb-8ccc-000000000001');
  assert.equal((await ok('GET', 'search', { query: `q=${bobUid}` })).account.uid, bobUid);
  assert.equal((await ok('GET', 'search', { query: 'q=Bob%40Example.com' })).account.uid, bobUid, '邮箱大小写不敏感');
  assert.equal((await ok('GET', 'search', { query: 'q=' })).account, null);

  /* ---- 账号查询 ---- */
  const aliceDetail = await ok('GET', 'account', { query: `q=${aliceUid}` });
  assert.equal(aliceDetail.account.uid, aliceUid);
  assert.equal(aliceDetail.account.userId, undefined, '不发内部 user id');
  assert.deepEqual(aliceDetail.submissions.map(item => [item.id, item.via]), [[id('early'), 'submit']]);
  assert.equal((await ok('GET', 'account', { query: 'q=99999' })).miss, '没有 UID 99999 的账号');
  assert.equal((await ok('GET', 'account', { query: 'q=nobody%40example.com' })).miss, '没有这个邮箱的账号');
  assert.equal((await ok('GET', 'account', { query: `q=${goneUid}` })).account.deleting, true);
  const bobDetail = await ok('GET', 'account', { query: `q=${encodeURIComponent(`用户 #${bobUid}`)}` });
  assert.deepEqual([bobDetail.account.uid, bobDetail.account.name, bobDetail.account.named], [bobUid, '小鱼干_50%', true], '照前台署名的「用户 #UID」也能查');
  assert.equal(aliceDetail.account.name, `用户 #${aliceUid}`);

  /* ---- 全部账号：新注册的在前，名称包含、UID、完整邮箱都能查 ---- */
  const everyone = await ok('GET', 'accounts');
  assert.deepEqual(everyone.items.map(item => item.uid), [goneUid, bobUid, aliceUid]);
  assert.equal(everyone.total, 3);
  assert.equal(everyone.nextOffset, null);
  assert.deepEqual(everyone.items[2], { uid: aliceUid, name: `用户 #${aliceUid}`, named: false, emailMasked: 'al***@example.com',
    createdAt: everyone.items[2].createdAt, deleting: false, owned: 1 });
  assert.equal(everyone.items[0].deleting, true);
  const names = async q => (await ok('GET', 'accounts', { query: `q=${encodeURIComponent(q)}` })).items.map(item => item.uid);
  assert.deepEqual(await names('鱼干'), [bobUid]);
  assert.deepEqual(await names('50%'), [bobUid], 'LIKE 通配符按字面查');
  assert.deepEqual(await names('干%5'), [], '% 不当通配符');
  assert.deepEqual(await names(String(aliceUid)), [aliceUid]);
  assert.deepEqual(await names(`#${goneUid}`), [goneUid]);
  assert.deepEqual(await names('Bob@Example.com'), [bobUid]);
  assert.deepEqual(await names('nobody'), []);
  const firstPage = await ok('GET', 'accounts', { query: 'limit=2' });
  assert.deepEqual([firstPage.items.length, firstPage.total, firstPage.nextOffset], [2, 3, 2]);
  const lastPage = await ok('GET', 'accounts', { query: 'limit=2&offset=2' });
  assert.deepEqual([lastPage.items.map(item => item.uid), lastPage.nextOffset], [[aliceUid], null]);

  /* ---- 关联候选：未关联的在前 ---- */
  const candidates = await ok('GET', 'link-candidates');
  assert.ok(!candidates.items.some(item => item.id === id('deleted') || item.id === id('purged')));
  assert.equal(candidates.items.at(-1).id, id('early'));
  assert.equal((await ok('GET', 'link-candidates', { query: 'q=%E6%B0%B4%E5%BD%A9' })).items[0].id, id('rejected'));

  /* ---- 后台关联 ---- */
  const confirmation = (await ok('GET', 'account', { query: 'q=' + bobUid })).account.confirmation;
  const expectedReviewVersions = Object.fromEntries(candidates.items.map(item => [item.id, item.reviewVersion]));
  const linked = await ok('POST', 'link', { body: { uid: bobUid, confirmation, expectedReviewVersions,
    ids: [id('rejected'), id('library'), id('early'), id('purged'), 'deadbeef-0000-4000-8000-000000000000'] } });
  assert.deepEqual(linked.linked, [id('rejected'), id('library')]);
  assert.deepEqual(linked.blocked.map(item => [item.id, item.reason]), [
    [id('early'), 'other'], [id('purged'), 'missing'], ['deadbeef-0000-4000-8000-000000000000', 'missing']]);
  assert.equal(linked.owners[id('library')].via, 'admin');
  assert.equal(env.USER_DB.rows('SELECT via FROM submission_owners WHERE submission_id = ?', id('library'))[0].via, 'admin');
  assert.deepEqual((await ok('POST', 'link', { body: { uid: bobUid, confirmation, expectedReviewVersions, ids: [id('library')] } })).blocked[0].reason, 'already');
  const refused = await call('POST', 'link', { body: { uid: goneUid, ids: [id('hidden')] } });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /注销/);
  assert.equal((await call('POST', 'link', { body: { uid: 99999, ids: [id('hidden')] } })).status, 404);
  assert.equal((await call('POST', 'link', { body: { uid: bobUid, ids: [] } })).status, 400);
  assert.deepEqual((await ok('GET', 'account', { query: `q=${bobUid}` })).submissions.map(item => item.via), ['admin', 'admin']);

  /* ---- 解除关联 ---- */
  const unlinked = await ok('POST', 'unlink', { body: { uid: bobUid, confirmation, id: id('library') } });
  assert.equal(unlinked.title, '星空下的图书馆');
  assert.equal(env.USER_DB.rows('SELECT COUNT(*) AS n FROM submission_owners WHERE submission_id = ?', id('library'))[0].n, 0);
  assert.equal((await call('POST', 'unlink', { body: { uid: bobUid, confirmation, id: id('library') } })).status, 404);
  assert.equal((await call('POST', 'unlink', { body: { uid: bobUid, confirmation, id: id('early') } })).status, 404, '别人的稿解除不了');

  /* ---- 投稿动作：返回带所属账号的条目，留操作记录 ---- */
  const approved = await ok('POST', 'submissions/approve', { body: { id: id('early'), expectedReviewVersion: early.reviewVersion } });
  assert.equal(approved.item.status, 'approved');
  assert.equal(approved.item.owner.uid, aliceUid);
  const ref = { codexId: 'suozhang', entryId: 'entry-1', title: '旗袍' };
  const edited = await ok('POST', 'submissions/update', { body: { id: id('knight'), edits: { refEntry: ref } } });
  assert.deepEqual(edited.item.refEntry, ref);
  assert.equal((await ok('POST', 'submissions/update', { body: { id: id('knight'), edits: { refEntry: null } } })).item.refEntry, null);
  await ok('POST', 'submissions/update', { body: { id: id('knight'), edits: { featured: true, nsfw: false, title: '银甲骑士' } } });
  const badRef = await call('POST', 'submissions/update', { body: { id: id('knight'), edits: { refEntry: { codexId: 'community', entryId: 'x' } } } });
  assert.equal(badRef.status, 400);
  assert.equal(badRef.body.error, '法典词条无效');
  const batch = await ok('POST', 'submissions/batch', { body: { action: 'reject', ids: [id('hold'), id('nsfw')], publicReason: '重复投稿' } });
  assert.equal(batch.changed, 2);
  assert.equal(batch.succeeded[0].item.owner, null);
  assert.equal((await call('POST', 'submissions/topic', { body: {} })).status, 404, '话题走自己的接口');
  assert.equal((await call('POST', 'submissions/nope', { body: {} })).status, 404);
  await ok('POST', 'moderation', { body: { mode: 'shadow' } });
  assert.equal((await ok('GET', 'moderation')).moderation.mode, 'shadow');
  await ok('POST', 'topic', { body: { title: '雨夜光影', tag: '雨夜光影' } });
  await ok('POST', 'submissions/update', { body: { id: id('library'), edits: { tags: ['雨夜光影', '星空'] } } });
  const topic = await ok('GET', 'topic');
  assert.equal(topic.topic.tag, '雨夜光影');
  assert.equal(topic.tagged, 1);
  await ok('POST', 'rebuild', { body: {} });

  /* ---- 因中转站断线转人工的稿：重新机审 ---- */
  const relayImage = (flags, reason) => ({ decision: 'hold', reasons: [`图 1：${reason}`], images: [{ index: 0, outcome: 'hold', flags, reason }] });
  await seed('relay', 'pending', { moderation: relayImage(['offline'], '调用中转站失败') });
  await seed('relay-old', 'pending', { moderation: relayImage(['failed'], '调用中转站失败') });
  await seed('refused', 'pending', { moderation: relayImage(['refused'], '模型拒答或输出不合规') });
  await seed('unreadable', 'pending', { moderation: relayImage(['failed'], '读不到图片') });
  assert.equal((await ok('GET', 'moderation')).relayHeld, 2);
  const rerun = await ok('POST', 'moderation/rerun', { body: {} });
  assert.deepEqual([...rerun.rerun].sort(), [id('relay'), id('relay-old')].sort());
  assert.equal(rerun.relayHeld, 0);
  assert.equal(rerun.moderation.mode, 'shadow');
  assert.deepEqual((await ok('POST', 'moderation/rerun', { body: {} })).rerun, [], '已安排的不重复安排');
  const rerunItem = (await ok('GET', 'submission', { query: `id=${id('relay')}` })).item;
  assert.equal(rerunItem.moderation.rerunAt, Date.now());
  assert.equal(rerunItem.moderation.decision, 'hold');
  assert.ok(!(await ok('GET', 'submission', { query: `id=${id('refused')}` })).item.moderation.rerunAt);

  /* ---- 作者请求人工复审的稿：算转人工、排最前，带机审原结论，不进重新机审 ---- */
  await seed('appeal', 'pending', { createdAt: t + 9000, appeal: { at: t, rejectCode: 'gore', publicReason: '请谅解，本站不接收重口类投稿' },
    moderation: { decision: 'hold', applied: 'reject', appealedAt: t, reasons: ['作者请求人工复审'],
      images: [{ index: 0, outcome: 'hold', flags: ['offline'], reason: '调用中转站失败' }] } });
  const appealList = (await ok('GET', 'submissions', { query: 'status=pending' })).items;
  assert.ok(appealList.findIndex(item => item.id === id('appeal')) < appealList.findIndex(item => !item.moderation || item.moderation.decision !== 'hold'),
    '作者请求复审的稿排在没转人工的前面');
  const appealItem = (await ok('GET', 'submission', { query: `id=${id('appeal')}` })).item;
  assert.equal(appealItem.appeal.rejectCode, 'gore');
  assert.deepEqual((await ok('POST', 'moderation/rerun', { body: {} })).rerun, [], '申诉过的稿不交回机审');

  /* ---- 改 UID：预留小号、占用、用过的号、超出范围、注销中；只动号码，登录、归属都还认得 ---- */
  {
    const uidEnv = makeAccountEnv({ ACCOUNT_UID_RANGE: '10001-10100', ACCOUNT_SUBMISSION_CATALOG: 'production', ADMIN_TOKEN: 'test-token',
      STRINGS_BUCKET: new MemoryR2(), STRINGS_PUBLIC_BASE: 'https://cdn.example.test', COMMUNITY_DB: storeDb('d1', EXTRA) });
    const get = async (from, to) => ok('GET', 'uid', { query: `uid=${from}&to=${encodeURIComponent(to)}`, target: uidEnv });
    const post = async (from, to, extra = {}) => {
      const { account } = await ok('GET', 'account', { query: 'q=' + from, target: uidEnv });
      return call('POST', 'uid', { body: { uid: from, confirmation: account?.confirmation, to, ...extra }, target: uidEnv });
    };
    const mei = await signInAs(uidEnv, 'mei@example.com');
    const lan = await signInAs(uidEnv, 'lan@example.com');
    const bye = await signInAs(uidEnv, 'bye@example.com');
    const uidOf = user => uidEnv.USER_DB.rows('SELECT uid FROM account_numbers WHERE user_id = ?', user.userId)[0]?.uid;
    const retired = () => uidEnv.USER_DB.rows('SELECT uid FROM retired_numbers ORDER BY uid').map(row => row.uid);
    const sequence = () => uidEnv.USER_DB.rows("SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers'")[0].seq;
    assert.deepEqual([mei, lan, bye].map(uidOf), [10001, 10002, 10003]);
    await linkSubmissions(uidEnv, [id('early')], mei.userId, 'submit');
    uidEnv.USER_DB.sqlite.prepare('INSERT INTO account_profiles (user_id, display_name, revision) VALUES (?, ?, 1)').run(mei.userId, '梅子');

    const free = await get(10001, '888');
    assert.deepEqual([free.state, free.to, free.last, free.holder], ['free', 888, 10003, undefined]);
    assert.equal(JSON.stringify(free).includes(mei.userId), false, '不发内部 user id');
    for (const bad of ['0', '-5', '8.5', 'abc', '', '10004', '99999999', '999999999999']) assert.equal((await get(10001, bad)).state, 'out', bad);
    assert.equal((await get(10001, '10001')).state, 'same');
    const taken = await get(10002, '10001');
    assert.deepEqual([taken.state, taken.holder.uid, taken.holder.name, taken.holder.userId], ['taken', 10001, '梅子', undefined]);
    assert.equal((await call('GET', 'uid', { query: 'uid=55555&to=888', target: uidEnv })).status, 404);

    const changed = await post(10001, 888);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual([changed.body.from, changed.body.to, changed.body.account.uid, changed.body.account.userId], [10001, 888, 888, undefined]);
    assert.equal(uidOf(mei), 888);
    // 后台在查完账号和插入归属之间也可能改号。旧号不能再用来确认这位作者。
    const stale = await linkSubmissions(uidEnv, [id('stale-link')], mei.userId, 'admin', 10001);
    assert.equal(stale.size, 0, 'N07 INSERT 必须在同一语句核对 UID');
    assert.deepEqual(retired(), [10001], '换下来的旧号登记');
    assert.equal(sequence(), 10003, '改成小号不动发号序列');
    assert.equal(uidEnv.USER_DB.rows('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', mei.userId)[0].n, 1, '登录还在');
    assert.deepEqual(uidEnv.USER_DB.rows('SELECT submission_id FROM submission_owners WHERE user_id = ?', mei.userId).map(row => row.submission_id), [id('early')]);
    assert.equal((await ok('GET', 'account', { query: 'q=888', target: uidEnv })).account.name, '梅子');
    assert.deepEqual((await ok('GET', 'accounts', { target: uidEnv })).items.map(item => item.uid), [10003, 10002, 888], '列表仍按注册先后');
    assert.equal(uidOf(await signInAs(uidEnv, 'mei@example.com')), 888, '再次登录不会领回大号');
    assert.equal(uidOf(await signInAs(uidEnv, 'new@example.com')), 10004, '新注册接着最大的号往后排');

    assert.equal((await post(10001, 777)).status, 404, '旧号已经没有账号');
    assert.equal((await post(10002, 888)).status, 409);
    assert.equal((await post(888, 888)).status, 400);
    assert.equal((await post(888, 10005)).status, 400, '还没发到的大号不能给');
    assert.equal(uidOf(lan), 10002);

    // 用过的号要确认一次；改错了也靠它改回来，改回后原来的号不再算空着。
    assert.equal((await get(10002, '10001')).state, 'used');
    const unconfirmed = await post(888, 10001);
    assert.equal(unconfirmed.status, 409);
    assert.match(unconfirmed.body.error, /以前有人用过/);
    assert.equal(uidOf(mei), 888);
    assert.equal((await post(888, 10001, { reuse: true })).status, 200);
    assert.deepEqual([uidOf(mei), retired()], [10001, [888]]);

    // 注销：进行中不能改；注销完号码算用过。
    uidEnv.USER_DB.sqlite.prepare("INSERT INTO account_deletions (user_id, mode) VALUES (?, 'anonymize')").run(bye.userId);
    const leaving = await post(10003, 666);
    assert.equal(leaving.status, 409);
    assert.match(leaving.body.error, /注销/);
    uidEnv.USER_DB.sqlite.prepare('DELETE FROM account_numbers WHERE user_id = ?').run(bye.userId);
    uidEnv.USER_DB.sqlite.prepare('DELETE FROM users WHERE id = ?').run(bye.userId);
    assert.deepEqual(retired(), [888, 10003]);

    // 两个请求抢同一个号：只有一个成。
    const race = await Promise.all([post(10001, 520), post(10002, 520)]);
    assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
    assert.equal(uidEnv.USER_DB.rows('SELECT COUNT(*) AS n FROM account_numbers WHERE uid = 520')[0].n, 1);

    const winner = race[0].status === 200 ? '把「梅子」的 UID 10001 改为 520' : '把 UID 10002 改为 520';
    assert.deepEqual(uidEnv.COMMUNITY_DB.rows('SELECT action, summary FROM admin_ops ORDER BY id').map(row => [row.action, row.summary]), [
      ['uid', '把「梅子」的 UID 10001 改为 888'], ['uid', '把「梅子」的 UID 888 改为 10001'], ['uid', winner]]);
  }

  /* ---- 账号库 0009：已发范围里缺的号补登记；没执行迁移时改号停用，不会漏记旧号 ---- */
  {
    const before = ['0001_accounts.sql', '0002_favorites_sync.sql', '0003_account_numbers.sql', '0004_sync_read_costs.sql', '0005_account_deletions.sql',
      '0006_account_profiles.sql', '0007_account_profile_url.sql', '0008_admin_link.sql'];
    const old = new SqliteD1(await readMigrationsFrom('migrations-users', ...before));
    for (const [n, uid] of [1, 1000, 1001, 1004, 10001, 10003, 10005].entries()) {
      old.sqlite.prepare('INSERT INTO users (id, email_hash, email_masked, created_at) VALUES (?, ?, ?, ?)').run(`u${n}`, `h${n}`, 'x***@example.com', n);
      old.sqlite.prepare('INSERT INTO account_numbers (uid, user_id, created_at) VALUES (?, ?, ?)').run(uid, `u${n}`, n);
    }
    old.sqlite.prepare('DELETE FROM account_numbers WHERE uid = 10005').run();
    const refused = await call('POST', 'uid', { body: { uid: 1001, to: 888 }, target: { ...env, USER_DB: old } });
    assert.equal(refused.status, 503);
    assert.match(refused.body.error, /账号数据库迁移/);
    assert.equal(old.rows('SELECT COUNT(*) AS n FROM account_numbers WHERE uid = 1001')[0].n, 1);
    old.sqlite.exec(await readMigrationsFrom('migrations-users', '0009_retired_numbers.sql'));
    assert.deepEqual(old.rows('SELECT uid FROM retired_numbers ORDER BY uid').map(row => row.uid), [1002, 1003, 10002, 10004, 10005]);
    const empty = new SqliteD1(await readMigrationsFrom('migrations-users', ...before, '0009_retired_numbers.sql'));
    assert.equal(empty.rows('SELECT COUNT(*) AS n FROM retired_numbers')[0].n, 0, '空库不登记');
  }

  assert.deepEqual(opsSummaries(), [
    `关联「水彩小镇」「星空下的图书馆」到 UID ${bobUid}`,
    `解除「星空下的图书馆」和 UID ${bobUid} 的关联`,
    `通过「early」`,
    '修改「银甲骑士」：法典词条',
    '修改「银甲骑士」：法典词条',
    '修改「银甲骑士」：取消 NSFW、设为精选、标题',
    '退回 2 篇投稿：重复投稿',
    '切换机审为「只给建议」',
    '征集话题改为「雨夜光影」#雨夜光影',
    '修改「星空下的图书馆」：标签',
    '重建公开列表',
    '重新机审 2 篇因中转站断线转人工的稿',
  ]);
  const ops = await ok('GET', 'ops', { query: 'limit=3' });
  assert.deepEqual(ops.items.map(item => item.summary), ['重新机审 2 篇因中转站断线转人工的稿', '重建公开列表', '修改「星空下的图书馆」：标签']);

  /* ---- 反馈分页附三组计数 ---- */
  const feedback = await ok('GET', 'feedback', { query: 'status=pending' });
  assert.equal(feedback.items.length, 2);
  assert.deepEqual(feedback.counts, { pending: 2, resolved: 1, ignored: 0, unread: 1 });
  assert.equal((await call('GET', 'feedback', { query: 'status=nope' })).status, 400);
  assert.equal((await call('GET', 'nope')).status, 404);

  /* ---- 机审结果：AI 自己通过、退回的稿，改判的也单列；另起一个库，不动上面的计数 ---- */
  {
    const aiEnv = { ...env, COMMUNITY_DB: storeDb('d1', EXTRA) };
    const at = now();
    const verdict = (decision, ago, extra = {}) => ({ decision, checkedAt: at - ago, reasons: [`理由 ${decision}`], ...extra });
    const put = (name, status, fields) => aiEnv.COMMUNITY_DB.batch(importStatements(aiEnv, 'community', { id: id(name), status, revision: 1,
      record: { id: id(name), status, title: name, prompt: `prompt ${name}`, category: ['随手分享'], createdAt: at - 9e6, updatedAt: at,
        images: [{ key: `community/img/${id(name)}/0.webp`, width: 832, height: 1216 }], ...fields } }));
    await put('ai-scale', 'rejected', { moderation: verdict('reject', 1000, { rejectCode: 'scale', applied: 'reject' }) });
    await put('ai-old', 'rejected', { moderation: verdict('reject', 10 * 86400000, { rejectCode: 'gore', applied: 'reject' }) });
    await put('ai-ok', 'approved', { moderation: verdict('approve', 2000, { applied: 'approve' }) });
    await put('ai-ok-pulled', 'hidden', { moderation: verdict('approve', 3000, { applied: 'approve' }) });
    await put('ai-wrong-reject', 'approved', { moderation: verdict('reject', 4000, { rejectCode: 'mismatch', applied: 'reject' }) });
    // 作者请求复审：结论换成转人工，原来的退回只留在 appeal 里。
    await put('appealed', 'pending', { appeal: { at: at - 500, rejectCode: 'mismatch' }, moderation: verdict('hold', 400) });
    await put('held', 'pending', { moderation: verdict('hold', 600) });
    await put('moved', 'pending', { nsfw: true, zoneMovedAt: at - 700, moderation: verdict('hold', 700) });
    await put('shadow-rejected', 'rejected', { moderation: verdict('reject', 800, { rejectCode: 'scale' }) }); // 只给建议档，人退回的
    await aiEnv.COMMUNITY_DB.batch(importStatements(aiEnv, 'community', { id: id('ai-purged'), status: 'deleted', revision: 1, deleted: true, record: null }));

    const week = `since=${at - 7 * 86400000}`;
    const view = async (name, query = week) => ok('GET', 'ai-results', { query: `view=${name}&${query}`, target: aiEnv });
    const titles = data => data.items.map(item => item.title);
    const rejected = await view('reject');
    assert.deepEqual(titles(rejected), ['appealed', 'ai-scale', 'ai-wrong-reject'], 'AI 退回按机审时间倒序，含请求复审的');
    assert.deepEqual(rejected.counts, { reject: 3, approve: 2, hold: 3, zone: 1, overturned: 2 });
    assert.equal(rejected.items[1].moderation.applied, 'reject');
    assert.equal(rejected.items[0].appeal.rejectCode, 'mismatch');
    assert.deepEqual(titles(await view('approve')), ['ai-ok', 'ai-ok-pulled']);
    assert.deepEqual(titles(await view('hold')), ['appealed', 'held', 'moved']);
    assert.deepEqual(titles(await view('zone')), ['moved']);
    assert.deepEqual(titles(await view('overturned')), ['ai-ok-pulled', 'ai-wrong-reject']);
    const all = await view('reject', 'since=0');
    assert.equal(all.total, 4, '不限时间时连 10 天前的也算');
    const paged = await view('reject', `${week}&limit=2`);
    assert.equal(paged.items.length, 2);
    assert.equal(paged.nextOffset, 2);
    assert.equal((await call('GET', 'ai-results', { query: 'view=nope', target: aiEnv })).status, 400);

    // 维护者把 AI 退回的稿改判公开：还在「自动退回」里，同时进「你改判的」。
    await ok('POST', 'submissions/publish', { body: { id: id('ai-scale'), expectedReviewVersion: rejected.items[1].reviewVersion }, target: aiEnv });
    const after = await view('reject');
    assert.equal(after.items.find(item => item.title === 'ai-scale').status, 'approved');
    assert.equal(after.counts.overturned, 3);
    assert.ok(titles(await view('overturned')).includes('ai-scale'));
    assert.equal((await ok('GET', 'overview', { target: aiEnv })).submissions.aiRejectedWeek, 3);

    // AI 自动通过的稿，公开中、已下架都能退回，作者看得到原因；也算改判。
    const pulledBack = await ok('POST', 'submissions/reject', { body: { id: id('ai-ok'), publicReason: '图和提示词对不上' }, target: aiEnv });
    assert.equal(pulledBack.item.status, 'rejected');
    assert.equal(pulledBack.item.publicReason, '图和提示词对不上');
    await ok('POST', 'submissions/reject', { body: { id: id('ai-ok-pulled'), publicReason: '重复投稿' }, target: aiEnv });
    assert.deepEqual(titles(await view('overturned')), ['ai-scale', 'ai-ok', 'ai-ok-pulled', 'ai-wrong-reject']);
    assert.equal((await call('POST', 'submissions/reject', { body: { id: id('ai-ok') }, target: aiEnv })).status, 409, '已退回的不能再退回');
  }

  {
    const target = { ...env, COMMUNITY_DB: storeDb('d1', EXTRA) };
    for (let i = 0; i < 104; i++) {
      const key = id('pick' + i);
      const status = i === 103 ? 'hidden' : 'approved';
      const record = { id: key, status, title: '作品' + i, prompt: 'rain', category: ['画风'],
        createdAt: t - 50000, updatedAt: t - i, publishedAt: t - 10000 + i,
        withdrawnAt: i === 102 ? t : 0, featured: i !== 0, nominate: true, images: [] };
      await target.COMMUNITY_DB.batch(importStatements(target, 'community', { id: key, status, record, revision: 1 }));
    }
    const page = await gallery('sort=published&flag=featured&limit=100', target);
    assert.equal(page.total, 101);
    assert.equal(page.groups.nominate, 102);
    assert.equal(page.nextOffset, 100);
    assert.equal(page.items[0].id, id('pick101'));
    assert.equal((await gallery('sort=published&flag=featured&offset=100', target)).items[0].id, id('pick1'));
    const change = async (ids, featured) => ok('POST', 'submissions/batch', { target,
      body: { action: 'update', ids, status: 'approved', edits: { featured } } });
    const result = await change([id('pick0'), id('pick103')], true);
    assert.deepEqual(result.failed.map(row => row.id), [id('pick103')]);
    assert.equal(result.succeeded[0].item.featured, true);
    assert.equal((await gallery('sort=oldest&flag=featured', target)).items[0].id, id('pick0'));
    await change([id('pick0'), id('pick1')], false);
    assert.deepEqual((await gallery('sort=published&flag=unfeatured', target)).items.map(s => s.id), [id('pick1'), id('pick0')]);
    assert.match((await ok('GET', 'ops', { target })).items[0].summary, /取消精选 2 篇投稿/);
  }
  // 机审即使遇到同作者、不同时期、同一份新增词，也直接按原判公开。提醒页只读。
  {
    const token = 'test-judge-'.padEnd(43, 'x'), release = 'r-' + 'f'.repeat(20);
    const target = { ...env, COMMUNITY_DB: storeDb('d1', EXTRA), STRINGS_BUCKET: new MemoryR2(),
      ATLAS_DATA_BUCKET: new MemoryR2(), COMMUNITY_MODERATOR_TOKEN: token };
    await target.ATLAS_DATA_BUCKET.put('data/current.json', JSON.stringify({ release }));
    await writeModerationSettings(target.STRINGS_BUCKET,'enforce');
    const user = (await signInAs(target, 'compare@example.com')).userId;
    const other = (await signInAs(target, 'contrast@example.com')).userId;
    const ref = entryId => ({ codexId: 'artist_nai5_personal', entryId });
    const series = 'a'.repeat(32);
    const add = async (key, minutes, source, status = 'approved', changes = {}, account = user) => {
      const value = id('style-' + key);
      const createdAt = now() - minutes * 60000;
      const record = { id: value, title: key, status, createdAt, updatedAt: now(), accountByline: !!account,
        prompt: 'artist:' + source + ', standing', category: ['画风'], images: [{ key: 'community/img/' + value + '/0.webp' }],
        ...(status === 'approved' && { publishedAt: createdAt, firstPublishedAt: createdAt,
          moderation: { decision: 'approve', applied: 'approve', styleReview: { refEntry: ref(source), matched: true, series } } }),
        ...changes };
      await target.COMMUNITY_DB.batch(importStatements(target, 'community', { id: value, status, revision: 1, record }));
      if (account) await linkSubmissions(target, [value], account, 'submit');
      return value;
    };
    const route = 'style-reviews';
    const list = async () => (await ok('GET', route, { target })).groups;
    const approve = async (value,source) => {
      const found=await readRecord(target,'community',value);
      const result = {id:value,revision:found.revision,digest:await moderationDigest(found.record),decision:'approve',
        images:[{index:0,outcome:'approve',styleUse:'simple'}],styleSeries:series,styleRef:ref(source),styleRelease:release};
      const request=new Request('https://admin.example.test/api/moderate/community',{ method:'POST',
        headers:{authorization:'Bearer '+token,'content-type':'application/json','x-moderation-protocol':'3'},
        body:JSON.stringify({results:[result]}) });
      const response=await (await receiveModeration({env:target,request,params:{path:[]}})).json();
      assert.equal(response.results[0].applied,'approve',JSON.stringify(response));
      const saved=await readRecord(target,'community',value);
      assert.equal(saved.status,'approved');
      assert.ok(!saved.record.returnOnly && !saved.record.refEntry && !saved.record.moderation.styleReview.awaitingDisplay);
      assert.equal(saved.record.moderation.styleReview.series,series);
    };
    const first = await add('one', 90*1440, '192', 'pending');
    const second = await add('two', 2, '182', 'pending');
    const elsewhere = [
      await add('other author', 2, '100', 'approved', {}, other),
      await add('other zone', 2, '101', 'approved', { nsfw:true }),
      await add('anon', 2, '102', 'approved', { anonymous:true }),
      await add('anonymized', 2, '103', 'approved', { anonymizedAt:now() }),
      await add('unclaimed', 2, '104', 'approved', { submitter:'test' }, null),
      await add('return only', 2, '105', 'approved', { returnOnly:true,refEntry:ref('105') }),
      await add('pure', 2, '106', 'approved', { styleOriginal:ref('106') }),
      await add('withdrawn', 2, '107', 'approved', { withdrawnAt:now() }),
      await add('same moment', 2, '108', 'approved', { moderation:{styleReview:{refEntry:ref('108'),series:'b'.repeat(32),matched:true}} }),
      await add('old without series', 2, '109', 'approved', { moderation:null,refEntry:ref('109') }),
      await add('work source', 2, '110', 'approved', { returnSourceIds:[first] }),
      await add('another origin', 2, '111', 'approved', { refEntry:ref('not-the-same') }),
      await add('hidden', 2, '112', 'hidden'), await add('rejected', 2, '113', 'rejected'),
    ];
    assert.equal((await call('GET',route,{target,token:''})).status,401);
    assert.equal((await call('GET',route,{target,query:'ids=bad'})).status,400);
    assert.deepEqual(await list(),[]);
    await approve(first,'192');
    assert.deepEqual(await list(),[],'待审、已转返图和其它身份不能触发提醒');
    await approve(second,'182');
    const groups=await list();
    assert.deepEqual(groups.map(group=>group.ids),[[first,second]]);
    assert.equal(groups[0].styles,2);
    assert.equal(JSON.stringify(groups).includes(user),false);
    assert.equal(JSON.stringify(groups).includes(series),false);
    assert.ok(elsewhere.every(id=>!groups[0].ids.includes(id)));
    const detail=await ok('GET',route,{target,query:'ids='+[first,second,elsewhere[5],elsewhere[6],elsewhere[7]].join(',')});
    assert.equal(detail.items.length,2);
    assert.ok(detail.items.every(row=>row.status==='approved' && row.authorUid===detail.items[0].authorUid));
    const live = detail.items.find(s=>s.id===first);
    const edits={refEntry:ref('192'),returnOnly:true};
    const change=()=>call('POST','submissions/update',{target,body:{id:first,status:'approved',expectedReviewVersion:live.reviewVersion,edits}});
    const picked=await change();
    assert.equal(picked.status,200);
    assert.equal(picked.body.item.matchedStyle,true);
    assert.equal((await change()).status,409);
    assert.deepEqual(await list(),[],'只剩一种画风，移除提醒');
    const saved=await readRecord(target,'community',second);
    assert.equal(saved.revision,2,'同组另一篇只收到机审通过，没有额外写入');
    assert.equal(saved.record.returnOnly,undefined);
    const third=await add('same style',1,'182');
    assert.deepEqual(await list(),[],'同一画风不提醒');
    const fourth=await add('more',0,'284');
    assert.deepEqual((await list())[0].ids,[second,third,fourth]);
    await target.USER_DB.prepare("UPDATE submission_owners SET catalog = 'preview' WHERE submission_id = ?").bind(fourth).run();
    assert.deepEqual(await list(),[],'预览与正式库归属不能混用');
  }
  console.log('admin v2 backend: PASS');
} finally {
  restoreClock();
}

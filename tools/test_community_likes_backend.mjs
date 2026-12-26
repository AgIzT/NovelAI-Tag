import assert from 'node:assert/strict';
import { SqliteD1 as SqliteD1Base, readMigrations } from './sqlite-d1-test-harness.mjs';
import { MemoryR2 as MemoryR2Base } from './memory-r2-test-harness.mjs';

import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestPut as likePut, onRequestDelete as likeDelete } from '../functions/api/community-likes/[id].js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { readCanonical } from '../functions/_record-store.js';
import { readCommunityRecord } from '../functions/_lib.js';
import { createLikeActor, getCommunityLikesStats, purgeCommunityLikes, setCommunityLike } from '../functions/_engagements.js';

const MIGRATION = await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql');
const HTTPS_ORIGIN = 'https://likes.example.test';

class SqliteD1 extends SqliteD1Base {
  constructor() { super(MIGRATION); }
}

class MemoryR2 extends MemoryR2Base {
  async get(key) {
    const object = await super.get(key);
    if (!object) return null;
    return {
      ...object,
      body: typeof object.body === 'string' ? new TextEncoder().encode(object.body) : object.body,
      httpMetadata: object.httpMetadata || { contentType: key.endsWith('.json') ? 'application/json' : 'image/jpeg' },
    };
  }
  async put(key, value, options) {
    const raw = typeof value === 'string' ? value : new Uint8Array(await new Response(value).arrayBuffer());
    return super.put(key, raw, options);
  }
}

function makeFixture() {
  const bucket = new MemoryR2();
  const db = new SqliteD1();
  const env = {
    STRINGS_BUCKET: bucket,
    STRINGS_PUBLIC_BASE: 'https://cdn.example.test',
    ADMIN_TOKEN: 'test-token',
    COMMUNITY_DB: db,
    COMMUNITY_LIKES_ENABLED: 'true',
    ENGAGEMENT_COOKIE_SECRET: 'cookie-secret-for-tests-32-bytes-minimum',
    RATE_LIMIT_SALT: 'rate-limit-salt-for-tests',
  };
  return { bucket, db, env };
}

function record(id, status = 'approved', fields = {}) {
  return {
    id, status, title: fields.title || `投稿 ${id}`, prompt: 'test prompt', category: ['画风'],
    images: fields.images || [], createdAt: Date.now(), updatedAt: Date.now(), ...fields,
  };
}

async function seedRecord(bucket, id, status = 'approved', fields = {}) {
  await bucket.put(`community/${status}/${id}.json`, JSON.stringify(record(id, status, fields)));
}

async function seedAggregate(bucket, ids) {
  const entries = [];
  for (const id of ids) {
    const object = await bucket.get(`community/approved/${id}.json`);
    if (object) entries.push(await object.json());
  }
  await bucket.put('community/community.json', JSON.stringify({ title: '共创广场', entries }));
}

function likeContext(env, method, id, { origin = HTTPS_ORIGIN, cookie = '', ip = '203.0.113.10', base = HTTPS_ORIGIN } = {}) {
  const headers = { accept: 'application/json', 'cf-connecting-ip': ip };
  if (origin != null) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  return {
    env,
    params: { id },
    request: new Request(`${base}/api/community-likes/${id}`, { method, headers }),
  };
}

function communityContext(env, cookie = '') {
  const headers = cookie ? { cookie } : {};
  return { env, request: new Request(`${HTTPS_ORIGIN}/api/community`, { headers }) };
}

function adminContext(env, method, path, body) {
  const options = { method, headers: { authorization: 'Bearer test-token' } };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  return {
    env,
    params: { path: path ? [path] : [] },
    request: new Request(`${HTTPS_ORIGIN}/api/admin/community/${path || ''}`, options),
  };
}

async function body(response, expectedStatus = 200) {
  const data = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(data));
  return data;
}

function cookiePair(response) {
  return String(response.headers.get('set-cookie') || '').split(';')[0];
}

// 旧聚合里投稿 ID 可以是数字。已有互动仍按同一个 D1 文本键归到该作品。
{
  const { bucket, env } = makeFixture();
  const records = [record(0), record(123)];
  await bucket.put('community/community.json', JSON.stringify({ entries: records }));
  const { actorId, cookie } = await createLikeActor(env, communityContext(env).request);
  await setCommunityLike(env, '0', actorId, true);
  const data = await body(await communityGet(communityContext(env, cookie.split(';')[0])));
  assert.deepEqual(data.entries.map(({ id, liked, likeCount }) => [id, liked, likeCount]), [[0, true, 1], [123, false, 0]]);
  const stats = await getCommunityLikesStats(env, records);
  assert.deepEqual(stats.top.map(({ id, title }) => [id, title]), [['0', '投稿 0']]);
}

const fixture = makeFixture();
const { bucket, db, env } = fixture;
const ID_A = '10000001';
const ID_B = '10000002';
const ID_C = '10000003';
const ID_D = '10000004';
await seedRecord(bucket, ID_A, 'approved', { images: [{ key: `community/img/${ID_A}/1.jpg` }] });
await seedRecord(bucket, ID_B);
await seedRecord(bucket, ID_C);
await seedRecord(bucket, ID_D);
await bucket.put(`community/img/${ID_A}/1.jpg`, new Uint8Array([1, 2, 3]));
await seedAggregate(bucket, [ID_A, ID_B, ID_C, ID_D]);

// GET 兼容旧的无 request 调用；字段固定存在，且查询按 entry ids 分块。
{
  const data = await body(await communityGet({ env }));
  assert.equal(data.title, '社区绘集', '旧聚合文件的标题应使用现行界面名称');
  assert.equal(data.features.likes, true);
  assert.equal(data.entries[0].likeCount, 0);
  assert.equal(data.entries[0].liked, false);
  assert.equal((await communityGet({ env })).headers.get('cache-control'), 'no-store');
}

// Origin/CSRF：缺失或跨域都拒绝，且绝不签发匿名 Cookie。
{
  const missing = await likePut(likeContext(env, 'PUT', ID_A, { origin: null }));
  assert.equal(missing.status, 403);
  assert.equal(missing.headers.get('set-cookie'), null);
  const cross = await likePut(likeContext(env, 'PUT', ID_A, { origin: 'https://evil.example' }));
  assert.equal(cross.status, 403);
}

// 首次成功 PUT 才签发 Cookie；重复 PUT 幂等，trigger 只为真实关系变化写事件。
let actorCookie;
{
  const first = await likePut(likeContext(env, 'PUT', ID_A));
  const firstData = await body(first);
  assert.deepEqual(firstData, { ok: true, id: ID_A, liked: true, likeCount: 1 });
  const setCookie = first.headers.get('set-cookie') || '';
  actorCookie = cookiePair(first);
  assert.match(actorCookie, /^nat_like_actor=v1\./);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Lax/i);

  const repeated = await likePut(likeContext(env, 'PUT', ID_A, { cookie: actorCookie }));
  assert.equal((await body(repeated)).likeCount, 1);
  assert.equal(repeated.headers.get('set-cookie'), null);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagements')[0].n, 1);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_events')[0].n, 1);
}

// GET 能恢复本设备 liked；篡改签名只失去设备状态，不影响公开计数。
{
  const own = await body(await communityGet(communityContext(env, actorCookie)));
  const ownEntry = own.entries.find(entry => entry.id === ID_A);
  assert.equal(ownEntry.liked, true);
  assert.equal(ownEntry.likeCount, 1);
  const tampered = `${actorCookie.slice(0, -1)}${actorCookie.endsWith('a') ? 'b' : 'a'}`;
  const stranger = await body(await communityGet(communityContext(env, tampered)));
  assert.equal(stranger.entries.find(entry => entry.id === ID_A).liked, false);
  assert.equal(stranger.entries.find(entry => entry.id === ID_A).likeCount, 1);
}

// 无 Cookie DELETE 不创建身份也不删别人关系；本设备 DELETE 与重复 DELETE 均幂等。
{
  const anonymous = await likeDelete(likeContext(env, 'DELETE', ID_A, { ip: '203.0.113.11' }));
  assert.deepEqual(await body(anonymous), { ok: true, id: ID_A, liked: false, likeCount: 1 });
  assert.equal(anonymous.headers.get('set-cookie'), null);

  assert.equal((await body(await likeDelete(likeContext(env, 'DELETE', ID_A, { cookie: actorCookie })))).likeCount, 0);
  assert.equal((await body(await likeDelete(likeContext(env, 'DELETE', ID_A, { cookie: actorCookie })))).likeCount, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_events')[0].n, 2);
}

// HTTP 本地开发 Cookie 不带 Secure；成功恢复 A 后供统计与 purge 使用。
{
  const local = await likePut(likeContext(env, 'PUT', ID_B, {
    origin: 'http://localhost:8788', base: 'http://localhost:8788', ip: '127.0.0.1',
  }));
  await body(local);
  assert.doesNotMatch(local.headers.get('set-cookie') || '', /; Secure/i);
  await body(await likePut(likeContext(env, 'PUT', ID_A, { cookie: actorCookie })));
}

// 未发布/不存在投稿不可新增喜欢，失败响应不下发刚生成的 Cookie。
{
  await seedRecord(bucket, '20000001', 'hidden');
  const hidden = await likePut(likeContext(env, 'PUT', '20000001', { ip: '203.0.113.12' }));
  assert.equal(hidden.status, 404);
  assert.equal(hidden.headers.get('set-cookie'), null);
}

// purge tombstone 阻止已经读过 R2 approved 的在途 PUT 在清除后重新制造孤儿关系。
{
  await purgeCommunityLikes(env, ID_D);
  const raced = await likePut(likeContext(env, 'PUT', ID_D, { ip: '203.0.113.13' }));
  assert.equal(raced.status, 404);
  assert.equal(raced.headers.get('set-cookie'), null);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagements WHERE item_id = ?', ID_D)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_tombstones WHERE item_id = ?', ID_D)[0].n, 1);
}

// 后台聚合：当前关系、独立设备、14 日趋势、Top 10；原内容统计保持不变。
{
  const stats = await body(await adminGet(adminContext(env, 'GET', 'stats')));
  assert.equal(stats.counts.approved, 4);
  assert.equal(stats.likes.available, true);
  assert.equal(stats.likes.total, 2);
  assert.equal(stats.likes.uniqueDevices, 2);
  assert.equal(stats.likes.likedEntries, 2);
  assert.equal(stats.likes.trend14d.length, 14);
  assert.equal(stats.likes.trend14d.at(-1).net, 2);
  assert.deepEqual(new Set(stats.likes.top.map(item => item.id)), new Set([ID_A, ID_B]));
}

// D1 查询失败时公开内容与原后台统计 fail-open，只关闭 likes.available。
{
  const brokenDb = {
    prepare: (...args) => db.prepare(...args),
    batch: async () => { throw new Error('simulated D1 outage'); },
  };
  const brokenEnv = { ...env, COMMUNITY_DB: brokenDb };
  const originalError = console.error;
  console.error = () => {};
  try {
    const publicData = await body(await communityGet(communityContext(brokenEnv, actorCookie)));
    assert.equal(publicData.features.likes, false);
    assert.equal(publicData.entries.length, 4);
    assert.equal(publicData.entries[0].likeCount, 0);
    const adminData = await body(await adminGet(adminContext(brokenEnv, 'GET', 'stats')));
    assert.equal(adminData.total, 5); // 四条 approved + 一条 hidden
    assert.equal(adminData.likes.available, false);
  } finally {
    console.error = originalError;
  }
}

// 每个浏览器 60/10min；第 61 次 429，重复 PUT 仍只产生一条 add 事件。
{
  const rate = makeFixture();
  await seedRecord(rate.bucket, '30000001');
  await seedAggregate(rate.bucket, ['30000001']);
  const first = await likePut(likeContext(rate.env, 'PUT', '30000001', { ip: '198.51.100.30' }));
  await body(first);
  const cookie = cookiePair(first);
  for (let count = 2; count <= 60; count += 1) {
    await body(await likePut(likeContext(rate.env, 'PUT', '30000001', { cookie, ip: '198.51.100.30' })));
  }
  const limited = await likePut(likeContext(rate.env, 'PUT', '30000001', { cookie, ip: '198.51.100.30' }));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  const undo = await likeDelete(likeContext(rate.env, 'DELETE', '30000001', { cookie, ip: '198.51.100.30' }));
  assert.equal(undo.status, 429, '取消点赞与点赞共用浏览器额度');
  assert.equal(rate.db.rows('SELECT COUNT(*) AS n FROM engagement_events')[0].n, 1);
}

// 同一 IP 90/10min；第 91 次 429，无 Cookie DELETE 也受保护，且永不创建 Cookie。
{
  const rate = makeFixture();
  await seedRecord(rate.bucket, '40000001');
  for (let count = 1; count <= 90; count += 1) {
    const response = await likeDelete(likeContext(rate.env, 'DELETE', '40000001', { ip: '198.51.100.40' }));
    await body(response);
    assert.equal(response.headers.get('set-cookie'), null);
  }
  const limited = await likeDelete(likeContext(rate.env, 'DELETE', '40000001', { ip: '198.51.100.40' }));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
}

// 永久 purge 先写无正文墓碑并撤下投影，再清 D1/媒体/旧副本；清理失败可用同 ID 重试。
{
  const purged = await body(await adminPost(adminContext(env, 'POST', 'purge', { id: ID_A, status: 'approved' })));
  assert.equal(purged.id, ID_A);
  assert.equal(bucket.objects.has(`community/approved/${ID_A}.json`), false);
  assert.equal(bucket.objects.has(`community/img/${ID_A}/1.jpg`), false);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagements WHERE item_id = ?', ID_A)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_stats WHERE item_id = ?', ID_A)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_events WHERE item_id = ?', ID_A)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM engagement_tombstones WHERE item_id = ?', ID_A)[0].n, 1);

  const failingEnv = {
    ...env,
    COMMUNITY_DB: {
      prepare: (...args) => db.prepare(...args),
      batch: async () => { throw new Error('simulated purge outage'); },
    },
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const failed = await adminPost(adminContext(failingEnv, 'POST', 'purge', { id: ID_C, status: 'approved' }));
    assert.equal(failed.status, 503);
  } finally {
    console.error = originalError;
  }
  assert.equal(bucket.objects.has(`community/approved/${ID_C}.json`), true);
  assert.equal((await readCanonical(bucket, 'community', ID_C)).deleted, true);
  assert.equal(await readCommunityRecord(env, 'approved', ID_C), null, '旧副本仍在也不得互动');
  assert.equal((await likePut(likeContext(env, 'PUT', ID_C, { ip: '203.0.113.99' }))).status, 404);
  await body(await adminPost(adminContext(env, 'POST', 'purge', { id: ID_C, status: 'approved' })));
  assert.equal(bucket.objects.has(`community/approved/${ID_C}.json`), false);
  assert.equal((await readCanonical(bucket, 'community', ID_C)).record, undefined);

}

// 未配置 D1/开关时仍兼容旧内存测试：内容正常，功能明确关闭。
{
  const legacyData = await body(await communityGet({ env: { STRINGS_BUCKET: bucket } }));
  assert.equal(legacyData.features.likes, false);
  assert.ok(legacyData.entries.every(entry => entry.likeCount === 0 && entry.liked === false));
}

// 公共快照短期边缘缓存 + 轻量 ?view=meta 探测 + 个人 liked 隔离 + 写后同机房失效 + 故障降级不缓存。
{
  const f = makeFixture();
  const C1 = '20000001';
  const C2 = '20000002';
  await seedRecord(f.bucket, C1, 'approved', { title: '作品一' });
  await seedRecord(f.bucket, C2, 'approved', { title: '作品二' });
  await seedAggregate(f.bucket, [C1, C2]);
  const userA = await createLikeActor(f.env, communityContext(f.env).request);
  const userB = await createLikeActor(f.env, communityContext(f.env).request);
  await setCommunityLike(f.env, C1, userA.actorId, true);

  let r2Gets = 0;
  let r2Heads = 0;
  let d1Prepares = 0;
  const origGet = f.bucket.get.bind(f.bucket);
  f.bucket.get = async (...args) => { r2Gets += 1; return origGet(...args); };
  const origHead = f.bucket.head.bind(f.bucket);
  f.bucket.head = async (...args) => { r2Heads += 1; return origHead(...args); };
  const origPrepare = f.db.prepare.bind(f.db);
  f.db.prepare = (...args) => { d1Prepares += 1; return origPrepare(...args); };

  const store = new Map();
  let cachePuts = 0;
  let cacheDeletes = 0;
  const mockCache = {
    async match(key) {
      const saved = store.get(String(key));
      return saved ? saved.clone() : undefined;
    },
    async put(key, response) {
      cachePuts += 1;
      store.set(String(key), response.clone());
    },
    async delete(key) {
      cacheDeletes += 1;
      return store.delete(String(key));
    },
  };
  const savedCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: { default: mockCache } });
  try {
    // 1. 首次匿名读取：未命中缓存 → 读 R2 + 查 engagement_stats → 写入 30s 缓存，返回头仍为 no-store。
    const r1 = await communityGet(communityContext(f.env));
    assert.equal(r1.headers.get('cache-control'), 'no-store');
    const d1 = await body(r1);
    assert.equal(cachePuts, 1);
    assert.ok(d1.metaStamp);
    assert.equal(d1.entries.find(e => e.id === C1).likeCount, 1);
    assert.equal(d1.entries.find(e => e.id === C1).liked, false);

    // ?view=meta 的 metaStamp 与全量响应严格一致，不读 R2 body、不查 D1；第二次命中 20s 边缘缓存零 R2 head。
    r2Gets = 0; r2Heads = 0; d1Prepares = 0;
    const meta1 = await body(await communityGet({ env: f.env, request: new Request(`${HTTPS_ORIGIN}/api/community?view=meta`) }));
    assert.equal(meta1.available, true);
    assert.equal(meta1.metaStamp, d1.metaStamp);
    assert.equal(r2Gets, 0, 'view=meta 不得读取完整 R2 对象');
    assert.equal(d1Prepares, 0, 'view=meta 不得查询 D1');
    assert.ok(r2Heads >= 1);

    r2Gets = 0; r2Heads = 0; d1Prepares = 0;
    const meta1Hit = await body(await communityGet({ env: f.env, request: new Request(`${HTTPS_ORIGIN}/api/community?view=meta`) }));
    assert.equal(meta1Hit.metaStamp, meta1.metaStamp);
    assert.equal(r2Heads, 0, 'view=meta 命中边缘缓存时不得重复 head R2');
    assert.equal(r2Gets, 0);
    assert.equal(d1Prepares, 0);

    // 2. 缓存命中只复核一次撤回标记对象头，不读取 R2 正文、不查 D1。
    r2Gets = 0; r2Heads = 0; d1Prepares = 0;
    const r2 = await communityGet(communityContext(f.env));
    assert.equal(r2.headers.get('cache-control'), 'no-store');
    const d2 = await body(r2);
    assert.equal(r2Gets, 0, '缓存命中时匿名请求不得读取 R2 正文');
    assert.equal(r2Heads, 1, '匿名列表仅复核一次撤回标记头');
    assert.equal(d1Prepares, 0, '缓存命中时匿名请求不得查 D1');
    assert.equal(d2.entries.length, 2);

    // 2b. 新公私分离入口 ?view=public：即使带用户 A Cookie 也零解析直出缓存、零 D1、返回 ETag，并支持 If-None-Match 304。
    r2Gets = 0; r2Heads = 0; d1Prepares = 0;
    const pubRes = await communityGet({
      env: f.env,
      request: new Request(`${HTTPS_ORIGIN}/api/community?view=public`, { headers: { cookie: userA.cookie.split(';')[0] } }),
    });
    assert.equal(pubRes.headers.get('cache-control'), 'no-store');
    const pubEtag = pubRes.headers.get('etag');
    assert.ok(pubEtag && pubEtag.startsWith('W/"cp-'), 'view=public 应返回轻量弱 ETag');
    const pubData = await body(pubRes);
    assert.equal(r2Gets, 0, 'view=public 命中缓存不得读取 R2 正文');
    assert.equal(r2Heads, 1);
    assert.equal(d1Prepares, 0, 'view=public 带点赞 Cookie 也不得查 D1 或按人重拼');
    assert.equal(pubData.entries.find(e => e.id === C1).liked, false, 'view=public 绝不混入个人 liked');
    assert.ok(Number.isFinite(pubData.cachedAt) && pubData.cachedAt > 0);

    r2Gets = 0; r2Heads = 0; d1Prepares = 0;
    const notMod = await communityGet({
      env: f.env,
      request: new Request(`${HTTPS_ORIGIN}/api/community?view=public`, { headers: { 'if-none-match': pubEtag } }),
    });
    assert.equal(notMod.status, 304);
    assert.equal(notMod.headers.get('etag'), pubEtag);
    assert.equal(notMod.headers.get('cache-control'), 'no-store');
    assert.equal(await notMod.text(), '');
    assert.equal(r2Heads, 1, '返回 304 前也必须核对撤回标记');
    assert.equal(r2Gets, 0);
    assert.equal(d1Prepares, 0);

    // 2c. ?view=my-likes：无 Cookie 零 D1；有 Cookie 仅单次索引查本人点赞 ID，并返回服务端时钟供前端抗时钟偏移。
    r2Gets = 0; d1Prepares = 0;
    const anonLikes = await body(await communityGet({ env: f.env, request: new Request(`${HTTPS_ORIGIN}/api/community?view=my-likes`) }));
    assert.deepEqual({ available: anonLikes.available, hasActor: anonLikes.hasActor, ids: anonLikes.ids }, { available: true, hasActor: false, ids: [] });
    assert.ok(Number.isFinite(anonLikes.serverNow) && anonLikes.serverNow > 0);
    assert.equal(d1Prepares, 0, '无 Cookie 的 my-likes 不得查 D1');

    r2Gets = 0; d1Prepares = 0;
    const userALikes = await body(await communityGet({
      env: f.env,
      request: new Request(`${HTTPS_ORIGIN}/api/community?view=my-likes`, { headers: { cookie: userA.cookie.split(';')[0] } }),
    }));
    assert.deepEqual({ available: userALikes.available, hasActor: userALikes.hasActor, ids: userALikes.ids }, { available: true, hasActor: true, ids: [C1] });
    assert.ok(Number.isFinite(userALikes.serverNow) && userALikes.serverNow > 0);
    assert.equal(d1Prepares, 1);

    // 3. 旧无参入口带用户 A Cookie：保持向后兼容，命中公共缓存后合并个人 liked，不串给用户 B。
    r2Gets = 0; d1Prepares = 0;
    const dA = await body(await communityGet(communityContext(f.env, userA.cookie.split(';')[0])));
    assert.equal(r2Gets, 0);
    assert.equal(d1Prepares, 1, '带点赞 Cookie 仅需单次索引查询');
    assert.equal(dA.entries.find(e => e.id === C1).liked, true);
    assert.equal(dA.entries.find(e => e.id === C2).liked, false);

    r2Gets = 0; d1Prepares = 0;
    const dB = await body(await communityGet(communityContext(f.env, userB.cookie.split(';')[0])));
    assert.equal(r2Gets, 0);
    assert.equal(d1Prepares, 1);
    assert.equal(dB.entries.find(e => e.id === C1).liked, false, '用户 A 的点赞态绝不得泄露给用户 B');

    // 3b. 点赞写入不再清掉公共大列表缓存；?view=my-likes 实时反映点赞态，避免单次 +1 炸掉 5 分钟公共缓存。
    const cookieB = userB.cookie.split(';')[0];
    const beforeLikeDeletes = cacheDeletes;
    const likedC2 = await body(await likePut(likeContext(f.env, 'PUT', C2, { cookie: cookieB })));
    assert.equal(likedC2.likeCount, 1);
    assert.equal(cacheDeletes - beforeLikeDeletes, 0, '点赞不再触发全量公共列表缓存失效');
    const userBLikes = await body(await communityGet({
      env: f.env,
      request: new Request(`${HTTPS_ORIGIN}/api/community?view=my-likes`, { headers: { cookie: cookieB } }),
    }));
    assert.deepEqual({ available: userBLikes.available, hasActor: userBLikes.hasActor, ids: userBLikes.ids }, { available: true, hasActor: true, ids: [C2] });

    // 4. 后台下架后：同机房公共列表与 meta 缓存立即失效，下一读与 view=meta 立即感知变化。
    const beforeUnpublishDeletes = cacheDeletes;
    await body(await adminPost(adminContext(f.env, 'POST', 'unpublish', { id: C1 })));
    assert.ok(cacheDeletes - beforeUnpublishDeletes >= 3, '重建公开列表应主动清理公共列表与 meta 缓存');
    const meta2 = await body(await communityGet({ env: f.env, request: new Request(`${HTTPS_ORIGIN}/api/community?view=meta`) }));
    assert.notEqual(meta2.metaStamp, meta1.metaStamp, '下架后 metaStamp 必须变化');
    const dAfter = await body(await communityGet({ env: f.env, request: new Request(`${HTTPS_ORIGIN}/api/community?view=public`, { headers: { 'if-none-match': pubEtag } }) }));
    assert.deepEqual(dAfter.entries.map(e => e.id), [C2]);

    // 5. D1 故障降级态不得写入公共缓存。
    store.clear();
    const beforeFaultPuts = cachePuts;
    const brokenEnv = {
      ...f.env,
      COMMUNITY_DB: {
        prepare: () => { throw new Error('simulated d1 read failure'); },
        batch: async () => { throw new Error('simulated d1 read failure'); },
      },
    };
    const origErr = console.error;
    console.error = () => {};
    try {
      const degraded = await body(await communityGet(communityContext(brokenEnv)));
      assert.equal(degraded.features.likes, false);
      assert.equal(cachePuts, beforeFaultPuts, '点赞库降级结果绝不得写入公共缓存');
    } finally {
      console.error = origErr;
    }
  } finally {
    if (savedCaches) Object.defineProperty(globalThis, 'caches', savedCaches);
    else delete globalThis.caches;
  }
}

console.log('community likes backend: PASS');

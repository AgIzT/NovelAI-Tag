import assert from 'node:assert/strict';
import { onRequestGet as browse } from '../functions/api/community.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestPut as like, onRequestDelete as unlike } from '../functions/api/community-likes/[id].js';
import { renderShareResponse } from '../functions/_share.js';
import { readProductionCatalog } from '../functions/_community-preview.js';
import { adaptCommunityCodex } from '../site/assets/app/community-codex.js';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';

const origin = 'https://branch.example.test';
const production = 'https://novelai.quicktagcloud.com';
const now = Date.now();
const bucket = new MemoryR2();
const env = {
  ADMIN_TOKEN: 'private-test-admin',
  COMMUNITY_PREVIEW_CATALOG: 'production-public', STRINGS_BUCKET: bucket, STRINGS_PUBLIC_BASE: '/r2',
  COMMUNITY_DB: new SqliteD1(await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql')),
  COMMUNITY_LIKES_ENABLED: 'true', ENGAGEMENT_COOKIE_SECRET: 'local-preview-secret-long-enough-for-test', RATE_LIMIT_SALT: 'test',
  ASSETS: { fetch: () => new Response('<html><head><title>主站</title></head><body></body></html>') },
};
const old = { id: '11111111', title: '正式旧稿', createdAt: now - 2000, category: ['人物'], liked: true, likeCount: 79,
  images: [{ file: '/r2/community/img/11111111/1.jpg', original: '/r2/community/img/11111111/1.png', width: 600, height: 400 }] };
const published = { id: '22222222', title: '预览新稿', createdAt: now - 500, firstPublishedAt: now - 100,
  refEntry: { codexId: 'test', entryId: 'artist' }, images: [{ file: '/r2/community/img/22222222/1.jpg' }] };
const removed = { ...old, id: '33333333', status: 'hidden' };
const withdrawn = { ...old, id: '44444444', withdrawnAt: now };
const aggregate = 'community/community.json';
await bucket.put(aggregate, JSON.stringify({ entries: [published] }));
await bucket.put('community/approved/' + published.id + '.json', JSON.stringify(published));
await bucket.put('community/settings/topic.json', JSON.stringify({ title: '预览征集', tag: '测试' }));
let upstream = () => Response.json({ entries: [old, { ...published, title: '重号' }, removed, withdrawn], revision: 'upstream-v1',
  topic: { title: '正式征集' }, features: { likes: false } });
const gets = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  gets.push({ url, init });
  return upstream();
};

function context(path, method = 'GET', cookie = 'unrelated=preview-secret', settings = env) {
  return { env: settings, params: { id: path.split('/').at(-1) },
    request: new Request(origin + path, { method, headers: { origin, cookie, authorization: 'Bearer private-test-admin' } }) };
}
const list = async (query = '', settings = env, cookie) =>
  (await browse(context('/api/community' + query, 'GET', cookie, settings))).json();
const vote = (method, id, cookie) => (method === 'PUT' ? like : unlike)(context('/api/community-likes/' + id, method, cookie));
const share = async id => (await renderShareResponse(context('/share/community/' + id))).text();
function admin(route = '', { status = '', body, settings = env, token = env.ADMIN_TOKEN } = {}) {
  const path = '/api/admin/community/' + route + (status ? '?status=' + status : '');
  const init = { headers: { authorization: 'Bearer ' + token } };
  if (body !== undefined) Object.assign(init, { method: 'POST', body: JSON.stringify(body) });
  return (body === undefined ? adminGet : adminPost)({
    env: settings, params: { path: [route] }, request: new Request(origin + path, init),
  });
}
const mark = (id, featured, options) => admin('preview-feature', { body: { id, featured }, ...options });
const approved = async () => (await admin('', { status: 'approved' })).json();
const settingsKey = 'community/settings/preview-featured.json';

try {
  const full = await list('?token=private-query');
  assert.deepEqual(full.entries.map(e => e.title), [published.title, old.title]);
  assert.equal(full.topic.title, '预览征集');
  assert.equal(full.features.likes, true);
  assert.equal(full.imagedCount, 2);
  const book = adaptCommunityCodex(full, { baseURI: origin });
  assert.equal(book.entries[0].image, origin + published.images[0].file);
  assert.equal(book.entries[1].original, production + old.images[0].original);
  assert.equal(book.entries[1].createdAt, old.createdAt);
  assert.equal(book.entries[1].firstPublishedAt, 0);
  assert.equal(book.entries[1].catalogSource, 'production-public');
  assert.equal(book.entries[0].catalogSource, undefined);
  assert.equal(book.entries[1].likeCount, 0);
  assert.equal(book.entries[1].liked, false);
  assert.deepEqual(await list('?view=activity'), { available: true, weekCount: 1, dayCount: 1 });
  assert.deepEqual((await list('?view=returns&codexId=test&entryId=artist')).entries.map(e => e.id), [published.id]);
  assert.ok((await share(old.id)).includes('正式旧稿 · 社区绘集'));

  const readOnly = await list('', { COMMUNITY_PREVIEW_CATALOG: 'production-public' });
  assert.deepEqual(readOnly.entries.map(e => e.title), ['重号', old.title]);
  assert.equal(readOnly.features.likes, false);
  assert.equal(readOnly.dataNotice, undefined);
  assert.equal(readOnly.entries[1].images[0].file, production + old.images[0].file);

  const added = await vote('PUT', old.id);
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { ok: true, liked: true, likeCount: 1, id: old.id });
  const actor = added.headers.get('set-cookie').split(';')[0];
  assert.equal((await list('', env, actor)).entries.find(e => e.id === old.id).liked, true);
  assert.equal((await (await vote('DELETE', old.id, actor)).json()).likeCount, 0);
  assert.equal((await vote('PUT', removed.id)).status, 404);

  // 管理列表复用已发布队列。旧图可只有文件名，旧 ID 可为数字 0，缺少时间戳不补成现在。
  const legacy = { ...old, id: 0, category: 'scene', images: ['archive.jpg'], createdAt: 0 };
  const inherited = { ...old, id: '55555555', featured: true, featuredAt: now - 15 * 86400000 };
  upstream = () => Response.json({ entries: [old, legacy, inherited, { ...published, title: '重号' }, removed, withdrawn] });
  const beforePending = gets.length;
  assert.equal((await (await admin('', { status: 'pending' })).json()).previewCatalog, true);
  assert.equal((await mark(old.id, true, { token: 'wrong' })).status, 401);
  assert.equal((await mark(old.id, 'true')).status, 400);
  assert.equal(gets.length, beforePending);
  const rows = await approved();
  assert.equal(rows.previewCatalog, true);
  assert.deepEqual(new Set(rows.items.map(e => e.id)), new Set([old.id, published.id, inherited.id, '0']));
  assert.equal(rows.items.find(e => e.id === published.id).title, published.title);
  const zero = rows.items.find(e => e.id === '0');
  assert.deepEqual(zero.category, ['场景氛围']);
  assert.equal(zero.createdAt, 0);
  assert.equal(zero.status, 'approved');
  assert.match(zero.images[0].file, /^https:\/\/.+\/images\/strings\/archive.jpg$/);
  assert.equal(zero.catalogSource, 'production-public');
  const stats = await (await admin('stats')).json();
  assert.equal(stats.counts.approved, rows.items.length);
  assert.equal(stats.total, rows.items.length);
  assert.equal(stats.previewCatalog, true);
  const initialRevision = (await list()).revision;
  const localKeys = [...bucket.objects.keys()].sort();
  assert.equal((await mark(published.id, true)).status, 409);
  assert.equal((await mark(removed.id, true)).status, 404);
  assert.equal((await admin('update', { body: { id: old.id, edits: { title: 'changed' } } })).status, 404);
  assert.equal((await admin('delete', { body: { id: old.id } })).status, 404);
  assert.equal((await admin('batch', { body: { ids: [old.id], action: 'preview-feature', featured: true } })).status, 400);
  assert.deepEqual([...bucket.objects.keys()].sort(), localKeys);

  const first = await (await mark(old.id, true)).json();
  assert.ok(first.ok && first.item.featured && first.item.featuredAt >= now);
  const firstRevision = await bucket.head(settingsKey);
  assert.equal((await (await mark(old.id, true)).json()).item.featuredAt, first.item.featuredAt);
  assert.equal((await bucket.head(settingsKey)).etag, firstRevision.etag);
  const selected = await list();
  assert.notEqual(selected.revision, initialRevision);
  assert.equal(adaptCommunityCodex(selected).entries.find(e => e.id === old.id).featuredAt, first.item.featuredAt);
  assert.equal((await approved()).items.find(e => e.id === old.id).featured, true);

  // 强制两位维护者拿到同一版，随后分别选旧数字稿、取消正式精选。
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let readers = 0;
  bucket.afterGet = async key => {
    if (key !== settingsKey) return;
    if (++readers === 2) { bucket.afterGet = null; release(); }
    await gate;
  };
  const concurrent = await Promise.all([mark(0, true), mark(inherited.id, false)]);
  assert.deepEqual(concurrent.map(res => res.status), [200, 200]);
  const afterRace = (await list()).entries;
  assert.equal(afterRace.find(e => e.id === 0).featured, true);
  assert.equal(afterRace.find(e => e.id === inherited.id).featured, false);
  assert.equal(afterRace.find(e => e.id === old.id).featuredAt, first.item.featuredAt);
  assert.deepEqual(Object.keys(JSON.parse(bucket.objects.get(settingsKey))).sort(), ['0', old.id, inherited.id].sort());
  assert.deepEqual([...bucket.objects.keys()].filter(key => key !== settingsKey).sort(), localKeys);
  assert.equal((await (await mark(inherited.id, true)).json()).item.featuredAt, inherited.featuredAt);
  assert.equal((await (await mark(0, false)).json()).item.featured, false);
  assert.deepEqual(JSON.parse(bucket.objects.get(settingsKey)), { [old.id]: first.item.featuredAt });

  // 下架后不保留曾经获取的作品。公开源消失也不能吞掉新批准的测试稿。
  upstream = () => Response.json({ entries: [], revision: 'upstream-v2' });
  assert.notEqual((await list()).revision, full.revision);
  assert.deepEqual((await list()).entries.map(e => e.id), [published.id]);
  assert.equal((await vote('PUT', old.id)).status, 404);
  assert.equal((await mark(old.id, false)).status, 404);
  assert.deepEqual((await approved()).items.map(e => e.id), [published.id]);
  assert.ok(!(await share(old.id)).includes(old.title));
  let canceled = false;
  upstream = () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { canceled = true; },
  }));
  await assert.rejects(readProductionCatalog(), /public catalog too large/);
  assert.equal(canceled, true);
  for (const unavailable of [() => { throw new Error('offline'); }, () => Response.redirect(production + '/login'),
    () => Response.json({ unexpected: true })]) {
    upstream = unavailable;
    const partial = await list();
    assert.deepEqual(partial.entries.map(e => e.id), [published.id]);
    assert.match(adaptCommunityCodex(partial).dataNotice, /正式站公开作品/);
    const localOnly = await approved();
    assert.deepEqual(localOnly.items.map(e => e.id), [published.id]);
    assert.match(localOnly.dataNotice, /正式站公开作品/);
    assert.match((await (await admin('stats')).json()).dataNotice, /正式站公开作品/);
    assert.equal((await vote('PUT', published.id)).status, 200);
  }
  const noBucket = { ...env, STRINGS_BUCKET: undefined };
  assert.equal((await browse(context('/api/community', 'GET', '', noBucket))).status, 503);
  upstream = () => Response.json({ entries: [old] });
  const onlyProduction = await list('', noBucket);
  assert.deepEqual(onlyProduction.entries.map(e => e.id), [old.id]);
  assert.equal(onlyProduction.features.likes, false);
  upstream = () => Response.json({ entries: [{ ...old, nsfw: true }] });
  assert.ok(!(await share(old.id)).includes(old.title), '门控稿不得进入分享元数据');
  const start = gets.length;
  const plain = { ...env, COMMUNITY_PREVIEW_CATALOG: undefined };
  assert.equal((await mark(old.id, true, { settings: plain })).status, 404);
  const regular = await (await admin('', { status: 'approved', settings: plain })).json();
  assert.deepEqual(regular.items.map(e => e.id), [published.id]);
  assert.equal(regular.previewCatalog, undefined);
  assert.deepEqual((await list('', plain)).entries.map(e => e.id), [published.id]);
  assert.equal((await like(context('/api/community-likes/' + old.id, 'PUT', actor, plain))).status, 404);
  assert.equal(gets.length, start, '普通环境只访问自身绑定');
  assert.ok(gets.length > 0);
  for (const { url, init } of gets) {
    assert.equal(url, production + '/api/community');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.deepEqual([...new Headers(init.headers).keys()].sort(), ['accept', 'user-agent']);
    assert.equal(init.body, undefined);
  }
} finally {
  globalThis.fetch = originalFetch;
}
console.log('community preview public catalog, isolated votes and featured moderation: PASS');

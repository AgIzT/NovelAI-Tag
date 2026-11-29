import assert from 'node:assert/strict';
import { onRequestGet as browse } from '../functions/api/community.js';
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
  assert.ok((await share(old.id)).includes('正式旧稿 · 共创广场'));

  const added = await vote('PUT', old.id);
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { ok: true, liked: true, likeCount: 1, id: old.id });
  const actor = added.headers.get('set-cookie').split(';')[0];
  assert.equal((await list('', env, actor)).entries.find(e => e.id === old.id).liked, true);
  assert.equal((await (await vote('DELETE', old.id, actor)).json()).likeCount, 0);
  assert.equal((await vote('PUT', removed.id)).status, 404);

  // 下架后不保留曾经获取的作品。公开源消失也不能吞掉新批准的测试稿。
  upstream = () => Response.json({ entries: [], revision: 'upstream-v2' });
  assert.notEqual((await list()).revision, full.revision);
  assert.deepEqual((await list()).entries.map(e => e.id), [published.id]);
  assert.equal((await vote('PUT', old.id)).status, 404);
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
console.log('community preview public catalog and isolated votes: PASS');

import assert from 'node:assert/strict';

import { onRequestGet } from '../functions/r2/[[key]].js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestGet as moderatorGet } from '../functions/api/moderate/community/[[path]].js';
import { readCanonical, writeCanonical } from '../functions/_record-store.js';
import { writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { makeAccountEnv, signInAs } from './account-test-harness.mjs';
import { MemoryR2 } from './memory-r2-test-harness.mjs';

const calls = [];
const bucket = {
  async get(key) {
    calls.push(key);
    if (key !== 'community/img/12345678/1.png') return null;
    return {
      body: new Uint8Array([1, 2, 3]),
      httpMetadata: { contentType: 'image/png' },
    };
  },
};

const invoke = key => onRequestGet({ env: { STRINGS_BUCKET: bucket }, params: { key } });

{
  const response = await invoke(['community', 'pending', '12345678.json']);
  assert.equal(response.status, 403);
  assert.deepEqual(calls, [], '非图片 key 不得触碰桶');
}

{
  const response = await invoke(['community', 'img', '%zz']);
  assert.equal(response.status, 400);
  assert.deepEqual(calls, [], '畸形编码不得触碰桶');
}

{
  const response = await invoke(['community', 'img', '12345678', '1.png']);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual(calls, ['community/img/12345678/1.png']);
}

{
  const store = new MemoryR2();
  const env = makeAccountEnv({
    STRINGS_BUCKET: store, STRINGS_PUBLIC_BASE: 'https://images.example.test', ACCOUNT_SUBMISSION_CATALOG: 'production',
    ADMIN_TOKEN: 'fixture-admin', COMMUNITY_MODERATOR_TOKEN: 'm'.repeat(43),
  });
  const author = await signInAs(env, 'media-author@example.test');
  const other = await signInAs(env, 'media-other@example.test');
  const id = 'abcdef01';
  const prefix = `community/protected-img/${id}/`;
  const key = prefix + '1.png';
  const origKey = prefix + '1.orig.png';
  const unrelated = prefix + '2.png';
  const record = { id, images: [{ key, origKey }] };
  const thumbnail = (name = key, who) => onRequestGet({ env, params: { key: name.split('/') },
    request: new Request('https://atlas.example.test/r2/' + name, { headers: who ? { cookie: who.cookie } : {} }) });
  const asset = (handler, role, token, name = key) => handler({ env, params: { path: ['asset'] },
    request: new Request(`https://atlas.example.test/api/${role}/community/asset?key=${encodeURIComponent(name)}`, {
      headers: token ? { authorization: 'Bearer ' + token } : {},
    }) });
  await env.USER_DB.prepare(
    "INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog) VALUES (?, ?, ?, 'submit', 'production')",
  ).bind(id, author.userId, Date.now()).run();
  for (const name of [key, origKey, unrelated]) {
    await store.put(name, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } });
  }
  // Only the canonical record opens private storage, even if an old approved copy exists.
  await store.put('community/approved/' + id + '.json', JSON.stringify(record));
  assert.equal((await thumbnail()).status, 404);
  let found = await writeCanonical(store, 'community', id, null, { status: 'pending', record });
  assert.equal((await thumbnail()).status, 404);
  assert.equal((await thumbnail(key, other)).status, 404);
  assert.equal((await thumbnail(origKey, author)).status, 404, '待审作者只能打开缩略图');
  assert.equal((await asset(adminGet, 'admin')).status, 401);
  const adminImage = await asset(adminGet, 'admin', env.ADMIN_TOKEN, origKey);
  assert.equal(adminImage.status, 200);
  assert.equal(adminImage.headers.get('cache-control'), 'private, no-store');
  assert.equal((await asset(moderatorGet, 'moderate', env.COMMUNITY_MODERATOR_TOKEN, origKey)).status, 200);
  assert.equal((await asset(moderatorGet, 'moderate', env.COMMUNITY_MODERATOR_TOKEN, unrelated)).status, 404);
  const ownThumb = await thumbnail(key, author);
  assert.equal(ownThumb.status, 200);
  assert.equal(ownThumb.headers.get('cache-control'), 'private, no-store');
  assert.equal(ownThumb.headers.get('x-content-type-options'), 'nosniff');
  const ownMedia = [...new Uint8Array(await ownThumb.arrayBuffer())];
  assert.deepEqual(ownMedia, [1, 2, 3]);

  found = await writeCanonical(store, 'community', id, found, { status: 'approved', record });
  assert.equal((await thumbnail()).status, 200);
  assert.equal((await thumbnail(origKey)).status, 200);
  assert.equal((await asset(moderatorGet, 'moderate', env.COMMUNITY_MODERATOR_TOKEN, origKey)).status, 404);
  assert.equal((await thumbnail(unrelated)).status, 404, '同目录未被稿件引用的图片不公开');
  found = await writeCanonical(store, 'community', id, found, { status: 'approved', record: { ...record, nsfw: true } });
  assert.equal((await thumbnail()).status, 404);
  // NSFW 区开着：NSFW 稿的图能取到；R18G 仍然不给。
  await writeNsfwZoneSettings(store, true);
  assert.equal((await thumbnail()).status, 200);
  found = await writeCanonical(store, 'community', id, found, { status: 'approved', record: { ...record, nsfw: true, rating: 'r18g' } });
  assert.equal((await thumbnail()).status, 404, 'R18G 开着 NSFW 区也不公开');
  await writeNsfwZoneSettings(store, false);
  found = await writeCanonical(store, 'community', id, found, { status: 'approved', record });

  store.afterGet = async name => {
    if (name !== key) return;
    store.afterGet = null;
    found = await writeCanonical(store, 'community', id, found, { status: 'hidden', record });
  };
  assert.equal((await thumbnail()).status, 404, '读取媒体时已经下架，旧请求不继续返回图像');
  assert.equal((await thumbnail(key, author)).status, 404);
  // 后台并进套图的稿：只有作者本人能看缩略图。普通已删除、作者撤回的都不给。
  const mergedInto = { id: 'abcdef02', title: '套图', at: 1, count: 2 };
  found = await writeCanonical(store, 'community', id, found, { status: 'deleted', record: { ...record, mergedInto } });
  assert.equal((await thumbnail(key, author)).status, 200);
  assert.equal((await thumbnail()).status, 404);
  assert.equal((await thumbnail(key, other)).status, 404);
  assert.equal((await thumbnail(origKey, author)).status, 404);
  found = await writeCanonical(store, 'community', id, found, { status: 'deleted', record: { ...record, mergedInto, withdrawnAt: 1 } });
  assert.equal((await thumbnail(key, author)).status, 404);
  found = await writeCanonical(store, 'community', id, found, { status: 'deleted', record });
  assert.equal((await thumbnail(key, author)).status, 404);
  found = await writeCanonical(store, 'community', id, found, { status: 'approved', record });
  assert.equal((await thumbnail()).status, 200);
  const purged = await adminPost({ env, params: { path: ['purge'] },
    request: new Request('https://atlas.example.test/api/admin/community/purge', { method: 'POST',
      headers: { authorization: 'Bearer ' + env.ADMIN_TOKEN }, body: JSON.stringify({ id }) }) });
  assert.equal(purged.status, 200, await purged.text());
  assert.equal((await thumbnail()).status, 404);
  assert.equal((await readCanonical(store, 'community', id)).deleted, true);
  assert.equal(await store.get(key), null);
  assert.equal(await store.get(origKey), null);
  assert.equal(await store.get(unrelated), null);
}

console.log('r2 proxy tests passed');

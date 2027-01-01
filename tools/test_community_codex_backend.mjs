// 共创法典兼容、审核新鲜度与实时分享卡回归；仅使用内存 R2。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestGet as getMedia } from '../functions/r2/[[key]].js';
import { renderShareResponse } from '../functions/_share.js';
import { findCommunityRecord, readCommunityRecord, writeCommunityRecord, rebuildCommunity } from '../functions/_lib.js';
import { reviewVersion } from '../functions/_admin-community.js';
import { communityLegacyTarget } from '../site/assets/community/legacy-route.js';
import { adaptCommunityCodex } from '../site/assets/app/community-codex.js';
import { MemoryR2 } from './memory-r2-test-harness.mjs';

const origin = 'https://novelai.quicktagcloud.com';
const id = '1234abcd-5678';
const bucket = new MemoryR2();
const shell = '<!doctype html><html><head><title>首页</title></head><body><div id="masonry"></div></body></html>';
const env = {
  STRINGS_BUCKET: bucket,
  STRINGS_PUBLIC_BASE: 'https://images.example.test',
  ADMIN_TOKEN: 'test-token',
  // 社区分享不得去读静态 share-index（那份索引不跟审核一起更新）。
  ATLAS_DATA_BUCKET: { get: async () => { throw new Error('unexpected immutable dataset read'); } },
  ATLAS_DATA_HOSTS: 'novelai.quicktagcloud.com',
  ASSETS: { fetch: async request => {
    assert.equal(new URL(request.url).pathname, '/index.html');
    return new Response(shell);
  } },
};

async function mutate(action, fields = {}) {
  const expectedReviewVersion = ['approve', 'publish'].includes(action) ? reviewVersion(await findCommunityRecord(env, id)) : undefined;
  // 后台审批可核对纯画师词典。实时列表与分享仍用上方禁止读取静态数据的绑定。
  const styles = new MemoryR2();
  await styles.put('data/current.json', JSON.stringify({ release: 'r-' + '1'.repeat(20) }));
  const response = await adminPost({
    env: { ...env, ATLAS_DATA_BUCKET: styles },
    params: { path: [action] },
    request: new Request(`${origin}/api/admin/community/${action}`, {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify({ id, expectedReviewVersion, ...fields }),
    }),
  });
  assert.equal(response.status, 200, await response.text());
}

async function readPublic() {
  const response = await communityGet({ env, request: new Request(`${origin}/api/community`) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

async function share({ image = 2, method = 'GET', overrides = {} } = {}) {
  const response = await renderShareResponse({
    env: { ...env, ...overrides },
    request: new Request(`${origin}/share/community/${id}?image=${image}`, { method }),
  });
  assert.equal(response.headers.get('cache-control'), 'no-store', '实时投稿分享不得保留边缘缓存');
  return { response, html: await response.text() };
}

await bucket.put(`community/pending/${id}.json`, JSON.stringify({
  id, status: 'pending', title: '审核前标题', prompt: 'test prompt', comment: '公开说明',
  submitter: '投稿人', category: ['场景'], nsfw: false, createdAt: 100,
  images: [0, 1, 2].map(index => ({
    key: `community/img/${id}/${index}.webp`,
    origKey: `community/img/${id}/${index}.png`, width: 640, height: 480,
  })),
}));

assert.equal((await readPublic()).entries.length, 0, '待审内容不得进入主站');
await mutate('approve');
const approved = await readPublic();
assert.equal(approved.entries[0].id, id);
assert.equal(approved.entries[0].images[1].original, `https://images.example.test/community/img/${id}/1.png`);
assert.equal(approved.entries[0].submitter, '投稿人');
assert.ok(approved.revision);
const visible = await share();
assert.match(visible.html, /审核前标题 · 社区绘集/);
assert.ok(visible.html.includes(`community/img/${id}/1.webp`), '分享第二张图不得退回封面');
assert.ok(!visible.html.includes(`community/img/${id}/0.webp`));
assert.ok(visible.html.includes(`/share/community/${id}?image=2`));
assert.match(visible.html, /<base href="\/">/);
assert.match(visible.html, /id="masonry"/);
assert.equal((await share({ method: 'HEAD' })).html, '');

await mutate('update', { status: 'approved', edits: { title: '审核后标题', nsfw: true } });
const edited = await readPublic();
assert.notEqual(edited.revision, approved.revision, '审核修改后内容版本必须变化');
// 2026-11-30 起 NSFW 作品临时下架：标成 NSFW 后不再进公开列表
assert.equal(edited.entries.length, 0, 'NSFW 作品不进公开列表');
const gated = await share();
assert.ok(!gated.html.includes('审核后标题'), '成人标题不可借 OG 绕过主站分级');
assert.ok(!gated.html.includes('公开说明'));
assert.ok(!gated.html.includes('community/img/'));
assert.equal(gated.response.headers.get('x-robots-tag'), 'noindex, nofollow');

await mutate('unpublish');
const hidden = await readPublic();
assert.equal(hidden.entries.length, 0, '下架响应成功后的下一读不得保留旧聚合');
assert.notEqual(hidden.revision, edited.revision);
const removed = await share();
assert.ok(!removed.html.includes('审核后标题'));
assert.ok(!removed.html.includes('community/img/'));

await mutate('publish', { status: 'hidden', edits: { nsfw: false } });
assert.equal((await readPublic()).entries.length, 1, '重新发布无需发法典 release');
const republished = await share();
assert.match(republished.html, /审核后标题 · 社区绘集/);

// 旧逐图 NSFW 标签也必须 fail-closed；不依赖 aggregate 的误标副本。
async function saveApproved(record) {
  const found = await findCommunityRecord(env, id, ['approved']);
  await writeCommunityRecord(env, 'approved', record, found);
}
const record = (await findCommunityRecord(env, id, ['approved'])).record;
record.images[0].label = 'nsfw';
await saveApproved(record);
assert.ok(!(await share()).html.includes('审核后标题'));

// 独立 rating/旧 level 的受限标记也与主站同义；不能因缺少 nsfw 布尔值而出安全卡。
for (const field of ['rating', 'level']) {
  for (const rating of ['restricted', 'r18', 'nsfw', 'r18g', 'R18G']) {
    const rated = { ...record, nsfw: false, images: record.images.map(({ label, ...image }) => image), [field]: rating };
    await saveApproved(rated);
    const restrictedShare = await share();
    assert.ok(!restrictedShare.html.includes('审核后标题'), `${field}=${rating} 不得泄露标题`);
    assert.ok(!restrictedShare.html.includes('公开说明'), `${field}=${rating} 不得泄露说明`);
    assert.ok(!restrictedShare.html.includes('community/img/'), `${field}=${rating} 不得泄露配图`);
    assert.equal(restrictedShare.response.headers.get('x-robots-tag'), 'noindex, nofollow');
    await rebuildCommunity(env);
    assert.equal((await readPublic()).entries.length, 0, `${field}=${rating} 临时下架期间不进公开列表`);
    // 下架只在公开接口过滤；聚合里仍保留分级，恢复展示后经 adapter 必须仍是受限
    const aggregate = await (await env.STRINGS_BUCKET.get('community/community.json')).json();
    assert.equal(aggregate.entries[0].rating, rating.toLowerCase(), `${field} 应通过审核聚合透传`);
    const adapted = adaptCommunityCodex(aggregate);
    assert.equal(adapted.entries[0].rating, rating.toLowerCase() === 'r18g' ? 'r18g' : 'nsfw',
      `${field}=${rating} 经 rebuild → API → adapter 后必须保持受限`);
  }
}
await saveApproved({
  ...record, nsfw: false, rating: 'safe', images: record.images.map(({ label, ...image }) => image),
});
assert.match((await share()).html, /审核后标题 · 社区绘集/, '明确安全的投稿仍可出完整卡');

// 旧审核器可能留下 approved + withdrawnAt 的冲突记录。公开读链一律尊重作者撤回。
const publicRecord = (await findCommunityRecord(env, id, ['approved'])).record;
await saveApproved({ ...publicRecord, withdrawnAt: 123, refEntry: { codexId: 'sample', entryId: 'source' } });
await rebuildCommunity(env);
assert.deepEqual((await readPublic()).entries, [], '重建不得让作者已撤回的旧记录重现');
assert.equal(await readCommunityRecord(env, 'approved', id), null, '互动入口不得读到撤回稿');
const returns = await communityGet({ env, request: new Request(origin + '/api/community?view=returns&codexId=sample&entryId=source') });
assert.deepEqual((await returns.json()).entries, []);
const withdrawnShare = await share();
assert.ok(!withdrawnShare.html.includes(publicRecord.title));
assert.ok(!withdrawnShare.html.includes('community/img/'));

const protectedImages = publicRecord.images.map(image => ({
  ...image, key: image.key.replace('/img/', '/protected-img/'), origKey: image.origKey.replace('/img/', '/protected-img/'),
}));
await saveApproved({ ...publicRecord, images: protectedImages, refEntry: { codexId: 'sample', entryId: 'source' } });
await rebuildCommunity(env);
const protectedUrl = '/r2/community/protected-img/' + id + '/1.webp';
assert.equal((await readPublic()).entries[0].images[1].file, protectedUrl);
const protectedReturns = await communityGet({ env, request: new Request(origin + '/api/community?view=returns&codexId=sample&entryId=source') });
assert.equal((await protectedReturns.json()).entries[0].images[1].file, protectedUrl);
assert.ok((await share()).html.includes(origin + protectedUrl), '受保护图在分享卡用正式站绝对地址');
const protectedJpeg = `community/protected-img/${id}/1.jpg`;
const protectedWebp = protectedJpeg.replace('.jpg', '.preview-q80.webp');
const publicJpeg = `community/img/${id}/2.jpg`;
const registry = 'community/preview-webp-q80.json';
await saveApproved({ ...publicRecord, images: [protectedImages[0],
  { ...protectedImages[1], key: protectedJpeg }, { ...publicRecord.images[2], key: publicJpeg, origKey: publicJpeg }],
  refEntry: { codexId: 'sample', entryId: 'source' } });
await rebuildCommunity(env);
await bucket.put(registry, 'broken JSON');
assert.equal((await readPublic()).entries[0].images[1].file, '/r2/' + protectedJpeg);
await bucket.put(registry, JSON.stringify({ version: 1, jpegKeys: [protectedJpeg, publicJpeg] }));
await bucket.put(protectedWebp, 'protected alternate');
const getProtectedPreview = () => getMedia({ env, params: { key: protectedWebp.split('/') },
  request: new Request(origin + '/r2/' + protectedWebp) });
const previews = (await readPublic()).entries[0].images;
assert.equal(previews[1].file, '/r2/' + protectedWebp);
assert.equal(previews[1].original, '/r2/' + protectedImages[1].origKey);
assert.equal(previews[2].file, `${env.STRINGS_PUBLIC_BASE}/${publicJpeg.replace('.jpg', '.preview-q80.webp')}`);
assert.equal(previews[2].original, '', '旧记录指回自身缩略图时换档也不能报告原图');
const backfilledReturns = await communityGet({ env, request: new Request(origin + '/api/community?view=returns&codexId=sample&entryId=source') });
assert.equal((await backfilledReturns.json()).entries[0].images[1].file, '/r2/' + protectedWebp);
const publicVariant = await getProtectedPreview();
assert.equal(publicVariant.status, 200);
assert.equal(publicVariant.headers.get('content-type'), 'image/webp');
assert.equal(publicVariant.headers.get('cache-control'), 'private, no-store');
await mutate('unpublish');
assert.equal((await getProtectedPreview()).status, 404, '下架后受保护 WebP 与 JPEG 一起失去授权');
assert.ok(!(await share()).html.includes(protectedUrl));

// 降级外壳的手动入口也要携带相同投稿和相同图片。
const savedWarn = console.warn;
console.warn = () => {};
try {
  const fallback = await share({ overrides: { ASSETS: { fetch: async () => new Response('missing', { status: 404 }) } } });
  assert.ok(fallback.html.includes(`entry=${id}&amp;image=2`));
} finally {
  console.warn = savedWarn;
}

for (const path of ['/strings.html', '/strings', '/strings/']) {
  assert.equal(communityLegacyTarget(`${origin}${path}?entry=${id}&image=2`), `/?c=community&entry=${id}&image=2`);
}
assert.equal(communityLegacyTarget(`${origin}/sub/strings.html?entry=${id}&image=3`), `/sub/?c=community&entry=${id}&image=3`);
assert.equal(communityLegacyTarget(`${origin}/strings.html?entry=${id}&image=Infinity`), `/?c=community&entry=${id}`);
assert.equal(communityLegacyTarget(`${origin}/strings.html?entry=${id}&image=-3`), `/?c=community&entry=${id}`);
assert.equal(communityLegacyTarget(`${origin}/strings.html?image=5`), '/?c=community');
const legacyPage = await readFile(new URL('../site/strings.html', import.meta.url), 'utf8');
assert.match(legacyPage, /community\/legacy-route\.js/);
assert.doesNotMatch(legacyPage, /communityGrid|communityMain|assets\/community\.js|detailMask/);

// 慢重建已读到旧稿件时，另一审核请求完成下架；慢请求不能把它重新写回公开列表。
// 同时覆盖已有聚合与首份聚合尚不存在的竞争。
for (const hadAggregate of [true, false]) {
  const racingBucket = new MemoryR2();
  const racingEnv = { ...env, STRINGS_BUCKET: racingBucket };
  const approvedKey = `community/approved/${id}.json`;
  await racingBucket.put(approvedKey, JSON.stringify({ ...record, images: [], nsfw: false }));
  if (hadAggregate) await rebuildCommunity(racingEnv);
  let interleaved = false;
  racingBucket.afterGet = async key => {
    if (key !== approvedKey || interleaved) return;
    interleaved = true;
    await racingBucket.delete(approvedKey);
    await rebuildCommunity(racingEnv);
  };
  await rebuildCommunity(racingEnv);
  assert.equal(interleaved, true);
  assert.equal(JSON.parse(racingBucket.objects.get('community/community.json')).entries.length, 0,
    `慢重建不得复活下架稿件（已有聚合：${hadAggregate}）`);
}

console.log('community codex backend / legacy compatibility: PASS');

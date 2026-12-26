import assert from 'node:assert/strict';
import { communityLegacyTarget } from '../site/assets/community/legacy-route.js';
import { atlasUrlForRoute, readUrlState } from '../site/assets/app/router.js';

const base = 'https://example.org';
for (const path of ['/strings', '/strings/', '/strings.html', '/sub/strings.html']) {
  for (const [query, entry, imageIndex] of [
    ['', '', 0],
    ['?image=8&entry=%20', '', 0],
    ['?entry=old%20%2F%20post&image=3', 'old / post', 2],
    ['?entry=作品甲&image=2.9', '作品甲', 1],
    ['?entry=first&image=0', 'first', 0],
    ['?entry=first&image=Infinity', 'first', 0],
  ]) {
    const url = new URL(communityLegacyTarget(base + path + query), base);
    assert.equal(url.pathname, path.startsWith('/sub/') ? '/sub/' : '/');
    globalThis.location = url;
    const route = readUrlState();
    assert.equal(route.codex, 'community');
    assert.equal(route.entry, entry);
    assert.equal(route.imageIndex, imageIndex);
  }
}

// 浏览器的手动入口和自动替换指向同一页，Back 不会回到重定向循环。
const link = { href: '' };
const redirected = [];
globalThis.document = { getElementById: id => id === 'communityRedirectLink' ? link : null };
globalThis.location = { pathname: '/strings', href: base + '/strings?entry=public-1&image=2',
  replace: target => redirected.push(target) };
try {
  await import('../site/assets/community/legacy-route.js?redirect-smoke');
  assert.deepEqual(redirected, ['/?c=community&entry=public-1&image=2']);
  assert.equal(link.href, redirected[0]);
} finally {
  delete globalThis.location;
  delete globalThis.document;
}

// 社区绘集筛选参数可编码进 URL 并无损读回；默认值不写进地址栏。
{
  globalThis.document = { baseURI: base + '/' };
  const route = {
    codex: 'community', hubZone: 'nsfw', hubSort: 'featured', hubCategory: '构图动作', hubTag: '同人二创',
    hubAuthor: 'uid:1005', hubModel: 'NAI v5', hubArtist: 'rella', hubTopic: '冬日', hubParams: true,
  };
  const encoded = atlasUrlForRoute(route);
  globalThis.location = new URL(encoded, base);
  const parsed = readUrlState();
  assert.equal(parsed.codex, 'community');
  assert.equal(parsed.hubZone, 'nsfw');
  assert.equal(parsed.hubSort, 'featured');
  assert.equal(parsed.hubCategory, '构图动作');
  assert.equal(parsed.hubTag, '同人二创');
  assert.equal(parsed.hubAuthor, 'uid:1005');
  assert.equal(parsed.hubModel, 'NAI v5');
  assert.equal(parsed.hubArtist, 'rella');
  assert.equal(parsed.hubTopic, '冬日');
  assert.equal(parsed.hubParams, true);

  for (const properties of [
    { hubSort: 'random' }, { hubSort: 'likes' }, { hubSort: 'featured' },
    { hubAuthor: 'uid:1005', hubReceived: true },
  ]) {
    globalThis.location = new URL(atlasUrlForRoute({ codex: 'community', ...properties }), base);
    const restored = readUrlState();
    for (const [key, value] of Object.entries(properties)) assert.equal(restored[key], value);
  }
  for (const hubSort of ['peers', 'returns']) {
    globalThis.location = new URL('/?c=community&sort=' + hubSort + '&peer=qa-001', base);
    assert.equal(readUrlState().hubSort, undefined);
    assert.equal(readUrlState().hubPeer, undefined);
    assert.equal(atlasUrlForRoute({ codex: 'community', hubSort, hubPeer: 'qa-001' }), '/?c=community');
  }
  globalThis.location = new URL('/?c=community&peer=qa-001&received=1', base);
  assert.equal(readUrlState().hubPeer, undefined);
  assert.equal(readUrlState().hubReceived, undefined);

  const plain = atlasUrlForRoute({ codex: 'community', hubSort: 'latest' });
  assert.equal(plain, '/?c=community');
  delete globalThis.location;
  delete globalThis.document;
}
console.log('community router URL tests passed');

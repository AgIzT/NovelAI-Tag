import assert from 'node:assert/strict';
import { communityLegacyTarget } from '../site/assets/community/legacy-route.js';
import { readUrlState } from '../site/assets/app/router.js';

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
console.log('community router URL tests passed');

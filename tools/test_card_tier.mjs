// 卡片小图档选档：node tools/test_card_tier.mjs
// 小图宽度够卡片实际像素的 85% 才用小图；没开小图档、外部书、本地版、没有宽高时一律用缩略图。
import assert from 'node:assert/strict';

const bodyClasses = new Set();
globalThis.location = { hostname: 'novelai.quicktagcloud.com', protocol: 'https:', origin: 'https://novelai.quicktagcloud.com' };
globalThis.document = { body: { classList: { contains: name => bodyClasses.has(name) } } };
globalThis.devicePixelRatio = 1;

const { state } = await import('../site/assets/app/state.js');
const { bannerCardUrl, cardTierWidth, cardUrl } = await import('../site/assets/app/media.js');

state.media = {
  baseUrl: 'https://assets.quicktagcloud.com',
  imagePrefix: 'images',
  originalPrefix: 'originals',
  localFallback: true,
  cardPrefix: 'cards',
};
const codex = { id: 'demo', assetPathMode: 'codex' };
const portrait = { id: 'demo-0001', image: 'demo-0001.jpg', imageWidth: 753, imageHeight: 1100, assetRev: 'abc123' };
const landscape = { id: 'demo-0002', image: 'demo-0002.v2.jpg', imageWidth: 1100, imageHeight: 753, assetRev: 'def' };
const at = (ratio, fn) => {
  globalThis.devicePixelRatio = ratio;
  try { return fn(); } finally { globalThis.devicePixelRatio = 1; }
};

// 小图宽度：竖图 480、横图（≥1.2）960、不放大、没有宽高为 0
assert.equal(cardTierWidth(portrait), 480);
assert.equal(cardTierWidth(landscape), 960);
assert.equal(cardTierWidth({ imageWidth: 1200, imageHeight: 1000 }), 960);
assert.equal(cardTierWidth({ imageWidth: 1199, imageHeight: 1000 }), 480);
assert.equal(cardTierWidth({ imageWidth: 300, imageHeight: 400 }), 300);
assert.equal(cardTierWidth({ image: 'x.jpg' }), 0);

// 电脑多列：约 250 宽 × 1.8 倍屏 → 小图
assert.equal(at(1.8, () => cardUrl(portrait, 250, codex)),
  'https://assets.quicktagcloud.com/cards/demo/demo-0001.webp?v=abc123');
// 手机两列：约 180 宽 × 3 倍屏 → 小图
assert.ok(at(3, () => cardUrl(portrait, 180, codex)));
// 手机单列：约 352 宽 × 3 倍屏 → 缩略图
assert.equal(at(3, () => cardUrl(portrait, 352, codex)), '');
// 横图跨两列：516 宽 × 2 倍屏 → 960 宽小图；扩展名只换最后一段
assert.equal(at(2, () => cardUrl(landscape, 516, codex)),
  'https://assets.quicktagcloud.com/cards/demo/demo-0002.v2.webp?v=def');
// 收藏、全站搜索里的跨书词条按来源书拼路径
assert.match(cardUrl({ ...portrait, assetCodexId: 'other' }, 250, codex), /\/cards\/other\/demo-0001\.webp\?v=abc123$/);

const book = { ...codex, cover: portrait.image };
const cover = { image: portrait.image, assetRev: portrait.assetRev };
assert.equal(bannerCardUrl(cover, book), cardUrl(portrait, 84, codex));
assert.equal(bannerCardUrl({ ...cover, image: 'cover-front-20261027.jpg' }, book), '', '独立封面不猜测小图');
const independent = { image: 'cover-front-20261027.jpg', assetRev: 'v1' };
const optedIn = { ...codex, cover: independent.image, coverRev: 'v1', coverCardRev: 'v1' };
assert.equal(bannerCardUrl(independent, optedIn), 'https://assets.quicktagcloud.com/cards/demo/cover-front-20261027.webp?v=v1');
assert.equal(bannerCardUrl(independent, { ...optedIn, coverCardRev: '' }), '');
assert.equal(bannerCardUrl({ ...independent, assetRev: 'v2' }, { ...optedIn, coverRev: 'v2' }), '', '换封面后过期的小图声明失效');
assert.equal(bannerCardUrl(independent, { ...optedIn, cover: 'another.jpg' }), '');
assert.equal(bannerCardUrl(independent, { ...optedIn, dataUrl: 'https://example.org/book.json' }), '');
assert.equal(at(3, () => bannerCardUrl(independent, optedIn, 2)), '');
assert.equal(bannerCardUrl(cover, { ...book, dataUrl: 'https://example.org/book.json' }), '');
assert.equal(bannerCardUrl(cover, { ...book, assetPathMode: 'relative' }), '');
assert.equal(bannerCardUrl(cover, codex), '', '虚拟书的首条有图词条仍沿用原图源');
assert.equal(at(3, () => bannerCardUrl(cover, book, 2)), '', '高分屏放大构图保留缩略图');
assert.equal(bannerCardUrl({ ...cover, assetCodexId: 'demo' }, { ...book, id: 'merged' }), cardUrl(portrait, 84, codex));

// 这些情况一律用缩略图
state.media.cardPrefix = '';
assert.equal(bannerCardUrl(cover, book), '');
assert.equal(cardUrl(portrait, 250, codex), '', '没开小图档');
state.media.cardPrefix = 'cards';
assert.equal(cardUrl(portrait, 250, { id: 'ext', assetPathMode: 'relative' }), '', '外部书');
assert.equal(cardUrl({ ...portrait, image: 'https://example.com/a.jpg' }, 250, codex), '', '已解析的绝对网址');
assert.equal(cardUrl({ ...portrait, imageWidth: 0 }, 250, codex), '', '没有宽高');
assert.equal(cardUrl(portrait, 0, codex), '', '卡片宽度未知');
bodyClasses.add('local-edition');
assert.equal(bannerCardUrl(cover, book), '');
assert.equal(cardUrl(portrait, 250, codex), '', '本地版');
bodyClasses.delete('local-edition');

// 本地预览走相对路径
globalThis.location.hostname = 'localhost';
assert.equal(cardUrl(portrait, 250, codex), 'cards/demo/demo-0001.webp?v=abc123');

console.log('card tier: PASS');

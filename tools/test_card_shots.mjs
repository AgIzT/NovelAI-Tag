// 一条词条带几张图：该不该并排、每张占多大、翻到第几张。只用合成词条，不读 site/data。
import assert from 'node:assert/strict';

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window ??= { innerWidth: 1440 };
const { state } = await import('../site/assets/app/state.js');
const { imageView } = await import('../site/assets/app/media.js');
const { parseSearchQuery } = await import('../site/assets/app/search.js');
const { canTile, setShot, shotCount, shotOf, tileLayout } = await import('../site/assets/app/card-images.js');

let serial = 0;
const P = [832, 1216], L = [1216, 832], S = [1024, 1024];
const entry = (sizes, extra = {}) => {
  const id = `e-${++serial}`;
  const images = sizes.map(([width, height], i) => ({ path: `${id}-${i}.webp`, original: `${id}-${i}.png`, width, height }));
  return { id, title: id, tags: 'tag', path: ['画风'], image: images[0].path, original: images[0].original,
    imageWidth: images[0].width, imageHeight: images[0].height, images, ...extra };
};
const device = (width, density = 'standard') => {
  window.innerWidth = width;
  state.density = density;
};
state.codex = { id: 'demo', entries: [] };
state.query = '';
device(1440);

// 哪些要并排
assert.equal(shotCount(entry([P])), 1);
assert.equal(shotCount(entry([P, L])), 2);
assert.equal(shotCount(entry([P, L], { communityId: 'c' })), 1, '绘集另有版式');
for (const [sizes, tiled] of [[[P], false], [[P, L], true], [[P, P, P], true], [[P, P, P, P], false]]) {
  assert.equal(canTile(entry(sizes)), tiled, `${sizes.length} 张`);
}
assert.equal(canTile(entry([P, L], { perImagePrompts: true })), false, '每张词不同的只放一张');
assert.equal(canTile(entry([P, [0, 0]])), false, '有一张不知道宽高就不并排');
device(390, 'compact');
assert.equal(canTile(entry([P, L])), false, '手机三列放不下');
device(390, 'standard');
assert.equal(canTile(entry([P, L])), true);
device(1440, 'compact');
assert.equal(canTile(entry([P, L])), true, '电脑紧凑照样并排');
device(1440);

// 有附属词条的卡走附属那一套
{
  const [a, kid] = [entry([P, P], { path: ['场景'] }), { ...entry([P], { path: ['场景'] }), title: '原版服装' }];
  state.codex = { id: 'suozhang', entries: [a, kid] };
  state.list = state.codex.entries;
  assert.equal(shotCount(a), 1);
  state.codex = { id: 'demo', entries: [] };
}

// 每张都按自己的比例露全、不越界、不重叠
const check = (sizes, width) => {
  const { height, boxes } = tileLayout(entry(sizes), width);
  const px = boxes.map(b => ({ l: b.left * width / 100, t: b.top * height / 100, w: b.width * width / 100, h: b.height * height / 100 }));
  px.forEach((b, i) => {
    assert.ok(b.l >= -0.01 && b.t >= -0.01 && b.l + b.w <= width + 0.01 && b.t + b.h <= height + 0.01, '不越界');
    assert.ok(Math.abs(b.w / b.h / (sizes[i][0] / sizes[i][1]) - 1) < 0.02, `第 ${i + 1} 张不裁`);
    assert.ok(Math.abs(boxes[i].px - b.w) < 0.01, '挑小图档用的宽度就是实际宽度');
    for (const o of px.slice(i + 1)) assert.ok(b.l + b.w <= o.l + 0.01 || b.t + b.h <= o.t + 0.01, '不重叠');
  });
  assert.ok(Math.abs(Math.max(...px.map(b => b.l + b.w)) - width) < 0.01, '铺满整张卡');
  return px;
};
for (const width of [366, 558, 700]) {
  for (const sizes of [[P, P], [P, L], [L, P], [L, L], [P, P, P], [L, P, P], [P, L, P], [S, S, S], [P, P, L]]) check(sizes, width);
}
assert.ok(check([P, P, P], 558).every(b => b.t === 0), '三张竖图排成一行');
{
  const [a, b, c] = check([L, P, P], 558);
  assert.ok(b.l > a.w && Math.abs(b.l - c.l) < 0.01 && c.t > b.t, '有横图时首图在左，另两张叠在右边');
}

// 换图只换文件和宽高
{
  const e = entry([P, L]);
  assert.equal(imageView(e, 0), e);
  const view = imageView(e, 1);
  assert.deepEqual([view.id, view.image, view.original, view.imageWidth, view.imageHeight],
    [e.id, e.images[1].path, e.images[1].original, ...L]);
  assert.equal(e.image, e.images[0].path, '不改原词条');
}

// 翻到第几张：记得住，换了搜索词从头算
{
  const e = entry([P, P, P, P]);
  assert.equal(shotOf(e), 0);
  setShot(e, 2);
  assert.equal(shotOf(e), 2);
  assert.equal(shotOf(entry([P, P, P, P])), 0, '各词条各记各的');
  state.query = '新的词';
  assert.equal(shotOf(e), 0);
}

// 每张词不同的图包：搜索词落在哪张就先看哪张，手动翻过以后听手动的
{
  const e = entry([P, P, P, P], { perImagePrompts: true, tags: 'girl, beach', characterPrompts: [{ prompt: 'red hair' }] });
  e.images[0].rawTag = e.tags;
  e.images[1].rawTag = 'girl, forest';
  e.images[2].rawTag = 'girl, snow mountain';
  e.images[3].rawTag = 'girl, snow mountain';
  e.images[3].characterPrompts = [{ prompt: 'blue hair' }];
  const search = text => {
    state.query = text;
    state.searchPlan = parseSearchQuery(text);
    return shotOf(e);
  };
  assert.equal(search('beach'), 0);
  assert.equal(search('snow_mountain'), 2, '一样多时取最前面那张');
  assert.equal(search('snow mountain, blue hair'), 3, '角色词也算');
  assert.equal(search('nothing here'), 0);
  search('forest');
  setShot(e, 0);
  assert.equal(shotOf(e), 0);
  assert.equal(search(''), 0);
}

console.log('card shots tests passed');

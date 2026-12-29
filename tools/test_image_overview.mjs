// 「全部 N」总览的行高：张数少放大到一屏放完，张数多停在最小行高。只算不画。
import assert from 'node:assert/strict';
import { overviewAspect, overviewHeight, overviewMinRow, overviewRow } from '../site/assets/app/overview-rows.js';

const portrait = 832 / 1216, landscape = 1216 / 832;
const repeat = (n, value) => Array(n).fill(value);
const desktop = { width: 640, height: 800, min: 92, max: 260, gap: 6 };

// 特别长、特别扁和没有宽高的图
assert.equal(overviewAspect(0), 1);
assert.equal(overviewAspect(NaN), 1);
assert.equal(overviewAspect(0.2), 0.5);
assert.equal(overviewAspect(5), 2.4);
assert.equal(overviewAspect(portrait), portrait);

// 一行放满就拉伸到整宽，最后一行不拉伸
assert.equal(overviewHeight([1, 1], 206, 100, 6), 100);
assert.equal(overviewHeight([1, 1, 1], 206, 90, 6), 100 + 6 + 90);
assert.equal(overviewHeight([2.4], 120, 100, 6), 50, '一张就比整行宽时缩到整宽');
assert.equal(overviewHeight([], 200, 100, 6), 0);

// 张数越多行越矮；放得下的都不用滚
let last = Infinity;
for (const n of [10, 16, 24, 40]) {
  const aspects = repeat(n, portrait), row = overviewRow(aspects, desktop);
  assert.ok(row <= last, `${n} 张的行高不该比更少张时还高`);
  assert.ok(overviewHeight(aspects, desktop.width, row, desktop.gap) <= desktop.height, `${n} 张一屏放完`);
  last = row;
}
assert.equal(overviewRow(repeat(154, landscape), desktop), desktop.min, '放不下就停在最小行高往下滚');
assert.equal(overviewRow(repeat(2, portrait), desktop), desktop.max);

// 手机：横图至少一行三张，竖图不会小得点不中
const phone = { cell: 78, low: 72, high: 110 };
const perRow = (aspect, width) => {
  const row = overviewMinRow([aspect], phone);
  return Math.floor((width + 6) / (aspect * row + 6));
};
assert.equal(perRow(landscape, 346), 3);
assert.equal(perRow(portrait, 346), 4);
assert.equal(overviewMinRow([], phone), 78);

console.log('image overview tests passed');

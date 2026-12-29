/* 「全部 N」总览一行该多高，只算不画。

   每行按图片比例铺满整宽，行高由浏览器拉平（styles.css 的 .overview-cell）。这里只挑起步的行高：
   张数少就放大，尽量一屏放完；张数太多就停在最小行高，往下滚。 */

/* 特别长、特别扁的图按这个范围裁切，免得一张占掉一整行 */
const MIN_ASPECT = 0.5;
const MAX_ASPECT = 2.4;

export const overviewAspect = ratio => Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, ratio > 0 ? ratio : 1));

/** 行高起步值是 row 时，铺出来一共多高。最后一行不拉伸，按起步值算。 */
export function overviewHeight(aspects, width, row, gap) {
  let total = 0;
  let sum = 0;
  let count = 0;
  for (const aspect of aspects) {
    if (count && (sum + aspect) * row + gap * count > width) {
      total += (width - gap * (count - 1)) / sum + gap;
      sum = 0;
      count = 0;
    }
    sum += aspect;
    count += 1;
  }
  return total + (count ? Math.min(row, (width - gap * (count - 1)) / sum) : 0);
}

/** 最小行高看图的宽窄：整套横图压矮一点、整套竖图留高一点，一格大约都是 cell 宽。 */
export function overviewMinRow(aspects, { cell, low, high }) {
  const mean = aspects.reduce((sum, aspect) => sum + aspect, 0) / (aspects.length || 1);
  return Math.min(high, Math.max(low, Math.round(cell / (mean || 1))));
}

export function overviewRow(aspects, { width, height, min, max, gap }) {
  for (let row = max; row > min; row -= 4) {
    if (overviewHeight(aspects, width, row, gap) <= height) return row;
  }
  return min;
}

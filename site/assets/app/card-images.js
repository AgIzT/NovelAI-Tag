/* 一条词条自己带几张图时，卡片怎么摆、现在看到第几张。只算，不碰卡片；画在 masonry.js（并排）和 card-links.js（角上小图）。
   - 两三张、词相同：并排在一张跨两列的卡里，只有一列时就在那一列里，每张都露全；
   - 其余：四张以上、每张词不同、相邻两列不齐退回单列、手机三列。只放一张，角上小图翻下一张。
   绘集套图另有版式（masonry.js 的 hub-*），附属词条走 entry-links.js，本地编辑看原样，都不归这里。 */
import { state, densityConfig } from './state.js';
import { currentPromptHighlightTerms, normalizeSearchMatchText, searchTextIncludes } from './search.js';
import { entryGroup } from './entry-links.js';

const TILE_MAX = 3;
const TILE_GAP = 4;

/** 这条要在卡片上露出的图有几张；单图、绘集、有附属的都是 1。 */
export function shotCount(e) {
  const images = e?.images;
  if (!(images?.length > 1) || e.communityId || images[0].path !== e.image) return 1;
  if (globalThis.document?.body?.classList?.contains('edit-mode') || entryGroup(e)) return 1;
  return images.length;
}

/* 每张图的宽高比；不该并排，或有一张不知道宽高时返回 null */
function tileRatios(e, cfg) {
  if (!(e?.images?.length <= TILE_MAX) || e.perImagePrompts || (cfg.mobile && state.density === 'compact') || shotCount(e) < 2) return null;
  const ratios = e.images.map(({ width, height }) => width / height);
  return ratios.every(ratio => ratio > 0 && ratio < Infinity) ? ratios : null;
}

export const canTile = (e, cfg = densityConfig()) => Boolean(tileRatios(e, cfg));

/** 并排时每张图在图框里的位置（占图框的百分比）和图框高度。两张和三张竖图排成一行；三张里有横图或方图，首图在左，另两张叠在右边。 */
export function tileLayout(e, width, cfg = densityConfig()) {
  const ratios = tileRatios(e, cfg);
  if (!ratios) return null;
  const [a, b, c] = ratios;
  const row = ratios.length < 3 || Math.max(...ratios) < 1;
  const stack = row ? 0 : 1 / (1 / b + 1 / c);
  const exact = row
    ? (width - TILE_GAP * (ratios.length - 1)) / ratios.reduce((sum, ratio) => sum + ratio)
    : (width - TILE_GAP + TILE_GAP * stack) / (a + stack);
  const height = Math.round(Math.min(exact, width * (cfg.imageMaxRatio || 1.9), cfg.imageMaxHeight || Infinity));
  const box = (left, top, w, h) => ({ left: left / width * 100, top: top / height * 100, width: w / width * 100, height: h / height * 100, px: w });
  if (row) {
    let left = 0;
    return { height, boxes: ratios.map(ratio => {
      const w = exact * ratio;
      left += w + TILE_GAP;
      return box(left - w - TILE_GAP, 0, w, height);
    }) };
  }
  const main = exact * a, left = main + TILE_GAP, side = width - left;
  const upper = (height - TILE_GAP) * stack / b;
  return { height, boxes: [
    box(0, 0, main, height), box(left, 0, side, upper), box(left, upper + TILE_GAP, side, height - upper - TILE_GAP),
  ] };
}

/* ---------- 看到第几张 ---------- */

let shots = new Map();   // 词条 → 角上翻到的那张；换了搜索词从头算
let shotsQuery = '';
const shotKey = e => `${e._srcCodexId || state.codex?.id}:${e.id}`;

/* 每张词不同的图包：搜索词落在哪张的词里，就先看哪张。几张一样多时取最前面的 */
function matchedShot(e) {
  const terms = e.perImagePrompts ? currentPromptHighlightTerms().map(normalizeSearchMatchText) : [];
  let best = 0, most = -1;
  if (terms.length) e.images.forEach((image, i) => {
    const words = (i && image.characterPrompts || e.characterPrompts || []).map(item => item.prompt);
    const text = normalizeSearchMatchText([i && image.rawTag || e.tags, ...words].join('\n'));
    const hits = terms.filter(term => searchTextIncludes(text, term)).length;
    if (hits > most) [best, most] = [i, hits];
  });
  return best;
}

export function shotOf(e) {
  const count = shotCount(e);
  if (count < 2) return 0;
  const query = String(state.query || '');
  if (query !== shotsQuery) {
    shotsQuery = query;
    shots = new Map();
  }
  return Math.min(shots.get(shotKey(e)) ?? matchedShot(e), count - 1);
}

export function setShot(e, index) {
  shots.set(shotKey(e), index);
}

/* 卡片角上的小图。两种卡用同一套：
   - 有附属词条的（谁跟着谁由 entry-links.js 算）：换到另一条，图、标题和提示词一起换，另有「带服装」整套复制；
   - 自己带好几张图又没并排的（card-images.js）：只换图；每张词不同的图包，提示词跟着图走。
   共同的规矩：
   - 角上永远是「下一张」：两张就是来回换，几张时依次翻，最后回到第一张；
   - 换面不改卡片大小：图框按母条，标题和提示词共用原来那块高度，下面的卡不会动；
   - 角上的图排在这一屏主图之后再下，还没到时只有字。
   卡片其余部分在 masonry.js。 */
import { t as uiText, uiMsg } from './ui-language.js';
import { state, densityConfig, DEFAULT_IMAGE_RATIO } from './state.js';
import { imageView, CARD_SPAN_MIN_ASPECT } from './media.js';
import {
  cancelPendingCardCopy, cardImageQueue, imageKey, layoutHeight, paintCardState, paintCardText, queueSideImage, setupImage,
} from './masonry.js';
import { copyEntry } from './copy.js';
import { currentHighlightTerms, renderHighlightedText } from './search.js';
import { animateUi, rhythmTiming } from './ui-motion.js';
import { prefersReducedMotion } from './utils.js';
import { cardFace, isPart, memberTitle, setCardFace } from './entry-links.js';
import { setShot, shotCount, shotOf } from './card-images.js';
import { cardBase, hasWarning, plainName, shortName, withParts } from './link-words.js';

const OFF_RATIO = 1.3;          // 横竖比和母条差这么多，就整张放进原来的图框，空处用同一张图虚化垫底
const FLIP_MS = 320;
const FLIP_WAIT_MS = 6000;      // 新图迟迟不来时，放大的小图最多替它顶这么久
const FADE_WAIT_MS = 400;       // 没有小图可放大时，旧图最多多留这么久

function aspectOf(entry) {
  const width = Number(entry?.imageWidth), height = Number(entry?.imageHeight);
  return width > 0 && height > 0 ? width / height : 1 / DEFAULT_IMAGE_RATIO;
}

function nextFace(group, face) {
  return group.members[(group.members.indexOf(face) + 1) % group.members.length];
}

/** 角上按钮「带服装」用哪一块：正看着哪块就带哪块，否则带第一块。 */
function cardPart(group, face) {
  return isPart(face) ? face : group.parts[0] || null;
}

/* 名字太长时「带…」按钮只留认得出的那个词 */
function partWord(part) {
  const name = plainName(part);
  if (name.length <= 4) return name;
  return name.match(/服装|服饰|队服|人物|角色|动作|杂项|背景|场景|风格|画风|体型|妆容|组件|外貌/)?.[0] || '';
}

/* ---------- 换面 ---------- */

/** 让卡片跟上它该在的那一面、那一张，再画角上小图。 */
export function syncCard(node) {
  const { _placement: placement, _group: group } = node;
  const face = cardFace(placement.entry, group);
  if (face !== node._entry) {
    turnCard(node, face, false);
    return;
  }
  const shot = group || placement.tiles ? 0 : shotOf(face);
  if (shot !== (node._shot || 0)) {
    turnShot(node, shot, false);
    return;
  }
  // 下面两样平时跟着换面和图片画好了，只有这个文件来得比卡片晚时才要补
  if (canName(node) && !node.querySelector('.card-face-name')) holdHeight(node, () => nameFace(node));
  if (!node.querySelector('.card-img-wrap').classList.contains('is-off')) {
    fitCardFace(node, placement.entry, imageView(face, shot));
    if (node.querySelector('.card-img').classList.contains('is-loaded')) syncCardBack(node);
  }
  paintCardLinks(node);
}

/* 节点、位置和卡片高度都不动，只换图、标题和提示词 */
function turnCard(node, face, animate = true) {
  const placement = node._placement;
  cancelPendingCardCopy(node);
  setCardFace(placement.entry, face);
  const show = () => {
    holdHeight(node, () => {
      node._entry = face;
      paintCardText(node, face, node._group);
      nameFace(node);
      paintCardState(node, face, node._group);
    });
    if (node._imageJob) cardImageQueue.cancel(node._imageJob);
    setupImage(node, placement);
    paintCardLinks(node);
  };
  if (animate) playFlip(node, face, show);
  else show();
}

/* 换到自己的第几张图。标题不动；每张词不同时，提示词和「命中」跟着换 */
function turnShot(node, shot, animate = true) {
  const { _placement: placement, _entry: entry } = node;
  cancelPendingCardCopy(node);
  const show = () => {
    node._shot = shot;
    if (entry.perImagePrompts) holdHeight(node, () => {
      paintCardText(node, entry, node._group);
      paintCardState(node, entry, node._group);
    });
    if (node._imageJob) cardImageQueue.cancel(node._imageJob);
    setupImage(node, placement);
    paintCardLinks(node);
  };
  if (animate) playFlip(node, imageView(entry, shot), show);
  else show();
}

/* 标题变高多少，提示词就让出多少，卡片总高不变。还没进页面的卡随后统一量，不用管 */
function holdHeight(node, change) {
  if (!node.isConnected) { change(); return; }
  const placement = node._placement;
  const row = node.querySelector('.card-title-row');
  const tags = node.querySelector('.card-tags');
  placement.core ??= layoutHeight(row) + placement.tagsHeight;
  change();
  placement.tagsHeight = Math.max(0, placement.core - layoutHeight(row));
  tags.style.height = `${placement.tagsHeight}px`;
  tags.classList.toggle('is-clipped', tags.scrollHeight > placement.tagsHeight + 1);
}

/* 标题写成「母条名 · 这面的名字」，这面的名字短时不从中间断行 */
const canName = ({ _group: group, _entry: face }) => group && face !== group.anchor && face.title.length < 8;

function nameFace(node) {
  if (!canName(node)) return;
  const { _group: group, _entry: face } = node;
  const terms = currentHighlightTerms();
  const title = node.querySelector('.card-title');
  renderHighlightedText(title, `${group.anchor.title} · `, terms);
  const own = document.createElement('span');
  own.className = 'card-face-name';
  renderHighlightedText(own, face.title, terms);
  title.append(own);
}

/* ---------- 角上小图和「带服装」 ---------- */

/* 角上按钮：没有就建，手机三列图墙上小图换成文字签。next 是下一张，点了翻过去 */
function paintCorner(node, next, { word, at, total, title, label = title, turn }) {
  const { _placement: placement } = node;
  const wrap = node.querySelector('.card-img-wrap');
  const kind = densityConfig().mobile && state.density === 'compact' && (placement.span || 1) < 2 ? 'card-chip' : 'card-pip';
  let corner = wrap.querySelector('.card-pip,.card-chip');
  if (corner && !corner.classList.contains(kind)) {
    dropCorner(node);
    corner = null;
  }
  if (!corner) {
    corner = document.createElement('button');
    corner.type = 'button';
    corner.className = `${kind} ui-press`;
    corner.innerHTML = '<span></span><i aria-hidden="true"></i>';
    wrap.append(corner);
  }
  corner.onclick = event => { event.stopPropagation(); turn(); };
  corner.querySelector('span').textContent = word(kind === 'card-chip');
  corner.querySelector('i').textContent = at ? `${at}/${total}` : '';
  corner.classList.toggle('is-many', total > 2);
  corner.title = title;
  corner.setAttribute('aria-label', label);
  if (kind === 'card-pip') sizePip(node, placement, corner, next, Boolean(node._group) && hasWarning(next));
  return corner;
}

function dropCorner(node) {
  dropCardLinks(node);
  node.querySelector('.card-pip,.card-chip')?.remove();
}

/* 一横一竖写「横图 / 竖图」，图自己有短名字（换了角色之类）写名字，其余写第几张 */
function shotWord(entry, index) {
  const [here, other] = [index, index ? 0 : 1].map(i => aspectOf(imageView(entry, i)));
  if (entry.images.length === 2 && !entry.perImagePrompts && Math.max(here, other) >= CARD_SPAN_MIN_ASPECT && Math.min(here, other) < 1) {
    return here > other ? uiText('横图') : uiText('竖图');
  }
  const name = String(entry.images[index].label || '').trim();
  return name.length <= 4 ? name : '';
}

function paintShotCorner(node) {
  const { _placement: placement, _entry: entry } = node;
  const total = placement.tiles ? 1 : shotCount(entry);
  if (total < 2) { dropCorner(node); return; }
  const next = ((node._shot || 0) + 1) % total;
  const word = shotWord(entry, next);
  paintCorner(node, imageView(entry, next), {
    word: () => word,
    at: total > 2 || !word ? next + 1 : 0, total,
    title: uiMsg('查看第 {0} / {1} 张', next + 1, total),
    label: uiMsg('查看第 {0} 张（共 {1} 张）', next + 1, total),
    turn: () => {
      setShot(entry, next);
      turnShot(node, next);
    },
  });
}

function paintCardLinks(node) {
  const { _group: group, _entry: face } = node;
  const actions = node.querySelector('.card-actions');
  let withBtn = actions?.querySelector('.card-with');
  if (!group) {
    withBtn?.remove();
    paintShotCorner(node);
    return;
  }
  const next = nextFace(group, face);
  const total = group.members.length;
  const name = next === group.anchor ? uiMsg('换回 {0}', next.title) : uiMsg('换到 {0}', next.title);
  paintCorner(node, next, {
    word: chip => (next === group.anchor ? uiText('主图') : chip ? plainName(next) : shortName(next)),
    at: total > 2 ? group.members.indexOf(next) + 1 : 0, total,
    title: total > 2 ? name + uiMsg('（共 {0} 张）', total) : name,
    turn: () => turnCard(node, next),
  });

  const part = cardPart(group, face);
  if (!part || !actions) { withBtn?.remove(); return; }
  if (!withBtn) {
    withBtn = document.createElement('button');
    withBtn.type = 'button';
    withBtn.className = 'mini-copy card-with ui-press';
    actions.prepend(withBtn);
  }
  const base = cardBase(group, face);
  withBtn.onclick = event => {
    event.stopPropagation();
    cancelPendingCardCopy(node);
    copyEntry(base, node, withParts(base, [part]));
  };
  const word = partWord(part);
  withBtn.textContent = word ? uiMsg('带{0}', word) : uiText('带上');
  withBtn.title = uiMsg('复制 {0}', `${memberTitle(base, group)} + ${part.title}`);
  withBtn.setAttribute('aria-label', withBtn.title);
}

/* 小图用它自己的横竖比例。大小跟着列宽走，跨两列的卡上略大一点，最高不过主图的一半 */
function sizePip(node, placement, pip, entry, silent) {
  const ratio = aspectOf(entry);
  const land = ratio >= CARD_SPAN_MIN_ASPECT;
  const wanted = state.itemWidth * (land ? 0.42 : 0.3) * ((placement.span || 1) > 1 ? 1.2 : 1);
  const width = Math.max(54, Math.min(wanted, land ? 132 : 104, placement.imageHeight * 0.5 * ratio));
  pip.style.width = `${Math.round(width)}px`;
  pip.style.height = `${Math.round(width / ratio)}px`;
  // 小图窄，「其他版本1」写成「版本1」
  const label = pip.querySelector('span');
  if (width < 68 && label.textContent.length > 4) label.textContent = plainName(entry);
  pip.classList.toggle('is-text', silent);
  const key = silent ? '' : imageKey(entry, entry.image);
  if (pip.dataset.image === key) return;
  dropCardLinks(node);
  pip.dataset.image = key;
  pip.querySelector('img')?.remove();
  if (silent) return;
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  pip.prepend(img);
  node._pipJob = queueSideImage(img, entry, width, placement);
}

/** 撤掉角上小图的下载任务；卡片回收和换图前调用。 */
export function dropCardLinks(node) {
  if (!node._pipJob) return;
  cardImageQueue.cancel(node._pipJob);
  node._pipJob = null;
}

/* ---------- 图框 ---------- */

/** 横竖和母条不一样的那面：整张放进原来的图框，卡片大小不变。 */
export function fitCardFace(node, anchor, face) {
  const wrap = node.querySelector('.card-img-wrap');
  const a = aspectOf(face), b = aspectOf(anchor);
  const off = face !== anchor && Math.max(a / b, b / a) > OFF_RATIO;
  wrap.classList.toggle('is-off', off);
  let back = wrap.querySelector('.card-back:not(.is-was)');
  if (!off) { back?.remove(); return; }
  if (!back) {
    back = document.createElement('img');
    back.className = 'card-back';
    back.alt = '';
    wrap.prepend(back);
  } else back.removeAttribute('src');
}

/** 主图到了以后，垫底的那张用同一个网址，不另外下载。 */
export function syncCardBack(node) {
  const back = node.querySelector('.card-back:not(.is-was)');
  const src = node.querySelector('.card-img')?.getAttribute('src');
  if (back && src && !back.getAttribute('src')) back.src = src;
}

/** 换面的动作：角上小图放大铺满图框，show 同时在下面换好真正的图。旧图垫在最底下，免得中间露出空框；
    新图到了才撤走放大的那张。小图还没到时改成旧图淡到新图。 */
function playFlip(node, face, show) {
  const wrap = node.querySelector('.card-img-wrap');
  const pip = wrap.querySelector('.card-pip');
  const small = pip?.querySelector('img.is-loaded');
  for (const left of wrap.querySelectorAll('.card-ghost,.card-under,.is-was')) left.remove();
  wrap.classList.remove('is-flipping', 'is-fading');
  const still = prefersReducedMotion() || document.documentElement.classList.contains('motion-off');
  if (still || typeof wrap.animate !== 'function') { show(); return; }

  const from = small && [pip.offsetLeft, pip.offsetTop, pip.offsetWidth, pip.offsetHeight];
  const src = small?.getAttribute('src');
  const W = wrap.clientWidth, H = wrap.clientHeight;
  const under = node.querySelector('.card-img');
  const main = document.createElement('img');
  main.className = 'card-img';
  under.style.objectFit = getComputedStyle(under).objectFit;
  const seen = under.classList.contains('is-loaded');
  under.onload = under.onerror = null;
  under.after(main);
  under.className = 'card-under';
  if (!seen) under.remove();
  wrap.querySelector('.card-back')?.classList.add('is-was');
  wrap.classList.add(small ? 'is-flipping' : 'is-fading');
  show();

  let giveUp = 0;
  const arrived = new Promise(done => {
    const check = () => {
      if (main.classList.contains('is-loaded') || wrap.classList.contains('is-error')) done();
    };
    main.addEventListener('load', check);
    main.addEventListener('error', check);
    giveUp = setTimeout(done, small ? FLIP_WAIT_MS : FADE_WAIT_MS);
    check();
  });
  const dropOld = () => {
    under.remove();
    wrap.querySelector('.is-was')?.remove();
  };
  const settle = () => {
    clearTimeout(giveUp);
    if (!main.isConnected) return;   // 又翻了一次，收尾归后一次
    wrap.classList.remove('is-flipping', 'is-fading');
  };
  // 角上的下一张等主图铺开再露面
  animateUi(wrap.querySelector('.card-pip,.card-chip'), [{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], { duration: 380 });
  if (!small) {
    arrived.then(() => new Promise(done => setTimeout(done, rhythmTiming(FLIP_MS, 'ease').duration))).then(() => { dropOld(); settle(); });
    return;
  }

  const whole = wrap.classList.contains('is-off') || getComputedStyle(main).objectFit === 'contain';
  const ratio = aspectOf(face);
  const w = whole ? Math.min(W, H * ratio) : W, h = whole ? w / ratio : H;
  const box = (left, top, width, height, radius) => ({
    left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, borderRadius: `${radius}px`,
  });
  const last = box((W - w) / 2, (H - h) / 2, w, h, 0);
  const timing = rhythmTiming(FLIP_MS, 'cubic-bezier(.22,1,.36,1)');
  const back = wrap.querySelector('.card-back:not(.is-was)');
  if (back) {
    back.src = src;
    back.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  }
  const ghost = document.createElement('img');
  ghost.className = 'card-ghost';
  ghost.alt = '';
  ghost.src = src;
  Object.assign(ghost.style, last);
  wrap.append(ghost);
  const grown = ghost.animate([box(...from, 9), last], timing).finished.catch(() => {});
  grown.then(dropOld);
  Promise.all([grown, arrived]).then(() => main.decode?.().catch(() => {})).then(() => {
    ghost.remove();
    settle();
  });
}

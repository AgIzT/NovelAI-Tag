/* 2026 合订本的卡面，两本书一套画法，金色都是持卡人自己的位置：
   读者卡一条线是一位 2026 年注册的用户，带星的投过稿；作者卡一条线是一篇 2026 年公开的投稿，带星的是精选。
   一张卡 = 三张贴图（线条、文字、线条走向）+ 一个着色器（卡纸、烫箔、浮雕、反光）。
   不支持 WebGL2 或显卡上下文丢失时，用同一套贴图画成不反光的平面卡。只画图，不碰账号和弹窗。 */
import { ROSTER } from './bound-2026-roster.js';

export const W = 1000, H = 1400;
// 每本书：分组 [标签, 篇幅]、带星的位置、组间留的空、线条粗细
const BOOKS = {
  reader: { seed: 20261231, groups: ROSTER.days, total: ROSTER.total, stars: ROSTER.stars, gap: 22, line: 1 },
  author: { seed: 20260611, groups: ROSTER.weeks, total: ROSTER.works, stars: ROSTER.featured, gap: 5, line: 1.35 },
};
const MONTH_LINE = 36;
const LABEL_FONT = '"Outfit","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';

const rng = seed => () => {
  seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

// ---------- 全书的页：长短疏密对所有人都一样，只有金色的不同 ----------
const CX = 500, BY = 912, LX = 418, LY = 700, SPREAD = 89 * Math.PI / 180;
function bindPages({ seed, groups, total, stars, gap }, skip) {
  const r = rng(seed), list = [], weight = total + gap * (groups.length - 1);
  let pos = 0;
  groups.forEach(([date, n], row) => {
    for (let k = 0; k < n; k++) {
      const u = n > 1 ? k / (n - 1) : .5;
      const s = (pos + k + .5) / weight * 2 - 1;
      const feather = 1 - .26 * Math.pow(Math.abs(2 * u - 1), 1.8);
      list.push({ s, row, date, k, len: (.46 + .5 * Math.pow(r(), 1.9)) * feather, seed: r() });
    }
    pos += n + gap;
  });
  for (const no of stars) {
    if (no === skip) continue;
    const p = list[no - 1];
    p.star = true; p.len = Math.min(1, p.len + .16 + p.seed * .2);
  }
  return list;
}
/* 卡：读者 { kind: 'reader', no 页码, starred 投过稿, name, uid }；作者 { kind: 'author', no 第一篇的编号, works 全部编号, name, uid } */
export const isAuthor = o => o.kind === 'author';

const cell = no => Math.floor((no - 1) / ROSTER.step), bound = {};
function book(o) {
  // 读者卡的星位取整过。持卡人投过稿时自己那颗已经画成金色，同一格里去掉一颗，免得多出来。
  const skip = o.starred ? ROSTER.stars.find(no => cell(no) === cell(o.no)) || 0 : 0;
  if (bound[o.kind]?.skip !== skip) bound[o.kind] = { skip, list: bindPages(BOOKS[o.kind], skip) };
  return bound[o.kind].list;
}
// 截止后补发的页码排在全书后面，借最后一页的位置画。
const pageAt = (o, no = o.no) => { const list = book(o); return list[Math.min(no, list.length) - 1]; };
const lastPage = o => Math.max(BOOKS[o.kind].total, o.no);
const others = o => isAuthor(o) ? o.works.filter(no => no !== o.no).map(no => pageAt(o, no)) : [];

function pagePath(p, len = p.len) {
  const a = p.s * SPREAD, sin = Math.sin(a), cos = Math.cos(a);
  const L = len / Math.hypot(sin / LX, cos / LY);
  const x0 = CX + p.s * 15, y0 = BY - (1 - p.s * p.s) * 7;
  const lift = L * (.16 + .2 * Math.abs(p.s));
  return [x0, y0, x0 + sin * L * .06, y0 - lift, x0 + sin * L * .56, y0 - cos * L * .56 - lift * .62, x0 + sin * L, y0 - cos * L];
}
const bez = (c, t) => {
  const m = 1 - t, a = m * m * m, b = 3 * m * m * t, d = 3 * m * t * t, e = t * t * t;
  return [a * c[0] + b * c[2] + d * c[4] + e * c[6], a * c[1] + b * c[3] + d * c[5] + e * c[7]];
};
function trace(g, c) { g.moveTo(c[0], c[1]); g.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]); }
function star(g, x, y, r, pinch = .16) {
  g.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 - Math.PI / 2, b = a + Math.PI / 4, c = a + Math.PI / 2;
    if (!i) g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    g.quadraticCurveTo(x + Math.cos(b) * r * pinch, y + Math.sin(b) * r * pinch, x + Math.cos(c) * r, y + Math.sin(c) * r);
  }
  g.closePath(); g.fill();
}

// ---------- 画布 ----------
function board(scale, fill = '#000') {
  const c = document.createElement('canvas');
  c.width = W * scale; c.height = H * scale;
  const g = c.getContext('2d', { willReadFrequently: false });
  g.fillStyle = fill; g.fillRect(0, 0, c.width, c.height);
  g.scale(scale, scale);
  return [c, g];
}
const RED = '#f00', GREEN = '#0f0', BLUE = '#00f', DIM = 'rgb(168,0,0)';

// 数字用六道平行线刻出来，和书页是同一种线
function lineNumeral(scale) {
  const [c, g] = board(scale);
  const y = 1010, h = 172, w = 184, sw = 46, x = [64, 286, 530, 752];
  const iw = w - sw, ih = h - sw, o = sw / 2;
  const paths = {
    0: (X, Y) => { g.ellipse(X + iw / 2, Y + ih / 2, iw / 2, ih / 2, 0, 0, 7); },
    2: (X, Y) => {
      const r = iw * .5;
      g.moveTo(X, Y + r * .72);
      g.bezierCurveTo(X + iw * .02, Y - r * .24, X + iw, Y - r * .24, X + iw, Y + r * .66);
      g.bezierCurveTo(X + iw, Y + ih * .66, X + iw * .1, Y + ih * .62, X, Y + ih);
      g.lineTo(X + iw + o, Y + ih);
    },
    6: (X, Y) => {
      const r = ih * .315, cy = Y + ih - r;
      g.moveTo(X + iw * .82, Y - o * .1);
      g.bezierCurveTo(X + iw * .3, Y + ih * .1, X, Y + ih * .36, X, cy);
      g.ellipse(X + iw / 2, cy, iw / 2, r, 0, Math.PI, -Math.PI, true);
    },
  };
  [2, 0, 2, 6].forEach((d, i) => {
    [[46, 1], [39.5, 0], [29, 1], [22.5, 0], [12, 1], [5.5, 0]].forEach(([lw, on]) => {
      g.beginPath(); paths[d](x[i] + o, y + o);
      g.lineWidth = lw; g.lineJoin = 'miter'; g.miterLimit = 8; g.strokeStyle = on ? GREEN : '#000'; g.stroke();
    });
  });
  return c;
}

function logo(g, x, y, size) {
  g.save(); g.translate(x, y); g.scale(size / 64, size / 64);
  g.save(); g.translate(32, 36); g.scale(1.3, 1.3); g.translate(-33, -32);
  g.fill(new Path2D('M30.7 21.4C27 18.6 21.6 17.4 16.8 18.2c-.95.16-1.65 1-1.65 1.95v22.8c0 1.2 1.07 2.1 2.25 1.9 4.3-.72 9.55-.2 13.25 2.05zM33.3 21.4C37 18.6 42.4 17.4 47.2 18.2c.95.16 1.65 1 1.65 1.95v22.8c0 1.2-1.07 2.1-2.25 1.9-4.3-.72-9.55-.2-13.25 2.05z'));
  g.restore(); g.restore();
}

function text(g, str, x, y, size, weight = 500, align = 'left', spacing = 0) {
  g.font = `${weight} ${size}px ${LABEL_FONT}`; g.textAlign = align; g.letterSpacing = spacing + 'px'; g.fillText(str, x, y);
}
// 昵称后面跟小一号的 #UID，都不越过中间的书脊。昵称缩到 36 还放不下，号码换到下一行；昵称本身一行也放不下时折成两行
function nameText(g, str, tag, x, y, max) {
  g.letterSpacing = '0px'; g.textAlign = 'left';
  const wide = (t, size) => { g.font = `600 ${size}px ${LABEL_FONT}`; return g.measureText(t).width; };
  g.font = `500 30px ${LABEL_FONT}`;
  const tail = tag ? g.measureText(tag).width + 14 : 0;
  const fit = (from, to, room) => { let size = from; while (size > to && wide(str, size) > room) size--; return wide(str, size) <= room && size; };
  const put = (t, size, dy = 0) => { const w = wide(t, size); g.fillText(t, x, y + dy); return w + 14; };
  const inline = fit(48, tag ? 36 : 34, max - tail), above = !inline && tag && fit(44, 34, max);
  let end = 0;
  if (inline) end = put(str, inline);
  else if (above) put(str, above, -42);
  else {
    const ch = [...str]; let a = ch.length;
    while (a > 1 && wide(ch.slice(0, a).join(''), 34) > max) a--;
    let rest = ch.slice(a);
    if (wide(rest.join(''), 34) + tail > max) { while (rest.length && wide(rest.join('') + '…', 34) + tail > max) rest.pop(); rest.push('…'); }
    put(ch.slice(0, a).join(''), 34, -42);
    end = put(rest.join('').trim(), 34);
  }
  g.fillStyle = DIM;
  text(g, tag, x + end, y, 30, 500);
}

// 一整句放不下时只截短昵称，不顶到卡边
function fitName(g, name, line, max) {
  g.font = `500 29px ${LABEL_FONT}`; g.letterSpacing = '0px';
  const letters = [...name], fits = str => g.measureText(str).width <= max;
  if (fits(line(name))) return line(name);
  while (letters.length > 1 && !fits(line(letters.join('') + '…'))) letters.pop();
  return line(letters.join('') + '…');
}

// 作者的金色烟花：固定 20 根，长短错落，尾巴是圆点；转角和长短随页码略变，每张不完全一样
const RAYS = [1, .7, .86, .58];
function burst(g, x, y, R, no) {
  const n = RAYS.length * 5, r = rng(no * 977 + 5), turn = r() * Math.PI;
  const rays = Array.from({ length: n }, (_, i) => {
    const k = RAYS[i % RAYS.length], a = turn + (i + (r() - .5) * .32) / n * Math.PI * 2, len = R * k * (1 - r() * .16);
    return [x + Math.cos(a) * len, y + Math.sin(a) * len, k];
  });
  const line = (w, color) => rays.forEach(([ex, ey, k]) => {
    g.strokeStyle = color; g.lineWidth = w * (.7 + .3 * k); g.beginPath(); g.moveTo(x, y); g.lineTo(ex, ey); g.stroke();
  });
  g.fillStyle = '#000'; g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill();
  line(4.6, '#000'); line(2, BLUE);
  g.fillStyle = BLUE;
  rays.forEach(([ex, ey, k]) => { g.beginPath(); g.arc(ex, ey, k > .95 ? 4.4 : 2 + k * 1.4, 0, 7); g.fill(); });
  star(g, x, y, Math.min(36, R * .5));
}

// 暗纹：绘图模型名，像环衬的压花，只在反光时看得清。NovelAI 四代隔开排，免得挤在一起
const MODELS = ['NovelAI V5', 'Anima', 'SDXL', 'MOSS-Image', 'NovelAI V3', 'Illustrious', 'Flux', 'NovelAI V4.5', 'Krea2', 'NoobAI', 'NovelAI V4', 'Qwen-Image', 'NewBie'];
function pattern(scale) {
  const [c, g] = board(scale), size = 21, gap = 4.5, sep = 46;
  g.fillStyle = GREEN; g.textBaseline = 'middle'; g.textAlign = 'center'; g.letterSpacing = '0px';
  g.font = `600 ${size}px ${LABEL_FONT}`;
  // 以书脊为圆心，一圈圈往外，每圈接着念名单；接缝在正下方，本来就不画
  for (let i = 0, R = 224; R < 1060; i++, R += 37) {
    let at = -Math.PI * R + i * 61, k = i * 5;
    const put = (adv, draw) => {
      const a = (at + adv / 2) / R; at += adv;
      const x = CX + Math.sin(a) * R, y = BY - Math.cos(a) * R;
      if (x < -20 || x > W + 20 || y < -20 || y > 1010) return;
      g.save(); g.translate(x, y); g.rotate(a); draw(); g.restore();
    };
    while (at < Math.PI * R) {
      const name = MODELS[k++ % MODELS.length];
      for (const ch of name) put(g.measureText(ch).width + gap, () => g.fillText(ch, 0, 0));
      put(sep, () => star(g, 0, 0, 6.5));
    }
  }
  return c;
}

function burstBase(o, scale) {
  const [lines, g] = board(scale);
  g.lineCap = 'round';
  const PAGES = book(o), { line } = BOOKS[o.kind];
  for (const p of [...PAGES].sort((a, b) => a.seed - b.seed)) {
    const v = p.star ? 255 : 58 * line + Math.pow(p.seed * 7.13 % 1, 1.5) * 185 / line;
    g.lineWidth = (p.star ? 1.5 : .85) * line;
    g.strokeStyle = `rgb(${v},0,0)`; g.beginPath(); trace(g, pagePath(p)); g.stroke();
  }
  for (const p of PAGES) {
    const c = pagePath(p);
    if (p.star) { g.fillStyle = GREEN; star(g, c[6], c[7], 9 + p.seed * 7); }
    else { g.fillStyle = RED; g.beginPath(); g.arc(c[6], c[7], (1 + p.seed * 1.5) * line, 0, 7); g.fill(); }
  }
  g.globalCompositeOperation = 'lighter';
  g.drawImage(lineNumeral(scale), 0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
  // 书脊往下把卡片分成左右两页
  g.fillStyle = GREEN; g.fillRect(CX - 1.1, BY - 4, 2.2, H - BY + 4);

  const [flow, f] = board(scale / 2, 'rgb(255,128,128)');
  f.lineCap = 'round'; f.lineWidth = 9;
  for (let i = 0; i < PAGES.length; i += isAuthor(o) ? 1 : 3) {
    const c = pagePath(PAGES[i], Math.min(1.03, PAGES[i].len + .1));
    let a = bez(c, 0);
    for (let k = 1; k <= 12; k++) {
      const b = bez(c, k / 12), th = Math.atan2(b[1] - a[1], b[0] - a[0]) * 2;
      f.strokeStyle = `rgb(${128 + 127 * Math.cos(th)},${128 + 127 * Math.sin(th)},${(PAGES[i].s * .5 + .5) * 255})`;
      f.beginPath(); f.moveTo(a[0], a[1]); f.lineTo(b[0], b[1]); f.stroke();
      a = b;
    }
  }
  return { lines, flow };
}

export function drawFront(o, scale) {
  const { lines: mask, flow } = burstBase(o, scale), g = mask.getContext('2d');
  const me = pageAt(o), author = isAuthor(o);
  // 作者的第一篇炸开一圈，人人一样大；靠边的收短一点、圈小一点，不出卡、不压数字
  let R = author ? 112 : 30, reach = author ? .93 : 1, c = pagePath(me, reach);
  if (author) {
    R = Math.min(R, 40 + Math.max(0, 1002 - c[7]) * .5);
    while (reach > .5 && (c[6] < 40 + R || c[6] > W - 40 - R)) c = pagePath(me, reach -= .01);
  }
  g.globalCompositeOperation = 'source-over';
  g.lineCap = 'round';
  // 其余几篇也是金线，细一档，不抢第一篇
  for (const p of others(o)) {
    const e = pagePath(p, Math.max(p.len, .7));
    g.strokeStyle = '#000'; g.lineWidth = 6; g.beginPath(); trace(g, e); g.stroke();
    g.strokeStyle = BLUE; g.lineWidth = 2.2; g.beginPath(); trace(g, e); g.stroke();
    g.fillStyle = '#000'; star(g, e[6], e[7], 22, .3); g.fillStyle = BLUE; star(g, e[6], e[7], 15);
  }
  g.strokeStyle = '#000'; g.lineWidth = 9; g.beginPath(); trace(g, c); g.stroke();
  g.strokeStyle = BLUE; g.lineWidth = 3.6; g.beginPath(); trace(g, c); g.stroke();
  const [x, y] = [c[6], c[7]];
  if (author) {
    burst(g, x, y, R, o.no);
  } else {
    g.fillStyle = '#000'; star(g, x, y, 40, .3);
    g.fillStyle = BLUE; star(g, x, y, 30);
  }

  const [ink, t] = board(scale);
  t.drawImage(pattern(scale), 0, 0, W, H);
  t.fillStyle = RED;
  logo(t, 58, 58, 52);
  text(t, '法典图鉴', 122, 98, 31, 600, 'left', 1);
  text(t, '合订本', W - 64, 98, 31, 500, 'right', 1);
  // 没设昵称时默认名是「用户 #UID」，号码只写一次
  const tag = o.uid ? `#${o.uid}` : '', name = tag && o.name.endsWith(' ' + tag) ? o.name.slice(0, -tag.length - 1) : o.name;
  nameText(t, name, tag, 64, 1292, 408);
  t.fillStyle = RED;
  const unit = author ? '篇' : '页';
  text(t, `第 ${o.no} ${unit}`, W - 64, 1292, 48, 600, 'right');
  t.fillStyle = DIM;
  text(t, author ? `作者 · 投稿 ${o.works.length} 篇` : `读者 · ${+me.date.slice(0, 2)} 月 ${+me.date.slice(3)} 日加入`, 64, 1338, 27, 500);
  text(t, `共 ${lastPage(o)} ${unit}`, W - 64, 1338, 27, 500, 'right');
  return { mask, ink, flow };
}

export function drawBack(o, scale) {
  const [mask, g] = board(scale), [ink, t] = board(scale), [flow] = board(scale / 2, 'rgb(1,128,128)');
  const PAGES = book(o), me = pageAt(o), rest = others(o), mine = new Set([me, ...rest]);
  // 注册一天一行；投稿大半在 12 月，按月分段、写满换行
  const lines = isAuthor(o) ? ROSTER.months.flatMap(([month, n]) => Array.from({ length: Math.ceil(n / MONTH_LINE) },
    (_, i) => [i ? '' : month, Math.min(MONTH_LINE, n - i * MONTH_LINE)])) : ROSTER.days;
  const top = 176, x0 = 168, row = Math.min(40, 915 / lines.length), size = row / 28.6;
  const pitch = (W - 64 - x0) / Math.max(...lines.map(([, n]) => n));
  const spots = new Map();
  let i = 0, label = '', gold;
  lines.forEach(([name, n], d) => {
    const y = top + d * row, from = i;
    if (name) { label = [name, y]; gold = false; }
    for (; i < from + n; i++) {
      spots.set(PAGES[i], [x0 + (i - from + .5) * pitch, y + 10 * size]);
      gold ||= mine.has(PAGES[i]);
    }
    if (lines[d + 1]?.[0] === '') return;
    t.fillStyle = gold ? RED : 'rgb(150,0,0)';
    text(t, label[0], 64, label[1] + 10 * size + 7, 20, gold ? 700 : 500);
  });
  for (const p of PAGES) {
    if (mine.has(p)) continue;
    const [x, y] = spots.get(p);
    if (p.star) { g.fillStyle = GREEN; star(g, x, y, 10.5 * size); }
    else { g.fillStyle = `rgb(${165 + p.seed * 90},0,0)`; const h = (13 + p.seed * 7) * size; g.fillRect(x - .9 * size, y - h / 2, 1.8 * size, h); }
  }
  for (const p of rest) {
    const [x, y] = spots.get(p);
    g.fillStyle = '#000'; star(g, x, y, 19 * size, .4);
    g.fillStyle = BLUE; star(g, x, y, 14 * size);
  }
  const [mx, my] = spots.get(me);
  g.fillStyle = '#000'; g.beginPath(); g.arc(mx, my, 23, 0, 7); g.fill();
  g.fillStyle = BLUE; g.fillRect(mx - 1.8, my - 27, 3.6, 54); star(g, mx, my, 21);

  t.fillStyle = RED;
  logo(t, 58, 58, 52);
  text(t, '法典图鉴', 122, 98, 31, 600, 'left', 1);
  text(t, '2026 合订本', W - 64, 98, 31, 500, 'right', 1);
  const y = 1172;
  // 图例：前面画图上的记号，后面写它是什么、有多少
  const author = isAuthor(o), place = !author ? `第 ${o.no} 页` : rest.length ? `${o.works.length} 篇` : `第 ${o.no} 篇`;
  g.fillStyle = BLUE; g.fillRect(74.4, y - 38, 3.2, 48); star(g, 76, y - 14, 18);
  text(t, fitName(t, o.name, name => `${name} · ${place}`, W - 172), 108, y - 4, 29, 500);
  g.fillStyle = RED; [22, 28, 20].forEach((h, i) => g.fillRect(66 + i * 9, y + 38 - h / 2, 2.4, h));
  const all = author ? `${lastPage(o)} 篇投稿` : `${lastPage(o)} 位读者`;
  text(t, all, 108, y + 48, 29, 500);
  const x = 108 + t.measureText(all).width + 48;
  g.fillStyle = GREEN; star(g, x + 12, y + 38, 15);
  text(t, `${BOOKS[o.kind].stars.length} ${author ? '篇精选' : '位作者'}`, x + 44, y + 48, 29, 500);
  g.fillStyle = GREEN; g.fillRect(64, y + 88, W - 128, 2);
  t.fillStyle = DIM;
  text(t, '2026 年 12 月 31 日 24:00 装订', 64, y + 136, 25, 500);
  text(t, 'naitag.com · novelai.quicktagcloud.com', 64, y + 172, 25, 500);
  return { mask, ink, flow };
}

// ---------- 着色器 ----------
const VS = `#version 300 es
in vec2 p; out vec2 v; void main(){ v=p*.5+.5; gl_Position=vec4(p,0.,1.); }`;
const FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D uMask,uInk,uFlow;
uniform vec2 uTilt; uniform float uDark,uOpen,uGold,uBack;
const vec2 S=vec2(1000.,1400.);
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
vec3 spectrum(float x){ return .5+.5*cos(6.28318*(x+vec3(0.,.33,.67))); }
vec3 ramp(vec3 a,vec3 b,vec3 c,vec3 d,vec3 e,float x){
  x=abs(mod(x+1.,2.)-1.)*4.;            // 到头折返，倾斜时颜色来回流动，不会跳
  return x<1.?mix(a,b,x):x<2.?mix(b,c,x-1.):x<3.?mix(c,d,x-2.):mix(d,e,x-3.); }
vec3 night(float x){ return ramp(vec3(1.,.74,.56),vec3(1.,.55,.68),vec3(.74,.54,1.),vec3(.48,.60,1.),vec3(.62,.93,.98),x); }
vec3 day(float x){ return ramp(vec3(.93,.38,.27),vec3(.86,.20,.47),vec3(.50,.24,.86),vec3(.23,.28,.88),vec3(.05,.55,.76),x); }
float rbox(vec2 p,vec2 b,float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
void main(){
  vec2 uv=vec2(v.x,1.-v.y), P=uv*S;
  float edge=rbox(P-S*.5,S*.5,46.), aa=fwidth(edge);
  float alpha=1.-smoothstep(-aa,aa*.2,edge);
  if(alpha<=0.){ o=vec4(0.); return; }

  // 视线和灯的半角在卡面上的投影：倾斜、位置都会改变它，反光由此滑动
  vec2 Hx=uTilt*1.15+(uv-vec2(.5,.42))*vec2(.62,.8)+vec2(.10,-.16);
  vec2 Lx=normalize(uTilt*1.4+vec2(-.55,-.85));

  vec3 m=texture(uMask,uv).rgb;
  float ink=texture(uInk,uv).r;
  vec3 fl=texture(uFlow,uv).rgb;
  float ang=atan(fl.g*2.-1.004,fl.r*2.-1.004)*.5;
  vec2 T=vec2(cos(ang),sin(ang)), N=vec2(-T.y,T.x);
  float t=fl.b;

  // 展开：从书脊往外长
  vec2 q=(P-vec2(500.,905.)); q.y*=.62;
  float rad=length(q)/440.;
  float below=smoothstep(960.,1000.,P.y)*(1.-uBack);
  float reach=mix(rad,(P.x+P.y*.25)/1350.*.9+.25,max(below,uBack));
  reach=mix(reach,.80+uv.x*.32,smoothstep(170.,130.,P.y)*(1.-uBack));
  float front=uOpen*1.35;
  float shown=uOpen>.995?1.:smoothstep(front,front-.16,reach);
  float lead=smoothstep(.2,0.,abs(front-.08-reach))*step(uOpen,.995)*step(.001,uOpen);
  m.rg*=shown;
  float goldShown=uBack>.5?smoothstep(0.,.4,uGold):smoothstep(uGold*1.3,uGold*1.3-.12,rad);
  m.b*=goldShown;

  // ---- 卡纸 ----
  float grain=noise(P*1.7)*.5+noise(P*.8+7.)*.5-.5;
  float heart=exp(-dot((P-vec2(500.,870.))/vec2(300.,250.),(P-vec2(500.,870.))/vec2(300.,250.)))*(1.-uBack);
  vec3 stock;
  float sheenA=dot(uv-.5,vec2(.55,.85))+dot(uTilt,vec2(.9,1.1));
  if(uDark>.5){
    vec3 a=vec3(.034,.038,.092), b=vec3(.096,.068,.190), c=vec3(.026,.024,.060);
    stock=mix(a,b,smoothstep(.05,.66,uv.y)); stock=mix(stock,c,smoothstep(.66,1.,uv.y));
    stock+=heart*mix(vec3(.13,.09,.32),vec3(.36,.19,.34),smoothstep(.3,1.,heart))*uOpen;
    stock+=.05*exp(-pow((sheenA-.12)*3.4,2.))*vec3(.62,.66,1.);
    stock*=1.+grain*.16;
  }else{
    vec3 a=vec3(.945,.950,.995), b=vec3(.992,.955,.955), c=vec3(.965,.950,.992);
    stock=mix(a,b,smoothstep(.0,.62,uv.y+.18*(uv.x-.5))); stock=mix(stock,c,smoothstep(.6,1.,uv.y));
    vec3 pearl=night(sheenA*.85+.45+noise(P*.0035)*.35);
    stock*=mix(vec3(1.),.72+.30*pearl,.50);
    stock+=.05*exp(-pow((sheenA-.12)*3.,2.));
    stock=mix(stock,vec3(1.,.985,.97),heart*.55*uOpen);
    stock*=1.+grain*.035;
  }

  // 星屑 / 珠光粉
  vec3 dust=vec3(0.);
  for(int i=0;i<2;i++){
    vec2 cs=i==0?vec2(5.5):vec2(9.), id=floor(P/cs), c=fract(P/cs)-.5;
    float h=hash(id+float(i)*17.3);
    if(h>.86){
      float a=h*917.; vec2 nd=vec2(cos(a),sin(a))*(.15+.75*fract(h*77.7));
      float g=exp(-dot(Hx*1.25-nd,Hx*1.25-nd)*26.);
      float d=smoothstep(.34,.0,length(c-(vec2(fract(h*31.),fract(h*57.))-.5)*.5));
      dust+=g*d*mix(vec3(1.),spectrum(h*41.),.45);
    }
  }
  // 背面左侧是日期，星尘落在旁边会看成小数点
  if(uBack>.5) dust*=smoothstep(.155,.175,uv.x);
  stock+=dust*(uDark>.5?.62:.0);
  stock+=dust*(1.-uDark)*.05;

  // ---- 暗纹：和卡纸同色的光油，斜着看才亮 ----
  float pat=texture(uInk,uv).g*(1.-uBack);
  if(pat>.003){
    vec2 pe=1.2/S;
    float bevel=dot(vec2(texture(uInk,uv+vec2(pe.x,0.)).g-texture(uInk,uv-vec2(pe.x,0.)).g,texture(uInk,uv+vec2(0.,pe.y)).g-texture(uInk,uv-vec2(0.,pe.y)).g),Lx);
    float sweep=exp(-pow((dot(uv-.5,vec2(.75,.95))+dot(uTilt,vec2(1.5,1.7))-.05)*2.6,2.));
    // 避开文字、数字和书页，下半张留干净；金星落定时一圈圈荡出去
    vec3 near5=textureLod(uMask,uv,5.).rgb;
    float quiet=(1.-smoothstep(900.,985.,P.y))*(1.-clamp(textureLod(uInk,uv,5.2).r*9.,0.,1.))*(1.-clamp((near5.r*1.6+near5.g*2.+near5.b*2.)*2.2,0.,.92));
    quiet*=uGold>.995?1.:smoothstep(rad*.55-.05,rad*.55+.12,uGold);
    vec3 pc=uDark>.5?night(uv.x*.92+.04+dot(uTilt,vec2(.3,.2))):day(uv.x*.92+.04+dot(uTilt,vec2(.3,.2)));
    if(uDark>.5) stock+=pat*quiet*(pc*(.045+.200*sweep)+bevel*(.04+.12*sweep));
    else stock=mix(stock,pc,pat*quiet*(.065+.22*sweep))+bevel*pat*quiet*.07;
  }

  // ---- 浮雕：箔压进纸里 ----
  vec2 e=1.6/S;
  #define HH(d) dot(textureLod(uMask,uv+d,1.2).rgb,vec3(.25,1.,1.))
  vec2 gr=vec2(HH(vec2(e.x,0.))-HH(vec2(-e.x,0.)),HH(vec2(0.,e.y))-HH(vec2(0.,-e.y)));
  float relief=dot(gr,Lx);
  float near=clamp(HH(vec2(0.)),0.,1.)*max(shown,m.b);
  stock*=1.-clamp(relief,-1.,1.)*(uDark>.5?.5:.10)*near;

  // ---- 细线箔：垂直于灯的线最亮，角度一变亮带就扫过去 ----
  float along=dot(T,Hx), across=dot(N,Hx);
  float band=mix(exp(-along*along*13.),.55+.45*exp(-along*along*8.),uBack);
  float phase=mix(t*.92+.04+across*.34+rad*.06,uv.x*.92+.04+dot(uTilt,vec2(.22,.16)),uBack);
  float root=max(uBack,smoothstep(.02,.42,rad));
  vec3 foil;
  if(uDark>.5){
    vec3 c0=night(phase);
    foil=c0*(.66+.56*band)*mix(.60,1.,root)+mix(c0,spectrum(across*2.2+t*1.4),.35)*pow(band,3.)*.34;
    foil+=vec3(1.,.93,.9)*pow(band,9.)*.30*root;
    foil+=lead*vec3(1.,.86,.72)*1.2;
  }else{
    vec3 c0=day(phase);
    foil=mix(c0*.74,c0*1.06+.07,band);
    foil=mix(foil,vec3(.95,.42,.52),lead*.8);
  }
  // ---- 平箔：数字、书脊、别人的星，颜色和上面的书页左右对齐 ----
  float fb=exp(-pow(dot(uv-.5,vec2(.9,.5))*1.5+dot(uTilt,vec2(1.6,1.2)),2.)*5.);
  float fx=uv.x*.92+.04+dot(uTilt,vec2(.22,.16));
  vec3 flat_=uDark>.5? mix(night(fx),vec3(.94,.94,1.),.34)*(.74+.42*fb)+relief*.45
                     : mix(day(fx)*.78,day(fx)*1.05+.06,fb)+relief*.22;
  // ---- 金：我的那一页 ----
  float gb=exp(-pow(dot(uv-.5,vec2(.4,1.1))+dot(uTilt,vec2(1.3,1.7)),2.)*7.);
  vec3 gold=mix(uDark>.5?vec3(.93,.66,.26):vec3(.80,.50,.10),uDark>.5?vec3(1.,.93,.74):vec3(.98,.78,.38),clamp(gb+relief*.6,0.,1.));

  vec3 col=stock;
  if(uDark>.5){
    // 金页的微光
    float halo=textureLod(uMask,uv,4.5).b*goldShown+textureLod(uMask,uv,6.).b*goldShown*.8;
    col+=halo*vec3(.95,.55,.20)*.55;
  }
  col=mix(col,foil,clamp(m.r*(uDark>.5?1.:1.05),0.,1.));
  col=mix(col,flat_,m.g);
  col=mix(col,gold,m.b);
  vec3 inkCol=uDark>.5?vec3(.93,.93,.985):vec3(.150,.125,.300);
  col=mix(col,inkCol,ink*shown);

  // ---- 卡边 ----
  float rim=smoothstep(-5.,-2.2,edge);
  vec3 rimCol=uDark>.5?mix(vec3(.50,.40,.30),vec3(1.,.86,.62),fb):mix(vec3(.93,.86,.90),vec3(1.),fb);
  col=mix(col,rimCol,rim*.85);
  o=vec4(col*alpha,alpha);
}`;

class Face {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('webgl2 unavailable');
    const prog = this.prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {}; ['uMask', 'uInk', 'uFlow', 'uTilt', 'uDark', 'uOpen', 'uGold', 'uBack'].forEach(n => this.u[n] = gl.getUniformLocation(prog, n));
    this.tex = ['uMask', 'uInk', 'uFlow'].map((n, i) => { gl.uniform1i(this.u[n], i); return gl.createTexture(); });
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  }
  load({ mask, ink, flow }) {
    const gl = this.gl;
    [mask, ink, flow].forEach((src, i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.tex[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    });
  }
  render({ tilt = [0, 0], dark, open = 1, gold = 1, back = 0 }) {
    const { gl, u, canvas } = this;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(u.uTilt, tilt[0], tilt[1]); gl.uniform1f(u.uDark, dark ? 1 : 0);
    gl.uniform1f(u.uOpen, open); gl.uniform1f(u.uGold, gold); gl.uniform1f(u.uBack, back ? 1 : 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  release() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}

// ---------- 平面卡：没有 WebGL2 时用，同样的图样，不反光 ----------
const NIGHT = [[1, .74, .56], [1, .55, .68], [.74, .54, 1], [.48, .60, 1], [.62, .93, .98]];
const DAY = [[.93, .38, .27], [.86, .20, .47], [.50, .24, .86], [.23, .28, .88], [.05, .55, .76]];
const mix = (a, b, x) => a + (b - a) * x;
export class FlatFace {
  constructor(canvas) { this.canvas = canvas; }
  load({ mask, ink }) { this.art = [mask, ink]; }
  render({ dark, back = 0 }) {
    if (!this.art) return;
    const { width: w, height: h } = this.canvas, g = this.canvas.getContext('2d');
    const [m, t] = this.art.map(src => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, w, h);
      return x.getImageData(0, 0, w, h).data;
    });
    this.art = null;
    const out = g.createImageData(w, h), d = out.data, ramp = dark ? NIGHT : DAY;
    const [top, mid, end] = dark ? [[.034, .038, .092], [.096, .068, .19], [.026, .024, .06]] : [[.945, .95, .995], [.992, .955, .955], [.965, .95, .992]];
    const gold = dark ? [.97, .8, .5] : [.89, .64, .24], label = dark ? [.93, .93, .985] : [.15, .125, .3];
    for (let y = 0, i = 0; y < h; y++) {
      const v = y / h, from = v < .64 ? top : mid, to = v < .64 ? mid : end, k = v < .64 ? v / .64 : (v - .64) / .36;
      for (let x = 0; x < w; x++, i += 4) {
        const at = Math.min(3.999, x / w * 3.7 + .15), n = at | 0, quiet = back ? 0 : t[i + 1] / 255 * .1 * Math.max(0, 1 - Math.max(0, v - .64) * 16);
        for (let c = 0; c < 3; c++) {
          const foil = mix(ramp[n][c], ramp[n + 1][c], at - n);
          let p = mix(mix(from[c], to[c], k), foil, quiet);
          p = mix(p, foil, m[i] / 255); p = mix(p, foil, m[i + 1] / 255); p = mix(p, gold[c], m[i + 2] / 255);
          d[i + c] = mix(p, label[c], t[i] / 255) * 255;
        }
        d[i + 3] = 255;
      }
    }
    g.putImageData(out, 0, 0);
    // 四角裁圆；着色器那边由距离场裁
    g.globalCompositeOperation = 'destination-in'; g.fillStyle = '#000';
    g.beginPath(); g.roundRect(0, 0, w, h, w * .046); g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  release() {}
}

export function createFace(canvas) {
  try { return new Face(canvas); }
  catch (error) {
    // 同一块画布要过一次 WebGL 就拿不到 2D，换一块新的。
    const flat = canvas.cloneNode();
    canvas.replaceWith(flat);
    return new FlatFace(flat);
  }
}

// 字体先到再画。2.5 秒还没到就先用系统字体，不挡展开；late 在字体后来到齐时完成，由调用方重画。
export function loadCardFonts(name) {
  const words = '法典图鉴合订本第页共位读者作投稿篇精选年月日加入装订2026 V.-·:#…0123456789' + MODELS.join('') + name;
  const wanted = [500, 600, 700].flatMap(weight => ['Outfit', 'Noto Sans SC'].map(family => document.fonts.load(`${weight} 40px "${family}"`, words)));
  const all = Promise.allSettled(wanted);
  return Promise.race([all.then(() => ({})), new Promise(done => setTimeout(done, 2500, { late: all }))]);
}

// 保存用的静态图：1500×2100，四角透明
export function renderCard(o, { back = false, width = 1500, scale = 1.5, tilt = [.12, -.05] } = {}) {
  const holder = document.createElement('div'), canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = width * H / W;
  holder.append(canvas);
  const face = createFace(canvas);
  face.load((back ? drawBack : drawFront)(o, scale));
  face.render({ tilt, dark: isAuthor(o), back });
  const out = document.createElement('canvas');
  out.width = canvas.width; out.height = canvas.height;
  out.getContext('2d').drawImage(face.canvas, 0, 0);
  face.release();
  return out;
}

// 保存用的整图。两张时并排，每张宽 1200，文件不至于太大。
export function renderSheet(cards) {
  const one = cards.length === 1, images = cards.map(({ card, back }) => renderCard(card, { back, width: one ? 1500 : 1200 }));
  if (one) return images[0];
  const gap = 80, out = document.createElement('canvas');
  out.width = images.reduce((sum, image) => sum + image.width, gap * (images.length - 1)); out.height = images[0].height;
  const g = out.getContext('2d');
  images.reduce((x, image) => { g.drawImage(image, x, 0); return x + image.width + gap; }, 0);
  return out;
}

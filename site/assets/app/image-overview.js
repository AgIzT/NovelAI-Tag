/* 套图总览：10 张以上时，缩略条最前面的「全部 N」把整套铺开，点哪张放大哪张。
   lightbox.js 的 loadOverview 按需取；电脑盖住图片区，右边的词还在，手机盖住整个详情。

   它是详情上面的一层：Esc、关闭键和手机返回键先收总览。选中一张时先把图号写进地址，再退掉这一层，
   browser-history.js 收层时会沿用离开那条记录的地址。 */
import { uiMsg } from './ui-language.js';
import { state } from './state.js';
import { $, prefersReducedMotion } from './utils.js';
import { cardUrl, imageItemUrl, imageView } from './media.js';
import { noteCardUrl } from './masonry.js';
import { closeHistoryLayer, discardHistoryLayer, forgetHistoryLayer, openHistoryLayer, registerHistoryLayer } from './browser-history.js';
import { syncUrlState } from './router.js';
import { flyIn, isLightboxKeydownBlocked, lightboxImageAspect, OVERVIEW_MIN, renderLightbox } from './lightbox.js';
import { overviewAspect, overviewMinRow, overviewRow } from './overview-rows.js';

const LAYER = 'image-overview';
const GAP = 6;

let panel = null;
let grid = null;
let open = false;
let afterClose = null;
let shown = { entry: null, images: null };
let loader = null;

const make = (tag, className, text) => {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
};

const cells = () => [...grid.children];
const allButton = () => document.querySelector('#lightboxThumbs .lightbox-all');

function build() {
  if (panel) return;
  panel = make('section', 'lightbox-overview');
  panel.id = 'lightboxOverview';
  panel.hidden = true;
  const head = make('div', 'overview-head');
  head.append(make('b', 'overview-title'), make('span', 'overview-count'));
  grid = make('div', 'overview-grid');
  panel.append(head, grid);
  // 点在图片之间的空隙不算点背景，别关掉详情
  panel.addEventListener('click', ev => {
    ev.stopPropagation();
    const cell = ev.target instanceof Element ? ev.target.closest('.overview-cell') : null;
    if (cell) pick(cells().indexOf(cell));
  });
  $('#lightbox').append(panel);
  // 收起信息栏、转屏、改窗口都会改变这块的大小
  if ('ResizeObserver' in window) new ResizeObserver(fitRows).observe(grid);
}

function fitRows() {
  if (!open || !grid.clientWidth) return;
  const compact = grid.clientWidth < 480;
  const style = getComputedStyle(grid);
  const width = grid.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = grid.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const aspects = cells().map(cell => Number(cell.dataset.aspect));
  const min = overviewMinRow(aspects, compact ? { cell: 78, low: 72, high: 110 } : { cell: 84, low: 80, high: 120 });
  const row = overviewRow(aspects, { width, height, gap: GAP, min, max: compact ? 170 : 260 });
  grid.style.setProperty('--overview-row', `${row}px`);
}

/* 小图够用就用小图，取不到换缩略图。只取滚到附近的，几十上百张不会一次全下。 */
function loadCell(cell, index) {
  const { entry, images } = shown;
  const img = cell.querySelector('img');
  const view = imageView(entry, index);
  const small = cardUrl(view, cell.clientWidth);
  const urls = [...new Set([small, imageItemUrl('image', entry, images[index])])].filter(Boolean);
  let at = 0;
  img.onload = () => {
    if (urls[at] === small) noteCardUrl(view, small);
    img.classList.add('is-loaded');
  };
  img.onerror = () => { if (++at < urls.length) img.src = urls[at]; };
  if (urls.length) img.src = urls[0];
}

function clear() {
  loader?.disconnect();
  loader = null;
  for (const img of grid.querySelectorAll('img')) {
    img.onload = null;
    img.onerror = null;
    img.removeAttribute('src');
  }
  grid.replaceChildren();
  shown = { entry: null, images: null };
}

function fill() {
  const { entry, images } = state.lightbox;
  if (shown.entry === entry && shown.images === images) return;
  clear();
  shown = { entry, images };
  panel.querySelector('.overview-title').textContent = entry.title || '';
  panel.querySelector('.overview-count').textContent = uiMsg('共 {0} 张', images.length);
  images.forEach((item, i) => {
    const cell = make('button', 'overview-cell');
    cell.type = 'button';
    cell.setAttribute('aria-label', uiMsg('第 {0} 张', i + 1));
    const aspect = overviewAspect(lightboxImageAspect(entry, item));
    cell.dataset.aspect = aspect;
    cell.style.setProperty('--a', aspect);
    const img = make('img', '');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    cell.append(img, make('span', 'overview-no', String(i + 1)));
    grid.append(cell);
  });
}

function watchCells() {
  if (loader) return;
  loader = new IntersectionObserver(entries => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      loader.unobserve(target);
      loadCell(target, cells().indexOf(target));
    }
  }, { root: grid, rootMargin: '320px 0px' });
  for (const cell of cells()) loader.observe(cell);
}

function markCurrent() {
  cells().forEach((cell, i) => {
    if (i === state.lightbox.index) cell.setAttribute('aria-current', 'true');
    else cell.removeAttribute('aria-current');
  });
}

function show() {
  if (!state.lightbox.entry || $('#lightbox').hidden || state.lightbox.images.length < OVERVIEW_MIN) return false;
  build();
  open = true;
  fill();
  panel.hidden = false;
  $('#lightbox').classList.add('overviewing');
  fitRows();
  markCurrent();
  const current = grid.children[state.lightbox.index];
  current?.scrollIntoView({ block: 'center' });
  watchCells();
  current?.focus({ preventScroll: true });
  allButton()?.setAttribute('aria-expanded', 'true');
  window.addEventListener('keydown', onKey, true);
  return true;
}

function hide() {
  if (!open) return;
  open = false;
  window.removeEventListener('keydown', onKey, true);
  const focused = panel.contains(document.activeElement);
  panel.hidden = true;
  $('#lightbox').classList.remove('overviewing');
  const button = allButton();
  button?.setAttribute('aria-expanded', 'false');
  if (focused) button?.focus({ preventScroll: true });
}

export function openOverview() {
  if (open || !show()) return;
  openHistoryLayer(LAYER);
}

/** 收起总览；本来就没开返回 false。next 在返回记录退掉之后再跑，整个关掉详情时用。 */
export function closeOverview(next = null) {
  if (!open) return false;
  afterClose = next;
  hide();
  if (!closeHistoryLayer(LAYER)) finishClose();
  return true;
}

function finishClose() {
  const next = afterClose;
  afterClose = null;
  next?.();
}

/* 详情换成了别的词条、或者被直接关掉：总览跟着撤，内容一起清干净。 */
function drop() {
  if (!panel) return;
  if (open) {
    hide();
    forgetHistoryLayer(LAYER);
  }
  clear();
}

function pick(index) {
  const lightbox = $('#lightbox');
  const thumb = grid.children[index]?.querySelector('img');
  if (!thumb) return;
  if (index !== state.lightbox.index) {
    state.lightbox.index = index;
    // 撤掉旧图再画：新图没到之前不能拿旧图的大小当终点。停掉换位过渡，飞过去的落点才准
    const main = $('#lightboxImg');
    main.onload = null;
    main.onerror = null;
    main.removeAttribute('src');
    lightbox.classList.add('lb-settling');
    renderLightbox();
    void lightbox.offsetWidth;
    syncUrlState({ entry: state.lightbox.entry.id, historyMode: 'replace' });
  }
  if (thumb.naturalWidth && !prefersReducedMotion()) flyIn(thumb);
  closeOverview();
  lightbox.classList.remove('lb-settling');
}

/* 方向键在格子间走，回车放大；上下键落到相邻一行里左右最接近的那张。 */
function onKey(ev) {
  if (isLightboxKeydownBlocked(ev) || $('#lightboxActions')?.classList.contains('is-more-open')) return;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) return;
  const list = cells();
  const from = Math.max(0, list.includes(document.activeElement) ? list.indexOf(document.activeElement) : state.lightbox.index);
  let to = from;
  if (ev.key === 'Home') to = 0;
  else if (ev.key === 'End') to = list.length - 1;
  else if (ev.key === 'ArrowLeft') to = Math.max(0, from - 1);
  else if (ev.key === 'ArrowRight') to = Math.min(list.length - 1, from + 1);
  else to = nextRow(list, from, ev.key === 'ArrowUp' ? -1 : 1);
  ev.preventDefault();
  ev.stopImmediatePropagation();
  list[to].focus({ preventScroll: true });
  list[to].scrollIntoView({ block: 'nearest' });
}

function nextRow(list, from, step) {
  const center = cell => cell.offsetLeft + cell.offsetWidth / 2;
  let to = from;
  let row = null;
  for (let i = from + step; list[i]; i += step) {
    if (list[i].offsetTop === list[from].offsetTop) continue;
    row ??= list[i].offsetTop;
    if (list[i].offsetTop !== row) break;
    if (to === from || Math.abs(center(list[i]) - center(list[from])) < Math.abs(center(list[to]) - center(list[from]))) to = i;
  }
  return to;
}

registerHistoryLayer(LAYER, {
  isOpen: () => open || Boolean(afterClose),
  close: () => { hide(); finishClose(); },
  // 前进键回到这条记录：详情还在就重新铺开，不在就退掉
  open: () => { if (!show()) discardHistoryLayer(LAYER); },
});
document.addEventListener('lightbox:rendered', () => {
  if (!panel || (shown.entry === state.lightbox.entry && shown.images === state.lightbox.images)) return;
  drop();
});
document.addEventListener('community:clear-detail', drop);

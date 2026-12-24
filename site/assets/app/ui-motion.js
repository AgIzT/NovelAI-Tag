import { prefersReducedMotion } from './utils.js';

const animations = new WeakMap();

// 只在还有横向空间时接管竖滚轮。手指和触控板保留原生平移、惯性和缩放；
// 浏览器接管平移时会派发 pointercancel，未接管的拖动和鼠标共用一条路径。
export function bindChipRail(rail) {
  rail.addEventListener('wheel', event => {
    if (event.ctrlKey || event.shiftKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const max = rail.scrollWidth - rail.clientWidth;
    if (max <= 1 || (event.deltaY < 0 ? rail.scrollLeft <= 0 : rail.scrollLeft >= max - 1)) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rail.clientWidth : 1;
    rail.scrollLeft += event.deltaY * unit;
  }, { passive: false });

  let press = null;
  let dragged = false;
  rail.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged = false;
    if (rail.scrollWidth <= rail.clientWidth + 1) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rail.scrollLeft };
  });
  rail.addEventListener('pointermove', event => {
    if (press?.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    if (!dragged) {
      const dy = event.clientY - press.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < (event.pointerType === 'touch' ? 12 : 6)) return;
      if (Math.abs(dx) <= Math.abs(dy)) { press = null; return; }
      dragged = true;
      rail.setPointerCapture(event.pointerId);
      rail.classList.add('is-dragging');
    }
    const left = press.left - dx;
    if (event.pointerType === 'touch') {
      // 等浏览器决定是否接管，避免同一次手势的起始位移被累加两遍。
      const current = press;
      requestAnimationFrame(() => { if (press === current) rail.scrollLeft = left; });
    } else rail.scrollLeft = left;
  });
  const end = event => {
    if (press?.id !== event.pointerId) return;
    press = null;
    rail.classList.remove('is-dragging');
  };
  rail.addEventListener('pointerup', end);
  rail.addEventListener('pointercancel', end);
  rail.addEventListener('lostpointercapture', event => { if (event.target === rail) end(event); });
  rail.addEventListener('pointerleave', event => { if (!dragged) end(event); });
  rail.addEventListener('click', event => {
    if (!dragged || !event.detail) return;
    dragged = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

/* 统一节奏：调用方给的时长按 tokens.css 的五档换算，分档同 tools/check_motion_tokens.py
   （≤160 快、≤240 短、≤380 中、≤560 长、≤1000 情节；100ms 以下和 1 秒以上照原值），
   曲线认出主曲线和回弹曲线就换成 --ease-out / --ease-spring。读不到变量（测试替身等）时用原值。
   custom property 的计算值是未求值的 calc()，所以这里读每档的 *-base 和 --motion-scale 自己乘。 */
const RHYTHM_TIERS = [[160, 'fast'], [240, 'short'], [380, 'medium'], [560, 'long'], [1000, 'story']];
const SPRING_EASINGS = new Set(['cubic-bezier(.34,1.56,.64,1)', 'cubic-bezier(.3,1.5,.5,1)', 'cubic-bezier(.3,1.4,.5,1)']);

export function rhythmTiming(duration, easing) {
  const root = document.documentElement;
  if (!root || typeof getComputedStyle !== 'function') return { duration, easing };
  let style;
  try { style = getComputedStyle(root); } catch { return { duration, easing }; }
  if (typeof style?.getPropertyValue !== 'function') return { duration, easing };
  let nextDuration = duration;
  if (typeof duration === 'number' && duration >= 100 && duration <= 1000) {
    const tier = RHYTHM_TIERS.find(([max]) => duration <= max)[1];
    const base = parseFloat(style.getPropertyValue(`--dur-${tier}-base`));
    const scale = parseFloat(style.getPropertyValue('--motion-scale'));
    if (Number.isFinite(base) && Number.isFinite(scale)) nextDuration = base * scale;
  }
  const compact = String(easing).replace(/\s+/g, '');
  const token = compact === 'cubic-bezier(.22,1,.36,1)' ? '--ease-out' : SPRING_EASINGS.has(compact) ? '--ease-spring' : '';
  const nextEasing = (token && style.getPropertyValue(token).trim()) || easing;
  return { duration: nextDuration, easing: nextEasing };
}

/* 数字变化：像里程表一样，从第一位变了的数字起往右都滚进来，变大从下往上、变小从上往下。
   按右端对齐比较，所以 1203 → 1208 只动末位，15673 → 14653 动后四位。
   没有旧值或值没变时只写字，不加动画。动画在样式表（.num-roll），
   减少动态效果和 motion-off 由样式表统一关掉。 */
export function setRollingNumber(element, next, prev) {
  if (!element) return;
  const text = String(next);
  const before = prev === null || prev === undefined ? null : String(prev);
  if (before === null || before === text || typeof document === 'undefined') {
    element.textContent = text;
    return;
  }
  const dir = Number(next) >= Number(prev) ? 1 : -1;
  const shift = text.length - before.length;
  let first = 0;
  while (first < text.length && text[first] === before[first - shift]) first++;
  const digits = [...text.slice(first)].map((ch, i) => {
    const digit = document.createElement('span');
    digit.className = 'num-roll';
    digit.style.setProperty('--roll-dir', String(dir));
    digit.style.setProperty('--roll-i', String(i));
    digit.textContent = ch;
    return digit;
  });
  element.replaceChildren(...(first ? [text.slice(0, first)] : []), ...digits);
}

/* 输错时让出错的那个输入框左右轻摇一下，人一眼就知道是这里。只动 translate，不挪布局；
   偏好门控随 animateUi（减少动态效果、motion-off 时不摇）。 */
export function shakeInvalid(element) {
  return animateUi(element, [
    { translate: '0 0' },
    { translate: '-6px 0', offset: .14 },
    { translate: '5px 0', offset: .34 },
    { translate: '-3px 0', offset: .56 },
    { translate: '2px 0', offset: .78 },
    { translate: '0 0' },
  ], { duration: 500, easing: 'ease-out' });
}

/* 全站统一的等待小动画：一个 span，样式在 ui-kit.css 的 .ui-loader。
   读屏不读它，等待的文字由调用方写在旁边。 */
export function createLoader() {
  const loader = document.createElement('span');
  loader.className = 'ui-loader';
  loader.setAttribute('aria-hidden', 'true');
  return loader;
}

/* 按钮等待态：字前面加一个等待动画并标 aria-busy；结束时摘掉。按钮禁用与否仍由调用方管。 */
export function setButtonBusy(button, busy) {
  if (!button) return;
  const current = button.querySelector(':scope > .ui-loader');
  if (busy) {
    button.setAttribute('aria-busy', 'true');
    button.classList.add('is-waiting');
    if (!current) button.prepend(createLoader());
    return;
  }
  button.removeAttribute('aria-busy');
  button.classList.remove('is-waiting');
  current?.remove();
}

export function cancelUiMotion(element) {
  const animation = element && animations.get(element);
  if (!animation) return;
  animations.delete(element);
  animation.cancel();
}

// 只管理本模块启动的动画，结束即交还普通样式；快速操作时取消旧一轮。
export function animateUi(element, keyframes, options = {}) {
  if (!element) return null;
  cancelUiMotion(element);
  if (!element.animate || prefersReducedMotion() || document.documentElement.classList.contains('motion-off')) return null;
  const merged = { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)', ...options };
  const animation = element.animate(keyframes, {
    ...merged,
    ...rhythmTiming(merged.duration, merged.easing),
    fill: 'none',
  });
  animations.set(element, animation);
  const release = () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    animation.cancel();
  };
  animation.finished.then(release, release);
  return animation;
}

const panelExitGeometry = ['--panel-exit-x', '--panel-exit-y', '--panel-exit-width', '--panel-exit-height'];

export function settlePanelMotion(panel) {
  cancelUiMotion(panel);
  if (!panel.classList.contains('is-panel-closing')) return;
  panel.classList.remove('is-panel-closing');
  for (const property of panelExitGeometry) panel.style.removeProperty(property);
}

/* 面板先退出或进入布局，再移动自己的绘制位置。收起的面板暂时固定在原来的屏幕位置。 */
export function setPanelOpen(panel, open, { direction, animate = true } = {}) {
  const canAnimate = animate && panel.animate && !prefersReducedMotion()
    && !document.documentElement.classList.contains('motion-off');
  const before = canAnimate ? panel.getBoundingClientRect() : null;
  settlePanelMotion(panel);
  panel.classList.toggle('closed', !open);
  panel.inert = !open;
  panel.setAttribute('aria-hidden', String(!open));
  if (!canAnimate) return;
  const box = open ? panel.getBoundingClientRect() : before;
  if (!box.width || !box.height) return;

  const offscreen = direction === 'down' ? `0 ${Math.max(0, innerHeight - box.top) + 16}px`
    : direction === 'left' ? `${-box.right - 16}px 0` : `${innerWidth - box.left + 16}px 0`;
  if (open) {
    const from = before.width && before.height
      ? `${before.left - box.left}px ${before.top - box.top}px` : offscreen;
    animateUi(panel, [{ translate: from }, { translate: '0 0' }], { duration: 320 });
    return;
  }
  [box.left, box.top, box.width, box.height].forEach((value, index) =>
    panel.style.setProperty(panelExitGeometry[index], `${value}px`));
  panel.classList.add('is-panel-closing');
  const animation = animateUi(panel, [{ translate: '0 0' }, { translate: offscreen }], { duration: 320 });
  const settle = () => {
    if (panel.classList.contains('closed') && !animations.has(panel)) settlePanelMotion(panel);
  };
  if (animation) animation.finished.then(settle, settle);
  else settle();
}

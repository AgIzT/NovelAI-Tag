/* 危险操作长按确认（Hold-to-Confirm，0.75s，借鉴 hub #6）。
   · 真实指针 / 键盘按住 750ms 触发确认，中途松手柔和弹回取消，消除误点破坏风险。
   · 自动让位：prefers-reduced-motion、html.motion-off，或脚本/测试触发的非 trusted click
     直接走常规点击，不阻断无障碍辅助工具与既有回归测试。 */
import { prefersReducedMotion } from './utils.js';
import { atlasIcon } from './icons.js';

const DEFAULT_DURATION_MS = 750;
const controllers = new WeakMap();

function bypassHold() {
  return prefersReducedMotion() || Boolean(document.documentElement?.classList?.contains('motion-off'));
}

export function bindHoldConfirm(button, {
  duration = DEFAULT_DURATION_MS,
  enabled = true,
  icon = 'trash',
  hint = '按住 0.75s',
  outlineDanger = false,
  label = '',
  onConfirm = null,
} = {}) {
  if (!button || typeof button.addEventListener !== 'function') {
    return { setEnabled() {}, setLabel() {}, cancel() {}, destroy() {} };
  }
  const existing = controllers.get(button);
  if (existing) existing.destroy();

  let active = Boolean(enabled);
  let baseLabel = String(label || button.textContent || '').trim();
  // 中转站确认键在危险 / 普通操作间复用：关掉长按时还原按钮自己的 title，不留「按住确认」
  const originalTitle = button.getAttribute?.('title') ?? null;
  let holding = false;
  let awaitingRelease = false;
  let activePointerId = null;
  let rafId = 0;
  let decayRaf = 0;
  let hintTimer = 0;
  let startTime = 0;
  let progress = 0;
  let suppressClickUntil = 0;
  let allowProgrammaticClick = false;

  const setProgress = pct => {
    progress = Math.max(0, Math.min(1, pct));
    button.style?.setProperty?.('--hold-p', `${(progress * 100).toFixed(1)}%`);
  };

  const clearHintTimer = () => {
    if (hintTimer) { clearTimeout(hintTimer); hintTimer = 0; }
  };

  const renderFace = () => {
    clearHintTimer();
    if (!active) {
      button.classList?.remove?.('ui-hold-btn', 'is-holding', 'is-danger-outline');
      button.style?.removeProperty?.('--hold-p');
      if (originalTitle === null) button.removeAttribute?.('title');
      else button.setAttribute?.('title', originalTitle);
      button.textContent = baseLabel;
      return;
    }
    button.classList?.add?.('ui-hold-btn');
    if (outlineDanger) button.classList?.add?.('is-danger-outline');
    button.setAttribute?.('title', `${baseLabel}（按住 0.75 秒确认）`);
    if (typeof document?.createElement !== 'function') return;
    button.innerHTML = `<span class="ui-hold-label">${icon ? atlasIcon(icon) : ''}<span class="ui-hold-text"></span></span>`
      + (hint ? `<span class="ui-hold-hint" aria-hidden="true"><span class="ui-hold-hint-sizer"></span><span class="ui-hold-hint-live"></span></span>` : '');
    const textEl = button.querySelector?.('.ui-hold-text');
    if (textEl) textEl.textContent = baseLabel;
    const sizerEl = button.querySelector?.('.ui-hold-hint-sizer');
    if (sizerEl) sizerEl.textContent = hint;
    const liveEl = button.querySelector?.('.ui-hold-hint-live');
    if (liveEl) liveEl.textContent = hint;
    setProgress(0);
  };

  const updateHint = text => {
    const liveEl = button.querySelector?.('.ui-hold-hint-live') || button.querySelector?.('.ui-hold-hint');
    if (liveEl) liveEl.textContent = text;
  };

  const releaseCapture = () => {
    if (activePointerId !== null) {
      try {
        if (button.hasPointerCapture?.(activePointerId)) button.releasePointerCapture?.(activePointerId);
      } catch { /* ignore */ }
      activePointerId = null;
    }
  };

  const stopFrames = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (decayRaf) { cancelAnimationFrame(decayRaf); decayRaf = 0; }
  };

  const decayBack = () => {
    const from = progress;
    if (from <= 0.005) {
      setProgress(0);
      return;
    }
    const t0 = performance.now();
    const decayMs = 170;
    const step = now => {
      const k = Math.min(1, (now - t0) / decayMs);
      setProgress(from * (1 - k * k));
      if (k < 1 && !holding) decayRaf = requestAnimationFrame(step);
      else decayRaf = 0;
    };
    decayRaf = requestAnimationFrame(step);
  };

  const cancel = ({ quiet = false } = {}) => {
    const wasHolding = holding;
    holding = false;
    releaseCapture();
    stopFrames();
    clearHintTimer();
    button.classList?.remove?.('is-holding');
    if (wasHolding) {
      if (!quiet) {
        updateHint('已取消');
        hintTimer = setTimeout(() => { hintTimer = 0; if (!holding && active) updateHint(hint); }, 700);
      } else {
        updateHint(hint);
      }
      decayBack();
    } else {
      setProgress(0);
      if (active) updateHint(hint);
    }
  };

  const fireConfirmed = () => {
    holding = false;
    awaitingRelease = true;
    releaseCapture();
    stopFrames();
    clearHintTimer();
    button.classList?.remove?.('is-holding');
    setProgress(0);
    updateHint(hint);
    suppressClickUntil = performance.now() + 450;
    if (typeof onConfirm === 'function') {
      onConfirm();
      return;
    }
    const form = button.form || button.closest?.('form');
    if (button.type === 'submit' && form) {
      if (typeof form.requestSubmit === 'function') form.requestSubmit(button);
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return;
    }
    allowProgrammaticClick = true;
    try {
      button.click?.();
    } finally {
      allowProgrammaticClick = false;
    }
  };

  const beginHold = () => {
    if (!active || button.disabled || holding || bypassHold()) return;
    stopFrames();
    clearHintTimer();
    holding = true;
    startTime = performance.now();
    button.classList?.add?.('is-holding');
    const step = now => {
      if (!holding) return;
      const elapsed = now - startTime;
      const p = Math.min(1, elapsed / duration);
      setProgress(p);
      const remain = Math.max(0.1, (duration - elapsed) / 1000);
      updateHint(`${remain.toFixed(1)}s`);
      if (p >= 1) {
        fireConfirmed();
        return;
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
  };

  const onPointerDown = event => {
    if (!active || button.disabled || bypassHold()) return;
    if (event.isTrusted === false) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    awaitingRelease = false;
    if (typeof event.pointerId === 'number') {
      activePointerId = event.pointerId;
      try { button.setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
    }
    beginHold();
  };

  const onPointerMove = event => {
    if (!holding) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    const rect = button.getBoundingClientRect?.();
    if (!rect) return;
    const slop = 10;
    const outside = event.clientX < rect.left - slop
      || event.clientX > rect.right + slop
      || event.clientY < rect.top - slop
      || event.clientY > rect.bottom + slop;
    if (outside) {
      suppressClickUntil = performance.now() + 450;
      cancel();
    }
  };

  const onPointerEnd = event => {
    if (awaitingRelease) {
      // 确认时已主动释放捕获，lostpointercapture 可能在手还按着时就到；只认真正的抬起，
      // 否则按着停留超过屏蔽窗口后，松手那下 click 会被当成误点再弹「请长按」。
      if (event.type === 'lostpointercapture') return;
      awaitingRelease = false;
      if (event.isTrusted !== false) suppressClickUntil = performance.now() + 450;
      return;
    }
    if (!holding) return;
    if (activePointerId !== null && typeof event.pointerId === 'number' && event.pointerId !== activePointerId) return;
    if (event.isTrusted !== false) suppressClickUntil = performance.now() + 450;
    cancel();
  };

  const onKeyDown = event => {
    if (!active || button.disabled || bypassHold()) return;
    if (event.isTrusted === false) return;
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) beginHold();
  };

  const onKeyUp = event => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    if (awaitingRelease) {
      awaitingRelease = false;
      suppressClickUntil = performance.now() + 450;
      return;
    }
    if (holding) {
      suppressClickUntil = performance.now() + 450;
      cancel();
    }
  };

  const onBlur = () => {
    awaitingRelease = false;
    if (holding) cancel({ quiet: true });
  };

  const onClickCapture = event => {
    if (!active || allowProgrammaticClick || bypassHold()) return;
    // 自动化 / 单元测试的合成 click（isTrusted === false）直接放行，不破坏回归契约。
    if (event.isTrusted === false) return;
    if (performance.now() < suppressClickUntil || holding) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
      return;
    }
    // 单击一下时温和提醒需要长按，防止误删。
    if (event.detail > 0 || event.pointerType) {
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
      clearHintTimer();
      updateHint('请长按');
      hintTimer = setTimeout(() => { hintTimer = 0; if (!holding && active) updateHint(hint); }, 950);
    }
  };

  button.addEventListener('pointerdown', onPointerDown);
  button.addEventListener('pointermove', onPointerMove);
  button.addEventListener('pointerup', onPointerEnd);
  button.addEventListener('pointercancel', onPointerEnd);
  button.addEventListener('lostpointercapture', onPointerEnd);
  button.addEventListener('keydown', onKeyDown);
  button.addEventListener('keyup', onKeyUp);
  button.addEventListener('blur', onBlur);
  button.addEventListener('click', onClickCapture, true);

  renderFace();

  const controller = {
    setEnabled(next, nextLabel) {
      if (typeof nextLabel === 'string') baseLabel = nextLabel;
      cancel({ quiet: true });
      active = Boolean(next);
      renderFace();
    },
    setLabel(nextLabel) {
      baseLabel = String(nextLabel || '').trim();
      if (active) {
        const textEl = button.querySelector?.('.ui-hold-text');
        if (textEl) textEl.textContent = baseLabel;
        else renderFace();
      } else {
        button.textContent = baseLabel;
      }
    },
    cancel: () => cancel({ quiet: true }),
    destroy() {
      cancel({ quiet: true });
      button.removeEventListener('pointerdown', onPointerDown);
      button.removeEventListener('pointermove', onPointerMove);
      button.removeEventListener('pointerup', onPointerEnd);
      button.removeEventListener('pointercancel', onPointerEnd);
      button.removeEventListener('lostpointercapture', onPointerEnd);
      button.removeEventListener('keydown', onKeyDown);
      button.removeEventListener('keyup', onKeyUp);
      button.removeEventListener('blur', onBlur);
      button.removeEventListener('click', onClickCapture, true);
      controllers.delete(button);
    },
  };
  controllers.set(button, controller);
  return controller;
}

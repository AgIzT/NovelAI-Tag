import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function loadSource(name) {
  return readFileSync(new URL('../site/assets/app/' + name, import.meta.url), 'utf8')
    .replace(/^import [^\r\n]* from ['"][^'"]+['"];\r?\n/gm, '')
    .replace(/^export\s+/gm, '');
}

const source = loadSource('tag-relay-rail.js');
const motionSource = loadSource('ui-motion.js');
const cases = [];
async function test(name, action) {
  try { await action(); cases.push({ name, status: 'PASS' }); }
  catch (error) { cases.push({ name, status: 'FAIL', error: error.message }); }
}
const microtasks = async () => { await Promise.resolve(); await Promise.resolve(); };

function fixture({ motion = false, openInitially = true, supportsAnimation = true, asyncBack = false } = {}) {
  const calls = [], stored = new Map(), animations = [], layout = [], ownership = [];
  const eventTarget = object => {
    const listeners = new Map();
    return Object.assign(object, {
      addEventListener(type, fn) {
        const callbacks = listeners.get(type) || new Set();
        callbacks.add(fn);
        listeners.set(type, callbacks);
      },
      emit(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
    });
  };
  const query = eventTarget({ matches: false });
  const reduced = eventTarget({ matches: !motion });
  const phone = eventTarget({ matches: false });
  const gridWidth = () => query.matches || rail.classList.contains('closed') ? 1119 : 665;
  const motionTokens = { '--dur-medium-base': '240ms', '--motion-scale': '1', '--ease-out': 'ease-out' };
  let activeAnimation = null;

  class Element {
    constructor(id) {
      this.id = id;
      this.attrs = new Map();
      this.isConnected = true;
      const values = new Set();
      this.classList = {
        add: name => values.add(name),
        contains: name => values.has(name),
        remove: name => values.delete(name),
        toggle(name, on) { if (on) values.add(name); else values.delete(name); },
      };
      const properties = new Map();
      this.style = {
        getPropertyValue: name => properties.get(name) || '',
        setProperty: (name, value) => properties.set(name, value),
        removeProperty: name => properties.delete(name),
      };
    }
    setAttribute(name, value) { this.attrs.set(name, value); }
    removeAttribute(name) { this.attrs.delete(name); }
    addEventListener() {}
    dispatchEvent() {}
    focus() { document.activeElement = this; }
    contains(target) { return target === this || target?.parent === this; }
    querySelector(selector) { return selector === '#tagRelayRailClose' ? close : null; }
    getBoundingClientRect() {
      const isExiting = this.classList.contains('is-panel-closing');
      if (this.classList.contains('closed') && !isExiting) return { left: 0, top: 0, right: 0, width: 0, height: 0 };
      const exit = name => parseFloat(this.style.getPropertyValue('--panel-exit-' + name));
      const width = isExiting ? exit('width') : phone.matches ? window.innerWidth : 440;
      const height = isExiting ? exit('height') : 660;
      let left = isExiting ? exit('x') : phone.matches ? 0 : window.innerWidth - width - (query.matches ? 8 : 14);
      let top = isExiting ? exit('y') : phone.matches ? window.innerHeight - height : 80;
      if (activeAnimation?.playState === 'running') {
        left += activeAnimation.visualOffset[0];
        top += activeAnimation.visualOffset[1];
      }
      return { left, top, right: left + width, width, height };
    }
    animate(keyframes, options) {
      let resolve, reject, settled = false;
      const finished = new Promise((success, failure) => { resolve = success; reject = failure; });
      const animation = {
        keyframes, options, finished, playState: 'running', layoutWidth: gridWidth(),
        visualOffset: keyframes[0].translate.split(' ').map(parseFloat), cancellations: 0,
        finish() {
          if (settled) return;
          settled = true;
          this.playState = 'finished';
          resolve();
        },
        cancel() {
          this.cancellations += 1;
          this.playState = 'idle';
          if (!settled) { settled = true; reject(new DOMException('synthetic cancellation', 'AbortError')); }
        },
      };
      activeAnimation = animation;
      animations.push(animation);
      return animation;
    }
  }

  const rail = new Element('tagRelayRail'), close = new Element('tagRelayRailClose');
  close.parent = rail;
  if (!supportsAnimation) rail.animate = undefined;
  const button = new Element('tagRelayBtn'), lightbox = new Element('lightbox'), focus = new Element('foreground');
  focus.parent = lightbox;
  const document = eventTarget({
    body: new Element('body'), documentElement: new Element('html'), activeElement: button, visibilityState: 'visible',
    querySelector: selector => ({ '#tagRelayRail': rail, '#tagRelayRailClose': close, '#tagRelayBtn': button, '#lightbox': lightbox }[selector] || null),
  });
  const window = eventTarget({
    innerWidth: 1440, innerHeight: 820,
    matchMedia: value => value.includes('1240') ? query : value.includes('600') ? phone : reduced,
  });
  let top = null;
  let historyTop = null;
  let registeredLayer = null;
  let pendingPopstate = null;
  const deps = {
    document, window, getComputedStyle: () => ({ getPropertyValue: name => motionTokens[name] || '' }),
    get innerWidth() { return window.innerWidth; },
    get innerHeight() { return window.innerHeight; },
    HTMLElement: Element, CustomEvent: class {},
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    registerHistoryLayer(_id, layer) { registeredLayer = layer; },
    topHistoryLayerId: () => historyTop,
    openHistoryLayer: id => {
      historyTop = id;
      ownership.push({ id, moving: activeAnimation?.playState === 'running' || false });
      calls.push('open:' + id);
    },
    closeHistoryLayer: id => {
      calls.push('close:' + id);
      if (asyncBack && historyTop === id) {
        if (!pendingPopstate) {
          pendingPopstate = () => {
            historyTop = null;
            pendingPopstate = null;
            if (registeredLayer?.isOpen?.()) registeredLayer.close();
          };
        }
        return true;
      }
      if (historyTop === id) historyTop = null;
      return false;
    },
    forgetHistoryLayer: id => {
      calls.push('forget:' + id);
      if (historyTop === id) historyTop = null;
    },
    retireHistoryLayer: id => {
      if (historyTop !== id) return false;
      historyTop = null;
      calls.push('retire:' + id);
      return true;
    },
    trapFocus() {}, topInteractionLayer: () => top,
    cancelRelayAction() {}, settleRelayMotion() {}, prefersReducedMotion: () => reduced.matches, queueMicrotask,
  };
  // Exercise the production motion owner while explicitly driving the synthetic browser Animation.
  const create = new Function('deps', 'with(deps){' + motionSource + '\nreturn {setPanelOpen,settlePanelMotion};}');
  Object.assign(deps, create(deps));
  const api = new Function('deps', 'with(deps){' + source
    + '\nreturn {setupTagRelayRail,openRelayRail,closeRelayRail,isRelayRailOpen,setRelayRailLayoutActions};}')(deps);
  api.setRelayRailLayoutActions({
    change(apply) {
      const before = gridWidth();
      const result = apply();
      layout.push({ before, after: gridWidth() });
      return result;
    },
  });
  api.setupTagRelayRail();
  if (openInitially) api.openRelayRail(button);

  return {
    api, rail, close, button, lightbox, focus, document, calls, stored, animations, layout, ownership,
    flushPopstate() { pendingPopstate?.(); },
    foreground(value) { top = value; },
    breakpoint(width) {
      const wasOverlay = query.matches, wasPhone = phone.matches;
      window.innerWidth = width;
      query.matches = width <= 1240;
      phone.matches = width <= 600;
      if (wasPhone !== phone.matches) phone.emit('change');
      if (wasOverlay !== query.matches) query.emit('change');
    },
    reduce(value) { reduced.matches = value; reduced.emit('change'); },
    hide() { document.visibilityState = 'hidden'; document.emit('visibilitychange'); },
    resizeWindow(width, height = window.innerHeight) { window.innerWidth = width; window.innerHeight = height; window.emit('resize'); },
    visualOffset(x, y = 0) {
      assert.equal(activeAnimation?.playState, 'running');
      activeAnimation.visualOffset = [x, y];
    },
  };
}

await test('lower dock closes silently under foreground and preserves desktop preference', () => {
  const f = fixture({ motion: true });
  f.foreground(f.lightbox);
  f.document.activeElement = f.focus;
  f.breakpoint(1100);
  assert.equal(f.document.activeElement, f.focus);
  assert.equal(f.api.isRelayRailOpen(), false);
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.animations.length, 1);
  assert.deepEqual(f.calls, []);
  assert.equal(f.stored.get('fadian-tag-relay-rail'), 'open');
  f.breakpoint(1440);
  assert.deepEqual(f.calls, []);
  assert.equal(f.document.activeElement, f.focus);
});
await test('foreground-free dock acquires one modal layer and focus, wide returns it', () => {
  const f = fixture();
  f.breakpoint(1100);
  assert.deepEqual(f.calls, ['open:tag-relay-rail']);
  assert.equal(f.document.activeElement, f.close);
  f.breakpoint(1440);
  assert.deepEqual(f.calls, ['open:tag-relay-rail', 'close:tag-relay-rail']);
  assert.equal(f.api.isRelayRailOpen(), true);
});
await test('modal rail becoming docked under foreground retires without Back', () => {
  const f = fixture();
  f.breakpoint(1100);
  f.calls.length = 0;
  f.foreground(f.lightbox);
  f.document.activeElement = f.focus;
  f.breakpoint(1440);
  assert.deepEqual(f.calls, ['retire:tag-relay-rail']);
  assert.equal(f.document.activeElement, f.focus);
});
await test('docked open and close each apply one final layout and animate only translation', async () => {
  const f = fixture({ motion: true, openInitially: false });
  f.api.openRelayRail(f.button);
  const opening = f.animations[0];
  assert.deepEqual(f.layout, [{ before: 1119, after: 665 }]);
  assert.equal(opening.layoutWidth, 665);
  assert.deepEqual(opening.keyframes, [{ translate: '470px 0' }, { translate: '0 0' }]);
  assert.equal(opening.options.duration, 240);
  assert.equal(opening.options.fill, 'none');
  opening.finish();
  await microtasks();
  assert.equal(opening.cancellations, 1);
  assert.equal(f.layout.length, 1);

  f.api.closeRelayRail();
  const closing = f.animations[1];
  assert.equal(f.api.isRelayRailOpen(), false);
  assert.equal(f.rail.inert, true);
  assert.equal(f.rail.classList.contains('is-panel-closing'), true);
  assert.equal(f.rail.style.getPropertyValue('--panel-exit-width'), '440px');
  assert.equal(closing.layoutWidth, 1119);
  assert.deepEqual(closing.keyframes, [{ translate: '0 0' }, { translate: '470px 0' }]);
  assert.deepEqual(f.layout, [{ before: 1119, after: 665 }, { before: 665, after: 1119 }]);
  closing.finish();
  await microtasks();
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.rail.style.getPropertyValue('--panel-exit-width'), '');
  assert.equal(f.rail.getBoundingClientRect().width, 0);
  assert.equal(f.layout.length, 2);
});
await test('animation cancellation leaves the logical dock open at its committed layout', async () => {
  const f = fixture({ motion: true });
  f.animations[0].cancel();
  await microtasks();
  f.resizeWindow(1350);
  assert.equal(f.layout.length, 1);
  assert.equal(f.api.isRelayRailOpen(), true);
});
await test('rapid reversal uses the currently painted position', async () => {
  const f = fixture({ motion: true });
  const opening = f.animations[0];
  f.visualOffset(130);
  f.api.closeRelayRail();
  const closing = f.animations[1];
  assert.equal(opening.cancellations, 1);
  assert.equal(f.rail.style.getPropertyValue('--panel-exit-x'), '1116px');
  await microtasks();
  assert.equal(f.rail.classList.contains('is-panel-closing'), true);

  f.visualOffset(40);
  f.api.openRelayRail(f.button);
  const reopened = f.animations[2];
  assert.equal(closing.cancellations, 1);
  assert.deepEqual(reopened.keyframes, [{ translate: '170px 0px' }, { translate: '0 0' }]);
  await microtasks();
  assert.equal(f.api.isRelayRailOpen(), true);
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.layout.length, 3);
});
await test('crossing the desktop breakpoint settles motion before acquiring modal ownership', async () => {
  const f = fixture({ motion: true });
  f.breakpoint(1100);
  assert.equal(f.animations[0].cancellations, 1);
  assert.deepEqual(f.calls, ['open:tag-relay-rail']);
  assert.deepEqual(f.ownership, [{ id: 'tag-relay-rail', moving: false }]);
  assert.equal(f.document.activeElement, f.close);
  await microtasks();
  f.breakpoint(1440);
  assert.equal(f.layout.length, 1);
  assert.deepEqual(f.calls, ['open:tag-relay-rail', 'close:tag-relay-rail']);
});
await test('breakpoints leave the closed rail with no exiting panel or animation', async () => {
  const f = fixture({ motion: true });
  f.api.closeRelayRail();
  assert.equal(f.rail.classList.contains('is-panel-closing'), true);
  f.breakpoint(1100);
  assert.equal(f.animations[1].cancellations, 1);
  f.breakpoint(590);
  f.breakpoint(610);
  f.breakpoint(1440);
  await microtasks();
  assert.equal(f.rail.classList.contains('closed'), true);
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.rail.getBoundingClientRect().width, 0);
  assert.equal(f.rail.inert, true);
  assert.equal(f.animations.length, 2);
  assert.deepEqual(f.calls, ['forget:tag-relay-rail']);
});
await test('phone rail exits along the vertical axis, then immediately settles crossing 600px', async () => {
  const f = fixture({ motion: true, openInitially: false });
  f.breakpoint(590);
  f.api.openRelayRail(f.button);
  assert.deepEqual(f.animations[0].keyframes, [{ translate: '0 676px' }, { translate: '0 0' }]);
  f.visualOffset(0, 0);
  f.api.closeRelayRail();
  assert.deepEqual(f.animations[1].keyframes, [{ translate: '0 0' }, { translate: '0 676px' }]);
  assert.equal(f.layout.length, 0);
  f.breakpoint(610);
  await microtasks();
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.animations[1].cancellations, 1);
});
await test('reduced motion settles active animation and switches later states without animation', async () => {
  const f = fixture({ motion: true });
  f.reduce(true);
  assert.equal(f.animations[0].cancellations, 1);
  await microtasks();
  f.api.closeRelayRail();
  assert.equal(f.animations.length, 1);
  assert.equal(f.rail.classList.contains('is-panel-closing'), false);
  assert.equal(f.layout.length, 2);
});
await test('hiding the document cancels active panel motion without changing layout', async () => {
  const f = fixture({ motion: true });
  f.hide();
  assert.equal(f.animations[0].cancellations, 1);
  await microtasks();
  f.hide();
  assert.equal(f.animations[0].cancellations, 1);
  assert.equal(f.layout.length, 1);
});
await test('height-only resize keeps active motion and a width resize settles it', async () => {
  const f = fixture({ motion: true });
  f.resizeWindow(1440, 720);
  assert.equal(f.animations[0].cancellations, 0);
  f.resizeWindow(1320, 720);
  assert.equal(f.animations[0].cancellations, 1);
  await microtasks();
  assert.equal(f.layout.length, 1);
});
await test('missing WAAPI support applies final layout synchronously', () => {
  const f = fixture({ motion: true, supportsAnimation: false });
  assert.equal(f.animations.length, 0);
  assert.deepEqual(f.layout, [{ before: 1119, after: 665 }]);
  assert.equal(f.api.isRelayRailOpen(), true);
});
await test('overlay close waits for async popstate so rapid reopen cannot be closed by stale back', () => {
  const f = fixture({ motion: true, openInitially: false, asyncBack: true });
  f.breakpoint(1000);
  f.api.openRelayRail(f.button);
  assert.equal(f.api.isRelayRailOpen(), true);
  f.api.closeRelayRail();
  // popstate 尚未到达时仍视为打开，不会在待返回窗口里提前重开并被迟到 popstate 反杀。
  assert.equal(f.api.isRelayRailOpen(), true);
  f.api.openRelayRail(f.button);
  assert.equal(f.animations.length, 1);
  f.flushPopstate();
  assert.equal(f.api.isRelayRailOpen(), false);
  assert.equal(f.rail.classList.contains('is-panel-closing'), true);
  f.api.openRelayRail(f.button);
  assert.equal(f.api.isRelayRailOpen(), true);
});

console.log(JSON.stringify({ cases }, null, 2));
if (cases.some(item => item.status === 'FAIL')) process.exitCode = 1;
else console.log('tag relay rail: PASS (' + cases.length + ' cases)');

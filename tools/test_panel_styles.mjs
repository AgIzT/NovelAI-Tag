// 单个文档内样式请求的跨面板复用、首屏预热、超时与失败恢复。无浏览器与网络。
import assert from 'node:assert/strict';
import {
  isAccountModalStylesReady, isTagRelayStylesReady, loadAccountModalStyles,
  loadTagRelayStyles, loadFavoritesBackupStyles, revealWhenStylesReady,
} from '../site/assets/app/lazy-styles.js';
import { loadDialogStyles } from '../site/assets/community/dialog-shared.js';

const elements = new Map();
const timers = new Set();
const original = { document: globalThis.document, setTimeout, clearTimeout };
class Link extends EventTarget {
  dataset = {};
  remove() { elements.delete(this.id); }
  fire(type) { this.dispatchEvent(new Event(type)); }
}
const fireTimers = delay => {
  for (const timer of [...timers]) {
    if (timer.delay !== delay) continue;
    timers.delete(timer);
    timer.fn();
  }
};
const fallback = new Set();
let added = 0;
try {
  globalThis.setTimeout = (fn, delay) => { const timer = { fn, delay }; timers.add(timer); return timer; };
  globalThis.clearTimeout = timer => { timers.delete(timer); };
  globalThis.document = {
    head: { appendChild(node) { added++; elements.set(node.id, node); } },
    documentElement: { classList: { add: name => fallback.add(name),
      toggle: (name, yes) => yes ? fallback.add(name) : fallback.delete(name) } },
    createElement: () => new Link(),
    getElementById: id => elements.get(id),
    querySelector: selector => selector.includes('account-modal.css') ?
      { dataset: { src: 'assets/dist/lazy-account-modal-12345678.css' } } : null,
  };
  // 500ms 只允许露出有基本布局的壳。脚本即使已到达也不能把在途样式标成成功。
  const first = loadAccountModalStyles();
  const link = elements.get('accountModalStyles');
  assert.equal(link.href, 'assets/dist/lazy-account-modal-12345678.css');
  link.sheet = {};
  assert.equal(loadAccountModalStyles(), first);
  assert.equal(isAccountModalStylesReady(), false);
  fireTimers(500);
  assert.equal(await first, false);
  assert.ok(fallback.has('missing-accountModalStyles'));
  assert.equal(loadAccountModalStyles(), first);
  assert.equal(added, 1);
  link.fire('error');
  assert.equal(elements.has(link.id), false);
  const second = loadAccountModalStyles();
  assert.equal(added, 2);
  elements.get(link.id).fire('load');
  assert.equal(await second, true);
  assert.equal(isAccountModalStylesReady(), true);
  assert.equal(fallback.has('missing-accountModalStyles'), false);
  assert.equal(await loadAccountModalStyles(), true);
  assert.equal(added, 2);

  // 两个投稿入口同时打开共用一个请求，失败后下次打开才能重发。
  const composer = loadDialogStyles();
  assert.equal(composer, loadDialogStyles());
  elements.get('communityDialogStyles').fire('error');
  assert.equal(await composer, false);
  const mine = loadDialogStyles();
  elements.get('communityDialogStyles').fire('load');
  assert.equal(await mine, true);
  assert.equal(added, 4);

  const warm = new Link();
  warm.id = 'tagRelayStyles';
  warm.dataset.loaded = 'loading';
  elements.set(warm.id, warm);
  let revealed = 0;
  const node = { style: { removeProperty(key) { delete this[key]; } } };
  revealWhenStylesReady(node, isTagRelayStylesReady, loadTagRelayStyles, () => revealed++);
  assert.equal(node.style.visibility, 'hidden');
  warm.fire('load');
  await Promise.resolve();
  assert.equal(added, 4);
  assert.equal(node.style.visibility, undefined);
  assert.equal(revealed, 1);
  assert.equal(isTagRelayStylesReady(), true);

  // 严格的备份恢复不会因普通展示时限到了而放行。
  const required = loadFavoritesBackupStyles({ required: true });
  let ready = false;
  required.then(() => { ready = true; });
  const normal = loadFavoritesBackupStyles();
  fireTimers(500);
  await normal;
  assert.equal(ready, false);
  fireTimers(12000);
  assert.equal(await required, false);
  const retry = loadFavoritesBackupStyles({ required: true });
  elements.get('favoritesBackupStyles').fire('load');
  assert.equal(await retry, true);
  assert.equal(added, 6);
  assert.equal(timers.size, 0);
} finally {
  Object.assign(globalThis, original);
}
console.log('panel styles: PASS');

/* 账号界面在别的模块里占的位置（收藏页头的同步胶囊、空状态的按钮与说明等）。
   别的模块只建一个带 data-account-slot 的空元素；account-ui.js 动态加载后负责填内容。
   账号功能没开或没加载时，槽位保持 hidden，有 fallback 文字的就显示原文字。 */
let renderer = null;

export function accountSlot(name, { tag = 'span', className = '', fallback = '' } = {}) {
  const el = document.createElement(tag);
  el.dataset.accountSlot = name;
  if (className) el.className = className;
  if (fallback) {
    el.dataset.accountFallback = fallback;
    el.textContent = fallback;
  } else {
    el.hidden = true;
  }
  renderer?.(el);
  return el;
}

export function setAccountSlotRenderer(fn) {
  renderer = typeof fn === 'function' ? fn : null;
  refreshAccountSlots();
}

export function refreshAccountSlots(root = document) {
  if (!renderer) return;
  for (const el of root.querySelectorAll('[data-account-slot]')) renderer(el);
}

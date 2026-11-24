export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function safeStorageGet(key) {
  try {
    const storage = globalThis.localStorage;
    return storage ? storage.getItem(String(key)) : null;
  } catch {
    return null;
  }
}

export function safeStorageSet(key, value) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    storage.setItem(String(key), String(value));
    return true;
  } catch {
    return false;
  }
}

export function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"]/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
  }[char]));
}

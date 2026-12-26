/* 按需加载非首屏样式表：已由 <head> 首帧同步注入或已加载过的直接放行，网络异常最多等 0.5 秒兜底。
   各加载函数内保持静态相对路径写法，供打包脚本自动追踪样式指纹与版本。 */

const pending = new Map();
const ready = new Set();

function hasExistingLink(id, suffix) {
  const doc = globalThis.document;
  if (!doc) return true;
  if (doc.getElementById?.(id)) return true;
  const links = doc.querySelectorAll?.('link[rel="stylesheet"]');
  if (!links) return false;
  for (const link of links) {
    const href = link.getAttribute?.('href') || '';
    if (href.endsWith(suffix)) return true;
  }
  return false;
}

export function isStylesheetReady(id, suffix = '') {
  if (ready.has(id)) return true;
  if (!globalThis.document?.head || typeof globalThis.document.createElement !== 'function') return true;
  const existing = globalThis.document.getElementById?.(id);
  if (existing?.sheet) {
    ready.add(id);
    return true;
  }
  if (!existing && suffix && hasExistingLink(id, suffix)) {
    ready.add(id);
    return true;
  }
  return false;
}

function loadStylesheet(id, href, suffix) {
  if (ready.has(id)) return Promise.resolve();
  if (pending.has(id)) return pending.get(id);
  const doc = globalThis.document;
  if (!doc?.head || typeof doc.createElement !== 'function') {
    ready.add(id);
    return Promise.resolve();
  }
  const existing = doc.getElementById?.(id);
  if (existing) {
    if (existing.sheet) {
      ready.add(id);
      return Promise.resolve();
    }
    const waitExisting = new Promise(resolve => {
      const timer = setTimeout(() => { ready.add(id); resolve(); }, 500);
      const done = () => { clearTimeout(timer); ready.add(id); resolve(); };
      existing.addEventListener?.('load', done, { once: true });
      existing.addEventListener?.('error', done, { once: true });
    });
    pending.set(id, waitExisting);
    return waitExisting;
  }
  if (suffix && hasExistingLink(id, suffix)) {
    ready.add(id);
    return Promise.resolve();
  }
  const css = doc.createElement('link');
  css.id = id;
  css.rel = 'stylesheet';
  css.href = href;
  const promise = new Promise(resolve => {
    const timer = setTimeout(() => { ready.add(id); resolve(); }, 500);
    const done = () => { clearTimeout(timer); ready.add(id); resolve(); };
    css.addEventListener?.('load', done, { once: true });
    css.addEventListener?.('error', done, { once: true });
  });
  pending.set(id, promise);
  doc.head.appendChild(css);
  return promise;
}

export function revealWhenStylesReady(node, readyCheck, loadFn) {
  if (!node?.style || readyCheck()) {
    void loadFn();
    return;
  }
  node.style.visibility = 'hidden';
  loadFn().finally(() => {
    node.style.removeProperty('visibility');
  });
}

export const isBirthdayStylesReady = () => isStylesheetReady('birthdayStyles', 'assets/birthday.css');
export const loadBirthdayStyles = () =>
  loadStylesheet('birthdayStyles', new URL('../birthday.css', import.meta.url).href, 'assets/birthday.css');

export const isTagRelayStylesReady = () => isStylesheetReady('tagRelayStyles', 'assets/tag-relay.css');
export const loadTagRelayStyles = () =>
  loadStylesheet('tagRelayStyles', new URL('../tag-relay.css', import.meta.url).href, 'assets/tag-relay.css');

export const isAccountModalStylesReady = () => isStylesheetReady('accountModalStyles', 'assets/account-modal.css');
export const loadAccountModalStyles = () =>
  loadStylesheet('accountModalStyles', new URL('../account-modal.css', import.meta.url).href, 'assets/account-modal.css');

export const isFavoritesLibraryStylesReady = () => isStylesheetReady('favoritesLibraryStyles', 'assets/favorites-library.css');
export const loadFavoritesLibraryStyles = () =>
  loadStylesheet('favoritesLibraryStyles', new URL('../favorites-library.css', import.meta.url).href, 'assets/favorites-library.css');

export const isFavoritesBackupStylesReady = () => isStylesheetReady('favoritesBackupStyles', 'assets/favorites-backup.css');
export const loadFavoritesBackupStyles = () =>
  loadStylesheet('favoritesBackupStyles', new URL('../favorites-backup.css', import.meta.url).href, 'assets/favorites-backup.css');

export const isContentBlockingStylesReady = () => isStylesheetReady('contentBlockingStyles', 'assets/content-blocking.css');
export const loadContentBlockingStyles = () =>
  loadStylesheet('contentBlockingStyles', new URL('../content-blocking.css', import.meta.url).href, 'assets/content-blocking.css');

export const isArtistStyleStylesReady = () => isStylesheetReady('artistStyleStyles', 'assets/artist-style.css');
export const loadArtistStyleStyles = () =>
  loadStylesheet('artistStyleStyles', new URL('../artist-style.css', import.meta.url).href, 'assets/artist-style.css');

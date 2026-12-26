/* 样式下载与展示时限分开。500ms 只解除等待遮罩，在途请求继续共享，
   成功才记为就绪，真正失败时清掉坏链接，让重开和显式重试都能重新发起。 */
const pending = new Map();

function existingLink(id, suffix) {
  const doc = globalThis.document;
  const byId = doc?.getElementById?.(id);
  if (byId || !suffix) return byId;
  return [...(doc?.querySelectorAll?.('link[rel="stylesheet"]') || [])]
    .find(link => link.getAttribute?.('href')?.endsWith(suffix));
}

export function isStylesheetReady(id, suffix = '') {
  if (!globalThis.document?.head || typeof document.createElement !== 'function') return true;
  if (pending.has(id)) return false;
  const link = existingLink(id, suffix);
  if (!link) return false;
  if (link.dataset?.loaded) return link.dataset.loaded === 'yes';
  // 兼容旧版首屏写入的同源 link。Chrome 的失败请求也可能留有 .sheet。
  try { return Boolean(link.sheet?.cssRules?.length); } catch { return false; }
}

export function loadStylesheet(id, href, suffix, required = false) {
  if (isStylesheetReady(id, suffix)) return Promise.resolve(true);
  let task = pending.get(id);
  if (!task) {
    const existing = existingLink(id, suffix);
    const css = existing || document.createElement('link');
    if (!existing) {
      css.id = id;
      css.rel = 'stylesheet';
      css.href = document.querySelector?.(`meta[name="panel-css"][content="${suffix}"]`)?.dataset.src || href;
    }
    let finish, release;
    const loaded = new Promise(resolve => { finish = resolve; });
    const visible = new Promise(resolve => { release = resolve; });
    task = { loaded, visible };
    pending.set(id, task);
    const settle = ok => {
      if (pending.get(id) !== task) return;
      clearTimeout(soft);
      clearTimeout(hard);
      css.removeEventListener?.('load', success);
      css.removeEventListener?.('error', failure);
      pending.delete(id);
      document.documentElement?.classList?.toggle('missing-' + id, !ok);
      if (ok) css.dataset.loaded = 'yes';
      else css.remove();
      finish(ok);
      release(ok);
    };
    const success = () => settle(true);
    const failure = () => settle(false);
    const soft = setTimeout(() => {
      document.documentElement?.classList?.add('missing-' + id);
      release(false);
    }, 500);
    const hard = setTimeout(failure, 12000);
    css.addEventListener('load', success, { once: true });
    css.addEventListener('error', failure, { once: true });
    if (!existing) document.head.appendChild(css);
  }
  return required ? task.loaded : task.visible;
}

const revealing = new WeakMap();
export function revealWhenStylesReady(node, readyCheck, loadFn, revealed) {
  if (!node?.style || readyCheck()) {
    void loadFn();
    return;
  }
  const request = loadFn();
  revealing.set(node, request);
  node.style.visibility = 'hidden';
  request.finally(() => {
    if (revealing.get(node) !== request) return;
    revealing.delete(node);
    node.style.removeProperty('visibility');
    revealed?.();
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
export function loadFavoritesBackupStyles({ required = false } = {}) {
  // 备份的覆盖确认必须有完整样式。手动复制仍按原有时间上限显示。
  const result = loadStylesheet('favoritesBackupStyles', new URL('../favorites-backup.css', import.meta.url).href,
    'assets/favorites-backup.css', true);
  return required ? result : Promise.race([result, new Promise(resolve => setTimeout(resolve, 500))]);
}

export const isContentBlockingStylesReady = () => isStylesheetReady('contentBlockingStyles', 'assets/content-blocking.css');
export const loadContentBlockingStyles = () =>
  loadStylesheet('contentBlockingStyles', new URL('../content-blocking.css', import.meta.url).href, 'assets/content-blocking.css');

export const isArtistStyleStylesReady = () => isStylesheetReady('artistStyleStyles', 'assets/artist-style.css');
export const loadArtistStyleStyles = () =>
  loadStylesheet('artistStyleStyles', new URL('../artist-style.css', import.meta.url).href, 'assets/artist-style.css');

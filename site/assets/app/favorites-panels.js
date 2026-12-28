import { t as uiText } from './ui-language.js';
import { focusFirstIn } from './modal.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel } from './vue-panel.js';
import { loadFavoritesLibraryStyles } from './lazy-styles.js';

// 首次操作才加载。等待时遮罩和返回记录已经生效，关窗后旧请求不能抢回焦点或重开。
export function createFavoritesPanels(roots) {
  let views, loading;
  const pending = new Map();

  function cancel(name) {
    pending.get(name)?.status.remove();
    pending.delete(name);
  }

  function show(name, draw, close) {
    const root = roots[name];
    // 已挂载的视图也可能在上次样式请求失败后被重新打开。
    void loadFavoritesLibraryStyles();
    if (pending.has(name)) return pending.get(name).ready;
    if (views) return draw();
    const status = document.createElement('div');
    status.className = 'favorites-loading';
    status.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.textContent = uiText('正在加载…');
    status.append(label);
    if (close) {
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'panel-action';
      cancelButton.textContent = uiText('取消');
      cancelButton.onclick = close;
      status.append(cancelButton);
    }
    root.append(status);
    const request = { status };
    pending.set(name, request);
    loading ??= loadVuePanel(() => import('../community/generated/favorites.js'), 'library')
      .then(module => { views = module.mountFavorites(roots); })
      .finally(() => { loading = null; });
    request.ready = loading.then(() => {
      if (pending.get(name) !== request) return;
      const restore = status.contains(document.activeElement);
      cancel(name);
      draw();
      // 批量栏不遮住列表。脚本到达时用户可能正在用键盘选卡。
      if (restore || root.matches('[role="dialog"]')) focusFirstIn(root);
    }, error => {
      if (pending.get(name) !== request) return;
      label.textContent = uiText('加载失败');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'panel-action';
      retry.textContent = uiText('重试');
      retry.onclick = () => { cancel(name); show(name, draw, close); focusFirstIn(root); };
      label.after(retry);
      void toastLoadFailure(error, uiText('收藏管理加载失败，请重试'));
    });
    return request.ready;
  }

  return { show, cancel, get views() { return views; } };
}

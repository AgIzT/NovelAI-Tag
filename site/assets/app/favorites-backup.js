import { t as uiText } from './ui-language.js';
import { openMask, closeMask, configureMask, trapFocus, bindBackdropDismiss } from './modal.js';
import { discardHistoryLayer, goBackFrom, isRestoringHistory, topHistoryLayerId } from './browser-history.js';
import { toast } from './feedback.js';
import { COMMUNITY_FAVORITES_STORAGE_KEY } from './favorites-backup-core.js';
import { FAVORITES_ACCOUNT_SCOPE_KEY, FAVORITES_LIBRARY_STORAGE_KEY } from './favorites-library-core.js';
import { favoritesBackupScope, readLibraryFavorites, readFavoritesRecovery } from './favorites-backup-store.js';
import { setupFavoritesOriginMigration } from './favorites-origin-migration.js';
import { fetchDataJson } from '../data-source.js';
import { isFavoritesBackupStylesReady, loadFavoritesBackupStyles } from './lazy-styles.js';
import { loadVuePanel } from './vue-panel.js';
import { toastLoadFailure } from './page-version.js';

const CHANGE_EVENT = 'novelai-tag:favorites-changed';

const byId = id => document.getElementById(id);

function runCallback(callback, detail) {
  Promise.resolve(callback(detail)).catch(error => console.error(error));
}

export function subscribeFavoritesChanges(scope, callback) {
  if (!['atlas', 'community'].includes(scope) || typeof callback !== 'function') return () => {};
  const storageKey = scope === 'atlas' ? FAVORITES_LIBRARY_STORAGE_KEY : COMMUNITY_FAVORITES_STORAGE_KEY;
  const onChanged = event => {
    const scopes = event.detail?.scopes || [];
    if (scopes.includes(scope)) runCallback(callback, event.detail || {});
  };
  const onStorage = event => {
    try { if (event.storageArea !== localStorage) return; } catch { return; }
    if (event.key === null || event.key === storageKey) {
      runCallback(callback, { scopes: [scope], reason: 'storage' });
    }
  };
  window.addEventListener(CHANGE_EVENT, onChanged);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChanged);
    window.removeEventListener('storage', onStorage);
  };
}

export function emitFavoritesChanged(scopes, reason = 'restore') {
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, {
    detail: { scopes, reason },
  }));
}

// 收栏时只保留入口、跨页通知和旧网址找回。脚本与样式并行，首次打开前不读备份计数。
export function setupFavoritesBackup(options = {}) {
  const panel = byId('favoritesBackupPanel');
  const triggers = [...document.querySelectorAll('[data-favorites-backup-open]')];
  if (!panel || !triggers.length || panel.dataset.bound === '1') return;
  panel.dataset.bound = '1';
  const localEdition = options.localEdition
    ?? document.body.classList.contains('local-edition');

  const closeButton = byId('favoritesBackupClose');
  const pending = byId('favoritesBackupPending');
  const retry = byId('favoritesBackupRetry');
  const message = byId('favoritesBackupMessage');
  const replace = byId('favoritesReplaceConfirm');
  let request, controller, codexesPromise;
  let session = 0;
  let visible = false;
  let migrationBusy = false;
  let migration;
  let revision = 0;
  let account = localEdition ? '' : favoritesBackupScope();

  function checkAccount() {
    if (localEdition) return false;
    const next = favoritesBackupScope();
    if (account === next) return false;
    account = next;
    migration?.cleanup();
    session++;
    revision++;
    controller?.retire();
    controller = null;
    if (visible) {
      closeMask(panel, { historyMode: 'none' });
      discardHistoryLayer(panel.id);
    }
    return true;
  }

  const resolveCodexes = async () => {
    if (!codexesPromise) {
      codexesPromise = (async () => {
        const supplied = await options.getCodexes?.();
        if (Array.isArray(supplied) && supplied.length) return supplied;
        const data = await fetchDataJson('codexes.json', { cache: 'no-store' });
        return Array.isArray(data) ? data : [];
      })();
    }
    const pending = codexesPromise;
    try {
      return await pending;
    } catch (error) {
      if (codexesPromise === pending) codexesPromise = null;
      console.warn('收藏备份：法典别名索引暂不可用，将原样保留法典标识。', error);
      return [];
    }
  };

  async function readCurrent({ countsOnly = false } = {}) {
    const codexes = await resolveCodexes();
    try {
      const current = await readLibraryFavorites({ codexes, countsOnly });
      return localEdition ? { ...current, atlasKeys: current.atlasKeys.filter(key => !key.startsWith('community:')) } : current;
    } catch (error) {
      if (error.code !== 'CORRUPT') throw error;
      return readFavoritesRecovery({ codexes });
    }
  }

  function prepare() {
    if (!request) {
      request = loadVuePanel(() => import('../community/generated/backup.js'), 'backup');
      // 按下后取消手势不弹错误，真正打开时允许重试。
      request.catch(() => { request = null; });
    }
    return request;
  }

  // 前进会先开弹层再恢复底层页面。若这时只隐藏 DOM，路由恢复结束后会重新开窗。
  // 仅退掉当前正在重放的这一层，沿用历史模块的重复返回保护。
  function closeDuringReplay(id) {
    return isRestoringHistory() && topHistoryLayerId() === id && goBackFrom('layer');
  }

  function mount(module) {
    controller ??= module.mountBackup(panel, {
      localEdition, readCurrent, resolveCodexes, emitFavoritesChanged, closeDuringReplay,
      visible: () => visible,
    });
    return controller;
  }

  function waiting(state) {
    panel.toggleAttribute('data-backup-pending', Boolean(state));
    pending.hidden = !state;
    retry.hidden = state !== 'error';
    message.textContent = state === 'error' ? uiText('备份面板加载失败，请重试。') : uiText('正在加载收藏备份…');
    if (state) panel.setAttribute('aria-busy', String(state === 'loading'));
  }

  async function begin() {
    const ticket = ++session;
    const current = () => visible && ticket === session;
    if (controller?.resumeBusy()) return;
    if (document.activeElement === retry) closeButton.focus({ preventScroll: true });
    const warm = controller && pending.hidden;
    if (warm) controller.loading();
    else waiting('loading');
    let started = revision;
    const snapshot = () => readCurrent({ countsOnly: true }).catch(error => ({ error }));
    try {
      const [module, styled, initial] = await Promise.all([
        prepare(), loadFavoritesBackupStyles({ required: true }), snapshot(),
      ]);
      if (!current()) return;
      if (styled === false) throw new Error(uiText('未能加载收藏备份样式'));
      let first = initial;
      if (started !== revision) {
        started = revision;
        first = await snapshot();
        if (!current()) return;
      }
      mount(module).open(first, migrationBusy);
      if (!warm) waiting('');
      if (started !== revision) await controller.refresh();
    } catch (error) {
      if (!current()) return;
      console.warn('[收藏备份] 加载失败', error);
      void toastLoadFailure(error);
      waiting('error');
      retry.focus({ preventScroll: true });
    }
  }

  function open(trigger) {
    checkAccount();
    if (visible) return;
    const opener = trigger && trigger.getClientRects?.().length ? trigger : document.activeElement;
    // 先登记历史层，慢网等待期间也能正常后退。前进重开同样走 onOpen。
    openMask(panel, opener);
  }
  function close() {
    if (controller?.blockClose() || closeDuringReplay(panel.id)) return;
    closeMask(panel);
  }
  configureMask(panel, {
    onOpen() { visible = true; void begin(); },
    onClose() {
      visible = false;
      session += 1;
      controller?.dismiss();
    },
  });
  const warmStyles = () => { void loadFavoritesBackupStyles(); };
  triggers.forEach(trigger => {
    trigger.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse') warmStyles();
    }, { passive: true });
    trigger.addEventListener('focusin', warmStyles, { once: true });
    trigger.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      const { target, pointerId } = event;
      // 快线路在抬手前装好空表单。取消点按后不挂载，也不提前读取收藏。
      const ticket = session;
      prepare().then(module => {
        if (ticket !== session || controller || visible || !isFavoritesBackupStylesReady()) return;
        if (target.hasPointerCapture(pointerId) || trigger.matches(':active')) mount(module).loading();
      }).catch(() => { /* 点击后由 begin 显示错误和重试 */ });
      warmStyles();
    }, { passive: true });
    trigger.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') prepare();
    });
    trigger.addEventListener('click', () => open(trigger));
  });
  retry.addEventListener('click', () => { if (visible && !retry.hidden) void begin(); });
  closeButton.addEventListener('click', close);
  bindBackdropDismiss(panel, close);
  panel.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    trapFocus(event, !replace.hidden ? replace : panel);
  });

  function changed() {
    if (checkAccount()) return;
    revision += 1;
    if (visible && pending.hidden) return controller?.refresh();
  }
  subscribeFavoritesChanges('atlas', changed);
  if (!localEdition) {
    window.addEventListener('storage', event => {
      if (event.key === 'fadian-account-hint' || event.key === FAVORITES_ACCOUNT_SCOPE_KEY || event.key === null) checkAccount();
    });
    window.addEventListener('pageshow', checkAccount);
    document.addEventListener?.('account:changed', checkAccount);
    subscribeFavoritesChanges('community', changed);
    migration = setupFavoritesOriginMigration({
      getCodexes: resolveCodexes,
      onChanged: scopes => emitFavoritesChanged(scopes),
      refreshCounts: changed,
      onStatus: text => controller?.status(text),
      onError: text => controller?.error(text),
      onBusy(value) {
        migrationBusy = value;
        controller?.migration(value);
      },
      onDone: (text, marker) => {
        if (!visible) toast(text, marker.status === 'empty' ? '!' : '✓');
      },
    });
  }
  return open;
}

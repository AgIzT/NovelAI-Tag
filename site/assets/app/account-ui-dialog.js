import { t as uiText } from './ui-language.js';
/* 同一个遮罩只占一层历史。账号与同步留在原生入口，首次打开才下载 Vue。 */
import { bindBackdropDismiss, closeMask, configureMask, openMask, trapFocus } from './modal.js';
import { animateUi } from './ui-motion.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel } from './vue-panel.js';
import { isAccountModalStylesReady, loadAccountModalStyles, revealWhenStylesReady } from './lazy-styles.js';

const screens = {
  login: ['accountLoginTitle', 'narrow'],
  privacy: ['accountPrivacyTitle'],
  account: ['accountModalTitle', 'wide'],
  profile: ['accountProfileTitle', 'wide'],
  snapshot: ['accountSnapshotTitle', 'narrow'],
  merge: ['accountMergeTitle'],
  logout: ['accountLogoutTitle', 'narrow'],
};

export function createAccountDialog(actions) {
  let mask, panel, active, module;
  let outgoing, timer;

  function release() {
    clearTimeout(timer);
    outgoing?.unmount();
    outgoing = null;
  }

  function retire(fade = false) {
    release();
    if (!active) return;
    const previous = active;
    active = null;
    previous.controller.abort();
    outgoing = previous.view;
    // 退场保留最后一帧。换页或再次打开时立即卸载。
    if (outgoing && fade) timer = setTimeout(release, 250);
    else release();
  }

  function close() {
    if (active) closeMask(mask);
  }

  function init() {
    mask = document.createElement('div');
    mask.id = 'accountDialog';
    mask.className = 'acct-modal-mask';
    mask.hidden = true;
    mask.innerHTML = '<div class="acct-modal-panel" role="dialog" aria-modal="true" tabindex="-1"></div>';
    panel = mask.firstElementChild;
    document.body.append(mask);
    configureMask(mask, {
      onOpen() {
        // 浏览器前进时重新核对身份，不复用上一次的验证码或资料。
        if (!active) actions.account('overview', 'none');
      },
      onClose() { retire(true); actions.dismissed(); },
    });
    bindBackdropDismiss(mask, () => { if (!active?.locked) close(); });
    mask.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return trapFocus(event, mask);
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!active?.locked) (active?.onEscape || close)();
    });
  }

  function label(id) { panel.setAttribute('aria-labelledby', id); }

  function loading(retry) {
    label('accountLoadingTitle');
    panel.innerHTML = '<header class="acct-modal-head"><div><h2 id="accountLoadingTitle" role="status"></h2></div>'
      + ('<button class="acct-modal-close ui-press" type="button" aria-label="' + uiText('关闭') + '" data-dialog-close>×</button></header>')
      + (retry ? ('<div class="acct-modal-body"><button class="panel-action is-sm" type="button" data-account-retry>' + uiText('重新加载') + '</button></div>') : '');
    panel.querySelector('h2').textContent = retry ? uiText('账号面板暂时无法打开') : uiText('正在打开账号…');
    panel.querySelector('[data-dialog-close]').onclick = close;
    if (retry) panel.querySelector('[data-account-retry]').onclick = retry;
  }

  function open(screen, props = {}, historyMode = 'push') {
    if (!mask) init();
    retire();
    const dialog = { name: screen, controller: new AbortController() };
    active = dialog;
    const current = () => active === dialog;
    const [title, size] = screens[screen];
    panel.className = 'acct-modal-panel' + (size ? ' is-' + size : '');

    const stylesReady = loadAccountModalStyles();
    async function load() {
      if (!current()) return;
      try {
        if (!module) {
          loading();
          const [panelModule] = await Promise.all([
            loadVuePanel(() => import('../community/generated/account.js'), 'account'),
            stylesReady,
          ]);
          if (!current()) return;
          module = panelModule;
        } else {
          await stylesReady;
          if (!current()) return;
        }
        label(title);
        dialog.view = module.mountAccount(panel, screen, props, {
          ...actions,
          current, label, signal: dialog.controller.signal,
          close() { if (current()) close(); },
          setEscape(fn) { dialog.onEscape = fn; },
          setTab(tab) { dialog.name = 'account:' + tab; },
          lock(on) { dialog.locked = on; },
          refresh() { if (current()) dialog.view?.refresh(); },
          backup() {
            mask.classList.add('is-stacked');
            document.querySelector('[data-favorites-backup-open]')?.click();
          },
        });
        if (mask.classList.contains('show')) {
          animateUi(panel.querySelector('.acct-modal-body'), [
            { opacity: .45, translate: '0 4px' }, { opacity: 1, translate: '0 0' },
          ], { duration: 180 });
          if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
        }
      } catch (error) {
        if (!current()) return;
        console.warn('[account] 账号面板加载失败', error);
        loading(load);
        panel.querySelector('[data-account-retry]').focus({ preventScroll: true });
        // 旧标签页的带指纹脚本可能已过保留期。沿用主站的换版提示，不自动刷新。
        void toastLoadFailure(error);
      }
    }
    void load();
    if (!mask.classList.contains('show')) {
      mask.classList.remove('is-stacked');
      revealWhenStylesReady(mask, isAccountModalStylesReady, () => stylesReady);
      const opener = document.activeElement;
      const fallback = document.getElementById('moreBtn');
      openMask(mask, opener && opener !== document.body && opener.getClientRects().length ? opener : fallback, { historyMode });
    }
  }

  return { open, close, get active() { return active; } };
}

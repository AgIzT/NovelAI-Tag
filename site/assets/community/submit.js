// 原生层负责弹窗历史、焦点与拖粘入口。Vue 在同一挂载点保留尚未提交的草稿。
import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, isMaskOpen, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { SUBMIT_DISABLED, SUBMIT_DISABLED_MESSAGE } from './constants.js';
import { SUBMISSION_LIMITS } from './submission-limits.js';
import { mountComposer } from './generated/composer.js';

let mask, view;
export { loadDialogStyles as mountSubmitDialog } from './dialog-shared.js';

export function initSubmitDialog(options = {}) {
  if (mask?.isConnected && view) return;
  const root = document.getElementById('submitMask') || document.createElement('div');
  root.id = 'submitMask';
  root.className = 'community-mask community-action-mask';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'submitTitle');
  view = mountComposer(root, {
    close: closeSubmitDialog, onSubmitted: options.onSubmitted, limit: SUBMISSION_LIMITS.imageCount,
    visible: () => root.classList.contains('show'),
    active: () => isMaskOpen(root) && !isGlobalShortcutBlocked(null, root),
  });
  mask = root;
  if (!root.isConnected) document.body.appendChild(root);
  configureMask(root, { onClose: view.close });
  bindBackdropDismiss(root, () => closeSubmitDialog());
  root.addEventListener('keydown', event => {
    if (event.isComposing || isGlobalShortcutBlocked(event, root)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (view.p.removing) void view.decideRemoval(false);
      else closeSubmitDialog();
    } else trapFocus(event, root);
  });
  document.addEventListener('account:changed', view.syncAccount);
  document.addEventListener('community:detail-access', view.syncZone);
  document.addEventListener('community:updated', view.syncZone);
}

export function openSubmitDialog(trigger = document.activeElement, options = {}) {
  if (SUBMIT_DISABLED) { toast(SUBMIT_DISABLED_MESSAGE, '!'); return; }
  if (!view) return;
  view.open(options);
  openMask(mask, trigger, options.historyMode ? {historyMode: options.historyMode} : {});
}

export function closeSubmitDialog(options = {}) {
  if (isMaskOpen(mask)) closeMask(mask, options);
}

export function addFiles(files) {
  return view?.addFiles(files) || Promise.resolve();
}

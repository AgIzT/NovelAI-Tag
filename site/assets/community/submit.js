import { t as uiText, uiReloadChecks } from '../app/ui-language.js';
// 原生层负责弹窗历史、焦点与拖粘入口。Vue 在同一挂载点保留尚未提交的草稿。
import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, isMaskOpen, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { discardHistoryLayer, getManagedHistoryEntry } from '../app/browser-history.js';
import { SUBMIT_DISABLED, SUBMIT_DISABLED_MESSAGE } from './constants.js';
import { SUBMISSION_LIMITS } from './submission-limits.js';
import { mountComposer } from './generated/composer.js';

let mask, view, historyId;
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
    revokeEdit() {
      // 切号不能等保存回执，也不能等浏览器完成后退。
      closeMask(root, { historyMode: 'none' });
      discardHistoryLayer(root.id);
    },
    visible: () => root.classList.contains('show'),
    active: () => isMaskOpen(root) && !isGlobalShortcutBlocked(null, root),
  });
  uiReloadChecks.submission = () => view.hasPendingSubmission();
  mask = root;
  if (!root.isConnected) document.body.appendChild(root);
  configureMask(root, {
    onClose: view.close,
    onOpen() {
      if (view.p.opened || !view.resume) return;
      // 浏览器前进只会重开原生遮罩。仅恢复同一次打开的草稿，不把失效的编辑稿当作新稿。
      if (historyId && historyId === getManagedHistoryEntry()?.id && view.resume()) return;
      closeMask(root, { historyMode: 'none' });
      discardHistoryLayer(root.id);
    },
  });
  bindBackdropDismiss(root, () => closeSubmitDialog());
  root.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || isGlobalShortcutBlocked(event, root)) return;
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
  historyId = getManagedHistoryEntry()?.id;
}

export function closeSubmitDialog(options = {}) {
  if (view?.p.editing && view.p.busy) return;
  if (isMaskOpen(mask)) closeMask(mask, options);
}

export function openOwnerEditor(trigger, edit) {
  if (SUBMIT_DISABLED || !view?.openEdit) throw new Error(SUBMIT_DISABLED_MESSAGE || uiText('刷新页面后再编辑'));
  if (view.p.busy || view.p.parsing) throw new Error(uiText('请先等当前投稿处理完成'));
  view.openEdit(edit);
  openMask(mask, trigger);
  historyId = getManagedHistoryEntry()?.id;
}

export function addFiles(files) {
  return view?.addFiles(files) || Promise.resolve();
}

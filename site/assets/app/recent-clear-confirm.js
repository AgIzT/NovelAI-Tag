import { t as uiText } from './ui-language.js';
import { renderHistoryPanel, clearRecentEntries } from './history.js';
import { toast } from './feedback.js';
import { bindBackdropDismiss, closeMask, configureMask, focusFirstIn, openMask, trapFocus } from './modal.js';

export function bindRecentClearConfirm(mask, historyPanel) {
  const clear = historyPanel.querySelector('#clearRecent');
  const cancel = mask.querySelector('#recentClearCancel');
  const confirm = mask.querySelector('#recentClearSubmit');
  const dismiss = () => closeMask(mask);

  configureMask(mask, {
    restoreFocus: (_mask, opener) => {
      if (opener && !opener.disabled && !historyPanel.inert && !historyPanel.hidden) {
        opener.focus({ preventScroll: true });
      } else {
        focusFirstIn(historyPanel);
      }
    },
  });

  clear.onclick = () => openMask(mask, clear);
  cancel.onclick = dismiss;
  confirm.onclick = async () => {
    if (!mask.classList.contains('show') || confirm.disabled) return;
    confirm.disabled = true;
    const saved = await clearRecentEntries();
    if (!saved) {
      confirm.disabled = false;
      toast(uiText('浏览记录未清空，请检查本机存储后重试'), '!');
      return;
    }
    renderHistoryPanel();
    if (mask.classList.contains('show')) dismiss();
  };
  bindBackdropDismiss(mask, dismiss);
  mask.onkeydown = event => trapFocus(event, mask);
}

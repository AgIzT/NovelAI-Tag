import { state } from './state.js';
import { renderHistoryPanel, saveRecentEntries } from './history.js';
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
  confirm.onclick = () => {
    if (!mask.classList.contains('show')) return;
    state.recentEntries = [];
    saveRecentEntries();
    renderHistoryPanel();
    dismiss();
  };
  bindBackdropDismiss(mask, dismiss);
  mask.onkeydown = event => trapFocus(event, mask);
}

import { t as uiText } from './ui-language.js';
import { closeMask, isMaskOpen, openMask, trapFocus, bindBackdropDismiss } from './modal.js';
import { isFavoritesBackupStylesReady, loadFavoritesBackupStyles, revealWhenStylesReady } from './lazy-styles.js';

const MASK_ID = 'clipboardFallback';

function selectFallbackText(area) {
  if (!area) return;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, area.value.length);
  } catch {
    // Mobile WebViews differ in selection support. The textarea stays visible
    // and readonly, so long-press selection remains available.
  }
}

function ensureClipboardFallback() {
  if (!globalThis.document?.body) return null;
  const existing = document.getElementById(MASK_ID);
  if (existing) return existing;

  const mask = document.createElement('div');
  mask.id = MASK_ID;
  mask.className = 'favorites-backup-mask clipboard-fallback-mask';
  mask.hidden = true;
  mask.innerHTML = ('\n    <section class="favorites-backup-dialog clipboard-fallback-dialog" role="dialog" aria-modal="true" aria-labelledby="clipboardFallbackTitle" aria-describedby="clipboardFallbackDesc">\n      <header class="favorites-backup-header">\n        <div class="favorites-backup-title-row">\n          <span class="favorites-backup-mark" aria-hidden="true">!</span>\n          <div>\n            <h2 id="clipboardFallbackTitle">' + uiText('自动复制未成功') + '</h2>\n            <p id="clipboardFallbackDesc">' + uiText('文本已在下方全选。长按复制，或按 Ctrl/Cmd+C 复制。') + '</p>\n          </div>\n        </div>\n        <button class="favorites-backup-close" type="button" data-clipboard-close aria-label="' + uiText('关闭手动复制面板') + '">×</button>\n      </header>\n      <div class="favorites-backup-body clipboard-fallback-body">\n        <textarea class="clipboard-fallback-text" rows="10" readonly spellcheck="false" autocapitalize="off" aria-label="' + uiText('需要手动复制的文本') + '"></textarea>\n      </div>\n      <footer class="favorites-backup-footer clipboard-fallback-footer">\n        <span class="favorites-backup-status" aria-live="polite">' + uiText('文本已全选') + '</span>\n        <div class="clipboard-fallback-actions">\n          <button class="panel-action favorites-backup-secondary" type="button" data-clipboard-select>' + uiText('重新选择全部') + '</button>\n          <button class="panel-action is-primary favorites-backup-primary" type="button" data-clipboard-close>' + uiText('关闭') + '</button>\n        </div>\n      </footer>\n    </section>');
  document.body.appendChild(mask);

  const close = () => closeMask(mask);
  mask.querySelectorAll('[data-clipboard-close]').forEach(button => {
    button.addEventListener('click', close);
  });
  mask.querySelector('[data-clipboard-select]')?.addEventListener('click', () => {
    selectFallbackText(mask.querySelector('.clipboard-fallback-text'));
  });
  bindBackdropDismiss(mask, () => close());
  mask.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    trapFocus(event, mask);
  });
  return mask;
}

export function showClipboardFallback(text, { trigger, historyMode = 'push' } = {}) {
  const mask = ensureClipboardFallback();
  if (!mask) return false;
  revealWhenStylesReady(mask, isFavoritesBackupStylesReady, loadFavoritesBackupStyles);
  const area = mask.querySelector('.clipboard-fallback-text');
  area.value = String(text ?? '');
  const alreadyOpen = isMaskOpen(mask);
  if (!alreadyOpen) openMask(mask, trigger, { historyMode });
  requestAnimationFrame(() => requestAnimationFrame(() => selectFallbackText(area)));
  return true;
}

export function closeClipboardFallback(options) {
  const mask = globalThis.document?.getElementById?.(MASK_ID);
  if (mask) closeMask(mask, options);
}

/* 撤销内容权限时，关闭动画期间也不能继续把原文留在 textarea / 可访问树里。 */
export function scrubClipboardFallback(options) {
  const mask = globalThis.document?.getElementById?.(MASK_ID);
  if (!mask) return false;
  const area = mask.querySelector?.('.clipboard-fallback-text');
  if (area) area.value = '';
  if (isMaskOpen(mask)) closeMask(mask, options);
  return true;
}

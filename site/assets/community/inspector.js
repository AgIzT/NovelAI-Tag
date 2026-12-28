import { t as uiText, uiMsg } from '../app/ui-language.js';
import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readImageParams } from './png-metadata.js';
import { writeClipboardText } from '../app/clipboard.js';
import { showClipboardFallback } from '../app/clipboard-fallback.js';
import { createLoader } from '../app/ui-motion.js';
import { escHtml } from './utils.js';
import { loadDialogStyles, roleName, sourceLabel } from './compose-display.js';

let mask, currentFile, currentUrl, copyValue = '', sequence = 0;
function cleanup() {
  sequence++; currentFile = null; copyValue = '';
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = '';
}
function ensureMask() {
  if (mask) return mask;
  loadDialogStyles();
  mask = document.createElement('div'); mask.id = 'communityInspector'; mask.className = 'community-action-mask'; mask.hidden = true;
  mask.setAttribute('role', 'dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','commInspectTitle');
  mask.innerHTML = ('<div class="dialog-panel community-inspector"><button type="button" class="dialog-close ui-press" aria-label="' + uiText('关闭') + '">×</button><h2 id="commInspectTitle">' + uiText('读图查参数') + '</h2>') +
    ('<button class="sub-drop ui-press" type="button"><strong>' + uiText('选择、拖入或粘贴图片') + '</strong><span>' + uiText('在本机读取 PNG、JPEG 或 WebP') + '</span></button><input type="file" accept="image/png,image/jpeg,image/webp" hidden>') +
    ('<p class="inspect-status" role="status"></p><div class="compose-inspect-result" hidden><img alt="' + uiText('所选图片') + '"><div class="inspect-body">') +
    '<div class="inspect-evidence"><b class="compose-signal"></b><span class="compose-signal" data-inspect-roles></span></div><pre class="inspect-positive"></pre>' +
    ('<details class="inspect-full"><summary>' + uiText('负面与角色词') + '</summary><div data-inspect-full></div></details>') +
    ('<div class="compose-inspect-actions" hidden><button class="ui-press" type="button" data-copy>' + uiText('复制参数') + '</button><button type="button" class="primary ui-press" data-submit>' + uiText('去投稿') + '</button></div></div></div></div>');
  document.body.appendChild(mask);
  mask.querySelector('.dialog-close').onclick = () => closeMask(mask);
  bindBackdropDismiss(mask, () => closeMask(mask));
  configureMask(mask, {onClose:cleanup});
  mask.onkeydown = event => {
    if (isGlobalShortcutBlocked(event, mask)) return;
    if (event.key === 'Escape') { event.preventDefault(); closeMask(mask); }
    else trapFocus(event, mask);
  };
  const pick = mask.querySelector('input'), drop = mask.querySelector('.sub-drop');
  drop.onclick = () => pick.click();
  pick.onchange = () => { if (pick.files.length) void inspectFile(pick.files[0]); pick.value = ''; };
  const copy = mask.querySelector('[data-copy]');
  copy.onclick = async () => {
    const mark = sequence, text = copyValue;
    const result = await writeClipboardText(text, {canWrite: () => mark === sequence});
    if (mark !== sequence) return;
    if (!result.ok) showClipboardFallback(text, {trigger:copy});
    mask.querySelector('.inspect-status').textContent = result.ok ? uiText('已复制原图参数') : uiText('请选中参数并手动复制');
  };
  mask.querySelector('[data-submit]').onclick = () => {
    if (!currentFile) return;
    const file = currentFile;
    closeMask(mask, {historyMode:'none'});
    document.dispatchEvent(new CustomEvent('community:compose', {detail:{files:[file], historyMode:'replace'}}));
  };
  return mask;
}

export async function openInspectorDialog(trigger, options = {}) {
  ensureMask();
  await loadDialogStyles();
  cleanup();
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.inspect-status').textContent = '';
  openMask(mask, trigger, options);
}

export async function inspectFile(file) {
  if (!mask || !file) return;
  cleanup();
  const mark = sequence;
  currentFile = file; currentUrl = URL.createObjectURL(file);
  mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.compose-inspect-result').hidden = true;
  mask.querySelector('.inspect-status').replaceChildren(createLoader(), uiText('正在读取…'));
  const meta = await readImageParams(file).catch(() => null);
  if (mark !== sequence) return;
  mask.querySelector('.compose-inspect-result img').src = currentUrl;
  const source = mask.querySelector('.compose-inspect-result b');
  source.textContent = sourceLabel(meta);
  source.classList.toggle('is-manual', !meta);
  const characters = meta?.characterPrompts || [];
  const roles = mask.querySelector('[data-inspect-roles]');
  roles.textContent = uiMsg('{0} 组角色词', characters.length); roles.hidden = !characters.length;
  mask.querySelector('.inspect-positive').textContent = meta?.prompt || uiText('未读到正向提示词');
  const full = mask.querySelector('.inspect-full');
  full.hidden = !(meta?.negative || characters.length); full.open = false;
  mask.querySelector('[data-inspect-full]').innerHTML =
    (meta?.negative ? ('<b>' + uiText('负面提示词') + '</b><pre>') + escHtml(meta.negative) + '</pre>' : '') +
    characters.map((char,index) => '<b>' + escHtml(roleName(char,index)) + '</b><pre>' +
      escHtml([char.prompt, char.negative && (uiText('负面 ·') + ' ') + char.negative].filter(Boolean).join('\n')) + '</pre>').join('');
  const text = [
    meta?.prompt, meta?.negative && '负面\n' + meta.negative,
    ...(meta?.characterPrompts || []).map(char => [char.label, char.prompt, char.negative && '负面 · ' + char.negative].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n\n');
  copyValue = text;
  mask.querySelector('.inspect-status').textContent = meta ? (text ? uiText('已从本地原图读取参数') : uiText('识别到工作流')) : uiText('没有读到生成参数。');
  mask.querySelector('[data-copy]').disabled = !text;
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = false;
}

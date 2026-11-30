import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readImageParams } from './png-metadata.js';
import { writeClipboardText } from '../app/clipboard.js';
import { showClipboardFallback } from '../app/clipboard-fallback.js';
import { toast } from '../app/feedback.js';
import { recordPreparedCopiedEntry } from '../app/tag-relay-store.js';
import { openRelayRail } from '../app/tag-relay-rail.js';
import { escHtml } from './utils.js';
import { loadDialogStyles, roleName, sourceLabel } from './compose-display.js';

let mask, currentFile, currentUrl, currentMeta = null, copyValue = '', positiveValue = '', relayAdded = false, sequence = 0;
function cleanup() {
  sequence++; currentFile = null; currentMeta = null; copyValue = ''; positiveValue = ''; relayAdded = false;
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = '';
}
function ensureMask() {
  if (mask) return mask;
  loadDialogStyles();
  mask = document.createElement('div'); mask.id = 'communityInspector'; mask.className = 'community-action-mask'; mask.hidden = true;
  mask.setAttribute('role', 'dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','commInspectTitle');
  mask.innerHTML = '<div class="dialog-panel community-inspector"><button type="button" class="dialog-close" aria-label="关闭">×</button><h2 id="commInspectTitle">读图查参数</h2>' +
    '<button class="sub-drop" type="button"><strong>选择、拖入或粘贴图片</strong><span>在本机读取 PNG、JPEG 或 WebP</span></button><input type="file" accept="image/png,image/jpeg,image/webp" hidden>' +
    '<p class="inspect-status" role="status"></p><div class="compose-inspect-result" hidden><img alt="所选图片"><div class="inspect-body">' +
    '<div class="inspect-evidence"><b class="compose-signal"></b><span class="compose-signal" data-inspect-roles></span></div><pre class="inspect-positive"></pre>' +
    '<details class="inspect-full"><summary>负面与角色词</summary><div data-inspect-full></div></details>' +
    '<div class="compose-inspect-actions" hidden><button type="button" class="panel-action is-sm ui-press" data-copy-positive hidden>复制正向</button><button type="button" class="panel-action is-sm ui-press" data-copy>复制参数</button><button type="button" class="panel-action is-sm ui-press" data-relay hidden>加入中转站</button><button type="button" class="panel-action is-primary is-sm ui-press" data-submit>带这张图去投稿</button></div></div></div></div>';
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
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = () => drop.classList.remove('is-over');
  pick.onchange = () => { if (pick.files.length) void inspectFile(pick.files[0]); pick.value = ''; };
  const copy = mask.querySelector('[data-copy]');
  const copyPositive = mask.querySelector('[data-copy-positive]');
  const relayBtn = mask.querySelector('[data-relay]');
  const copyToClipboard = async (text, trigger, okMessage) => {
    const mark = sequence;
    const result = await writeClipboardText(text, {canWrite: () => mark === sequence});
    if (mark !== sequence) return;
    if (!result.ok) showClipboardFallback(text, {trigger});
    mask.querySelector('.inspect-status').textContent = result.ok ? okMessage : '请选中参数并手动复制';
    if (result.ok) toast(okMessage);
  };
  copy.onclick = () => copyToClipboard(copyValue, copy, '已复制原图参数');
  copyPositive.onclick = () => copyToClipboard(positiveValue, copyPositive, '已复制正向提示词');
  relayBtn.onclick = async () => {
    if (relayAdded) {
      closeMask(mask, {historyMode:'none'});
      openRelayRail(document.getElementById('tagRelayBtn'));
      return;
    }
    if (!currentMeta) return;
    const mark = sequence;
    const snapshot = {
      title: (currentFile?.name || '').replace(/\.[^.]+$/, '') || '本地原图参数',
      prompt: currentMeta.prompt || '',
      negative: currentMeta.negative || '',
      characterPrompts: currentMeta.characterPrompts || [],
      book: '本地查参',
      path: currentMeta.model ? [currentMeta.model] : [],
      image: '',
      access: { nsfw: false, r18g: false },
      accessKnown: true,
    };
    const ok = await recordPreparedCopiedEntry(snapshot);
    if (mark !== sequence) return;
    if (ok) {
      relayAdded = true;
      relayBtn.textContent = '打开中转站';
      mask.querySelector('.inspect-status').textContent = '已加入 Tag 中转站「最近复制」';
      toast('已加入 Tag 中转站');
    }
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
  ensureMask(); cleanup();
  await loadDialogStyles();
  mask.querySelector('.sub-drop')?.classList.remove('is-over');
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.inspect-status').textContent = '';
  openMask(mask, trigger, options);
}

export async function inspectFile(file) {
  if (!mask || !file) return;
  cleanup();
  mask.querySelector('.sub-drop')?.classList.remove('is-over');
  const mark = sequence;
  currentFile = file; currentUrl = URL.createObjectURL(file);
  mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.compose-inspect-result').hidden = true;
  mask.querySelector('.inspect-status').textContent = '正在读取…';
  const meta = await readImageParams(file).catch(() => null);
  if (mark !== sequence) return;
  currentMeta = meta;
  mask.querySelector('.compose-inspect-result img').src = currentUrl;
  const source = mask.querySelector('.compose-inspect-result b');
  source.textContent = sourceLabel(meta);
  source.classList.toggle('is-manual', !meta);
  const characters = meta?.characterPrompts || [];
  const roles = mask.querySelector('[data-inspect-roles]');
  roles.textContent = characters.length + ' 组角色词'; roles.hidden = !characters.length;
  mask.querySelector('.inspect-positive').textContent = meta?.prompt || '未读到正向提示词';
  const full = mask.querySelector('.inspect-full');
  full.hidden = !(meta?.negative || characters.length); full.open = false;
  mask.querySelector('[data-inspect-full]').innerHTML =
    (meta?.negative ? '<b>负面提示词</b><pre>' + escHtml(meta.negative) + '</pre>' : '') +
    characters.map((char,index) => '<b>' + escHtml(roleName(char,index)) + '</b><pre>' +
      escHtml([char.prompt, char.negative && '负面 · ' + char.negative].filter(Boolean).join('\n')) + '</pre>').join('');
  const text = [
    meta?.prompt, meta?.negative && '负面\n' + meta.negative,
    ...(meta?.characterPrompts || []).map(char => [char.label, char.prompt, char.negative && '负面 · ' + char.negative].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n\n');
  copyValue = text;
  positiveValue = meta?.prompt || '';
  const hasExtras = Boolean(meta?.negative || characters.length);
  const copyBtn = mask.querySelector('[data-copy]');
  const copyPosBtn = mask.querySelector('[data-copy-positive]');
  const relayBtn = mask.querySelector('[data-relay]');
  copyPosBtn.hidden = !(positiveValue && hasExtras);
  copyBtn.textContent = positiveValue && hasExtras ? '复制全部' : '复制参数';
  copyBtn.disabled = !text;
  relayBtn.hidden = !text;
  relayBtn.textContent = '加入中转站';
  mask.querySelector('.inspect-status').textContent = meta ? (text ? '已从本地原图读取参数' : '识别到工作流，可在投稿时手填提示词') : '没有读到生成参数，可在投稿时手填提示词。';
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = false;
}

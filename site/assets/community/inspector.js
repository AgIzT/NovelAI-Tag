import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { readImageParams } from './png-metadata.js';
import { copyText } from './utils.js';

let mask, currentFile, currentUrl, sequence = 0;
function cleanup() {
  sequence++; currentFile = null;
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = '';
}
function ensureMask() {
  if (mask) return mask;
  mask = document.createElement('div'); mask.id = 'communityInspector'; mask.className = 'community-action-mask'; mask.hidden = true;
  mask.setAttribute('role', 'dialog'); mask.setAttribute('aria-modal','true'); mask.setAttribute('aria-labelledby','commInspectTitle');
  mask.innerHTML = '<div class="dialog-panel community-inspector"><button type="button" class="dialog-close" aria-label="关闭">×</button><h2 id="commInspectTitle">读图查参数</h2>' +
    '<button class="sub-drop" type="button"><strong>选择、拖入或粘贴图片</strong><span>在本机读取 PNG、JPEG 或 WebP</span></button><input type="file" accept="image/png,image/jpeg,image/webp" hidden>' +
    '<p class="inspect-status" role="status"></p><div class="compose-inspect-result" hidden><img alt=""><div><b></b><pre></pre></div></div>' +
    '<div class="compose-inspect-actions" hidden><button type="button" data-copy>复制参数</button><button type="button" class="primary" data-submit>带这张图去投稿</button></div></div>';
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
  mask.querySelector('[data-copy]').onclick = () => copyText(mask.querySelector('pre').textContent, {convert:false});
  mask.querySelector('[data-submit]').onclick = () => {
    if (!currentFile) return;
    const file = currentFile;
    closeMask(mask, {historyMode:'none'});
    document.dispatchEvent(new CustomEvent('community:compose', {detail:{files:[file], historyMode:'replace'}}));
  };
  return mask;
}

export function openInspectorDialog(trigger, file, options = {}) {
  ensureMask(); cleanup();
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.inspect-status').textContent = '';
  openMask(mask, trigger, options);
  if (file) void inspectFile(file);
}

export async function inspectFile(file) {
  if (!mask || !file) return;
  cleanup();
  const mark = sequence;
  currentFile = file; currentUrl = URL.createObjectURL(file);
  mask.querySelector('.compose-inspect-actions').hidden = true;
  mask.querySelector('.compose-inspect-result').hidden = true;
  mask.querySelector('.inspect-status').textContent = '正在读取…';
  const meta = await readImageParams(file).catch(() => null);
  if (mark !== sequence) return;
  mask.querySelector('.compose-inspect-result img').src = currentUrl;
  mask.querySelector('.compose-inspect-result b').textContent = [meta?.model || meta?.source || '未识别模型', file.name].filter(Boolean).join(' · ');
  const text = [
    meta?.prompt, meta?.negative && '负面\n' + meta.negative,
    ...(meta?.characterPrompts || []).map(char => [char.label, char.prompt, char.negative && '负面 · ' + char.negative].filter(Boolean).join('\n')),
  ].filter(Boolean).join('\n\n');
  mask.querySelector('pre').textContent = text;
  mask.querySelector('.inspect-status').textContent = meta ? (text ? '已从本地原图读取参数' : '识别到工作流，可在投稿时手填提示词') : '没有读到生成参数，可在投稿时手填提示词。';
  mask.querySelector('[data-copy]').disabled = !text;
  mask.querySelector('.compose-inspect-result').hidden = mask.querySelector('.compose-inspect-actions').hidden = false;
}

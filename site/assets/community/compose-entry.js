import { topInteractionLayer } from '../app/modal.js';
import { toast } from '../app/feedback.js';

let initialized = false;
let overlay = null;
let dragDepth = 0;

async function dialogs() {
  const {ensureDialogs} = await import('../app/community-actions.js');
  return ensureDialogs();
}

function report(error) {
  console.warn('共创面板加载失败', error?.name || '');
  toast('共创面板暂时无法打开，请稍后重试', '!');
}

async function openComposer(options) {
  const {submit} = await dialogs();
  submit.openSubmitDialog(options.trigger || document.activeElement, options);
}

async function openInspector(options) {
  await dialogs();
  const {openInspectorDialog} = await import('./inspector.js');
  openInspectorDialog(options.trigger || document.activeElement, options.files?.[0], {historyMode:options.historyMode});
}

function clipboardImages(data) {
  const files = [...(data?.files || [])];
  if (!files.length) {
    for (const item of data?.items || []) {
      if (item.kind === 'file') { const file = item.getAsFile(); if (file) files.push(file); }
    }
  }
  return files.filter(file => /^image\/(png|jpe?g|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name || ''));
}

function ownerOf(event) {
  if (event.defaultPrevented || document.body.classList.contains('edit-mode')) return '';
  const top = topInteractionLayer(event);
  if (top?.id === 'communityInspector') return 'inspect';
  if (top?.id === 'submitMask') return 'compose';
  if (top || event.target?.closest?.('#tagRelayRail,[contenteditable="true"],input,textarea,select')) return '';
  return 'new';
}

async function accept(files, owner) {
  if (owner === 'inspect') {
    const {inspectFile} = await import('./inspector.js');
    await inspectFile(files[0]);
  } else if (owner === 'compose') {
    const {submit} = await dialogs();
    await submit.addFiles(files);
  } else await openComposer({files});
}

function clearOverlay() {
  dragDepth = 0;
  if (overlay) overlay.hidden = true;
}

export function initCommunityComposer() {
  if (initialized || document.body.classList.contains('local-edition')) return;
  initialized = true;
  document.addEventListener('community:compose', e => { void openComposer(e.detail || {}).catch(report); });
  document.addEventListener('community:inspect', e => { void openInspector(e.detail || {}).catch(report); });
  document.addEventListener('community:mine', e => {
    void dialogs().then(({submissions}) => submissions.openMySubmissions(e.detail?.trigger || document.activeElement, {historyMode:e.detail?.historyMode})).catch(report);
  });
  window.addEventListener('paste', event => {
    if (event.target?.closest?.('input,textarea,[contenteditable="true"]') && event.clipboardData?.getData('text/plain')) return;
    const files = clipboardImages(event.clipboardData);
    if (!files.length) return;
    const owner = ownerOf(event);
    if (!owner) return;
    event.preventDefault(); void accept(files, owner).catch(report);
  });
  window.addEventListener('dragenter', event => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files') || ownerOf(event) !== 'new') return;
    dragDepth++;
    if (!overlay) {
      overlay = document.createElement('div'); overlay.className = 'community-drop-message';
      overlay.textContent = '松开图片，投稿到共创广场'; document.body.appendChild(overlay);
    }
    overlay.hidden = false;
  });
  window.addEventListener('dragover', event => {
    if (Array.from(event.dataTransfer?.types || []).includes('Files') && ownerOf(event)) event.preventDefault();
  });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) clearOverlay(); });
  window.addEventListener('dragend', clearOverlay);
  window.addEventListener('blur', clearOverlay);
  window.addEventListener('drop', event => {
    clearOverlay();
    if (event.defaultPrevented) return;
    const files = clipboardImages(event.dataTransfer), owner = files.length && ownerOf(event);
    if (!owner) return;
    event.preventDefault(); void accept(files, owner).catch(report);
  });
}

import { t as uiText, loadUiGroup } from '../app/ui-language.js';
import { isMaskOpen, topInteractionLayer } from '../app/modal.js';
import { getHistoryNavigationVersion } from '../app/browser-history.js';
import { toastLoadFailure } from '../app/page-version.js';

let initialized = false;
let overlay = null;
let dropZone = null;
let pendingFiles = null;
const imageType = /^image\/(png|jpe?g|webp)$/i;

async function dialogs() {
  const {ensureDialogs} = await import('../app/community-actions.js');
  return ensureDialogs();
}

function report(error) {
  console.warn('共创面板加载失败', error?.name || '');
  void toastLoadFailure(error, uiText('共创面板暂时无法打开，请稍后重试'));
}

async function openComposer(options) {
  const navigation = getHistoryNavigationVersion();
  const {submit} = await dialogs();
  if (navigation !== getHistoryNavigationVersion()) return;
  submit.openSubmitDialog(options.trigger || document.activeElement, options);
}

async function openInspector(options) {
  const navigation = getHistoryNavigationVersion();
  const [{openInspectorDialog}] = await Promise.all([import('./inspector.js'), loadUiGroup('tools')]);
  if (navigation !== getHistoryNavigationVersion()) return;
  await openInspectorDialog(options.trigger || document.activeElement, {historyMode:options.historyMode});
}

function clipboardImages(data) {
  const files = [...(data?.files || [])];
  if (!files.length) {
    for (const item of data?.items || []) {
      if (item.kind === 'file') { const file = item.getAsFile(); if (file) files.push(file); }
    }
  }
  return files.filter(file => imageType.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name || ''));
}

function ownerOf(event) {
  if (event.defaultPrevented || document.body.classList.contains('edit-mode')) return '';
  const inGallery = document.body.classList.contains('community-view');
  if (!inGallery && !isMaskOpen(document.getElementById('communityInspector')) && !isMaskOpen(document.getElementById('submitMask'))) return '';
  const top = topInteractionLayer(event);
  if (top?.id === 'communityInspector') return 'inspect';
  if (top?.id === 'submitMask') return 'compose';
  if (top || event.target?.closest?.('#tagRelayRail,[contenteditable="true"],input,textarea,select')) return '';
  return inGallery ? 'open-composer' : '';
}

async function accept(files, owner) {
  if (owner === 'inspect') {
    const {inspectFile} = await import('./inspector.js');
    await inspectFile(files[0]);
  } else if (owner === 'compose') {
    const navigation = getHistoryNavigationVersion();
    const {submit} = await dialogs();
    if (navigation !== getHistoryNavigationVersion() || !isMaskOpen(document.getElementById('submitMask'))) return;
    await submit.addFiles(files);
  } else if (owner === 'open-composer') {
    // 面板尚未下载完时可能又粘贴了几张。一次打开只写一层历史，按接收顺序交给同一图像队列。
    const navigation = getHistoryNavigationVersion();
    if (pendingFiles && pendingFiles.navigation === navigation) {
      pendingFiles.files.push(...files);
      return;
    }
    const batch = { navigation, files };
    pendingFiles = batch;
    try { await openComposer({ files: batch.files }); }
    finally { if (pendingFiles === batch) pendingFiles = null; }
  }
}

function clearOverlay() {
  if (overlay) overlay.hidden = true;
  dropZone?.classList.remove('is-over');
  dropZone = null;
}

function handleDrag(event) {
  const data = event.dataTransfer;
  if (!Array.from(data?.types || []).includes('Files')) return;
  const owner = ownerOf(event);
  if (!owner) {
    clearOverlay();
    return;
  }
  // 拖动中浏览器有时只公布 Files 或空 MIME，松手后再按实际文件名核对。
  const items = Array.from(data.items || []).filter(item => item.kind === 'file');
  const onPicker = owner === 'compose' && event.target?.closest?.('#subDrop');
  if (!onPicker && items.length && !items.some(item => !item.type || item.type === 'application/octet-stream' || imageType.test(item.type))) {
    clearOverlay();
    return;
  }
  if (event.type === 'dragover') event.preventDefault();
  if (owner !== 'open-composer') {
    const zone = document.querySelector(owner === 'inspect' ? '#communityInspector .sub-drop' : '#subDrop');
    if (zone && !zone.disabled) {
      if (dropZone !== zone) { clearOverlay(); dropZone = zone; zone.classList.add('is-over'); }
    } else clearOverlay();
    return;
  }
  if (dropZone) clearOverlay();
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'community-drop-message';
    overlay.textContent = uiText('松开投稿到社区绘集');
    document.body.appendChild(overlay);
  }
  overlay.hidden = false;
}

export function initCommunityComposer() {
  if (initialized || document.body.classList.contains('local-edition')) return;
  initialized = true;
  document.addEventListener('community:compose', e => { void openComposer(e.detail || {}).catch(report); });
  document.addEventListener('community:inspect', e => { void openInspector(e.detail || {}).catch(report); });
  window.addEventListener('paste', event => {
    if (event.target?.closest?.('input,textarea,[contenteditable="true"]') && event.clipboardData?.getData('text/plain')) return;
    const files = clipboardImages(event.clipboardData);
    if (!files.length) return;
    const owner = ownerOf(event);
    if (!owner) return;
    event.preventDefault(); void accept(files, owner).catch(report);
  });
  window.addEventListener('dragenter', handleDrag);
  window.addEventListener('dragover', handleDrag);
  window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) clearOverlay();
  });
  window.addEventListener('dragend', clearOverlay);
  window.addEventListener('blur', clearOverlay);
  window.addEventListener('drop', event => {
    clearOverlay();
    const owner = ownerOf(event);
    if (!owner) return;
    const onPicker = owner === 'compose' && event.target?.closest?.('#subDrop');
    const files = onPicker ? Array.from(event.dataTransfer?.files || []) : clipboardImages(event.dataTransfer);
    if (!files.length) return;
    event.preventDefault(); void accept(files, owner).catch(report);
  });
}

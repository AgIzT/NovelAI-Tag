// 投稿图片。公开图直接用地址；受保护的图（NSFW、待审）只能带管理口令从 /api/admin/community/asset 取字节，
// 转成 blob 地址显示。页面整块重渲染很频繁，blob 地址按 key 缓存，退出时统一释放。

import { esc } from './ui.js';
import { fetchAsset } from './api.js';

const urls = new Map();

export function protectedKey(url) {
  const match = /^\/r2\/(community\/protected-img\/[\da-f-]{8,40}\/[^/?#]+)$/i.exec(url || '');
  if (!match) return '';
  try {
    const key = decodeURIComponent(match[1]);
    return /\\/.test(key) ? '' : key;
  } catch {
    return '';
  }
}

function imgTag(url, eager) {
  const key = protectedKey(url);
  if (key) return `<img data-protected-image="${esc(key)}" alt="">`;
  return url ? `<img src="${esc(url)}" alt=""${eager ? '' : ' loading="lazy"'}>` : '';
}

// 图片框：按原图比例占位，右下角标尺寸（原型的 .ph）。
export function ph(image, { extra = '', eager = false } = {}) {
  if (!image) return `<span class="ph empty ${extra}" style="aspect-ratio:3/4"></span>`;
  const w = image.width || 832;
  const h = image.height || 1216;
  return `<span class="ph ${extra}" style="aspect-ratio:${w}/${h}" data-size="${w}×${h}">${imgTag(image.file, eager)}</span>`;
}

function load(key) {
  if (!urls.has(key)) {
    urls.set(key, fetchAsset(key).then(blob => URL.createObjectURL(blob)).catch(error => {
      urls.delete(key);
      throw error;
    }));
  }
  return urls.get(key);
}

// 每次渲染后调一次，给受保护的图填上 blob 地址。
export function hydrateImages(root = document) {
  for (const img of root.querySelectorAll('img[data-protected-image]:not([src])')) {
    load(img.dataset.protectedImage).then(url => { img.src = url; }).catch(() => { img.title = '图片加载失败，刷新页面后重试'; });
  }
}

export function clearMedia() {
  for (const promise of urls.values()) promise.then(url => URL.revokeObjectURL(url)).catch(() => {});
  urls.clear();
}

// 原图：公开的新标签页打开；受保护的在对话框里看。
export async function openOriginal(image, title) {
  const url = image?.original || image?.file || '';
  const key = protectedKey(url);
  if (!key) {
    if (url) window.open(url, '_blank', 'noopener');
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'viewer';
  dialog.innerHTML = `<div class="dlg-head"><h2>${esc(title || '原图')}</h2><button class="btn sm ghost" type="button" data-close>关闭</button></div>
    <div class="viewer-body"><p class="muted" role="status">正在加载原图…</p></div>`;
  document.body.append(dialog);
  let objectUrl = '';
  const controller = new AbortController();
  dialog.addEventListener('close', () => {
    controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    dialog.remove();
  });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.showModal();
  try {
    objectUrl = URL.createObjectURL(await fetchAsset(key, controller.signal));
    const body = dialog.querySelector('.viewer-body');
    body.innerHTML = '';
    const img = new Image();
    img.alt = title || '原图';
    img.src = objectUrl;
    body.append(img);
  } catch {
    if (!controller.signal.aborted) dialog.querySelector('[role=status]').textContent = '原图加载失败，关闭后重试';
  }
}

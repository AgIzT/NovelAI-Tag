import { escAttr } from './state.js';
import { fetchCommunityAsset, token } from './api.js';

const images = new Map();
let originalPreview;
let handleError;

function protectedKey(url) {
  const match = /^\/r2\/community\/protected-img\/([\da-f-]{8,40})\/([^/?#]+)$/i.exec(url || '');
  if (!match) return '';
  try {
    const filename = decodeURIComponent(match[2]);
    if (!filename || /[/\\]/.test(filename)) return '';
    return `community/protected-img/${match[1]}/${filename}`;
  } catch {
    return '';
  }
}

export function reviewImageSource(url) {
  const key = protectedKey(url);
  return key ? `data-protected-image="${escAttr(key)}"` : `src="${escAttr(url)}"`;
}

export function bindReviewMedia(onError) {
  handleError = onError;
  document.addEventListener('click', event => {
    const link = event.target.closest?.('[data-cover-preview]');
    const key = protectedKey(link?.getAttribute('href'));
    if (!key) return;
    event.preventDefault();
    openOriginal(key, link.querySelector('img')?.alt || '投稿图片');
  });
  window.addEventListener('pagehide', resetReviewMedia);
  window.addEventListener('pageshow', event => {
    if (event.persisted && token()) loadProtectedImages(document);
  });
}

export function loadProtectedImages(root) {
  root.querySelectorAll('img[data-protected-image]').forEach(loadImage);
}

export function clearProtectedImages(root) {
  root.querySelectorAll('img[data-protected-image]').forEach(releaseImage);
}

export function resetReviewMedia() {
  clearProtectedImages(document);
  closeOriginal();
}

export function setReviewImage(image, url) {
  releaseImage(image);
  delete image.dataset.protectedImage;
  const key = protectedKey(url);
  if (key) {
    image.removeAttribute('src');
    image.dataset.protectedImage = key;
    loadImage(image);
  } else {
    image.src = url;
  }
}

async function loadImage(image) {
  if (images.has(image)) return;
  const controller = new AbortController();
  const entry = { controller, url: '' };
  images.set(image, entry);
  try {
    const blob = await fetchCommunityAsset(image.dataset.protectedImage, controller.signal);
    if (controller.signal.aborted) return;
    if (!image.isConnected) {
      releaseImage(image);
      return;
    }
    entry.url = URL.createObjectURL(blob);
    image.removeAttribute('title');
    image.src = entry.url;
  } catch (error) {
    if (controller.signal.aborted) return;
    releaseImage(image);
    if (error.unauthorized) handleError?.(error);
    else image.title = '图片加载失败，刷新后重试';
  }
}

function releaseImage(image) {
  const entry = images.get(image);
  if (!entry) return;
  images.delete(image);
  entry.controller.abort();
  if (entry.url) {
    image.removeAttribute('src');
    URL.revokeObjectURL(entry.url);
  }
}

async function openOriginal(key, alt) {
  closeOriginal();
  const dialog = document.createElement('dialog');
  dialog.className = 'review-topic review-image-preview';
  dialog.setAttribute('aria-label', '查看投稿图片');
  dialog.innerHTML = `<form method="dialog"><button class="soft-btn" type="submit">关闭</button></form>
    <p role="status">正在加载图片…</p><img hidden>`;
  const image = dialog.querySelector('img');
  const status = dialog.querySelector('[role=status]');
  image.alt = alt;
  const controller = new AbortController();
  const preview = { dialog, controller, url: '' };
  originalPreview = preview;
  dialog.addEventListener('close', () => {
    if (originalPreview === preview) closeOriginal();
  });
  document.body.append(dialog);
  dialog.showModal();
  try {
    const blob = await fetchCommunityAsset(key, controller.signal);
    if (controller.signal.aborted) return;
    preview.url = URL.createObjectURL(blob);
    image.src = preview.url;
    await image.decode();
    if (controller.signal.aborted) return;
    image.hidden = false;
    status.hidden = true;
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error.unauthorized) handleError?.(error);
    else status.textContent = '图片加载失败，关闭后可重试';
  }
}

function closeOriginal() {
  if (!originalPreview) return;
  const { dialog, controller, url } = originalPreview;
  originalPreview = null;
  controller.abort();
  if (url) URL.revokeObjectURL(url);
  if (dialog.open) dialog.close();
  dialog.remove();
}

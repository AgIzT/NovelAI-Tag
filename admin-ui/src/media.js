// 投稿图片。公开图直接用地址；受保护的图（NSFW、待审）只能带管理口令从 /api/admin/community/asset 取字节，
// 转成 blob 地址显示。blob 地址按 key 缓存，退出时统一释放。

import { ref, shallowRef, watch } from 'vue';
import { fetchAsset } from './api.js';

const urls = new Map();

// 与绘集的原图标记一致。后台也能打开普通上传图，文件地址和手填模型都不能用来判定。
export const hasOriginalParams = image => image?.params?.verified === true && !image.params.tampered;
export const imageFileLabel = image => hasOriginalParams(image) ? '原图' : '上传图';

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

function load(key) {
  if (!urls.has(key)) {
    const request = fetchAsset(key).then(blob => URL.createObjectURL(blob)).catch(error => {
      if (urls.get(key) === request) urls.delete(key);
      throw error;
    });
    urls.set(key, request);
  }
  return urls.get(key);
}

export function clearMedia() {
  original.value = null;
  for (const promise of urls.values()) promise.then(url => URL.revokeObjectURL(url)).catch(() => {});
  urls.clear();
}

// 原图：公开的新标签页打开；受保护的在对话框里看。
export const original = shallowRef(null);
export function openOriginal(image, title) {
  const url = image?.original || image?.file;
  if (!url) return;
  const key = protectedKey(url);
  if (!key) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  original.value = { key, title: title || '原图' };
}

// 组件复用时清掉上一张图。缓存共享同一个请求，离开页面的组件不再接收其结果。
export function useImage(url) {
  const src = ref('');
  const failed = ref(false);
  watch(url, async (value, _, cleanup) => {
    const key = protectedKey(value);
    failed.value = false;
    src.value = key ? '' : value || '';
    if (!key) return;
    let active = true;
    cleanup(() => { active = false; });
    try {
      const blobUrl = await load(key);
      if (active) src.value = blobUrl;
    } catch {
      if (active) failed.value = true;
    }
  }, { immediate: true });
  return { src, failed };
}

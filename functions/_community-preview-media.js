import { imageUrl, normalizeImageFile } from './_lib.js';

const MANIFEST = 'community/preview-webp-q80.json';
const JPEG_KEY = /^community\/(?:img|protected-img)\/[0-9a-f-]{8,40}\/[1-9]\d*\.jpg$/i;
const WEBP_SUFFIX = '.preview-q80.webp';

export function communityPreviewJpegKey(key) {
  if (!key.endsWith(WEBP_SUFFIX)) return '';
  const jpeg = key.slice(0, -WEBP_SUFFIX.length) + '.jpg';
  return JPEG_KEY.test(jpeg) ? jpeg : '';
}

export async function communityPreviewUrls(env) {
  const urls = new Map();
  try {
    const object = await env.STRINGS_BUCKET?.get(MANIFEST);
    if (!object) return urls;
    if (object.size > 64 * 1024) {
      await object.body?.cancel?.();
      return urls;
    }
    const manifest = await object.json();
    if (manifest?.version !== 1 || !Array.isArray(manifest.jpegKeys)) return urls;
    for (const key of manifest.jpegKeys) {
      if (typeof key !== 'string' || !JPEG_KEY.test(key)) continue;
      urls.set(imageUrl(env, key), imageUrl(env, key.slice(0, -4) + WEBP_SUFFIX));
    }
  } catch {
    // The catalogue already contains working JPEG URLs.
  }
  return urls;
}

export function preferCommunityPreviews(entries, urls) {
  if (!urls.size) return entries;
  return entries.map(entry => {
    if (!Array.isArray(entry.images)) return entry;
    const images = entry.images.map(image => {
      const source = normalizeImageFile(typeof image === 'string' ? image : image?.file);
      const file = urls.get(source);
      if (!file) return image;
      if (typeof image === 'string') return file;
      if (normalizeImageFile(image.original) === source) return { ...image, file, original: '' };
      return { ...image, file };
    });
    return { ...entry, images };
  });
}

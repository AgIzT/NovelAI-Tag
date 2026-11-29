import { communityEntryId } from '../site/assets/community/constants.js';
import { normalizeImageFile } from './_lib.js';

const PUBLIC_CATALOG = 'https://novelai.quicktagcloud.com/api/community';
const MAX_CATALOG_BYTES = 16 * 1024 * 1024;

export function usesProductionCatalog(env) {
  return env?.COMMUNITY_PREVIEW_CATALOG === 'production-public';
}

function productionMedia(file) {
  const path = normalizeImageFile(file);
  if (!path.startsWith('/')) return path;
  try { return new URL(path, PUBLIC_CATALOG).href; } catch { return ''; }
}

async function readCatalogJson(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parts = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_CATALOG_BYTES) {
        await reader.cancel();
        throw new Error('public catalog too large');
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return JSON.parse(parts.join(''));
  } finally {
    reader.releaseLock();
  }
}

// 只请求已经面向所有访客的列表。没有生产 binding，也不继承访客的请求头、查询或身份。
export async function readProductionCatalog() {
  const response = await fetch(PUBLIC_CATALOG, {
    method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(6000),
    headers: { accept: 'application/json', 'user-agent': 'NovelAI-Tag-Preview/1.0' },
  });
  if (!response.ok || !response.body) throw new Error(`public catalog HTTP ${response.status}`);
  const catalog = await readCatalogJson(response.body);
  if (!Array.isArray(catalog?.entries)) throw new Error('invalid public catalog');
  const entries = catalog.entries.filter(isPublished).map(entry => ({
    ...entry,
    catalogSource: 'production-public',
    images: (Array.isArray(entry.images) ? entry.images : []).map(image => typeof image === 'string'
      ? { file: productionMedia(image) }
      : { ...image, file: productionMedia(image?.file), ...(image?.original && { original: productionMedia(image.original) }) }),
  }));
  return { entries, revision: catalog.revision || catalog.generatedAt || '' };
}

function isPublished(entry) {
  return communityEntryId(entry?.id) && (!entry.status || entry.status === 'approved') && !entry.withdrawnAt;
}

export function mergePreviewEntries(local, published) {
  const entries = new Map();
  for (const entry of [...local, ...published]) {
    const id = communityEntryId(entry?.id);
    if (isPublished(entry) && !entries.has(id)) entries.set(id, entry);
  }
  return [...entries.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function findProductionEntry(env, id) {
  if (!usesProductionCatalog(env)) return null;
  const { entries } = await readProductionCatalog();
  return entries.find(entry => communityEntryId(entry.id) === id) || null;
}

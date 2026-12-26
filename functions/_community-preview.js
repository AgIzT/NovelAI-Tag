import { communityEntryId } from '../site/assets/community/constants.js';
import { communityMediaUrl } from '../site/assets/app/community-codex.js';
import { normCategory, normalizeImageFile, normTags, readCommunityRecord } from './_lib.js';

const PUBLIC_CATALOG = 'https://novelai.quicktagcloud.com/api/community';
const MAX_CATALOG_BYTES = 16 * 1024 * 1024;
const PREVIEW_FEATURES = 'community/settings/preview-featured.json';

export function usesProductionCatalog(env) {
  return env?.COMMUNITY_PREVIEW_CATALOG === 'production-public';
}

function productionMedia(file) {
  const raw = String(file ?? '').trim();
  // 旧稿的单个文件名（如 cover.jpg）属于 images/strings，不能当作域名。
  return communityMediaUrl(raw.includes('/') ? normalizeImageFile(raw) : raw, PUBLIC_CATALOG);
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

function productionAvatar(avatar) {
  if (!avatar || typeof avatar !== 'object') return undefined;
  if (avatar.kind === 'preset') return avatar;
  if (avatar.kind === 'image' && typeof avatar.src === 'string' && avatar.src) {
    try {
      const url = new URL(avatar.src, PUBLIC_CATALOG);
      if (url.protocol === 'https:') return { kind: 'image', src: url.href };
    } catch {}
  }
  return undefined;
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
  const entries = catalog.entries.filter(isPublished).map(entry => {
    const authorAvatar = productionAvatar(entry.authorAvatar);
    return {
      ...entry,
      ...(authorAvatar ? { authorAvatar } : {}),
      catalogSource: 'production-public',
      images: (Array.isArray(entry.images) ? entry.images : []).map(image => typeof image === 'string'
        ? { file: productionMedia(image) }
        : { ...image, file: productionMedia(image?.file), ...(image?.original && { original: productionMedia(image.original) }) }),
    };
  });
  return { entries, entryAliases: catalog.entryAliases, revision: catalog.revision || catalog.generatedAt || '' };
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

// 每项只存 ID 与精选时间。0 明确取消正式精选，没有覆盖时始终继承最新正式状态。
async function readPreviewFeatures(bucket) {
  const object = await bucket.get(PREVIEW_FEATURES);
  if (!object) return { times: new Map(), revision: '' };
  const data = await object.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.values(data).some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('预览精选名单无法读取');
  }
  return { times: new Map(Object.entries(data)), revision: object.etag };
}

function withPreviewFeature(entry, times) {
  const time = times.get(communityEntryId(entry.id));
  return time === undefined ? entry : { ...entry, featured: time > 0, featuredAt: time };
}

export async function readFeaturedProductionCatalog(env) {
  if (!env.STRINGS_BUCKET) return readProductionCatalog();
  const [catalog, features] = await Promise.all([
    readProductionCatalog(), readPreviewFeatures(env.STRINGS_BUCKET).catch(() => null),
  ]);
  if (!features) {
    return { ...catalog, entries: catalog.entries.map(entry => ({ ...entry, featured: false, featuredAt: 0 })),
      dataNotice: '预览精选名单暂时无法加载。' };
  }
  return { ...catalog, entries: catalog.entries.map(entry => withPreviewFeature(entry, features.times)),
    revision: JSON.stringify([catalog.revision, features.revision]) };
}

export function previewAdminEntry(entry) {
  return { ...entry, id: communityEntryId(entry.id), status: 'approved', featured: entry.featured === true,
    category: normCategory(entry.category), tags: Array.isArray(entry.tags) ? entry.tags : normTags(entry.tags),
    nsfw: Boolean(entry.nsfw || ['restricted', 'r18', 'nsfw', 'r18g'].includes(String(entry.rating || entry.level || '').toLowerCase())
      || entry.images.some(image => image?.label === 'nsfw')) };
}

export async function updatePreviewFeature(env, body) {
  const id = communityEntryId(body?.id);
  const featured = body?.featured;
  if (!id || typeof featured !== 'boolean') {
    throw Object.assign(new Error('请选择作品并指定精选状态'), { status: 400 });
  }
  const [entry, local] = await Promise.all([findProductionEntry(env, id), readCommunityRecord(env, 'approved', id)]);
  if (!entry) throw Object.assign(new Error('正式站已无这条公开作品，请刷新'), { status: 404 });
  if (local) throw Object.assign(new Error('同编号的预览投稿已发布，请在投稿详情编辑精选'), { status: 409 });
  const inherit = (entry.featured === true) === featured;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { times, revision } = await readPreviewFeatures(env.STRINGS_BUCKET);
    const previous = times.get(id);
    const next = inherit ? undefined : (featured ? previous || Date.now() : 0);
    if (previous === next) return previewAdminEntry(withPreviewFeature(entry, times));
    if (inherit) times.delete(id);
    else times.set(id, next);
    const saved = await env.STRINGS_BUCKET.put(PREVIEW_FEATURES, JSON.stringify(Object.fromEntries(times)), {
      onlyIf: revision ? { etagMatches: revision } : new Headers({ 'if-none-match': '*' }),
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    if (saved) return previewAdminEntry(withPreviewFeature(entry, times));
  }
  throw Object.assign(new Error('预览精选名单正在更新，请重试'), { status: 409 });
}

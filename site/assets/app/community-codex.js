import { COMMUNITY_CATEGORIES, DEFAULT_COMMUNITY_CATEGORY, CATEGORY_ALIASES, STRINGS_R2_BASE, communityEntryId } from '../community/constants.js';
import { normalizePublicAvatar } from './account-profile.js';

export const COMMUNITY_CODEX_ID = 'community';
export const COMMUNITY_REFRESH_MS = 30_000;
export const COMMUNITY_META_POLL_MS = 60_000;
export const COMMUNITY_FULL_REFRESH_MS = 300_000;
export const COMMUNITY_VISIBLE_COOLDOWN_MS = 30_000;

export function communityAuthorKey(entry) {
  const uid = Number(entry?.authorUid);
  if (Number.isInteger(uid) && uid > 0) return 'uid:' + uid;
  const name = String(entry?.author || '').trim();
  return name ? 'legacy:' + name : '';
}
export const COMMUNITY_META = Object.freeze({
  id: COMMUNITY_CODEX_ID, type: 'pack', title: '社区绘集', selectorTitle: '社区绘集',
  author: '社区共创', version: '', hasOriginal: true, nsfw: false,
  entryCount: 0, imagedCount: 0, dataSource: 'community',
});

// 这是在线书，不生成 community.json，也不把审核状态冻结进 R2 data release。
export function withCommunityCodex(codexes, { localEdition = false } = {}) {
  const books = Array.isArray(codexes) ? codexes : [];
  if (localEdition) return books.filter(book => book.id !== COMMUNITY_CODEX_ID);
  const existing = books.find(book => book.id === COMMUNITY_CODEX_ID);
  const meta = { ...existing, ...COMMUNITY_META };
  return existing ? books.map(book => book === existing ? meta : book) : [...books, meta];
}

function categoryFor(value) {
  const raw = String((Array.isArray(value) ? value[0] : value) || '').split('/')[0].trim();
  return COMMUNITY_CATEGORIES.includes(raw) ? raw
    : CATEGORY_ALIASES.get(raw.toLowerCase().replace(/\s+/g, '')) || DEFAULT_COMMUNITY_CATEGORY;
}

export function communityMediaUrl(file, baseURI = globalThis.document?.baseURI || 'http://localhost/') {
  const raw = String(file || '').trim();
  if (!raw) return '';
  // API 的新投稿提供完整 URL，早期人工条目仍是 images/strings 下的文件名。
  if (/^(https?:)?\/\//i.test(raw) || raw.startsWith('/')) {
    try {
      const url = new URL(raw, baseURI);
      return /^https?:$/.test(url.protocol) ? url.href : '';
    } catch { return ''; }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.split('/').includes('..')) return '';
  const base = new URL(baseURI);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.protocol === 'file:';
  const path = `images/strings/${raw.split('/').map(encodeURIComponent).join('/')}`;
  return new URL(path, local ? base : `${STRINGS_R2_BASE}/`).href;
}

// 投稿顶层是首图及历史稿的缺省值。审核换封面不会改变图片序号或这份缺省值。
export function communityImagePrompts(defaults, image) {
  return {
    tags: image?.rawTag ?? defaults.tags,
    negative: image?.negative ?? defaults.negative,
    characterPrompts: image?.characterPrompts ?? defaults.characterPrompts,
  };
}

// 后台把几篇合成套图后，被并掉的旧 ID → 套图 ID（functions/_lib.js mergeAliases）。只收指向本次列表里的条目、
// 自己不在列表里的；链式映射由 resolveAtlasEntryId 拒绝。
function communityAliases(value, ids) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [from, to] of Object.entries(value)) {
    const source = communityEntryId(from);
    const target = communityEntryId(to);
    if (source && target && source === from && target === to && source !== target && !ids.has(source) && ids.has(target)) {
      out[source] = target;
    }
  }
  return Object.keys(out).length ? out : null;
}

export function adaptCommunityCodex(raw, { baseURI } = {}) {
  const features = { likes: raw?.features?.likes === true, nsfwZone: raw?.features?.nsfwZone === true };
  const ids = new Set();
  const entries = (Array.isArray(raw?.entries) ? raw.entries : []).flatMap(source => {
    const id = communityEntryId(source?.id);
    if (!id || ids.has(id) || (source.status && source.status !== 'approved')) return [];
    ids.add(id);
    const images = [];
    let coverIndex = 0;
    (Array.isArray(source.images) ? source.images : []).forEach((value, index) => {
      const item = typeof value === 'string' ? { file: value } : value;
      const path = communityMediaUrl(item?.file, baseURI);
      if (!path) return;
      const original = communityMediaUrl(item?.original, baseURI);
      const hasOriginal = Boolean(original && original !== path);
      if (index === Number(source.coverIndex)) coverIndex = images.length;
      images.push({ path, original: original || path, _hasOriginal: hasOriginal,
        width: item.width, height: item.height, model: item.model || '', params: hasOriginal ? item.params || null : null,
        ...(typeof item.rawTag === 'string' ? { rawTag: item.rawTag } : {}),
        ...(typeof item.negative === 'string' ? { negative: item.negative } : {}),
        ...(Array.isArray(item.characterPrompts) ? { characterPrompts: item.characterPrompts } : {}),
      });
    });
    const cover = images[coverIndex];
    const rating = String(source.rating || source.level || '').toLowerCase();
    const nsfw = Boolean(source.nsfw) || source.images?.some(item => item?.label === 'nsfw');
    const authorUid = Number.isInteger(source.authorUid) && source.authorUid > 0 ? source.authorUid : null;
    const rawAvatar = authorUid ? normalizePublicAvatar(source.authorAvatar) : null;
    const authorAvatar = rawAvatar?.kind === 'image'
      ? (() => {
        const src = communityMediaUrl(rawAvatar.src, baseURI);
        return src ? { kind: 'image', src } : null;
      })()
      : rawAvatar;
    return [{
      id, communityId: id, title: String(source.title || '随手分享'),
      path: [categoryFor(source.category)], tags: String(source.prompt || ''),
      negative: String(source.negative || ''), note: String(source.comment || ''),
      author: String(source.submitter || ''), authorUid, authorAvatar, authorUrl: String(source.authorUrl || ''),
      characterPrompts: Array.isArray(source.characterPrompts) ? source.characterPrompts : [],
      perImagePrompts: source.perImagePrompts === true, model: String(source.model || cover?.model || ''),
      featured: source.featured === true, featuredAt: Number(source.featuredAt) || 0, refEntry: source.refEntry || null,
      ...(source.catalogSource === 'production-public' && { catalogSource: source.catalogSource }),
      firstPublishedAt: Number(source.firstPublishedAt) || 0,
      rating: rating === 'r18g' ? 'r18g' : (nsfw || ['r18', 'nsfw', 'restricted'].includes(rating) ? 'nsfw' : 'safe'),
      nsfw: Boolean(nsfw), communityTags: Array.isArray(source.tags) ? source.tags.map(String) : [],
      createdAt: source.createdAt || 0, images, coverIndex,
      image: cover?.path || '', original: cover?._hasOriginal ? cover.original : '',
      imageWidth: cover?.width, imageHeight: cover?.height,
      communityFeatures: features, likeCount: Math.max(0, Math.floor(Number(source.likeCount) || 0)), liked: Boolean(source.liked),
    }];
  });
  const entryAliases = communityAliases(raw?.entryAliases, ids);
  return {
    ...COMMUNITY_META, entries, entryCount: entries.length,
    ...(entryAliases && { entryAliases }),
    imagedCount: entries.filter(entry => entry.images.length).length,
    dataStatus: '实时投稿', communityRevision: String(raw?.revision || ''),
    communityMetaStamp: String(raw?.metaStamp || ''),
    dataNotice: String(raw?.dataNotice || ''),
    communityStamp: JSON.stringify([entries, features.likes, raw?.topic || null, raw?.dataNotice || '']),
    communityContentStamp: JSON.stringify([
      entries.map(({ likeCount, liked, ...rest }) => rest),
      features.likes,
      raw?.topic || null,
      raw?.dataNotice || '',
      entryAliases || null,
    ]),
    communityFeatures: features, topic: raw?.topic || null,
  };
}

export function createCommunitySource({ fetcher = (...args) => fetch(...args), now = Date.now } = {}) {
  let cached = null;
  let loadedAt = 0;
  let pending = null;
  let metaNsfwZone = null;
  let metaLoadedAt = 0;
  let metaPending = null;
  const pendingLikes = new Map();
  let likesDuringLoad = null;

  function apiUrl(query = '') {
    return new URL('api/community' + query, globalThis.document?.baseURI || 'http://localhost/').href;
  }

  async function fetchMeta() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetcher(apiUrl('?view=meta'),
        { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (!response.ok) throw new Error(`社区状态检查失败 (${response.status})`);
      const raw = await response.json();
      if (raw?.available !== true) throw new Error('社区状态暂不可用');
      const nsfwZone = raw.nsfwZone === true;
      metaNsfwZone = nsfwZone;
      metaLoadedAt = now();
      return {
        metaStamp: String(raw.metaStamp || ''),
        revision: String(raw.revision || ''),
        nsfwZone,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  function loadMeta(force = false) {
    if (!metaPending && !force && metaNsfwZone !== null && now() - metaLoadedAt < COMMUNITY_REFRESH_MS) {
      return Promise.resolve({
        metaStamp: cached?.communityMetaStamp || '',
        revision: cached?.communityRevision || '',
        nsfwZone: metaNsfwZone,
      });
    }
    metaPending ??= fetchMeta().finally(() => { metaPending = null; });
    return metaPending;
  }

  async function fetchSnapshot() {
    likesDuringLoad = new Map(pendingLikes);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetcher(apiUrl(),
        { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (!response.ok) throw new Error(`社区绘集加载失败 (${response.status})`);
      let raw = await response.json();
      if (!Array.isArray(raw?.entries)) throw new Error('社区绘集数据格式无效');
      // 列表按读取时的喜欢状态返回，保留同一请求期间本机更新的结果。
      if (raw.features?.likes === true && likesDuringLoad.size) {
        const entries = raw.entries.map(entry => {
          const update = likesDuringLoad.get(communityEntryId(entry?.id));
          return update ? { ...entry, ...update } : entry;
        });
        raw = { ...raw, entries };
      }
      cached = adaptCommunityCodex(raw);
      loadedAt = now();
      metaNsfwZone = cached.communityFeatures?.nsfwZone === true;
      metaLoadedAt = loadedAt;
      return cached;
    } catch (error) {
      cached = null;
      throw error; // 下架后不能由 strings.json、旧 release 或示例数据补回。
    } finally {
      clearTimeout(timeout);
    }
  }

  function loadSnapshot(force) {
    if (!pending && !force && cached && now() - loadedAt < COMMUNITY_REFRESH_MS) return Promise.resolve(cached);
    pending ??= fetchSnapshot().finally(() => {
      likesDuringLoad = null;
      pending = null;
    });
    return pending;
  }

  function withAbort(shared, signal) {
    if (!signal) return shared;
    // 搜索超时只取消自己的等待；同一网络请求仍可完成另一位消费者的换书。
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      shared.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  return {
    peek: () => cached,
    peekNsfwZone: () => (cached ? cached.communityFeatures?.nsfwZone === true : metaNsfwZone === true),
    async readMeta({ force = false, signal } = {}) {
      signal?.throwIfAborted();
      if (!force && cached && now() - loadedAt < COMMUNITY_FULL_REFRESH_MS) {
        return {
          metaStamp: cached.communityMetaStamp || '',
          revision: cached.communityRevision || '',
          nsfwZone: cached.communityFeatures?.nsfwZone === true,
        };
      }
      return withAbort(loadMeta(force), signal);
    },
    trackLikeUpdate(entry, isPending) {
      const { communityId, liked, likeCount } = entry;
      const update = { liked, likeCount };
      if (isPending) pendingLikes.set(communityId, update);
      else pendingLikes.delete(communityId);
      likesDuringLoad?.set(communityId, update);
    },
    async load({ force = false, signal, afterCurrent = false, checkMeta = false } = {}) {
      signal?.throwIfAborted();
      const reload = () => {
        signal?.throwIfAborted();
        return loadSnapshot(true);
      };
      if (checkMeta && !force && !afterCurrent && !pending && cached && cached.communityMetaStamp
        && now() - loadedAt < COMMUNITY_FULL_REFRESH_MS) {
        const verified = (async () => {
          try {
            const meta = await loadMeta(true);
            if (meta.metaStamp && cached && meta.metaStamp === cached.communityMetaStamp) {
              return cached;
            }
          } catch { /* 状态探测失败时回退全量读取，由其按 fail-closed 清理旧快照。 */ }
          return loadSnapshot(true);
        })();
        return withAbort(verified, signal);
      }
      // 换书和搜索也会发起读取，写入后的刷新最多只共用写入后发出的请求。
      const shared = afterCurrent && pending ? pending.then(reload, reload) : loadSnapshot(force || afterCurrent);
      return withAbort(shared, signal);
    },
  };
}

export const communitySource = createCommunitySource();

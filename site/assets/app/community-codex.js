import { t as uiText, uiMsg } from './ui-language.js';
import { DEFAULT_COMMUNITY_CATEGORY, STRINGS_R2_BASE, communityEntryId, normalizeCommunityCategory } from '../community/constants.js';
import { normalizePublicAvatar } from './account-profile.js';
import { relationsFor } from '../community/return-relations.js';

// 灯箱从这里取：本地版不带 community/，用打包脚本里的占位模块。
export { isLocalModel } from '../community/constants.js';

export const COMMUNITY_CODEX_ID = 'community';
export const COMMUNITY_REFRESH_MS = 30_000;
export const COMMUNITY_META_POLL_MS = 60_000;
export const COMMUNITY_FULL_REFRESH_MS = 600_000;
export const COMMUNITY_VISIBLE_COOLDOWN_MS = 30_000;
export const COMMUNITY_RECENT_LIKE_TTL_MS = 300_000;
const RECENT_LIKES_STORAGE_KEY = 'community-recent-likes-v1';
const MAX_RECENT_LIKES = 64;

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
  return normalizeCommunityCategory(raw);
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
  const translations=new Map();
  const features = { likes: raw?.features?.likes === true, nsfwZone: raw?.features?.nsfwZone === true };
  const ids = new Set();
  const entries = (Array.isArray(raw?.entries) ? raw.entries : []).flatMap(source => {
    const id = communityEntryId(source?.id);
    if (!id || ids.has(id) || (source.status && source.status !== 'approved')) return [];
    ids.add(id);
    const images = [];
    let coverIndex = 0;
    // 旧记录只有整篇的模型；套图里有一张写了模型，就各看各的，没写的不借首图的。
    const sharedModel = source.images?.some?.(item => item?.model) ? '' : String(source.model || '');
    (Array.isArray(source.images) ? source.images : []).forEach((value, index) => {
      const item = typeof value === 'string' ? { file: value } : value;
      const path = communityMediaUrl(item?.file, baseURI);
      if (!path) return;
      const original = communityMediaUrl(item?.original, baseURI);
      const hasOriginal = Boolean(original && original !== path);
      if (index === Number(source.coverIndex)) coverIndex = images.length;
      images.push({ path, original: original || path, _hasOriginal: hasOriginal,
        width: item.width, height: item.height, model: item.model || sharedModel,
        ...(item.checkpoint ? { checkpoint: String(item.checkpoint) } : {}),
        ...(item.modelBy === 'author' ? { modelBy: 'author' } : {}),
        ...(item.promptEdited && { promptEdited: true }),
        params: hasOriginal ? item.params || null : null,
        ...(hasOriginal && Number(item.originalBytes) > 0 ? { originalBytes: Number(item.originalBytes) } : {}),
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
    const stats = source.workStats;
    const workStats = stats && [stats.views, stats.copies].every(n => Number.isSafeInteger(n) && n >= 0)
      ? { views: stats.views, copies: stats.copies } : null;
    if(Array.isArray(source.zh)&&source.catalogSource!=='production-public')translations.set(id,source);
    return [{
      id, communityId: id, title: String(source.title || DEFAULT_COMMUNITY_CATEGORY),
      workStats,
      path: [categoryFor(source.category)], tags: String(source.prompt || ''),
      negative: String(source.negative || ''), note: String(source.comment || ''),
      author: String(source.submitter || ''), authorUid, authorAvatar, authorUrl: String(source.authorUrl || ''),
      characterPrompts: Array.isArray(source.characterPrompts) ? source.characterPrompts : [],
      perImagePrompts: source.perImagePrompts === true, model: String(source.model || cover?.model || ''),
      featured: source.featured === true, featuredAt: Number(source.featuredAt) || 0, refEntry: source.refEntry || null,
      returnSourceIds: Array.isArray(source.returnSourceIds) ? [...new Set(source.returnSourceIds.map(communityEntryId).filter(key => key && key !== id))] : [],
      returnUpdatedAt: Number(source.returnUpdatedAt) || 0,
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
  // 两份变更签名都不序列化译文正文。译文版本变化不需要重排瀑布流。
  const book = {
    ...COMMUNITY_META, entries, entryCount: entries.length,
    ...(entryAliases && { entryAliases }),
    imagedCount: entries.filter(entry => entry.images.length).length,
    dataStatus: '实时投稿', communityRevision: String(raw?.revision || ''),
    communityMetaStamp: String(raw?.metaStamp || ''),
    dataNotice: String(raw?.dataNotice || ''),
    communityStamp: JSON.stringify([entries, features.likes, raw?.topic || null, raw?.dataNotice || '']),
    communityContentStamp: JSON.stringify([
      // 有无统计行影响卡高，单纯数字变化可就地更新。
      entries.map(({ likeCount, liked, workStats, zhRevision, ...rest }) => ({ ...rest, hasStats: Boolean(workStats) })),
      features.likes,
      raw?.topic || null,
      raw?.dataNotice || '',
      entryAliases || null,
    ]),
    communityFeatures: features, topic: raw?.topic || null,
  };
  if(translations.size)for(const entry of entries){
    const source=translations.get(entry.id);
    if(source){entry.zh=source.zh;entry.zhRevision=source.zhRevision;}
  }
  return withZhStamp(book);
}

// 不把整份中文序列化进签名。增量更新时复用当前书目和未变化的条目。
function withZhStamp(book) {
  book.communityBaseStamp ??= book.communityStamp;
  const revisions=book.entries.map(e=>e.zhRevision||0).join(',');
  book.communityZhStamp=revisions;
  book.communityStamp=book.communityBaseStamp+'\n'+revisions;
  return book;
}

function defaultSessionStorage() {
  try { return globalThis.sessionStorage || null; } catch { return null; }
}

function readRecentLikes(storage, currentNow) {
  const map = new Map();
  if (!storage || typeof storage.getItem !== 'function') return map;
  let parsed = null;
  try { parsed = JSON.parse(storage.getItem(RECENT_LIKES_STORAGE_KEY) || 'null'); } catch { return map; }
  if (!parsed || typeof parsed !== 'object') return map;
  for (const [rawId, value] of Object.entries(parsed)) {
    const id = communityEntryId(rawId);
    const at = Number(value?.at);
    const serverAt = Number.isFinite(Number(value?.serverAt)) ? Number(value.serverAt) : at;
    const likeCount = Math.max(0, Math.floor(Number(value?.likeCount) || 0));
    if (!id || !Number.isFinite(at) || currentNow < at || currentNow - at >= COMMUNITY_RECENT_LIKE_TTL_MS) continue;
    map.set(id, { liked: Boolean(value?.liked), likeCount, at, serverAt });
  }
  return map;
}

function writeRecentLikes(storage, map) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    if (!map.size) {
      if (typeof storage.removeItem === 'function') storage.removeItem(RECENT_LIKES_STORAGE_KEY);
      return;
    }
    const ordered = [...map.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, MAX_RECENT_LIKES);
    storage.setItem(RECENT_LIKES_STORAGE_KEY, JSON.stringify(Object.fromEntries(ordered)));
  } catch { /* 存储受限时退回纯内存态，不阻断点赞。 */ }
}

function likedSetKey(likedSet) {
  return likedSet ? [...likedSet].sort().join(',') : '';
}

export function createCommunitySource({
  fetcher = (...args) => fetch(...args),
  now = Date.now,
  storage = defaultSessionStorage,
} = {}) {
  let cached = null;
  let publicRaw = null;
  let publicEtag = '';
  let loadedAt = 0;
  let pending = null;
  let metaNsfwZone = null;
  let metaTopic = null;
  let metaLoadedAt = 0;
  let metaPending = null;
  let actorKnownAbsent = false;
  let lastLikedKey = '';
  let lastLikesDegraded = false;
  let clockOffset = 0;
  const pendingLikes = new Map();
  const contentListeners = new Map();
  let likesDuringLoad = null;

  function resolveStorage() {
    if (typeof storage === 'function') {
      try { return storage(); } catch { return null; }
    }
    return storage || null;
  }

  function apiUrl(query = '') {
    return new URL('api/community' + query, globalThis.document?.baseURI || 'http://localhost/').href;
  }

  async function fetchMeta() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const since=cached?.communityMetaStamp;
      const headers=since ? {'x-community-since':encodeURIComponent(since)} : {};
      const response = await fetcher(apiUrl(cached ? '?view=meta' : '?view=meta&topic=1'),
        { cache: 'no-store', credentials: 'same-origin', headers, signal: controller.signal });
      if (!response.ok) throw new Error(uiMsg('社区状态检查失败 ({0})', response.status));
      const raw = await response.json();
      if (raw?.available !== true) throw new Error(uiText('社区状态暂不可用'));
      const nsfwZone = raw.nsfwZone === true;
      metaNsfwZone = nsfwZone;
      if ('topic' in raw) metaTopic = raw.topic;
      metaLoadedAt = now();
      return {
        metaStamp: String(raw.metaStamp || ''),
        revision: String(raw.revision || ''),
        changes:raw.changes, since, nsfwZone,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  function applyZhChanges(meta) {
    if (!meta.changes || pending || !meta.metaStamp || !cached || meta.since !== cached.communityMetaStamp ||
        meta.revision !== cached.communityRevision || meta.nsfwZone !== cached.communityFeatures.nsfwZone) return;
    const {clear,rows} = meta.changes;
    if (!clear && !Array.isArray(rows)) return;
    const updates = new Map((rows || []).map(([id,seq,zh])=>[id,{zh,seq}]));
    const before=cached;
    const entries=before.entries.map(entry=>{
      const item=updates.get(entry.id);
      if (!item && !(clear && entry.zh)) return entry;
      const {zh,zhRevision,...rest}=entry;
      return item?.zh?.length ? {...rest,zh:item.zh,zhRevision:item.seq} : rest;
    });
    cached=withZhStamp({...before,entries,communityMetaStamp:meta.metaStamp});
    publicRaw=null;
    publicEtag='';
    notifyContent(before);
    return cached;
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

  async function fetchSnapshot(force = false) {
    likesDuringLoad = new Map(pendingLikes);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const publicOptions = { cache: 'no-store', credentials: 'same-origin', signal: controller.signal };
      if (!force && publicRaw && publicEtag) {
        publicOptions.headers = { 'If-None-Match': publicEtag };
      }
      const publicPromise = fetcher(apiUrl('?view=public'), publicOptions);
      const likesPromise = actorKnownAbsent
        ? null
        : fetcher(apiUrl('?view=my-likes'),
          { cache: 'no-store', credentials: 'same-origin', signal: controller.signal }).catch(() => null);
      const [response, likesResponse] = await Promise.all([publicPromise, likesPromise]);

      let raw;
      let notModified = false;
      if (response.status === 304 && publicRaw) {
        raw = publicRaw;
        notModified = true;
      } else {
        if (!response.ok) throw new Error(uiMsg('社区绘集加载失败 ({0})', response.status));
        raw = await response.json();
        if (!Array.isArray(raw?.entries)) throw new Error(uiText('社区绘集数据格式无效'));
        publicRaw = raw;
        publicEtag = response.headers?.get?.('etag') || '';
      }

      const likesData = likesResponse?.ok ? await likesResponse.json().catch(() => null) : null;
      const hasMyLikesContract = Boolean(likesData && typeof likesData.available === 'boolean');
      let likesDegraded = false;
      let likedSet = null;
      if (hasMyLikesContract) {
        if (likesData.available === false) {
          likesDegraded = true;
        } else {
          actorKnownAbsent = likesData.hasActor === false;
          likedSet = new Set(Array.isArray(likesData.ids) ? likesData.ids.map(communityEntryId).filter(Boolean) : []);
        }
      }

      const currentNow = now();
      const serverNow = Number(likesData?.serverNow);
      if (Number.isFinite(serverNow) && serverNow > 0) {
        clockOffset = serverNow - currentNow;
      }
      const store = resolveStorage();
      const recentLikes = readRecentLikes(store, currentNow);
      const publicCachedAt = Number(raw.cachedAt) || 0;
      let prunedRecent = false;
      if (publicCachedAt > 0 && recentLikes.size) {
        for (const [id, item] of recentLikes) {
          if (publicCachedAt >= item.serverAt) {
            recentLikes.delete(id);
            prunedRecent = true;
          }
        }
        if (prunedRecent) writeRecentLikes(store, recentLikes);
      }

      const nextLikedKey = likedSet ? likedSetKey(likedSet) : lastLikedKey;
      if (notModified && cached && !likesDegraded && !lastLikesDegraded && !likesDuringLoad.size && !recentLikes.size
        && nextLikedKey === lastLikedKey) {
        loadedAt = currentNow;
        metaLoadedAt = loadedAt;
        return cached;
      }

      let mergedRaw = raw;
      if (likesDegraded) {
        mergedRaw = {
          ...raw,
          features: { ...(raw.features || {}), likes: false },
          entries: raw.entries.map(entry => ({ ...entry, likeCount: 0, liked: false })),
        };
      } else if (raw.features?.likes === true && (likedSet || recentLikes.size || likesDuringLoad.size)) {
        const entries = raw.entries.map(entry => {
          const id = communityEntryId(entry?.id);
          const inFlight = likesDuringLoad.get(id);
          if (inFlight) return { ...entry, liked: Boolean(inFlight.liked), likeCount: inFlight.likeCount };
          let liked = likedSet ? likedSet.has(id) : Boolean(entry?.liked);
          let likeCount = Math.max(0, Math.floor(Number(entry?.likeCount) || 0));
          const recent = recentLikes.get(id);
          if (recent && (!publicCachedAt || recent.serverAt > publicCachedAt)) {
            if (!likedSet || recent.liked === liked) {
              liked = Boolean(recent.liked);
              likeCount = recent.liked ? Math.max(likeCount, recent.likeCount, 1) : recent.likeCount;
            }
          }
          if (liked && likeCount < 1) likeCount = 1;
          return { ...entry, liked, likeCount };
        });
        mergedRaw = { ...raw, entries };
      }

      cached = adaptCommunityCodex(mergedRaw);
      loadedAt = currentNow;
      lastLikedKey = likesDegraded ? '' : nextLikedKey;
      lastLikesDegraded = likesDegraded;
      metaNsfwZone = cached.communityFeatures?.nsfwZone === true;
      metaLoadedAt = loadedAt;
      return cached;
    } catch (error) {
      cached = null;
      metaTopic = null;
      publicRaw = null;
      publicEtag = '';
      lastLikedKey = '';
      lastLikesDegraded = false;
      throw error; // 下架后不能由 strings.json、旧 release 或示例数据补回。
    } finally {
      clearTimeout(timeout);
    }
  }

  function loadSnapshot(force) {
    if (!pending && !force && cached && now() - loadedAt < COMMUNITY_REFRESH_MS) return Promise.resolve(cached);
    const previous = cached;
    pending ??= fetchSnapshot(force).finally(() => {
      likesDuringLoad = null;
      pending = null;
      notifyContent(previous);
    });
    return pending;
  }

  function notifyContent(previous) {
    if (previous?.communityContentStamp === cached?.communityContentStamp &&
        previous?.communityZhStamp === cached?.communityZhStamp) return;
    for (const [listener, initial] of contentListeners) {
      if (!previous && !initial) continue;
      try { listener(); } catch (error) { console.warn('[community] 公开列表变更通知失败', error); }
    }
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
    subscribeContent(listener, initial = false) {
      contentListeners.set(listener, initial);
      return () => contentListeners.delete(listener);
    },
    // 列表允许沿用旧页直到替换。要展示另一处的历史引用时，只接受仍在有效期内的结果。
    peek: ({ fresh = false } = {}) => fresh && (pending || now() - loadedAt >= COMMUNITY_REFRESH_MS) ? null : cached,
    peekNsfwZone: () => (cached ? cached.communityFeatures?.nsfwZone === true : metaNsfwZone === true),
    peekTopic: () => cached ? cached.topic : metaTopic,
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
    trackLikeUpdate(entry, isPending, confirmed = false) {
      const { communityId, liked, likeCount } = entry;
      const id = communityEntryId(communityId);
      const update = { liked: Boolean(liked), likeCount: Math.max(0, Math.floor(Number(likeCount) || 0)) };
      actorKnownAbsent = false;
      if (isPending) pendingLikes.set(id, update);
      else pendingLikes.delete(id);
      likesDuringLoad?.set(id, update);
      if (!isPending && confirmed && id) {
        const currentNow = now();
        const store = resolveStorage();
        const recent = readRecentLikes(store, currentNow);
        recent.set(id, { ...update, at: currentNow, serverAt: Math.round(currentNow + clockOffset) });
        writeRecentLikes(store, recent);
      }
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
            if (meta.metaStamp && cached && meta.metaStamp === cached.communityMetaStamp) return cached;
            if (!signal?.aborted && applyZhChanges(meta)) return cached;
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

export function communityRelations(entry, entries = communitySource.peek()?.entries, visible) {
  return relationsFor(entry, entries, visible);
}

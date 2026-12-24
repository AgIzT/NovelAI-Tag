import { state } from './state.js';
import { fetchCodex, buildTreeFromEntries } from './data.js';
import { readBookSelection } from './codex-parts.js';
import { inBatches } from './view-work.js';
import { isCodexLocked } from './access.js';
import { hasEntryImage, entryImages, assetUrl } from './media.js';
import {
  FavoritesBackupError,
  canonicalizeAtlasStorageKey, createCodexLookup,
} from './favorites-backup-core.js';

/* 全部收藏视图：把全部法典的收藏合并成一份临时数据，复用瀑布流/灯箱/搜索/目录树。
   词条克隆时：图片地址预解析成绝对 URL（含外部源法典也能跨书显示）、path 前面插入来源法典名
   （目录树/胶囊自动按来源分组）、带上 _src* 标记（收藏键、最近浏览、pack 行为回溯真实法典）。
   数据不缓存：收藏随时会变，每次进入现建；底层 fetchCodex 有内存缓存，重建代价低。 */

export const FAVORITES_CODEX_ID = 'favorites';

function favoritesViewMeta() {
  return {
    id: FAVORITES_CODEX_ID,
    view: 'favorites',
    type: 'favorites-view',
    title: '全部收藏',
    author: '',
    version: '跨法典收藏',
    nsfw: false,
    aliases: [],
  };
}

/* 旧收藏可能挂在别名法典或已迁移章节下，统一归一到当前正主后再分组。 */
function canonicalizeFavKey(key, lookup) {
  try {
    const normalized = canonicalizeAtlasStorageKey(key, lookup);
    return {
      ...normalized,
      meta: lookup.byAnyId.get(normalized.codexId) || null,
      key,
    };
  } catch (error) {
    if (error instanceof FavoritesBackupError) return null;
    throw error;
  }
}

async function collectFavGroups(signal) {
  const lookup = createCodexLookup(state.codexes);
  const byCodex = new Map();
  const orphanKeys = [];
  await inBatches([...state.favs], key => {
    const c = canonicalizeFavKey(key, lookup);
    if (!c || !c.meta) { orphanKeys.push(key); return; }
    let group = byCodex.get(c.codexId);
    if (!group) {
      group = { meta: c.meta, aliases: c.meta.entryAliases, items: new Map() };
      byCodex.set(c.codexId, group);
    }
    const rawKeys = group.items.get(c.entryId) || [];
    rawKeys.push(key);
    group.items.set(c.entryId, rawKeys);
  }, signal);
  const groups = state.codexes.filter(c => byCodex.has(c.id)).map(c => byCodex.get(c.id));
  return { groups, orphanKeys };
}

function cloneFavEntry(e, codex, groupName) {
  const clone = {
    ...e,
    path: [groupName, ...(e.path || [])],
    _srcCodexId: codex.id,
    _srcCodexTitle: codex.title,
    _srcType: codex.type,
    _srcPath: e.path || [],
  };
  if (codex.assetPathMode === 'relative') {
    /* 外部源法典：文件路径相对其 assetBaseUrl，跨书展示时预解析成绝对 URL */
    const images = entryImages(e).map(item => {
      const src = { ...e, image: item.path, original: item.original || item.path };
      return { ...item, path: assetUrl('image', src, codex), original: assetUrl('original', src, codex) };
    });
    clone.assetRev = '';   // 预解析的 URL 已带版本参数，置空避免二次追加
    clone.images = images;
    clone.image = images[0]?.path || '';
    clone.original = images[0]?.original || '';
  } else {
    /* 常规法典：走 media.js 现成的 assetCodexId 机制按来源法典拼图片路径（本地回退/线上 R2 都对） */
    clone.assetCodexId = e.assetCodexId || codex.id;
  }
  return clone;
}

// 收藏重组会给每个词条建立新对象。只对已挂载的静态卡片，核对全部字段后保留原对象，
// 让瀑布流沿用图片、焦点和实测高度。共创内容与权限仍由实时来源重新核对。
export function reuseMountedFavorites(entries) {
  const mounted = new Map();
  for (const index of state.nodes.keys()) {
    const entry = state.placements[index]?.entry;
    const source = entry?._srcCodexId;
    if (!source || source === 'community' || entry.communityId) continue;
    if (!mounted.has(source)) mounted.set(source, new Map());
    mounted.get(source).set(entry.id, entry);
  }
  for (let i = 0; i < entries.length; i++) {
    const next = entries[i];
    const prev = mounted.get(next._srcCodexId)?.get(next.id);
    if (!prev || prev._srcPath !== next._srcPath) continue;
    const fields = Object.keys(next);
    if (fields.length === Object.keys(prev).length && fields.every(field => field === 'path'
      ? prev.path.length === next.path.length && prev.path.every((name, j) => name === next.path[j])
      : Object.hasOwn(prev, field) && prev[field] === next[field])) entries[i] = prev;
  }
}

function currentCommunityFavorites() {
  const lookup = createCodexLookup(state.codexes);
  const ids = new Set();
  for (const key of state.favs) {
    if (!key.startsWith('community:')) continue;
    const item = canonicalizeFavKey(key, lookup);
    if (item?.codexId === 'community') ids.add(item.entryId);
  }
  return ids;
}

async function readFavoriteSource(group, signal) {
  const selection = state.codexCache.has(group.meta.id) ? null : await readBookSelection(group.meta, group.items, signal);
  const codex = selection || await fetchCodex(group.meta, { signal });
  // 请求返回时才知道作品合并或拆分。收藏库已按新映射更新，不能重新解释旧的合图编号。
  const wanted = group.meta.id === 'community' && group.aliases !== group.meta.entryAliases
    ? currentCommunityFavorites() : group.items;
  const groupName = group.meta.selectorTitle || codex.title;
  const entries = [];
  const found = new Set();
  await inBatches(codex.entries, entry => {
    if (!wanted.has(entry.id)) return;
    found.add(entry.id);
    entries.push(cloneFavEntry(entry, codex, groupName));
  }, signal);
  return { group, codex, entries, missing: wanted.size - found.size };
}

// 先交付已核实的来源，后续快照仍按书目顺序组装。未返回的书不能算作丢失或失败。
export async function buildFavoritesCodex({ signal, onProgress } = {}) {
  const { groups, orphanKeys } = await collectFavGroups(signal);
  const openGroups = groups.filter(g => !isCodexLocked(g.meta));
  const lockedCount = groups.filter(g => isCodexLocked(g.meta)).reduce((n, g) => n + g.items.size, 0);
  const results = new Map();
  let timer, published = false;
  const snapshot = () => favoritesSnapshot(openGroups, results, lockedCount, orphanKeys.length);
  const load = async group => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 60000);
    try {
      results.set(group, await readFavoriteSource(group, controller.signal));
    } catch (ex) {
      signal?.throwIfAborted();
      console.warn(ex);
      results.set(group, { group, codex: null });
    } finally {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timeout);
    }
    if (onProgress && !timer && results.size < openGroups.length && results.get(group).entries?.length) {
      timer = setTimeout(() => {
        timer = null;
        if (signal?.aborted || results.size === openGroups.length) return;
        published = true;
        onProgress(snapshot());
      }, published ? 600 : 90);
    }
  };
  try {
    signal?.throwIfAborted();
    await Promise.all(openGroups.map(load));
    signal?.throwIfAborted();
    return snapshot();
  } finally {
    clearTimeout(timer);
  }
}

function favoritesSnapshot(groups, results, lockedCount, missingCount) {
  const sources = groups.map(group => results.get(group)).filter(Boolean);
  const entries = [];
  const failures = [];
  for (const { group, codex, entries: items, missing } of sources) {
    if (!codex) {
      for (const keys of group.items.values()) failures.push({ source: group.meta.id, keys });
      continue;
    }
    for (const entry of items) entries.push(entry);
    missingCount += missing;
  }

  const communityCodex = sources.find(source => source.group.meta.id === 'community')?.codex;
  const view = {
    ...favoritesViewMeta(),
    _favoritesPendingSources: groups.length - results.size,
    _favoriteFailures: { lockedCount, missingCount, items: failures },
    _communityPending: groups.some(group => group.meta.id === 'community' && !results.has(group)),
    communityStamp: communityCodex?.communityStamp || '',
    communityContentStamp: communityCodex?.communityContentStamp || '',
    assetPathMode: 'codex',
    assetBaseUrl: '',
    dataUrl: '',
    sourceDataUrl: '',
    fallbackDataUrl: '',
    dataStatus: '本地收藏',
    dataNotice: '',
    dataError: '',
    source: '',
    contributors: [],
    links: [],
    hasOriginal: sources.some(s => s.codex?.hasOriginal),
    // 收藏墙同样是虚拟书名分组；目录建议须回到各来源法典的真实 preorder。
    _sourceDirectoryTrees: sources
      .filter(source => source.codex)
      .map(source => ({ codexId: source.codex.id, tree: source.codex.tree })),
    entries,
    entryCount: entries.length,
    imagedCount: entries.filter(hasEntryImage).length,
    tree: buildTreeFromEntries(entries),
  };
  syncFavoriteSourceStatus(view);
  return view;
}

// 失败按词条归并，同一词条的多个旧键只计一次。保留原键以支持撤销删除。
export function syncFavoriteSourceStatus(view) {
  if (!view._favoriteFailures && view.communityStamp !== 'unavailable') return;
  const { lockedCount, missingCount, items } = view._favoriteFailures ??= { items: [] };
  let failedCount = items.reduce((n, { source, keys }) =>
    view.communityStamp && source === 'community' ? n : n + Number(keys.some(key => state.favs.has(key))), 0);
  // 后台重验也可能让原先正常的社区变成不可用。只在失败时核对这一册的实时键。
  if (view.communityStamp === 'unavailable') failedCount += currentCommunityFavorites().size;
  const notices = [];
  if (lockedCount) notices.push(`另有 ${lockedCount} 条收藏在 NSFW 法典中，开启 NSFW 后可见`);
  if (failedCount) notices.push(`${failedCount} 条收藏所在的法典加载失败，可在收藏页重试`);
  if (missingCount) notices.push(`${missingCount} 条收藏的源词条已不存在`);
  view._favoritesFailedCount = failedCount;
  view.dataNotice = notices.join('；');
}

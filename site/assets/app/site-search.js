import { state } from './state.js';
import { fetchCodex, buildTreeFromEntries } from './data.js';
import { isCodexLocked } from './access.js';
import { hasEntryImage, entryImages, assetUrl } from './media.js';
import { getDataSource } from '../data-source.js';
import { COMMUNITY_CODEX_ID } from './community-codex.js';
import { replaceCommunityEntries } from './community-refresh.js';

export const SITE_SEARCH_CODEX_ID = 'site-search';
const BUILD_TIMEOUT_MS = 10000;

let siteSearchMemo = null;
let siteSearchInFlight = null;
let siteSearchGeneration = 0;
let liveResult = null;

function currentBuildKey() {
  return {
    codexes: state.codexes,
    allowNsfw: state.allowNsfw,
    allowR18g: state.allowR18g,
    release: getDataSource().release,
  };
}

function sameBuildKey(a, b) {
  return Boolean(a && b
    && a.codexes === b.codexes
    && a.allowNsfw === b.allowNsfw
    && a.allowR18g === b.allowR18g
    && a.release === b.release);
}

export function invalidateSiteSearchCodex() {
  liveResult = null;
  siteSearchGeneration += 1;
  siteSearchMemo = null;
  siteSearchInFlight?.controller.abort();
  siteSearchInFlight = null;
}

function siteSearchMeta() {
  return {
    id: SITE_SEARCH_CODEX_ID,
    view: 'site-search',
    type: 'site-search-view',
    title: '全站搜索',
    author: '',
    version: '跨法典搜索',
    nsfw: false,
    aliases: [],
  };
}

function sourceLabel(meta, codex) {
  return meta.selectorTitle || codex.selectorTitle || codex.title || meta.title || meta.id;
}

function cloneSearchEntry(e, codex, groupName) {
  const clone = {
    ...e,
    path: [groupName, ...(e.path || [])],
    _srcCodexId: codex.id,
    _srcCodexTitle: codex.title,
    _srcType: codex.type,
    _srcPath: e.path || [],
    _srcAuthor: codex.author || '',
    _srcSource: codex.source || '',
    _srcContributors: Array.isArray(codex.contributors) ? codex.contributors : [],
  };
  if (codex.assetPathMode === 'relative') {
    const images = entryImages(e).map(item => {
      const src = { ...e, image: item.path, original: item.original || item.path };
      return { ...item, path: assetUrl('image', src, codex), original: assetUrl('original', src, codex) };
    });
    clone.assetRev = '';
    clone.images = images;
    clone.image = images[0]?.path || '';
    clone.original = images[0]?.original || '';
  } else {
    clone.assetCodexId = e.assetCodexId || codex.id;
  }
  return clone;
}

// 每次进入搜索校验在线来源，静态书仍按同一个 release 与权限快照复用。
export async function buildSiteSearchCodex() {
  const meta = state.codexes.find(book => book.id === COMMUNITY_CODEX_ID);
  if (!meta) return buildStaticSearch();
  const key = currentBuildKey();
  const [base, live] = await Promise.all([buildStaticSearch(), fetchCodex(meta).catch(() => null)]);
  if (!sameBuildKey(key, currentBuildKey())) return buildSiteSearchCodex();
  if (!live) {
    liveResult = null;
    return { ...base, _siteSearchComplete: false, _siteSearchFailedSources: base._siteSearchFailedSources + 1,
      _staticSearchComplete: base._siteSearchComplete, _staticFailedSources: base._siteSearchFailedSources,
      _staticSearchNotice: base.dataNotice,
      dataNotice: [base.dataNotice, '社区绘集暂不可用，重新搜索可重试'].filter(Boolean).join('；') };
  }
  if (liveResult?.base === base && liveResult.view.communityStamp === live.communityStamp) return liveResult.view;
  const view = replaceCommunityEntries(base, live);
  view.entryCount = view.entries.length;
  view.imagedCount = base.imagedCount + live.imagedCount;
  view.tree = buildTreeFromEntries(view.entries);
  view.hasOriginal ||= live.hasOriginal;
  liveResult = { base, view };
  return view;
}

async function buildStaticSearch() {
  const key = currentBuildKey();
  if (sameBuildKey(siteSearchMemo?.key, key)) return siteSearchMemo.codex;
  if (sameBuildKey(siteSearchInFlight?.key, key)) return siteSearchInFlight.promise;
  siteSearchInFlight?.controller.abort();

  const generation = siteSearchGeneration;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new DOMException('全站搜索加载超时', 'TimeoutError')), BUILD_TIMEOUT_MS);
  const promise = buildSiteSearchCodexFresh(controller.signal).then(({ codex, complete }) => {
    if (generation !== siteSearchGeneration || !sameBuildKey(key, currentBuildKey())) {
      return buildStaticSearch();
    }
    if (complete) {
      siteSearchMemo = { key, codex };
    }
    return codex;
  }).finally(() => {
    clearTimeout(timeout);
    if (siteSearchInFlight?.promise === promise) siteSearchInFlight = null;
  });
  siteSearchInFlight = { key, promise, controller };
  return promise;
}

async function buildSiteSearchCodexFresh(signal) {
  const lockedMetas = state.codexes.filter(isCodexLocked);
  const openMetas = state.codexes.filter(meta => meta.id !== COMMUNITY_CODEX_ID && !isCodexLocked(meta));
  const sources = await Promise.all(openMetas.map(async meta => {
    try {
      return { meta, codex: await fetchCodex(meta, { signal }) };
    } catch (ex) {
      console.warn(ex);
      return { meta, codex: null };
    }
  }));

  const entries = [];
  let failedCount = 0;
  let failedSources = 0;
  for (const { meta, codex } of sources) {
    if (!codex) {
      failedSources += 1;
      failedCount += Number(meta.entryCount || 0);
      continue;
    }
    const groupName = sourceLabel(meta, codex);
    for (const e of codex.entries || []) {
      entries.push(cloneSearchEntry(e, codex, groupName));
    }
  }

  const lockedCount = lockedMetas.reduce((n, meta) => n + Number(meta.entryCount || 0), 0);
  const notices = [];
  if (lockedCount) notices.push(`另有 ${lockedCount} 条在 NSFW 法典中，开启 NSFW 后可搜索`);
  if (failedSources) notices.push(`${failedSources} 本法典加载失败${failedCount ? `（约 ${failedCount} 条）` : ''}，重新搜索可重试`);
  const complete = failedSources === 0
    && sources.every(({ codex }) => codex?.dataStatus !== '发布回退数据');

  return {
    // fetchCodex 的“发布回退数据”刻意不进 codexCache，以便下次重试外部源；
    // 全站 memo 也必须尊重这层语义，不能把一次降级冻结成整会话结果。
    complete,
    codex: {
      ...siteSearchMeta(),
      _siteSearchComplete: complete,
      _siteSearchFailedSources: failedSources,
      assetPathMode: 'codex',
      assetBaseUrl: '',
      dataUrl: '',
      sourceDataUrl: '',
      fallbackDataUrl: '',
      dataStatus: '本地索引',
      dataNotice: notices.join('；'),
      dataError: '',
      source: '',
      contributors: [],
      links: [],
      hasOriginal: sources.some(s => s.codex?.hasOriginal),
      // 相关目录排序必须沿用每本真实法典的 preorder；合成 tree 含书名虚拟分组，不能用于此处。
      _sourceDirectoryTrees: sources
        .filter(source => source.codex)
        .map(source => ({ codexId: source.codex.id, tree: source.codex.tree })),
      entries,
      entryCount: entries.length,
      imagedCount: entries.filter(hasEntryImage).length,
      tree: buildTreeFromEntries(entries),
    },
  };
}

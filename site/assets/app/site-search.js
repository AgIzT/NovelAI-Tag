import { t as uiText, uiMsg } from './ui-language.js';
import { state } from './state.js';
import { fetchCodex, buildTreeFromEntries, isCodexReady, codexReadProgress } from './data.js';
import { isCodexLocked } from './access.js';
import { hasEntryImage, entryImages, assetUrl } from './media.js';
import { getDataSource } from '../data-source.js';
import { COMMUNITY_CODEX_ID, communitySource } from './community-codex.js';
import { replaceCommunityEntries } from './community-refresh.js';
import { inBatches, waitForConsumer } from './view-work.js';
import { samePath } from './utils.js';
import { recordSiteEvent } from './site-analytics.js';

export const SITE_SEARCH_CODEX_ID = 'site-search';
const BUILD_TIMEOUT_MS = 10000;
const READ_MS = 60000;
const MAX_DOWNLOAD_MS = 105000;
const GRACE_MS = 15000;

let siteSearchMemo = null;
let siteSearchInFlight = null;
let siteSearchGeneration = 0;
let liveResult = null;
let projectedSources = new WeakMap();
let activeFeed = null;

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
  projectedSources = new WeakMap();
  activeFeed?.stop();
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
    title: uiText('全站搜索'),
    author: '',
    version: uiText('跨法典搜索'),
    nsfw: false,
    aliases: [],
  };
}

function sourceLabel(meta, codex) {
  return meta.selectorTitle || codex.selectorTitle || codex.title || meta.title || meta.id;
}

function cloneSearchEntry(e, codex, path) {
  const clone = {
    ...e,
    path,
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
export async function buildSiteSearchCodex({ signal } = {}) {
  signal?.throwIfAborted();
  const meta = state.codexes.find(book => book.id === COMMUNITY_CODEX_ID);
  if (!meta) return buildStaticSearch(signal);
  const key = currentBuildKey();
  const [base, live] = await Promise.all([buildStaticSearch(signal), fetchCodex(meta, { signal }).catch(() => null)]);
  signal?.throwIfAborted();
  if (!sameBuildKey(key, currentBuildKey())) return buildSiteSearchCodex({ signal });
  return withCommunity(base, live);
}

function withCommunity(base, live) {
  if (!live) {
    liveResult = null;
    return { ...base, _siteSearchComplete: false, _siteSearchFailedSources: base._siteSearchFailedSources + 1,
      _staticSearchComplete: base._siteSearchComplete, _staticFailedSources: base._siteSearchFailedSources,
      _staticSearchNotice: base.dataNotice,
      dataNotice: [base.dataNotice, uiText('社区绘集暂不可用，重新搜索可重试')].filter(Boolean).join('；') };
  }
  if (liveResult?.base === base && liveResult.view.communityStamp === live.communityStamp) return liveResult.view;
  const view = replaceCommunityEntries(base, live);
  view.entryCount = view.entries.length;
  view.imagedCount = base.imagedCount + live.imagedCount - live.entries.filter(entry => entry.returnOnly && entry.image).length;
  view.tree = base.tree.some(node => node.name === live.title)
    ? buildTreeFromEntries(view.entries)
    : [...base.tree, ...buildTreeFromEntries(view.entries.slice(base.entries.length))];
  view.hasOriginal ||= live.hasOriginal;
  if (base._siteSearchComplete) liveResult = { base, view };
  return view;
}

// 回放、深链与其它视图可能同时需要同一份全站快照。每个入口单独释放等待。
async function buildStaticSearch(signal) {
  signal?.throwIfAborted();
  const key = currentBuildKey();
  if (sameBuildKey(siteSearchMemo?.key, key)) return siteSearchMemo.codex;
  if (!sameBuildKey(siteSearchInFlight?.key, key)) {
    siteSearchInFlight?.controller.abort();
    siteSearchInFlight = startStaticBuild(key);
  }
  const request = siteSearchInFlight;
  const codex = await waitForConsumer(request.promise, request, signal, () => {
    if (siteSearchInFlight === request) siteSearchInFlight = null;
  });
  signal?.throwIfAborted();
  return codex && request.generation === siteSearchGeneration && sameBuildKey(key, currentBuildKey())
    ? codex : buildStaticSearch(signal);
}

function startStaticBuild(key) {
  const controller = new AbortController();
  const request = { key, controller, consumers: 0, settled: false, generation: siteSearchGeneration };
  const timeout = setTimeout(() => controller.abort(new DOMException(uiText('全站搜索加载超时'), 'TimeoutError')), BUILD_TIMEOUT_MS);
  request.promise = buildSiteSearchCodexFresh(controller.signal).then(({ codex, complete }) => {
    if (siteSearchInFlight !== request || !sameBuildKey(key, currentBuildKey())) return null;
    if (complete) siteSearchMemo = { key, codex };
    return codex;
  }).finally(() => {
    request.settled = true;
    clearTimeout(timeout);
    if (siteSearchInFlight === request) siteSearchInFlight = null;
  });
  return request;
}

async function buildSiteSearchCodexFresh(signal) {
  const lockedMetas = state.codexes.filter(isCodexLocked);
  const openMetas = state.codexes.filter(meta => meta.id !== COMMUNITY_CODEX_ID && !isCodexLocked(meta));
  const sources = await Promise.all(openMetas.map(async meta => {
    try {
      const codex = await fetchCodex(meta, { signal });
      return await projectSource(meta, codex, signal);
    } catch (ex) {
      if (!signal.aborted) console.warn(ex);
      return { meta, codex: null };
    }
  }));

  return assembleStaticSearch(lockedMetas, sources);
}

// 每本静态书只投影一次。增量合并按书目原顺序取同一批对象，保住高亮索引和已挂载图片。
async function projectSource(meta, codex, signal) {
  const groupName = sourceLabel(meta, codex);
  const memo = projectedSources;
  const cached = memo.get(codex);
  if (cached && cached.groupName === groupName && cached.source === codex.entries) return cached;
  const entries = [];
  let imaged = 0;
  // 虚拟目录不会编辑。连续同路径只存一份带书名的只读数组，保留每条自己的原始 _srcPath。
  let previous, grouped;
  await inBatches(codex.entries || [], entry => {
    const path = entry.path || [];
    if (!previous || !samePath(previous, path)) {
      previous = path;
      grouped = Object.freeze([groupName, ...path]);
    }
    const clone = cloneSearchEntry(entry, codex, grouped);
    entries.push(clone);
    if (hasEntryImage(clone)) imaged++;
  }, signal);
  const part = { meta, codex, groupName, source: codex.entries, entries, imaged, tree: buildTreeFromEntries(entries) };
  memo.set(codex, part);
  return part;
}

function assembleStaticSearch(lockedMetas, sources, pending = 0) {
  let failedCount = 0;
  let failedSources = 0;
  for (const { meta, codex } of sources) {
    if (!codex) {
      failedSources += 1;
      failedCount += Number(meta.entryCount || 0);
      continue;
    }
  }
  const available = sources.filter(source => source.codex);
  const entries = [].concat(...available.map(source => source.entries));
  const uniqueNames = new Set(available.map(source => source.groupName)).size === available.length;

  const lockedCount = lockedMetas.reduce((n, meta) => n + Number(meta.entryCount || 0), 0);
  const notices = [];
  if (lockedCount) notices.push(uiMsg('另有 {0} 条在 NSFW 法典中，开启 NSFW 后可搜索', lockedCount));
  if (failedSources) notices.push(uiMsg('{0} 本法典加载失败{1}，重新搜索可重试', failedSources, failedCount ? uiMsg('（约 {0} 条）', failedCount) : ''));
  const complete = pending === 0 && failedSources === 0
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
      _sourceDirectoryTrees: available.map(({ codex, entries }) => ({
        codexId: codex.id, tree: codex.tree, entries, partial: codex.dataStatus === '发布回退数据',
      })),
      entries,
      entryCount: entries.length,
      imagedCount: sources.reduce((n, source) => n + (source.imaged || 0), 0),
      tree: uniqueNames ? available.flatMap(source => source.tree) : buildTreeFromEntries(entries),
    },
  };
}

// 交互搜索与关键字解耦。用户改词只替换筛选任务，不重下书；离开时取消本轮的等待者。
// 普通搜索链接也可先出首批；必须精确定位的入口等 complete，避免过早判定目标不存在。
export function startSiteSearchFeed(onUpdate, { preferCached = false, waitForSource = false, translation } = {}) {
  activeFeed?.stop();
  const key = currentBuildKey();
  const generation = siteSearchGeneration;
  const controller = new AbortController();
  const { signal } = controller;
  const locked = key.codexes.filter(isCodexLocked);
  const books = key.codexes.filter(meta => meta.id !== COMMUNITY_CODEX_ID && !isCodexLocked(meta));
  const community = key.codexes.find(meta => meta.id === COMMUNITY_CODEX_ID && !isCodexLocked(meta));
  const parts = new Map();
  let base = sameBuildKey(siteSearchMemo?.key, key) ? siteSearchMemo.codex : null;
  let live, firstReady, allReady, timer;
  const cachedWaiting = new Set(preferCached && !base ? books.filter(isCodexReady) : []);
  let firstDownload = cachedWaiting.size > 0;
  // 先让手头的书算出首批。新书照常下载，但不要三本同时解析、抢占这次输入。
  // 只在缓存里有普通书时短暂让路，改词、切走或首批意外卡住也不会拖住共享请求。
  let resume, grace, releaseNetwork;
  const initial = cachedWaiting.size
    ? new Promise(resolve => { resume = resolve; }) : null;
  const release = () => {
    if (!resume) return;
    clearTimeout(grace);
    resume();
    resume = null;
  };
  if (initial) grace = setTimeout(release, 800);
  const current = () => !signal.aborted && generation === siteSearchGeneration && sameBuildKey(key, currentBuildKey());
  const feed = {
    ready: new Promise(resolve => { firstReady = resolve; }),
    release,
    complete: new Promise(resolve => { allReady = resolve; }),
    latest: null,
    current,
    stop() {
      release();
      releaseNetwork?.();
      if (activeFeed === feed) activeFeed = null;
      clearTimeout(timer);
      controller.abort();
      firstReady(null);
      allReady(null);
    },
  };
  activeFeed = feed;

  const missing = () => base ? 0 : books.length - parts.size;
  const pending = () => missing() + Number(Boolean(community && live === undefined));
  function publish() {
    clearTimeout(timer);
    timer = null;
    if (!current()) return feed.stop();
    let snapshot = base;
    if (!snapshot) {
      const ordered = books.filter(meta => parts.has(meta)).map(meta => parts.get(meta));
      snapshot = assembleStaticSearch(locked, ordered, missing()).codex;
      if (!missing()) {
        base = snapshot;
        if (base._siteSearchComplete) siteSearchMemo = { key, codex: base };
      }
    }
    const count = pending();
    // 收藏页尚可操作，首个计时窗口到期不能冒充已有数据。所有来源结束仍须交付空集或失败提示。
    if (count && waitForSource && !feed.latest) {
      const usableLive = live && (!live.dataNotice || live.entries.length);
      const usableStatic = snapshot._sourceDirectoryTrees.some(source => !source.partial || source.entries.length);
      if (!usableLive && !usableStatic) return;
    }
    if (live !== undefined) snapshot = withCommunity(snapshot, live);
    if (count) {
      const communityPending = Boolean(community && live === undefined);
      const last = count === 1 && (communityPending ? community : books.find(meta => !parts.has(meta)));
      snapshot = {
        ...snapshot, _siteSearchPendingSources: count, _siteSearchComplete: false,
        _communityPending: communityPending,
        _siteSearchLastTitle: last?.selectorTitle || last?.title || '',
      };
    }
    const first = !feed.latest;
    feed.latest = snapshot;
    if (first) firstReady(snapshot);
    else onUpdate(snapshot);
    if (!count) {
      release();
      allReady(snapshot);
      if (activeFeed === feed) activeFeed = null;
    }
  }

  // 头几本很小，合并同一波下载；之后限制刷新频率，最后一本到达后立即收尾。
  function changed() {
    if (!current()) return feed.stop();
    if (!pending()) publish();
    // 同一轮已缓存的书一起进首批。否则只命中第二本的查询会平白等下一次 700ms 刷新。
    // 大书投影时间过长时，仍由原来的 90ms 计时器兜底。
    else if (resume && !feed.latest && parts.size && !cachedWaiting.size) publish();
    else if (!timer) {
      // 缓存里可能没有命中，第一批下载仍用原来的短窗口，之后再合并慢书的刷新。
      timer = setTimeout(publish, feed.latest && !firstDownload ? 700 : 90);
    }
  }
  async function read(meta, wait = false) {
    const deadline = new AbortController();
    const abort = () => deadline.abort();
    signal.addEventListener('abort', abort, { once: true });
    // 截止只约束这个搜索消费者。普通读满一分钟后，仅为仍在收字节的书续期；
    // 整本收完后给校验、后台解析和整理独立的收尾时间。
    const start = Date.now();
    let progress, timeout, reason = 'book_read';
    const check = () => {
      const now = Date.now(), body = progress?.transfer;
      const until = body?.end != null ? body.end + GRACE_MS
        : Math.min(start + MAX_DOWNLOAD_MS, (body?.last ?? start) + GRACE_MS);
      if (until > now) timeout = setTimeout(check, until - now);
      else {
        reason = body?.end != null ? 'book_process' : now >= start + MAX_DOWNLOAD_MS ? 'book_limit' : 'book_stall';
        abort();
      }
    };
    timeout = setTimeout(check, READ_MS);
    try {
      const loading = fetchCodex(meta, { signal: deadline.signal,
        ...(wait && resume && { ready: () => initial }) });
      progress = codexReadProgress(meta);
      const codex = await loading;
      clearTimeout(timeout);
      if (!current()) return;
      if (meta === community) {
        live = codex;
        if (live.dataNotice) recordSiteEvent('diag1', 'search.community');
      } else {
        if (codex.dataStatus === '发布回退数据') recordSiteEvent('diag1', 'search.external');
        parts.set(meta, await projectSource(meta, codex, signal));
      }
    } catch (error) {
      if (!current()) return;
      console.warn(error);
      recordSiteEvent('diag1', meta === community ? 'search.community' : 'search.' + reason);
      if (meta === community) live = null;
      else parts.set(meta, { meta, codex: null });
    } finally {
      cachedWaiting.delete(meta);
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      changed();
      // 社区先回或空来源不能用掉第一本新书的短刷新窗口。
      if (wait && parts.get(meta)?.codex) firstDownload = false;
    }
  }
  // 已缓存的书马上出结果。只有新发起的下载为本次中文对照让路，慢片也只等一小段。
  const network = translation && new Promise(resolve => {
    const timer = setTimeout(resolve, 1800);
    releaseNetwork = () => { clearTimeout(timer); resolve(); };
    translation.then(releaseNetwork, releaseNetwork);
  });
  if (community) {
    if (network && !communitySource.peek({ fresh: true })) void network.then(() => current() && read(community));
    else void read(community);
  }
  if (!base) {
    // 缓存命中无需占用下载位。优先读小书，避免弱网下所有连接都被大包占满。
    const queue = [];
    for (const meta of books) {
      if (state.codexCache.has(meta.id)) void read(meta);
      else queue.push(meta);
    }
    queue.sort((a, b) => Number(a.type === 'pack') - Number(b.type === 'pack') || a.entryCount - b.entryCount);
    const worker = async () => {
      if (network) await network;
      while (queue.length && current()) await read(queue.shift(), true);
    };
    for (let i = 0; i < 3; i++) void worker();
  }
  changed();
  return feed;
}

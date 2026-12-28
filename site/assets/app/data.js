import { t as uiText, uiMsg } from './ui-language.js';
import { state } from './state.js';
import { inBatches, waitForConsumer, yieldToInput } from './view-work.js';
import { stripTrailingSlash } from './utils.js';
import { hasEntryImage } from './media.js';
import { toast } from './feedback.js';
import { bookBody, fetchDataJson, fetchDataJsonBatch, fetchDataJsonResult, getDataSource } from '../data-source.js';
import { normalizeCategoryOrder, sortCategoryTree } from './category-order.js';
import { stripNaiDefaultTags } from './nai-default-tags.js';
import { codexMatches } from './initial-codex.js';
import { COMMUNITY_CODEX_ID, communityImagePrompts, communitySource, withCommunityCodex } from './community-codex.js';

const EMPTY_ABOUT = { links: [], tips: [], credits: [] };
const failedCodexReads = new Set();
const codexLoads = new WeakMap(); // 共享 Promise → 请求与消费者；取消一个视图不打断其它视图

/* 书目、媒体配置与关于资料走的是 release 锁定地址（data-source.js 把 baseUrl 拼成 .../releases/<release>/，
   服务端对 release 路径发 immutable），内容不可能就地变——发布新数据 = 指针换 release = 换 URL。
   所以这里**不能再压 no-store**：那等于每次进站都重下一遍恒定不变的内容，纯浪费首屏时间。
   新鲜度由 current.json 指针保证（initializeDataSource 对它固定 no-store），
   且 fetchSourceResult 在回退/降级链路上仍会强制 no-store，安全网没动。 */
export async function loadBootstrapData(signal) {
  const [indexResult, mediaResult] = await fetchDataJsonBatch([
    { path: 'codexes.json' },
    { path: 'media.json', fallbackValue: {} },
  ], { signal });
  return {
    codexes: withCommunityCodex(indexResult.data, { localEdition: globalThis.document?.body?.classList.contains('local-edition') }),
    media: mediaResult.data || {},
  };
}

// 核心批次选好通道后再认领预热的关于资料。即使它不返回，选书和收藏也可用。
export async function loadAboutData() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    // 这份资料已拆出核心批次，仍须沿用同一 release 和降级后的强制重读策略。
    const cache = getDataSource().degraded ? 'no-store' : 'default';
    return await fetchDataJson('about.json', { signal: controller.signal, cache }) || EMPTY_ABOUT;
  } catch (error) {
    console.warn('关于资料暂时不可用', error);
    return EMPTY_ABOUT;
  } finally {
    clearTimeout(timer);
  }
}

// Map 也收着网络还没返回的 Promise，不能凭 has 判断已经能参与搜索。
export function isCodexReady(meta) {
  return codexLoads.get(state.codexCache.get(meta.id || meta.dataUrl))?.settled === true;
}

export function codexReadProgress(meta) {
  return codexLoads.get(state.codexCache.get(meta.id || meta.dataUrl))?.progress;
}

function waitForCodex(promise, key, signal) {
  return waitForConsumer(promise, codexLoads.get(promise), signal, () => {
    if (state.codexCache.get(key) === promise) state.codexCache.delete(key);
  });
}

/* 社区绘集的旧 ID → 套图 ID 只在读到投稿列表后才知道。抄到书目里社区那一项上，收藏的星标、收藏墙和备份
   就能按同一套 entryAliases 认出旧收藏；变了再通知收藏库按新书目重新归一（favorites-updates.js 接线）。 */
let communityAliasesChanged = () => {};
export function onCommunityAliasesChange(callback) { communityAliasesChanged = callback; }

export function syncCommunityAliases(aliases) {
  const meta = state.codexes?.find(codex => codex.id === COMMUNITY_CODEX_ID);
  if (!meta) return;
  const next = aliases && Object.keys(aliases).length ? aliases : null;
  if (JSON.stringify(meta.entryAliases || null) === JSON.stringify(next)) return;
  if (next) meta.entryAliases = next;
  else delete meta.entryAliases;
  communityAliasesChanged();
}

/* 书目项加上这次实际读到的来源和发布版本，状态签与提示据此显示 */
export function releaseMeta(meta, result) {
  if (result.source === 'r2') return { ...meta, dataStatus: 'R2 数据', dataRelease: result.release };
  if (result.source !== 'proxy' && result.source !== 'proxy-fallback') return meta;
  return {
    ...meta,
    dataStatus: result.source === 'proxy-fallback' ? 'R2 代理回退' : 'R2 数据（Pages 代理）',
    dataRelease: result.release,
    dataNotice: result.source === 'proxy-fallback'
      ? proxyNotice
      : '',
    dataError: result.error?.message || String(result.error || ''),
  };
}

export async function fetchCodex(meta, { signal, force = false, afterCurrent = false, checkMeta = false, ready } = {}) {
  signal?.throwIfAborted();
  if (meta.id === COMMUNITY_CODEX_ID) {
    const snapshot = await communitySource.load({ signal, force, afterCurrent, checkMeta });
    signal?.throwIfAborted();
    syncCommunityAliases(snapshot.entryAliases);
    return normalizeCodex(snapshot, meta);
  }
  const key = meta.id || meta.dataUrl;
  if (state.codexCache.has(key)) return waitForCodex(state.codexCache.get(key), key, signal);
  const progress = {};
  const request = { controller: new AbortController(), consumers: 0, settled: false, progress };
  const requestSignal = request.controller.signal;
  const load = (async () => {
    let data;
    let sourceMeta = meta;
    let shouldCache = true;
    try {
      if (meta.dataUrl) {
        data = await fetchJson(meta.dataUrl, 'no-store', requestSignal, progress);
      } else {
        // 即使上游误给 503 附上长缓存，用户重试也要真的发请求。成功书仍共享原请求与缓存。
        const cache = failedCodexReads.has(key) ? 'reload' : 'default';
        const result = await fetchDataJsonResult(`${meta.id}.json`, { signal: requestSignal, cache, ready, progress });
        data = result.data;
        sourceMeta = releaseMeta(meta, result);
      }
    } catch (ex) {
      requestSignal.throwIfAborted();
      if (!meta.fallbackDataUrl) throw ex;
      console.warn(ex);
      shouldCache = false;
      const fallbackPath = localDataPath(meta.fallbackDataUrl);
      data = fallbackPath
        ? await fetchDataJson(fallbackPath, { signal: requestSignal, progress })
        : await fetchJson(meta.fallbackDataUrl, 'default', requestSignal, progress);
      sourceMeta = {
        ...meta,
        sourceDataUrl: meta.dataUrl,
        dataUrl: '',
        assetBaseUrl: '',
        assetPathMode: 'codex',
        dataStatus: '发布回退数据',
        dataNotice: externalNotice,
        dataError: ex.message || String(ex),
        version: meta.fallbackVersion || meta.version || data.version,
      };
    }
    requestSignal.throwIfAborted();
    // JSON 解析、逐条整理和构造视图分开做。最后一个消费者离开后不再继续整理旧书。
    const codex = await normalizeLoadedCodex(data, sourceMeta, requestSignal);
    requestSignal.throwIfAborted();
    return { codex, shouldCache };
  })();
  const cached = load.then(
    ({ codex, shouldCache }) => {
      request.settled = true;
      request.codex = codex;
      if (state.codexCache.get(key) === cached) {
        failedCodexReads.delete(key);
        if (!shouldCache) state.codexCache.delete(key);
      }
      return codex;
    },
    error => {
      request.settled = true;
      if (state.codexCache.get(key) === cached) {
        if (!requestSignal.aborted && !meta.dataUrl) failedCodexReads.add(key);
        state.codexCache.delete(key);
      }
      throw error;
    },
  );
  codexLoads.set(cached, request);
  state.codexCache.set(key, cached);
  return waitForCodex(cached, key, signal);
}

export async function fetchJson(url, cache = 'default', signal, progress) {
  if (progress) progress.transfer = {};
  return fetch(url, { cache, ...(signal ? { signal } : {}) }).then(r => {
    if (!r.ok) throw new Error(`Failed to load codex: ${url}`);
    return bookBody(r, progress?.transfer).json();
  });
}

function localDataPath(url) {
  const match = String(url || '').match(/^\/?data\/(.+)$/);
  return match ? match[1] : '';
}

// 定义在 initial-codex.js：首屏数据预热要在主模块图下完之前用它，那里不能依赖 state。
export { codexMatches };

export function findCodexMeta(id) {
  return state.codexes.find(c => codexMatches(c, id));
}

// 历史、屏蔽名单和跨书样张只能使用当前来源，不能把旧标题、旧分级当成最新数据。
export function loadedSourceCodex(id) {
  if (id === COMMUNITY_CODEX_ID) {
    const latest = communitySource.peek({ fresh: true });
    // 拉取失败时源会主动清空；即使视图尚在刷新也不能退回上次的公开列表。
    if (!latest || latest.communityStamp !== state.codex?.communityStamp) return latest;
    if (state.codex?.id !== id || state.codex._communityPending) return latest;
  }
  for (const book of [state.codex, state.browseCodex]) {
    if (book?.id === id && !book._head && book.entries) return book;
  }
  return codexLoads.get(state.codexCache?.get(id))?.codex || null;
}

// 只在需要展示历史资料时核对来源。限流按书计，多个面板仍共享 fetchCodex 的在途请求。
export function createReferenceReader(refresh) {
  const jobs = new Map();
  let active = 0;
  function read(meta, fetch = true) {
    const book = loadedSourceCodex(meta.id);
    if (book) return { book };
    const job = jobs.get(meta.id);
    if (job || !fetch || active >= 3) return job || {};
    const request = {};
    jobs.set(meta.id, request);
    active++;
    fetchCodex(meta).then(value => {
      // 动态来源只读 communitySource.peek()。手动失效或读取失败后不可复用这里存下的快照。
      if (meta.id !== COMMUNITY_CODEX_ID) request.book = value;
    }, () => { request.failed = true; })
      .finally(() => {
        active--;
        if (jobs.get(meta.id) !== request) return;
        if (!request.failed && (meta.id === COMMUNITY_CODEX_ID || loadedSourceCodex(meta.id))) jobs.delete(meta.id);
        refresh();
      });
    return request;
  }
  return { read, retry() { for (const [id, job] of jobs) if (!job.book && job.failed) jobs.delete(id); } };
}

const cleanUpdateLabel = value => String(value || '').trim().replace(/^本次/, '');

/* 批次 id 就是该书发这批时的 version，形如 2026.9.13。解析成本地时间戳供排序和「几天前」用；
   解析不出来的（历史上出现过的非日期 version）返回 NaN，由调用方沉底，不参与日期比较。 */
function updateBatchTime(id) {
  const parts = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(String(id || ''));
  if (!parts) return NaN;
  const ts = Date.parse(`${parts[1]}-${parts[2].padStart(2, '0')}-${parts[3].padStart(2, '0')}T00:00:00`);
  return Number.isFinite(ts) ? ts : NaN;
}

export function updateFilterDefinitions(meta = {}, codex = null) {
  const definitions = [];
  const seen = new Set();
  for (const raw of Array.isArray(meta?.updateFilters) ? meta.updateFilters : []) {
    const id = String(raw?.id || '').trim();
    const label = cleanUpdateLabel(raw?.label);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    definitions.push({ id, label, latest: raw?.latest === true, time: updateBatchTime(id) });
  }
  if (!definitions.some(item => item.latest) && cleanUpdateLabel(meta?.newFilterLabel)) {
    const id = String(meta?.version || codex?.version || 'latest').trim() || 'latest';
    if (!seen.has(id)) {
      definitions.push({ id, label: cleanUpdateLabel(meta.newFilterLabel), latest: true, time: updateBatchTime(id) });
    }
  }
  /* 顺序由日期定，不吃 codexes.json 里数组的书写顺序——各书正序倒序都出现过，
     结果就是 NEW 在有的书排第一、有的书排最后。排不出日期的保持原相对次序并沉底。 */
  return definitions
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aDated = Number.isFinite(a.item.time);
      const bDated = Number.isFinite(b.item.time);
      if (aDated && bDated && a.item.time !== b.item.time) return b.item.time - a.item.time;
      if (aDated !== bDated) return aDated ? -1 : 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

export function entryMatchesUpdateFilter(entry, filter) {
  if (!entry || !filter) return false;
  const batches = Array.isArray(entry.updateBatches) ? entry.updateBatches : [];
  return batches.some(value => String(value) === filter.id) || (filter.latest && entry.isNew === true);
}

const updateCounts = new WeakMap();

export function invalidateCodexUpdateFilters(codex) {
  if (codex) updateCounts.delete(codex);
}

export function codexUpdateFilters(codex) {
  if (!codex) return [];
  const meta = findCodexMeta(codex.id) || codex;
  const definitions = updateFilterDefinitions(meta, codex);
  if (!definitions.length) return [];
  // 整本还没到齐：条数用生成时按整本数好的
  if (codex._head) {
    return definitions.map(filter => ({ ...filter, count: codex._head.updates[filter.id] || 0 })).filter(filter => filter.count > 0);
  }
  const entries = codex.entries || [];
  const previous = updateCounts.get(codex);
  if (previous?.entries === entries && previous.length === entries.length
    && previous.definitions.length === definitions.length
    && definitions.every((filter, i) => filter.id === previous.definitions[i].id
      && filter.label === previous.definitions[i].label && filter.latest === previous.definitions[i].latest)) {
    return previous.filters;
  }
  // 每条只看一遍。最新批次是批号与 isNew 的并集，同一条不能重复计数。
  const counts = new Map(definitions.map(filter => [filter.id, { ...filter, count: 0 }]));
  let newCount = 0;
  for (const entry of entries) {
    if (!entry) continue;
    const latest = entry.isNew === true;
    if (latest) newCount++;
    const ids = entry.updateBatches;
    if (!Array.isArray(ids)) continue;
    for (const id of ids.length > 1 ? new Set(ids.map(String)) : ids) {
      const filter = counts.get(String(id));
      if (filter && !(latest && filter.latest)) filter.count++;
    }
  }
  const filters = [...counts.values()].filter(filter => {
    if (filter.latest) filter.count += newCount;
    return filter.count > 0;
  });
  updateCounts.set(codex, { entries, length: entries.length, definitions, filters });
  return filters;
}

export function resolveUpdateFilter(codex, requested) {
  const value = String(requested || '').trim();
  if (!value || !codex) return '';
  const filters = codexUpdateFilters(codex);
  if (value === 'latest') return filters.find(filter => filter.latest)?.id || '';
  return filters.some(filter => filter.id === value) ? value : '';
}

export function resolveEntryNote(rawNote, templates) {
  if (rawNote == null || rawNote === '') return '';
  if (typeof rawNote === 'string') return rawNote;
  if (!Array.isArray(templates)) return '';
  if (Number.isInteger(rawNote)) {
    const tpl = templates[rawNote];
    if (typeof tpl === 'string') return tpl;
    if (Array.isArray(tpl) && tpl.length === 1 && typeof tpl[0] === 'string') return tpl[0];
    return '';
  }
  if (Array.isArray(rawNote) && rawNote.length >= 1 && Number.isInteger(rawNote[0])) {
    const tpl = templates[rawNote[0]];
    const args = rawNote.slice(1);
    if (Array.isArray(tpl) && tpl.length === args.length + 1) {
      let out = '';
      for (let i = 0; i < tpl.length; i += 1) {
        out += String(tpl[i] ?? '');
        if (i < args.length) out += String(args[i] ?? '');
      }
      return out;
    }
  }
  return '';
}

function codexFields(data, meta) {
  const codex = {
    ...data,
    id: meta.id || data.id,
    type: meta.type || data.type || 'codex',
    title: meta.title || data.title || data.id || meta.id,
    version: meta.version || data.version || '',
    author: meta.author || data.author || '',
    nsfw: Boolean(meta.nsfw || data.nsfw),
    assetBaseUrl: stripTrailingSlash(meta.assetBaseUrl || meta.baseUrl || data.assetBaseUrl || ''),
    assetPathMode: meta.assetPathMode || data.assetPathMode || (meta.dataUrl ? 'relative' : 'codex'),
    dataUrl: meta.dataUrl || data.dataUrl || '',
    sourceDataUrl: meta.sourceDataUrl || data.sourceDataUrl || meta.dataUrl || data.dataUrl || '',
    fallbackDataUrl: meta.fallbackDataUrl || data.fallbackDataUrl || '',
    dataStatus: meta.dataStatus || data.dataStatus || (meta.dataUrl ? '外部源' : '本地数据'),
    dataNotice: meta.dataNotice || data.dataNotice || '',
    dataError: meta.dataError || data.dataError || '',
    dataRelease: meta.dataRelease || data.dataRelease || '',
    source: meta.source || data.source || '',
    contributors: meta.contributors || data.contributors || [],
    links: meta.links || data.links || [],
    aliases: meta.aliases || data.aliases || [],
    hasOriginal: meta.hasOriginal ?? data.hasOriginal ?? false,
    originalSections: meta.originalSections ?? data.originalSections ?? [],
    exampleModel: String(meta.exampleModel ?? data.exampleModel ?? '').trim(),
    cover: meta.cover ?? data.cover ?? '',
    coverCodexId: meta.coverCodexId ?? data.coverCodexId ?? '',
    coverRev: meta.coverRev ?? data.coverRev ?? '',
    coverCardRev: meta.coverCardRev ?? data.coverCardRev ?? '',
    coverFraming: meta.coverFraming ?? data.coverFraming ?? null,
  };
  delete codex.noteTemplates;
  return codex;
}

export function normalizeCodex(data, meta = {}) {
  const codex = codexFields(data, meta);
  const noteTemplates = Array.isArray(data.noteTemplates) ? data.noteTemplates : null;
  codex.entries = (data.entries || []).map((entry, i) => normalizeEntry(entry, codex, i, noteTemplates));
  return finishCodex(codex, data);
}

async function normalizeLoadedCodex(data, meta, signal) {
  if (!(data.entries?.length >= 1000)) return normalizeCodex(data, meta);
  await yieldToInput(signal);
  const codex = codexFields(data, meta);
  const templates = Array.isArray(data.noteTemplates) ? data.noteTemplates : null;
  codex.entries = new Array(data.entries.length);
  await inBatches(data.entries, (entry, i) => {
    codex.entries[i] = normalizeEntry(entry, codex, i, templates);
  }, signal);
  return finishCodex(codex, data);
}

function finishCodex(codex, data) {
  codex.entryCount = Number(codex.entryCount || codex.entries.length);
  codex.imagedCount = Number(codex.imagedCount || codex.entries.filter(hasEntryImage).length);
  if (Array.isArray(data.categoryOrder)) codex.categoryOrder = normalizeCategoryOrder(data.categoryOrder);
  else delete codex.categoryOrder;
  codex.tree = sortCategoryTree(data.tree || buildTreeFromEntries(codex.entries), codex.categoryOrder);
  return codex;
}

export function normalizeEntry(entry, codex, index, noteTemplates = null) {
  const images = normalizeImageList(entry);
  const primary = images[entry.communityId ? entry.coverIndex || 0 : 0];
  const normalized = {
    ...entry,
    id: String(entry.id || `${codex.id}-${index + 1}`),
    title: String(entry.title || ''),
    path: Array.isArray(entry.path) ? entry.path : [],
    tags: stripNaiDefaultTags(entry.tags || entry.rawTags || ''),
    negative: String(entry.negative || ''),
    updateBatches: Array.isArray(entry.updateBatches)
      ? [...new Set(entry.updateBatches.map(String).filter(Boolean))]
      : [],
    characterPrompts: normalizeCharacterPrompts(entry.characterPrompts),
    note: resolveEntryNote(entry.note, noteTemplates),
    image: entry.image || primary?.path || '',
    original: entry.original || primary?.original || primary?.path || '',
    images,
  };
  if (entry.communityId) {
    const { tags, negative, characterPrompts } = normalized;
    normalized.communityPromptDefaults = entry.communityPromptDefaults || { tags, negative, characterPrompts };
    Object.assign(normalized, communityImagePrompts(normalized.communityPromptDefaults, primary));
  }
  return normalized;
}

export function normalizeCharacterPrompts(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  value.forEach((raw, index) => {
    const item = typeof raw === 'string' ? { prompt: raw } : raw;
    if (!item || typeof item !== 'object') return;
    const prompt = String(item.prompt || item.positive || item.char_caption || '').trim();
    const negative = String(item.negative || item.uc || '').trim();
    if (!prompt && !negative) return;
    out.push({
      label: String(item.label || `char${index + 1}`).trim() || `char${index + 1}`,
      prompt,
      negative,
    });
  });
  return out;
}

export function normalizeImageList(entry) {
  // 单图法典大多已写好封面路径，不必给每条单独建 Set、查重及重排。
  const only = entry.images?.[0];
  if (!entry.communityId && entry.image && (!entry.images?.length
    || (entry.images.length === 1 && only?.path === entry.image
      && only.negative == null && !('characterPrompts' in only)))) {
    const original = entry.original || only?.original;
    const explicit = only?._hasOriginal;
    return [{
      ...only, path: entry.image, original: original || entry.image,
      _hasOriginal: entry.original ? explicit !== false : Boolean(explicit === undefined ? original : explicit),
      rawTag: stripNaiDefaultTags(only?.rawTag || only?.rawTags || ''),
    }];
  }
  const out = [];
  const seen = new Set();
  const add = (image, toFront = false) => {
    if (!image) return;
    const item = typeof image === 'string' ? { path: image } : image;
    const path = item.path || item.image || item.url || item.src;
    if (!path || (!entry.communityId && seen.has(path))) return;
    seen.add(path);
    const hasOriginal = item._hasOriginal === undefined
      ? Boolean(item.original)
      : Boolean(item._hasOriginal);
    const normalized = {
      ...item,
      path,
      original: item.original || path,
      _hasOriginal: hasOriginal,
    };
    const rawTag = entry.communityId ? (item.rawTag ?? item.rawTags) : (item.rawTag || item.rawTags || '');
    if (rawTag != null) normalized.rawTag = stripNaiDefaultTags(rawTag);
    /* 套图逐图负面 / 角色词只存与顶层不同的，缺省即与顶层相同；所以只在数据里真有时才保留字段。 */
    if (item.negative != null) normalized.negative = String(item.negative);
    if (Array.isArray(item.characterPrompts)) normalized.characterPrompts = normalizeCharacterPrompts(item.characterPrompts);
    else delete normalized.characterPrompts;
    if (toFront) out.unshift(normalized);
    else out.push(normalized);
  };
  for (const image of entry.images || []) add(image);
  if (entry.image && !seen.has(entry.image)) {
    add({
      path: entry.image,
      original: entry.original || entry.image,
      _hasOriginal: Boolean(entry.original),
    }, true);
  }
  if (entry.image && out.length) {
    const primaryIndex = entry.communityId ? entry.coverIndex || 0 : out.findIndex(image => image.path === entry.image);
    if (!entry.communityId && primaryIndex > 0) out.unshift(out.splice(primaryIndex, 1)[0]);
    const primary = out[entry.communityId ? primaryIndex : 0];
    // 社区绘集保留逐图标记，同一缩略图路径可以对应不同的上传文件。
    if (!entry.communityId && entry.original && primary?.path === entry.image) {
      primary.original = entry.original;
      // 来源文件可留作资产备份，但显式禁用的原图能力不能被顶层路径恢复。
      primary._hasOriginal = !(entry.images || []).some(item =>
        item?._hasOriginal === false
        && (item.path || item.image || item.url || item.src) === entry.image);
    }
  }
  if (!out.length && entry.original) {
    add({ path: entry.original, original: entry.original, _hasOriginal: true });
  }
  return out;
}

export function buildTreeFromEntries(entries) {
  const root = new Map();
  for (const entry of entries) {
    let node = root;
    for (const name of entry.path || []) {
      if (!node.has(name)) node.set(name, { name, count: 0, children: new Map() });
      const cur = node.get(name);
      cur.count++;
      node = cur.children;
    }
  }
  const toList = map => [...map.values()].map(n => ({
    name: n.name,
    count: n.count,
    children: toList(n.children),
  }));
  return toList(root);
}

export function codexStatusLabel(c) {
  if (c?.dataStatus) return c.dataStatus;
  if (c?.dataUrl) return '外部源';
  if (c?.fallbackDataUrl) return '发布回退数据';
  return '本地数据';
}

export function codexStatusClass(c) {
  const label = codexStatusLabel(c);
  if (label.includes('快照') || label.includes('失败')) return 'warn';
  if (label.includes('外部') || label.includes('R2')) return 'remote';
  return 'local';
}

// 只翻译程序生成的两种数据源提示，站务说明与法典内容保持原文。
const proxyNotice = 'R2 公网直连失败，已通过 Pages Functions 读取同一发布版本';
const externalNotice = '外部数据源加载失败，已使用当前 R2 发布中的回退数据';
export function codexStatusTitle(c) {
  if (c?.dataNotice) return c.dataNotice === proxyNotice || c.dataNotice === externalNotice ? uiText(c.dataNotice) : c.dataNotice;
  if (c?.dataRelease) return uiMsg('当前读取 R2 发布：{0}', c.dataRelease);
  if (c?.dataUrl) return uiMsg('当前读取外部源：{0}', c.dataUrl);
  if (c?.sourceDataUrl && c?.fallbackDataUrl) return uiMsg('外部源：{0}\n发布回退数据：{1}', c.sourceDataUrl, c.fallbackDataUrl);
  if (c?.fallbackDataUrl) return uiMsg('发布回退数据：{0}', c.fallbackDataUrl);
  if (getDataSource().mode === 'r2') return uiText('当前读取 R2 数据发布层');
  if (getDataSource().mode === 'proxy') return uiText('当前通过 Pages Functions 读取 R2 数据发布层');
  return uiText('当前读取本地数据');
}

export function notifyCodexDataStatus(c) {
  if (!c?.dataNotice || c.id === 'community') return;
  const key = `data:${c.id}:${c.dataStatus}:${c.dataError || c.dataNotice}`;
  if (state.sourceNoticesShown.has(key)) return;
  state.sourceNoticesShown.add(key);
  toast(codexStatusTitle(c), '!');
}

import { state } from './state.js';
import { stripTrailingSlash } from './utils.js';
import { hasEntryImage } from './media.js';
import { toast } from './feedback.js';
import { fetchDataJson, fetchDataJsonBatch, fetchDataJsonResult, getDataSource, hasReleaseFile } from '../data-source.js';
import { normalizeCategoryOrder, sortCategoryTree } from './category-order.js';
import { stripNaiDefaultTags } from './nai-default-tags.js';
import { codexMatches } from './initial-codex.js';
import { COMMUNITY_CODEX_ID, communityImagePrompts, communitySource, withCommunityCodex } from './community-codex.js';

const EMPTY_ABOUT = { links: [], tips: [], credits: [] };
const codexLoads = new WeakMap(); // 共享 Promise → 请求与消费者；取消一个视图不打断其它视图

/* 这三个 JSON 走的是 release 锁定地址（data-source.js 把 baseUrl 拼成 .../releases/<release>/，
   服务端对 release 路径发 immutable），内容不可能就地变——发布新数据 = 指针换 release = 换 URL。
   所以这里**不能再压 no-store**：那等于每次进站都重下一遍恒定不变的内容，纯浪费首屏时间。
   新鲜度由 current.json 指针保证（initializeDataSource 对它固定 no-store），
   且 fetchSourceResult 在回退/降级链路上仍会强制 no-store，安全网没动。 */
export async function loadBootstrapData() {
  const [indexResult, mediaResult, aboutResult] = await fetchDataJsonBatch([
    { path: 'codexes.json' },
    { path: 'media.json', fallbackValue: {} },
    { path: 'about.json', fallbackValue: EMPTY_ABOUT },
  ]);
  return {
    codexes: withCommunityCodex(indexResult.data, { localEdition: globalThis.document?.body?.classList.contains('local-edition') }),
    media: mediaResult.data || {},
    about: aboutResult.data || EMPTY_ABOUT,
  };
}

function waitForCodex(promise, key, signal) {
  const load = codexLoads.get(promise);
  if (load) load.consumers += 1;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', abort);
      if (load && --load.consumers === 0 && !load.settled) {
        if (state.codexCache.get(key) === promise) state.codexCache.delete(key);
        load.controller.abort();
      }
      callback(value);
    };
    const abort = () => finish(reject, signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    promise.then(value => finish(resolve, value), error => finish(reject, error));
    if (signal?.aborted) abort();
  });
}

export async function fetchCodex(meta, { signal, force = false, afterCurrent = false } = {}) {
  signal?.throwIfAborted();
  if (meta.id === COMMUNITY_CODEX_ID) {
    const snapshot = await communitySource.load({ signal, force, afterCurrent });
    signal?.throwIfAborted();
    return normalizeCodex(snapshot, meta);
  }
  const key = meta.id || meta.dataUrl;
  if (state.codexCache.has(key)) return waitForCodex(state.codexCache.get(key), key, signal);
  const request = { controller: new AbortController(), consumers: 0, settled: false };
  const requestSignal = request.controller.signal;
  const load = (async () => {
    let data;
    let sourceMeta = meta;
    let shouldCache = true;
    try {
      if (meta.dataUrl) {
        data = await fetchJson(meta.dataUrl, 'no-store', requestSignal);
      } else {
        const result = await fetchDataJsonResult(`${meta.id}.json`, { signal: requestSignal });
        data = result.data;
        if (result.source === 'r2') {
          sourceMeta = { ...meta, dataStatus: 'R2 数据', dataRelease: result.release };
        } else if (result.source === 'proxy' || result.source === 'proxy-fallback') {
          sourceMeta = {
            ...meta,
            dataStatus: result.source === 'proxy-fallback' ? 'R2 代理回退' : 'R2 数据（Pages 代理）',
            dataRelease: result.release,
            dataNotice: result.source === 'proxy-fallback'
              ? 'R2 公网直连失败，已通过 Pages Functions 读取同一发布版本'
              : '',
            dataError: result.error?.message || String(result.error || ''),
          };
        }
      }
    } catch (ex) {
      requestSignal.throwIfAborted();
      if (!meta.fallbackDataUrl) throw ex;
      console.warn(ex);
      shouldCache = false;
      const fallbackPath = localDataPath(meta.fallbackDataUrl);
      data = fallbackPath
        ? await fetchDataJson(fallbackPath, { signal: requestSignal })
        : await fetchJson(meta.fallbackDataUrl, 'default', requestSignal);
      sourceMeta = {
        ...meta,
        sourceDataUrl: meta.dataUrl,
        dataUrl: '',
        assetBaseUrl: '',
        assetPathMode: 'codex',
        dataStatus: '发布回退数据',
        dataNotice: '外部数据源加载失败，已使用当前 R2 发布中的回退数据',
        dataError: ex.message || String(ex),
        version: meta.fallbackVersion || meta.version || data.version,
      };
    }
    requestSignal.throwIfAborted();
    return { codex: normalizeCodex(data, sourceMeta), shouldCache };
  })();
  const cached = load.then(
    ({ codex, shouldCache }) => {
      request.settled = true;
      if (!shouldCache && state.codexCache.get(key) === cached) state.codexCache.delete(key);
      return codex;
    },
    error => {
      request.settled = true;
      if (state.codexCache.get(key) === cached) state.codexCache.delete(key);
      throw error;
    },
  );
  codexLoads.set(cached, request);
  state.codexCache.set(key, cached);
  return waitForCodex(cached, key, signal);
}

export async function fetchCodexOpening(meta, { signal } = {}) {
  signal?.throwIfAborted();
  if (!meta?.id || meta.id === COMMUNITY_CODEX_ID || meta.dataUrl) return null;
  const openingPath = `opening/${meta.id}.json`;
  try {
    const exists = await hasReleaseFile(openingPath, { signal });
    if (exists === false) return null;
    const result = await fetchDataJsonResult(openingPath, { signal });
    const data = result?.data;
    if (!data || data.openingSchema !== 1 || !Array.isArray(data.entries) || !data.entries.length) return null;
    let sourceMeta = meta;
    if (result.source === 'r2') {
      sourceMeta = { ...meta, dataStatus: 'R2 数据', dataRelease: result.release };
    } else if (result.source === 'proxy' || result.source === 'proxy-fallback') {
      sourceMeta = {
        ...meta,
        dataStatus: result.source === 'proxy-fallback' ? 'R2 代理回退' : 'R2 数据（Pages 代理）',
        dataRelease: result.release,
        dataNotice: result.source === 'proxy-fallback'
          ? 'R2 公网直连失败，已通过 Pages Functions 读取同一发布版本'
          : '',
        dataError: result.error?.message || String(result.error || ''),
      };
    }
    const codex = normalizeCodex(data, sourceMeta);
    codex._opening = true;
    codex.openingAccessView = data.openingAccessView && typeof data.openingAccessView === 'object' ? data.openingAccessView : null;
    // 只认花枝鱼轮换规则的日期表；旧数据的 openingFeaturedByDay 是随机抽签结果，读了会先显示旧人选再跳。
    codex.openingFeaturedSchedule = data.openingFeaturedSchedule && typeof data.openingFeaturedSchedule === 'object' ? data.openingFeaturedSchedule : null;
    if (data.openingFeaturedEntries && typeof data.openingFeaturedEntries === 'object') {
      const noteTemplates = Array.isArray(data.noteTemplates) ? data.noteTemplates : null;
      const normalizedFeatured = {};
      for (const [id, rawEntry] of Object.entries(data.openingFeaturedEntries)) {
        if (rawEntry && typeof rawEntry === 'object') {
          normalizedFeatured[id] = normalizeEntry(rawEntry, codex, codex.entries.length, noteTemplates);
        }
      }
      codex.openingFeaturedEntries = normalizedFeatured;
      // 把当天的「今日画师」放进开场词条池，这样权限/个人屏蔽与 pinFeatured 走完全同一套逻辑，
      // 既能零跳动置顶，也不会把其余 90 天的候选画师混进首屏列表。
      const now = new Date();
      const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
      const todayId = codex.openingFeaturedSchedule?.[dayKey];
      if (todayId && normalizedFeatured[todayId] && !codex.entries.some(e => e.id === todayId)) {
        codex.entries.unshift(normalizedFeatured[todayId]);
      }
    }
    if (Array.isArray(data.openingStyleTree)) {
      codex._openingStyle = true;
      codex.styleTree = data.openingStyleTree;
      codex.styleDivision = 'style';
      Object.defineProperty(codex, 'displayTree', {
        configurable: true,
        get() {
          const editing = typeof document !== 'undefined' && Boolean(document.body?.classList?.contains('edit-mode'));
          return !editing && this.styleTree ? this.styleTree : this.tree;
        },
      });
    }
    return codex;
  } catch (ex) {
    if (signal?.aborted) throw ex;
    return null;
  }
}

export async function fetchJson(url, cache = 'default', signal) {
  return fetch(url, { cache, ...(signal ? { signal } : {}) }).then(r => {
    if (!r.ok) throw new Error(`Failed to load codex: ${url}`);
    return r.json();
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

export function codexUpdateFilters(codex) {
  if (!codex) return [];
  const meta = findCodexMeta(codex.id) || codex;
  return updateFilterDefinitions(meta, codex)
    .map(filter => ({
      ...filter,
      count: (codex.entries || []).filter(entry => entryMatchesUpdateFilter(entry, filter)).length,
    }))
    .filter(filter => filter.count > 0);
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

export function normalizeCodex(data, meta = {}) {
  const noteTemplates = Array.isArray(data.noteTemplates) ? data.noteTemplates : null;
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
    coverFraming: meta.coverFraming ?? data.coverFraming ?? null,
  };
  delete codex.noteTemplates;
  codex.entries = (data.entries || []).map((entry, i) => normalizeEntry(entry, codex, i, noteTemplates));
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
  const out = [];
  const seen = new Set();
  const add = (image, toFront = false) => {
    if (!image) return;
    const item = typeof image === 'string' ? { path: image } : { ...image };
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

export function codexStatusTitle(c) {
  if (c?.dataNotice) return c.dataNotice;
  if (c?.dataRelease) return `当前读取 R2 发布：${c.dataRelease}`;
  if (c?.dataUrl) return `当前读取外部源：${c.dataUrl}`;
  if (c?.sourceDataUrl && c?.fallbackDataUrl) return `外部源：${c.sourceDataUrl}\n发布回退数据：${c.fallbackDataUrl}`;
  if (c?.fallbackDataUrl) return `发布回退数据：${c.fallbackDataUrl}`;
  if (getDataSource().mode === 'r2') return '当前读取 R2 数据发布层';
  if (getDataSource().mode === 'proxy') return '当前通过 Pages Functions 读取 R2 数据发布层';
  return '当前读取本地数据';
}

export function notifyCodexDataStatus(c) {
  if (!c?.dataNotice) return;
  const key = `data:${c.id}:${c.dataStatus}:${c.dataError || c.dataNotice}`;
  if (state.sourceNoticesShown.has(key)) return;
  state.sourceNoticesShown.add(key);
  toast(c.dataNotice);
}

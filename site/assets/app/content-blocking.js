import { t as uiText } from './ui-language.js';
import { state } from './state.js';
import { inBatches, yieldToInput } from './view-work.js';
import { findCodexMeta } from './data.js';
import { atlasFavoriteStorageKeys, canonicalizeAtlasStorageKey, createCodexLookup, ATLAS_FAVORITE_OWNER_MIGRATIONS } from './favorites-backup-core.js';
import { createStorageCoordinator, writeStorageTransaction } from './storage-coordinator.js';
import {
  STYLE_CODEX_ID, artistOf, artistNameOf, artistStylesVersion, loadArtistStyles, mayHaveStyle, styleBookEntry,
  subscribeArtistStyles,
} from './artist-style.js';
import {
  BLOCKING_STORAGE_KEY, BLOCKING_WORD_LIMIT, BLOCKING_ENTRY_LIMIT,
  normalizeBlockedWord, normalizeBlockingPreferences, validSpecimenKeys,
  compileBlockedWords, positiveBlockingFields, matchBlockedWord,
} from './content-blocking-core.js';

export const BLOCKING_LOCK_KEY = BLOCKING_STORAGE_KEY + ':lock';
export const BLOCKING_SIGNAL_KEY = BLOCKING_STORAGE_KEY + ':signal';
const coordinator = createStorageCoordinator({ lockKey: BLOCKING_LOCK_KEY, signalKey: BLOCKING_SIGNAL_KEY });
let preferences = normalizeBlockingPreferences(null);
let readError = '';
let installedRaw;
let compiled = [];
let hiddenKeys = new Set();
const migratingSources = new Set(ATLAS_FAVORITE_OWNER_MIGRATIONS.map(rule => rule.sourceCodexId));
let hiddenEntryIds = null;
let hiddenArtistsVersion = 0;
let hiddenArtists = null;   // null = 待算；画风数据加载后才能把清单里的例图认到画师
let entryMatches = new WeakMap();
let revision = 0;
let lookupSource = null;
let lookup = null;
const listeners = new Set();
let sequence = 0;

function sameWords(a, b) {
  return a.length === b.length && a.every((word, i) => word === b[i]);
}

function install(value, prepared) {
  const next = normalizeBlockingPreferences(value);
  if (!sameWords(preferences.words, next.words)) {
    const reusable = prepared?.revision === revision && sameWords(prepared.words, next.words);
    compiled = reusable ? prepared.rules : compileBlockedWords(next.words);
    entryMatches = reusable ? prepared.matches : new WeakMap();
  }
  preferences = next;
  hiddenKeys = new Set(preferences.entries.flatMap(recordKeys));
  hiddenEntryIds = null;
  hiddenArtists = null;
  revision++;
}

export function blockingRevision() {
  return revision;
}

/* v5 画师词典一位画师只出一张卡，屏蔽也按画师算：清单里记着这位画师的任意一张例图，
   其它例图一起屏蔽，后来新增的来源也算在内。画风串和没确认身份的词条仍按单张卡片。 */
function recordKeys(record) {
  return [record.key, ...(record.specimens || [])];
}

function recordArtist(record) {
  const prefix = STYLE_CODEX_ID + ':';
  for (const key of recordKeys(record)) {
    const artist = key.startsWith(prefix) ? artistOf({ id: key.slice(prefix.length) }) : null;
    if (artist) return artist;
  }
  return null;
}

function isArtistHidden(entry) {
  const version = artistStylesVersion();
  if (!version) return false;
  if (hiddenArtistsVersion !== version) hiddenArtists = null;
  hiddenArtistsVersion = version;
  hiddenArtists ??= new Set(preferences.entries.map(recordArtist).filter(Boolean));
  return hiddenArtists.size > 0 && hiddenArtists.has(artistOf(entry));
}

function readPreferences(storage, skipUnchanged = false) {
  let raw;
  try { raw = storage.getItem(BLOCKING_STORAGE_KEY); }
  catch { return { error: uiText('屏蔽清单无法读取：浏览器不允许本站读取数据，在浏览器设置里允许后重试') }; }
  if (skipUnchanged && raw === installedRaw && !readError) return { ok: true, unchanged: true };
  if (raw === null) return { ok: true, raw, next: normalizeBlockingPreferences(null) };
  let value;
  try { value = JSON.parse(raw); }
  catch { return { error: uiText('屏蔽清单无法读取，原数据已保留；刷新页面后重试') }; }
  if (value?.version !== 1) return { error: uiText('屏蔽清单来自更新版本，刷新页面后重试') };
  // 归一化只用于合法清单；不能把损坏字段裁掉后当成空底本保存。
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || (value.enabled !== undefined && typeof value.enabled !== 'boolean')
      || !Array.isArray(value.words) || value.words.length > BLOCKING_WORD_LIMIT
      || value.words.some(word => typeof word !== 'string' || !normalizeBlockedWord(word) || normalizeBlockedWord(word).length > 80)
      || !Array.isArray(value.entries) || value.entries.length > BLOCKING_ENTRY_LIMIT
      || value.entries.some(item => !item || typeof item !== 'object'
        || typeof item.key !== 'string' || !item.key || item.key.length > 500
        || ['codexId', 'title', 'codexTitle', 'rating'].some(key => item[key] !== undefined && typeof item[key] !== 'string')
        || (item.specimens !== undefined && !validSpecimenKeys(item.specimens))
        || (item.path !== undefined && (!Array.isArray(item.path) || item.path.some(part => typeof part !== 'string'))))) {
    return { error: uiText('屏蔽清单无法读取，原数据已保留；刷新页面后重试') };
  }
  return { ok: true, raw, next: normalizeBlockingPreferences(value) };
}

export function loadContentBlocking({ notify = false, skipUnchanged = false } = {}) {
  let result;
  try { result = readPreferences(localStorage, skipUnchanged); }
  catch { result = { error: uiText('屏蔽清单无法读取：浏览器不允许本站读取数据，在浏览器设置里允许后重试') }; }
  if (result.unchanged) return result;
  const previousError = readError;
  readError = result.error || '';
  // 未知版本或坏数据不覆盖已核实的规则，也不能把首次读失败伪装成空清单。
  if (result.ok) {
    installedRaw = result.raw;
    install(result.next);
  }
  if (notify && (result.ok || previousError !== readError)) notifyListeners();
  return result;
}

// 结果栏只关心是否有规则，换书和搜索时无需归并画师、复制整份隐藏清单。
export function getBlockingStatus() {
  return { enabled: preferences.enabled, hasRules: Boolean(preferences.words.length || preferences.entries.length),
    ...(readError && { error: readError }) };
}

export function getBlockedWords() {
  return [...preferences.words];
}

/* 旧清单里同一位画师的几条合成一条给界面看，条数和「恢复」都按画师算；存储里的原记录不动。 */
export function getBlockingPreferences() {
  const seen = new Set();
  const entries = preferences.entries.filter(item => {
    const artist = recordArtist(item);
    if (!artist) return true;
    if (seen.has(artist)) return false;
    seen.add(artist);
    return true;
  });
  return { ...preferences, words: getBlockedWords(), entries: entries.map(item => ({ ...item })) };
}

export function subscribeContentBlocking(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notifyListeners() {
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.warn('[content-blocking] 订阅者出错', error); }
  }
}

subscribeArtistStyles(() => {
  if (!preferences.enabled || !hiddenKeys.size) return;
  // 画风资料迟到时只有画师记录的覆盖范围会变。无关的加载不能拦掉正在拖动的素材。
  for (const key of hiddenKeys) {
    if (key.startsWith(STYLE_CODEX_ID + ':')) {
      revision++;
      notifyListeners();
      return;
    }
  }
});

export function receiveBlockingStorage(event) {
  try {
    if (event.storageArea !== localStorage || (event.key !== null && event.key !== BLOCKING_STORAGE_KEY)) return;
  } catch { return; }
  if (event.key === null || event.newValue === null) coordinator.release();
  loadContentBlocking({ notify: true, skipUnchanged: true });
}

function matchWord(entry, rules, matches) {
  if (!matches.has(entry)) matches.set(entry, matchBlockedWord(positiveBlockingFields(entry), rules));
  return matches.get(entry);
}

// 页面和本机清单仍对应原规则时，先在锁外准备下一份缓存。提交必须以锁内读到的清单为准。
async function prepareWords(next) {
  const scope = state.blockingCandidates;
  const entries = scope && scope.codex === state.codex ? scope.entries : state.codex?.entries;
  if (!next?.enabled || !next.words.length || !entries || entries.length < 256) return;
  const reuse = sameWords(next.words, preferences.words);
  if (reuse && preferences.enabled) return;
  const rules = reuse ? compiled : compileBlockedWords(next.words);
  const matches = reuse ? entryMatches : new WeakMap();
  const snapshot = { rules, matches, words: next.words, revision };
  await inBatches(entries, entry => matchWord(entry, rules, matches));
  await yieldToInput();
  return snapshot;
}

async function save(apply) {
  const prepared = await prepareWords(apply(preferences).next);
  const result = await coordinator.run((storage, fence) => {
    const read = readPreferences(storage);
    if (!read.ok) return { ok: false, reason: 'read', ...read };
    const changed = apply(read.next);
    if (changed.error) return { ok: false, ...changed };
    const next = normalizeBlockingPreferences(changed.next);
    const raw = JSON.stringify(next);
    const saved = writeStorageTransaction(storage, [
      { key: BLOCKING_STORAGE_KEY, value: raw },
      { key: BLOCKING_SIGNAL_KEY, value: JSON.stringify({
        rev: ++sequence, ...(fence ? { epoch: fence.epoch, nonce: fence.nonce } : {}),
      }) },
    ]);
    if (!saved.ok) return saved;
    readError = '';
    installedRaw = raw;
    install(next, prepared);
    notifyListeners();
    return { ok: true, written: true, key: changed.key, artist: changed.artist };
  });
  if (!result.ok) {
    if (result.reason === 'read') loadContentBlocking({ notify: true, skipUnchanged: true });
    const error = typeof result.error === 'string' ? result.error
      : result.reason === 'lock' ? uiText('另一个标签页正在修改屏蔽清单，重试一次')
        : result.reason === 'rollback' ? uiText('屏蔽清单未保存，刷新页面检查清单后重试')
          : result.reason === 'quota' ? uiText('屏蔽清单未保存：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试')
            : uiText('屏蔽清单未保存：浏览器不允许本站保存数据，在浏览器设置里允许后重试');
    return { ...result, error };
  }
  return { ok: true, ...(result.key ? { key: result.key } : {}), ...(result.artist ? { artist: result.artist } : {}) };
}

function catalog() {
  if (!lookup || lookupSource !== state.codexes) {
    lookupSource = state.codexes;
    lookup = createCodexLookup(state.codexes || []);
    hiddenEntryIds = null;
  }
  return lookup;
}

export function contentBlockingKeys(entry, sourceId = entry?._srcCodexId || state.codex?.id) {
  if (!sourceId || !entry?.id) return [];
  return atlasFavoriteStorageKeys({ codexId: sourceId, entryId: entry.id }, catalog());
}

export function invalidateBlockingEntry(entry) {
  if (entry) entryMatches.delete(entry);
  revision++;
}

function explicitlyHidden(entry, sourceId) {
  const books = catalog();
  const meta = books.byAnyId.get(sourceId);
  // 只按清单规模建索引。原册中不改 ID 的条目先排除不可能命中的，仍以完整兼容键判断。
  // 路由别名、跨册迁移和动态合图都走原路径，不能缓存社区更新之前的结论。
  if (meta && meta.id === sourceId && !meta.entryAliases && !migratingSources.has(sourceId)) {
    if (!hiddenEntryIds) {
      hiddenEntryIds = new Set();
      for (const key of hiddenKeys) {
        hiddenEntryIds.add(key.slice(key.indexOf(':') + 1));
        try { hiddenEntryIds.add(canonicalizeAtlasStorageKey(key, books).entryId); }
        catch { /* 旧清单中不规范的键只能按原值核对。 */ }
      }
    }
    if (!hiddenEntryIds.has(entry.id)) return false;
  }
  return contentBlockingKeys(entry, sourceId).some(key => hiddenKeys.has(key));
}

export async function prepareBlocking(entries, codex, signal) {
  if (!entries || !preferences.enabled || !compiled.length) return;
  await inBatches(entries, entry => matchWord(entry, compiled, entryMatches), signal);
  await yieldToInput(signal);
}

export function contentBlockReason(entry) {
  if (!entry || !preferences.enabled) return null;
  if (hiddenKeys.size) {
    if (isArtistHidden(entry)) return { type: 'artist' };
    if (explicitlyHidden(entry, entry._srcCodexId || state.codex?.id)) return { type: 'entry' };
  }
  if (!compiled.length) return null;
  const word = matchWord(entry, compiled, entryMatches);
  return word ? { type: 'word', word } : null;
}

export function isContentBlocked(entry) { return Boolean(contentBlockReason(entry)); }

export async function hideContentEntry(entry) {
  const keys = contentBlockingKeys(entry);
  if (!keys.length) return { error: uiText('无法识别这张卡片的来源，刷新后重试') };
  const source = findCodexMeta(entry._srcCodexId || state.codex?.id) || state.codex;
  const record = { key: keys[0], codexId: source?.id || '', title: entry.title,
    codexTitle: source?.title || '', rating: entry.rating || entry.level || '', path: entry._srcPath || entry.path || [] };
  if (mayHaveStyle(entry) && !artistOf(entry)) await loadArtistStyles();
  const artist = artistOf(entry);
  if (artist) {
    // 记规范姓名那条的键：它不随首图来源替换而变，过渡来源的例图以后删掉，清单仍认得这位画师。
    const canonical = styleBookEntry(artist.canonicalEntryId);
    const artistKeys = [artist.canonicalEntryId, artist.entryId, ...artist.otherIds].map(id => `${STYLE_CODEX_ID}:${id}`);
    record.key = artistKeys[0];
    record.specimens = [...new Set(artistKeys)].slice(1);
    record.title = canonical?.title || artistNameOf(entry) || entry.title;
  }
  return save(current => {
    if (artist ? current.entries.some(item => recordArtist(item) === artist)
      : current.entries.some(item => recordKeys(item).some(key => keys.includes(key)))) {
      return { error: artist ? uiText('这位画师已在屏蔽清单中') : uiText('这张卡片已在屏蔽清单中') };
    }
    if (current.entries.length >= BLOCKING_ENTRY_LIMIT) return { error: uiText('已达到 5000 张卡片上限，在「屏蔽管理」里恢复部分卡片后重试') };
    return { next: { ...current, entries: [record, ...current.entries] }, key: record.key, artist: artist ? record.title : '' };
  });
}

/* 旧清单可能分别记着同一位画师的几张例图，恢复时一起移除，否则画师仍被剩下那条屏蔽。 */
export function restoreContentEntry(key) {
  return save(current => {
    const target = current.entries.find(item => item.key === key);
    const artist = target ? recordArtist(target) : null;
    return { next: { ...current, entries: current.entries.filter(item => item.key !== key
      && !(artist && recordArtist(item) === artist)) } };
  });
}

export async function addBlockedWords(input) {
  const words = String(input || '').split(/[\n,，]+/).map(normalizeBlockedWord).filter(Boolean);
  if (!words.length) return { error: uiText('填写要屏蔽的词或短语') };
  if (words.some(word => word.length > 80)) return { error: uiText('每个词或短语最多 80 个字符') };
  return save(current => {
    const all = [...new Set([...current.words, ...words])];
    if (all.length > BLOCKING_WORD_LIMIT) return { error: uiText('最多添加 100 个屏蔽词，移除部分词后重试') };
    if (all.length === current.words.length) return { error: uiText('这些词已在屏蔽清单中') };
    return { next: { ...current, words: all } };
  });
}

export function removeBlockedWord(word) {
  return save(current => ({ next: { ...current, words: current.words.filter(item => item !== word) } }));
}
export function setContentBlockingEnabled(enabled) {
  return save(current => ({ next: { ...current, enabled: Boolean(enabled) } }));
}

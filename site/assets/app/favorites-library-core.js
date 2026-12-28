import { t as uiText } from './ui-language.js';
/* 收藏库纯逻辑。身份只委托 V1 core；这里不读取 DOM 或浏览器存储。 */
import {
  FAVORITES_BACKUP_FORMAT,
  FAVORITES_BACKUP_LIMITS,
  FavoritesBackupError,
  canonicalizeAtlasStorageKey,
  communityFavoriteKeys,
  createCodexLookup,
  createFavoritesBackup,
  createFavoritesRestorePlan,
  parseFavoritesBackup,
} from './favorites-backup-core.js';

export const FAVORITES_LIBRARY_STORAGE_KEY = 'fadian-favs-v2';
export const FAVORITES_CLOUD_MIRROR_KEY = 'fadian-favs-cloud';
export const FAVORITES_ACCOUNT_SCOPE_KEY = FAVORITES_CLOUD_MIRROR_KEY + ':scope';
export const GUEST_RECOVERIES_KEY = FAVORITES_CLOUD_MIRROR_KEY + ':guest-recoveries';
export const guestLibraryKey = index => FAVORITES_CLOUD_MIRROR_KEY + ':guest' + (index ? ':' + index : '');
export const LIBRARY_STORAGE_KEY = FAVORITES_LIBRARY_STORAGE_KEY;
export const FAVORITES_LIBRARY_FORMAT = 'novelai-tag-favorites-library';
export const FAVORITES_LIBRARY_VERSION = 2;
export const FAVORITES_LIBRARY_LIMITS = Object.freeze({
  maxFolders: 100,
  maxFolderName: 20,
  maxItems: FAVORITES_BACKUP_LIMITS.maxTotalItems,
  maxSnapshots: 800,
  maxBytes: 2 * 1024 * 1024,
});
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const iso = value => {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  // 本站写出的 UTC 时间中，每月前 28 日能直接确认是规范值。月末、闰日和旧格式交回 Date。
  if (typeof value === 'string' && value.length === 24
      && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|1\d|2[0-8])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
function text(value, max) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(CONTROL_RE, '');
  return cleaned.length <= max ? cleaned : [...cleaned].slice(0, max).join('');
}
const bytes = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).length;
const NOTE_SEPARATOR = '\n\n---\n\n';

function itemNoteParts(item) {
  const note = typeof item.note === 'string' ? item.note : '';
  // 只信与正文完全对应的冲突记录。普通原文可以含分隔符，不能靠拆正文猜来源；
  // 用户另行编辑 note 后也不能让已过期的片段覆盖新原文。
  if (Array.isArray(item.noteParts) && item.noteParts.length > 1
      && item.noteParts.every(part => typeof part === 'string' && part !== '')
      && new Set(item.noteParts).size === item.noteParts.length
      && item.noteParts.join(NOTE_SEPARATOR) === note) return [...item.noteParts];
  return note ? [note] : [];
}

function mergeItemNotes(target, incoming) {
  const parts = [...new Set([...itemNoteParts(target), ...itemNoteParts(incoming)])];
  target.note = parts.join(NOTE_SEPARATOR);
  if (parts.length > 1) target.noteParts = parts;
  else delete target.noteParts;
}

/* 预制收藏夹：每个收藏库只播种一次，靠 presetsSeeded 记账。用户删掉或改名后不再补回；
   已有同名夹子直接跳过。播种是运行时策略，只由 store 在建库/载入时调用，迁移与备份解析保持纯净。 */
export const PRESET_FOLDERS = Object.freeze([
  Object.freeze({ id: 'fd_preset_character', name: '角色' }),
  Object.freeze({ id: 'fd_preset_style', name: '画风' }),
  Object.freeze({ id: 'fd_preset_pose', name: '动作' }),
  Object.freeze({ id: 'fd_preset_scene', name: '场景' }),
  Object.freeze({ id: 'fd_preset_reference', name: '素材参考' }),
]);
export const PRESET_FOLDERS_VERSION = 1;

export class FavoritesLibraryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FavoritesLibraryError';
    this.code = code;
    this.details = details;
  }
}

// 注销时两份库可能合不下。原游客库留在原槽位，索引只记数量、库身份和时间；
// 以后暂存游客库改用下一个槽位，不会覆盖还没导出的本机资料。
export function parseGuestRecoveries(raw) {
  if (raw === null) return [];
  const entries = JSON.parse(raw);
  if (!Array.isArray(entries) || entries.some((entry, i) => entry?.index !== i || !entry.libraryId
      || !Number.isSafeInteger(entry.items) || !Number.isSafeInteger(entry.folders) || !iso(entry.at))) {
    throw new FavoritesLibraryError('CORRUPT', uiText('本机暂存的游客收藏无法读取。'));
  }
  return entries;
}
const fail = (code, message, details) => { throw new FavoritesLibraryError(code, message, details); };

export function newLibraryId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    if (globalThis.crypto?.getRandomValues) {
      return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
        .map(value => value.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* 受限浏览器仍可保留本地身份；库 ID 不是同步凭证。 */ }
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000)
    .toString(16).padStart(8, '0')).join('');
}

export function canonicalLibraryKey(key, codexes = []) {
  const item = canonicalizeAtlasStorageKey(key, codexes);
  return item.codexId + ':' + item.entryId;
}

export function validateFolderName(value, folders = [], exceptId = '') {
  if (typeof value !== 'string' || !value.trim()) fail('FOLDER_NAME_EMPTY', uiText('填写收藏夹名称'));
  const name = value.trim();
  if (CONTROL_RE.test(name)) {
    CONTROL_RE.lastIndex = 0;
    fail('FOLDER_NAME_CONTROL', uiText('收藏夹名称含有不可用字符，换个名称。'));
  }
  CONTROL_RE.lastIndex = 0;
  if ([...name].length > FAVORITES_LIBRARY_LIMITS.maxFolderName) {
    fail('FOLDER_NAME_LONG', uiText('收藏夹名称最多 20 个字'));
  }
  if (folders.some(folder => folder.id !== exceptId && folder.name === name)) {
    fail('FOLDER_NAME_DUPLICATE', uiText('已有同名收藏夹'));
  }
  return name;
}

function normalizeSnapshot(value) {
  if (!isRecord(value)) return undefined;
  // 第一阶段只采集，禁止用 snap 渲染或鉴权；分级与下架始终回 access.js 当前来源判断。
  const result = {
    title: text(value.title, 512), tags: text(value.tags, 400),
    image: text(value.image, 2048),
    w: Number.isFinite(value.w) && value.w > 0 ? Math.min(value.w, 100000) : 0,
    h: Number.isFinite(value.h) && value.h > 0 ? Math.min(value.h, 100000) : 0,
    rating: text(value.rating, 32), srcTitle: text(value.srcTitle, 256),
    rev: typeof value.rev === 'number' && Number.isFinite(value.rev) ? value.rev : text(value.rev, 128),
  };
  return result;
}

export function normalizeLibrary(value, { codexes = [], now = new Date(), strictKeys = false } = {}) {
  const source = isRecord(value) ? value : {};
  const lookup = createCodexLookup(codexes);
  const result = {
    format: FAVORITES_LIBRARY_FORMAT, version: FAVORITES_LIBRARY_VERSION,
    libraryId: text(source.libraryId, 128) || newLibraryId(),
    updatedAt: iso(Number.isSafeInteger(source.updatedAt) ? new Date(source.updatedAt) : source.updatedAt) || iso(now),
    folders: [], items: [], memberships: [],
  };
  if (source.migratedFrom === 'v1') result.migratedFrom = 'v1';
  if (source.communityMigrated === true) result.communityMigrated = true;
  if (Number.isInteger(source.presetsSeeded) && source.presetsSeeded > 0) result.presetsSeeded = source.presetsSeeded;
  const itemMap = new Map();
  for (const raw of Array.isArray(source.items) ? source.items : []) {
    if (!isRecord(raw)) {
      if (strictKeys) corruptDocument();
      continue;
    }
    let key;
    try { key = canonicalLibraryKey(raw.key, lookup); } catch (error) {
      if (strictKeys) corruptDocument();
      if (error instanceof FavoritesBackupError) continue;
      throw error;
    }
    const item = { key, addedAt: iso(raw.addedAt), note: '' };
    if (Array.isArray(raw.noteParts) && raw.noteParts.length > 1) mergeItemNotes(item, raw);
    else if (typeof raw.note === 'string') item.note = raw.note;
    const importedAt = iso(raw.importedAt);
    if (importedAt) item.importedAt = importedAt;
    const snap = normalizeSnapshot(raw.snap);
    if (snap) item.snap = snap;
    if (!itemMap.has(key)) itemMap.set(key, item);
    else {
      const old = itemMap.get(key);
      mergeItemNotes(old, item);
      if (!old.snap && item.snap) old.snap = item.snap;
      if (!old.addedAt && item.addedAt) old.addedAt = item.addedAt;
      if (!old.importedAt && item.importedAt) old.importedAt = item.importedAt;
    }
  }
  result.items = [...itemMap.values()];
  if (result.items.length > FAVORITES_LIBRARY_LIMITS.maxItems) {
    fail('TOO_MANY_ITEMS', uiText('收藏总数不能超过 30000 条'));
  }
  const folderIdMap = new Map();
  const names = new Map();
  const usedIds = new Set();
  const sourceFolders = Array.isArray(source.folders) ? source.folders : [];
  const sortedFolders = sourceFolders.map((folder, index) => ({ folder, index }))
    .sort((a, b) => {
      const order = item => Number.isInteger(item.folder?.order) && item.folder.order >= 0
        ? item.folder.order : item.index;
      return order(a) - order(b) || a.index - b.index;
    });
  for (const { folder: raw, index } of sortedFolders) {
    if (!isRecord(raw)) continue;
    const name = text(raw.name, FAVORITES_LIBRARY_LIMITS.maxFolderName).trim();
    if (!name) continue;
    if (names.has(name)) {
      if (typeof raw.id === 'string' && !folderIdMap.has(raw.id)) folderIdMap.set(raw.id, names.get(name));
      continue;
    }
    let id = typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.id)
      && raw.id !== '_unsorted' ? raw.id : 'fd_restored_' + index;
    if (usedIds.has(id)) {
      let suffix = index;
      while (usedIds.has('fd_restored_' + suffix)) suffix++;
      id = 'fd_restored_' + suffix;
    }
    usedIds.add(id);
    if (typeof raw.id === 'string' && !folderIdMap.has(raw.id)) folderIdMap.set(raw.id, id);
    names.set(name, id);
    result.folders.push({
      id, name, coverItemId: '', order: result.folders.length,
      createdAt: iso(raw.createdAt) || result.updatedAt,
    });
  }
  if (result.folders.length > FAVORITES_LIBRARY_LIMITS.maxFolders) fail('TOO_MANY_FOLDERS', uiText('收藏夹最多 100 个'));
  const relations = new Set();
  for (const raw of Array.isArray(source.memberships) ? source.memberships : []) {
    if (!isRecord(raw)) continue;
    let itemKey;
    try { itemKey = canonicalLibraryKey(raw.itemKey, lookup); } catch { continue; }
    const folderId = folderIdMap.get(raw.folderId);
    const pair = JSON.stringify([itemKey, folderId]);
    if (!itemMap.has(itemKey) || !folderId || relations.has(pair)) continue;
    relations.add(pair);
    result.memberships.push({ itemKey, folderId, addedAt: iso(raw.addedAt) || result.updatedAt });
  }
  return result;
}

function corruptDocument() {
  fail('CORRUPT', uiText('收藏数据无法读取，先导出备份再恢复。'));
}

/* 本机存储里的 V2 文档。store 载入和跨网址找回共用同一套判定。 */
export function parseStoredLibraryDocument(raw, codexes = []) {
  let value;
  try { value = JSON.parse(raw); } catch { corruptDocument(); }
  if (!value || value.format !== FAVORITES_LIBRARY_FORMAT || value.version !== 2
      || typeof value.libraryId !== 'string' || !value.libraryId
      || !Array.isArray(value.items) || !Array.isArray(value.folders) || !Array.isArray(value.memberships)) {
    corruptDocument();
  }
  // 同一遍完成严格身份检查和归一。脏字段可修复，身份错误必须整库拒写。
  return normalizeLibrary(value, { codexes, strictKeys: true });
}

export function libraryKeys(library) {
  return (library?.items || []).map(item => item.key);
}

// V1 只记录身份。容量紧张时不补这次生成的逐项导入时间，已有的时间和备注原样保留。
function fitLegacyDates(library, existing) {
  if (!library.items.length) return library;
  const candidate = { ...library, migratedFrom: 'v1', communityMigrated: true, folders: [...library.folders] };
  seedPresetFolders(candidate);
  if (bytes(candidate) > FAVORITES_LIBRARY_LIMITS.maxBytes) {
    for (const item of library.items) if (!existing?.has(item.key)) delete item.importedAt;
  }
  return library;
}

export function migrateV1Favorites(atlasKeys = [], { codexes = [], now = new Date(), libraryId } = {}) {
  if (isRecord(atlasKeys) && atlasKeys.version === 2) return normalizeLibrary(atlasKeys, { codexes, now });
  return fitLegacyDates(normalizeLibrary({
    libraryId, updatedAt: iso(now),
    items: [...atlasKeys].map(key => ({ key, addedAt: null, importedAt: iso(now), note: '' })),
  }, { codexes, now }));
}

export function mergeCommunityFavorites(library, communityIds = [], { codexes = [], now = new Date(), freshV1 = false } = {}) {
  const existing = new Set(libraryKeys(library));
  const items = communityFavoriteKeys(communityIds).filter(key => !existing.has(key))
    .map(key => ({ key, addedAt: null, importedAt: iso(now), note: '' }));
  const merged = normalizeLibrary({ ...library, items: [...library.items, ...items] }, { codexes, now });
  return items.length ? fitLegacyDates(merged, freshV1 ? null : existing) : merged;
}

function unifiedBackup(backup, codexes) {
  // 先沿用旧格式校验；新旧两处都记过同一投稿时只保留一个收藏身份。
  const legacy = createFavoritesRestorePlan({ backup, codexes, mode: 'replace' }).next;
  const refs = new Map(legacy.atlas.map(item => [item.codexId + ':' + item.entryId, item]));
  for (const key of communityFavoriteKeys(legacy.community)) {
    const entryId = key.slice('community:'.length);
    refs.set(key, { codexId: 'community', entryId });
  }
  return { ...backup, favorites: { atlas: [...refs.values()], community: [] } };
}

export function createFolder(library, name, { id = 'fd_' + newLibraryId(), now = new Date() } = {}) {
  const validated = validateFolderName(name, library.folders);
  if (library.folders.length >= FAVORITES_LIBRARY_LIMITS.maxFolders) fail('TOO_MANY_FOLDERS', uiText('收藏夹最多 100 个'));
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || id === '_unsorted'
      || library.folders.some(folder => folder.id === id)) fail('FOLDER_ID', uiText('收藏夹没能创建，重试一次。'));
  const folder = { id, name: validated, coverItemId: '', order: library.folders.length, createdAt: iso(now) };
  library.folders.push(folder);
  return folder;
}

export function seedPresetFolders(library, { now = new Date() } = {}) {
  if (Number.isInteger(library.presetsSeeded) && library.presetsSeeded >= PRESET_FOLDERS_VERSION) return 0;
  let created = 0;
  for (const preset of PRESET_FOLDERS) {
    if (library.folders.length >= FAVORITES_LIBRARY_LIMITS.maxFolders) break;
    if (library.folders.some(folder => folder.name === preset.name)) continue;
    const id = library.folders.some(folder => folder.id === preset.id) ? 'fd_' + newLibraryId() : preset.id;
    createFolder(library, preset.name, { id, now });
    created++;
  }
  library.presetsSeeded = PRESET_FOLDERS_VERSION;
  return created;
}

export function renameFolder(library, id, name) {
  const folder = library.folders.find(item => item.id === id);
  if (!folder) fail('FOLDER_MISSING', uiText('这个收藏夹已删除，选择另一个收藏夹。'));
  folder.name = validateFolderName(name, library.folders, id);
  return folder;
}

export function deleteFolder(library, id) {
  const folder = library.folders.find(item => item.id === id);
  if (!folder) fail('FOLDER_MISSING', uiText('这个收藏夹已删除，选择另一个收藏夹。'));
  const memberships = library.memberships.filter(item => item.folderId === id);
  library.folders = library.folders.filter(item => item.id !== id);
  library.folders.forEach((item, index) => { item.order = index; });
  library.memberships = library.memberships.filter(item => item.folderId !== id);
  return { folder, memberships };
}

export function addLibraryItem(library, key, { now = new Date(), snap, note = '', codexes = [] } = {}) {
  key = canonicalLibraryKey(key, codexes);
  const existing = library.items.find(item => item.key === key);
  if (existing) return existing;
  if (library.items.length >= FAVORITES_LIBRARY_LIMITS.maxItems) fail('TOO_MANY_ITEMS', uiText('收藏总数不能超过 30000 条'));
  const item = { key, addedAt: iso(now), note: typeof note === 'string' ? note : '' };
  const snapshot = normalizeSnapshot(snap);
  if (snapshot) item.snap = snapshot;
  library.items.push(item);
  return item;
}

export function removeLibraryItems(library, keys) {
  const selected = new Set(keys);
  const items = library.items.filter(item => selected.has(item.key));
  const memberships = library.memberships.filter(item => selected.has(item.itemKey));
  library.items = library.items.filter(item => !selected.has(item.key));
  library.memberships = library.memberships.filter(item => !selected.has(item.itemKey));
  return { items, memberships };
}

export function setFolderMembership(library, keys, folderId, on, { now = new Date() } = {}) {
  if (!library.folders.some(folder => folder.id === folderId)) fail('FOLDER_MISSING', uiText('这个收藏夹已删除，选择另一个收藏夹。'));
  const selected = new Set(keys);
  const available = new Set(libraryKeys(library));
  // 目标项在另一页被取消收藏时拒绝，避免勾选成功却实际未归类。
  if ([...selected].some(key => !available.has(key))) fail('ITEM_MISSING', uiText('部分收藏已移除，重新选择后再整理。'));
  let changed = 0;
  if (on) {
    const members = new Set(library.memberships.filter(item => item.folderId === folderId).map(item => item.itemKey));
    for (const itemKey of selected) {
      if (members.has(itemKey)) continue;
      library.memberships.push({ itemKey, folderId, addedAt: iso(now) });
      changed++;
    }
  } else {
    library.memberships = library.memberships.filter(item => {
      if (item.folderId !== folderId || !selected.has(item.itemKey)) return true;
      changed++;
      return false;
    });
  }
  return changed;
}

export function trimLibraryToBudget(library, maxBytes = FAVORITES_LIBRARY_LIMITS.maxBytes) {
  const candidates = library.items.filter(item => item.snap).sort((a, b) =>
    (Date.parse(a.addedAt) || 0) - (Date.parse(b.addedAt) || 0) || compareText(a.key, b.key));
  let trimmed = 0;
  while (candidates.length - trimmed > FAVORITES_LIBRARY_LIMITS.maxSnapshots) {
    delete candidates[trimmed++].snap;
  }
  let json = JSON.stringify(library);
  let size = bytes(json);
  const beforeBytesTrim = trimmed;
  // 逐项字节差不受其它字段影响，避免 800 次整库 stringify。
  while (size > maxBytes && trimmed < candidates.length) {
    const item = candidates[trimmed++];
    const removedBytes = bytes(JSON.stringify(item.snap)) + bytes(',"snap":');
    delete item.snap;
    size -= removedBytes;
  }
  if (trimmed !== beforeBytesTrim) {
    json = JSON.stringify(library);
    size = bytes(json);
  }
  // 同一份满库从 32 位备用 ID 换到 36 位 UUID，额外的连字符不能挤掉用户内容。
  // 仅在这 4 字节内把本机更新时间等值存成毫秒。内存和导出仍为 ISO 字符串。
  if (size > maxBytes && size <= maxBytes + 4 && maxBytes === FAVORITES_LIBRARY_LIMITS.maxBytes
      && library.libraryId?.length === 36 && Number.isFinite(Date.parse(library.updatedAt))) {
    json = JSON.stringify({ ...library, updatedAt: Date.parse(library.updatedAt) });
    size = bytes(json);
  }
  return { trimmed, bytes: size, overBudget: size > maxBytes, json };
}

export function createLibraryBackup({ library, communityIds = [], codexes = [], exportedAt = new Date() } = {}) {
  const normalized = mergeCommunityFavorites(normalizeLibrary(library, { codexes }), communityIds, { codexes });
  const backup = createFavoritesBackup({ atlasKeys: libraryKeys(normalized), codexes, exportedAt });
  const byKey = new Map(normalized.items.map(item => [item.key, item]));
  return {
    ...backup, version: 2, libraryId: normalized.libraryId, updatedAt: normalized.updatedAt,
    ...(normalized.migratedFrom ? { migratedFrom: normalized.migratedFrom } : {}),
    favorites: {
      atlas: backup.favorites.atlas.map(ref => {
        const { key, ...metadata } = byKey.get(ref.codexId + ':' + ref.entryId);
        return { ...ref, ...metadata };
      }),
      community: backup.favorites.community,
    },
    folders: normalized.folders,
    memberships: normalized.memberships,
  };
}

export function parseLibraryBackup(value, codexes = []) {
  if (typeof value !== 'string') throw new FavoritesBackupError('INVALID_JSON', uiText('备份内容必须是 JSON 文本'));
  if (bytes(value) > FAVORITES_BACKUP_LIMITS.maxFileBytes) throw new FavoritesBackupError('FILE_TOO_LARGE', uiText('备份文件不能超过 3 MB'));
  let raw;
  try { raw = JSON.parse(value.charCodeAt(0) === 0xfeff ? value.slice(1) : value); } catch {
    throw new FavoritesBackupError('INVALID_JSON', uiText('无法解析收藏备份 JSON'));
  }
  const isV2 = raw?.version === 2 && raw?.format === FAVORITES_BACKUP_FORMAT;
  const base = unifiedBackup(parseFavoritesBackup(isV2 ? JSON.stringify({ ...raw, version: 1 }) : value, codexes), codexes);
  if (!isV2) return {
    ...base, library: migrateV1Favorites(base.favorites.atlas.map(item => item.codexId + ':' + item.entryId), { codexes }),
  };
  if (!Array.isArray(raw.folders) || !Array.isArray(raw.memberships)) {
    throw new FavoritesBackupError('INVALID_LIBRARY', uiText('备份缺少收藏夹或归属列表'));
  }
  for (const folder of raw.folders) {
    if (!isRecord(folder) || typeof folder.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(folder.id)
        || folder.id === '_unsorted') throw new FavoritesBackupError('INVALID_FOLDER', uiText('备份中的收藏夹标识无效'));
    validateFolderName(folder.name);
  }
  const sourceItems = raw.favorites.atlas.map(item => ({
    ...item, key: item.codexId + ':' + item.entryId,
  }));
  const lookup = createCodexLookup(codexes);
  const rawKeys = new Set(sourceItems.map(item => canonicalLibraryKey(item.key, lookup)));
  for (const ref of base.favorites.atlas) {
    const key = ref.codexId + ':' + ref.entryId;
    if (!rawKeys.has(key)) {
      sourceItems.push({ key, addedAt: null, note: '' });
      rawKeys.add(canonicalLibraryKey(key, lookup));
    }
  }
  const rawFolderIds = new Set(raw.folders.map(folder => folder.id));
  if (rawFolderIds.size !== raw.folders.length) throw new FavoritesBackupError('INVALID_FOLDER', uiText('备份中的收藏夹标识重复'));
  for (const relation of raw.memberships) {
    if (!isRecord(relation) || !rawFolderIds.has(relation.folderId)
        || !rawKeys.has(canonicalLibraryKey(relation.itemKey, lookup))) {
      throw new FavoritesBackupError('INVALID_MEMBERSHIP', uiText('备份中的收藏夹归属无效'));
    }
  }
  const library = normalizeLibrary({
    ...raw, items: sourceItems,
  }, { codexes });
  return { ...base, version: 2, folders: library.folders, memberships: library.memberships, library };
}

// 离线覆盖时，本机社区归属继续使用本机的夹 ID。备份里同编号的夹可能已经另起了名字，
// 必须在两边的归属合到一起前重映射，之后再 normalize 已分不清它们来自哪份库。
function keepCommunityOnReplace(incoming, current, codexes) {
  const members = current.memberships.filter(row => row.itemKey.startsWith('community:'));
  const keptIds = new Set(members.map(row => row.folderId));
  const kept = current.folders.filter(folder => keptIds.has(folder.id));
  const names = new Map(kept.map(folder => [folder.name, folder.id]));
  const used = new Set([...keptIds, ...incoming.folders.map(folder => folder.id)]);
  const remap = new Map();
  let suffix = 0;
  const folders = incoming.folders.map(folder => {
    let id = names.get(folder.name);
    if (!id && keptIds.has(folder.id)) {
      do { id = 'fd_restored_' + suffix++; } while (used.has(id));
      used.add(id);
    }
    if (!id || id === folder.id) return folder;
    remap.set(folder.id, id);
    return { ...folder, id };
  });
  const imported = new Set(folders.map(folder => folder.id));
  return normalizeLibrary({
    ...incoming,
    items: [...incoming.items, ...current.items.filter(item => item.key.startsWith('community:'))],
    folders: [...folders, ...kept.filter(folder => !imported.has(folder.id))],
    memberships: [...incoming.memberships.map(row => ({ ...row, folderId: remap.get(row.folderId) || row.folderId })), ...members],
  }, { codexes });
}

export function createLibraryRestorePlan({
  backup, currentLibrary, currentCommunityIds = [], mode = 'merge', codexes = [], preserveCommunity = false,
} = {}) {
  const current = mergeCommunityFavorites(normalizeLibrary(currentLibrary, { codexes }), currentCommunityIds, { codexes });
  const legacyIds = backup?.favorites?.community;
  backup = unifiedBackup(backup, codexes);
  if (preserveCommunity) backup = {
    ...backup,
    favorites: { atlas: backup.favorites.atlas.filter(item => item.codexId !== 'community'), community: [] },
  };
  // 离线版的数量、未知书目与清空提示只算本地法典。真正落库和核验仍用完整的 nextLibrary。
  const keys = libraryKeys(current);
  const base = createFavoritesRestorePlan({
    backup, currentAtlasKeys: preserveCommunity ? keys.filter(key => !key.startsWith('community:')) : keys, mode, codexes,
  });
  let incoming = backup.library
    ? mergeCommunityFavorites(normalizeLibrary(backup.library, { codexes }), legacyIds, { codexes })
    : migrateV1Favorites(base.incoming.atlas.map(item => item.codexId + ':' + item.entryId), { codexes });
  if (preserveCommunity) incoming = {
    ...incoming,
    items: incoming.items.filter(item => !item.key.startsWith('community:')),
    memberships: incoming.memberships.filter(row => !row.itemKey.startsWith('community:')),
  };
  let nextLibrary;
  if (mode === 'replace') {
    const restored = preserveCommunity ? keepCommunityOnReplace(incoming, current, codexes) : incoming;
    nextLibrary = { ...restored, libraryId: current.libraryId, updatedAt: current.updatedAt };
    // V1 没有时间与备注；重复恢复同一旧备份保留已导入条目的元数据。
    if (backup.version === 1) {
      const existing = new Map(current.items.map(item => [item.key, item]));
      nextLibrary.items = restored.items.map(item => existing.has(item.key) ? { ...existing.get(item.key) } : item);
    }
    if (current.migratedFrom) nextLibrary.migratedFrom = current.migratedFrom;
    if (current.presetsSeeded) nextLibrary.presetsSeeded = current.presetsSeeded;
    else delete nextLibrary.presetsSeeded;
  } else {
    nextLibrary = normalizeLibrary(current, { codexes });
    const items = new Map(nextLibrary.items.map(item => [item.key, item]));
    for (const item of incoming.items) {
      const existing = items.get(item.key);
      if (existing) {
        mergeItemNotes(existing, item);
        if (!existing.snap && item.snap) existing.snap = item.snap;
        continue;
      }
      nextLibrary.items.push(item);
      items.set(item.key, item);
    }
    const folderIds = new Map();
    for (const folder of incoming.folders) {
      const sameName = nextLibrary.folders.find(item => item.name === folder.name);
      if (sameName) { folderIds.set(folder.id, sameName.id); continue; }
      let id = folder.id;
      if (nextLibrary.folders.some(item => item.id === id)) id = 'fd_' + newLibraryId();
      const created = createFolder(nextLibrary, folder.name, { id, now: folder.createdAt });
      folderIds.set(folder.id, created.id);
    }
    // 两个输入都已规范化。按重映射后的夹 ID 去重，不为每条归属重扫整库。
    const members = new Map(nextLibrary.folders.map(folder => [folder.id, new Set()]));
    for (const row of nextLibrary.memberships) members.get(row.folderId).add(row.itemKey);
    for (const { itemKey, folderId: originalId, addedAt } of incoming.memberships) {
      const folderId = folderIds.get(originalId);
      const group = members.get(folderId);
      if (!group) fail('FOLDER_MISSING', uiText('这个收藏夹已删除，选择另一个收藏夹。'));
      if (!items.has(itemKey)) fail('ITEM_MISSING', uiText('部分收藏已移除，重新选择后再整理。'));
      if (group.has(itemKey)) continue;
      group.add(itemKey);
      nextLibrary.memberships.push({ itemKey, folderId, addedAt });
    }
    nextLibrary = normalizeLibrary(nextLibrary, { codexes });
  }
  // 本地迁移记账属于当前设备；导入旧备份不能使旧键再次参与自动迁移。
  if (current.communityMigrated) nextLibrary.communityMigrated = true;
  if (backup.version === 1) fitLegacyDates(nextLibrary, new Set(keys));
  // 文件能读不等于合并后能写。预览和锁内重算均检查完整候选库（含离线保留项），
  // 只淘汰可再生成的快照。两种模式分别判断，合并超限不能自动改为覆盖。
  if (trimLibraryToBudget(nextLibrary).overBudget) {
    fail('LIBRARY_TOO_LARGE', (mode === 'merge' ? uiText('合并') : uiText('覆盖')) + uiText('后超过本机收藏的 2 MB 上限，当前收藏未更改。'));
  }
  const folderNames = new Set(current.folders.map(folder => folder.name));
  const nextNames = new Set(nextLibrary.folders.map(folder => folder.name));
  const incomingNames = new Set(incoming.folders.map(folder => folder.name));
  const folderStats = {
    current: current.folders.length, incoming: incoming.folders.length,
    added: [...incomingNames].filter(name => !folderNames.has(name)).length,
    duplicate: [...incomingNames].filter(name => folderNames.has(name)).length,
    removed: [...folderNames].filter(name => !nextNames.has(name)).length,
    total: nextLibrary.folders.length,
  };
  return {
    ...base, nextLibrary, stats: { ...base.stats, folders: folderStats },
    hasChanges: JSON.stringify(current) !== JSON.stringify(nextLibrary)
      || JSON.stringify(base.current.community) !== JSON.stringify(base.next.community),
  };
}

function stableJson(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

// 只比较覆盖会删除或替换的旧对象；同数量换身份、改备注和改归类都需要重新确认。
// 顶层更新时间不属于损失对象，保留下来的相同对象也不使确认过期。
export function createReplaceReview({ plan, currentLibrary, nextLibrary = plan.nextLibrary } = {}) {
  const replaced = (current, next, identity) => {
    const retained = new Map(next.map(item => [identity(item), stableJson(item)]));
    return current.filter(item => retained.get(identity(item)) !== stableJson(item))
      .sort((a, b) => identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0);
  };
  const nextCommunity = new Set(plan?.next.community);
  return stableJson({
    items: replaced(currentLibrary.items, nextLibrary.items, item => item.key),
    folders: replaced(currentLibrary.folders, nextLibrary.folders, folder => folder.id),
    memberships: replaced(currentLibrary.memberships, nextLibrary.memberships,
      member => JSON.stringify([member.itemKey, member.folderId])),
    community: plan ? plan.current.community.filter(id => !nextCommunity.has(id)).sort() : [],
  });
}

// 对比实际恢复结果。合并可能把同名夹映射到现有 ID，覆盖则可能替换整个同名夹。
function restoreChanges(current, next, mode) {
  const compare = (before, after, key, differs) => {
    const prior = new Map(before.map(item => [key(item), item]));
    let added = 0, changed = 0;
    for (const item of after) {
      const id = key(item), old = prior.get(id);
      if (!old) added++;
      else if (differs(old, item)) changed++;
      prior.delete(id);
    }
    return { added, removed: prior.size, changed };
  };
  const notes = compare(current.items.filter(item => item.note), next.items.filter(item => item.note),
    item => item.key, (a, b) => a.note !== b.note);
  const folders = compare(current.folders, next.folders, folder => folder.id,
    (a, b) => a.name !== b.name || a.order !== b.order);
  const memberships = compare(current.memberships, next.memberships,
    member => JSON.stringify([member.itemKey, member.folderId]), (a, b) => a.addedAt !== b.addedAt);
  const keys = new Set(next.items.map(item => item.key));
  const destructive = mode === 'replace' && (current.items.some(item => !keys.has(item.key))
    || [notes, folders, memberships].some(group => group.removed || group.changed));
  return { notes, folders, memberships, destructive };
}

// 预览只交付界面需要的摘要，不让两份完整的候选库驻留在主线程。
// 真正恢复时，store 在写锁内重新建计划、验证覆盖损失，不能直接提交预览。
export function previewLibraryRestore({ backup, currentLibrary, currentCommunityIds, codexes, preserveCommunity }) {
  const plans = {}, errors = {};
  for (const mode of ['merge', 'replace']) {
    try {
      const plan = createLibraryRestorePlan({ backup, currentLibrary, currentCommunityIds, codexes, preserveCommunity, mode });
      const { stats, hasChanges } = plan;
      plans[mode] = { mode, stats, hasChanges, changes: restoreChanges(currentLibrary, plan.nextLibrary, mode) };
      if (mode === 'replace') plans[mode].replaceReview = createReplaceReview({ plan, currentLibrary });
    } catch (error) {
      errors[mode] = { code: error.code, message: error.message };
    }
  }
  return { plans, errors };
}

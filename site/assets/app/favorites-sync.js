import { t as uiText, uiMsg } from './ui-language.js';
/* 收藏云同步（浏览器端，不含界面）。服务端规则见 functions/_sync.js。
   本机另存一份云端状态的精简镜像（CLOUD_MIRROR_KEY，备注只存摘要）。每次同步：
   1. 拉取云端变化，同时写进收藏和镜像；
   2. 对比收藏和镜像，算出本机改动上传；按上传结果更新镜像，再拉一次。
   镜像只记服务端确认过的状态，页面中途关掉不会丢改动：下次对比还会算出来。
   收藏和账号切换共用 favorites-library-store 写锁，账号归属与进度不进入可导出的 V2 文档。 */

import { clearAccountHint, readAccountHint } from './account-client.js';
import {
  FAVORITES_ACCOUNT_SCOPE_KEY as ACCOUNT_SCOPE_KEY, FAVORITES_CLOUD_MIRROR_KEY, createReplaceReview,
  createLibraryBackup, createLibraryRestorePlan, normalizeLibrary, seedPresetFolders, newLibraryId,
  FAVORITES_LIBRARY_LIMITS, PRESET_FOLDERS, GUEST_RECOVERIES_KEY, guestLibraryKey, parseGuestRecoveries,
} from './favorites-library-core.js';
import { yieldToInput } from './view-work.js';

export const CLOUD_MIRROR_KEY = FAVORITES_CLOUD_MIRROR_KEY;
const savedKey = (id, storage) => id ? CLOUD_MIRROR_KEY + ':saved:' + encodeURIComponent(id)
  : guestLibraryKey(parseGuestRecoveries(storage.getItem(GUEST_RECOVERIES_KEY)).length);
export const MIRROR_FORMAT = 'novelai-tag-favorites-cloud';
export const PUSH_CHUNK = 200;

const NOTE_SEPARATOR = '\n\n---\n\n';
// 与服务端 SYNC_LIMITS 对齐，按请求 JSON 的实际 UTF-8 字节分批。
const MAX_NOTE = 20_000;
const MAX_PUSH_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const MAX_FOLDER_NAME = 20;
const MAX_ROUNDS = 5;
const MAX_PAGES = 1000;
// 服务端按账号每分钟最多接收 60 批。只按明确的 Retry-After 续传，
// 连续遭限流或始终拿不到同步锁时交还手动重试，不能变成后台轮询。
const MAX_RATE_WAITS = 5;
const MAX_LOCK_RETRIES = 20;
const DEBOUNCE_MS = 3000;
// 切回页面、重新联网时，刚同步过（且没有待传改动）就不再发请求：手机上来回切 App 会很频繁。
const RESYNC_MIN_MS = 30_000;
const LOCK_NAME = CLOUD_MIRROR_KEY + ':sync';
// 刚上传、还没拉回服务端 seq 的归属，按「比任何删除都新」处理。
const PENDING_SEQ = Number.MAX_SAFE_INTEGER;
const URLS = Object.freeze({ push: '/api/sync/push', pull: '/api/sync/pull', snapshots: '/api/sync/snapshots' });

const MESSAGES = Object.freeze({
  get NETWORK() { return uiText('收藏没同步：网络连接失败，联网后会再同步'); },
  get QUOTA() { return uiText('收藏没同步：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试'); },
  get SIGNED_OUT() { return uiText('登录已失效，重新登录后继续同步'); },
  get ACCOUNT_CHANGED() { return uiText('登录账号已切换，请重新打开账号面板'); },
  get HINT_REQUIRED() { return uiText('浏览器未能保存账号标记，收藏同步已暂停。请检查存储空间后重新登录'); },
  get LONG_NOTE() { return uiText('超长备注只保存在本机，其他收藏改动可以继续同步'); },
  get LIMIT() { return uiText('云端收藏已满，超出的改动只保存在本机。腾出空间后重试'); },
  get INCOMPLETE() { return uiText('部分收藏改动未获云端确认，仍保存在本机。请重试同步'); },
  get RATE_LIMITED() { return uiText('收藏同步请求过多，未完成的改动仍在本机，稍后重试'); },
  get LOCKED() { return uiText('另一个标签页正在同步收藏，稍后重试'); },
  get FOLDER_LIMIT() { return uiText('超过 100 个收藏夹，原有收藏仍在本机。请先导出备份，减少收藏夹后重试'); },
  get TOO_MANY_ITEMS() { return uiMsg('超过本机收藏的 {0} 条上限。请先导出备份，减少收藏后重试', FAVORITES_LIBRARY_LIMITS.maxItems); },
  get LIBRARY_TOO_LARGE() { return uiText('超过本机收藏的 2 MB 上限。请先导出备份，减少收藏、归类或缩短备注后重试'); },
  get LIBRARY() { return uiText('收藏没同步：收藏数据没能写入，刷新页面后重试'); },
  get SERVER() { return uiText('收藏没同步：同步服务暂时出错，过一会儿重试'); },
});

export class FavoritesSyncError extends Error {
  constructor(code, message = MESSAGES[code] || MESSAGES.SERVER, status = 0) {
    super(message);
    this.name = 'FavoritesSyncError';
    this.code = code;
    this.status = status;
  }
}

/* ---- 镜像 ---- */

export function noteHash(text) {
  const value = String(text || '');
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return value.length + ':' + hash.toString(36);
}

const pairKey = (key, folderId) => key + '\n' + folderId;
const pairParts = pair => { const index = pair.indexOf('\n'); return [pair.slice(0, index), pair.slice(index + 1)]; };

export function emptyMirror(userId) {
  return { format: MIRROR_FORMAT, version: 1, userId, generation: 0, cursor: 0, presetsSeeded: 0, items: {}, folders: {}, members: {} };
}

export function readMirror(storage) {
  try {
    const value = JSON.parse(storage?.getItem(CLOUD_MIRROR_KEY) || 'null');
    return validMirror(value) ? value : null;
  } catch { return null; }
}

function validMirror(value) {
  return value?.format === MIRROR_FORMAT && value.version === 1 && typeof value.userId === 'string' && !!value.userId
    && ['items', 'folders', 'members'].every(key => value[key] && typeof value[key] === 'object' && !Array.isArray(value[key]));
}

function writeMirror(storage, mirror) {
  try {
    const raw = JSON.stringify(mirror);
    storage.setItem(CLOUD_MIRROR_KEY, raw);
    if (storage.getItem(CLOUD_MIRROR_KEY) !== raw) throw new Error('mirror readback mismatch');
  } catch (error) {
    throw new FavoritesSyncError(/quota/i.test(String(error?.name)) ? 'QUOTA' : 'LIBRARY');
  }
}

// 当前库仍使用唯一的 V2 键。只有换号时才暂存整份非活动库，镜像（含游标）跟库一起移动。
// 旧版只有镜像，没有归属标记。只有有效镜像才能认领旧库，不能用刚登录的账号提示推测。
function activeAccount(storage, library) {
  const raw = storage.getItem(ACCOUNT_SCOPE_KEY);
  const scope = raw && JSON.parse(raw);
  const mirror = readMirror(storage);
  if (raw && (!scope?.owner || scope.libraryId !== library.libraryId || mirror?.userId !== scope.owner)) {
    throw new FavoritesSyncError('LIBRARY');
  }
  if (!mirror && storage.getItem(CLOUD_MIRROR_KEY) !== null) throw new FavoritesSyncError('LIBRARY');
  return { owner: scope?.owner || mirror?.userId || '', mirror, raw, guestSaved: scope?.guestSaved === true };
}

function accountWrites(owner, library, mirror, guestSaved = false) {
  return [
    { key: CLOUD_MIRROR_KEY, value: mirror ? JSON.stringify(mirror) : null },
    { key: ACCOUNT_SCOPE_KEY, value: owner ? JSON.stringify({ owner, libraryId: library.libraryId, nonce: randomOpId(), guestSaved }) : null },
  ];
}

function savedAccount(storage, id) {
  const raw = storage.getItem(savedKey(id, storage));
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (value?.owner !== id || !value.library?.libraryId || !Array.isArray(value.library.items)
      || !Array.isArray(value.library.folders) || !Array.isArray(value.library.memberships)
      || (id ? !validMirror(value.mirror) || value.mirror.userId !== id : value.mirror !== null)) {
    throw new FavoritesSyncError('LIBRARY');
  }
  return value;
}

function switchAccount(library, storage, id, deleting = false) {
  const { owner, mirror, raw, guestSaved: priorGuest } = activeAccount(storage, library);
  if (deleting) {
    if (owner && owner !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    // 注销按原约定保留本机收藏，但该账号的同步进度和身份不应再保留。
    const guest = savedAccount(storage, '')?.library;
    const writes = [...accountWrites('', library, null), { key: savedKey(id, storage), value: null }];
    if (!guest) return { writes };
    try {
      const { nextLibrary } = createLibraryRestorePlan({ mode: 'merge', currentLibrary: library,
        backup: { ...createLibraryBackup({ library: guest }), library: guest } });
      return { next: nextLibrary, writes: [...writes, { key: savedKey('', storage), value: null }] };
    } catch (error) {
      if (!['TOO_MANY_FOLDERS', 'TOO_MANY_ITEMS', 'FILE_TOO_LARGE', 'LIBRARY_TOO_LARGE'].includes(error.code)) throw error;
    }
    // 账号已经注销，不能将任何数据锁进这个账号的暂存区。直接解除当前库的归属，
    // 原游客库保留原始字节，在「收藏备份与恢复」中单独提供 JSON 下载。
    const recoveries = parseGuestRecoveries(storage.getItem(GUEST_RECOVERIES_KEY));
    recoveries.push({ index: recoveries.length, libraryId: guest.libraryId,
      items: guest.items.length, folders: guest.folders.length, at: new Date().toISOString() });
    writes.push({ key: GUEST_RECOVERIES_KEY, value: JSON.stringify(recoveries) });
    return { writes, result: { guestRecovery: true } };
  }
  if (owner === id) return { writes: owner && !raw ? accountWrites(owner, library, mirror) : [], result: { guestSaved: priorGuest } };
  const account = id && savedAccount(storage, id);
  const target = account ? id : '';
  if (!owner && !target) return {}; // 游客或旧库，必须另行确认才会建立关联。
  const saved = account || savedAccount(storage, '');
  const next = saved?.library || normalizeLibrary(null);
  if (!saved) seedPresetFolders(next);
  const guestSaved = Boolean(target) && (owner ? priorGuest
    : library.items.length > 0 || library.folders.some(folder => !unusedPreset(library, folder)));
  return {
    next, preserve: { key: savedKey(owner, storage), value: JSON.stringify({ owner, library, mirror }) },
    writes: [...accountWrites(target, next, saved?.mirror, guestSaved), { key: savedKey(target, storage), value: null }],
    result: { guestSaved, justSavedGuest: guestSaved && !owner },
  };
}

function libraryReview(library) {
  return JSON.stringify([library.libraryId, library.items, library.folders, library.memberships, library.presetsSeeded]);
}

function mirrorFolderSequence(mirror) {
  return Object.entries(mirror.folders)
    .sort(([idA, a], [idB, b]) => a.o - b.o || (idA < idB ? -1 : idA > idB ? 1 : 0))
    .map(([id]) => id);
}

/* ---- 收藏库上的小工具（直接改 commitLibrary 给的草稿） ---- */

function libraryIndex(library) {
  return {
    items: new Map(library.items.map(item => [item.key, item])),
    folders: new Map(library.folders.map(folder => [folder.id, folder])),
    pairs: new Set(library.memberships.map(member => pairKey(member.itemKey, member.folderId))),
  };
}

function orderedFolders(library) {
  return [...library.folders].sort((a, b) => a.order - b.order);
}

function mergeNotes(current, incoming) {
  if (!current) return incoming;
  if (!incoming || incoming === current) return current;
  const wrapped = NOTE_SEPARATOR + current + NOTE_SEPARATOR;
  return wrapped.includes(NOTE_SEPARATOR + incoming + NOTE_SEPARATOR) ? current : current + NOTE_SEPARATOR + incoming;
}

function setNote(item, text) {
  item.note = text;
  delete item.noteParts;
}

function uniqueName(name, folders, selfId) {
  const taken = new Set(folders.filter(folder => folder.id !== selfId).map(folder => folder.name));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const suffix = ' ' + n;
    const candidate = [...name].slice(0, MAX_FOLDER_NAME - suffix.length).join('').trimEnd() + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

// 一页可同时取消上千项。首次移除时才按两端建索引，避免每删一项都遍历全部夹归属。
function membershipIndex(library, mirror) {
  const local = new Map(library.memberships.map(m => [pairKey(m.itemKey, m.folderId), m]));
  const items = new Map(), folders = new Map();
  function track(pair) {
    const [key, id] = pairParts(pair);
    if (!items.has(key)) items.set(key, new Set());
    if (!folders.has(id)) folders.set(id, new Set());
    items.get(key).add(pair);
    folders.get(id).add(pair);
  }
  for (const pair of local.keys()) track(pair);
  for (const pair of Object.keys(mirror.members)) if (!local.has(pair)) track(pair);
  return { local, items, folders, track };
}

// 把本机一个还没同步过的收藏夹并进同名的云端收藏夹：改 ID，归属跟着走。
function adoptFolderId(library, index, folder, id) {
  const oldId = folder.id;
  index.folders.delete(oldId);
  folder.id = id;
  index.folders.set(id, folder);
  const seen = new Set();
  library.memberships = library.memberships.filter(member => {
    if (member.folderId === oldId) member.folderId = id;
    const pair = pairKey(member.itemKey, member.folderId);
    if (seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
  index.pairs = new Set(seen);
}

// 新设备播种的空白预制夹不能复活云端已删的夹。游客亲自归类、改名或新建的夹
// 属于已确认合并的本机内容，另分配未使用的 ID，连同本机归属一起上传。
function unusedPreset(library, folder) {
  return PRESET_FOLDERS.some(preset => preset.id === folder.id && preset.name === folder.name)
    && !library.memberships.some(row => row.folderId === folder.id);
}

function resolveDeletedFolder(library, index, folder) {
  if (unusedPreset(library, folder)) {
    library.folders = library.folders.filter(row => row.id !== folder.id);
    index.folders.delete(folder.id);
  } else {
    adoptFolderId(library, index, folder, 'fd_' + newLibraryId());
  }
}

// 首次合并的两个库没有共同的修改历史。先为同 ID 异名的本机夹腾出编号，再由
// applyPage 按同名合并。预制夹已经改名或分过类时，不能让云端名称覆盖本机意图。
function separateLocalFolders(draft, cloud) {
  const names = new Map(cloud.folders.map(folder => [folder.id, folder.name]));
  const used = new Set(draft.memberships.map(row => row.folderId));
  const moved = new Map();
  draft.folders = draft.folders.filter(folder => {
    if (!names.has(folder.id) || names.get(folder.id) === folder.name) return true;
    if (!used.has(folder.id) && unusedPreset(draft, folder)) return false;
    const next = 'fd_' + newLibraryId();
    moved.set(folder.id, next);
    folder.id = next;
    return true;
  });
  for (const row of draft.memberships) if (moved.has(row.folderId)) row.folderId = moved.get(row.folderId);
}

function rememberAliases(mirror, aliases) {
  let changed = false;
  for (const [key, target] of aliases) {
    const item = mirror.items[key];
    if (item && item.alias !== target) { item.alias = target; changed = true; }
  }
  return changed;
}

/* ---- 应用云端变化 ---- */

function pageRows(page) {
  return [
    ...(page.items || []).map(row => ({ kind: 'item', ...row })),
    ...(page.folders || []).map(row => ({ kind: 'folder', ...row })),
    ...(page.memberships || []).map(row => ({ kind: 'member', ...row })),
  ].sort((a, b) => a.seq - b.seq);
}

// 原地修改 library 与 mirror，返回收藏是否有变化。
export function applyPage(library, mirror, page) {
  const index = libraryIndex(library);
  const previousSequence = mirrorFolderSequence(mirror);
  const deferred = mirror.deferred || {};
  const removedItems = new Set();
  let changed = false;
  let links;
  // 镜像使用实际云端键，本机库使用已归一的键。旧键可能在超长备注整理期间单独存在。
  const localKey = key => index.items.has(key) ? key : mirror.items[key]?.alias || key;
  // 多个旧键可指向同一条本机归属。按云端实际存在的关系计数，只移除最后一份。
  let memberCounts;
  function forgetMember(pair, removeLocal) {
    if (removeLocal && !memberCounts) {
      memberCounts = new Map();
      for (const source of Object.keys(mirror.members)) {
        const [key, id] = pairParts(source);
        const target = pairKey(localKey(key), id);
        memberCounts.set(target, (memberCounts.get(target) || 0) + 1);
      }
    }
    if (memberCounts) {
      const [key, id] = pairParts(pair);
      const target = pairKey(localKey(key), id);
      const count = (memberCounts.get(target) || 0) - Number(Object.hasOwn(mirror.members, pair));
      memberCounts.set(target, count);
      if (removeLocal && !count) removeMember(target);
    }
    delete mirror.members[pair];
  }
  let aliases;
  function dropItem(key) {
    const target = localKey(key);
    if (!aliases) {
      aliases = new Map();
      for (const id of Object.keys(mirror.items)) {
        const canonical = localKey(id);
        if (canonical !== id) aliases.set(canonical, (aliases.get(canonical) || 0) + 1);
      }
    }
    if (key !== target) aliases.set(target, aliases.get(target) - 1);
    // 只有最后一个云端编号被取消，才移除整条收藏。其他编号的未迁移备注仍需保留。
    return !aliases.get(target) && (key === target || !mirror.items[target]);
  }
  function flushMemberships() {
    if (!links) return;
    // 夹子合并会整体改写归属，此前的增删必须先按原顺序落回草稿。
    library.memberships = [...links.local.values()];
    links = null;
  }
  function removeMember(pair) {
    if (!index.pairs.delete(pair)) return;
    (links ??= membershipIndex(library, mirror)).local.delete(pair);
    changed = true;
  }
  function clearMembers(row, removeLocal = true, removeAll = removeLocal) {
    if (!row.deleted && !row.clearedSeq) return;
    links ??= membershipIndex(library, mirror);
    const pairs = row.kind === 'item' ? links.items.get(row.key) : links.folders.get(row.id);
    for (const pair of pairs || []) {
      // 只清理一个云端编号时，不动其他编号或尚未上传的本机归属。
      if (row.deleted && !removeAll && !Object.hasOwn(mirror.members, pair)) continue;
      // 重新收藏只清掉云端已知的旧归属，保留还没上传或随后新增的归属。
      if (!row.deleted && !(mirror.members[pair] <= row.clearedSeq)) continue;
      forgetMember(pair, removeLocal);
    }
    if (row.kind === 'item' && row.deleted && removeAll && row.key !== localKey(row.key)) {
      for (const pair of links.items.get(localKey(row.key)) || []) removeMember(pair);
    }
  }

  function applyMember(row, pair) {
    const item = mirror.items[row.key];
    const folder = mirror.folders[row.folderId];
    if (!item || !folder) return false;
    if (row.seq <= Math.max(item.clearedSeq || 0, folder.clearedSeq || 0)) return true;
    const itemKey = localKey(row.key), localPair = pairKey(itemKey, row.folderId);
    if (!index.pairs.has(localPair) && !Object.hasOwn(mirror.members, pair)
        && index.items.has(itemKey) && index.folders.has(row.folderId)) {
      const member = { itemKey, folderId: row.folderId, addedAt: row.addedAt || new Date().toISOString() };
      if (links) links.local.set(localPair, member);
      else library.memberships.push(member);
      index.pairs.add(localPair);
      links?.track(localPair);
      changed = true;
    }
    links?.track(pair);
    if (memberCounts && !Object.hasOwn(mirror.members, pair)) {
      memberCounts.set(localPair, (memberCounts.get(localPair) || 0) + 1);
    }
    mirror.members[pair] = row.seq;
    return true;
  }

  for (const row of pageRows(page)) {
    if (row.kind === 'item') {
      const prev = mirror.items[row.key];
      const local = index.items.get(localKey(row.key));
      if (!row.deleted) {
        if (!local) {
          // 云端有、本机没有：镜像里没有说明是别的设备新收藏的；有说明本机删了还没上传，先不动。
          if (!prev) {
            const item = { key: row.key, addedAt: row.addedAt || null, note: row.note || '' };
            library.items.push(item);
            index.items.set(row.key, item);
            changed = true;
          }
        } else if (prev) {
          if (noteHash(local.note) === prev.h) {
            if (local.note !== row.note) { setNote(local, row.note || ''); changed = true; }
          } else if (noteHash(row.note) !== prev.h) {
            // 两边都改了备注：当场两段都留，下次上传写回云端。
            const merged = mergeNotes(row.note || '', local.note || '');
            if (merged !== local.note) { setNote(local, merged); changed = true; }
          }
        } else if (local.note !== row.note) {
          // 两台设备各自收藏了同一条：备注两段都留，下次上传会把合并结果写回云端。
          const merged = mergeNotes(row.note || '', local.note || '');
          if (merged !== local.note) { setNote(local, merged); changed = true; }
        }
        mirror.items[row.key] = { h: noteHash(row.note), r: row.noteRev, a: row.addedAt || null, clearedSeq: row.clearedSeq,
          ...(prev?.alias && { alias: prev.alias }) };
        clearMembers(row);
      } else {
        const remove = Boolean(prev && local && dropItem(row.key));
        clearMembers(row, Boolean(prev && local), remove);
        if (remove) {
          // 按对象记下旧项，页尾一次收拢。即使同键稍后重新加入，也不会误删新项。
          removedItems.add(local);
          index.items.delete(local.key);
          changed = true;
        }
        delete mirror.items[row.key];
      }
    } else if (row.kind === 'folder') {
      const prev = mirror.folders[row.id];
      let local = index.folders.get(row.id);
      if (!row.deleted) {
        const clash = library.folders.find(folder => folder.name === row.name && folder.id !== row.id);
        if (!local && !prev) {
          if (clash && !mirror.folders[clash.id]) {
            flushMemberships();
            adoptFolderId(library, index, clash, row.id);
          } else {
            if (clash) clash.name = uniqueName(clash.name, library.folders.filter(f => f !== clash).concat({ id: '', name: row.name }), clash.id);
            local = { id: row.id, name: row.name, coverItemId: '', order: library.folders.length, createdAt: row.createdAt || new Date().toISOString() };
            library.folders.push(local);
            index.folders.set(row.id, local);
          }
          changed = true;
        } else if (local && (!prev || local.name === prev.n) && local.name !== row.name) {
          if (clash && !mirror.folders[clash.id]) {
            // 本机新建的同名夹并进来，免得出现两个同名收藏夹。
            flushMemberships();
            library.memberships.forEach(member => { if (member.folderId === clash.id) member.folderId = row.id; });
            library.folders = library.folders.filter(folder => folder !== clash);
            index.folders.delete(clash.id);
            const seen = new Set();
            library.memberships = library.memberships.filter(member => {
              const pair = pairKey(member.itemKey, member.folderId);
              if (seen.has(pair)) return false;
              seen.add(pair);
              return true;
            });
            index.pairs = seen;
          } else if (clash) {
            clash.name = uniqueName(clash.name, library.folders.filter(f => f !== clash).concat({ id: '', name: row.name }), clash.id);
          }
          local.name = row.name;
          changed = true;
        }
        mirror.folders[row.id] = { n: row.name, o: row.order, c: row.createdAt || null, clearedSeq: row.clearedSeq };
        clearMembers(row);
      } else {
        if (prev && local) {
          library.folders = library.folders.filter(folder => folder.id !== row.id);
          index.folders.delete(row.id);
          changed = true;
        } else if (local) {
          flushMemberships();
          resolveDeletedFolder(library, index, local);
          changed = true;
        }
        delete mirror.folders[row.id];
        clearMembers(row, Boolean(prev && local));
      }
    } else {
      const pair = pairKey(row.key, row.folderId);
      const prev = Object.hasOwn(mirror.members, pair);
      delete deferred[pair];
      if (!row.deleted) {
        if (!applyMember(row, pair)) deferred[pair] = row;
      } else {
        if (prev) forgetMember(pair, true);
      }
    }
  }

  if (removedItems.size) library.items = library.items.filter(item => !removedItems.has(item));
  // 拉取按对象的最后修改序号排序。先到的归属等收藏与文件夹到齐再进入镜像，
  // 否则会把未应用的归属当成本机删掉的归属回传。分页进度与延迟归属一起保存。
  for (const [pair, row] of Object.entries(deferred)) {
    if (applyMember(row, pair) || !page.more) delete deferred[pair];
  }
  if (Object.keys(deferred).length) mirror.deferred = deferred;
  else delete mirror.deferred;
  flushMemberships();

  if (Number(page.presetsSeeded) > (Number(library.presetsSeeded) || 0)) {
    library.presetsSeeded = Number(page.presetsSeeded);
    changed = true;
  }
  mirror.presetsSeeded = Math.max(Number(mirror.presetsSeeded) || 0, Number(page.presetsSeeded) || 0);
  if (reorderFolders(library, previousSequence, mirrorFolderSequence(mirror))) changed = true;
  mirror.cursor = page.cursor;
  mirror.generation = page.generation;
  return changed;
}

// 本机没有调整过云端收藏夹的先后时，按云端的顺序排；本机新建、还没同步的排在后面。
function reorderFolders(library, previousSequence, nextSequence) {
  const current = orderedFolders(library);
  const known = new Set(nextSequence);
  const previous = new Set(previousSequence);
  const localKnown = current.filter(folder => previous.has(folder.id) && known.has(folder.id)).map(folder => folder.id);
  const previousKnown = previousSequence.filter(id => localKnown.includes(id));
  if (localKnown.join('\n') !== previousKnown.join('\n')) return false;
  const position = new Map(nextSequence.map((id, order) => [id, order]));
  const sorted = [
    ...current.filter(folder => known.has(folder.id)).sort((a, b) => position.get(a.id) - position.get(b.id)),
    ...current.filter(folder => !known.has(folder.id)),
  ];
  let changed = false;
  sorted.forEach((folder, order) => { if (folder.order !== order) { folder.order = order; changed = true; } });
  return changed || sorted.some((folder, order) => current[order] !== folder);
}

/* ---- 算出本机改动 ---- */

function randomOpId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// rejected：本次运行里云端已拒收（超出上限）的对象，不再反复上传。
export function diffLibrary(library, mirror, rejected = { items: new Set(), folders: new Set() }) {
  const index = libraryIndex(library);
  const folders = orderedFolders(library);
  const folderOps = new Map();
  const mirrorSequence = mirrorFolderSequence(mirror);
  const localKnown = folders.filter(folder => mirror.folders[folder.id]).map(folder => folder.id);
  const mirrorKnown = mirrorSequence.filter(id => index.folders.has(id));
  const reordered = localKnown.join('\n') !== mirrorKnown.join('\n');
  let nextOrder = Math.max(-1, ...Object.values(mirror.folders).map(folder => folder.o)) + 1;
  folders.forEach((folder, position) => {
    const prev = mirror.folders[folder.id];
    if (rejected.folders.has(folder.id)) return;
    if (!prev) folderOps.set(folder.id, { type: 'folder.put', id: folder.id, name: folder.name, order: nextOrder++, createdAt: folder.createdAt || null });
    else if (reordered || prev.n !== folder.name) {
      folderOps.set(folder.id, { type: 'folder.put', id: folder.id, name: folder.name, order: reordered ? position : prev.o, createdAt: folder.createdAt || prev.c || null });
    }
  });
  // 服务端按到达顺序检查容量与重名。先释放夹名和名额，再上传新对象，最后才是归属。
  // 即使拆成多批或中途断线，后面的归属也能用本机与镜像的差异重新算出。
  const ops = [];
  const deletedItems = new Set();
  const deletedFolders = new Set();
  for (const id of Object.keys(mirror.folders)) if (!index.folders.has(id)) deletedFolders.add(id);
  // 别名是同一收藏的迁移，不是用户取消。新键、完整备注与归属读回后才移除旧键。
  // 超长备注无法上传时，原云端键仍保留全文，不能以空备注替换。
  const retained = new Map(), viaAlias = new Map();
  let missingMembers;
  for (const [key, saved] of Object.entries(mirror.items)) {
    if (index.items.has(key)) continue;
    const target = saved.alias && index.items.get(saved.alias);
    if (target) {
      missingMembers ??= new Set(library.memberships.filter(row =>
        !Object.hasOwn(mirror.members, pairKey(row.itemKey, row.folderId))).map(row => row.itemKey));
      const confirmed = mirror.items[target.key];
      if (!confirmed && target.note?.length > MAX_NOTE && !viaAlias.has(target.key)) viaAlias.set(target.key, key);
      if (!confirmed || mirror.awaitingSeq || confirmed.h !== noteHash(target.note)
          || missingMembers.has(target.key) || target.note?.length > MAX_NOTE) {
        retained.set(key, target.key);
        continue;
      }
    }
    deletedItems.add(key);
  }
  for (const id of deletedFolders) ops.push({ type: 'folder.del', id });
  ops.push(...folderOps.values());
  for (const key of deletedItems) ops.push({ type: 'item.del', key });
  for (const item of library.items) {
    const prev = mirror.items[item.key];
    if (viaAlias.has(item.key)) continue;
    const note = item.note || '';
    if (!prev) {
      if (!rejected.items.has(item.key)) ops.push({ type: 'item.put', key: item.key, addedAt: item.addedAt || null, note: note.length > MAX_NOTE ? '' : note });
    } else if (!rejected.items.has(item.key) && note.length <= MAX_NOTE && prev.r >= 0 && noteHash(note) !== prev.h) {
      ops.push({ type: 'note.set', key: item.key, text: note, baseRev: prev.r });
    }
  }
  const aliasMembers = new Set();
  if (viaAlias.size) for (const pair of Object.keys(mirror.members)) {
    const [key, id] = pairParts(pair), target = retained.get(key);
    if (viaAlias.has(target)) aliasMembers.add(pairKey(target, id));
  }
  for (const member of library.memberships) {
    if (viaAlias.has(member.itemKey) && aliasMembers.has(pairKey(member.itemKey, member.folderId))) continue;
    const key = viaAlias.get(member.itemKey) || member.itemKey;
    const pair = pairKey(key, member.folderId);
    if (!Object.prototype.hasOwnProperty.call(mirror.members, pair) && !rejected.items.has(member.itemKey) && !rejected.folders.has(member.folderId)) {
      ops.push({ type: 'member.put', key, folderId: member.folderId, addedAt: member.addedAt || null });
    }
  }
  for (const pair of Object.keys(mirror.members)) {
    if (index.pairs.has(pair)) continue;
    const [key, folderId] = pairParts(pair);
    if (retained.has(key) && index.pairs.has(pairKey(retained.get(key), folderId))) continue;
    if (!deletedItems.has(key) && !deletedFolders.has(folderId)) ops.push({ type: 'member.del', key, folderId });
  }
  if ((Number(library.presetsSeeded) || 0) > (Number(mirror.presetsSeeded) || 0)) ops.push({ type: 'presets.set', version: Number(library.presetsSeeded) });
  return ops.map(op => ({ opId: randomOpId(), ...op }));
}

function* pushChunks(ops, generation) {
  const envelopeBytes = encoder.encode(JSON.stringify({ generation, ops: [] })).length;
  let chunk = [];
  let bytes = envelopeBytes;
  for (const op of ops) {
    const opBytes = encoder.encode(JSON.stringify(op)).length;
    if (chunk.length === PUSH_CHUNK || bytes + opBytes + (chunk.length ? 1 : 0) > MAX_PUSH_BYTES) {
      yield chunk;
      chunk = [];
      bytes = envelopeBytes;
    }
    bytes += opBytes + (chunk.length ? 1 : 0);
    chunk.push(op);
  }
  if (chunk.length) yield chunk;
}

const rev = result => Number.isSafeInteger(result?.noteRev) ? result.noteRev : -1;

// 上传成功后按结果更新镜像。返回本机收藏要跟着改的地方：
// 本机新建夹碰到的已删除 ID，以及云端合并过的备注。
function absorbResults(mirror, ops, results, rejected) {
  if (results.length !== ops.length) throw new FavoritesSyncError('SERVER');
  const removals = { folders: new Set(), notes: new Map() };
  const deletedItems = new Set(), deletedFolders = new Set();
  ops.forEach((op, position) => {
    const result = results[position];
    const status = result?.status;
    const ok = status === 'applied' || status === 'merged' || status === 'renamed';
    if ((!ok && status !== 'limit' && status !== 'ignored') || (result.opId && result.opId !== op.opId)) {
      throw new FavoritesSyncError('SERVER');
    }
    if (op.type === 'item.put') {
      if (ok) {
        const cloudNote = typeof result.note === 'string' ? result.note : op.note;
        mirror.items[op.key] = { h: noteHash(cloudNote), r: rev(result), a: op.addedAt };
        if (cloudNote !== op.note) removals.notes.set(op.key, { from: op.note, to: mergeNotes(cloudNote, op.note) });
      } else if (status === 'limit') rejected.items.add(op.key);
    } else if (op.type === 'note.set') {
      if (ok && mirror.items[op.key]) {
        const cloudNote = status === 'merged' && typeof result.note === 'string' ? result.note : op.text;
        mirror.items[op.key] = { ...mirror.items[op.key], h: noteHash(cloudNote), r: rev(result) };
        if (cloudNote !== op.text) removals.notes.set(op.key, { from: op.text, to: cloudNote });
      } else if (status === 'limit') rejected.items.add(op.key);
      // 其它设备刚取消收藏时，保留旧镜像直到拉回删除记录，避免下一轮误当新收藏重建。
    } else if (op.type === 'item.del') {
      delete mirror.items[op.key];
      deletedItems.add(op.key);
    } else if (op.type === 'folder.put') {
      if (ok) mirror.folders[op.id] = { n: op.name, o: op.order, c: op.createdAt };
      else if (status === 'limit') rejected.folders.add(op.id);
      else if (status === 'ignored' && result.reason === 'deleted' && !mirror.folders[op.id]) {
        // 已关联的夹沿用删除优先，由下一次拉取执行删除。未关联的夹要保留本机归属。
        removals.folders.add(op.id);
      }
    } else if (op.type === 'folder.del') {
      delete mirror.folders[op.id];
      deletedFolders.add(op.id);
    } else if (op.type === 'member.put') {
      const pair = pairKey(op.key, op.folderId);
      if (ok) mirror.members[pair] = PENDING_SEQ;
      // 父对象未建成也会收到 ignored。保留本机归属，真正的删除由下一次拉取处理。
      else delete mirror.members[pair];
    } else if (op.type === 'member.del') {
      delete mirror.members[pairKey(op.key, op.folderId)];
    } else if (op.type === 'presets.set' && ok) {
      mirror.presetsSeeded = Math.max(Number(mirror.presetsSeeded) || 0, op.version);
    }
  });
  // 一批只清理一次镜像。
  if (deletedItems.size || deletedFolders.size) {
    for (const pair of Object.keys(mirror.members)) {
      const [key, id] = pairParts(pair);
      if (deletedItems.has(key) || deletedFolders.has(id)) delete mirror.members[pair];
    }
  }
  return removals;
}

/* ---- 同步引擎 ---- */

export function createFavoritesSync({
  store = null,
  requireHint = !store,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  getStorage = () => globalThis.localStorage,
  getLocks = () => globalThis.navigator?.locks,
  eventTarget = globalThis.document,
  networkTarget = globalThis,
  timers = globalThis,
  debounceMs = DEBOUNCE_MS,
  resyncMinMs = RESYNC_MIN_MS,
} = {}) {
  let storePromise = store ? Promise.resolve(store) : null;
  let userId = '';
  let running = null;
  let rerun = false;
  let timer = null;
  let deferred = null;
  let unsubscribe = null;
  let started = false;
  let controller = new AbortController();
  let scope, offlineResume = false;
  const rejected = { items: new Set(), folders: new Set() };
  // 预览只在本次同步会话有效。完整损失清单留在内存，关窗后可随摘要一起回收。
  const reviews = new WeakMap();
  const listeners = new Set();
  const state = { state: 'idle', userId: '', pending: 0, lastSyncedAt: 0, error: null, rejected: 0, progress: null, retryAt: 0 };

  const libraryStore = () => (storePromise ||= import('./favorites-library-store.js'));
  // 书目可在网络回包、写锁等待或分页之间改变。每轮镜像首次使用和书目变化时全量
  // 对齐一次，其余页面只补新出现的键。版本记录不随镜像落盘。
  const aliasVersions = new WeakMap();
  function alignAliases(library, mirror, added) {
    if (!library.accountAliases) return false;
    const version = library.accountAliasVersion?.();
    const fresh = version != null && aliasVersions.get(mirror) === version;
    if (fresh && !added?.length) return false;
    const keys = fresh ? added.map(row => row.key) : Object.keys(mirror.items);
    const changed = rememberAliases(mirror, library.accountAliases(keys));
    aliasVersions.set(mirror, version);
    return changed;
  }
  function setState(patch) {
    Object.assign(state, patch, { rejected: rejected.items.size + rejected.folders.size });
    const snapshot = status();
    for (const listener of listeners) { try { listener(snapshot); } catch (error) { console.warn('[favorites-sync] 订阅者出错', error); } }
  }
  function status() { return { ...state, error: state.error ? { ...state.error } : null, progress: state.progress ? { ...state.progress } : null }; }
  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function syncTask(id = userId) {
    if (!id || typeof id !== 'string') throw new FavoritesSyncError('SIGNED_OUT');
    return { id, signal: controller.signal, hadHint: readAccountHint(getStorage())?.id === id, scope };
  }

  function checkTask(task) {
    if (task.signal.aborted) throw new FavoritesSyncError('CANCELLED');
    const hintedId = readAccountHint(getStorage())?.id;
    if (requireHint && !hintedId && !task.ending) throw new FavoritesSyncError('HINT_REQUIRED');
    if ((hintedId || task.hadHint) && hintedId !== task.id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    if (task.scope !== undefined && getStorage().getItem(ACCOUNT_SCOPE_KEY) !== task.scope) {
      throw new FavoritesSyncError('ACCOUNT_CHANGED');
    }
  }

  async function changeAccount(task, prepare, isolateOnFailure = false) {
    const { changeLibraryAccount, hideAccountLibrary } = await libraryStore();
    const hint = readAccountHint(getStorage());
    if (isolateOnFailure && !task.signal.aborted && !task.ending
        && ((hint && hint.id !== task.id) || (requireHint && !hint && readMirror(getStorage())))) hideAccountLibrary();
    checkTask(task);
    let expectedScope;
    const outcome = await changeLibraryAccount((draft, storage) => {
      checkTask(task);
      const plan = prepare(draft, storage);
      const change = plan.writes?.find(write => write.key === ACCOUNT_SCOPE_KEY);
      expectedScope = change ? change.value : storage.getItem(ACCOUNT_SCOPE_KEY);
      return plan;
    }, { isolateOnFailure });
    if (outcome.reason === 'rollback') scope = undefined;
    if (outcome.error instanceof FavoritesSyncError) throw outcome.error;
    if (outcome.overBudget) throw new FavoritesSyncError('LIBRARY_TOO_LARGE');
    if (outcome.error?.code === 'TOO_MANY_ITEMS') throw new FavoritesSyncError('TOO_MANY_ITEMS');
    if (outcome.error?.code === 'TOO_MANY_FOLDERS') throw new FavoritesSyncError('FOLDER_LIMIT');
    if (!outcome.ok) throw new FavoritesSyncError(outcome.reason === 'quota' ? 'QUOTA' : 'LIBRARY');
    // 放锁后先核对本次写入的身份，不能把另一页刚切换的会话当成本次结果。
    task.scope = expectedScope;
    checkTask(task);
    scope = task.scope;
    return outcome.result;
  }

  // 401 也可能来自手动同步、历史或关联预览，不能只等下一次 /me。只处理原会话，
  // 清空该会话的登录提示并切回游客，换号或在途取消时不触碰后来登录的账号。
  async function expire(task) {
    checkTask(task);
    const storage = getStorage();
    if (readAccountHint(storage)?.id === task.id) clearAccountHint(storage);
    task.hadHint = false;
    task.ending = true;
    try {
      await changeAccount(task, (library, storage) => {
        const { owner } = activeAccount(storage, library);
        if (owner && owner !== task.id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
        return switchAccount(library, storage, '');
      }, true);
    } catch (error) {
      if (task.signal.aborted || error.code === 'ACCOUNT_CHANGED') throw error;
      // 隔离写失败时由 store 保留旧字节并禁止读写，不能继续用失效会话发请求。
    }
    if (task.signal.aborted) return;
    stop();
    userId = '';
    scope = undefined;
    offlineResume = false;
    rejected.items.clear();
    rejected.folders.clear();
    setState({ state: 'signed-out', userId: '', lastSyncedAt: 0, pending: 0, progress: null, retryAt: 0,
      error: { code: 'SIGNED_OUT', message: MESSAGES.SIGNED_OUT } });
  }

  async function api(task, url, body, method = 'POST') {
    checkTask(task);
    let response;
    try {
      response = await fetchImpl(url, {
        method, cache: 'no-store', credentials: 'same-origin', signal: task.signal,
        headers: { 'x-expected-user-id': task.id, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        body: method === 'POST' ? JSON.stringify(body) : undefined,
      });
    } catch {
      checkTask(task);
      throw new FavoritesSyncError('NETWORK');
    }
    let data = null;
    try { data = await response.json(); } catch {}
    checkTask(task);
    if (response.ok && data?.ok) {
      if (data.userId !== task.id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
      // 缺少有效游标的成功响应不能写进镜像，也不能用来确认覆盖范围。
      if (url === URLS.pull && (!Number.isSafeInteger(data.generation) || data.generation < 1
          || !Number.isSafeInteger(data.cursor) || data.cursor < body.since
          || (data.more && data.cursor === body.since))) throw new FavoritesSyncError('INCOMPLETE');
      return data;
    }
    if (response.status === 409 && (data?.code === 'RESYNC' || data?.code === 'RETRY')) return { conflict: data.code };
    if (url === URLS.push && response.status === 429 && data?.code === 'RATE_LIMITED') {
      const seconds = response.headers.get('retry-after');
      if (/^[1-9]\d?$/.test(seconds) && Number(seconds) <= 60) return { retryMs: Number(seconds) * 1000 };
      throw new FavoritesSyncError('RATE_LIMITED', MESSAGES.RATE_LIMITED, 429);
    }
    if (response.status === 401) {
      await expire(task);
      throw new FavoritesSyncError('SIGNED_OUT', MESSAGES.SIGNED_OUT, 401);
    }
    throw new FavoritesSyncError(typeof data?.code === 'string' ? data.code : 'SERVER', data?.error || MESSAGES.SERVER, response.status);
  }

  // 只标记这次提交。等写锁期间用户自己的点星仍是本机改动，不能一起忽略。
  async function commit(task, mutator, more = false) {
    const { commitLibrary } = await libraryStore();
    checkTask(task);
    const result = await commitLibrary(draft => {
      checkTask(task);
      return mutator(draft);
    }, { changed: 'all', silent: true, source: 'cloud', more });
    checkTask(task);
    if (result.error instanceof FavoritesSyncError) throw result.error;
    if (result.error?.code === 'TOO_MANY_FOLDERS') throw new FavoritesSyncError('FOLDER_LIMIT');
    if (!result.ok) throw new FavoritesSyncError(result.reason === 'quota' ? 'QUOTA' : 'LIBRARY');
  }

  async function snapshotLibrary() {
    const { librarySnapshot } = await libraryStore();
    return librarySnapshot();
  }

  // 每轮的镜像从存储单独读取，只有写库成功才保存进度。失败时整轮退出，下次从旧游标重读。
  // 在锁内的最新草稿上只合一次；返回 false 时没有本机变化，不写库也不广播。
  async function applyRemote(task, mirror, page) {
    const empty = !page.items?.length && !page.folders?.length && !page.memberships?.length;
    if (empty && !mirror.deferred && !(page.presetsSeeded > (Number((await snapshotLibrary()).presetsSeeded) || 0))) {
      const seeded = Math.max(Number(page.presetsSeeded) || 0, Number(mirror.presetsSeeded) || 0);
      if (mirror.cursor === page.cursor && mirror.generation === page.generation && mirror.presetsSeeded === seeded) return false;
      mirror.cursor = page.cursor;
      mirror.generation = page.generation;
      mirror.presetsSeeded = seeded;
    } else {
      const library = await libraryStore();
      await commit(task, draft => {
        alignAliases(library, mirror);
        const changed = applyPage(draft, mirror, page);
        alignAliases(library, mirror, page.items);
        return changed;
      }, page.more === true);
    }
    return true;
  }

  async function pullInto(task, mirror) {
    let current = mirror;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await api(task, URLS.pull, { since: current.cursor, generation: current.generation });
      checkTask(task);
      if (page.conflict || (current.generation && page.generation !== current.generation)) {
        // 云端要求整份重拉：镜像清空重来，按「并集」合并，不删本机收藏。
        current = emptyMirror(current.userId);
        writeMirror(getStorage(), current);
        continue;
      }
      // 上传回执只确认了操作。末页还没追上回执序号时，不能宣称同步完成。
      if (!page.more && page.cursor < current.awaitingSeq) throw new FavoritesSyncError('INCOMPLETE');
      if (page.cursor >= current.awaitingSeq) delete current.awaitingSeq;
      const save = await applyRemote(task, current, page);
      checkTask(task);
      if (save) {
        // 当前轮仍持有同步锁，库的写锁已经释放。大镜像单独序列化，换号或退出不得回写。
        const large = (await snapshotLibrary()).items.length >= 1000;
        if (large) await yieldToInput(task.signal);
        checkTask(task);
        writeMirror(getStorage(), current);
        // 收藏与游标均已落盘，离开写锁后再为交互让出一轮，避免末页写入紧接着全库差异计算。
        if (large && !page.more) {
          await yieldToInput(task.signal);
          checkTask(task);
        }
      }
      if (!page.more) return current;
    }
    throw new FavoritesSyncError('SERVER');
  }

  async function removeLocal(task, removals) {
    if (!removals.folders.size && !removals.notes.size) return;
    await commit(task, draft => {
      if (removals.folders.size) {
        const index = libraryIndex(draft);
        for (const id of removals.folders) {
          const folder = index.folders.get(id);
          if (folder) resolveDeletedFolder(draft, index, folder);
        }
      }
      // 只改上传之后用户没再动过的备注；动过的留给下一轮上传。
      for (const item of draft.items) {
        const update = removals.notes.get(item.key);
        if (update && (item.note || '') === update.from) setNote(item, update.to);
      }
    });
  }

  async function cycle(task) {
    checkTask(task);
    let mirror;
    if (task.scope) {
      // storage 事件可能晚于手动同步。持同步锁后再取得收藏写锁，核对同一轮的库和镜像。
      mirror = await changeAccount(task, (library, storage) => {
        const active = activeAccount(storage, library);
        if (active.owner !== task.id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
        return { result: active.mirror };
      });
    } else mirror = readMirror(getStorage());
    checkTask(task);
    if (!mirror || mirror.userId !== task.id) { setState({ state: 'unlinked', pending: 0, progress: null, retryAt: 0 }); return; }
    if (!task.rateWaits) {
      rejected.items.clear();
      rejected.folders.clear();
    }
    setState({ state: 'syncing', error: null, retryAt: 0 });
    const local = await libraryStore();
    mirror = await pullInto(task, mirror);
    let settledLibrary;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      checkTask(task);
      // 空页也可能跨过书目更新。同步读取快照与映射，生成差异前不让出执行权。
      const snapshot = local.librarySnapshot();
      if (alignAliases(local, mirror)) writeMirror(getStorage(), mirror);
      const ops = diffLibrary(snapshot, mirror, rejected);
      checkTask(task);
      setState({ pending: ops.length });
      if (!ops.length) { settledLibrary = snapshot; break; }
      // 分批上传时报告进度：首次合并几千条时界面画进度条。
      const total = (task.done || 0) + ops.length;
      for (const chunk of pushChunks(ops, mirror.generation)) {
        // 前一批在途时换了书目，余下的旧键删除等操作必须按新书目重算。
        if (local.accountAliasVersion && aliasVersions.get(mirror) !== local.accountAliasVersion()) break;
        setState({ progress: { done: task.done || 0, total } });
        const result = await api(task, URLS.push, { generation: mirror.generation, ops: chunk });
        checkTask(task);
        if (result.conflict) break;
        if (result.retryMs) {
          task.rateWaits = (task.rateWaits || 0) + 1;
          if (task.rateWaits > MAX_RATE_WAITS) throw new FavoritesSyncError('RATE_LIMITED');
          // 不保留旧批次，也不占用同步锁等待。下次从已回读的镜像拉取，再计算剩余改动。
          defer(task, result.retryMs);
          return;
        }
        const removals = absorbResults(mirror, chunk, result.results || [], rejected);
        if (Number.isSafeInteger(result.seq) && result.seq > mirror.cursor) mirror.awaitingSeq = result.seq;
        writeMirror(getStorage(), mirror);
        await removeLocal(task, removals);
        checkTask(task);
        task.done = (task.done || 0) + chunk.length;
        setState({ pending: total - task.done, progress: { done: task.done, total } });
      }
      mirror = await pullInto(task, mirror);
    }
    const library = local.librarySnapshot();
    checkTask(task);
    if (alignAliases(local, mirror)) writeMirror(getStorage(), mirror);
    const limited = rejected.items.size || rejected.folders.size;
    const pending = !limited && library === settledLibrary ? 0 : diffLibrary(library, mirror).length;
    const hasLongNote = library.items.some(item => item.note?.length > MAX_NOTE && noteHash(item.note) !== mirror.items[item.key]?.h);
    const issue = limited && pending ? 'LIMIT' : pending && !settledLibrary ? 'INCOMPLETE' : hasLongNote ? 'LONG_NOTE' : '';
    if (!pending) { rejected.items.clear(); rejected.folders.clear(); }
    const incomplete = issue === 'INCOMPLETE' || issue === 'LIMIT';
    setState({ state: incomplete ? 'error' : 'idle', pending, progress: null, lastSyncedAt: incomplete ? state.lastSyncedAt : Date.now(),
      error: issue ? { code: issue, message: issue === 'LIMIT' && rejected.folders.size
        ? uiText('云端收藏夹已满，新增的夹和归属只保存在本机。减少收藏夹后重试') : MESSAGES[issue] } : null });
  }

  async function exclusive(task) {
    const locks = getLocks();
    if (!locks?.request) return cycle(task);
    let ran = false;
    let value;
    await locks.request(LOCK_NAME, { ifAvailable: true }, async lock => {
      if (!lock) return;
      ran = true;
      value = await cycle(task);
    });
    // 另一个标签页正在同步：它会写同一份镜像，本页稍后再来。
    if (!ran && !task.signal.aborted) {
      task.lockRetries = (task.lockRetries || 0) + 1;
      if (task.lockRetries > MAX_LOCK_RETRIES) throw new FavoritesSyncError('LOCKED');
      defer(task, Math.max(250, debounceMs));
    }
    return value;
  }

  function fail(error) {
    const code = error instanceof FavoritesSyncError ? error.code : 'SERVER';
    if (!(error instanceof FavoritesSyncError)) console.warn('[favorites-sync] 同步出错', error);
    setState({ state: code === 'SIGNED_OUT' ? 'signed-out' : 'error', progress: null, retryAt: 0, error: { code, message: error?.message || MESSAGES.SERVER } });
    if (code === 'SIGNED_OUT' || code === 'ACCOUNT_CHANGED' || code === 'ACCOUNT_DELETING') stop();
  }

  // 立即同步一次；正在同步时排在它后面再跑一次。
  async function syncNow() {
    if (!userId) return;
    // 切库失败后的重试必须先完成隔离。展示用的空库不能参与差异计算。
    if (scope === undefined) {
      if (state.state === 'error') return start({ userId, resumeOnly: offlineResume });
      return;
    }
    if (running) { if (!deferred) rerun = true; return running; }
    const task = deferred || syncTask();
    if (deferred && (Date.now() < task.retryAt || networkTarget?.navigator?.onLine === false)) {
      schedule();
      return;
    }
    deferred = null;
    timers.clearTimeout(timer);
    timer = null;
    const operation = exclusive(task).catch(error => {
      if (!task.signal.aborted) fail(error);
    }).finally(() => {
      if (running !== operation) return;
      running = null;
      if (rerun) { rerun = false; schedule(0); }
    });
    running = operation;
    return running;
  }

  function defer(task, delay) {
    checkTask(task);
    rerun = false;
    task.retryAt = Date.now() + delay;
    deferred = task;
    setState({ state: 'syncing', error: null, retryAt: task.retryAt });
    if (!task.signal.aborted) schedule();
  }

  function schedule(delay = debounceMs) {
    timers.clearTimeout(timer);
    if (deferred) {
      if (networkTarget?.navigator?.onLine === false) { onOffline(); return; }
      // 本机改动、手动同步和重新聚焦都不能绕过服务端的等待时间。
      delay = Math.max(0, deferred.retryAt - Date.now());
    }
    const signal = controller.signal;
    timer = timers.setTimeout(() => {
      if (signal.aborted) return;
      timer = null;
      if (started || deferred) return syncNow();
    }, delay);
    timer?.unref?.();
  }

  const recentlySynced = () => state.state === 'idle' && !state.pending && state.lastSyncedAt > 0
    && Date.now() - state.lastSyncedAt < resyncMinMs;
  const onVisibility = () => {
    if (eventTarget?.visibilityState === 'hidden' || recentlySynced()) return;
    schedule(0);
  };
  const onOnline = () => {
    if (deferred) setState({ state: 'syncing', error: null, retryAt: deferred.retryAt });
    if (!recentlySynced()) schedule(0);
  };
  const onOffline = () => {
    if (!deferred) return;
    timers.clearTimeout(timer);
    timer = null;
    setState({ state: 'error', error: { code: 'NETWORK', message: MESSAGES.NETWORK }, retryAt: 0 });
  };

  // 登录后调用：页面打开、切回页面、联网、本机改动后 3 秒各同步一次；不定时轮询。
  async function start({ userId: id, resumeOnly = false } = {}) {
    if (typeof id !== 'string' || !id) throw new FavoritesSyncError('SIGNED_OUT');
    stop();
    const switched = userId !== id;
    if (switched) {
      rejected.items.clear();
      rejected.folders.clear();
    }
    userId = id;
    started = true;
    offlineResume = resumeOnly;
    scope = undefined;
    const task = syncTask(id);
    // 重新登录后再开：先清掉上一次的「登录失效」，否则界面会按旧状态继续显示已过期。
    setState({ userId: id, state: 'syncing', error: null, guestSaved: false, justSavedGuest: false,
      retryAt: 0, progress: null, ...(switched && { pending: 0, lastSyncedAt: 0 }) });
    try {
      const result = await changeAccount(task, (library, storage) => {
        if (resumeOnly && readMirror(storage)?.userId !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
        return switchAccount(library, storage, id);
      }, true);
      if (result?.guestSaved) setState({ guestSaved: true, justSavedGuest: result.justSavedGuest === true });
    } catch (error) {
      if (!task.signal.aborted) fail(error);
      return;
    }
    const { subscribeLibrary } = await libraryStore();
    if (task.signal.aborted) return;
    unsubscribe = subscribeLibrary((library, meta) => {
      if (meta?.source !== 'local') return;
      // 改动一落盘就更新待同步条数，界面在 3 秒合批期间也能显示「N 项待同步」。
      const mirror = readMirror(getStorage());
      if (mirror && mirror.userId === userId && (state.state !== 'syncing' || deferred)) {
        setState({ pending: diffLibrary(library, mirror).length });
      }
      schedule();
    });
    eventTarget?.addEventListener?.('visibilitychange', onVisibility);
    networkTarget?.addEventListener?.('online', onOnline);
    networkTarget?.addEventListener?.('offline', onOffline);
    return syncNow();
  }

  function stop() {
    controller.abort();
    controller = new AbortController();
    running = null;
    rerun = false;
    started = false;
    deferred = null;
    timers.clearTimeout(timer);
    timer = null;
    unsubscribe?.();
    unsubscribe = null;
    eventTarget?.removeEventListener?.('visibilitychange', onVisibility);
    networkTarget?.removeEventListener?.('online', onOnline);
    networkTarget?.removeEventListener?.('offline', onOffline);
  }

  // 首次关联先读完整云端，不写本机。保留原页中的删除标记与序号，合并沿用增量拉取的规则。
  async function fetchCloud(task) {
    const { librarySnapshot, prepareAccountLibrary, accountAliases } = await libraryStore();
    const mirror = emptyMirror(task.id), pages = [];
    const cloud = { ...librarySnapshot(), items: [], folders: [], memberships: [] };
    delete cloud.presetsSeeded;
    while (pages.length < MAX_PAGES) {
      const page = await api(task, URLS.pull, { since: mirror.cursor, generation: mirror.generation });
      checkTask(task);
      if (page.conflict) throw new FavoritesSyncError('SERVER');
      pages.push(page);
      applyPage(cloud, mirror, page);
      if (!page.more) return { cloud, mirror, pages, prepareAccountLibrary, accountAliases };
    }
    throw new FavoritesSyncError('SERVER');
  }

  function linkCandidate(draft, { cloud, mirror, pages }, mode) {
    if (mode === 'merge') {
      separateLocalFolders(draft, cloud);
      const merged = emptyMirror(mirror.userId);
      for (const page of pages) applyPage(draft, merged, page);
      return { next: draft, mirror: merged };
    }
    draft.items = cloud.items;
    draft.folders = orderedFolders(cloud).map((folder, order) => ({ ...folder, order }));
    draft.memberships = cloud.memberships;
    if (Number(mirror.presetsSeeded) > (Number(draft.presetsSeeded) || 0)) draft.presetsSeeded = mirror.presetsSeeded;
    return { next: draft, mirror };
  }

  function assessCandidate(next, prepare) {
    try {
      const { library, budget } = prepare(next);
      return { code: budget.overBudget ? 'LIBRARY_TOO_LARGE' : '',
        longNotes: library.items.filter(item => item.note?.length > MAX_NOTE).length };
    } catch (error) {
      if (error.code === 'TOO_MANY_FOLDERS') return { code: 'FOLDER_LIMIT' };
      if (error.code === 'TOO_MANY_ITEMS') return { code: 'TOO_MANY_ITEMS' };
      throw error;
    }
  }

  function linkScope(local, remote) {
    const { mirror, accountAliases, prepareAccountLibrary } = remote;
    const aliases = accountAliases(Object.keys(mirror.items));
    const { library: cloud } = prepareAccountLibrary(remote.cloud);
    const loss = createReplaceReview({ currentLibrary: local, nextLibrary: cloud });
    return { aliases, cloud, loss };
  }

  function linkPreview(task, local, remote, { cloud, aliases, loss }) {
    const { mirror, prepareAccountLibrary } = remote;
    const draft = { ...local, items: local.items.map(item => ({ ...item })), folders: local.folders.map(folder => ({ ...folder })),
      memberships: local.memberships.map(row => ({ ...row })) };
    const nextId = task.scope ? local.libraryId : newLibraryId();
    const combined = linkCandidate({ ...draft, libraryId: nextId }, remote, 'merge').next;
    const merge = assessCandidate(combined, prepareAccountLibrary);
    const replace = assessCandidate(linkCandidate({ ...local, libraryId: nextId }, remote, 'cloud').next, prepareAccountLibrary);
    const keys = new Set([...local.items.map(item => item.key), ...cloud.items.map(item => item.key)]);
    const notes = new Map(cloud.items.map(item => [item.key, item.note]));
    const preview = Object.freeze({
      local: local.items.length, cloud: cloud.items.length, merged: keys.size,
      overlap: local.items.length + cloud.items.length - keys.size, localOnly: keys.size - cloud.items.length,
      localFolders: local.folders.length, cloudFolders: cloud.folders.length,
      mergedFolders: combined.folders.length,
      ...(merge.code && { mergeError: { code: merge.code, message: MESSAGES[merge.code] } }),
      ...(replace.code && { cloudError: { code: replace.code, message: MESSAGES[replace.code] } }),
      ...(merge.longNotes && { longNotes: merge.longNotes }),
      changedNotes: local.items.filter(item => item.note && notes.has(item.key) && notes.get(item.key) !== item.note).length,
    });
    reviews.set(preview, { id: task.id, signal: task.signal, cursor: mirror.cursor, generation: mirror.generation,
      scope: getStorage().getItem(ACCOUNT_SCOPE_KEY), local: libraryReview(local), loss, nextId, aliases: JSON.stringify(aliases) });
    return preview;
  }

  async function previewLink({ userId: id } = {}) {
    if (offlineResume) throw new FavoritesSyncError('NETWORK');
    if (userId && userId !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    const task = syncTask(id);
    const local = await snapshotLibrary();
    const { owner, raw } = activeAccount(getStorage(), local);
    if (owner && owner !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    task.scope = raw;
    const remote = await fetchCloud(task);
    const prepared = remote.prepareAccountLibrary(local).library;
    return linkPreview(task, prepared, remote, linkScope(prepared, remote));
  }

  // mode 'merge'：本机和云端取并集；'cloud'：本机收藏换成云端那份（界面应先让用户导出备份）。
  async function link({ userId: id, mode = 'merge', preview } = {}) {
    if (offlineResume) throw new FavoritesSyncError('NETWORK');
    if (typeof id !== 'string' || !id) throw new FavoritesSyncError('SIGNED_OUT');
    if (mode !== 'merge' && mode !== 'cloud') throw new FavoritesSyncError('SERVER', uiText('同步方式无效'));
    if (userId && userId !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    const task = syncTask(id);
    checkTask(task);
    const review = reviews.get(preview);
    if (review && (review.id !== id || review.signal !== task.signal)) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    task.scope = review?.scope ?? null;
    const remote = await fetchCloud(task);
    const { mirror } = remote;
    await changeAccount(task, (draft, storage) => {
      const { owner } = activeAccount(storage, draft);
      if (owner && owner !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
      // 两种方式都要核对本机范围。预览后追加的备注也不能未经确认自动上传。
      const checked = linkScope(draft, remote);
      if (!review || review.cursor !== mirror.cursor || review.generation !== mirror.generation
          || review.loss !== checked.loss || review.aliases !== JSON.stringify(checked.aliases)
          || review.local !== libraryReview(draft)) {
        const error = new FavoritesSyncError('REPLACE_PLAN_CHANGED', uiText('本机或云端收藏已变化，请核对更新后的同步范围，再确认一次。'));
        error.preview = linkPreview(task, draft, remote, checked);
        throw error;
      }
      // 完整候选库、云端游标和账号归属必须一起通过容量检查和回读。失败时仍可改选另一种方式。
      const candidate = linkCandidate({ ...draft, libraryId: review.nextId }, remote, mode);
      rememberAliases(candidate.mirror, checked.aliases);
      return { next: candidate.next, writes: accountWrites(id, candidate.next, candidate.mirror) };
    });
    userId = id;
    setState({ userId: id });
    await syncNow();
    return status();
  }

  // 退出登录时调用。还有没上传的改动且没有 force 时不清，返回 { ok: false, pending }。
  async function unlink({ force = false, stillCurrent, deleting = false, expectedUserId = userId } = {}) {
    const signal = controller.signal;
    const mirror = readMirror(getStorage());
    const pending = mirror?.userId === userId ? diffLibrary(await snapshotLibrary(), mirror).length : 0;
    if (signal.aborted || (stillCurrent && !stillCurrent())) return { ok: false, pending };
    if (pending && !force) return { ok: false, pending };
    stop();
    let result;
    if (expectedUserId) {
      const task = syncTask(expectedUserId);
      task.ending = true;
      result = await changeAccount(task, (draft, storage) => {
        if (stillCurrent && !stillCurrent()) throw new FavoritesSyncError('ACCOUNT_CHANGED');
        const { owner } = activeAccount(storage, draft);
        if (owner && owner !== expectedUserId) throw new FavoritesSyncError('ACCOUNT_CHANGED');
        return switchAccount(draft, storage, deleting ? expectedUserId : '', deleting);
      }, true);
    }
    scope = undefined;
    userId = '';
    offlineResume = false;
    rejected.items.clear();
    rejected.folders.clear();
    setState({ state: 'unlinked', userId: '', pending: 0, progress: null, retryAt: 0, error: null });
    return { ok: true, pending, ...(result?.guestRecovery && { guestRecovery: true }) };
  }

  // 此刻还有多少条改动没上传（退出登录前的守卫用）；没合并过的设备返回 0。
  async function pendingCount() {
    const mirror = readMirror(getStorage());
    if (!mirror || !userId || mirror.userId !== userId) return 0;
    return diffLibrary(await snapshotLibrary(), mirror).length;
  }

  // 浏览器恢复时 Cookie 已过期，或退出时刚好关闭页面。未完成的切库仍按原账号保存。
  async function enterGuest() {
    const storage = getStorage();
    const id = readMirror(storage)?.userId || JSON.parse(storage.getItem(ACCOUNT_SCOPE_KEY) || 'null')?.pendingLink?.owner;
    if (!id || readAccountHint(getStorage())) return;
    scope = undefined;
    await unlink({ force: true, expectedUserId: id, stillCurrent: () => !readAccountHint(getStorage()) });
  }

  // 这台设备是否已和该账号合并过（有它的镜像）。
  function isLinked(id = userId) {
    try {
      const storage = getStorage(), mirror = readMirror(storage);
      const raw = storage.getItem(ACCOUNT_SCOPE_KEY);
      return Boolean(mirror && id && mirror.userId === id && (!raw || JSON.parse(raw)?.owner === id));
    } catch { return false; }
  }

  async function listSnapshots() {
    return (await api(syncTask(), URLS.snapshots, null, 'GET')).snapshots || [];
  }

  // 返回收藏库形状的对象，交给现有恢复预览（合并 / 覆盖）；恢复后的改动由下一次同步上传。
  async function readSnapshot(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new FavoritesSyncError('NOT_FOUND', uiText('这一天没有云端历史'));
    return (await api(syncTask(), `${URLS.snapshots}/${day}`, null, 'GET')).library;
  }

  return { start, stop, syncNow, status, subscribe, previewLink, link, unlink, enterGuest, isLinked, pendingCount, listSnapshots, readSnapshot };
}

let defaultSync = null;
// 页面里只用一个同步引擎；界面拿它订阅状态、触发同步。
export function favoritesSync() {
  return (defaultSync ||= createFavoritesSync());
}

export async function startFavoritesSync({ userId } = {}) {
  return favoritesSync().start({ userId });
}

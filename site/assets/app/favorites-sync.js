/* 收藏云同步（浏览器端，不含界面）。服务端规则见 functions/_sync.js。
   本机另存一份云端状态的精简镜像（CLOUD_MIRROR_KEY，备注只存摘要）。每次同步：
   1. 拉取云端变化，同时写进收藏和镜像；
   2. 对比收藏和镜像，算出本机改动上传；按上传结果更新镜像，再拉一次。
   镜像只记服务端确认过的状态，页面中途关掉不会丢改动：下次对比还会算出来。
   收藏库读写只经 favorites-library-store 的 librarySnapshot / commitLibrary，收藏库格式不变。 */

import { readAccountHint } from './account-client.js';
import { yieldToInput } from './view-work.js';

export const CLOUD_MIRROR_KEY = 'fadian-favs-cloud';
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
const DEBOUNCE_MS = 3000;
// 切回页面、重新联网时，刚同步过（且没有待传改动）就不再发请求：手机上来回切 App 会很频繁。
const RESYNC_MIN_MS = 30_000;
const LOCK_NAME = CLOUD_MIRROR_KEY + ':sync';
// 刚上传、还没拉回服务端 seq 的归属，按「比任何删除都新」处理。
const PENDING_SEQ = Number.MAX_SAFE_INTEGER;
const URLS = Object.freeze({ push: '/api/sync/push', pull: '/api/sync/pull', snapshots: '/api/sync/snapshots' });

const MESSAGES = Object.freeze({
  NETWORK: '收藏没同步：网络连接失败，联网后会再同步',
  QUOTA: '收藏没同步：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试',
  SIGNED_OUT: '登录已失效，重新登录后继续同步',
  ACCOUNT_CHANGED: '登录账号已切换，请重新打开账号面板',
  LONG_NOTE: '超长备注只保存在本机，其他收藏改动可以继续同步',
  LIMIT: '云端收藏已满，超出的收藏只存在本机',
  LIBRARY: '收藏没同步：收藏数据没能写入，刷新页面后重试',
  SERVER: '收藏没同步：同步服务暂时出错，过一会儿重试',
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
    if (!value || value.format !== MIRROR_FORMAT || value.version !== 1 || typeof value.userId !== 'string') return null;
    for (const field of ['items', 'folders', 'members']) if (!value[field] || typeof value[field] !== 'object') return null;
    return value;
  } catch { return null; }
}

function writeMirror(storage, mirror) {
  try { storage.setItem(CLOUD_MIRROR_KEY, JSON.stringify(mirror)); } catch (error) {
    throw new FavoritesSyncError(/quota/i.test(String(error?.name)) ? 'QUOTA' : 'LIBRARY');
  }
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
  function clearMembers(row, removeLocal = true) {
    if (!row.deleted && !row.clearedSeq) return;
    links ??= membershipIndex(library, mirror);
    const pairs = row.kind === 'item' ? links.items.get(row.key) : links.folders.get(row.id);
    for (const pair of pairs || []) {
      // 重新收藏只清掉云端已知的旧归属，保留还没上传或随后新增的归属。
      if (!row.deleted && !(mirror.members[pair] <= row.clearedSeq)) continue;
      if (removeLocal) removeMember(pair);
      delete mirror.members[pair];
    }
  }

  function applyMember(row, pair) {
    const item = mirror.items[row.key];
    const folder = mirror.folders[row.folderId];
    if (!item || !folder) return false;
    if (row.seq <= Math.max(item.clearedSeq || 0, folder.clearedSeq || 0)) return true;
    if (!index.pairs.has(pair) && !Object.hasOwn(mirror.members, pair)
        && index.items.has(row.key) && index.folders.has(row.folderId)) {
      const member = { itemKey: row.key, folderId: row.folderId, addedAt: row.addedAt || new Date().toISOString() };
      if (links) links.local.set(pair, member);
      else library.memberships.push(member);
      index.pairs.add(pair);
      changed = true;
    }
    links?.track(pair);
    mirror.members[pair] = row.seq;
    return true;
  }

  for (const row of pageRows(page)) {
    if (row.kind === 'item') {
      const prev = mirror.items[row.key];
      const local = index.items.get(row.key);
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
        mirror.items[row.key] = { h: noteHash(row.note), r: row.noteRev, a: row.addedAt || null, clearedSeq: row.clearedSeq };
        clearMembers(row);
      } else {
        if (prev && local) {
          // 按对象记下旧项，页尾一次收拢。即使同键稍后重新加入，也不会误删新项。
          removedItems.add(local);
          index.items.delete(row.key);
          changed = true;
        }
        delete mirror.items[row.key];
        clearMembers(row, Boolean(prev && local));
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
        if (prev) removeMember(pair);
        delete mirror.members[pair];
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
  const ops = [...folderOps.values()];
  const deletedItems = new Set();
  const deletedFolders = new Set();
  for (const item of library.items) {
    const prev = mirror.items[item.key];
    const note = item.note || '';
    if (!prev) {
      if (!rejected.items.has(item.key)) ops.push({ type: 'item.put', key: item.key, addedAt: item.addedAt || null, note: note.length > MAX_NOTE ? '' : note });
    } else if (note.length <= MAX_NOTE && prev.r >= 0 && noteHash(note) !== prev.h) {
      ops.push({ type: 'note.set', key: item.key, text: note, baseRev: prev.r });
    }
  }
  for (const member of library.memberships) {
    const pair = pairKey(member.itemKey, member.folderId);
    if (!Object.prototype.hasOwnProperty.call(mirror.members, pair) && !rejected.items.has(member.itemKey) && !rejected.folders.has(member.folderId)) {
      ops.push({ type: 'member.put', key: member.itemKey, folderId: member.folderId, addedAt: member.addedAt || null });
    }
  }
  for (const key of Object.keys(mirror.items)) if (!index.items.has(key)) deletedItems.add(key);
  for (const id of Object.keys(mirror.folders)) if (!index.folders.has(id)) deletedFolders.add(id);
  for (const pair of Object.keys(mirror.members)) {
    if (index.pairs.has(pair)) continue;
    const [key, folderId] = pairParts(pair);
    if (!deletedItems.has(key) && !deletedFolders.has(folderId)) ops.push({ type: 'member.del', key, folderId });
  }
  for (const key of deletedItems) ops.push({ type: 'item.del', key });
  for (const id of deletedFolders) ops.push({ type: 'folder.del', id });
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
// 云端已删除的收藏夹、作废的归属，以及云端合并过的备注。
function absorbResults(mirror, ops, results, rejected) {
  const removals = { folders: new Set(), pairs: new Set(), notes: new Map() };
  const deletedItems = new Set(), deletedFolders = new Set();
  ops.forEach((op, position) => {
    const result = results[position];
    const status = result?.status;
    const ok = status === 'applied' || status === 'merged' || status === 'renamed';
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
      } else if (status === 'ignored') delete mirror.items[op.key];
      else if (status === 'limit') rejected.items.add(op.key);
    } else if (op.type === 'item.del') {
      delete mirror.items[op.key];
      deletedItems.add(op.key);
    } else if (op.type === 'folder.put') {
      if (ok) mirror.folders[op.id] = { n: op.name, o: op.order, c: op.createdAt };
      else if (status === 'limit') rejected.folders.add(op.id);
      else if (status === 'ignored') { delete mirror.folders[op.id]; removals.folders.add(op.id); }
    } else if (op.type === 'folder.del') {
      delete mirror.folders[op.id];
      deletedFolders.add(op.id);
    } else if (op.type === 'member.put') {
      const pair = pairKey(op.key, op.folderId);
      if (ok) mirror.members[pair] = PENDING_SEQ;
      else { delete mirror.members[pair]; if (status === 'ignored') removals.pairs.add(pair); }
    } else if (op.type === 'member.del') {
      delete mirror.members[pairKey(op.key, op.folderId)];
    } else if (op.type === 'presets.set' && ok) {
      mirror.presetsSeeded = Math.max(Number(mirror.presetsSeeded) || 0, op.version);
    }
  });
  // diffLibrary 将删除排在归属变更之后，一批只清理一次镜像。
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
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  getStorage = () => globalThis.localStorage,
  getLocks = () => globalThis.navigator?.locks,
  eventTarget = globalThis.document,
  debounceMs = DEBOUNCE_MS,
  resyncMinMs = RESYNC_MIN_MS,
} = {}) {
  let storePromise = store ? Promise.resolve(store) : null;
  let userId = '';
  let running = null;
  let rerun = false;
  let timer = null;
  let unsubscribe = null;
  let started = false;
  let controller = new AbortController();
  const rejected = { items: new Set(), folders: new Set() };
  const listeners = new Set();
  const state = { state: 'idle', userId: '', pending: 0, lastSyncedAt: 0, error: null, rejected: 0, progress: null };

  const libraryStore = () => (storePromise ||= import('./favorites-library-store.js'));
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
    return { id, signal: controller.signal, hadHint: readAccountHint(getStorage())?.id === id };
  }

  function checkTask(task) {
    if (task.signal.aborted) throw new FavoritesSyncError('CANCELLED');
    const hintedId = readAccountHint(getStorage())?.id;
    if ((hintedId || task.hadHint) && hintedId !== task.id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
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
      return data;
    }
    if (response.status === 409 && (data?.code === 'RESYNC' || data?.code === 'RETRY')) return { conflict: data.code };
    if (response.status === 401) throw new FavoritesSyncError('SIGNED_OUT', MESSAGES.SIGNED_OUT, 401);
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
    } else await commit(task, draft => applyPage(draft, mirror, page), page.more === true);
    return true;
  }

  async function pullInto(task, mirror) {
    let current = mirror;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await api(task, URLS.pull, { since: current.cursor, generation: current.generation });
      checkTask(task);
      if (page.conflict) {
        // 云端要求整份重拉：镜像清空重来，按「并集」合并，不删本机收藏。
        current = emptyMirror(current.userId);
        writeMirror(getStorage(), current);
        continue;
      }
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
    if (!removals.folders.size && !removals.pairs.size && !removals.notes.size) return;
    await commit(task, draft => {
      draft.folders = draft.folders.filter(folder => !removals.folders.has(folder.id));
      draft.memberships = draft.memberships.filter(member => !removals.folders.has(member.folderId)
        && !removals.pairs.has(pairKey(member.itemKey, member.folderId)));
      // 只改上传之后用户没再动过的备注；动过的留给下一轮上传。
      for (const item of draft.items) {
        const update = removals.notes.get(item.key);
        if (update && (item.note || '') === update.from) setNote(item, update.to);
      }
    });
  }

  async function cycle(task) {
    let mirror = readMirror(getStorage());
    checkTask(task);
    if (!mirror || mirror.userId !== task.id) { setState({ state: 'unlinked', pending: 0 }); return; }
    setState({ state: 'syncing', error: null });
    mirror = await pullInto(task, mirror);
    let settledLibrary;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const snapshot = await snapshotLibrary();
      const ops = diffLibrary(snapshot, mirror, rejected);
      checkTask(task);
      setState({ pending: ops.length });
      if (!ops.length) { settledLibrary = snapshot; break; }
      // 分批上传时报告进度：首次合并几千条时界面画进度条。
      let done = 0;
      for (const chunk of pushChunks(ops, mirror.generation)) {
        setState({ progress: { done, total: ops.length } });
        const result = await api(task, URLS.push, { generation: mirror.generation, ops: chunk });
        checkTask(task);
        if (result.conflict) break;
        const removals = absorbResults(mirror, chunk, result.results || [], rejected);
        writeMirror(getStorage(), mirror);
        await removeLocal(task, removals);
        checkTask(task);
        done += chunk.length;
        setState({ progress: { done, total: ops.length } });
      }
      mirror = await pullInto(task, mirror);
    }
    const library = await snapshotLibrary();
    checkTask(task);
    const pending = library === settledLibrary ? 0 : diffLibrary(library, mirror, rejected).length;
    const hasLongNote = library.items.some(item => item.note?.length > MAX_NOTE && noteHash(item.note) !== mirror.items[item.key]?.h);
    const issue = rejected.items.size || rejected.folders.size ? 'LIMIT' : hasLongNote ? 'LONG_NOTE' : '';
    setState({ state: 'idle', pending, progress: null, lastSyncedAt: Date.now(),
      error: issue ? { code: issue, message: MESSAGES[issue] } : null });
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
    if (!ran && !task.signal.aborted) schedule(debounceMs);
    return value;
  }

  function fail(error) {
    const code = error instanceof FavoritesSyncError ? error.code : 'SERVER';
    if (!(error instanceof FavoritesSyncError)) console.warn('[favorites-sync] 同步出错', error);
    setState({ state: code === 'SIGNED_OUT' ? 'signed-out' : 'error', progress: null, error: { code, message: error?.message || MESSAGES.SERVER } });
    if (code === 'SIGNED_OUT' || code === 'ACCOUNT_CHANGED' || code === 'ACCOUNT_DELETING') stop();
  }

  // 立即同步一次；正在同步时排在它后面再跑一次。
  async function syncNow() {
    if (!userId) return;
    if (running) { rerun = true; return running; }
    const task = syncTask();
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

  function schedule(delay = debounceMs) {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; if (started) syncNow(); }, delay);
    timer?.unref?.();
  }

  const recentlySynced = () => state.state === 'idle' && !state.pending && state.lastSyncedAt > 0
    && Date.now() - state.lastSyncedAt < resyncMinMs;
  const onVisibility = () => {
    if (eventTarget?.visibilityState === 'hidden' || recentlySynced()) return;
    schedule(0);
  };
  const onOnline = () => { if (!recentlySynced()) schedule(0); };

  // 登录后调用：页面打开、切回页面、联网、本机改动后 3 秒各同步一次；不定时轮询。
  async function start({ userId: id } = {}) {
    if (typeof id !== 'string' || !id) throw new FavoritesSyncError('SIGNED_OUT');
    stop();
    if (userId !== id) {
      rejected.items.clear();
      rejected.folders.clear();
      setState({ pending: 0, progress: null, lastSyncedAt: 0 });
    }
    userId = id;
    started = true;
    const task = syncTask(id);
    // 重新登录后再开：先清掉上一次的「登录失效」，否则界面会按旧状态继续显示已过期。
    setState({ userId: id, error: null, ...(state.state === 'signed-out' ? { state: 'idle' } : {}) });
    const { subscribeLibrary } = await libraryStore();
    if (task.signal.aborted) return;
    unsubscribe = subscribeLibrary((library, meta) => {
      if (meta?.source !== 'local') return;
      // 改动一落盘就更新待同步条数，界面在 3 秒合批期间也能显示「N 项待同步」。
      const mirror = readMirror(getStorage());
      if (mirror && mirror.userId === userId && state.state !== 'syncing') {
        setState({ pending: diffLibrary(library, mirror, rejected).length });
      }
      schedule();
    });
    eventTarget?.addEventListener?.('visibilitychange', onVisibility);
    globalThis.addEventListener?.('online', onOnline);
    return syncNow();
  }

  function stop() {
    controller.abort();
    controller = new AbortController();
    running = null;
    rerun = false;
    started = false;
    clearTimeout(timer);
    timer = null;
    unsubscribe?.();
    unsubscribe = null;
    eventTarget?.removeEventListener?.('visibilitychange', onVisibility);
    globalThis.removeEventListener?.('online', onOnline);
  }

  // 拉一遍整份云端收藏，只用来算数字，不写任何东西。
  async function fetchCloud(task) {
    let mirror = emptyMirror(task.id);
    const cloud = { ...await snapshotLibrary(), items: [], folders: [], memberships: [] };
    delete cloud.presetsSeeded;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await api(task, URLS.pull, { since: mirror.cursor, generation: mirror.generation });
      checkTask(task);
      if (page.conflict) throw new FavoritesSyncError('SERVER');
      applyPage(cloud, mirror, page);
      if (!page.more) return { cloud, mirror };
    }
    throw new FavoritesSyncError('SERVER');
  }

  // 第一次在这台设备上同步前给界面看的数字：本机、云端、合并后各多少条收藏。
  async function previewLink({ userId: id } = {}) {
    if (userId && userId !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    const task = syncTask(id);
    const local = await snapshotLibrary();
    const { cloud } = await fetchCloud(task);
    const keys = new Set([...local.items.map(item => item.key), ...cloud.items.map(item => item.key)]);
    const names = new Set([...local.folders.map(folder => folder.name), ...cloud.folders.map(folder => folder.name)]);
    return {
      local: local.items.length, cloud: cloud.items.length, merged: keys.size,
      overlap: local.items.length + cloud.items.length - keys.size, localOnly: keys.size - cloud.items.length,
      localFolders: local.folders.length, cloudFolders: cloud.folders.length, mergedFolders: names.size,
    };
  }

  // mode 'merge'：本机和云端取并集；'cloud'：本机收藏换成云端那份（界面应先让用户导出备份）。
  async function link({ userId: id, mode = 'merge' } = {}) {
    if (typeof id !== 'string' || !id) throw new FavoritesSyncError('SIGNED_OUT');
    if (mode !== 'merge' && mode !== 'cloud') throw new FavoritesSyncError('SERVER', '同步方式无效');
    if (userId && userId !== id) throw new FavoritesSyncError('ACCOUNT_CHANGED');
    const task = syncTask(id);
    checkTask(task);
    if (mode === 'cloud') {
      const { cloud, mirror } = await fetchCloud(task);
      await commit(task, draft => {
        draft.items = cloud.items;
        draft.folders = orderedFolders(cloud).map((folder, order) => ({ ...folder, order }));
        draft.memberships = cloud.memberships;
        if (Number(mirror.presetsSeeded) > (Number(draft.presetsSeeded) || 0)) draft.presetsSeeded = mirror.presetsSeeded;
      });
      checkTask(task);
      writeMirror(getStorage(), mirror);
    } else {
      writeMirror(getStorage(), emptyMirror(id));
    }
    userId = id;
    setState({ userId: id });
    await syncNow();
    return status();
  }

  // 退出登录时调用。还有没上传的改动且没有 force 时不清，返回 { ok: false, pending }。
  async function unlink({ force = false, stillCurrent } = {}) {
    const signal = controller.signal;
    const mirror = readMirror(getStorage());
    const pending = mirror?.userId === userId ? diffLibrary(await snapshotLibrary(), mirror, rejected).length : 0;
    if (signal.aborted || (stillCurrent && !stillCurrent())) return { ok: false, pending };
    if (pending && !force) return { ok: false, pending };
    stop();
    try { getStorage()?.removeItem(CLOUD_MIRROR_KEY); } catch {}
    userId = '';
    rejected.items.clear();
    rejected.folders.clear();
    setState({ state: 'unlinked', userId: '', pending: 0, error: null });
    return { ok: true, pending };
  }

  // 此刻还有多少条改动没上传（退出登录前的守卫用）；没合并过的设备返回 0。
  async function pendingCount() {
    const mirror = readMirror(getStorage());
    if (!mirror || !userId || mirror.userId !== userId) return 0;
    return diffLibrary(await snapshotLibrary(), mirror, rejected).length;
  }

  // 这台设备是否已和该账号合并过（有它的镜像）。
  function isLinked(id = userId) {
    const mirror = readMirror(getStorage());
    return Boolean(mirror && id && mirror.userId === id);
  }

  async function listSnapshots() {
    return (await api(syncTask(), URLS.snapshots, null, 'GET')).snapshots || [];
  }

  // 返回收藏库形状的对象，交给现有恢复预览（合并 / 覆盖）；恢复后的改动由下一次同步上传。
  async function readSnapshot(day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new FavoritesSyncError('NOT_FOUND', '这一天没有云端历史');
    return (await api(syncTask(), `${URLS.snapshots}/${day}`, null, 'GET')).library;
  }

  return { start, stop, syncNow, status, subscribe, previewLink, link, unlink, isLinked, pendingCount, listSnapshots, readSnapshot };
}

let defaultSync = null;
// 页面里只用一个同步引擎；界面拿它订阅状态、触发同步。
export function favoritesSync() {
  return (defaultSync ||= createFavoritesSync());
}

export async function startFavoritesSync({ userId } = {}) {
  return favoritesSync().start({ userId });
}

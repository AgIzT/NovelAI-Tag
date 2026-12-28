import { t as uiText } from './ui-language.js';
/* 收藏库唯一写入口。视图能力与法典索引由组合根注入，禁止反向 import 视图。 */
import { toast } from './feedback.js';
import { createStorageCoordinator, writeStorageTransaction } from './storage-coordinator.js';
import { ATLAS_FAVORITES_STORAGE_KEY, COMMUNITY_FAVORITES_STORAGE_KEY, readStoredFavorites, readLegacyCommunityFavorites, createCodexLookup } from './favorites-backup-core.js';
import { yieldToInput } from './view-work.js';
import {
  FAVORITES_LIBRARY_STORAGE_KEY, FAVORITES_LIBRARY_LIMITS, FAVORITES_CLOUD_MIRROR_KEY, FAVORITES_ACCOUNT_SCOPE_KEY,
  FavoritesLibraryError, libraryKeys, canonicalLibraryKey,
  migrateV1Favorites, mergeCommunityFavorites, newLibraryId, normalizeLibrary, parseStoredLibraryDocument, seedPresetFolders, trimLibraryToBudget,
} from './favorites-library-core.js';

export const LIBRARY_STORAGE_KEY = FAVORITES_LIBRARY_STORAGE_KEY;
export const LIBRARY_LOCK_KEY = FAVORITES_LIBRARY_STORAGE_KEY + ':lock';
export const LIBRARY_SIGNAL_KEY = FAVORITES_LIBRARY_STORAGE_KEY + ':signal';
// 旧版页面规范化 V2 时会丢弃新字段；独立记账只防止旧键再次迁入，不存第二份收藏。
export const COMMUNITY_MIGRATION_STORAGE_KEY = 'fadian-community-favorites-migrated-v1';
// 首屏先读收藏，账号模块稍后才加载。这里只用与 account-client 相同的登录提示做隔离，不能据此关联同步。
const ACCOUNT_HINT_KEY = 'fadian-account-hint';

export function isQuotaError(error) {
  return error?.name === 'QuotaExceededError' || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || error?.code === 22 || error?.code === 1014;
}
/* 撤销走 silent 提交，store 不会自己报错；这里按失败原因给一句能看懂的话。 */
export function undoFailureMessage(result) {
  if (result?.error?.code === 'UNDO_CONFLICT') return result.error.message;
  if (result?.reason === 'quota') return uiText('撤销未完成：浏览器存储已满');
  if (result?.reason === 'lock') return uiText('撤销未完成：另一个标签页正在修改收藏');
  return uiText('撤销未完成');
}
function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freeze);
  return Object.freeze(value);
}

// 仅用于打开备份面板时的计数。比较上次校验过的不可变文档，不常驻第二份大库原文。
// 对象字段顺序无关，数组顺序、备注、归属等任一内容变化，都回到完整校验。
function sameLibraryValue(verified, saved) {
  if (verified === saved) return true;
  if (!verified || !saved || typeof verified !== 'object' || typeof saved !== 'object') return false;
  if (Array.isArray(verified)) {
    if (!Array.isArray(saved) || verified.length !== saved.length) return false;
    for (let i = 0; i < verified.length; i++) if (!sameLibraryValue(verified[i], saved[i])) return false;
    return true;
  }
  const fields = Object.keys(verified);
  if (Array.isArray(saved) || fields.length !== Object.keys(saved).length) return false;
  return fields.every(key => Object.hasOwn(saved, key) && sameLibraryValue(verified[key], saved[key]));
}

function codexIdentityKey(codexes) {
  try { return JSON.stringify(codexes.map(meta => [meta?.id, meta?.aliases, meta?.entryAliases])); }
  catch { return null; }
}

export function createLibraryStore({
  getStorage = () => globalThis.localStorage,
  getLocks = () => globalThis.navigator?.locks,
  eventTarget = globalThis.window,
  getCodexes = () => [],
  getAccountId = null,
  emitFavoritesChanged = () => {},
  openBackup = () => {},
  notify = toast,
} = {}) {
  let current = null;
  let backupIndexKey = null;
  let initialized = false;
  let accountBlocked = false;
  let bound = false;
  let sequence = 0;
  const origin = newLibraryId();
  const listeners = new Set();
  const actions = { getCodexes, emitFavoritesChanged, openBackup };
  const coordinator = createStorageCoordinator({
    lockKey: LIBRARY_LOCK_KEY, signalKey: LIBRARY_SIGNAL_KEY, getStorage, getLocks, eventTarget,
  });
  const withLock = coordinator.run;
  const releaseStorageFence = coordinator.release;

  function canReadAccount(storage, readLegacy = false, libraryId) {
    if (!getAccountId) return true;
    try {
      const raw = storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY);
      const scope = raw && JSON.parse(raw);
      if (raw && libraryId && scope?.libraryId !== libraryId) return false;
      const owner = raw ? scope?.owner : readLegacy
        ? JSON.parse(storage.getItem(FAVORITES_CLOUD_MIRROR_KEY) || 'null')?.userId : '';
      return !owner ? !raw : owner === getAccountId(storage);
    } catch { return false; }
  }
  function hideAccountLibrary() {
    if (accountBlocked) return;
    accountBlocked = true;
    adopt(normalizeLibrary(null), { changed: 'all', source: 'cloud', more: false });
  }

  function setLibraryStoreActions(next = {}) { Object.assign(actions, next); }
  function codexIndex(options = {}) {
    return options.codexes || actions.getCodexes() || [];
  }
  function storageAccess() {
    try {
      const storage = getStorage();
      return storage?.getItem && storage?.setItem && storage?.removeItem
        ? { ok: true, storage } : { ok: false, reason: 'storage' };
    } catch (error) { return { ok: false, reason: 'storage', error }; }
  }
  function notifySafely(...args) {
    try { notify(...args); } catch (error) { console.warn('[favorites-library] 提示未显示', error); }
  }
  function reportFailure(transaction) {
    const { reason, error } = transaction;
    if (reason === 'quota') {
      notifySafely(uiText('收藏未保存：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试'), '!', {
        label: uiText('备份与恢复'), onClick: () => actions.openBackup(),
      });
    } else if (reason === 'lock') {
      notifySafely(uiText('收藏未保存：另一个标签页正在修改，重试一次'), '!');
    } else if (reason === 'mutator') {
      notifySafely(uiText('收藏操作未完成，重试一次'), '!');
    } else if (reason === 'corrupt') {
      notifySafely(uiText('收藏数据无法读取，先导出备份再恢复。'), '!', {
        label: uiText('备份与恢复'), onClick: () => actions.openBackup(),
      });
    } else if (reason === 'stale') {
      notifySafely(uiText('收藏内容已变化，重新打开「收藏备份与恢复」后再操作。'), '!');
    } else if (reason === 'rollback') {
      notifySafely(uiText('收藏恢复未完成，打开「收藏备份与恢复」检查当前内容。'), '!', {
        label: uiText('备份与恢复'), onClick: () => actions.openBackup(),
      });
    } else if (reason === 'validation' && error?.message) {
      notifySafely(error.message, '!');
    } else {
      notifySafely(uiText('收藏未保存：浏览器不允许本站保存数据，在浏览器设置里允许后重试'), '!');
    }
  }
  function publish(meta) {
    for (const listener of listeners) {
      try { listener(current, meta); } catch (error) { console.warn('[favorites-library] 订阅者出错', error); }
    }
  }
  function adopt(next, meta, checkedIndexKey = null) {
    current = freeze(next);
    backupIndexKey = checkedIndexKey;
    publish(meta);
  }
  function readV1(storage, codexes) {
    // V1 图鉴镜像沿用旧校验，社区旧键在同一个持锁事务中单独严格迁移。
    const atlasOnly = {
      getItem: key => key === ATLAS_FAVORITES_STORAGE_KEY ? storage.getItem(key) : null,
      setItem: () => {},
    };
    return migrateV1Favorites(readStoredFavorites(atlasOnly, codexes).atlasKeys, { codexes });
  }
  function migrateCommunity(storage, next, codexes, freshV1 = false) {
    const recorded = storage.getItem(COMMUNITY_MIGRATION_STORAGE_KEY) === '1';
    if (next.communityMigrated) return { next, communityMigration: false, markerMigration: !recorded };
    const keys = recorded
      ? [] : readLegacyCommunityFavorites(storage);
    next = mergeCommunityFavorites(next, keys.map(key => key.slice('community:'.length)), { codexes, freshV1 });
    next.communityMigrated = true;
    return { next, communityMigration: !recorded };
  }
  function librarySnapshot() {
    if (current) return current;
    const access = storageAccess();
    const codexes = codexIndex();
    try {
      if (access.ok) {
        if (!canReadAccount(access.storage, true)) {
          accountBlocked = true;
          return (current = freeze(normalizeLibrary(null)));
        }
        const raw = access.storage.getItem(FAVORITES_LIBRARY_STORAGE_KEY);
        if (raw !== null) {
          current = parseStoredLibraryDocument(raw, codexes);
          if (!canReadAccount(access.storage, false, current.libraryId)) {
            accountBlocked = true;
            return (current = freeze(normalizeLibrary(null)));
          }
          initialized = true;
        }
        else if (!initialized) current = readV1(access.storage, codexes);
      }
    } catch (error) { console.warn('[favorites-library] 收藏读取失败', error); }
    current = freeze(current || normalizeLibrary(null, { codexes }));
    return current;
  }
  function restoreWrites(storage, previous) {
    const rollbackErrors = [];
    for (const [key, raw] of [...previous].reverse()) {
      try {
        if (storage.getItem(key) === raw) continue;
        if (raw === null) storage.removeItem(key);
        else storage.setItem(key, raw);
        if (storage.getItem(key) !== raw) throw new Error('rollback readback mismatch');
      } catch (error) {
        rollbackErrors.push({ key, error });
        // 独立标记若无法回退，必须保留已含迁移收藏的完整新库；继续回退主键会形成
        // “标记已完成、收藏未迁入”的矛盾。仍返回 rollback，由用户核对，不发布成功。
        if (key === COMMUNITY_MIGRATION_STORAGE_KEY) break;
      }
    }
    return rollbackErrors;
  }
  function writeVerified(storage, key, value) {
    storage.setItem(key, value);
    if (storage.getItem(key) !== value) throw new Error('storage readback mismatch');
  }
  function writeTransaction(storage, normalized, { companionWrites, migration = false, fence, changed = 'all' } = {}) {
    // 完成标记与完整文档属于同一份原子 setItem 字节，回读成功后才发布内存。
    if (migration) normalized.migratedFrom = 'v1';
    const budget = trimLibraryToBudget(normalized);
    if (budget.overBudget) return { ok: false, reason: 'quota' };
    const previous = [];
    try {
      // 与预算核对共用同一份最终字节，副写回调只读，不能在检查后改掉内存文档。
      const writes = typeof companionWrites === 'function' ? companionWrites(freeze(normalized)) : companionWrites || [];
      if (!Array.isArray(writes)) throw new FavoritesLibraryError('COMPANION_WRITES', uiText('收藏恢复没能完成，重试一次。'));
      for (const write of writes) {
        if (write?.key !== COMMUNITY_FAVORITES_STORAGE_KEY || typeof write.value !== 'string') {
          throw new FavoritesLibraryError('COMPANION_WRITES', uiText('收藏恢复没能完成，重试一次。'));
        }
        previous.push([write.key, storage.getItem(write.key)]);
        writeVerified(storage, write.key, write.value);
      }
      previous.push([FAVORITES_LIBRARY_STORAGE_KEY, storage.getItem(FAVORITES_LIBRARY_STORAGE_KEY)]);
      writeVerified(storage, FAVORITES_LIBRARY_STORAGE_KEY, budget.json);
      // 先写含记账的完整库，再补跨版本记账；任一步失败都和主键、信号一起补偿。
      // 崩溃若停在两次写之间，完整库内的标记仍能阻止重迁。
      if (normalized.communityMigrated && storage.getItem(COMMUNITY_MIGRATION_STORAGE_KEY) !== '1') {
        previous.push([COMMUNITY_MIGRATION_STORAGE_KEY, storage.getItem(COMMUNITY_MIGRATION_STORAGE_KEY)]);
        writeVerified(storage, COMMUNITY_MIGRATION_STORAGE_KEY, '1');
      }
      // 信号是传播屏障，不是第二份收藏真相。失败必须连同主键和社区原字节一起回滚。
      previous.push([LIBRARY_SIGNAL_KEY, storage.getItem(LIBRARY_SIGNAL_KEY)]);
      writeVerified(storage, LIBRARY_SIGNAL_KEY, JSON.stringify({
        changed, rev: origin + '-' + ++sequence,
        ...(fence ? { epoch: fence.epoch, nonce: fence.nonce } : {}),
      }));
      return { ok: true, next: normalized, trimmed: budget.trimmed, written: true };
    } catch (error) {
      const rollbackErrors = restoreWrites(storage, previous);
      return {
        ok: false,
        reason: rollbackErrors.length ? 'rollback' : isQuotaError(error) ? 'quota'
          : error instanceof FavoritesLibraryError ? 'validation' : 'storage',
        error, rollbackErrors,
      };
    }
  }
  function mirrorAndAnnounce(storage, next, changed) {
    try { storage.setItem(ATLAS_FAVORITES_STORAGE_KEY, JSON.stringify(libraryKeys(next))); } catch (error) {
      console.warn('[favorites-library] 旧版镜像写入失败', error);
    }
    try { actions.emitFavoritesChanged(['atlas'], 'library'); } catch (error) {
      console.warn('[favorites-library] 变更事件未发出', error);
    }
  }
  function matchesCurrent(raw, codexes) {
    if (!backupIndexKey || backupIndexKey !== codexIdentityKey(codexes) || raw.length > FAVORITES_LIBRARY_LIMITS.maxBytes) return false;
    try { return sameLibraryValue(current, JSON.parse(raw)); }
    catch { return false; } // 损坏原文的判断由原解析器负责。
  }
  function transactionRead(storage, codexes, prepared, backupCounts = false) {
    try {
      const raw = storage.getItem(FAVORITES_LIBRARY_STORAGE_KEY);
      if (raw !== null) {
        // 在原写锁内逐项核对，ID、时间戳或数量相同都不足以证明内容相同。
        if (backupCounts && matchesCurrent(raw, codexes)
            && storage.getItem(COMMUNITY_MIGRATION_STORAGE_KEY) === '1') {
          return { ok: true, unchanged: true };
        }
        const next = prepared && prepared.raw === raw && prepared.snapshot === current
          && prepared.indexKey && prepared.indexKey === codexIdentityKey(codexes)
          ? prepared.next : parseStoredLibraryDocument(raw, codexes);
        // 兼容早期未标记 V2，只补标记，绝不重读旧镜像。
        return { ok: true, ...migrateCommunity(storage, next, codexes), migration: next.migratedFrom !== 'v1' };
      }
      // 此页面已经采用过 V2 后，删除主键不能使旧镜像复活。
      const next = initialized ? normalizeLibrary({
        libraryId: current?.libraryId, items: [], folders: [], memberships: [], communityMigrated: true,
      }, { codexes }) : readV1(storage, codexes);
      return { ok: true, ...migrateCommunity(storage, next, codexes, !initialized), migration: !initialized };
    } catch (error) {
      return { ok: false, reason: error instanceof FavoritesLibraryError || error?.code === 'CORRUPT' ? 'corrupt' : 'storage', error };
    }
  }
  function readForCorruptReplacement(storage, codexes, expectedRaw) {
    let raw;
    try { raw = storage.getItem(FAVORITES_LIBRARY_STORAGE_KEY); } catch (error) {
      return { ok: false, reason: 'storage', error };
    }
    // 只有备份面板明确确认覆盖的那一份原文可替换；不能覆盖别页已修好的库。
    if ((expectedRaw !== null && typeof expectedRaw !== 'string') || raw !== expectedRaw) return { ok: false, reason: 'stale' };
    try {
      parseStoredLibraryDocument(raw, codexes);
      return { ok: false, reason: 'stale' };
    } catch (error) {
      if (!(error instanceof FavoritesLibraryError) && error?.code !== 'CORRUPT') return { ok: false, reason: 'storage', error };
    }
    let libraryId;
    try { libraryId = JSON.parse(raw)?.libraryId; } catch { /* 无法读取原库身份时生成新的本地身份。 */ }
    return {
      ok: true, migration: false,
      next: normalizeLibrary({ libraryId, migratedFrom: 'v1', communityMigrated: true }, { codexes }),
    };
  }
  async function ensureLibrary(options = {}) {
    if (accountBlocked) return { ok: false, reason: 'stale', snapshot: current };
    // 快照先建立，只用于迁移失败时继续显示 V1；绝不将这个旧快照作为写入依据。
    librarySnapshot();
    const transaction = await withLock((storage, fence) => {
      if (accountBlocked || !canReadAccount(storage)) { hideAccountLibrary(); return { ok: false, reason: 'account' }; }
      const codexes = codexIndex(options);
      const read = transactionRead(storage, codexes, null, options.backupCounts);
      if (!read.ok || read.unchanged) return read;
      if (!canReadAccount(storage, false, read.next.libraryId)) { hideAccountLibrary(); return { ok: false, reason: 'account' }; }
      // 预制夹只播种一次，与迁移同一次原子写入；已播种过的库载入仍是纯读，不改字节。
      const unseeded = !read.next.presetsSeeded;
      let next = read.next;
      if (unseeded) {
        try {
          seedPresetFolders(next);
          next = normalizeLibrary(next, { codexes });
        } catch (error) {
          return { ok: false, reason: error instanceof FavoritesLibraryError ? 'validation' : 'mutator', error };
        }
      }
      const needsWrite = read.migration || read.communityMigration || read.markerMigration || unseeded;
      const saved = needsWrite
        ? writeTransaction(storage, next, { migration: read.migration, fence })
        : { ok: true, next };
      if (saved.ok) {
        initialized = true;
        // 只为已完整读过的大库记下书目身份。迁移、提交和跨页重载都会让它失效。
        const index = !needsWrite && saved.next.items.length >= 500 ? codexIdentityKey(codexes) : null;
        adopt(saved.next, { changed: 'all', source: read.migration ? 'migration' : 'load' }, index);
        if (needsWrite) mirrorAndAnnounce(storage, saved.next, 'all');
      }
      return { ...saved, storage, migrated: saved.ok && read.migration };
    });
    if (!transaction.ok) {
      if (!options.silent && transaction.reason !== 'account') reportFailure(transaction);
      return { ...transaction, snapshot: current };
    }
    return { ok: true, snapshot: current, migrated: transaction.migrated };
  }
  async function commitLibrary(mutator, options = {}) {
    const { changed = 'all', silent = false, companionWrites } = options;
    const snapshot = librarySnapshot();
    // 大库在锁外先完成只读解析，不做迁移、不调用 mutator。拿锁后仍重读原文，
    // 等待期间有本页提交、书目刷新或别页写入，就丢弃预解析结果，按原流程重验。
    let prepared;
    if (options.source === 'cloud' && snapshot.items.length >= 1000) {
      try {
        const raw = storageAccess().storage?.getItem(FAVORITES_LIBRARY_STORAGE_KEY);
        const codexes = codexIndex(options);
        if (raw) prepared = { raw, snapshot, indexKey: codexIdentityKey(codexes), next: parseStoredLibraryDocument(raw, codexes) };
      } catch { /* 存储不可用或损坏由锁内正式读取统一处理。 */ }
      if (prepared) await yieldToInput();
    }
    const transaction = await withLock((storage, fence) => {
      if (accountBlocked || !canReadAccount(storage)) return { ok: false, reason: 'stale' };
      const codexes = codexIndex(options);
      const read = options.replaceCorrupt
        ? readForCorruptReplacement(storage, codexes, options.expectedCorruptRaw)
        : transactionRead(storage, codexes, prepared);
      if (!read.ok) return read;
      // 等锁期间换号，旧窗口的操作不能落到新库。损坏库恢复另有原文字节校验。
      if (!options.replaceCorrupt && ((initialized && snapshot.libraryId !== read.next.libraryId)
          || !canReadAccount(storage, false, read.next.libraryId))) {
        return { ok: false, reason: 'stale' };
      }
      let result;
      try {
        result = mutator(read.next);
        if (result && typeof result.then === 'function') {
          // 同步事务不能容纳 await；否则短锁会在 mutator 完成前释放。
          Promise.resolve(result).catch(() => {});
          throw new TypeError('commitLibrary mutator must be synchronous');
        }
      } catch (error) {
        return { ok: false, reason: error instanceof FavoritesLibraryError ? 'validation' : 'mutator', error };
      }
      if (options.source === 'cloud' && result === false) return { ok: true, result, written: false };
      let normalized;
      try {
        read.next.updatedAt = new Date().toISOString();
        normalized = normalizeLibrary(read.next, { codexes });
      } catch (error) { return { ok: false, reason: 'validation', error, result }; }
      const saved = writeTransaction(storage, normalized, { companionWrites, migration: read.migration, fence, changed });
      if (saved.ok) {
        initialized = true;
        // 云端合入也是同一标签页写入，不会收到 storage 事件。来源只通知本页，不改持久化协议。
        adopt(saved.next, options.source === 'cloud'
          ? { changed, source: 'cloud', more: options.more === true }
          : { changed, source: 'local' });
        mirrorAndAnnounce(storage, saved.next, changed);
      }
      return { ...saved, result, storage };
    });
    if (!transaction.ok) {
      if (!silent) reportFailure(transaction);
      return { ok: false, reason: transaction.reason, result: transaction.result,
        error: transaction.error, rollbackErrors: transaction.rollbackErrors };
    }
    return { ok: true, result: transaction.result };
  }
  function subscribeLibrary(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  function reloadFromStorage(source) {
    const access = storageAccess();
    if (!access.ok) return;
    if (!canReadAccount(access.storage, true)) { hideAccountLibrary(); return; }
    const read = transactionRead(access.storage, codexIndex());
    if (!read.ok) { reportFailure(read); return; }
    if (read.migration || read.communityMigration) return;
    if (!canReadAccount(access.storage, false, read.next.libraryId)) { hideAccountLibrary(); return; }
    initialized = true;
    accountBlocked = false;
    adopt(read.next, { changed: 'all', source });
  }
  // 首次关联预览和写入都使用当前书目的身份映射、迁移标志和同一份本机容量预算。
  function prepareAccountLibrary(next, codexes = codexIndex()) {
    const library = normalizeLibrary({ ...next, migratedFrom: 'v1', communityMigrated: true }, { codexes, strictKeys: true });
    return { library, budget: trimLibraryToBudget(library) };
  }
  // 只对参与同步的键解析当前书目，供预览和锁内重验共用。
  function accountAliasVersion() { return codexIdentityKey(codexIndex()); }
  function accountAliases(keys) {
    const lookup = createCodexLookup(codexIndex());
    const aliases = [];
    for (const key of keys) {
      const target = canonicalLibraryKey(key, lookup);
      if (key !== target) aliases.push([key, target]);
    }
    return aliases;
  }
  // 首次关联先封住游客读写，再存镜像和新身份的 V2。主键落盘是分界点。
  // 中途关闭页面或补偿失败时，下一次切库只在同一写锁下完成或撤销这次关联。
  function recoverLink(storage, library) {
    const raw = storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY);
    if (!raw) return;
    const { pendingLink: target, guestId } = JSON.parse(raw) || {};
    if (!target) return;
    if (!target.owner || !target.libraryId || !guestId || target.libraryId === guestId) throw new Error('Invalid pending link');
    if (library.libraryId === guestId) {
      storage.removeItem(FAVORITES_CLOUD_MIRROR_KEY);
      if (storage.getItem(FAVORITES_CLOUD_MIRROR_KEY) !== null) throw new Error('Cannot discard uncommitted mirror');
      storage.removeItem(FAVORITES_ACCOUNT_SCOPE_KEY);
      if (storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY) !== null) throw new Error('Cannot restore guest scope');
    } else {
      const mirror = JSON.parse(storage.getItem(FAVORITES_CLOUD_MIRROR_KEY) || 'null');
      if (library.libraryId !== target.libraryId || mirror?.userId !== target.owner) throw new Error('Invalid link scope');
      writeVerified(storage, ATLAS_FAVORITES_STORAGE_KEY, JSON.stringify(libraryKeys(library)));
      writeVerified(storage, COMMUNITY_MIGRATION_STORAGE_KEY, '1');
      writeVerified(storage, FAVORITES_ACCOUNT_SCOPE_KEY, JSON.stringify(target));
    }
  }
  // 切换账号与首次关联共用收藏写锁。先读完整旧库，按同一事务保存待传进度、切库、
  // 更新旧版镜像，最后写传播信号。中途故障恢复之前的字节，不发布部分切换。
  async function changeLibraryAccount(prepare, { isolateOnFailure = false } = {}) {
    const access = storageAccess();
    if (isolateOnFailure && (!access.ok || !canReadAccount(access.storage, true))) hideAccountLibrary();
    const outcome = await withLock((storage, fence) => {
      const codexes = codexIndex();
      const read = transactionRead(storage, codexes);
      if (!read.ok) return read;
      recoverLink(storage, read.next);
      const guestId = read.next.libraryId;
      const { next, writes: changes = [], preserve, result } = prepare(read.next, storage);
      const writes = preserve ? [preserve] : [];
      if ([...writes, ...changes].some(write => write.key !== FAVORITES_CLOUD_MIRROR_KEY && !write.key.startsWith(FAVORITES_CLOUD_MIRROR_KEY + ':'))) {
        throw new TypeError('Invalid account write');
      }
      let library = read.next;
      const target = changes.find(write => write.key === FAVORITES_ACCOUNT_SCOPE_KEY)?.value;
      const linking = next && target && !storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY) && !storage.getItem(FAVORITES_CLOUD_MIRROR_KEY);
      if (next) {
        const prepared = prepareAccountLibrary(next, codexes);
        library = prepared.library;
        const { budget } = prepared;
        if (budget.overBudget) return { ok: false, reason: 'quota', overBudget: true };
        if (linking) {
          const pendingLink = JSON.parse(target);
          const mirror = changes.find(write => write.key === FAVORITES_CLOUD_MIRROR_KEY);
          if (!mirror?.value || pendingLink.libraryId !== library.libraryId || library.libraryId === guestId) {
            throw new Error('Invalid library transition');
          }
          writes.push({ key: FAVORITES_ACCOUNT_SCOPE_KEY, value: JSON.stringify({ guestId, pendingLink }) }, mirror);
        }
        writes.push({ key: LIBRARY_STORAGE_KEY, value: budget.json },
          { key: ATLAS_FAVORITES_STORAGE_KEY, value: JSON.stringify(libraryKeys(library)) },
          { key: COMMUNITY_MIGRATION_STORAGE_KEY, value: '1' });
      }
      // 新主键回读成功后才开放账号读取、释放目标暂存，最后写传播信号。
      writes.push(...changes.filter(write => !linking || write.key !== FAVORITES_CLOUD_MIRROR_KEY));
      if (writes.length) {
        writes.push({ key: LIBRARY_SIGNAL_KEY, value: JSON.stringify({ changed: 'all', rev: origin + '-' + ++sequence,
          ...(fence ? { epoch: fence.epoch, nonce: fence.nonce } : {}) }) });
        const saved = writeStorageTransaction(storage, writes, { stopOnRollbackError: true });
        if (!saved.ok) return saved;
      }
      if (next || accountBlocked || (current && !sameLibraryValue(current, library))) {
        accountBlocked = false;
        initialized = true;
        adopt(library, { changed: 'all', source: 'cloud', more: false });
        try { actions.emitFavoritesChanged(['atlas'], 'library'); }
        catch (error) { console.warn('[favorites-library] 变更事件未发出', error); }
      }
      return { ok: true, result, written: writes.length > 0 };
    });
    if (!outcome.ok && (isolateOnFailure || outcome.reason === 'rollback') && outcome.reason !== 'corrupt'
        && !['ACCOUNT_CHANGED', 'CANCELLED'].includes(outcome.error?.code)) {
      // 旧库仍在磁盘。恢复成功以前不向新账号展示或允许改写旧库。
      hideAccountLibrary();
    }
    return outcome;
  }
  function setupLibraryStore() {
    if (bound || !eventTarget?.addEventListener) return;
    bound = true;
    eventTarget.addEventListener('storage', event => {
      const access = storageAccess();
      if (!access.ok || event.storageArea !== access.storage) return;
      if (event.key === ACCOUNT_HINT_KEY) {
        if (!canReadAccount(access.storage, true)) hideAccountLibrary();
        return;
      }
      if (event.key === FAVORITES_ACCOUNT_SCOPE_KEY && accountBlocked) {
        reloadFromStorage('storage');
        return;
      }
      if (event.key === ATLAS_FAVORITES_STORAGE_KEY) {
        if (initialized) console.info('[favorites-library] 忽略旧版标签页收藏镜像变更');
        return;
      }
      if (event.key !== null && event.key !== FAVORITES_LIBRARY_STORAGE_KEY) return;
      if (event.key === null || event.newValue === null) releaseStorageFence();
      reloadFromStorage('storage');
    });
    eventTarget.addEventListener('pageshow', event => {
      if (event?.persisted) reloadFromStorage('pageshow');
    });
  }
  // 书目里的 entryAliases 变了（社区绘集读到合并套图的旧 ID）：按新书目重读一遍，只更新内存，下次保存时才写回。
  function refreshLibraryCodexes() {
    if (initialized) reloadFromStorage('codexes');
  }
  return { setLibraryStoreActions, ensureLibrary, librarySnapshot, commitLibrary, subscribeLibrary, setupLibraryStore,
    refreshLibraryCodexes, prepareAccountLibrary, accountAliases, accountAliasVersion, changeLibraryAccount, hideAccountLibrary };
}

const store = createLibraryStore({
  getAccountId: storage => JSON.parse(storage.getItem(ACCOUNT_HINT_KEY) || 'null')?.id,
});
export const setLibraryStoreActions = store.setLibraryStoreActions;
export const ensureLibrary = store.ensureLibrary;
export const librarySnapshot = store.librarySnapshot;
export const commitLibrary = store.commitLibrary;
export const prepareAccountLibrary = store.prepareAccountLibrary;
export const accountAliases = store.accountAliases;
export const accountAliasVersion = store.accountAliasVersion;
export const changeLibraryAccount = store.changeLibraryAccount;
export const hideAccountLibrary = store.hideAccountLibrary;
export const subscribeLibrary = store.subscribeLibrary;
export const setupLibraryStore = store.setupLibraryStore;
export const refreshLibraryCodexes = store.refreshLibraryCodexes;

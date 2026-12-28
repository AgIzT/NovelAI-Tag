import { t as uiText } from './ui-language.js';
import {
  COMMUNITY_FAVORITES_STORAGE_KEY,
  ATLAS_FAVORITES_STORAGE_KEY,
  FAVORITES_BACKUP_LIMITS,
  FavoritesBackupError,
} from './favorites-backup-core.js';
import {
  FAVORITES_LIBRARY_STORAGE_KEY,
  FAVORITES_CLOUD_MIRROR_KEY, FAVORITES_ACCOUNT_SCOPE_KEY, GUEST_RECOVERIES_KEY, guestLibraryKey, parseGuestRecoveries,
  parseStoredLibraryDocument,
  FavoritesLibraryError,
  createLibraryBackup,
  createLibraryRestorePlan,
  createReplaceReview,
  normalizeLibrary,
  trimLibraryToBudget,
  libraryKeys,
} from './favorites-library-core.js';
import * as defaultStore from './favorites-library-store.js';

function restoreError(result) {
  if (result.error instanceof FavoritesBackupError || result.error instanceof FavoritesLibraryError) return result.error;
  const code = result.reason === 'rollback' ? 'STORAGE_ROLLBACK_FAILED' : 'STORAGE_WRITE_FAILED';
  const messages = {
    lock: uiText('收藏未保存：另一个标签页正在修改，重试一次'),
    quota: uiText('收藏未保存：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试'),
    storage: uiText('收藏未保存：浏览器不允许本站保存数据，在浏览器设置里允许后重试'),
    stale: uiText('当前收藏数据已改变，重新检查备份后再恢复。'),
    corrupt: uiText('当前收藏数据无法读取，先导出原始数据再恢复。'),
    rollback: uiText('收藏写入失败，且无法完整恢复原数据；重新导出当前收藏进行核对。'),
  };
  return new FavoritesBackupError(code, messages[result.reason] || uiText('收藏未保存，重新打开「收藏备份与恢复」后重试。'), { cause: result.error, reason: result.reason });
}

export { createReplaceReview };

export function createFavoritesBackupStore(store = defaultStore) {
  const readCurrent = async ({ storage, codexes = [], countsOnly = false } = {}) => {
    const ready = await store.ensureLibrary({ silent: true, codexes, backupCounts: countsOnly });
    if (!ready.ok) throw restoreError(ready);
    const library = store.librarySnapshot();
    return { communityIds: [], skippedCount: 0, atlasKeys: libraryKeys(library), library };
  };

  const restore = async ({ backup, mode = 'merge', storage, codexes = [], preserveCommunity = false,
    expectedCorruptRaw, expectedReplaceReview, stillCurrent } = {}) => {
    if (expectedCorruptRaw !== undefined && mode !== 'replace') {
      throw new FavoritesBackupError('INVALID_MODE', uiText('当前收藏数据无法读取，只能选择覆盖恢复。'));
    }
    let plan;
    let current;
    const committed = await store.commitLibrary(draft => {
      if (stillCurrent && !stillCurrent()) {
        throw new FavoritesBackupError('ACCOUNT_CHANGED', uiText('账号或恢复窗口已变化，请重新确认要恢复的收藏。'));
      }
      current = { communityIds: [], skippedCount: 0, atlasKeys: libraryKeys(draft), library: JSON.parse(JSON.stringify(draft)) };
      // 预览后可能已有另一标签页写入；拿锁后的 draft 才是恢复计划的当前值。
      plan = createLibraryRestorePlan({ backup, currentLibrary: draft, mode, codexes, preserveCommunity });
      if (mode === 'replace' && expectedReplaceReview !== undefined
          && expectedReplaceReview !== createReplaceReview({ plan, currentLibrary: draft })) {
        throw new FavoritesBackupError('REPLACE_PLAN_CHANGED',
          uiText('当前收藏有变化，覆盖范围已更新，检查后再确认一次。'), { current, plan });
      }
      for (const key of Object.keys(draft)) delete draft[key];
      Object.assign(draft, plan.nextLibrary);
    }, {
      changed: 'all', silent: true, codexes,
      ...(expectedCorruptRaw === undefined ? {} : { replaceCorrupt: true, expectedCorruptRaw }),
      // 旧键保留原字节供故障恢复；新库的迁移标记保证它不会复活已取消的收藏。
    });
    if (!committed.ok) throw restoreError(committed);
    const atlasKeys = preserveCommunity ? libraryKeys(plan.nextLibrary) : plan.next.atlas.map(item => item.codexId + ':' + item.entryId);
    return { current, plan, result: { atlasKeys, communityIds: plan.next.community } };
  };
  return { readCurrent, restore };
}

const backupStore = createFavoritesBackupStore();
export const readLibraryFavorites = backupStore.readCurrent;
export const restoreLibraryFavorites = backupStore.restore;

function browserStorage() {
  try { return globalThis.localStorage; } catch (error) {
    throw restoreError({ reason: 'storage', error });
  }
}

export function listGuestRecoveries(storage) {
  try {
    storage ??= browserStorage();
    if (storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY) || storage.getItem(FAVORITES_CLOUD_MIRROR_KEY)
        || storage.getItem('fadian-account-hint')) return [];
    return parseGuestRecoveries(storage.getItem(GUEST_RECOVERIES_KEY));
  } catch { return []; }
}

// 资料、昵称变化不结束备份会话。换账号、登录退出或收藏库重新关联时旧预案立即失效。
export function favoritesBackupScope(storage) {
  try {
    storage ??= browserStorage();
    const user = JSON.parse(storage.getItem('fadian-account-hint') || 'null')?.id;
    return JSON.stringify([user || '', storage.getItem(FAVORITES_ACCOUNT_SCOPE_KEY)]);
  } catch { return null; }
}

export function exportGuestRecovery(target, { storage = browserStorage(), codexes = [] } = {}) {
  const item = listGuestRecoveries(storage)[target?.index];
  if (!item || item.libraryId !== target.libraryId || item.at !== target.at) {
    throw new FavoritesBackupError('ACCOUNT_CHANGED', uiText('本机收藏已变化，请重新打开备份面板。'));
  }
  const payload = JSON.parse(storage.getItem(guestLibraryKey(item.index)));
  if (payload?.owner !== '' || payload.mirror !== null || payload.library?.libraryId !== item.libraryId) {
    throw new FavoritesBackupError('CORRUPT', uiText('暂存的游客收藏无法读取。'));
  }
  const library = parseStoredLibraryDocument(JSON.stringify(payload.library), codexes);
  return serializeLibraryFavorites({ library, codexes, exportedAt: item.at });
}

// 恢复包保留不可解析的原字符串；它不是普通收藏备份，导入时不得当成空库。
export function readFavoritesRecovery({ storage = browserStorage(), codexes = [] } = {}) {
  try {
    const libraryRaw = storage.getItem(FAVORITES_LIBRARY_STORAGE_KEY);
    return {
      recovery: {
        format: 'novelai-tag-favorites-recovery', version: 1,
        exportedAt: new Date().toISOString(), libraryRaw,
        atlasRaw: storage.getItem(ATLAS_FAVORITES_STORAGE_KEY),
        communityRaw: storage.getItem(COMMUNITY_FAVORITES_STORAGE_KEY),
      },
      communityIds: [], skippedCount: 0,
      atlasKeys: [], library: normalizeLibrary(null, { codexes }),
    };
  } catch (error) { throw restoreError({ reason: 'storage', error }); }
}

export function serializeLibraryFavorites({ library, communityIds = [], codexes = [], exportedAt = new Date(), maxBytes = FAVORITES_BACKUP_LIMITS.maxFileBytes } = {}) {
  // createLibraryBackup 已经归一并构造了独立的备份。只有超出文件上限才需要可裁剪的副本。
  let copy;
  const encode = value => new TextEncoder().encode(value).byteLength;
  for (;;) {
    const json = JSON.stringify(createLibraryBackup({ library: copy ?? library, communityIds, codexes, exportedAt }));
    const size = encode(json);
    if (size <= maxBytes) return json;
    // 库正文达预算后，备份封装与共创标识仍会占空间；只裁剪导出副本的展示快照。
    copy ??= normalizeLibrary(library, { codexes });
    const budget = trimLibraryToBudget(copy, Math.max(0, encode(JSON.stringify(copy)) - (size - maxBytes) - 64));
    if (!budget.trimmed) throw new FavoritesBackupError('FILE_TOO_LARGE', uiText('收藏备份超过大小限制，未导出。'));
  }
}

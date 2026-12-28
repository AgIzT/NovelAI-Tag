import { uiLocale, hasUiGroup, t as uiText, uiMsg } from './ui-language.js';
import { recordSiteEvent } from './site-analytics.js';
import {
  closeHistoryLayer,
  discardHistoryLayer,
  forgetHistoryLayer,
  openHistoryLayer,
  registerHistoryLayer,
} from './browser-history.js';
import { FAVORITES_BACKUP_LIMITS, FavoritesBackupError } from './favorites-backup-core.js';
import { exportGuestRecovery, favoritesBackupScope, listGuestRecoveries, restoreLibraryFavorites, serializeLibraryFavorites } from './favorites-backup-store.js';
import { previewLibraryRestore, normalizeLibrary, parseLibraryBackup } from './favorites-library-core.js';
import { FAVORITES_TRANSFER_MAX_BYTES, decodeFavoritesTransfer, encodeFavoritesTransfer } from './favorites-transfer.js';
import { createPickup, redeemPickup } from './favorites-pickup.js';
import { writeClipboardText } from './clipboard.js';
import { showClipboardFallback } from './clipboard-fallback.js';
import { shakeInvalid } from './ui-motion.js';

const maxFileMB = FAVORITES_BACKUP_LIMITS.maxFileBytes / (1024 * 1024);
const fileTooLarge = () => uiMsg('备份文件超过 {0} MB，无法处理。', maxFileMB);

function localDateStamp(now = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function downloadJson(text, { recovery = false } = {}) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  if (!recovery && blob.size > FAVORITES_BACKUP_LIMITS.maxFileBytes) {
    throw new FavoritesBackupError('FILE_TOO_LARGE', fileTooLarge());
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `novelai-tag-favorites-${recovery ? 'recovery-' : ''}${localDateStamp()}.json`;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  recordSiteEvent('export_success', recovery ? 'favorites_recovery' : 'favorites_json');
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function friendlyError(error) {
  if (!(error instanceof FavoritesBackupError)) {
    return error?.message || uiText('处理收藏备份时发生未知错误。');
  }
  if (error.details?.reason) return error.message;
  const messages = {
    INVALID_JSON: uiText('无法读取：文件不是有效的 JSON。'),
    INVALID_FORMAT: uiText('这不是法典图鉴的收藏备份。'),
    UNSUPPORTED_VERSION: uiText('该备份版本不受支持；如果版本较新，更新站点后再试。'),
    INVALID_ROOT: uiText('备份内容不完整或已经损坏，未进行恢复。'),
    INVALID_FAVORITES: uiText('备份内容不完整或已经损坏，未进行恢复。'),
    INVALID_ATLAS: uiText('备份缺少法典图鉴收藏，未进行恢复。'),
    INVALID_COMMUNITY: uiText('旧备份缺少共创收藏字段，未进行恢复。'),
    INVALID_ATLAS_ITEM: uiText('备份中包含无效的法典收藏标识，未进行恢复。'),
    INVALID_COMMUNITY_ITEM: uiText('备份中包含无效的共创收藏标识，未进行恢复。'),
    TOO_MANY_ITEMS: uiText('备份中的收藏数量超过 30,000 条，未进行恢复。'),
    FILE_TOO_LARGE: fileTooLarge(),
    STORAGE_READ_FAILED: uiText('无法读取当前浏览器收藏，未进行恢复。'),
    STORAGE_WRITE_FAILED: uiText('浏览器存储空间不足或不可用，收藏未发生变化。'),
    STORAGE_ROLLBACK_FAILED: uiText('收藏写入失败，且无法完整恢复原数据；重新导出当前收藏进行核对。'),
  };
  return messages[error.code] || error.message || uiText('备份内容无效，未进行恢复。');
}

function formatPickupExpiry(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return uiText('10 分钟内有效');
  const time = date.toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit' });
  return uiMsg('{0} 前有效', time);
}

function formatExportedAt(value) {
  if (!value) return uiText('未记录');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? uiText('未记录') : date.toLocaleString(uiLocale());
}

export function createBackupController(panel, { localEdition, readCurrent: read, resolveCodexes, emitFavoritesChanged, closeDuringReplay, visible, render }) {
  const byId = id => panel.querySelector('#' + id);
  const closeButton = byId('favoritesBackupClose');
  const replaceConfirm = byId('favoritesReplaceConfirm');
  const dialog = panel.querySelector('.favorites-backup-dialog');
  const replaceBackground = dialog
    ? [...dialog.children].filter(child => child !== replaceConfirm)
    : [];
  let selectedFileName = '';
  let parsedBackup = null;
  let mode = 'merge';
  let plans = null;
  let planErrors = {};
  let previewController = null;
  let libraryRevision = 0;
  let session = 0;
  let busy = false, operating = '', migrating = false;
  const scope = localEdition ? '' : favoritesBackupScope();
  let retired = false;
  const currentAccount = () => !retired && (localEdition || (scope !== null && scope === favoritesBackupScope()));
  let refreshAfterWrite = false, unseenPickup = false;
  let corruptRecovery = null;
  let exportedCorruptRaw;
  let pendingReplace = null;
  let confirmWarning = '';

  let status = '', error = '';
  let count = 0, empty = true, pickup = null;
  // 只把展示值交给 Vue。整份收藏、文件和恢复计划都不进响应式对象。
  function noChange() {
    const plan = plans?.[mode];
    return !plan || (!corruptRecovery && !plan.hasChanges);
  }
  function canRestore() {
    return !busy && !noChange() && (!corruptRecovery || (mode === 'replace' && exportedCorruptRaw === corruptRecovery.libraryRaw));
  }
  function paint() {
    if (retired) return;
    const plan = plans?.[mode];
    render({
      confirmation: pendingReplace?.message || '', confirmWarning,
      mode, canRestore: canRestore(), noop: noChange(), hasPreview: Boolean(plans),
      preview: plan ? {
        stats: plan.stats, name: selectedFileName || '收藏备份.json', date: formatExportedAt(parsedBackup.exportedAt),
      } : null,
      localEdition, maxFileMB, error, status, busy, task: operating, empty, pickup,
      guestRecoveries: localEdition ? [] : listGuestRecoveries().map(item => ({ ...item, date: formatExportedAt(item.at) })),
      count: corruptRecovery ? uiText('无法读取') : String(count), damaged: Boolean(corruptRecovery),
      noTransfer: empty || Boolean(corruptRecovery), emptyTitle: empty ? uiText('暂无收藏可备份') : '',
    }, actions);
  }
  const setStatus = value => { status = value || ''; paint(); };
  const setError = value => { error = value || ''; paint(); };
  const skippedStatus = count => count > 0
    ? uiMsg('{0} 条本地收藏格式异常，已跳过。', count)
    : '';
  const setBusy = value => {
    if (retired) return;
    operating = value;
    busy = Boolean(operating || migrating);
    panel.setAttribute('aria-busy', String(busy));
    paint();
  };

  function acceptSnapshot(current) {
    if (current.error) throw current.error;
    corruptRecovery = current.recovery || null;
    if (!corruptRecovery || exportedCorruptRaw !== corruptRecovery.libraryRaw) exportedCorruptRaw = undefined;
    if (corruptRecovery) error = uiText('当前收藏数据无法读取。先导出原始数据，再选择备份覆盖恢复。');
    count = current.atlasKeys.length;
    empty = !corruptRecovery && count === 0 && current.library.folders.length === 0;
    if (current.skippedCount) status = skippedStatus(current.skippedCount);
  }

  async function readCurrent() {
    const snapshot = await read();
    if (!currentAccount()) throw new FavoritesBackupError('ACCOUNT_CHANGED', uiText('账号已更换，请重新打开备份面板。'));
    acceptSnapshot(snapshot);
    return snapshot;
  }

  const exportLibrary = library => localEdition ? normalizeLibrary({
    ...library, items: library.items.filter(item => !item.key.startsWith('community:')),
  }) : library;

  async function refreshCounts() {
    const revision = ++libraryRevision;
    // 同次恢复会发出底层写入、图鉴和社区三次通知。等写入返回后再统一核对一次。
    if (operating === 'opening') return;
    if (operating === 'restore') {
      refreshAfterWrite = true;
      return;
    }
    const current = await read();
    if (!visible() || revision !== libraryRevision) return;
    acceptSnapshot(current);
    if (parsedBackup && plans && !busy) {
      const codexes = await resolveCodexes();
      if (!visible() || revision !== libraryRevision || busy || !parsedBackup) return;
      buildPlans(current, codexes);
    } else paint();
  }

  const replaceLayerId = 'favorites-replace-confirm';
  function setConfirmOpen(open) {
    if (retired) return;
    if (open && (!pendingReplace || !visible())) return;
    replaceConfirm.hidden = !open;
    replaceBackground.forEach(element => { element.inert = open; });
    if (visible()) {
      if (open) byId('favoritesReplaceBack').focus({ preventScroll: true });
      else if (plans) byId('favoritesRestoreBtn').focus({ preventScroll: true });
    }
  }

  registerHistoryLayer(replaceLayerId, {
    isOpen: () => !replaceConfirm.hidden,
    open: () => {
      if (!currentAccount() || !visible() || !pendingReplace || mode !== 'replace' || pendingReplace.backup !== parsedBackup) {
        discardHistoryLayer(replaceLayerId);
        return;
      }
      setConfirmOpen(true);
    },
    close: () => setConfirmOpen(false),
  });

  function hideConfirm({ forget = false } = {}) {
    if (replaceConfirm.hidden) return;
    if (!forget && (closeDuringReplay(replaceLayerId) || closeHistoryLayer(replaceLayerId))) return;
    setConfirmOpen(false);
    forgetHistoryLayer(replaceLayerId);
  }

  function renderPlan() {
    if (!plans?.[mode]) {
      status = '';
      setError(friendlyError(planErrors[mode]));
      return;
    }
    if (!corruptRecovery && !confirmWarning) error = '';
    setStatus(noChange() ? uiText('备份中的收藏、收藏夹和备注与当前一致。') : '');
  }

  function clearPlan() {
    selectedFileName = '';
    parsedBackup = null;
    plans = null;
    planErrors = {};
    pendingReplace = null;
    confirmWarning = '';
    mode = 'merge';
  }

  function resetImport() {
    clearPlan();
    hideConfirm({ forget: true });
    error = status = '';
  }

  const previewInput = (current, codexes) => ({
    currentLibrary: current.library, currentCommunityIds: current.communityIds, codexes, preserveCommunity: localEdition,
  });

  const buildPlans = (current, codexes, prepared) => {
    const result = prepared || previewLibraryRestore({ ...previewInput(current, codexes), backup: parsedBackup });
    plans = result.plans;
    planErrors = result.errors;
    if (corruptRecovery) mode = 'replace';
    renderPlan();
  };

  // 保存用户实际看见的那一版；后续的计数刷新不能偷偷更新确认依据。
  function presentReplacePlan(plan, recoveryRaw, warning = '') {
    const clear = localEdition
      ? plan.stats.atlas.current > 0 && plan.stats.atlas.total === 0
      : plan.stats.willClearAll;
    const source = localEdition ? '本地法典收藏' : '收藏';
    const label = hasUiGroup('backup') ? uiText(source) : source;
    let message = clear
      ? uiMsg('备份为空，覆盖后会清空全部{0}。建议先导出当前备份。', label)
      : uiMsg('覆盖将删除当前设备中未出现在备份里的 {0} 条{1}。{2}', plan.stats.atlas.removed, label, localEdition ? uiText('建议先导出当前备份。') : '');
    message = recoveryRaw !== undefined
      ? uiText('当前收藏数据无法读取。确认覆盖后，将用选中的备份替换当前收藏、收藏夹、归类和备注。')
      : message + (' ' + uiText('收藏夹、归类和备注将按备份恢复。'));
    pendingReplace = { plan, backup: parsedBackup, recoveryRaw, message };
    confirmWarning = warning;
    paint();
    if (!visible()) return;
    if (replaceConfirm.hidden) openHistoryLayer(replaceLayerId);
    setConfirmOpen(true);
  }

  const backgroundPreview = async (payload, signal) => {
    let worker, timer, cancel;
    try {
      worker = new Worker(new URL('./favorites-preview-worker.js', import.meta.url), { type: 'module' });
      return await new Promise(resolve => {
        // 加载模块失败或浏览器不支持时回到相同的本机算法。数据校验失败则原样报告。
        worker.onerror = event => { event.preventDefault(); resolve(null); };
        worker.onmessageerror = () => resolve(null);
        worker.onmessage = event => resolve(event.data);
        timer = setTimeout(() => resolve(null), 12000);
        cancel = () => resolve(null);
        signal?.addEventListener('abort', cancel, { once: true });
        worker.postMessage(payload);
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      worker?.terminate();
      if (cancel) signal?.removeEventListener('abort', cancel);
    }
  };

  const prepareImportText = async (text, label, signal) => {
    const bytes = new TextEncoder().encode(String(text || '')).byteLength;
    if (bytes > FAVORITES_BACKUP_LIMITS.maxFileBytes) {
      throw new FavoritesBackupError('FILE_TOO_LARGE', fileTooLarge());
    }
    selectedFileName = label;
    const codexes = await resolveCodexes();
    signal?.throwIfAborted();
    // 跨页写入会刷新计数。旧库算出的摘要和按钮状态不能覆盖新库，重新取一次快照；
    // 若另一页持续写入，第二次冲突后用当前快照同步计算，避免无限重启 Worker。
    let current, prepared;
    for (let attempt = 0; ; attempt++) {
      const revision = libraryRevision;
      current = await read();
      signal?.throwIfAborted();
      if (revision !== libraryRevision && attempt < 2) continue;
      if (attempt >= 2 || typeof Worker !== 'function' || (bytes < 65536 && current.library.items.length < 500)) break;
      setStatus(uiText('正在核对收藏和收藏夹…'));
      const result = await backgroundPreview({ ...previewInput(current, codexes), text }, signal);
      signal?.throwIfAborted();
      setStatus('');
      if (result?.error) throw new FavoritesBackupError(result.error.code, result.error.message);
      if (revision !== libraryRevision) continue;
      prepared = result;
      break;
    }
    acceptSnapshot(current);
    parsedBackup = prepared?.backup || parseLibraryBackup(text, codexes);
    buildPlans(current, codexes, prepared);
    if (current.skippedCount) {
      const currentStatus = status;
      setStatus(`${currentStatus}${currentStatus ? ' ' : ''}${skippedStatus(current.skippedCount)}`);
    }
  };

  // 仅文件/粘贴预览可被关闭中断。取件码可能已被消费，确认写入也必须走完原有事务。
  const localPreview = async (read, label) => {
    if (busy) return;
    const controller = new AbortController();
    previewController = controller;
    const { signal } = controller;
    setBusy('preview');
    try {
      const text = await read();
      if (!signal.aborted) await prepareImportText(text, label, signal);
    } catch (error) {
      if (!signal.aborted) setError(friendlyError(error));
    } finally {
      if (previewController === controller) {
        previewController = null;
        setBusy('');
        if (visible() && plans) byId('favoritesRestoreBtn').focus();
      }
    }
  };

  const cancelPreview = () => {
    if (!previewController) return;
    previewController.abort();
    previewController = null;
    setStatus('');
    setBusy('');
  };
  function blockClose() {
    if (busy && operating !== 'opening' && !previewController) return true;
    cancelPreview();
    if (replaceConfirm.hidden) return false;
    hideConfirm();
    return true;
  }

  function open(first, migrationBusy) {
    resetImport();
    pickup = null;
    exportedCorruptRaw = undefined;
    empty = true;
    count = 0;
    corruptRecovery = null;
    migrating = migrationBusy;
    try { acceptSnapshot(first); } catch (e) { error = friendlyError(e); }
    setBusy('');
    const input = byId('favoritesPickupInput');
    if (input) input.value = '';
  }

  async function restore({ plan: previewPlan, backup, recoveryRaw }) {
    if (!previewPlan || busy || !visible() || !currentAccount()) return;
    if (recoveryRaw !== undefined && exportedCorruptRaw !== recoveryRaw) {
      confirmWarning = recoveryRaw !== corruptRecovery?.libraryRaw
        ? uiText('当前收藏数据已改变，请返回检查最新收藏。')
        : uiText('当前原始数据尚未导出，使用「导出当前原始数据」保存后再恢复。');
      setError(confirmWarning);
      return;
    }
    error = confirmWarning = '';
    refreshAfterWrite = false;
    setBusy('restore');
    try {
      const { result, plan } = await restoreLibraryFavorites({
        backup, mode: previewPlan.mode, codexes: await resolveCodexes(), preserveCommunity: localEdition, stillCurrent: currentAccount,
        ...(recoveryRaw === undefined ? {} : { expectedCorruptRaw: recoveryRaw }),
        ...(previewPlan.mode === 'replace' ? { expectedReplaceReview: previewPlan.replaceReview } : {}),
      });
      if (!currentAccount()) return;
      corruptRecovery = null;
      exportedCorruptRaw = undefined;
      clearPlan();
      emitFavoritesChanged(localEdition ? ['atlas'] : ['atlas', 'community']);
      refreshAfterWrite = true;
      hideConfirm();
      if (plan.mode === 'replace') {
        const label = localEdition ? uiText('本地法典收藏') : uiText('收藏');
        const total = localEdition ? plan.stats.atlas.total : result.atlasKeys.length;
        status = uiMsg('覆盖完成：{0} {1} 条，收藏夹 {2} 个。', label, total, plan.stats.folders.total);
      } else {
        const stats = localEdition ? plan.stats.atlas : plan.stats.all;
        status = uiMsg('恢复完成：新增 {0} 条收藏，{1} 条已存在，收藏夹 {2} 个。', stats.added, stats.duplicate, plan.stats.folders.total);
      }
      if (visible()) closeButton.focus({ preventScroll: true });
    } catch (e) {
      if (!currentAccount()) return;
      error = friendlyError(e);
      if (e.code === 'REPLACE_PLAN_CHANGED' && e.details?.current) {
        parsedBackup = backup;
        acceptSnapshot(e.details.current);
        confirmWarning = error;
        buildPlans(e.details.current, await resolveCodexes());
        // 旧确认已被拒绝。用户仍在此层时才呈现新损失清单，不自动提交或重开。
        if (plans.replace && !replaceConfirm.hidden) presentReplacePlan(plans.replace, recoveryRaw, error);
      }
      if (!replaceConfirm.hidden) confirmWarning = error;
    } finally {
      if (refreshAfterWrite && visible() && currentAccount()) {
        setBusy('refresh');
        try { await refreshCounts(); } catch (e) { error = friendlyError(e); }
      }
      refreshAfterWrite = false;
      setBusy('');
      if (visible() && !replaceConfirm.hidden && currentAccount()) byId('favoritesReplaceBack').focus();
    }
  }

  // 每次导出重读当前库。界面的计数和预览都不能替代本次快照。
  function serialize(current, codexes, maxBytes) {
    if (!current.atlasKeys.length && !current.library.folders.length && (localEdition || !current.communityIds.length)) {
      setStatus(current.skippedCount ? uiMsg('暂无有效收藏可备份。{0}', skippedStatus(current.skippedCount)) : uiText('暂无收藏可备份'));
      return null;
    }
    return serializeLibraryFavorites({
      library: exportLibrary(current.library), communityIds: localEdition ? [] : current.communityIds,
      codexes, exportedAt: new Date().toISOString(), maxBytes,
    });
  }

  async function runTask(name, work) {
    if (busy || !visible() || !currentAccount()) return;
    error = status = '';
    setBusy(name);
    try {
      await work();
    } catch (e) {
      if (name === 'json' || name === 'text') recordSiteEvent('frontend_error', 'export');
      setError(friendlyError(e));
    } finally {
      // 取件码只能用一次。请求中按下系统返回，保留已取到的内容供下次检查。
      if (!visible() && (name === 'redeem' || name === 'create')) unseenPickup = true;
      setBusy('');
    }
  }

  function exportJson() {
    return runTask('json', async () => {
      const codexes = await resolveCodexes();
      const current = await readCurrent();
      if (!currentAccount()) return;
      if (corruptRecovery) {
        const recovery = localEdition ? { ...corruptRecovery, communityRaw: null } : corruptRecovery;
        downloadJson(JSON.stringify(recovery, null, 2), { recovery: true });
        exportedCorruptRaw = corruptRecovery.libraryRaw;
        if (plans) renderPlan();
        setStatus(uiText('原始数据已导出。选择收藏备份后可覆盖恢复。'));
        return;
      }
      const json = serialize(current, codexes);
      if (!json) return;
      downloadJson(json);
      const exported = localEdition
        ? uiMsg('备份已导出：本地法典收藏 {0} 条，收藏夹 {1} 个。', current.atlasKeys.length, current.library.folders.length)
        : uiMsg('备份已导出：收藏 {0} 条，收藏夹 {1} 个。', current.atlasKeys.length, current.library.folders.length);
      setStatus(`${exported}${skippedStatus(current.skippedCount)}`);
    });
  }

  function exportGuest(target) {
    return runTask('json', async () => {
      const codexes = await resolveCodexes();
      if (!currentAccount() || !visible()) return;
      downloadJson(exportGuestRecovery(target, { codexes }));
      setStatus(uiText('已导出原游客收藏，可在下方选择此 JSON 备份恢复。'));
    });
  }

  async function buildTransferText() {
    const codexes = await resolveCodexes();
    const current = await readCurrent();
    if (corruptRecovery) {
      setError(uiText('当前收藏数据无法读取，使用「导出当前原始数据」保存。'));
      return null;
    }
    // 文本和取件码共用原有解压上限，仍可先从导出副本中去掉展示快照。
    try {
      const json = serialize(current, codexes, FAVORITES_TRANSFER_MAX_BYTES);
      return json ? { transfer: await encodeFavoritesTransfer(json), current } : null;
    } catch (error) {
      if (error.code !== 'FILE_TOO_LARGE') throw error;
      setError(uiText('收藏超过迁移文本的 2 MB 上限，改用「导出 JSON」。'));
      return null;
    }
  }

  async function copyText(trigger) {
    const turn = session;
    const canWrite = () => visible() && turn === session && currentAccount();
    return runTask('text', async () => {
      const built = await buildTransferText();
      if (!built) return;
      const { transfer } = built;
      const result = await writeClipboardText(transfer, { canWrite });
      if (!canWrite()) return;
      if (!result.ok) {
        recordSiteEvent('frontend_error', 'clipboard');
        const shown = showClipboardFallback(transfer, { trigger });
        setStatus(shown ? uiText('自动复制未成功，已打开手动复制面板。') : uiText('自动复制未成功，改用 JSON 文件。'));
        return;
      }
      recordSiteEvent('copy_success', 'text');
      recordSiteEvent('export_success', 'favorites_text');
      setStatus(`${transfer.length > 10_000 ? uiText('迁移文本较长，聊天工具可能截断；建议同时保留 JSON 文件。') : uiText('迁移文本已复制，可发送给自己并在另一台设备粘贴恢复。')}${skippedStatus(built.current.skippedCount)}`);
    });
  }

  async function copyCode(trigger) {
    if (!pickup || busy || localEdition) return;
    const code = pickup.code;
    const turn = session;
    const canWrite = () => visible() && code === pickup?.code && turn === session && currentAccount();
    const result = await writeClipboardText(code, { canWrite });
    if (!canWrite()) return;
    if (result.ok) setStatus(uiText('取件码已复制。'));
    else if (!showClipboardFallback(code, { trigger })) setStatus(uiText('自动复制未成功，手动抄写取件码。'));
  }

  async function createCode() {
    if (busy || localEdition) return;
    pickup = null;
    await runTask('create', async () => {
      const built = await buildTransferText();
      if (!built || !currentAccount()) return;
      const result = await createPickup(built.transfer);
      if (!currentAccount()) return;
      pickup = { code: result.code, expiry: formatPickupExpiry(result.expiresAt) };
      const { current } = built;
      setStatus(uiMsg('取件码已生成：收藏 {0} 条，收藏夹 {1} 个。{2}', current.atlasKeys.length, current.library.folders.length, skippedStatus(current.skippedCount)));
    });
    if (pickup && visible()) byId('favoritesPickupCopyBtn').focus();
  }

  async function redeem(input) {
    if (busy || localEdition) return;
    const source = input.value;
    resetImport();
    await runTask('redeem', async () => {
      if (!source.trim()) { setError(uiText('输入取件码后再取件。')); return; }
      const { code, payload } = await redeemPickup(source);
      if (!currentAccount()) return;
      input.value = '';
      const text = await decodeFavoritesTransfer(payload);
      if (currentAccount()) await prepareImportText(text, uiMsg('取件码 {0}', code));
    });
    if (!visible() || !currentAccount()) return;
    if (error && !plans) {
      input.focus();
      shakeInvalid(input);
    } else {
      byId('favoritesImportPreview').scrollIntoView({ block: 'nearest' });
    }
  }

  function importFile(file) {
    if (busy || !visible()) return;
    resetImport();
    if (file.size > FAVORITES_BACKUP_LIMITS.maxFileBytes) {
      setError(fileTooLarge());
      return;
    }
    return localPreview(() => file.text(), file.name);
  }

  function importText(source) {
    if (busy || !visible()) return;
    resetImport();
    if (!source.trim()) {
      setError(uiText('粘贴迁移文本或 JSON 后再恢复。'));
      return;
    }
    return localPreview(() => decodeFavoritesTransfer(source), uiText('粘贴的迁移文本'));
  }

  function selectMode(value) {
    if (busy || !plans || (value !== 'replace' && (value !== 'merge' || corruptRecovery))) return;
    mode = value;
    confirmWarning = '';
    pendingReplace = null;
    hideConfirm();
    renderPlan();
  }

  function requestRestore() {
    if (!canRestore() || !visible()) return;
    if (mode === 'replace') presentReplacePlan(plans.replace, corruptRecovery?.libraryRaw);
    else return restore({ plan: plans.merge, backup: parsedBackup });
  }

  const actions = {
    createCode, copyCode, redeem, copyText, exportJson, exportGuest, importFile, importText, selectMode, requestRestore,
    goBack() { if (!busy) hideConfirm(); },
    confirm() { if (pendingReplace && !replaceConfirm.hidden) return restore(pendingReplace); },
  };

  return {
    open, blockClose, status: setStatus, error: setError, refresh: refreshCounts,
    retire() {
      // 关闭后可恢复取件结果仅限原会话。换号时清空表单、取件码和预案，迟到的任务不再绘制。
      session++;
      libraryRevision++;
      cancelPreview();
      clearPlan();
      pickup = corruptRecovery = null;
      exportedCorruptRaw = undefined;
      status = error = '';
      count = 0; empty = true;
      if (!replaceConfirm.hidden) { setConfirmOpen(false); discardHistoryLayer(replaceLayerId); }
      for (const id of ['favoritesImportFile', 'favoritesImportText', 'favoritesPickupInput']) {
        const input = byId(id);
        if (input) input.value = '';
      }
      setBusy('');
      retired = true;
    },
    loading() {
      if (operating === 'opening') return;
      clearPlan();
      status = error = '';
      pickup = null;
      empty = true;
      count = '…';
      corruptRecovery = null;
      setBusy('opening');
    },
    dismiss() {
      session += 1;
      libraryRevision += 1;
      cancelPreview();
    },
    migration(value) { migrating = value; setBusy(operating); },
    resumeBusy() {
      if (operating && operating !== 'opening' && !previewController) return true;
      if (!unseenPickup) return false;
      unseenPickup = false;
      void refreshCounts().catch(e => setError(friendlyError(e)));
      return true;
    },
  };
}

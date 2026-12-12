/* 方案持久化由 store 单写；每个方案的本地草稿独立保留，冲突不覆盖输入。 */
import { copyText } from './copy.js';
import { dismissToast, toast } from './feedback.js';
import { readPreference, writePreference } from './preferences-storage.js';
import { state } from './state.js';
import { isTagZhComplete, isTagZhEnabled, loadTagZh, lookupLoadedTagZh, onTagZhChange } from './tag-zh.js';
import { createRelayEditor } from './tag-relay-editor.js';
import { isRelayRailOpen } from './tag-relay-rail.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { foldRanges, tokens } from './tag-relay-text.js';
import { clearCopyHistory, compilePlanChannel, copyPlan, createPlan, deletePlan, getActivePlan, getPlan,
  planFolds, planForSession, recordCopyHistory, renamePlan, replacePlanText, restoreHistoryAsPlan, setActivePlan } from './tag-relay-v4.js';
import { commitRelay, getRelayStorageIssue, initializeRelay, relayState, subscribeRelay } from './tag-relay-store.js';
import { cancelRelayAction, requestRelayAction } from './tag-relay-action.js';
import { setupRelayBackup } from './tag-relay-backup.js';
import { createSelectMenu } from './select-menu.js';

export const RELAY_SOURCE_MIME = 'application/x-relay-source';
const FORMAT_PREF_KEY = 'fadian-relay-format', JOIN_PREF_KEY = 'fadian-relay-join';
let refs, editor, picker, ready;
let mobileOutputQuery, closeMobileOutput = () => {};
let shelfSyncListener = () => {};
let activeId = '', loading = false, outputFormat = 'nai', joinMode = 'comma';
let latest = { positive: '', negative: '' };
export function setComposeSyncListener(listener) {
  shelfSyncListener = typeof listener === 'function' ? listener : () => {};
}
export function activeChannel() {
  return editor ? editor.getSession().channel : 'positive';
}
export function activeChannelSourceKeys(channel) {
  return editor ? editor.getChannelSourceKeys(channel) : { keys: new Set(), entryIds: new Set() };
}
export function findSourceInPlan(entry, options = {}) {
  if (!editor || !entry || snapshotLocked(entry)) return null;
  return editor.focusSource(entry, options);
}
const drafts = new Map(), requestedZh = new Set();
const FORMAT_LABELS = { nai: 'NAI', sd: 'SD', plain: '纯文本' };
const JOIN_LABELS = { comma: '逗号', newline: '逗号换行' };
const element = (tag, className, text) => {
  const node = document.createElement(tag); node.className = className;
  if (tag === 'button') node.classList.add('ui-press');
  if (text !== undefined) node.textContent = text;
  return node;
};
function warmTranslations(codexId) {
  if (!isRelayRailOpen() || !isTagZhEnabled()) return;
  const id = String(codexId || '');
  if (requestedZh.has(id)) return;
  requestedZh.add(id); void loadTagZh(id).then(() => {
    if (isRelayRailOpen() && isTagZhEnabled()) editor?.render();
  }).finally(() => {
    // 保留在途/重绘重入守卫；临时失败交还给下一次打开或加入素材，冷却由 loader 统一管理。
    if (!isTagZhComplete(id)) requestedZh.delete(id);
  });
}
function warmComposeTranslations() {
  if (!editor || !isRelayRailOpen() || !isTagZhEnabled()) return;
  const session = editor.getSession(), value = session[session.channel];
  // 空栏和折叠块只显示原文或项数；出现普通 tag 时才需要对照表。
  if (!value || !tokens(value.text).some(token => !value.folds.has(token.fold))) return;
  warmTranslations(state.codex?.id);
  for (const fold of value.folds.values()) if (!snapshotLocked(fold)) warmTranslations(fold.codexId);
}
function translate(token) {
  return isTagZhEnabled() ? lookupLoadedTagZh(token.name || token.core || '', [token.codexId, state.codex?.id])?.zh || '' : '';
}
function currentDraft() { return drafts.get(activeId); }
function scheduleDraftSave(draft) {
  clearTimeout(draft.timer);
  draft.timer = setTimeout(async () => { draft.timer = 0; await saveDraft(draft); }, 160);
}
function draftSaveBlocked(draft) {
  if (getRelayStorageIssue() !== 'rollback' && draft.issue !== 'rollback') return false;
  draft.issue = 'rollback'; renderSaveState(); return true;
}
function draftFor(plan) {
  const existing = drafts.get(plan.id);
  if (existing && !existing.dirty && !existing.saving && existing.revision !== plan.revision) drafts.delete(plan.id);
  if (!drafts.has(plan.id)) drafts.set(plan.id, { plan: structuredClone(plan), revision: plan.revision,
    generation: 0, dirty: false, issue: '', saving: null, copying: null, activeCopyId: '', timer: 0 });
  return drafts.get(plan.id);
}
function openPlan(plan) {
  if (!plan) return;
  const draft = draftFor(plan);
  activeId = plan.id; loading = true;
  try { editor.loadPlan(draft.plan); } finally { loading = false; }
  warmComposeTranslations();
  renderOutput(); renderManager(); renderSaveState();
}
function editorChanged(meta = {}) {
  if (refs && refs.lane.contains(refs.inlineAction)) cancelRelayAction();
  if (!editor || loading) return;
  if (meta.content !== false && currentDraft()) {
    const draft = currentDraft();
    draft.plan = planForSession(draft.plan, editor.getSnapshot(), { gc: false });
    draft.generation += 1; draft.dirty = true;
    scheduleDraftSave(draft);
    renderSaveState();
  }
  warmComposeTranslations(); renderOutput();
}
async function saveDraft(draft) {
  clearTimeout(draft.timer); draft.timer = 0;
  if (draftSaveBlocked(draft)) return false;
  if (draft.copying) return await draft.copying;
  if (draft.saving) return await draft.saving;
  if (!draft.dirty) return true;
  if (['conflict', 'missing-plan'].includes(draft.issue)) return false;
  draft.saving = (async () => {
    while (draft.dirty) {
      const generation = draft.generation, revision = draft.revision;
      const snapshot = structuredClone(draft.plan);
      const result = await commitRelay(next => {
        const saved = replacePlanText(next, snapshot.id, snapshot, { expectedRevision: revision });
        /* 副本已写出后仍可能收到输入。正文与 active 一起提交，刷新才能回到尾段所在方案；
           对端随后选择了其它方案时保留它的选择，不无条件改回本页。 */
        if (saved.ok && draft.activeCopyId && next.activePlanId === draft.activeCopyId) setActivePlan(next, snapshot.id);
        return saved;
      },
        { changed: 'plan', planId: snapshot.id, revision });
      if (!result.ok) { draft.issue = result.reason; return false; }
      const saved = getPlan(relayState(), snapshot.id);
      draft.revision = saved.revision; draft.plan.revision = saved.revision;
      draft.activeCopyId = ''; draft.issue = ''; draft.dirty = generation !== draft.generation;
    }
    return true;
  })();
  renderSaveState();
  try { return await draft.saving; }
  finally { draft.saving = null; renderSaveState(); }
}
export async function flushCompose() {
  return currentDraft() ? await saveDraft(currentDraft()) : true;
}
async function saveDraftAsCopy(draft) {
  if (draftSaveBlocked(draft)) return false;
  if (draft.copying) return await draft.copying;
  clearTimeout(draft.timer); draft.timer = 0;
  const generation = draft.generation, snapshot = structuredClone(draft.plan), previousActiveId = relayState().activePlanId;
  let resumeSave = false, activatedCopyId = '';
  draft.copying = (async () => {
    if (draft.saving) await draft.saving;
    const result = await commitRelay(next => {
      const copy = createPlan(next, `${snapshot.name}（本页副本）`, { activate: false });
      const saved = replacePlanText(next, copy.id, snapshot, { expectedRevision: copy.revision });
      /* 点击快照另存成功后，只有本页未继续输入、对端未改变选择时才切到它。
         尾段仍保存原方案，不能先持久选择一份缺尾段的副本。 */
      if (saved.ok && generation === draft.generation && drafts.get(snapshot.id) === draft
        && activeId === snapshot.id && next.activePlanId === previousActiveId) {
        setActivePlan(next, copy.id); activatedCopyId = copy.id;
      }
      return saved;
    }, { changed: 'plan' });
    if (!result.ok) { draft.issue = result.reason; return false; }
    /* 只清除已保存的 generation。等锁时再输入的内容仍留在原草稿，提示未保存，
       用户可以继续编辑或再次另存；不能用点击时的副本重建编辑器吞掉尾段。 */
    if (drafts.get(snapshot.id) !== draft) return true;
    if (generation !== draft.generation) {
      if (draft.dirty) {
        if (activatedCopyId) draft.activeCopyId = activatedCopyId;
        if (!draft.issue) draft.issue = 'unsaved-copy';
        resumeSave = !['conflict', 'missing-plan', 'rollback'].includes(draft.issue);
      }
      return false;
    }
    clearTimeout(draft.timer);
    drafts.delete(snapshot.id);
    if (activeId === snapshot.id) openPlan(getPlan(relayState(), result.result.plan.id));
    return true;
  })();
  renderSaveState();
  try { return await draft.copying; }
  finally {
    draft.copying = null;
    /* 等副本时 debounce 可能已经只等待 copying 而耗尽；先释放 copying 再补排。
       对端已改动的草稿仍要求人工另存，不能用自动保存覆盖原方案。 */
    if (resumeSave && drafts.get(snapshot.id) === draft && draft.dirty
      && !['conflict', 'missing-plan', 'rollback'].includes(draft.issue)
      && getRelayStorageIssue() !== 'rollback') scheduleDraftSave(draft);
    renderSaveState();
  }
}
function renderSaveState() {
  if (!refs) return;
  const draft = currentDraft();
  refs.saveState.replaceChildren();
  const storageIssue = getRelayStorageIssue();
  const issue = storageIssue === 'rollback' ? storageIssue : draft?.issue || storageIssue;
  /* 正常逐字保存不插入状态行，避免每次输入把正文与光标上下推移。 */
  refs.saveState.hidden = !issue;
  if (refs.saveState.hidden) return;
  refs.saveState.append(element('span', '', issue === 'rollback'
    ? '保存结果未能确认。先手动复制本页输入，再点「重新加载页面」检查方案。' : issue === 'conflict' || issue === 'missing-plan'
    ? '另一页面已更新方案，本页输入已保留' : issue ? '尚未保存，输入仍在本页' : '正在保存…'));
  const action = (label, run) => {
    const button = element('button', '', label); button.type = 'button'; button.onclick = run; refs.saveState.append(button);
  };
  if (!issue) return;
  if (issue === 'rollback') { action('重新加载页面', () => window.location.reload()); return; }
  if (!['conflict', 'missing-plan'].includes(issue)) action('重试保存', async () => {
    if (getRelayStorageIssue() === 'rollback') { renderSaveState(); return; }
    await initializeRelay();
    if (getRelayStorageIssue() === 'rollback') { renderSaveState(); return; }
    if (draft) draft.issue = ''; await flushCompose(); renderSaveState();
  });
  action('另存副本', async () => { if (draft) await saveDraftAsCopy(draft); });
  if (issue === 'conflict' || issue === 'missing-plan') action('载入已保存版本', async () => {
    if (!await requestRelayAction({ title: '放弃本页未保存输入？', message: '载入另一页面保存的版本。', confirmLabel: '载入', danger: true })) return;
    if (getRelayStorageIssue() === 'rollback') { renderSaveState(); return; }
    drafts.delete(activeId); openPlan(getPlan(relayState(), activeId) || getActivePlan(relayState()));
  });
}
function syncStoredState(_, meta = {}) {
  if (!editor) return;
  const draft = currentDraft(), stored = getPlan(relayState(), activeId);
  if (!draft) openPlan(getActivePlan(relayState()));
  else if (!draft.saving && (!stored || stored.revision !== draft.revision)) {
    if (draft.dirty) { draft.issue = stored ? 'conflict' : 'missing-plan'; renderSaveState(); }
    else { drafts.delete(activeId); openPlan(stored || getActivePlan(relayState())); }
  }
  renderManager(); renderHistory(); renderSaveState();
  if (meta.source !== 'local') renderOutput();
}
function renderManager() {
  if (!picker) return;
  const plans = relayState().plans;
  picker.setOptions(plans.map(plan => ({ value: plan.id, label: plan.name })));
  picker.setValue(activeId);
  refs.planSelect.replaceChildren(...plans.map(plan => {
    const option = element('option', '', plan.name); option.value = plan.id; return option;
  }));
  refs.planSelect.value = activeId;
}
async function switchPlan(id) {
  if (!await flushCompose()) { renderManager(); return; }
  const result = await commitRelay(next => setActivePlan(next, id), { changed: 'plan' });
  if (result.ok) openPlan(getPlan(relayState(), id));
}
export async function addSourceToPlan(entry, options = {}) {
  if (ready) await ready;
  if (!editor || !entry || snapshotLocked(entry)) { toast('该素材当前无法加入方案', '!'); return null; }
  if (entry.channel === 'character-negative') { toast('角色负面不能加入方案，复制后粘贴到对应角色的负面栏', '!'); return null; }
  const result = editor.insertSource(entry, options);
  if (result) await flushCompose();
  else if ((options.negativeOnly || options.channel === 'negative' || editor.getSession().channel === 'negative')
    && !String(entry.negative || '').trim()) {
    toast('该素材没有负面提示词', '!');
  }
  return result;
}
function mergedTotal(records = []) { return records.reduce((sum, item) => sum + item.dropped, 0); }
function mergedNote(node, label, records = []) {
  node.textContent = label;
  const total = mergedTotal(records); if (!total) return;
  const detail = records.map(record => record.token).slice(0, 6).join('、');
  const button = element('button', 'tag-relay-merged', `${label ? ' · ' : ''}已合并 ${total} 条重复`);
  button.type = 'button'; button.title = detail; button.onclick = () => toast(`已合并重复：${detail}`); node.append(button);
}
function livePlan() { return planForSession(currentDraft()?.plan || {}, editor.getSnapshot(), { gc: false }); }
function compiledChannel(channel) {
  return compilePlanChannel(livePlan(), channel, { dedupe: editor.getSession().dedupe, isLocked: snapshotLocked, target: outputFormat, joinMode });
}
export function renderComposeCounters() {
  if (!refs || !editor) return;
  const session = editor.getSession(), current = session[session.channel];
  const list = tokens(current.text);
  const disabled = list.filter(t => t.off && !(t.fold && snapshotLocked(current.folds.get(t.fold)))).length;
  const channelLabel = session.channel === 'positive' ? '正向' : '负面';
  refs.planStats.textContent = disabled ? `已停用 ${disabled} 项` : '';
  if (refs.enableAllBtn) refs.enableAllBtn.hidden = !disabled;
  if (refs.clearChannelBtn) refs.clearChannelBtn.hidden = !list.length;
  if (refs.menuEnableAll) {
    refs.menuEnableAll.hidden = !disabled;
    refs.menuEnableAll.textContent = disabled ? `全部启用（${disabled}）` : '全部启用';
  }
  if (refs.menuClearChannel) {
    refs.menuClearChannel.hidden = !list.length;
    refs.menuClearChannel.textContent = `清空当前${channelLabel}`;
  }
}
function renderOutput() {
  if (!refs || !editor) return;
  const positive = compiledChannel('positive'), negative = compiledChannel('negative');
  latest = { positive: positive.text, negative: negative.text };
  refs.positiveOut.value = latest.positive; refs.negativeOut.value = latest.negative;
  mergedNote(refs.positiveMeta, `${positive.tokens.length} 段 · ${latest.positive.length} 字符`, positive.merged);
  mergedNote(refs.negativeMeta, `${negative.tokens.length} 段 · ${latest.negative.length} 字符`, negative.merged);
  refs.copyPositive.disabled = !latest.positive; refs.copyNegative.disabled = !latest.negative;
  refs.copyAll.disabled = !latest.positive && !latest.negative;
  refs.copyAll.classList?.toggle('is-redundant', Boolean(latest.positive && !latest.negative));
  refs.copyNegative.classList?.toggle('is-redundant', !latest.negative);
  refs.copyPositiveHint.textContent = latest.positive ? `${positive.tokens.length} 个正向 tag` : '还没有正向内容';
  refs.outputSummary.textContent = `${FORMAT_LABELS[outputFormat]} · ${JOIN_LABELS[joinMode]}`;
  refs.dedupe.checked = editor.getSession().dedupe;
  const merged = [...positive.merged, ...negative.merged];
  refs.outputNote.hidden = !mergedTotal(merged); mergedNote(refs.outputNote, '', merged);
  renderComposeCounters();
  shelfSyncListener();
}
export function refreshComposeAccess() {
  dismissToast({ clear: true }); editor?.refreshAccess(); renderOutput(); renderHistory();
}
export function renderCompose() {
  if (!editor) return;
  syncStoredState(); warmComposeTranslations(); editor.render(); renderOutput();
}
function safeSnapshot(plan, channels) {
  const safe = structuredClone(plan);
  for (const channel of ['positive', 'negative']) {
    const value = safe[channel];
    if (!channels.includes(channel)) { safe[channel] = { text: '', folds: {} }; continue; }
    for (const token of tokens(value.text).reverse()) {
      if (foldRanges(token.core).some(range => snapshotLocked(value.folds[range.name]))) {
        value.text = value.text.slice(0, token.start) + value.text.slice(token.end);
      }
    }
    const names = new Set(foldRanges(value.text).map(range => range.name));
    value.folds = Object.fromEntries(Object.entries(value.folds).filter(([name]) => names.has(name)));
  }
  return safe;
}
async function copyOutput(channel, trigger) {
  if (!await flushCompose()) return;
  renderOutput();
  const channels = channel === 'both' ? ['positive', 'negative'] : [channel];
  const text = channel === 'both' ? [latest.positive, latest.negative && `Negative:\n${latest.negative}`].filter(Boolean).join('\n\n') : latest[channel];
  if (!text) return;
  const plan = safeSnapshot(livePlan(), channels), sources = planFolds(plan);
  const label = channel === 'both' ? '全部提示词' : channel === 'positive' ? '正向提示词' : '负面提示词';
  const output = { positive: channels.includes('positive') ? latest.positive : '', negative: channels.includes('negative') ? latest.negative : '' };
  const copied = await copyText(text, `已复制${label}`, trigger, { convert: false, promptCopy: true, sampleLabel: `已复制${label}`, sampleCount: false,
    accessGuard: () => sources.every(fold => !snapshotLocked(fold)), onAccessBlocked: () => toast('方案中有内容已因权限变化锁定', '!') });
  if (copied?.ok && sources.every(fold => !snapshotLocked(fold))) {
    await commitRelay(next => recordCopyHistory(next, { plan, output, target: outputFormat, joinMode, channel }), { changed: 'history' });
  }
}
function historyLocked(record) { return !record.snapshotComplete || planFolds(record.plan).some(snapshotLocked); }
function historyText(record) {
  return record.channel === 'positive' ? record.positive : record.channel === 'negative' ? record.negative
    : [record.positive, record.negative && `Negative:\n${record.negative}`].filter(Boolean).join('\n\n');
}
function renderHistory() {
  if (!refs) return;
  const history = relayState().history;
  refs.historyStatus.textContent = history.length ? String(history.length) : '';
  refs.historyList.replaceChildren(); refs.historyClear.disabled = !history.length;
  if (refs.history.hidden) return;
  if (!history.length) { refs.historyList.append(element('p', 'tag-relay-history-empty', '还没有成品记录')); return; }
  for (const record of history) {
    const card = element('article', 'tag-relay-history-card'), locked = historyLocked(record);
    card.dataset.historyId = record.id;
    card.append(element('b', '', locked ? record.snapshotComplete ? '内容已锁定' : '记录缺少完整快照' : record.label));
    if (locked) { card.append(element('p', 'tag-relay-history-locked', record.snapshotComplete
      ? '当前权限下不可查看、复制或恢复' : '无法核验原内容，不能查看、复制或恢复')); refs.historyList.append(card); continue; }
    card.append(element('p', '', historyText(record)));
    const actions = element('div', 'tag-relay-history-actions');
    const copy = element('button', '', '再次复制'); copy.type = 'button';
    copy.onclick = async () => {
      if (historyLocked(record)) { refreshComposeAccess(); return; }
      await copyText(historyText(record), '已复制成品记录', copy, { convert: false, promptCopy: true, sampleCount: false,
        accessGuard: () => !historyLocked(record), onAccessBlocked: () => refreshComposeAccess() });
    };
    const restore = element('button', '', '恢复为新方案'); restore.type = 'button';
    restore.onclick = async () => {
      if (historyLocked(record) || !await flushCompose()) return;
      const result = await commitRelay(next => restoreHistoryAsPlan(next, record.id, { isLocked: snapshotLocked }), { changed: 'plan' });
    if (result.ok && result.result) {
      refs.history.hidden = true;
      refs.historyToggle.setAttribute('aria-expanded', 'false');
      openPlan(getActivePlan(relayState()));
      (mobileOutputQuery?.matches ? refs.moreToggle : refs.historyToggle)?.focus({ preventScroll: true });
    }
    };
    actions.append(copy, restore); card.append(actions); refs.historyList.append(card);
  }
}
function bindSegment(buttons, apply, { initialValue, dataKey } = {}) {
  const select = (button, { persist = false } = {}) => {
    buttons.forEach(other => { const selected = other === button; other.setAttribute('aria-checked', String(selected)); other.tabIndex = selected ? 0 : -1; });
    const group = button.closest('.tag-relay-segment');
    group.style.setProperty('--seg-n', String(buttons.length)); group.style.setProperty('--seg-i', String(buttons.indexOf(button)));
    apply(button, persist); renderOutput();
  };
  buttons.forEach((button, index) => {
    button.onclick = () => select(button, { persist: true });
    button.onkeydown = event => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      const target = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1) : step ? buttons[(index + step + buttons.length) % buttons.length] : null;
      if (target) { event.preventDefault(); select(target, { persist: true }); target.focus(); }
    };
  });
  const initial = (initialValue && dataKey && buttons.find(button => button.dataset?.[dataKey] === initialValue))
    || buttons.find(button => button.getAttribute('aria-checked') === 'true') || buttons[0];
  if (initial) select(initial, { persist: false });
}
function setupMobileOutput(scope, q) {
  const panel = q('#relayOutputMore'), toggle = q('#relayOutputMoreToggle');
  if (!panel || !toggle) return;
  mobileOutputQuery = window.matchMedia('(max-width:600px)');
  const setOpen = (open, restoreFocus = false) => {
    const mobile = mobileOutputQuery.matches;
    panel.hidden = mobile && !open;
    toggle.setAttribute('aria-expanded', String(mobile && open));
    if (restoreFocus) toggle.focus({ preventScroll: true });
  };
  closeMobileOutput = () => { if (mobileOutputQuery.matches) setOpen(false); };
  toggle.onclick = () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    if (open) {
      refs.history.hidden = true;
      refs.historyToggle.setAttribute('aria-expanded', 'false');
    }
    setOpen(open);
  };
  panel.addEventListener('click', event => {
    if (mobileOutputQuery.matches && event.target.closest?.('#relayCopyAll, #relayCopyNegative')) setOpen(false, true);
  });
  scope.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || !mobileOutputQuery.matches) return;
    if (!refs.history.hidden) {
      event.preventDefault(); event.stopPropagation();
      refs.history.hidden = true; refs.historyToggle.setAttribute('aria-expanded', 'false');
      toggle.focus({ preventScroll: true });
    } else if (!panel.hidden) {
      event.preventDefault(); event.stopPropagation(); setOpen(false, true);
    }
  });
  document.addEventListener('pointerdown', event => {
    if (mobileOutputQuery.matches && !panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });
  scope.addEventListener('focusin', event => {
    if (mobileOutputQuery.matches && !panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });
  scope.addEventListener('relayclose', () => {
    closeMobileOutput();
    if (mobileOutputQuery.matches) { refs.history.hidden = true; refs.historyToggle.setAttribute('aria-expanded', 'false'); }
  });
  mobileOutputQuery.addEventListener('change', () => {
    const focusHidden = mobileOutputQuery.matches && panel.contains(document.activeElement);
    setOpen(false);
    if (focusHidden) toggle.focus({ preventScroll: true });
    else if (!mobileOutputQuery.matches && document.activeElement === toggle) refs.copyPositive.focus({ preventScroll: true });
  });
  setOpen(false);
}
async function runEnableAll() {
  if (!editor) return;
  const count = editor.enableAll();
  if (!count) return;
  await flushCompose();
  toast(`已启用 ${count} 项`, '✓');
}
async function runClearChannel(trigger) {
  if (!editor) return;
  const channelLabel = editor.getSession().channel === 'positive' ? '正向' : '负面';
  const accepted = await requestRelayAction({
    title: `清空当前${channelLabel}提示词？`,
    message: '清空后可通过提示条「撤销」或 Ctrl+Z 恢复。',
    confirmLabel: '确认清空',
    danger: true,
    trigger,
  });
  if (!accepted) return;
  const cleared = editor.clearChannel();
  if (!cleared) return;
  await flushCompose();
  toast(`已清空${channelLabel}提示词`, '✓', {
    label: '撤销',
    onClick: () => {
      if (!cleared.undo()) return false;
      void flushCompose();
      return true;
    },
    failureMessage: '内容已有变化，无法一键恢复',
  });
}
function setupPlanActions(scope, q) {
  const menu = q('#relayPlanMenu'), trigger = q('#relayPlanMenuBtn');
  const close = () => { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  const items = () => [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')]
    .filter(el => !el.hidden && (typeof getComputedStyle !== 'function' || getComputedStyle(el).display !== 'none'));
  const open = (last = false) => {
    menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    (last ? items().at(-1) : items()[0])?.focus({ preventScroll: true });
  };
  trigger.onclick = () => { if (menu.hidden) open(); else close(); };
  trigger.onkeydown = event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault(); open(event.key === 'ArrowUp');
  };
  document.addEventListener('click', event => { if (!menu.contains(event.target) && event.target !== trigger) close(); });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); trigger.focus(); return; }
    if (event.key === 'Tab') { setTimeout(close, 0); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const list = items(); if (!list.length) return;
    event.preventDefault();
    const current = Math.max(0, list.indexOf(document.activeElement));
    const at = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[at].focus({ preventScroll: true });
  });
  const run = (id, action) => {
    const node = q(id);
    if (!node) return;
    node.onclick = async () => {
      close();
      // 菜单马上离场，先把焦点交回入口；命名表单会自行接过焦点。
      trigger.focus({ preventScroll: true });
      if (await flushCompose()) await action();
    };
  };
  run('#relayNewPlan', async () => {
    const name = await requestRelayAction({ title: '新建方案', input: { label: '名称', value: '新方案' }, trigger });
    if (!name) return;
    const result = await commitRelay(next => createPlan(next, name), { changed: 'plan' });
    if (result.ok) openPlan(getActivePlan(relayState()));
  });
  run('#relayDuplicatePlan', async () => {
    const id = activeId; const result = await commitRelay(next => copyPlan(next, id), { changed: 'plan' });
    if (result.ok) openPlan(getActivePlan(relayState()));
  });
  run('#relayRenamePlan', async () => {
    const id = activeId, name = await requestRelayAction({ title: '重命名方案', input: { label: '名称', value: currentDraft().plan.name }, trigger });
    if (!name) return;
    const draft = drafts.get(id);
    if (!draft || !await saveDraft(draft)) return;
    /* 命名只更新元信息。等锁期间仍可输入，不能用已保存旧正文重建编辑器。 */
    draft.saving = (async () => {
      const result = await commitRelay(next => renamePlan(next, id, name),
        { changed: 'plan', planId: id, revision: draft.revision });
      if (!result.ok) { draft.issue = result.reason; return false; }
      const saved = getPlan(relayState(), id);
      draft.revision = saved.revision; draft.plan.revision = saved.revision; draft.plan.name = saved.name;
      return true;
    })();
    try { await draft.saving; }
    finally { draft.saving = null; }
    if (draft.dirty) await saveDraft(draft);
    renderManager(); renderSaveState();
  });
  run('#relayDeletePlan', async () => {
    const id = activeId;
    if (!await requestRelayAction({ title: '删除当前方案？', message: '删除后不能撤销。', confirmLabel: '删除', danger: true, trigger })) return;
    const result = await commitRelay(next => deletePlan(next, id), { changed: 'plan' });
    if (result.ok) { drafts.delete(id); openPlan(getActivePlan(relayState())); }
  });
  run('#relayMenuEnableAll', runEnableAll);
  run('#relayMenuClearChannel', () => runClearChannel(trigger));
  setupRelayBackup(scope, { beforeAction: flushCompose, afterRestore: () => openPlan(getActivePlan(relayState())) });
}
export function setupRelayCompose(root) {
  if (!root) return { render: () => {}, ready: Promise.resolve(), flush: async () => true };
  if (editor) return { render: renderCompose, ready, flush: flushCompose };
  const scope = root.closest('.tag-relay-rail') || root, q = selector => scope.querySelector(selector);
  const savedFormat = readPreference(FORMAT_PREF_KEY, 'nai');
  outputFormat = Object.hasOwn(FORMAT_LABELS, savedFormat) ? savedFormat : 'nai';
  const savedJoin = readPreference(JOIN_PREF_KEY, 'comma');
  joinMode = Object.hasOwn(JOIN_LABELS, savedJoin) ? savedJoin : 'comma';
  refs = { lane: q('#relayPlanLane'), inlineAction: q('#relayInlineAction'),
    planStats: q('#relayPlanStats'), enableAllBtn: q('#relayEnableAllBtn'), clearChannelBtn: q('#relayClearChannelBtn'),
    menuEnableAll: q('#relayMenuEnableAll'), menuClearChannel: q('#relayMenuClearChannel'),
    dedupe: q('#relayDedupe'), planSelect: q('#relayPlanSelect'),
    positiveOut: q('#relayPositiveOutput'), negativeOut: q('#relayNegativeOutput'), positiveMeta: q('#relayPositiveMeta'), negativeMeta: q('#relayNegativeMeta'),
    copyPositive: q('#relayCopyPositive'), copyNegative: q('#relayCopyNegative'), copyAll: q('#relayCopyAll'), copyPositiveHint: q('#relayCopyPositiveHint'), moreToggle: q('#relayOutputMoreToggle'),
    outputSummary: q('#relayOutputSummary'), outputNote: q('#relayOutputNote'), history: q('#relayCopyHistory'), historyList: q('#relayHistoryList'), historyToggle: q('#relayHistoryToggle'),
    historyStatus: q('#relayHistoryStatus'), historyClear: q('#relayHistoryClear'), saveState: element('div', 'relay-save-state') };
  refs.saveState.setAttribute('role', 'status'); q('#relayPlanLane').before(refs.saveState);
  editor = createRelayEditor({ root: q('#relayPlanLane'), onChange: editorChanged, isLocked: snapshotLocked, translate, onSourceDrop: addSourceToPlan,
    notify: (message, action) => toast(message, '', action),
    requestName: placement => requestRelayAction({ title: '折叠为词组', input: { label: '名称', value: '词组' }, confirmLabel: '折叠', toggle: true, ...placement }) });
  picker = createSelectMenu({ label: '当前方案', onChange: async id => { await switchPlan(id); } });
  picker.element.classList.add('is-pill');
  picker.button.id = 'relayPlanPickerBtn'; picker.list.id = 'relayPlanList';
  picker.button.setAttribute('aria-controls', 'relayPlanList');
  q('#relayPlanPicker').append(picker.element);
  refs.planSelect.onchange = async () => { await switchPlan(refs.planSelect.value); };
  refs.dedupe.onchange = () => editor.setDedupe(refs.dedupe.checked);
  bindSegment([...scope.querySelectorAll('[data-format]')], (button, persist) => {
    outputFormat = button.dataset.format;
    if (persist) writePreference(FORMAT_PREF_KEY, outputFormat, { announce: false });
  }, { initialValue: outputFormat, dataKey: 'format' });
  bindSegment([...scope.querySelectorAll('[data-join]')], (button, persist) => {
    joinMode = button.dataset.join;
    if (persist) writePreference(JOIN_PREF_KEY, joinMode, { announce: false });
  }, { initialValue: joinMode, dataKey: 'join' });
  q('#relayOutputToggle').onclick = event => {
    const button = event.currentTarget, open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open)); q('#relayOutputBoxes').hidden = !open;
  };
  q('#relayHistoryToggle').onclick = () => {
    refs.history.hidden = !refs.history.hidden;
    refs.historyToggle.setAttribute('aria-expanded', String(!refs.history.hidden)); renderHistory();
    if (mobileOutputQuery?.matches && !refs.history.hidden) { closeMobileOutput(); q('#relayHistoryClose').focus({ preventScroll: true }); }
  };
  q('#relayHistoryClose').onclick = () => {
    refs.history.hidden = true; refs.historyToggle.setAttribute('aria-expanded', 'false');
    (mobileOutputQuery?.matches ? refs.moreToggle : refs.historyToggle)?.focus({ preventScroll: true }); renderHistory();
  };
  refs.historyClear.onclick = async () => {
    if (await requestRelayAction({ title: '清空成品记录？', confirmLabel: '清空', danger: true })) await commitRelay(next => clearCopyHistory(next), { changed: 'history' });
  };
  refs.copyPositive.onclick = event => copyOutput('positive', event.currentTarget);
  refs.copyNegative.onclick = event => copyOutput('negative', event.currentTarget);
  refs.copyAll.onclick = event => copyOutput('both', event.currentTarget);
  if (refs.enableAllBtn) refs.enableAllBtn.onclick = runEnableAll;
  if (refs.clearChannelBtn) refs.clearChannelBtn.onclick = () => runClearChannel(refs.clearChannelBtn);
  setupMobileOutput(scope, q);
  setupPlanActions(scope, q); openPlan(getActivePlan(relayState())); subscribeRelay(syncStoredState);
  onTagZhChange(() => { warmComposeTranslations(); editor.render(); });
  root.addEventListener('focusout', async () => { await flushCompose(); });
  scope.addEventListener('relayclose', async () => { await flushCompose(); });
  document.addEventListener('visibilitychange', async () => { if (document.hidden) await flushCompose(); });
  window.addEventListener('beforeunload', event => { if ([...drafts.values()].some(d => d.dirty)) { event.preventDefault(); event.returnValue = ''; } });
  ready = initializeRelay().then(() => { syncStoredState(); return editor; });
  renderCompose();
  return { render: renderCompose, ready, flush: flushCompose };
}

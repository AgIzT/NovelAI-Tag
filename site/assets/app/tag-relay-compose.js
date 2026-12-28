import { t as uiText, uiMsg, uiReloadChecks } from './ui-language.js';
/* 方案持久化由 store 单写；每个方案的本地草稿独立保留，冲突不覆盖输入。 */
import { copyText } from './copy.js';
import { dismissToast, toast } from './feedback.js';
import { readPreference, writePreference } from './preferences-storage.js';
import { state } from './state.js';
import { isTagZhComplete, isTagZhEnabled, loadTagZh, lookupLoadedTagZh, onTagZhChange } from './tag-zh.js';
import { createRelayEditor } from './tag-relay-editor.js';
import { isRelayRailOpen } from './tag-relay-rail.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { blockingRevision } from './content-blocking.js';
import { foldRanges, tokens } from './tag-relay-text.js';
import { clearCopyHistory, compilePlanChannel, copyPlan, createPlan, deletePlan, getActivePlan, getPlan, reviewStoredList,
  planFolds, planForSession, recordCopyHistory, renamePlan, replacePlanText, restoreHistoryAsPlan, setActivePlan } from './tag-relay-v4.js';
import { commitRelay, getRelayStorageIssue, initializeRelay, relayState, subscribeRelay } from './tag-relay-store.js';
import { bindRelayMenuKeys, cancelRelayAction, requestRelayAction } from './tag-relay-action.js';
import { setupRelayBackup } from './tag-relay-backup.js';
import { createSelectMenu } from './select-menu.js';

export const RELAY_SOURCE_MIME = 'application/x-relay-source';
const FORMAT_PREF_KEY = 'fadian-relay-format', JOIN_PREF_KEY = 'fadian-relay-join';
let refs, editor, picker, ready, panels, outputModel;
let planOptions = [], planActions, menuModel;
let translationsPending = false;
let mobileOutputQuery, closeMobileOutput = () => {};
let shelfSyncListener = () => {};
let prepareEditor;
let activeId = '', loading = false, outputFormat = 'nai', joinMode = 'comma';
let latest = { positive: '', negative: '' };
export function configureRelayCompose({ onSourcesChange, prepare }) {
  shelfSyncListener = onSourcesChange;
  prepareEditor = prepare;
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
const FORMAT_LABELS = { nai: 'NAI', sd: 'SD', get plain() { return uiText('纯文本'); } };
const JOIN_LABELS = { get comma() { return uiText('逗号'); }, get newline() { return uiText('逗号换行'); } };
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
    if (isTagZhEnabled()) {
      translationsPending = !isRelayRailOpen();
      if (!translationsPending) editor?.render();
    }
  }).finally(() => {
    // 保留在途/重绘重入守卫；临时失败交还给下一次打开或加入素材，冷却由 loader 统一管理。
    if (!isTagZhComplete(id)) requestedZh.delete(id);
  });
}
function warmComposeTranslations() {
  if (!editor || !isRelayRailOpen() || !isTagZhEnabled()) return;
  const session = editor.getSession(), value = session[session.channel];
  // 空栏和折叠块只显示原文或项数；出现普通 tag 时才需要对照表。
  if (!value || !editor.getChannelTokens().some(token => !value.folds.has(token.fold))) return;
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
  cancelRelayAction('clear-channel');
  cancelRelayAction('remove-plan');
  const draft = draftFor(plan);
  activeId = plan.id; loading = true;
  try { editor.loadPlan(draft.plan); } finally { loading = false; }
  warmComposeTranslations();
  renderOutput(draft.plan); renderManager(); renderSaveState();
}
function editorChanged(meta = {}) {
  if (refs && refs.lane.contains(refs.inlineAction)) cancelRelayAction();
  else cancelRelayAction('clear-channel');
  if (!editor || loading) return;
  if (meta.content !== false && currentDraft()) {
    const draft = currentDraft();
    draft.plan = planForSession(draft.plan, editor.getSnapshot(), { gc: false });
    draft.generation += 1; draft.dirty = true;
    scheduleDraftSave(draft);
    renderSaveState();
  }
  warmComposeTranslations(); renderOutput(currentDraft()?.plan);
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
  const draft = currentDraft(), storageIssue = getRelayStorageIssue();
  const issue = storageIssue === 'rollback' ? storageIssue : draft?.issue || storageIssue;
  // 正常逐字保存不插入状态行，不让输入框和光标上下跳。
  if (!issue) {
    if (!refs.saveState.hidden) {
      refs.saveState.hidden = true;
      if (panels) panels.save(null);
      else refs.saveState.replaceChildren();
    }
    return;
  }
  const conflict = issue === 'conflict' || issue === 'missing-plan';
  const message = issue === 'rollback'
    ? uiText('保存结果未能确认。先手动复制本页输入，再点「重新加载页面」检查方案。')
    : conflict ? uiText('另一页面已更新方案，本页输入已保留') : uiText('尚未保存，输入仍在本页');
  const actions = [];
  const action = (label, run) => actions.push({ label, run });
  if (issue === 'rollback') {
    action(uiText('重新加载页面'), () => window.location.reload());
  } else {
    if (!conflict) action(uiText('重试保存'), async () => {
      if (getRelayStorageIssue() === 'rollback' || currentDraft() !== draft) { renderSaveState(); return; }
      const previousIssue = draft?.issue;
      await initializeRelay();
      if (getRelayStorageIssue() === 'rollback' || currentDraft() !== draft || draft?.issue !== previousIssue) {
        renderSaveState(); return;
      }
      if (draft) draft.issue = '';
      await flushCompose(); renderSaveState();
    });
    action(uiText('另存副本'), async () => { if (draft && currentDraft() === draft) await saveDraftAsCopy(draft); });
    if (conflict) action(uiText('载入已保存版本'), async () => {
      if (!draft || currentDraft() !== draft) return;
      const generation = draft.generation;
      if (!await requestRelayAction({ title: uiText('放弃本页未保存输入？'), message: uiText('载入另一页面保存的版本。'), confirmLabel: uiText('载入'), danger: true })) return;
      if (getRelayStorageIssue() === 'rollback' || currentDraft() !== draft || draft.generation !== generation) {
        renderSaveState(); return;
      }
      drafts.delete(activeId); openPlan(getPlan(relayState(), activeId) || getActivePlan(relayState()));
    });
  }
  refs.saveState.hidden = false;
  if (panels) { panels.save({ message, actions }); return; }
  // 等待模块或网络失败时也要能救回未保存的草稿。
  refs.saveState.replaceChildren(element('span', '', message), ...actions.map(({ label, run }) => {
    const button = element('button', '', label); button.type = 'button'; button.onclick = run;
    return button;
  }));
}
function syncStoredState(_, meta = {}) {
  if (!editor) return;
  if (meta.changed === 'inbox') return;
  if (meta.changed === 'history') { renderHistory(); return; }
  const draft = currentDraft(), stored = getPlan(relayState(), activeId);
  if (!draft) openPlan(getActivePlan(relayState()));
  else if (!draft.saving && (!stored || stored.revision !== draft.revision)) {
    if (draft.dirty) { draft.issue = stored ? 'conflict' : 'missing-plan'; renderSaveState(); }
    else { drafts.delete(activeId); openPlan(stored || getActivePlan(relayState())); }
  }
  renderManager(); renderSaveState();
  if (meta.changed !== 'plan') renderHistory();
  if (meta.source !== 'local') renderOutput();
}
function planLabel(plan) {
  return plan.id === 'plan-default' && plan.name === '新方案' ? uiText('新方案') : plan.name;
}
function renderManager({ restore = false } = {}) {
  if (!picker) return;
  const plans = relayState().plans;
  // 输入自动保存只改正文和 revision，不重建列表或打断键盘选项。
  if (planOptions.length !== plans.length || plans.some((plan, i) =>
    plan.id !== planOptions[i].value || planLabel(plan) !== planOptions[i].label)) {
    planOptions = plans.map(plan => ({ value: plan.id, label: planLabel(plan) }));
    picker.setOptions(planOptions);
    refs.planSelect.replaceChildren(...planOptions.map(({ label, value }) => {
      const option = element('option', '', label); option.value = value; return option;
    }));
  } else if (!restore && refs.planSelect.value === activeId) return;
  picker.setValue(activeId);
  refs.planSelect.value = activeId;
}
async function switchPlan(id) {
  if (!await flushCompose()) { renderManager({ restore: true }); return; }
  const result = await commitRelay(next => setActivePlan(next, id), { changed: 'plan' });
  if (result.ok) openPlan(getPlan(relayState(), id));
  else renderManager({ restore: true });
}
export async function addSourceToPlan(entry, options = {}) {
  // 从详情选段或挑画师加入时，用户可能从未打开过侧栏。
  if (!editor) prepareEditor?.();
  if (ready) await ready;
  if (!editor || !entry || snapshotLocked(entry) || (options.allowed && !options.allowed())
      || (entry.shelfRevision != null && entry.shelfRevision !== blockingRevision())) {
    toast(uiText('该素材当前无法加入方案'), '!'); return null;
  }
  if (entry.channel === 'character-negative') { toast(uiText('角色负面不能加入方案，复制后粘贴到对应角色的负面栏'), '!'); return null; }
  const result = editor.insertSource(entry, options);
  if (result) await flushCompose();
  else if ((options.negativeOnly || options.channel === 'negative' || editor.getSession().channel === 'negative')
    && !String(entry.negative || '').trim()) {
    toast(uiText('该素材没有负面提示词'), '!');
  }
  return result;
}
function livePlan() { return planForSession(currentDraft()?.plan || {}, editor.getSnapshot(), { gc: false }); }

const outputCommands = {
  copy: copyOutput,
  explain: detail => toast(uiMsg('已合并重复：{0}', detail)),
  dedupe: enabled => editor.setDedupe(enabled),
  format(value) {
    if (!Object.hasOwn(FORMAT_LABELS, value)) return;
    outputFormat = value;
    writePreference(FORMAT_PREF_KEY, value, { announce: false });
    renderOutput();
  },
  join(value) {
    if (!Object.hasOwn(JOIN_LABELS, value)) return;
    joinMode = value;
    writePreference(JOIN_PREF_KEY, value, { announce: false });
    renderOutput();
  },
  history() {
    refs.history.hidden = !refs.history.hidden;
    renderHistory();
    if (mobileOutputQuery?.matches && !refs.history.hidden) {
      closeMobileOutput();
      refs.historyClose.focus({ preventScroll: true });
    }
  },
};

function presentOutput() {
  if (!panels || !outputModel) return;
  panels.output({ ...outputModel, historyCount: relayState().history.length,
    historyOpen: !refs.history.hidden, commands: outputCommands });
}

export function attachComposePanels(views) {
  panels = views;
  const focused = refs.saveState.contains(document.activeElement) ? document.activeElement?.textContent : '';
  refs.saveState.replaceChildren();
  renderSaveState();
  if (focused) [...refs.saveState.querySelectorAll('button')].find(button => button.textContent === focused)?.focus({ preventScroll: true });
  panels.planMenu(menuModel);
  planActions.bindBackup();
  renderHistory();
}

export function renderComposeCounters() {
  if (!refs || !editor) return;
  const session = editor.getSession(), current = session[session.channel];
  const list = editor.getChannelTokens();
  const disabled = list.filter(t => t.off && !(t.fold && snapshotLocked(current.folds.get(t.fold)))).length;
  const channelLabel = session.channel === 'positive' ? uiText('正向') : uiText('负面');
  refs.planStats.textContent = disabled ? uiMsg('已停用 {0} 项', disabled) : '';
  if (refs.enableAllBtn) refs.enableAllBtn.hidden = !disabled;
  if (refs.clearChannelBtn) refs.clearChannelBtn.hidden = !list.length;
  if (!menuModel || menuModel.disabled !== disabled || menuModel.hasContent !== Boolean(list.length)
    || menuModel.channelLabel !== channelLabel) {
    menuModel = { disabled, hasContent: Boolean(list.length), channelLabel, commands: planActions };
    panels?.planMenu(menuModel);
  }
}
function renderOutput(plan) {
  if (!refs || !editor) return;
  // 输入时复用刚生成的规范草稿。复制、撤权等独立入口重新取当前快照。
  plan ??= livePlan();
  const dedupe = editor.getSession().dedupe;
  const compile = channel => {
    const { text, tokens, merged } = compilePlanChannel(plan, channel, { dedupe, isLocked: snapshotLocked, target: outputFormat, joinMode });
    return { text, count: tokens.length, merged };
  };
  const positive = compile('positive'), negative = compile('negative');
  latest = { positive: positive.text, negative: negative.text };
  outputModel = { positive, negative, dedupe, format: outputFormat, join: joinMode, formats: FORMAT_LABELS, joins: JOIN_LABELS };
  refs.copyPositive.disabled = !positive.text;
  refs.copyPositiveHint.textContent = positive.text ? uiMsg('{0} 个正向 tag', positive.count) : uiText('还没有正向内容');
  presentOutput();
  renderComposeCounters();
  shelfSyncListener();
}
export function refreshComposeAccess() {
  dismissToast({ clear: true }); editor?.refreshAccess(); renderOutput(); renderHistory();
}
export function renderCompose({ opening = false } = {}) {
  if (!editor) return;
  warmComposeTranslations();
  // loadPlan 已画好正文，尺寸由网格适配。收栏时到达的译名要在重开时补画。
  if (!opening || translationsPending) { translationsPending = false; editor.render(); }
  if (!refs.history.hidden) renderHistory();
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
  const label = channel === 'both' ? uiText('全部提示词') : channel === 'positive' ? uiText('正向提示词') : uiText('负面提示词');
  const output = { positive: channels.includes('positive') ? latest.positive : '', negative: channels.includes('negative') ? latest.negative : '' };
  const copied = await copyText(text, uiMsg('已复制{0}', label), trigger, { convert: false, promptCopy: true, sampleLabel: uiMsg('已复制{0}', label), sampleCount: false,
    accessGuard: () => sources.every(fold => !snapshotLocked(fold)), onAccessBlocked: () => toast(uiText('方案中有内容已因权限变化锁定'), '!') });
  if (copied?.ok && sources.every(fold => !snapshotLocked(fold))) {
    await commitRelay(next => recordCopyHistory(next, { plan, output, target: outputFormat, joinMode, channel }), { changed: 'history' });
  }
}
function historyLocked(record) { return !record.snapshotComplete || planFolds(record.plan).some(snapshotLocked); }
function historyText(record) {
  return record.channel === 'positive' ? record.positive : record.channel === 'negative' ? record.negative
    : [record.positive, record.negative && `Negative:\n${record.negative}`].filter(Boolean).join('\n\n');
}
async function copyHistory(id, trigger) {
  const record = relayState().history.find(item => item.id === id);
  if (!record || historyLocked(record)) { refreshComposeAccess(); return; }
  await copyText(historyText(record), uiText('已复制成品记录'), trigger, { convert: false, promptCopy: true, sampleCount: false,
    accessGuard: () => !historyLocked(record), onAccessBlocked: () => refreshComposeAccess() });
}
async function restoreHistory(id) {
  const record = relayState().history.find(item => item.id === id);
  if (!record || historyLocked(record) || !await flushCompose()) return;
  const result = await commitRelay(next => restoreHistoryAsPlan(next, id, { isLocked: snapshotLocked }), { changed: 'plan' });
  if (result.ok && result.result) {
    refs.history.hidden = true;
    renderHistory();
    openPlan(getActivePlan(relayState()));
    (mobileOutputQuery?.matches ? refs.moreToggle : refs.historyToggle)?.focus({ preventScroll: true });
  }
}
function renderHistory() {
  if (!refs || !panels) return;
  const history = relayState().history;
  presentOutput();
  refs.historyClear.disabled = !history.length;
  if (refs.history.hidden) { panels.history(null); return; }
  // 只向视图暴露允许查看的摘要。操作时按 id 读取最新记录并再次核验。
  const records = history.map(record => {
    if (!historyLocked(record)) return { id: record.id, locked: false, label: record.label, text: historyText(record) };
    return { id: record.id, locked: true, label: record.snapshotComplete ? uiText('内容已锁定') : uiText('记录缺少完整快照'),
      text: record.snapshotComplete ? uiText('当前权限下不可查看、复制或恢复') : uiText('无法核验原内容，不能查看、复制或恢复') };
  });
  panels.history({ records, copy: copyHistory, restore: restoreHistory });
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
    if (open && !refs.history.hidden) { refs.history.hidden = true; renderHistory(); }
    setOpen(open);
  };
  panel.addEventListener('click', event => {
    if (mobileOutputQuery.matches && event.target.closest?.('#relayCopyAll, #relayCopyNegative')) setOpen(false, true);
  });
  scope.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !mobileOutputQuery.matches) return;
    if (!refs.history.hidden) {
      event.preventDefault(); event.stopPropagation();
      refs.history.hidden = true; renderHistory();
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
    if (mobileOutputQuery.matches && !refs.history.hidden) { refs.history.hidden = true; renderHistory(); }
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
  toast(uiMsg('已启用 {0} 项', count), '✓');
}
async function runClearChannel(trigger) {
  const draft = currentDraft();
  if (!editor || !draft) return;
  const { generation } = draft;
  const { channel } = editor.getSession();
  const channelLabel = channel === 'positive' ? uiText('正向') : uiText('负面');
  const accepted = await requestRelayAction({
    kind: 'clear-channel',
    title: uiMsg('清空当前{0}提示词？', channelLabel),
    message: uiText('清空后可通过提示条「撤销」或 Ctrl+Z 恢复。'),
    confirmLabel: uiText('确认清空'),
    danger: true,
    trigger,
  });
  // 确认条和编辑区可同时操作，直到实际清空前都要核对原目标。
  if (!accepted || currentDraft() !== draft || draft.generation !== generation || editor.getSession().channel !== channel) return;
  const cleared = editor.clearChannel();
  if (!cleared) return;
  await flushCompose();
  toast(uiMsg('已清空{0}提示词', channelLabel), '✓', {
    label: uiText('撤销'),
    onClick: () => {
      if (!cleared.undo()) return false;
      void flushCompose();
      return true;
    },
    failureMessage: uiText('内容已有变化，无法一键恢复'),
  });
}
function setupPlanActions(scope, q) {
  const menu = q('#relayPlanMenu'), trigger = q('#relayPlanMenuBtn');
  let focusLast = false;
  const close = () => { menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  scope.addEventListener('relayclose', close);
  const open = (last = false) => {
    focusLast = last;
    menu.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    (last ? items().at(-1) : items()[0])?.focus({ preventScroll: true });
  };
  trigger.onclick = () => { if (menu.hidden) open(); else close(); };
  const items = bindRelayMenuKeys(trigger, menu, open, close);
  document.addEventListener('click', event => { if (!menu.contains(event.target) && event.target !== trigger) close(); });
  const actions = {
    bindBackup() {
      setupRelayBackup(scope, { beforeAction: flushCompose, afterRestore: () => openPlan(getActivePlan(relayState())) });
      if (!menu.hidden && document.activeElement === trigger) open(focusLast);
    },
  };
  const run = (name, action) => {
    actions[name] = async () => {
      close();
      trigger.focus({ preventScroll: true });
      const draft = currentDraft();
      if (await flushCompose() && currentDraft() === draft && isRelayRailOpen()) await action();
    };
  };
  run('create', async () => {
    const name = await requestRelayAction({ title: uiText('新建方案'), input: { label: uiText('名称'), value: '新方案' }, trigger });
    if (!name) return;
    const result = await commitRelay(next => createPlan(next, name), { changed: 'plan' });
    if (result.ok) openPlan(getActivePlan(relayState()));
  });
  run('duplicate', async () => {
    const id = activeId; const result = await commitRelay(next => copyPlan(next, id), { changed: 'plan' });
    if (result.ok) openPlan(getActivePlan(relayState()));
  });
  run('rename', async () => {
    const id = activeId, name = await requestRelayAction({ title: uiText('重命名方案'), input: { label: uiText('名称'), value: currentDraft().plan.name }, trigger });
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
  run('remove', async () => {
    const id = activeId, draft = currentDraft();
    const stored = relayState(), plan = getPlan(stored, id);
    if (!draft || !plan) return;
    // 本页打开的甲与另一页上次选择的乙可不同。只比较确认前后全局选择是否变化。
    const previousActiveId = stored.activePlanId;
    const name = plan.name;
    const { generation, revision } = draft;
    if (!await requestRelayAction({ kind: 'remove-plan', title: uiMsg('删除「{0}」？', name), message: uiText('删除后不能撤销。'), confirmLabel: uiText('删除'), danger: true, trigger })) return;
    const result = await commitRelay(next => deletePlan(next, id), {
      changed: 'plan', planId: id, revision,
      review: next => currentDraft() === draft && draft.generation === generation &&
        next.activePlanId === previousActiveId && getPlan(next, id)?.name === name,
    });
    if (result.ok) { drafts.delete(id); openPlan(getActivePlan(relayState())); }
  });
  run('enable', runEnableAll);
  run('clear', () => runClearChannel(trigger));
  return actions;
}
export function setupRelayCompose(root, initialization) {
  if (!root) return { render: () => {}, ready: Promise.resolve(), flush: async () => true };
  if (editor) return { render: renderCompose, ready, flush: flushCompose };
  const scope = root.closest('.tag-relay-rail') || root, q = selector => scope.querySelector(selector);
  const savedFormat = readPreference(FORMAT_PREF_KEY, 'nai');
  outputFormat = Object.hasOwn(FORMAT_LABELS, savedFormat) ? savedFormat : 'nai';
  const savedJoin = readPreference(JOIN_PREF_KEY, 'comma');
  joinMode = Object.hasOwn(JOIN_LABELS, savedJoin) ? savedJoin : 'comma';
  refs = { lane: q('#relayPlanLane'), inlineAction: q('#relayInlineAction'),
    planStats: q('#relayPlanStats'), enableAllBtn: q('#relayEnableAllBtn'), clearChannelBtn: q('#relayClearChannelBtn'),
    planSelect: q('#relayPlanSelect'),
    copyPositive: q('#relayCopyPositive'), copyPositiveHint: q('#relayCopyPositiveHint'), moreToggle: q('#relayOutputMoreToggle'),
    history: q('#relayCopyHistory'), historyClose: q('#relayHistoryClose'),
    get historyToggle() { return q('#relayHistoryToggle'); },
    historyClear: q('#relayHistoryClear'), saveState: element('div', 'relay-save-state') };
  refs.saveState.setAttribute('role', 'status'); q('#relayPlanLane').before(refs.saveState);
  editor = createRelayEditor({ root: q('#relayPlanLane'), onChange: editorChanged, isLocked: snapshotLocked, translate, onSourceDrop: addSourceToPlan,
    deferInitial: true,
    notify: (message, action) => toast(message, '', action),
    requestName: placement => requestRelayAction({ title: uiText('折叠为词组'), input: { label: uiText('名称'), value: '词组' }, confirmLabel: uiText('折叠'), toggle: true, ...placement }) });
  picker = createSelectMenu({ label: uiText('当前方案'), onChange: async id => { await switchPlan(id); } });
  picker.element.classList.add('is-pill');
  picker.button.id = 'relayPlanPickerBtn'; picker.list.id = 'relayPlanList';
  picker.button.setAttribute('aria-controls', 'relayPlanList');
  q('#relayPlanPicker').append(picker.element);
  refs.planSelect.onchange = async () => { await switchPlan(refs.planSelect.value); };
  refs.historyClose.onclick = () => {
    refs.history.hidden = true; renderHistory();
    (mobileOutputQuery?.matches ? refs.moreToggle : refs.historyToggle)?.focus({ preventScroll: true });
  };
  refs.historyClear.onclick = async () => {
    const history = relayState().history;
    if (!history.length) return;
    const review = reviewStoredList(relayState(), 'history');
    if (await requestRelayAction({ title: uiText('清空成品记录？'), message: uiMsg('将清空 {0} 条记录。', history.length), confirmLabel: uiText('清空'), danger: true })) {
      await commitRelay(next => clearCopyHistory(next), { changed: 'history', review });
    }
  };
  refs.copyPositive.onclick = event => copyOutput('positive', event.currentTarget);
  if (refs.enableAllBtn) refs.enableAllBtn.onclick = runEnableAll;
  if (refs.clearChannelBtn) refs.clearChannelBtn.onclick = () => runClearChannel(refs.clearChannelBtn);
  setupMobileOutput(scope, q);
  planActions = setupPlanActions(scope, q);
  openPlan(getActivePlan(relayState())); subscribeRelay(syncStoredState);
  onTagZhChange(() => { warmComposeTranslations(); editor.render(); });
  // 和自动保存共用同一个提交。已停靠的栏可以直接刷新，只有写入未完成或失败才需要保护。
  uiReloadChecks.relay = {
    flush: flushCompose,
    pending: () => Boolean(scope.querySelector('.is-composing')) || getRelayStorageIssue() === 'rollback'
      || [...drafts.values()].some(d => d.dirty || d.saving || d.copying || d.issue),
  };
  root.addEventListener('focusout', async () => { await flushCompose(); });
  scope.addEventListener('relayclose', async () => { await flushCompose(); });
  document.addEventListener('visibilitychange', async () => { if (document.hidden) await flushCompose(); });
  window.addEventListener('beforeunload', event => { if ([...drafts.values()].some(d => d.dirty)) { event.preventDefault(); event.returnValue = ''; } });
  ready = (initialization || initializeRelay()).then(() => editor);
  return { render: renderCompose, ready, flush: flushCompose };
}

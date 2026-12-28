import { t as uiText, uiMsg } from '@site/app/ui-language.js';
import { computed, nextTick, reactive, shallowRef, watch } from 'vue';
import { submissionAccountState } from '@site/app/account-slots.js';
import { createAccess } from './access.js';
import { createDelivery } from './delivery.js';
import { createRevision } from './revision.js';
import { DEFAULT_COMMUNITY_CATEGORY } from '@site/community/constants.js';
import { DAILY_SUBMISSIONS } from '@site/community/submission-limits.js';
import { createImageQueue } from '@site/community/compose-files.js';
import { canPrefillReturn } from '@site/community/return-candidates.js';
import { parseSubmissionTags } from '@site/community/submission-tags.js';
import { toast } from '@site/app/feedback.js';
import { batchLimitText, canRemove, emptyDraft, needsReplacement, removeImage, sourceOf } from './draft.js';
import { combineReturns, markReturnChoice, newReturnChoice, splitReturns } from '../return-choice.js';

export function createComposer(root, bridge) {
  const p = reactive({
    ...emptyDraft(DEFAULT_COMMUNITY_CATEGORY),
    editing: shallowRef(bridge.edit?.data || null), coverIndex: 0,
    account: shallowRef(submissionAccountState()), context: shallowRef({}), pending: shallowRef(null), removing: shallowRef(null),
    generation: 0, draftId: 0, opened: false, busy: false, parsing: 0, busyNote: '', success: false,
    successNote: '', reminder: '', unlinked: shallowRef([]), binding: false,
    zone: 'sfw', zoneOpen: false, zoneRulesOpen: false, campaign: null,
    zoneBlocked: computed(() => p.zone === 'nsfw' && !p.zoneOpen),
    current: computed(() => p.files[p.activeIndex]),
    entry: computed(() => p.mode === 'batch' ? p.current : p.shared),
    hasSource: computed(() => Boolean(p.context.prompt || p.context.negative || p.context.characterPrompts?.length)),
    previewLocked: computed(() => !!bridge.edit && !bridge.edit.canPreview()),
    sealed: computed(() => p.previewLocked || p.busy || Boolean(p.frozenGroup) || p.files.some(item => item.frozen)),
    fixed: computed(() => p.sealed || p.files.some(item => item.submitted)),
    remaining: computed(() => p.files.filter(item => !item.submitted).length),
    // 错误提示引用重试时的按钮名，逐张投稿时按剩余篇数更新。
    actionLabel: computed(() => {
      if (p.editing) return p.editing.status === 'rejected' ? uiText('重新提交') : uiText('保存修改');
      return p.mode === 'batch' && p.files.length > 1 ? uiMsg('提交剩余 {0} 条', p.remaining) : uiText('提交投稿');
    }),
    progress: computed(() => p.files.map((item, i) => {
      const note = item.submitted ? uiText('已提交') : item.error;
      return note ? (uiText('图') + ' ') + (i + 1) + ' · ' + note : '';
    }).filter(Boolean).join('\n')),
  });
  const batchLimit = computed(() => batchLimitText(p, DAILY_SUBMISSIONS));
  const addFiles = createImageQueue(p);
  const access = createAccess(p, bridge);
  const revision = createRevision(p, bridge, focus);
  const delivery = createDelivery(p, root, bridge, reset, focus, revision);
  async function replaceImage(file, index) {
    if (!p.editing || !file || p.parsing || p.fixed || p.removing) return;
    await addFiles([file], { replace: index });
  }
  watch(() => p.files.length, () => {
    if (p.mode === 'batch') for (const file of p.files) file.returnChoice ||= newReturnChoice();
  }, { flush: 'sync' });
  watch(() => p.zone, () => {
    if (p.sealed) return;
    // 来源只在同区生效。切区时不带走 ID，也不重复询问已回答的草稿。
    const choices = [p.returnChoice, ...p.files.filter(file => !file.submitted).map(file => file.returnChoice)]
      .filter(choice => choice?.ids.length);
    for (const choice of choices) markReturnChoice(choice, [], []);
    if (choices.length && p.opened) toast(uiText('切换分区后已移除原分区的返图来源'));
  }, { flush: 'sync' });
  watch(() => p.previewLocked, locked => { if (locked) p.consent = false; }, { flush: 'sync' });

  async function focus(selector, preventScroll = true) {
    const session = p.generation;
    await nextTick();
    if (p.generation !== session || !bridge.active()) return;
    root.querySelector(selector)?.focus({ preventScroll });
  }
  // 首张图就绪时加图按钮更换位置，最后一个名额占满后它会禁用。
  watch(() => [p.files.length, p.fixed], () => {
    if (document.activeElement?.id !== 'subDrop') return;
    void focus(p.fixed || p.files.length >= bridge.limit ? '[data-close-submit]' : '#subDrop');
  });

  function reset() {
    for (const item of p.files) URL.revokeObjectURL(item.url);
    Object.assign(p, emptyDraft(DEFAULT_COMMUNITY_CATEGORY));
    p.removing = null;
    p.draftId++;
  }
  function applySource(source) {
    p.context = source || {};
    p.tags = source?.topic || '';
    const sameZone = source?.returnSourceNsfw == null || source.returnSourceNsfw === (p.zone === 'nsfw');
    p.returnChoice = newReturnChoice(sameZone ? source?.returnSourceIds : []);
  }
  function open(options = {}) {
    p.opened = true;
    access.openAccess();
    delivery.showForm();
    p.pending = null;
    p.removing = null;
    const source = sourceOf(options, canPrefillReturn);
    if (source && !p.fixed) {
      if ((p.files.length || p.parsing) && needsReplacement(p.context, source)) {
        p.pending = options;
        void focus('[data-draft-keep]');
        return;
      }
      if (!p.files.length) applySource(source);
    } else if (!source && !p.files.length && !p.busy) applySource(null);
    if (options.files?.length) void addFiles(options.files);
  }
  function close() {
    p.opened = false;
    p.generation++;
    p.pending = null;
    p.removing = null;
    p.binding = false;
  }
  function decideSource(replace) {
    const next = p.pending;
    p.pending = null;
    if (replace && next && !p.fixed) {
      p.generation++;
      reset();
      applySource(sourceOf(next, canPrefillReturn));
      if (next.files?.length) void addFiles(next.files);
    }
    void focus('#subDrop');
  }
  function clearSource() {
    if (p.sealed) return;
    if (p.context.topic) {
      p.tags = parseSubmissionTags(p.tags).filter(tag => tag !== p.context.topic).join(', ');
    }
    if (p.context.returnSourceIds?.length) p.returnChoice = newReturnChoice();
    p.context = {};
    void focus('#subDrop');
  }

  function setCover() {
    if (p.editing) {
      if (!p.fixed) p.coverIndex = p.activeIndex;
      return;
    }
    if (p.fixed || p.mode !== 'set' || !p.current || p.activeIndex === 0) return;
    const [next] = p.files.splice(p.activeIndex, 1);
    p.files.unshift(next);
    p.activeIndex = 0;
    void focus('[data-pick="0"]');
    toast(uiText('已设为封面'));
  }
  function setMode(mode) {
    if (p.fixed || p.mode === mode) return;
    if (mode === 'batch') splitReturns(p);
    else p.returnChoice = combineReturns(p.files);
    p.mode = mode;
    p.invalid = null;
    p.error = '';
  }
  function remove(index, trigger) {
    if (p.pending || !canRemove(p, p.files[index])) return;
    if (trigger && (p.editing || trigger.matches('.compose-remove-current') || matchMedia('(pointer: coarse)').matches)) {
      p.removing = { index, key: p.files[index].requestKey, trigger };
      void focus('[data-remove-cancel]');
      return;
    }
    const cover = p.files[p.coverIndex];
    removeImage(p, index);
    if (p.editing) p.coverIndex = Math.max(0, p.files.indexOf(cover));
    if (p.files.length && p.files.every(image => image.submitted)) { delivery.finish(); return; }
    if (!p.files.length) reset();
    const next = Math.min(index, p.files.length - 1);
    void focus(!p.files.length ? '#subDrop' : p.mode === 'batch'
      ? `[data-batch-index="${next}"] [data-batch-field="title"]:enabled` : `[data-pick="${p.activeIndex}"]`, false);
  }
  async function decideRemoval(confirm) {
    const choice = p.removing;
    p.removing = null;
    if (!choice) return;
    if (confirm && p.files[choice.index]?.requestKey === choice.key) {
      remove(choice.index);
      return;
    }
    await nextTick();
    if (bridge.active() && choice.trigger.isConnected) choice.trigger.focus({ preventScroll: true });
  }
  return {
    p, bridge, open, close, ...access, ...delivery, decideSource, clearSource,
    addFiles, remove, decideRemoval, setCover, setMode, batchLimit,
    ...revision, replaceImage, releaseEdit: reset,
  };
}

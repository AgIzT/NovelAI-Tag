import { t as uiText } from '@site/app/ui-language.js';
import { computed, nextTick } from 'vue';
import { shakeInvalid } from '@site/app/ui-motion.js';
import { toast } from '@site/app/feedback.js';
import { state } from '@site/app/state.js';
import { loginForSubmissions, submissionAccountState } from '@site/app/account-slots.js';
import { claimOutcomeLabel, claimOwnerRecords } from '@site/community/owner-records.js';
import { LIMITS, NSFW_ZONE_LOGIN_REQUIRED, SUBMIT_DISABLED } from '@site/community/constants.js';
import { needsModelChoice } from '@site/community/compose-core.js';
import { dailyReminder, sendDraft } from '@site/community/compose-send.js';
import { RETURN_LIMIT, trackReturnFeedback } from '@site/community/return-candidates.js';

export function createDelivery(p, root, bridge, reset, focus, revision) {
  const submitLabel = computed(() => {
    if (p.busy) return p.busyNote || uiText('正在提交…');
    if (p.parsing) return uiText('正在读取图片…');
    return p.actionLabel;
  });

  function invalidAttrs(name, item) {
    if (p.invalid?.name === name && p.invalid.key === item?.requestKey) {
      return { 'aria-invalid': 'true', 'aria-errormessage': 'subErr' };
    }
    return {};
  }
  function clearInvalid(event) {
    if (event.target.getAttribute('aria-errormessage') === 'subErr') { p.invalid = null; p.error = ''; }
  }
  function validate(account) {
    p.invalid = null;
    if (!p.files.length) return uiText('请先添加图片');
    if (p.mode === 'set' && p.returnChoice.ids.length > RETURN_LIMIT) return (uiText('一篇最多关联') + ' ') + RETURN_LIMIT + (' ' + uiText('篇作品，请先移除部分来源'));
    if (p.zone === 'nsfw') {
      if (!p.zoneOpen) return uiText('NSFW 区已关闭，草稿已保留');
      if (!account.user) return NSFW_ZONE_LOGIN_REQUIRED;
      if (!state.allowNsfw) return uiText('先完成成人内容确认，再投到 NSFW 区');
    }
    if (!p.consent && (!p.editing || revision.hasUploads.value)) {
      p.invalid = { name:'consent' };
      return uiText('请确认作品为本人生成或已获授权同意公开展示');
    }
    for (const [index, item] of p.files.entries()) {
      if (item.submitted) continue;
      const name = item.negative.length > LIMITS.negative ? 'negative'
        : !item.prompt.trim() || item.prompt.length > LIMITS.prompt ? 'prompt'
        : needsModelChoice(item) ? 'model' : '';
      if (!name) continue;
      p.activeIndex = index;
      if (name === 'negative') p.negativeOpen = true;
      p.invalid = { name, key: item.requestKey };
      if (name === 'model') {
        return (p.files.length > 1 ? (uiText('图') + ' ') + (index + 1) + '：' : '') + uiText('请选择所用模型，或选择「不指定」');
      }
      return (uiText('请核对图') + ' ') + (index + 1) + (' ' + uiText('的正负提示词，正向必填且每项最多') + ' ') + LIMITS.prompt + (' ' + uiText('字'));
    }
    return '';
  }

  function finish() {
    p.reminder = dailyReminder(p.todays);
    p.unlinked = p.files.map(item => item.unlinkedReceipt).filter(Boolean);
    p.successNote = p.unlinked.length && p.files.some(item => item.unsavedReceipt)
      ? uiText('本浏览器未能保存撤回凭据，本页关闭前仍可管理。') : '';
    reset();
    p.success = true;
    void focus('#subSuccess [data-my-submissions-open]');
  }
  function showForm() {
    p.unlinked = [];
    p.success = false;
    p.binding = false;
  }
  function another() {
    showForm();
    void focus('#subDrop');
  }

  async function submit() {
    if (p.busy || p.parsing || p.success || p.pending || p.removing || SUBMIT_DISABLED) return;
    const account = submissionAccountState();
    p.error = validate(account);
    if (p.error) {
      await nextTick();
      if (!p.invalid || !bridge.active()) return;
      const field = root.querySelector('[aria-invalid="true"]');
      field?.focus();
      shakeInvalid(field?.closest('#subConsentWrap') || field);
      return;
    }
    if (p.editing) return revision.saveEdit();
    const draftId = p.draftId;
    const sent = await sendDraft(p, {
      account, nsfw: p.zone === 'nsfw', finish, onSubmitted: bridge.onSubmitted,
      onReturnFeedback: trackReturnFeedback,
    });
    if (sent && !p.success) {
      // 关窗后才收到全部回执时，sendDraft 已移除成功图片。只结清原草稿，不切换重开的窗口。
      if (p.draftId === draftId && !p.files.length) reset();
      toast(uiText('投稿已提交'));
    }
  }

  async function bindSubmitted() {
    if (p.binding || !p.unlinked.length) return;
    const session = p.generation, receipts = p.unlinked;
    const current = () => session === p.generation && receipts === p.unlinked && p.success;
    let linked = false;
    p.binding = true;
    try {
      const user = submissionAccountState().user || await loginForSubmissions();
      if (!user || !current()) return;
      const results = await claimOwnerRecords(receipts, user.id, batch => {
        if (batch.some(row => row.status === 'linked')) linked = true;
      });
      if (!current() || submissionAccountState().user?.id !== user.id) return;
      const titles = new Map(receipts.map(row => [row.id, row.title]));
      p.successNote = results.map(row => '《' + titles.get(row.id) + '》' + claimOutcomeLabel(row.status)).join('；') + '。';
      p.unlinked = [];
    } catch (error) {
      if (current()) p.successNote = error.message;
    } finally {
      if (linked) document.dispatchEvent(new CustomEvent('community:owner-changed', { detail:{ claimed:true } }));
      if (session === p.generation) p.binding = false;
    }
  }
  return { submitLabel, invalidAttrs, clearInvalid, submit, finish, showForm, another, bindSubmitted };
}

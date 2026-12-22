import { computed, nextTick } from 'vue';
import { shakeInvalid } from '@site/app/ui-motion.js';
import { toast } from '@site/app/feedback.js';
import { state } from '@site/app/state.js';
import { loginForSubmissions, submissionAccountState } from '@site/app/account-slots.js';
import { claimOutcomeLabel, claimOwnerRecords } from '@site/community/owner-records.js';
import { LIMITS, NSFW_ZONE_LOGIN_REQUIRED, SUBMIT_DISABLED } from '@site/community/constants.js';
import { dailyReminder, sendDraft } from '@site/community/compose-send.js';

export function createDelivery(p, root, bridge, reset, focus) {
  const submitLabel = computed(() => {
    if (p.busy) return p.busyNote || '正在提交…';
    if (p.parsing) return '正在读取图片…';
    return p.mode === 'batch' && p.files.length > 1 ? '提交剩余 ' + p.remaining + ' 条' : '提交投稿';
  });

  function invalidAttrs(name, item) {
    if (p.invalid?.name === name && p.invalid.key === item?.requestKey) {
      return { 'aria-invalid': 'true', 'aria-errormessage': 'subErr' };
    }
    return {};
  }
  function clearInvalid(event) {
    if (event.target.hasAttribute('aria-invalid')) { p.invalid = null; p.error = ''; }
  }
  function validate(account) {
    p.invalid = null;
    if (!p.files.length) return '请先添加图片';
    if (p.zone === 'nsfw' && p.zoneOpen) {
      if (!account.user) return NSFW_ZONE_LOGIN_REQUIRED;
      if (!state.allowNsfw) return '先完成成人内容确认，再投到 NSFW 区';
    }
    if (!p.consent) {
      p.invalid = { name:'consent' };
      return '请确认作品为本人生成或已获授权同意公开展示';
    }
    const index = p.files.findIndex(item => !item.submitted &&
      (!item.prompt.trim() || item.prompt.length > LIMITS.prompt || item.negative.length > LIMITS.negative));
    if (index < 0) return '';
    p.activeIndex = index;
    const name = p.current.negative.length > LIMITS.negative ? 'negative' : 'prompt';
    if (name === 'negative') p.negativeOpen = true;
    p.invalid = { name, key:p.current.requestKey };
    return '请核对图 ' + (index + 1) + ' 的正负提示词，正向必填且每项最多 ' + LIMITS.prompt + ' 字';
  }

  function finish() {
    p.reminder = dailyReminder(p.todays);
    p.unlinked = p.files.map(item => item.unlinkedReceipt).filter(Boolean);
    p.successNote = p.unlinked.length && p.files.some(item => item.unsavedReceipt)
      ? '已提交。本浏览器未能保存撤回凭据，本页关闭前仍可管理。' : '可在「我的投稿」查看结果。';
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
      const fold = field?.closest('details');
      if (fold) fold.open = true;
      field?.focus();
      shakeInvalid(field?.closest('#subConsentWrap') || field);
      return;
    }
    const sent = await sendDraft(p, {
      account, nsfw: p.zone === 'nsfw' && p.zoneOpen, finish, onSubmitted: bridge.onSubmitted,
    });
    if (sent) toast('已提交投稿');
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

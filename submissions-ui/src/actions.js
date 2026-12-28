import { t as uiText } from '@site/app/ui-language.js';
import { computed, nextTick, watch } from 'vue';
import { animateUi } from '@site/app/ui-motion.js';
import { claimOwnerRecords, ownerAction, saveOwnerRecord } from '@site/community/owner-records.js';
import { assessEdit, draftFrom, editPayload } from './edit.js';

const messages = {
  get appeal() { return uiText('已请求人工复审'); }, get discard() { return uiText('已放弃修改'); }, get withdraw() { return uiText('已撤回投稿'); },
  get restore() { return uiText('已恢复投稿'); }, get dismiss() { return uiText('已移除投稿'); },
};
const changed = detail => document.dispatchEvent(new CustomEvent('community:owner-changed', { detail }));

function flash(map, id, duration) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const stamp = performance.now();
  map.set(id, stamp);
  setTimeout(() => { if (map.get(id) === stamp) map.delete(id); }, duration);
}

export function createActions({ root, p, active, currentSession, focus, notify, select, invalidateRead, drop, openEdit,
  readLocal, refreshStatus, syncCatalog, loadPreview, cancelPreview, invalidatePreview }) {
  const assessment = computed(() => p.editor?.data ? assessEdit(p.editor, p.current?.mine?.amendment) : null);
  const drawerFocus = action => focus('.msb-drawer [data-owner-action="' + action + '"]:not(:disabled)', '[data-ms-drawer-close]');
  let discard;
  const sameAmendment = item => discard && item?.row.id === discard.id &&
    item.mine?.amendmentId === discard.amendmentId && item.mine?.amendment?.state === discard.amendmentState;

  function cancel() {
    if (p.busy.has(p.drawerId)) return;
    const origin = p.confirm || 'edit';
    p.editor = null;
    p.confirm = '';
    void drawerFocus(origin);
    if (!p.preview) void loadPreview();
  }

  async function edit(item, trigger) {
    select(item, trigger);
    cancelPreview();
    const token = currentSession();
    p.confirm = '';
    p.editor = { loading: true };
    const request = p.editor;
    void drawerFocus('cancel');
    try {
      const data = await ownerAction(item.row, 'draft');
      if (!active(token) || request !== p.editor) return;
      if (data.status !== p.current?.status) {
        cancel();
        notify(uiText('投稿状态变了，正在更新投稿信息'), 'warn');
        void refreshStatus();
        return;
      }
      if (data.artworks?.length && openEdit) {
        const current = () => active(token) && p.drawerId === item.row.id && p.current?.status === data.status;
        const canPreview = () => !!p.current && !p.current.hidden && (!data.nsfw || p.catalog.nsfwVisible);
        if (!canPreview() || data.artworks.some(image => !image.url)) {
          throw new Error(uiText('请先确认当前分区允许预览这篇作品'));
        }
        await openEdit(trigger, {
          data, current, canPreview,
          versionCurrent: () => item.mine?.previewVersion === p.current?.mine?.previewVersion &&
            item.mine?.amendmentId === p.current?.mine?.amendmentId,
          active() {
            if (!current() || p.editor !== request) return false;
            // 编辑脚本加载期间，账号、稿件或分区都可能变化。
            syncCatalog();
            return current() && canPreview();
          },
          async save(payload) {
            if (!current() || !canPreview()) throw new Error(uiText('投稿状态、账号或分区变了，这次修改没有保存。'));
            const { row } = item;
            invalidateRead();
            p.busy.set(row.id, 'save');
            try {
              const result = await ownerAction(row, 'edit', payload);
              if (active(token)) {
                apply(row, result);
                p.previewIndex = result.amendment ? p.previewIndex : payload.coverIndex;
                flash(p.flashes, row.id, 900);
              }
              return result;
            } finally {
              p.busy.delete(row.id);
              if (active(token)) void refreshStatus();
            }
          },
        });
        if (request === p.editor) {
          p.editor = null;
          if (!p.preview) void loadPreview();
        }
        return;
      }
      const start = draftFrom(data);
      p.editor = { data, start, draft: { ...start } };
      const editor = p.editor;
      await nextTick();
      if (editor !== p.editor || !active(token)) return;
      const form = root.querySelector('[data-edit-form]');
      form?.querySelector('#ownerEditTitle')?.focus({ preventScroll: true });
      animateUi(form, [{ opacity: .55, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }]);
    } catch (error) {
      if (!active(token) || p.editor !== request) return;
      p.editor = null;
      if (error.code === 'GONE') drop(item.row.id);
      else void drawerFocus('edit');
      notify(error.message, 'error');
    }
  }

  function apply(row, updated) {
    const local = p.receipts.get(row.id);
    if (updated.status === 'withdrawn' && local?.thumbnail) {
      saveOwnerRecord({ ...local, thumbnail: '' });
      readLocal();
    }
    if (local) p.statuses.set(row.id, updated);
    if (p.cloud) p.cloud = p.cloud.map(old => old.id === row.id ? { ...old, ...updated } : old);
    if (p.drawerId === row.id) invalidatePreview();
    changed({ id: row.id, status: updated.status });
  }

  // 一篇稿只接受一次在途写入。旧列表/预读回执和换号前的结果不能覆盖本次写入。
  async function write(item, action) {
    const row = item.row, id = row.id;
    if (p.busy.has(id) || p.claiming) return;
    const saving = action === 'save';
    const info = saving ? assessment.value : null;
    if (saving && (!info?.valid || p.drawerId !== id)) return;
    const token = currentSession(), editor = p.editor;
    const op = saving ? 'edit' : action.replace(/^confirm-/, '');
    if (op === 'discard' && !sameAmendment(p.current)) {
      cancel();
      notify(uiText('修改已更新，请重新确认'), 'warn');
      return;
    }
    const fields = saving ? editPayload(editor, info.changes) : null;
    let reload = p.refreshing;
    invalidateRead();
    p.busy.set(id, action);
    notify();
    const fromDrawer = p.drawerId === id;
    const focused = document.activeElement;
    try {
      const updated = await ownerAction(row, op, fields ? { fields } : op === 'discard' ? discard : {});
      if (!active(token)) return;
      if (op === 'dismiss') {
        drop(id);
      } else {
        apply(row, updated);
        if (op === 'appeal') flash(p.appeals, id, 1000);
        flash(p.flashes, id, 900);
        if (saving && 'coverIndex' in fields) {
          if (p.drawerId === id) p.previewIndex = fields.coverIndex;
          if (row.accountOwned) reload = true;
        }
        if (p.drawerId === id) {
          if (p.editor === editor) p.editor = null;
          p.confirm = '';
        }
      }
      const pending = op === 'withdraw' && updated.publicSyncPending;
      notify(pending ? uiText('撤回已受理，公开列表正在同步') : info?.success || messages[op], op === 'withdraw' ? 'warn' : 'ok');
    } catch (error) {
      if (!active(token)) return;
      if (error.code === 'GONE') drop(id);
      if (error.code === 'AMENDMENT_CHANGED') { p.confirm = ''; reload = true; }
      notify(error.message, 'error');
    } finally {
      p.busy.delete(id);
      if (p.active && (reload || !active(token))) void refreshStatus();
    }
    await nextTick();
    // 只有刚才的控件消失且用户没有移焦时才回焦，其他稿的保存不打断正在输入的内容。
    if (!active(token) || focused?.isConnected || document.activeElement !== document.body) return;
    if (fromDrawer && p.drawerId === id) void drawerFocus(saving ? 'edit' : op);
    else if (!p.drawerId) void focus('[data-ms-drawer="' + CSS.escape(id) + '"]');
  }

  async function act(item, action, trigger) {
    if (!p.active || !item || p.busy.has(item.row.id)) return;
    if (action === 'refresh') {
      // 重新查询会禁用按钮，成功后还会替换整行操作。
      void focus('[data-ms-drawer-close]');
      return refreshStatus(true);
    }
    if (action === 'cancel') return cancel();
    if (action === 'edit') { notify(); return edit(item, trigger); }
    if (['withdraw', 'dismiss', 'discard'].includes(action)) {
      notify();
      select(item, trigger);
      if (action === 'discard') {
        if (!item.mine?.amendmentId) {
          notify(uiText('请刷新页面后再放弃修改'), 'warn');
          return;
        }
        discard = { id: item.row.id, amendmentId: item.mine.amendmentId, amendmentState: item.mine.amendment.state };
      }
      p.confirm = action;
      await drawerFocus('cancel');
      animateUi(root.querySelector('.msb-drawer-foot'), [{ opacity: .65 }, { opacity: 1 }]);
      return;
    }
    if (action.startsWith('confirm-') && (action !== 'confirm-' + p.confirm || p.drawerId !== item.row.id)) return;
    return write(item, action);
  }

  async function claim() {
    const userId = p.account.user?.id, token = currentSession();
    if (!active(token) || !userId || p.claiming || !p.pending.length || p.busy.size) return;
    const pending = p.pending, titles = new Map(pending.map(row => [row.id, row.title]));
    invalidateRead();
    p.claiming = true;
    p.report = [];
    notify();
    try {
      await claimOwnerRecords(pending, userId, batch => {
        if (active(token)) p.report.push(...batch.map(row => ({ ...row, title: titles.get(row.id) })));
      });
      if (active(token) && p.report.some(row => row.status === 'linked')) notify(uiText('已将本机投稿加入账号'), 'ok');
    } catch (error) {
      if (active(token)) notify(error.message, 'error');
    } finally {
      if (active(token)) {
        p.claiming = false;
        if (p.report.some(row => row.status === 'linked')) changed({ claimed: true });
        await refreshStatus();
        if (active(token) && document.activeElement === document.body) void focus('[data-claim-action="claim"]');
      }
    }
  }

  watch(() => [p.current?.status, p.current?.mine?.amendmentId, p.current?.mine?.amendment?.state], ([status], [previous]) => {
    if (!p.current?.known || p.busy.has(p.drawerId)) return;
    if (p.editor?.data && status !== p.editor.data.status) {
      p.editor = null;
      const retry = p.current.canEdit ? uiText('可以点「') + p.current.editLabel + uiText('」重新编辑。') : '';
      notify(uiText('投稿状态变了，这次修改没有保存。') + retry, 'warn');
      void drawerFocus('edit');
    }
    if (p.confirm && ((previous && previous !== status) || (p.confirm === 'discard' && !sameAmendment(p.current)))) {
      p.confirm = '';
      notify(uiText('投稿状态变了，请重新确认操作'), 'warn');
      void focus('[data-ms-drawer-close]');
    }
  });

  return { act, cancel, claim, assessment };
}

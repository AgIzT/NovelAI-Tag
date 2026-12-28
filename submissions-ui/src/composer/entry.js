import { t as uiText } from '../../../site/assets/app/ui-language.js';
import { createApp, effectScope, h, provide, shallowRef, watch } from 'vue';
import Composer from './Composer.vue';
import { createComposer } from './controller.js';

export function mountComposer(root, bridge) {
  // 两个会话复用同一个表单和焦点层，编辑不会覆盖未发的新稿，也不会创建两套相同 ID。
  const normal = createComposer(root, bridge);
  const current = shallowRef(normal);
  let scope, suspended;
  const Form = {
    setup() {
      provide('composer', current.value);
      return () => h(Composer);
    },
  };
  createApp({ render: () => h(Form, { key: current.value === normal ? 'new' : 'edit' }) }).mount(root);
  function release() {
    if (suspended && suspended.view !== normal) {
      scope.stop();
      suspended.view.releaseEdit();
    }
    suspended = null;
  }
  function close() {
    const view = current.value;
    if (!view.p.opened) return;
    view.close();
    suspended = { view, draftId: view.p.draftId };
    if (view !== normal) {
      current.value = normal;
      if (view.p.busy || view.p.saved || !view.bridge.edit.current()) release();
    }
  }
  function resume() {
    if (!suspended) return false;
    const { view, draftId } = suspended;
    const edit = view.bridge.edit;
    if (view.p.draftId !== draftId || (edit && (!edit.current() || !edit.canPreview() || !edit.versionCurrent?.()))) {
      release();
      return false;
    }
    suspended = null;
    current.value = view;
    view.p.opened = true;
    if (!edit) view.openAccess();
    return true;
  }
  function checkAccess() {
    // 同一稿件撤回分级时由预览区立即卸图，保留文字。账号或稿件失效则连会话一起退出。
    if (current.value !== normal && !current.value.bridge.edit.current()) bridge.revokeEdit();
    if (suspended && suspended.view !== normal && !suspended.view.bridge.edit.current()) release();
  }
  return {
    get p() { return current.value.p; },
    hasPendingSubmission() {
      // 收起弹窗后，已选文件和未提交的修改仍可能只保存在本页。
      const draft = normal.p;
      if (draft.remaining || draft.parsing || draft.busy || draft.binding) return true;
      const edit = current.value !== normal ? current.value : suspended?.view;
      return Boolean(edit && edit !== normal && !edit.p.saved && edit.bridge.edit.current()
        && (edit.p.busy || edit.p.parsing || edit.dirty.value));
    },
    open(options) { release(); normal.open(options); },
    close, resume,
    openEdit(edit) {
      if (!edit.canPreview || !bridge.revokeEdit) throw new Error(uiText('投稿面板已更新，请刷新页面后重试'));
      release();
      scope = effectScope();
      current.value = scope.run(() => {
        const view = createComposer(root, { ...bridge, edit });
        watch(edit.current, valid => { if (!valid && suspended?.view === view) release(); });
        return view;
      });
      current.value.openEdit();
    },
    syncAccount() { normal.syncAccount(); checkAccess(); },
    syncZone() { normal.syncZone(); checkAccess(); },
    addFiles: files => current.value.addFiles(files),
    decideRemoval: confirm => current.value.decideRemoval(confirm),
  };
}

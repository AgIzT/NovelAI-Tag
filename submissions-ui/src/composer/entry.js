import { createApp, effectScope, h, provide, shallowRef } from 'vue';
import Composer from './Composer.vue';
import { createComposer } from './controller.js';

export function mountComposer(root, bridge) {
  // 两个会话复用同一个表单和焦点层，编辑不会覆盖未发的新稿，也不会创建两套相同 ID。
  const normal = createComposer(root, bridge);
  const current = shallowRef(normal);
  let scope;
  const Form = {
    setup() {
      provide('composer', current.value);
      return () => h(Composer);
    },
  };
  createApp({ render: () => h(Form, { key: current.value === normal ? 'new' : 'edit' }) }).mount(root);
  function close() {
    const view = current.value;
    view.close();
    if (view !== normal) {
      scope.stop();
      view.releaseEdit();
      current.value = normal;
    }
  }
  function checkAccess() {
    if (current.value !== normal && !current.value.editAllowed()) bridge.close();
  }
  return {
    get p() { return current.value.p; },
    open: normal.open, close,
    openEdit(edit) {
      scope = effectScope();
      current.value = scope.run(() => createComposer(root, { ...bridge, edit }));
      current.value.openEdit();
    },
    syncAccount() { normal.syncAccount(); checkAccess(); },
    syncZone() { normal.syncZone(); checkAccess(); },
    addFiles: files => current.value.addFiles(files),
    decideRemoval: confirm => current.value.decideRemoval(confirm),
  };
}

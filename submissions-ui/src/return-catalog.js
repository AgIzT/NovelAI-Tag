import { computed, provide, shallowRef, triggerRef, watch } from 'vue';

// 两个面板共用展示组件，但仅对应入口引入主站目录，避免账号和收藏面板额外加载。
export function provideReturnCatalog(enabled, api) {
  const entries = shallowRef(null);
  const active = computed(enabled);
  let revision = 0;
  async function refresh() {
    const version = ++revision;
    entries.value = null;
    const loaded = await api.loadReturnCatalog().catch(() => []);
    if (active.value && version === revision) entries.value = loaded;
  }
  watch(active, (open, _, cleanup) => {
    if (!open) return;
    void refresh();
    // 只重算可见范围，returnCandidates 会从主站当前快照读取最新内容。
    const unsubscribe = api.subscribeReturnChanges(() => triggerRef(entries));
    cleanup(() => {
      revision++;
      entries.value = null;
      unsubscribe();
    });
  }, { immediate: true });
  provide('returnCatalog', { entries, api, active, refresh });
}

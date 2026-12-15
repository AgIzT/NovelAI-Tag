// 全局搜索：投稿、反馈、账号一起搜。输入停 200ms 后查后端，方向键选，回车打开。

import { STATUS, PROGRESS, progressOf } from './state.js';
import { ref, shallowRef, watch, onScopeDispose } from 'vue';
import { v2 } from './api.js';
import { bus } from './bus.js';

export function useSearch() {
  const query = ref('');
  const results = shallowRef([]);
  const selected = ref(0);
  const visible = ref(false);
  const busy = ref(false);
  const error = ref('');
  const input = ref(null);
  let timer, controller;

  function stop() {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
  }

  function close() {
    stop();
    visible.value = false;
  }

  async function run(q) {
    const request = new AbortController();
    controller = request;
    try {
      const data = await v2('search', { q }, { signal: request.signal });
      if (controller !== request) return;
      results.value = [
        ...data.submissions.map(item => ({ group: '投稿', label: item.title || '（没有标题）', hint: STATUS[item.status] || '', go: () => bus.openSub(item.id) })),
        ...data.feedback.map(item => ({ group: '反馈', label: item.description.slice(0, 28) || '（没有正文）', hint: PROGRESS[progressOf(item)][0], go: () => bus.openFeedback(item) })),
        ...(data.account ? [{ group: '账号', label: `UID ${data.account.uid ?? '?'}${data.account.named ? ' · ' + data.account.name : ''} · ${data.account.emailMasked}`,
          hint: data.account.deleting ? '注销中' : '正常', go: () => bus.openAccount(data.account.uid) }] : []),
      ];
    } catch (e) {
      if (controller === request && e.status !== 401) error.value = e.message;
    } finally {
      if (controller === request) busy.value = false;
    }
  }

  function schedule() {
    stop();
    results.value = [];
    selected.value = 0;
    error.value = '';
    const q = query.value.trim();
    visible.value = busy.value = !!q;
    if (q) timer = setTimeout(() => run(q), 200);
  }

  function reset() {
    query.value = '';
    close();
    input.value?.blur();
  }

  function pick(index) {
    const item = results.value[index];
    if (busy.value || !visible.value || !item) return;
    reset();
    item.go();
  }

  function keydown(event) {
    if (event.isComposing) return;
    const key = event.key;
    if (key === 'Escape') reset();
    if (key === 'Enter') { event.preventDefault(); pick(selected.value); }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const next = selected.value + (key === 'ArrowDown' ? 1 : -1);
      selected.value = Math.max(0, Math.min(results.value.length - 1, next));
    }
  }

  watch(query, schedule, { flush: 'sync' });
  onScopeDispose(stop);
  return { query, results, selected, visible, error, busy, input, schedule, close, pick, keydown };
}

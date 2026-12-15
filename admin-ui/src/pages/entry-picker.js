// 大法典按需读取，缓存仅含搜索需要的标题、目录和编号。
import { shallowRef, shallowReactive, ref, computed, watch } from 'vue';
import { fetchDataJson } from '@site/data-source.js';

const LIMIT = 50;
export const codexes = shallowRef(null);
export const codexError = ref('');
let loading = false;
const entries = shallowReactive(new Map());
const codexId = ref('');

export async function loadCodexes() {
  if (codexes.value || loading) return;
  loading = true;
  codexError.value = '';
  try {
    const rows = await fetchDataJson('codexes.json');
    codexes.value = rows.filter(item => item?.id && item.id !== 'community')
      .map(item => ({ id: String(item.id), title: String(item.selectorTitle || item.title || item.id) }));
  } catch (error) {
    codexError.value = error.message || '读取失败';
  } finally {
    loading = false;
  }
}

export async function readBook() {
  const id = codexId.value;
  if (!id || entries.get(id)?.loading || entries.get(id)?.list) return;
  entries.set(id, { loading: true });
  try {
    const data = await fetchDataJson(id + '.json');
    const list = (Array.isArray(data?.entries) ? data.entries : []).filter(entry => entry?.id).map(entry => {
      const path = Array.isArray(entry.path) ? entry.path.join(' › ') : '';
      const title = String(entry.title || entry.id);
      return { id: String(entry.id), title, path, hay: `${title} ${path} ${entry.id}`.toLowerCase() };
    });
    entries.set(id, { list });
  } catch (error) {
    entries.set(id, { error: error.message || '读取失败' });
  }
}

export function usePicker() {
  const query = ref('');
  const selected = ref(0);
  const book = computed(() => entries.get(codexId.value));
  const matches = computed(() => {
    const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const entry of book.value?.list || []) {
      if (words.every(word => entry.hay.includes(word))) out.push(entry);
      if (out.length >= LIMIT) break;
    }
    return out;
  });
  watch(codexId, () => { query.value = ''; readBook(); });
  watch(matches, () => { selected.value = 0; });
  return { query, codexId, selected, book, matches };
}

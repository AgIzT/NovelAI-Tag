// 总览和侧栏共用一份计数，不能用保存前发出的请求覆盖新操作。
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { D, CATS, MODERATION_MODES, putItems, sub } from '../state.js';
import { v2 } from '../api.js';
import { pendingSaves, writeRevision, protectRead } from '../queue.js';
import { toast } from '../ui.js';

let request = 0;
export async function refreshOverview() {
  const id = ++request;
  if (pendingSaves()) return;
  const revision = writeRevision();
  try {
    const data = await v2('overview');
    if (request === id && D.overview && !pendingSaves() && revision === writeRevision()) D.overview = data;
  } catch (error) {
    if (request === id && error.status !== 401 && error.name !== 'AbortError') toast('总览没有更新：' + error.message);
  }
}

export function useOverview() {
  const latest = ref([]);
  const error = ref('');
  const loading = ref(false);
  let controller;
  async function readLatest() {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const changed = protectRead();
    loading.value = true;
    error.value = '';
    try {
      const data = await v2('submissions', { status: 'approved', nsfw: 'sfw', sort: 'published', limit: 5 }, { signal });
      if (signal.aborted) return;
      putItems(data.items.filter(s => !changed(s.id)));
      latest.value = data.items.map(s => s.id);
    } catch (e) {
      if (!signal.aborted) error.value = e.message;
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }
  onMounted(readLatest);
  onBeforeUnmount(() => controller?.abort());
  const recent = computed(() => latest.value.map(sub).filter(s => s?.status === 'approved' && !s.nsfw && !s.withdrawnAt));
  const overview = computed(() => D.overview);
  const categories = computed(() => CATS.map(cat => [cat, overview.value.submissions.categories[cat] || 0]));
  const maxCat = computed(() => Math.max(1, ...categories.value.map(([, n]) => n)));
  const trend = computed(() => overview.value.likes.trend14d || []);
  const maxLike = computed(() => Math.max(1, ...trend.value.map(day => day.adds)));
  return { overview, categories, maxCat, trend, maxLike, recent, readLatest, loading, error };
}

export default {
  title: '总览',
  subtitle() {
    const mod = D.overview?.moderation;
    return mod ? '机审' + (MODERATION_MODES[mod.mode] || mod.mode) + ' · ' + (mod.online ? '服务在线' : '服务离线') : '';
  },
  load: refreshOverview,
};

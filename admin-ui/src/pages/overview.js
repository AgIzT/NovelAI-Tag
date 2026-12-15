// 总览和侧栏共用一份计数，不能用保存前发出的请求覆盖新操作。
import { computed } from 'vue';
import { D, CATS, MODERATION_MODES } from '../state.js';
import { v2 } from '../api.js';
import { pendingSaves, writeRevision } from '../queue.js';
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
  const overview = computed(() => D.overview);
  const categories = computed(() => CATS.map(cat => [cat, overview.value.submissions.categories[cat] || 0]));
  const maxCat = computed(() => Math.max(1, ...categories.value.map(([, n]) => n)));
  const trend = computed(() => overview.value.likes.trend14d || []);
  const maxLike = computed(() => Math.max(1, ...trend.value.map(day => day.adds)));
  return { overview, categories, maxCat, trend, maxLike };
}

export default {
  title: '总览',
  subtitle() {
    const mod = D.overview?.moderation;
    return mod ? '机审：' + (MODERATION_MODES[mod.mode] || mod.mode) + ' · ' + (mod.online ? '服务在线' : '服务离线') : '';
  },
  load: refreshOverview,
};

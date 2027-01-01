// 精选草稿只记希望得到的状态，跨页共享。点击星标不改 D.items，也不触发公开列表重建。
import { computed } from 'vue';
import { S, sub, putItems } from '../state.js';
import { laterJobsFor, save } from '../queue.js';
import { submissionAction } from '../api.js';
import { toast } from '../ui.js';

export const picked = item => S.picks.get(item.id)?.featured ?? !!item.featured;
const busy = computed(() => new Set(S.queue.flatMap(job => job.ids)));
export const canPick = item => item?.status === 'approved' && !item.returnOnly && !item.withdrawnAt && !item.mergeLocked && !busy.value.has(item.id);
export const changes = computed(() => Array.from(S.picks, ([id, draft]) => ({ ...draft, id, item: sub(id) })));

export function stage(item, featured = !picked(item)) {
  if (!canPick(item)) return;
  if (!!item.featured === featured) S.picks.delete(item.id);
  else S.picks.set(item.id, { featured, error: '' });
}

export function stageSelected(featured) {
  let skipped = 0;
  let changed = 0;
  for (const id of S.selected) {
    const item = sub(id);
    if (!canPick(item)) { skipped++; continue; }
    if (picked(item) !== featured) { stage(item, featured); changed++; }
  }
  S.selected.clear();
  if (skipped) toast(skipped + ' 篇状态有变化或正在保存，已跳过');
  else if (!changed) toast(featured ? '这些作品已在精选中' : '这些作品都未精选');
}

// 详情编辑、下架或合并也可能在别处完成。保存中先不删草稿，失败回滚后仍能继续选。
export function reconcilePicks() {
  for (const { id, item, featured } of changes.value) {
    if (!busy.value.has(id) && (!canPick(item) || !!item.featured === featured)) S.picks.delete(id);
  }
}

function saveGroup(ids, featured) {
  const label = (featured ? '加入精选' : '移出精选') + ' · ' + ids.length + ' 篇';
  const previous = new Map();
  function revertOne(id) {
    const item = sub(id);
    if (item && previous.has(id)) item.featured = previous.get(id);
  }
  save(label, {
    ids,
    apply() {
      for (const id of ids) {
        const item = sub(id);
        S.picks.delete(id);
        if (item?.status !== 'approved') continue;
        previous.set(id, !!item.featured);
        item.featured = featured;
      }
    },
    revert: () => ids.forEach(revertOne),
    async request() {
      const data = await submissionAction('batch', { action: 'update', status: 'approved', ids, edits: { featured } });
      if (!Array.isArray(data.succeeded) || !Array.isArray(data.failed)) throw Error('没有收到精选保存结果');
      return data;
    },
    done(data, job) {
      const saved = new Map(data.succeeded.map(entry => [entry.id, entry.item]));
      const errors = new Map(data.failed.map(entry => [entry.id, entry.error]));
      for (const id of ids) {
        if (saved.has(id)) {
          if (saved.get(id) && !laterJobsFor(job, id)) putItems([saved.get(id)]);
        } else {
          // 部分失败只退回相应的星标。不重发已经成功的记录。
          revertOne(id);
          S.picks.set(id, { featured, error: errors.get(id) || '未收到这篇的保存结果' });
        }
      }
      if (saved.size !== ids.length) toast((ids.length - saved.size) + ' 篇未保存，请查看精选改动');
      else if (!S.queue.length && !S.picks.size) toast('精选已保存');
    },
  });
}

export function savePicks() {
  reconcilePicks();
  const rows = changes.value;
  if (!rows.length || rows.some(row => !canPick(row.item))) return;
  // 批量接口每次只接受同一种编辑、最多 100 篇。由后台按批重建公开列表。
  for (const featured of [true, false]) {
    const ids = rows.filter(row => row.featured === featured).map(row => row.id);
    for (let start = 0; start < ids.length; start += 100) saveGroup(ids.slice(start, start + 100), featured);
  }
}

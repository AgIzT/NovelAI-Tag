// 广场运营。保留话题版本号，避免把旧请求的结果写到新一轮编辑里。
import { D, putItems } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save, laterJobsFor, protectRead } from '../queue.js';
import { runEdit } from './parts.js';

let request;
const topicId = 'plaza:topic';
export async function load() {
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  const changed = protectRead();
  D.plaza ??= { topic: {}, tagged: 0, featured: [], nominate: [] };
  const p = D.plaza;
  p.loading = true;
  p.error = '';
  try {
    const [topic, featured, nominate] = await Promise.all([
      v2('topic', {}, { signal }),
      v2('submissions', { status: 'approved', flag: 'featured', limit: 100 }, { signal }),
      v2('submissions', { status: 'approved', flag: 'nominate', limit: 100 }, { signal }),
    ]);
    if (signal.aborted) return;
    putItems([...featured.items, ...nominate.items].filter(item => !changed(item.id)));
    if (!changed(topicId)) Object.assign(p, { topic: topic.topic || {}, tagged: topic.tagged });
    for (const [name, data] of Object.entries({ featured, nominate })) {
      const pending = p[name].filter(changed);
      p[name] = [...new Set([...data.items.map(item => item.id), ...pending])];
    }
    p.loaded = true;
  } catch (error) {
    if (!signal.aborted) p.error = error.message;
  } finally {
    if (!signal.aborted) p.loading = false;
  }
}

export function saveTopic(draft) {
  const next = { title: draft.title.trim(), tag: draft.tag.trim().replace(/^#+/, '') };
  if (Boolean(next.title) !== Boolean(next.tag)) {
    toast('标题和标签要同时填写，或同时清空');
    return;
  }
  const label = next.title ? '保存征集话题' : '关闭本期征集';
  const p = D.plaza;
  const prev = { ...p.topic };
  const prevTagged = p.tagged;
  save(label, {
    ids: [topicId],
    apply: () => { p.topic = { ...p.topic, ...next }; },
    revert: () => { p.topic = { ...prev, revision: p.topic.revision }; p.tagged = prevTagged; },
    request: () => v2Post('topic', { ...next, revision: p.topic.revision }),
    done: (data, job) => {
      p.topic.revision = data.topic.revision;
      if (laterJobsFor(job, topicId)) return;
      p.topic = data.topic;
      const changed = protectRead();
      v2('topic').then(fresh => { if (!changed(topicId)) p.tagged = fresh.tagged; }).catch(() => {});
    },
  });
  toast('已' + label);
  return next;
}

export function removeFlag(item, field) {
  const label = (field === 'featured' ? '取消精选' : '移出待入典') + '「' + item.title + '」';
  runEdit(item, label, { [field]: false });
  toast('已' + label);
}

export default { title: '广场运营', load, unmount: () => request?.abort() };

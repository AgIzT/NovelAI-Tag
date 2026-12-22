// 精选管理。列表和征集话题各自加载，话题读取失败不影响看图。
import { S, D, putItems } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save, laterJobsFor, protectRead } from '../queue.js';
import { runEdit } from './parts.js';

export const GALLERY_SIZE = 36;
let galleryRequest, topicRequest;
const topicId = 'plaza:topic';

export function load() {
  D.plaza ??= { ids: [], groups: {}, likes: {}, total: 0, topic: null, tagged: 0 };
  loadGallery();
  loadTopic();
}

export async function loadGallery({ refresh = false } = {}) {
  const p = D.plaza;
  galleryRequest?.abort();
  galleryRequest = new AbortController();
  const { signal } = galleryRequest;
  const changed = protectRead();
  const params = { ...S.plaza, status: 'approved', limit: GALLERY_SIZE };
  p.loading = true;
  if (!refresh) p.loaded = false;
  p.error = '';
  try {
    const data = await v2('submissions', params, { signal });
    if (signal.aborted) return;
    if (params.offset && params.offset >= data.total) {
      S.plaza.offset = Math.max(0, Math.ceil(data.total / GALLERY_SIZE) - 1) * GALLERY_SIZE;
      return loadGallery();
    }
    putItems(data.items.filter(item => !changed(item.id)));
    Object.assign(p, { ids: data.items.map(item => item.id), groups: data.groups || {}, likes: data.likes || {},
      total: data.total, offset: params.offset, loaded: true });
  } catch (error) {
    if (!signal.aborted) p.error = error.message;
  } finally {
    if (galleryRequest?.signal === signal) p.loading = false;
  }
}

export async function loadTopic() {
  topicRequest?.abort();
  topicRequest = new AbortController();
  const { signal } = topicRequest;
  const p = D.plaza;
  const changed = protectRead();
  p.topicError = '';
  try {
    const data = await v2('topic', {}, { signal });
    if (!signal.aborted && !changed(topicId)) Object.assign(p, { topic: data.topic || {}, tagged: data.tagged });
  } catch (error) {
    if (!signal.aborted) p.topicError = error.message;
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
  toast(label + '，正在保存');
  return next;
}

export function unnominate(item) {
  if (!item.nominate || item.status !== 'approved') return;
  runEdit(item, '移出待入典「' + item.title + '」', { nominate: false });
}

export default {
  title: '精选管理',
  load,
  unmount() { galleryRequest?.abort(); topicRequest?.abort(); },
};

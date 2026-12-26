// 精选管理。列表和征集话题各自加载，话题读取失败不影响看图。
import { S, D, putItems } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save, protectRead } from '../queue.js';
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
  if (S.queue.some(job => job.state === 'saving' && job.ids.includes(topicId))) {
    toast('上一次征集改动还在保存');
    return;
  }
  if (!p.topic || p.topicError || (draft.revision !== undefined && draft.revision !== p.topic.revision)) {
    toast('征集已变化，请重新打开话题核对');
    return;
  }
  const prev = { ...p.topic };
  const body = { ...next, revision: prev.revision };
  const prevTagged = p.tagged;
  save(label, {
    ids: [topicId], replaceKey: topicId,
    apply: () => { if (p.topic.revision === prev.revision) p.topic = { ...body }; },
    revert(error, job) {
      if (error.current) Object.assign(p, { topic: error.current.topic, tagged: error.current.tagged });
      else if (p.topic.revision === prev.revision) Object.assign(p, { topic: prev, tagged: prevTagged });
      if (error.status === 409) {
        job.stale = true;
        if (!error.current) p.topicError = '征集已变化，请重新读取';
      }
    },
    async request() {
      try { return await v2Post('topic', body); }
      catch (error) {
        if (!(error.status === 409 || error.uncertain || error.status >= 500)) throw error;
        const current = await v2('topic').catch(() => null);
        if (!current?.topic || current.topic.revision === prev.revision) throw error;
        if (current.topic.title === next.title && current.topic.tag === next.tag) return current;
        throw Object.assign(new Error('征集已变化，请核对当前话题后再操作'), { status: 409, current });
      }
    },
    done: data => {
      p.topic = data.topic;
      const changed = protectRead();
      v2('topic').then(fresh => { if (!changed(topicId) && fresh.topic?.revision === p.topic.revision) p.tagged = fresh.tagged; }).catch(() => {});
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

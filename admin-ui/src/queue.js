// 保存队列：点完立刻改界面、前进到下一篇，请求在后台按顺序一条条发（公开列表每次重建都要读写同一份文件，并发反而冲突）。
// 失败的撤回改动，留在右上角「N 项未保存」里，可重试或放弃。成功后用服务器返回的条目覆盖本地那一条。

import { S } from './state.js';
import { reactive } from 'vue';
import { notice, toast } from './ui.js';

let seq = 0;
let running = false;
let revision = 0;
// 读取期间发生过写操作时，界面以最新的本地改动为准。
export const writeRevision = () => revision;
const lastWrite = new Map();

export function markWrite(ids) {
  revision++;
  for (const id of ids) lastWrite.set(id, revision);
}

// 列表和搜索在途时可能刚好有改动完成。按记录保留改动，其他记录仍可刷新。
export function protectRead() {
  const started = revision;
  const pending = new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));
  return id => pending.has(id) || lastWrite.get(id) > started;
}

export function resetQueue() {
  revision++;
  lastWrite.clear();
  S.queue = [];
}

// ids：这项改动涉及的投稿或反馈，后面还有同一条的改动在排队时，先不拿服务器返回的旧状态覆盖本地。
export function save(label, { apply, revert, request, done, ids = [], replaceKey = '' }) {
  // 仅完整替换同一设置的操作才传 replaceKey。其它操作即使共用记录 ID 也不能被丢弃。
  if (replaceKey) S.queue = S.queue.filter(job => job.state !== 'failed' || job.replaceKey !== replaceKey);
  const job = reactive({ id: ++seq, label, apply, revert, request, done, ids, replaceKey, state: 'saving', error: '', started: false });
  markWrite(ids);
  S.queue.push(job);
  apply();
  pump();
  return job;
}

export const laterJobsFor = (job, id) => S.queue.some(other => other !== job && other.state === 'saving' && other.ids.includes(id));

async function pump() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = S.queue.find(item => item.state === 'saving' && !item.started);
      if (!job) break;
      job.started = true;
      try {
        const data = await job.request();
        if (!S.queue.includes(job)) continue; // 已退出或切换会话
        S.queue = S.queue.filter(item => item !== job);
        job.done?.(data, job);
      } catch (error) {
        if (!S.queue.includes(job)) continue;
        job.started = false;
        if (error.status === 401) {
          S.queue = [];
          return;
        }
        job.state = 'failed';
        job.error = error.message || '保存失败';
        job.revert(error, job);
        toast(job.conflict || job.stale || error.uncertain ? job.error : `${job.label}未保存：${job.error}。点右上角「未保存」重试`);
      }
    }
  } finally {
    running = false;
  }
}

export function retry(id, confirmConflict = false) {
  const job = S.queue.find(item => item.id === id);
  if (!job) return;
  if (job.state !== 'failed' || job.stale) return;
  if (job.conflict && !confirmConflict) return;
  job.conflict = null;
  markWrite(job.ids);
  if (job.error && notice.value.includes(job.error)) toast('');
  job.state = 'saving';
  job.error = '';
  job.apply();
  pump();
}

export function drop(id) {
  S.queue = S.queue.filter(item => item.id !== id);
}

export const pendingSaves = () => S.queue.filter(item => item.state === 'saving').length;
export const unsaved = () => Boolean(S.queue.length || S.picks.size || S.modelDirty);

// 有改动还没存完就关页面，浏览器先问一句。
window.addEventListener('beforeunload', event => {
  if (unsaved()) event.preventDefault();
});

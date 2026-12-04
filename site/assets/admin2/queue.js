// 保存队列：点完立刻改界面、前进到下一篇，请求在后台按顺序一条条发（公开列表每次重建都要读写同一份文件，并发反而冲突）。
// 失败的撤回改动，留在右上角「N 项未保存」里，可重试或放弃。成功后用服务器返回的条目覆盖本地那一条。

import { S } from './state.js';
import { $, esc, toast } from './ui.js';

let seq = 0;
let running = false;
let changed = () => {};

export function onQueueChange(callback) { changed = callback; }

// ids：这项改动涉及的投稿或反馈，后面还有同一条的改动在排队时，先不拿服务器返回的旧状态覆盖本地。
export function save(label, { apply, revert, request, done, ids = [] }) {
  const job = { id: ++seq, label, apply, revert, request, done, ids, state: 'saving', error: '', started: false };
  S.queue.push(job);
  apply();
  renderSave();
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
        S.queue = S.queue.filter(item => item !== job);
        job.done?.(data, job);
      } catch (error) {
        job.started = false;
        if (error.status === 401) {
          S.queue = [];
          renderSave();
          return;
        }
        job.state = 'failed';
        job.error = error.message || '保存失败';
        job.revert();
        toast(`${job.label}未保存：${job.error}。点右上角「未保存」重试`);
      }
      renderSave();
      changed();
    }
  } finally {
    running = false;
  }
}

export function retry(id) {
  const job = S.queue.find(item => item.id === id);
  if (!job) return;
  job.state = 'saving';
  job.error = '';
  job.apply();
  renderSave();
  changed();
  pump();
}

export function drop(id) {
  S.queue = S.queue.filter(item => item.id !== id);
  renderSave();
}

export const pendingSaves = () => S.queue.filter(item => item.state === 'saving').length;

export function renderSave() {
  const saving = S.queue.filter(item => item.state === 'saving').length;
  const failed = S.queue.filter(item => item.state === 'failed');
  if (!failed.length) S.saveOpen = false;
  let html = '';
  if (failed.length) html = `<button class="save-pill failed" type="button" data-act="save-open">${failed.length} 项未保存</button>`;
  else if (saving) html = `<span class="save-pill"><i class="spin"></i>保存中 ${saving}</span>`;
  if (S.saveOpen && failed.length) {
    html += `<div class="save-pop">${failed.map(job => `<div class="save-row"><div><b>${esc(job.label)}</b><small>${esc(job.error)}</small></div>
      <button class="btn sm" data-act="retry" data-id="${job.id}">重试</button><button class="btn sm ghost" data-act="drop" data-id="${job.id}">放弃</button></div>`).join('')}</div>`;
  }
  $('#saveBox').innerHTML = html;
}

// 有改动还没存完就关页面，浏览器先问一句。
window.addEventListener('beforeunload', event => {
  if (pendingSaves()) event.preventDefault();
});

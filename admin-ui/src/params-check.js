// 按篇串行复检，避免同一套图的第二次写入仍使用第一张写入前的版本。
// 只有服务器确认后再换标注；解码失败、管理员切换或原图变化都不清空现有数据。
import { reactive } from 'vue';
import { inspectImageParams } from '@site/community/png-metadata.js';
import { checkSubmission } from '@site/admin/save-results.js';
import { fetchAsset, submissionAction, sessionId } from './api.js';
import { save } from './queue.js';
import { S, putItems, sub } from './state.js';

const active = new Map();
export const checking = reactive(new Set());
const key = (item, index) => JSON.stringify([item.id, item.reviewVersion, index, item.images[index]?.origKey]);
export const isChecking = (item, index) => checking.has(key(item, index));
const pending = image => image?.params && !image.params.verified && !image.params.tampered && image.origKey;
const busy = id => S.queue.some(job => job.ids.includes(id));

export function resetParamsCheck() {
  active.clear();
  checking.clear();
}

export function recheckParams(item) {
  if (!item?.reviewVersion || !item.images?.some(pending) || busy(item.id)) return;
  const { id, reviewVersion } = item;
  if (active.get(id)?.version === reviewVersion) return;
  const task = { id, version: reviewVersion, session: sessionId() };
  active.set(id, task);
  run(task, item.images.map(image => image.origKey)).finally(() => {
    if (active.get(id) === task) active.delete(id);
  });
}

async function run(task, keys) {
  const { id, session } = task;
  for (const [index, origKey] of keys.entries()) {
    const item = sub(id);
    if (sessionId() !== session || active.get(id) !== task || item?.reviewVersion !== task.version || busy(id)) return;
    if (!pending(item.images[index]) || item.images[index].origKey !== origKey) continue;
    const memo = key(item, index);
    const current = () => sessionId() === session && sub(id) && key(sub(id), index) === memo && pending(sub(id).images[index]);
    checking.add(memo);
    try {
      const result = await inspectImageParams(await fetchAsset(origKey));
      if (!current() || busy(id)) return;
      if (result.status === 'incomplete') continue;
      const found = result.params;
      const params = found ? { source: found.source, via: found.via, verified: true, ...(found.derived && { derived: found.derived }) } : null;
      const body = { id, imageIndex: index, origKey, expectedReviewVersion: task.version, params, model: found?.model, checkpoint: found?.checkpoint };
      let attempts = 0;
      const saved = await new Promise(resolve => {
        save(`复检「${item.title}」第 ${index + 1} 张的参数`, {
          ids: [id],
          apply() {},
          revert(error, job) {
            job.stale = error.status === 409;
            if (error.current && current()) putItems([error.current]);
            resolve(false);
          },
          async request() {
            if (!current()) {
              if (!attempts || sessionId() !== session) return null;
              // 切页可能读到了已入库的这一版，但公开列表仍旧。只有同图、同结论、恰好下一版
              // 才允许显式重试，仍提交旧版本条件，服务端只能修复公开列表。
              try { checkSubmission('params', body, { item: sub(id) }); }
              catch { throw Object.assign(Error('原图或稿件已变化，请刷新后重新复检'), { status: 409 }); }
            }
            const data = await submissionAction('params', body, { retry: attempts++ > 0 });
            if (!data.item.reviewVersion || data.item.images?.[index]?.origKey !== origKey) throw Error('原图已变化，请刷新后重新复检');
            return data.item;
          },
          done(next) {
            if (!next || !current()) return resolve(false);
            const draft = S.drawerId === id && S.drawerDraft;
            if (draft && draft.reviewVersion === body.expectedReviewVersion) {
              if (draft.models[index] === (item.images[index].model || '')) draft.models[index] = next.images[index].model || '';
              draft.reviewVersion = next.reviewVersion;
            }
            task.version = next.reviewVersion;
            putItems([next]);
            resolve(true);
          },
        });
      });
      if (!saved) return;
    } catch (error) {
      if (error.status === 401 || session !== sessionId()) return;
      console.warn('隐写参数复检失败', error);
    } finally {
      if (session === sessionId()) checking.delete(memo);
    }
  }
}

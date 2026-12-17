// 隐写参数自动复检（照搬旧审核页）。verified:false 的参数标注来自投稿端浏览器（服务端解不了全图像素），
// 打开详情时在这里用同一套识别核心读一遍原图，把结论写回记录：检出 → verified:true；没检出 → 去掉标注。
// 写回走保存队列，和维护者手上的操作按顺序发，免得同一篇两边同时改。

import { reactive } from 'vue';
import { readImageParams } from '@site/community/png-metadata.js';
import { fetchAsset, submissionAction, sessionId } from './api.js';
import { save, laterJobsFor } from './queue.js';
import { putItems, sub } from './state.js';

const checked = new Set(); // `${id}:${index}`，本次打开页面里查过的不再查
export const checking = reactive(new Set());

export function resetParamsCheck() {
  checked.clear();
  checking.clear();
}

export function recheckParams(item) {
  if (!item || !Array.isArray(item.images)) return;
  item.images.forEach((image, index) => {
    // 机审核出原图被改过的不复检：读得出参数也不能标回已验证。
    if (!image?.params || image.params.verified || image.params.tampered || !image.origKey) return;
    const memo = `${item.id}:${index}`;
    if (checked.has(memo)) return;
    checked.add(memo);
    checking.add(memo);
    const session = sessionId();
    run(item.id, index, image.origKey, session).catch(error => {
      if (session !== sessionId()) return;
      if (error?.status !== 401) checked.delete(memo); // 失败的下次打开再试
      console.warn('隐写参数复检失败', error);
    }).finally(() => {
      if (session !== sessionId()) return;
      checking.delete(memo);
    });
  });
}

async function run(id, index, origKey, session) {
  const found = await readImageParams(await fetchAsset(origKey));
  const params = found ? { source: found.source, via: found.via, verified: true, ...(found.derived && { derived: found.derived }) } : null;
  const item = sub(id);
  if (session !== sessionId() || item?.images[index]?.origKey !== origKey) return;
  const before = item.images[index]?.params ?? null;
  save(`复检「${item.title}」第 ${index + 1} 张的参数`, {
    ids: [id],
    apply: () => { const image = sub(id)?.images[index]; if (image) image.params = params; },
    revert: () => { const image = sub(id)?.images[index]; if (image) image.params = before; },
    request: () => submissionAction('params', { id, imageIndex: index, params, model: found?.model, checkpoint: found?.checkpoint }),
    done: (data, job) => { if (data.item && !laterJobsFor(job, id)) putItems([data.item]); },
  });
}

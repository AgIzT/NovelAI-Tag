/* 大书的预处理让出主线程，给触摸、取消与下一帧留机会。只用于尚未发布的局部数据。
   权限撤回、历史回放等同步入口可直接用同一份计算，不在半更新的页面上 await。 */
const now = () => globalThis.performance?.now() ?? Date.now();

export async function yieldToInput(signal) {
  signal?.throwIfAborted();
  // scheduler.yield 的连续优先续体会压住普通计时器（例如输入防抖和取消反馈）。
  if (globalThis.scheduler?.postTask) await globalThis.scheduler.postTask(() => {}, { signal });
  else await new Promise(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
}

export async function inBatches(items, visit, signal) {
  signal?.throwIfAborted();
  let start = now();
  for (let i = 0; i < items.length; i++) {
    visit(items[i], i);
    if ((i & 255) !== 255 || i + 1 === items.length) continue;
    if (now() - start < 10) continue;
    await yieldToInput(signal);
    start = now();
  }
}

// 有些计算也用于撤权后的同步清场，保留同一份遍历逻辑。yield 点之间不发布中间状态。
export async function finishInSlices(steps, signal) {
  signal?.throwIfAborted();
  let start = now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (now() - start < 10) continue;
    await yieldToInput(signal);
    start = now();
  }
}

// 多个入口共用一次读取时，最后一个等待者离开才取消底层请求。
export function waitForConsumer(promise, request, signal, orphaned) {
  if (request) request.consumers++;
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', abort);
      if (request && --request.consumers === 0 && !request.settled) {
        orphaned();
        request.controller.abort();
      }
      callback(value);
    };
    const abort = () => finish(reject, signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    promise.then(value => finish(resolve, value), error => finish(reject, error));
    if (signal?.aborted) abort();
  });
}

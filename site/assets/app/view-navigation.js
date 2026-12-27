import { interruptHistoryRestore } from './browser-history.js';

// 只管理准备切页的这一段。已显示页面的补书、搜索改词和浏览器回放各有自己的有效期。
export function createViewNavigation() {
  let seq = 0;
  let pending = null;

  function interrupt() {
    ++seq;
    pending?.controller.abort();
  }

  // 页面在换书前仍可操作。目录、详情和输入都能明确选择留在当前页，权限刷新只换数据，不换位置。
  function stay() {
    if (pending && !pending.refreshAccess) pending.controller.abort();
    interruptHistoryRestore();
  }

  function begin(meta, { signal: parent, isCurrent, refreshAccess = false, replay = false } = {}) {
    interrupt();
    // 旧回放可能还在等退场动画。主动改选必须先解绑它的写锁与滚动，不能等旧动画结束。
    if (!replay && !refreshAccess) interruptHistoryRestore();
    const id = seq;
    const controller = new AbortController();
    const { signal } = controller;
    let resolve;
    const settled = new Promise(done => { resolve = done; });
    const cancel = () => controller.abort(parent.reason);
    const owns = () => id === seq && isCurrent?.() !== false;
    const current = () => pending === request && owns() && !signal.aborted;
    function finish() {
      // 被替换的网络请求可能仍在返回。只解除本次等待，不碰下一次换书。
      if (pending !== request) return;
      pending = null;
      parent?.removeEventListener('abort', cancel);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    const request = { seq: id, meta, refreshAccess, controller, signal, current, owns, settled, finish };
    pending = request;
    signal.addEventListener('abort', finish, { once: true });
    if (parent?.aborted) cancel();
    else parent?.addEventListener('abort', cancel, { once: true });
    return request;
  }

  return { begin, interrupt, stay, get seq() { return seq; }, get pending() { return pending; } };
}

export const viewNavigation = createViewNavigation();

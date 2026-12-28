import { loadUiGroup } from './ui-language.js';

// 只在有打开意图时预热。面板自身也静态依赖同一份运行时，浏览器合并在途请求。
export function warmVueRuntime() {
  void import('../community/generated/vue-runtime.js').catch(() => {});
}

export function loadVuePanel(load, group) {
  warmVueRuntime();
  // 网络极快地报错时，静态依赖可能还会发起一次请求。由实际模块图决定成败，
  // 避免预热先报错就放开重试按钮，随后仍在加载的组件与重试争用同一次失败。
  const words = loadUiGroup(group);
  const view = load();
  return words ? Promise.all([view, words]).then(([panel]) => panel) : view;
}

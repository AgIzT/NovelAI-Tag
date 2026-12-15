// 兼容更新前已打开的标签页。旧版 community-actions.js 同步初始化两个弹窗，
// 由面板先关闭自己，再让旧表单替换历史层。新版入口直接加载 submissions-host.js。
import { closeMask } from '../app/modal.js';
import { mountSubmissions } from './generated/my-submissions.js';
import { initMySubmissions as initPanel } from './submissions-host.js';

export { COMMUNITY_SUBMISSIONS_KEY } from './dialog-shared.js';
export {
  openMySubmissions, refreshOpenMySubmissions, refreshOpenMySubmissions as renderMySubmissions,
} from './submissions-host.js';

export function initMySubmissions(options = {}) {
  initPanel({
    ...options, mount: mountSubmissions,
    openSubmit: options.openSubmit && (trigger => {
      closeMask(document.getElementById('mySubmissionsPanel'), { historyMode: 'none' });
      options.openSubmit(trigger);
    }),
  });
}

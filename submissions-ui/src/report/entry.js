import { h, render } from 'vue';
import ReportPanel from './ReportPanel.vue';

// 会话更换和撤权必须同步生效。浏览器前进恢复同一次会话时保留表单草稿。
export function mountReport(host) {
  return {
    update(session, progress, tr = key => key) {
      render(h(ReportPanel, { session, progress, tr }), host);
    },
    clear() {
      render(null, host);
    },
  };
}

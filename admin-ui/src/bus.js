// 各页模块要回调主模块的几件事（跳页、打开详情、更新总览）放这里，免得互相 import 成环。
export const bus = {
  openFeedback: () => {},
  go: () => {},
  openSub: () => {},
  openAccount: () => {},
  refreshOverview: () => {},
};

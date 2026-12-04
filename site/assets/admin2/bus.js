// 各页模块要回调主模块的几件事（重渲染、跳页、打开投稿）放这里，免得互相 import 成环。
export const bus = {
  render: () => {},
  go: () => {},
  openSub: () => {},
  openAccount: () => {},
  refreshOverview: () => {},
};

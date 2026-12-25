import { h, render } from 'vue';
import Output from './Output.vue';
import PlanMenu from './PlanMenu.vue';
import History from './History.vue';
import SaveNotice from './SaveNotice.vue';
import Sources from './Sources.vue';

// 原生输入框、选区和撤销栈永远在挂载点之外。撤权必须在同一任务内清掉旧输出。
export function mountRelay(scope) {
  scope.querySelector('#relayOutputPending')?.remove();
  scope.querySelector('#relayPlanPending')?.remove();
  const view = (selector, component) => {
    const root = scope.querySelector(selector);
    return props => render(props ? h(component, props) : null, root);
  };
  return {
    output: view('#relayOutputMore', Output),
    planMenu: view('#relayPlanMenu', PlanMenu),
    history: view('#relayHistoryList', History),
    save: view('.relay-save-state', SaveNotice),
    sources: view('#relaySourceDrawer', Sources),
  };
}

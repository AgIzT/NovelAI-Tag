import { h, render } from 'vue';
import HubNav from './HubNav.vue';
import HubLead from './HubLead.vue';
export { buildHubFacets } from '@site/community/hub-facets.js';

// 两个挂载点共用一份轻量快照。同步更新后原生瀑布流才能量到正确的起始位置。
export function mountHub(nav, lead) {
  lead.replaceChildren();
  return {
    update(model) {
      render(h(HubNav, { model }), nav);
      render(h(HubLead, { model }), lead);
    },
    unmount() {
      render(null, nav);
      render(null, lead);
    },
  };
}

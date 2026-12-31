import { createApp } from 'vue';
import BoundCard from './BoundCard.vue';

// 卡面在显示前画好。主站等 prepared 再开遮罩，再调用 play 展开。
export function mountBound(panel, props) {
  const app = createApp(BoundCard, props);
  const view = app.mount(panel);
  return {
    prepared: view.prepared,
    play: view.play,
    unmount() { app.unmount(); },
  };
}

import { createApp } from 'vue';
import App from './App.vue';

export function mountAdmin(root) {
  const app = createApp(App);
  app.mount(root);
  return app;
}

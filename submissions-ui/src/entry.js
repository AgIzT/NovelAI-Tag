import { createApp } from 'vue';
import Panel from './Panel.vue';
import { createPanel } from './panel.js';

export function mountSubmissions(root, bridge) {
  const controller = createPanel(root, bridge);
  const app = createApp(Panel);
  app.provide('submissions', controller);
  app.mount(root);
  return controller;
}

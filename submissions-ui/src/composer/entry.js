import { createApp } from 'vue';
import Composer from './Composer.vue';
import { createComposer } from './controller.js';

export function mountComposer(root, bridge) {
  const controller = createComposer(root, bridge);
  const app = createApp(Composer);
  app.provide('composer', controller);
  app.mount(root);
  return controller;
}

<script setup>
import { onMounted, onScopeDispose, ref, watch } from 'vue';
import { drawAvatarCropCanvas } from '@site/app/account-profile.js';

const props = defineProps({ image: Object, crop: Object });
const canvas = ref(null);
let frame = 0, observer;
function draw() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const { image, crop } = props;
    if (canvas.value && image) drawAvatarCropCanvas(canvas.value, image.img, image.width, image.height, crop);
  });
}
watch(() => [props.image, props.crop], draw);
onMounted(() => {
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(draw);
    observer.observe(canvas.value);
  }
  draw();
});
onScopeDispose(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
});
</script>

<template><canvas ref="canvas"></canvas></template>

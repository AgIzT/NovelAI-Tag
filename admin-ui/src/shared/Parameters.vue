<script setup>
import { computed } from 'vue';
import { checking } from '../params-check.js';

const props = defineProps({ item: Object, index: { type: Number, default: 0 } });
const VIAS = { text: '文本块', exif: 'EXIF', stealth: '隐写' };
const DERIVED = { inpaint: '重绘 / 图生图', upscale: '放大' };
const image = computed(() => props.item.images?.[props.index]);
const params = computed(() => image.value?.params);
const status = computed(() => {
  const p = params.value;
  if (p.tampered) return ['原图被改动', 'red'];
  if (checking.has(props.item.id + ':' + props.index)) return ['复检中', 'amber'];
  if (!p.verified) return ['待复检', 'amber'];
  return [p.derived ? '已验证 · ' + (p.derived === 'inpaint' ? '重绘' : '放大') : '已验证', 'green'];
});
</script>

<template>
  <div v-if="!params && !image.model" class="note plain">图里没有读到生成参数。</div>
  <div v-else-if="!params" class="params">
    <div style="grid-column:1/-1"><small>模型（{{ image.modelBy === 'author' ? '作者填写' : '图里没有读到参数' }}）</small><span>{{ image.model }}</span></div>
  </div>
  <div v-else class="params">
    <div><small>来源</small><span>{{ params.source }}</span></div>
    <div><small>读取方式</small><span>{{ VIAS[params.via] || params.via }}</span></div>
    <div><small>校验</small><span class="chip" :class="status[1]">{{ status[0] }}</span></div>
    <div v-if="DERIVED[params.derived]" style="grid-column:1/-1"><small>处理</small><span>{{ DERIVED[params.derived] }}</span></div>
    <div style="grid-column:1/-1"><small>模型{{ image.modelBy === 'author' ? '（作者填写）' : '' }}</small><span>{{ image.model || '没有识别出模型' }}</span></div>
    <div v-if="image.checkpoint" style="grid-column:1/-1"><small>底模</small><span>{{ image.checkpoint }}</span></div>
  </div>
</template>

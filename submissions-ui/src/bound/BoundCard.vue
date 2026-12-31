<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { isAuthor, renderSheet } from '@site/app/bound-card.js';
import { panelLanguage } from '../panel-language.js';
import { createStage } from './stage.js';

// 一张或两张卡。放得下就并排一起展开，放不下一次看一张，先看作者卡。
const { uiText, uiMsg } = panelLanguage('account');
const props = defineProps({ cards: Array, pair: Boolean, width: Number, close: Function, failed: Function });
const slots = [], buttons = [];
const at = ref(props.cards.length - 1), saving = ref(false), swapping = ref(false);
let stages = [], ready, gone = false;
const visible = () => (props.pair ? stages : [stages[at.value]]);

onMounted(() => {
  stages = props.cards.map((card, i) => createStage(slots[i], buttons[i], card, props.width));
  ready = (async () => { for (const stage of visible()) await stage.prepare(); })();
});
onBeforeUnmount(() => { gone = true; stages.forEach(stage => stage.destroy()); });
defineExpose({
  prepared: () => ready,
  // 第二张晚一点起；背面等两张都展开完再画，不在途中卡一下。
  play: () => visible().forEach((stage, i, all) => stage.play({ wait: i * 400, idle: 200 + (all.length - 1 - i) * 400 + i * 200 })),
});

function flip() {
  const shown = visible(), to = !shown.every(stage => stage.isBack());
  shown.forEach(stage => stage.flip(to));
}

async function swap() {
  if (swapping.value) return;
  swapping.value = true;
  const next = 1 - at.value;
  try {
    await stages[next].prepare();
    if (gone) return;
    stages[at.value].pause();
    at.value = next;
    await nextTick();
    if (!gone) stages[next].play();
  } finally { swapping.value = false; }
}

function fileName(shown) {
  const [card] = shown, side = shown.every(item => item.back) ? '-背面' : '';
  return `2026合订本${shown.length > 1 ? '' : `-第${card.card.no}${isAuthor(card.card) ? '篇' : '页'}`}${side}.png`;
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  try {
    await new Promise(done => setTimeout(done, 30));   // 先让按钮显示等待，再画大图
    const shown = visible().map(stage => ({ card: props.cards[stages.indexOf(stage)], back: stage.isBack() }));
    const image = renderSheet(shown);
    const blob = await new Promise((done, fail) => image.toBlob(value => (value ? done(value) : fail(new Error('empty image'))), 'image/png'));
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = fileName(shown);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  } catch (error) { props.failed(error); }
  finally { saving.value = false; }
}
</script>

<template>
  <div class="bound-cards">
    <div v-for="(card, i) in cards" v-show="pair || i === at" :key="card.kind" :ref="el => { slots[i] = el; }"
      class="bound-stage" :class="{ 'is-author': isAuthor(card) }">
      <div class="bound-shadow" aria-hidden="true"></div>
      <button :ref="el => { buttons[i] = el; }" class="bound-card" type="button" @click="stages[i].flip()"
        :aria-label="isAuthor(card) ? uiMsg('2026 合订本作者卡，第 {0} 篇，点按翻面', card.no) : uiMsg('2026 合订本，第 {0} 页，点按翻面', card.no)">
        <i v-for="layer in 5" :key="layer" aria-hidden="true" :style="{ transform: `translateZ(${layer - 3}px)` }"></i>
      </button>
    </div>
  </div>
  <div class="bound-actions">
    <button class="panel-action" type="button" data-bound-flip @click="flip">{{ uiText('翻面') }}</button>
    <button v-if="cards.length > 1 && !pair" class="panel-action" type="button" data-bound-swap :aria-busy="swapping || undefined" @click="swap">{{ isAuthor(cards[at]) ? uiText('看读者卡') : uiText('看作者卡') }}</button>
    <button class="panel-action" type="button" data-bound-save :aria-disabled="saving || undefined" :aria-busy="saving || undefined" @click="save">{{ saving ? uiText('正在保存…') : uiText('保存图片') }}</button>
    <button class="panel-action" type="button" data-dialog-close @click="close">{{ uiText('关闭') }}</button>
  </div>
</template>

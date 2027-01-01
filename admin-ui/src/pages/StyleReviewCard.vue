<script setup>
import { computed, ref, watch } from 'vue';
import { S } from '../state.js';
import { day, toast } from '../ui.js';
import { openOriginal } from '../media.js';
import { open } from './drawer.js';
import { styleTarget, chooseDisplay, promptsFor } from './parts.js';
import Photo from '../shared/Photo.vue';

const props = defineProps({ item: Object });
const pos = ref(props.item.coverIndex || 0);
watch(() => props.item.images, images => { if (!images[pos.value]) pos.value = 0; });
const image = computed(() => props.item.images[pos.value]);
const target = computed(() => styleTarget(props.item));
const entryTitle = computed(() => target.value?.title || props.item.moderation?.styleReview?.refEntry?.title || target.value?.entryId);
const source = computed(() => '/share/' + encodeURIComponent(target.value.codexId) + '/' + encodeURIComponent(target.value.entryId));
const job = computed(() => S.queue.find(task => task.ids.includes(props.item.id)));
const featured = computed(() => props.item.featured || S.picks.get(props.item.id)?.featured);
const time = computed(() => {
  const at = new Date(props.item.createdAt);
  return day(props.item.createdAt) + ' ' + [at.getHours(), at.getMinutes(), at.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
});
const promptText = computed(() => {
  const prompts = promptsFor(props.item, pos.value);
  return [prompts.prompt, ...prompts.characters.map(c => c.prompt)].filter(Boolean).join('\n\n');
});

function changeDisplay() {
  if (job.value || props.item.status !== 'approved') return;
  const label = chooseDisplay(props.item, !props.item.returnOnly);
  if (label) toast('正在保存' + label);
}
</script>

<template>
  <article class="style-piece" :data-style-id="item.id">
    <div class="style-status">
      <span class="chip" :class="item.returnOnly ? 'accent' : 'green'">{{ item.returnOnly ? '仅作返图' : '在绘集展示' }}</span>
      <span class="muted">{{ time }}</span>
    </div>
    <button class="style-image" :aria-label="'放大「' + item.title + '」第 ' + (pos + 1) + ' 张'"
            @click="openOriginal(image, item.title)">
      <Photo :image="image" />
      <span v-if="item.images.length > 1">{{ pos + 1 }} / {{ item.images.length }}</span>
    </button>
    <div v-if="item.images.length > 1" class="thumbs">
      <button v-for="(pic, index) of item.images" :key="index" :class="{on: index === pos}" :aria-pressed="index === pos"
              :aria-label="'切换到第 ' + (index + 1) + ' 张'" @click="pos = index"><Photo :image="pic" /></button>
    </div>
    <div class="style-info">
      <h3>{{ item.title }}</h3>
      <a :href="source" target="_blank" rel="noopener">{{ entryTitle }} ↗</a>
      <details v-if="promptText">
        <summary>查看提示词</summary><pre class="prompt">{{ promptText }}</pre>
      </details>
    </div>
    <div class="style-actions">
      <span v-if="job" role="status" class="muted">{{ job.state === 'saving' ? '正在保存…' : '未保存，请在右上角核对' }}</span>
      <span v-else-if="featured" class="chip accent">精选</span>
      <button v-else class="btn ui-press" data-display="toggle" @click="changeDisplay">
        {{ item.returnOnly ? '改为在绘集展示' : '改为仅作返图' }}
      </button>
      <button class="btn ghost" data-display="detail" :disabled="!!job" @click="open(item.id)">详情</button>
    </div>
  </article>
</template>

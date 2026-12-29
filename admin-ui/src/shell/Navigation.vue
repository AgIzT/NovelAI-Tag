<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { S, D } from '../state.js';
import Icon from '../shared/Icon.vue';

const emit = defineEmits(['logout']);
const groups = [
  ['', [['overview', '总览']]],
  ['作品', [['review', '投稿审核'], ['ai', '机审结果'], ['plaza', '精选管理', 'star']]],
  ['社区', [['feedback', '反馈'], ['accounts', '账号']]],
  ['智能服务', [['models', '模型管理'], ['translations', '绘集翻译', 'translate']]],
];
const counts = computed(() => {
  const o = D.overview;
  return {
    review: (o?.submissions.counts.pending || 0) + (o?.submissions.amendments || 0),
    feedback: o?.feedback.unread || 0,
    plaza: S.picks.size,
  };
});
const media = matchMedia('(max-width:799px)');
const mobile = ref(media.matches);
const panel = ref(null);
const compact = ref(false);
const opened = ref(false);
try { compact.value = localStorage.getItem('fadian-admin-compact') === '1'; } catch {}
function close() {
  if (mobile.value) panel.value?.close();
  opened.value = false;
}
function toggle() {
  if (mobile.value) {
    panel.value.showModal();
    opened.value = true;
  } else {
    compact.value = !compact.value;
    try { localStorage.setItem('fadian-admin-compact', compact.value ? '1' : '0'); } catch {}
  }
}
function resize() { close(); mobile.value = media.matches; }
onMounted(() => media.addEventListener('change', resize));
onBeforeUnmount(() => media.removeEventListener('change', resize));
defineExpose({ toggle, close, mobile, expanded: computed(() => mobile.value ? opened.value : !compact.value) });
</script>

<template>
  <component :is="mobile ? 'dialog' : 'aside'" ref="panel" class="rail-panel" id="adminNav" :class="{compact: !mobile && compact}"
             aria-label="管理菜单" @close="opened = false" @click.self="close">
    <nav class="rail" aria-label="后台导航">
      <div class="brand">
        <img :src="'/assets/favicon.svg'" alt="" width="35" height="35">
        <span><b>法典图鉴</b><small>管理后台</small></span>
        <button v-if="mobile" class="tool ui-press" aria-label="关闭导航" @click="close"><Icon name="close" /></button>
      </div>
      <div class="rail-links">
        <section v-for="[group, links] in groups" :key="group" class="rail-group">
          <h2 v-if="group">{{ group }}</h2>
          <a v-for="[key, label, icon] in links" :key="key" class="nav ui-press" :href="'#' + key" :data-nav="key" :title="label"
             :class="{on: S.page === key}" :aria-current="S.page === key ? 'page' : undefined" @click="close">
            <Icon :name="icon || key" /><span>{{ label }}</span>
            <b v-if="key in counts" v-show="counts[key]" :data-count="key" :class="{ hot: key === 'review' && D.overview?.submissions.hold, draft: key === 'plaza' }"
               :title="key === 'plaza' ? '待保存的精选改动' : undefined">{{ counts[key] }}</b>
          </a>
        </section>
      </div>
      <div class="rail-foot">
        <a class="nav ui-press" href="/?c=community" target="_blank" rel="noopener" title="打开社区绘集"><Icon name="external" /><span>打开社区绘集</span></a>
        <a class="nav ui-press" href="#settings" data-nav="settings" title="设置" :class="{on:S.page === 'settings'}"
           :aria-current="S.page === 'settings' ? 'page' : undefined" @click="close"><Icon name="settings" /><span>设置</span></a>
        <button class="nav ui-press" title="退出" aria-label="退出" data-act="logout" @click="close(); emit('logout')"><Icon name="logout" /><span>退出</span></button>
      </div>
    </nav>
  </component>
</template>

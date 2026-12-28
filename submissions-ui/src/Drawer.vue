<script setup>
import { panelLanguage } from './panel-language.js';
import { inject, onBeforeUnmount, onMounted, ref } from 'vue';
import Preview from './Preview.vue';
import Editor from './Editor.vue';
import ActionsBar from './ActionsBar.vue';

const { uiText } = panelLanguage('mine');
defineProps({ item: { type: Object, required: true } });

const { p, bridge, closeDrawer } = inject('submissions');
const scrim = ref(null);
let unbind;
onMounted(() => { unbind = bridge.bindDrawer(scrim.value, closeDrawer); });
onBeforeUnmount(() => unbind?.());
</script>

<template>
  <div ref="scrim" class="msb-drawer-scrim" data-drawer-backdrop>
    <aside class="msb-drawer" :aria-label="uiText('投稿详情')">
      <div class="msb-drawer-head">
        <h3>{{ p.editor ? (uiText('编辑 ·') + ' ') : '' }}{{ item.title }}</h3>
        <button type="button" class="ui-press dialog-close" data-ms-drawer-close :aria-label="uiText('收起详情')"
          :disabled="p.busy.has(item.row.id)" @click="closeDrawer">×</button>
      </div>
      <div :key="p.editor ? 'editor' : 'preview'" class="msb-drawer-body msb-scroll">
        <div v-if="p.editor?.loading" class="msb-loading-box">
          <span class="ui-loader" aria-hidden="true"></span><span>{{ uiText('正在读取可编辑内容…') }}</span>
        </div>
        <Editor v-else-if="p.editor" />
        <Preview v-else :item="item" />
      </div>
      <ActionsBar :item="item" />
    </aside>
  </div>
</template>

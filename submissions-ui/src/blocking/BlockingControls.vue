<script setup>
import { panelLanguage } from '../panel-language.js';
import { ref } from 'vue';
import { setContentBlockingEnabled } from '@site/app/content-blocking.js';

const { uiText } = panelLanguage('blocking');
const props = defineProps({ enabled: Boolean, words: Number, entries: Number, tab: String, showError: Function });
const emit = defineEmits(['select']);
const saving = ref(false);
const tabs = [
  { key: 'words', id: 'blockingWords', title: uiText('屏蔽词') },
  { key: 'entries', id: 'blockingEntries', title: uiText('单独隐藏') },
];

async function toggle(event) {
  const input = event.target;
  const enabled = input.checked;
  // 保存失败、等待锁或外部窗口修改期间，始终以已提交的清单为准。
  input.checked = props.enabled;
  if (saving.value) return;
  saving.value = true;
  try {
    props.showError(await setContentBlockingEnabled(enabled));
  } finally {
    saving.value = false;
  }
}

function navigate(event, index) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
  emit('select', tabs[next].key);
}
</script>

<template>
  <div class="blocking-enable-row">
    <div class="blocking-enable-copy">
      <label for="blockingEnabled">{{ uiText('启用内容屏蔽') }}</label>
      <small>{{ uiText('关闭后暂停屏蔽，清单内容保留。') }}</small>
    </div>
    <label class="switch live"><input id="blockingEnabled" type="checkbox" :checked="enabled" :disabled="saving" @change="toggle"><i></i></label>
  </div>
  <p id="blockingPaused" class="blocking-paused" role="status" :hidden="enabled">{{ uiText('屏蔽已暂停，清单中的内容会正常显示。') }}</p>
  <div class="seg-tabs blocking-tabs" role="tablist" :aria-label="uiText('屏蔽清单')" :style="{ '--seg-index': tab === 'entries' ? 1 : 0 }">
    <button v-for="(item, index) in tabs" :id="item.id + 'Tab'" :key="item.key" type="button" role="tab"
      :data-blocking-tab="item.key" :aria-selected="item.key === tab" :aria-controls="item.id + 'Panel'"
      :tabindex="item.key === tab ? 0 : -1" @click="emit('select', item.key)" @keydown="navigate($event, index)">
      {{ item.title }} {{ item.key === 'words' ? words : entries }}
    </button>
  </div>
</template>

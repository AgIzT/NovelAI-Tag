<script setup>
import { nextTick, ref, watch } from 'vue';
import { LIMITS } from '@site/community/constants.js';
import { roleName } from '@site/community/compose-display.js';

const props = defineProps({ characters: { type: Array, required: true }, disabled: Boolean });
const expanded = ref([]);
watch(() => props.characters, list => {
  expanded.value = list.map(row => Boolean(row.negative?.trim() && !row.prompt?.trim()));
}, { immediate: true });
async function toggle(index, button) {
  expanded.value[index] = !expanded.value[index];
  await nextTick();
  if (expanded.value[index] && !props.disabled) button.closest('.compose-char')?.querySelector('.compose-char-neg')?.focus();
}
</script>

<template>
  <div :hidden="!characters.length">
    <div class="compose-field-head"><b>角色提示词</b><span class="compose-signal">{{ characters.length }} 组角色</span></div>
    <div class="compose-char-grid" :data-count="characters.length">
      <section v-for="(row, i) in characters" :key="i" class="compose-char">
        <div class="compose-char-head">
          <b class="compose-char-label">{{ roleName(row, i) }}</b>
        <button type="button" class="compose-char-neg-toggle ui-press" data-char-neg-toggle
            :aria-expanded="expanded[i]" @click="toggle(i, $event.currentTarget)">
            {{ row.negative?.trim() ? '负面 · 已填' : '＋ 负面' }}
          </button>
        </div>
        <textarea rows="2" class="compose-text compose-char-prompt sleek-scroll" :aria-label="roleName(row, i) + ' 正向'"
          :data-char-index="i" data-char-field="prompt" :maxlength="LIMITS.prompt" :disabled="disabled" v-model="row.prompt"></textarea>
        <div class="compose-reveal" :inert="!expanded[i]"><div>
          <textarea rows="2" class="compose-text compose-char-neg sleek-scroll" :aria-label="roleName(row, i) + ' 负面'"
            :data-char-index="i" data-char-field="negative" :maxlength="LIMITS.negative" :disabled="disabled"
            :placeholder="'可选：' + roleName(row, i) + ' 负面词'" v-model="row.negative"></textarea>
        </div></div>
      </section>
    </div>
  </div>
</template>

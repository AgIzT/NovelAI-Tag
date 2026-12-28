<script setup>
import { panelLanguage } from '../panel-language.js';
import { nextTick, ref, watch } from 'vue';
import { LIMITS } from '@site/community/constants.js';
import { roleName } from '@site/community/compose-display.js';

const { uiText, uiMsg } = panelLanguage('compose');
const props = defineProps({ characters: { type: Array, required: true }, disabled: Boolean, editable: Boolean });
async function addRole() {
  const labels = new Set(props.characters.map(row => row.label));
  let n = props.characters.length + 1;
  while (labels.has('char' + n)) n++;
  props.characters.push({ label: 'char' + n, prompt: '', negative: '' });
  await nextTick();
  document.querySelector('#subCharacters .compose-char:last-child textarea')?.focus();
}
const expanded = ref([]);
const removing = ref(-1);
function removeRole(i) {
  props.characters.splice(i, 1);
  expanded.value.splice(i, 1);
  removing.value = -1;
}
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
  <div :hidden="!characters.length && !editable">
    <div class="compose-field-head">
      <b v-if="characters.length">{{ uiText('角色提示词') }}</b>
      <button v-if="editable && characters.length < 12" type="button" class="compose-disclosure ui-press"
        :disabled="disabled" @click="addRole">{{ uiText('＋ 添加角色词') }}</button>
      <span v-else class="compose-signal">{{ uiMsg('{0} 组角色', characters.length) }}</span>
    </div>
    <div class="compose-char-grid" :data-count="characters.length">
      <section v-for="(row, i) in characters" :key="i" class="compose-char">
        <div class="compose-char-head">
          <b class="compose-char-label">{{ roleName(row, i) }}</b>
          <button v-if="editable && removing !== i" class="compose-char-neg-toggle ui-press" type="button"
            :disabled="disabled" :aria-label="uiText('移除') + roleName(row, i)" @click="removing = i">{{ uiText('移除') }}</button>
          <template v-if="editable && removing === i">
            <button class="compose-char-neg-toggle ui-press" type="button" :disabled="disabled" @click="removing = -1">{{ uiText('取消') }}</button>
            <button class="compose-char-neg-toggle ui-press" type="button" :disabled="disabled" @click="removeRole(i)">{{ uiText('确认移除') }}</button>
          </template>
        <button type="button" class="compose-char-neg-toggle ui-press" data-char-neg-toggle
            :aria-expanded="expanded[i]" @click="toggle(i, $event.currentTarget)">
            {{ row.negative?.trim() ? uiText('负面 · 已填') : uiText('＋ 负面') }}
          </button>
        </div>
        <textarea rows="2" class="compose-text compose-char-prompt sleek-scroll" :aria-label="roleName(row, i) + (' ' + uiText('正向'))"
          :data-char-index="i" data-char-field="prompt" :maxlength="LIMITS.prompt" :disabled="disabled" v-model="row.prompt"></textarea>
        <div class="compose-reveal" :inert="!expanded[i]"><div>
          <textarea rows="2" class="compose-text compose-char-neg sleek-scroll" :aria-label="roleName(row, i) + (' ' + uiText('负面'))"
            :data-char-index="i" data-char-field="negative" :maxlength="LIMITS.negative" :disabled="disabled"
            :placeholder="uiText('可选：') + roleName(row, i) + (' ' + uiText('负面词'))" v-model="row.negative"></textarea>
        </div></div>
      </section>
    </div>
  </div>
</template>

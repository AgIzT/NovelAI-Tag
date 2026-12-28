<script setup>
import { panelLanguage } from '../panel-language.js';
import { nextTick, ref } from 'vue';
import { shakeInvalid } from '@site/app/ui-motion.js';

const { uiText } = panelLanguage('account');
const props = defineProps({ disabled: Boolean, compact: Boolean });
const emit = defineEmits(['change', 'complete']);
const digits = ref(Array(6).fill(''));
const grid = ref(null);
const invalid = ref(false);
let hold = false;

function focus(index = 0) {
  const cell = grid.value?.children[index];
  cell?.focus();
  cell?.select();
}

function update(index, value) {
  if (props.disabled) return;
  const input = value.replace(/\D/g, '').slice(0, 6);
  if (input.length === 6) { index = 0; hold = false; }
  invalid.value = false;
  if (!input) digits.value[index] = '';
  for (let i = 0; i < input.length && i + index < 6; i++) digits.value[index + i] = input[i];
  const code = digits.value.join('');
  emit('change', code);
  if (input) nextTick(() => focus(Math.min(5, index + input.length)));
  // 输错后保留已填内容，修正中间一格不要立刻提交。
  if (code.length === 6 && (!hold || index === 5)) {
    hold = false;
    emit('complete', code);
  }
}

function onInput(event, index) {
  update(index, event.target.value);
  // 非数字输入不改变响应值，仍要把浏览器刚写入的字符清掉。
  event.target.value = digits.value[index];
}

function paste(event, index) {
  const value = event.clipboardData?.getData('text') || '';
  if (/\d/.test(value)) update(index, value);
}

function onKey(event, index) {
  if (event.key === 'Backspace' && !digits.value[index] && index > 0) {
    event.preventDefault();
    update(index - 1, '');
    nextTick(() => focus(index - 1));
  } else if (event.key === 'ArrowLeft' && index > 0) focus(index - 1);
  else if (event.key === 'ArrowRight' && index < 5) focus(index + 1);
  else if (event.key === 'Enter' && digits.value.every(Boolean)) {
    event.preventDefault();
    hold = false;
    emit('complete', digits.value.join(''));
  }
}

function markError() {
  hold = true;
  invalid.value = true;
  nextTick(() => { if (grid.value) { shakeInvalid(grid.value); focus(); } });
}

function clear() {
  hold = false;
  invalid.value = false;
  digits.value.fill('');
  emit('change', '');
  nextTick(() => focus());
}

defineExpose({ focus, clear, markError });
</script>

<template>
  <div ref="grid" class="otp-grid" :class="{ 'is-compact': compact }" data-otp :aria-label="uiText('6 位数字验证码')">
    <input v-for="(digit, i) in digits" :key="i" class="otp-cell" type="text" inputmode="numeric" maxlength="6"
      :class="{ 'is-filled': digit, 'is-error': invalid }" :aria-label="(uiText('第') + ' ') + (i + 1) + (' ' + uiText('位'))"
      :autocomplete="i === 0 ? 'one-time-code' : 'off'" :disabled="disabled" :value="digit"
      @focus="$event.target.select()" @input="onInput($event, i)" @paste.prevent="paste($event, i)" @keydown="onKey($event, i)" />
  </div>
</template>

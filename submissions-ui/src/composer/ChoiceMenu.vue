<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject, nextTick, ref, useId, watch } from 'vue';
import { bindOutsideDismiss } from '@site/app/modal.js';

const { uiText } = panelLanguage('compose');
defineOptions({ inheritAttrs: false });
const props = defineProps({
  label: String, value: String, placeholder: String, groups: Array, disabled: Boolean,
});
const emit = defineEmits(['choose']);
const { p } = inject('composer');
const id = useId(), trigger = ref(null), panel = ref(null), open = ref(false);
const currentLabel = computed(() => props.value === '' ? uiText('不指定') : uiText(props.value));
const options = () => [...panel.value.querySelectorAll('[role=option]')];

function close(restore = false) {
  open.value = false;
  if (restore) trigger.value?.focus({ preventScroll: true });
}
function choose(value) {
  close(true);
  emit('choose', value);
}

// 菜单放在遮罩内，避开左右两栏的滚动裁切，同时保留弹窗原有的焦点约束。
function place() {
  const list = panel.value;
  if (!list || !open.value) return;
  const rect = trigger.value.getBoundingClientRect();
  const view = window.visualViewport;
  const top = (view?.offsetTop || 0) + 10, left = (view?.offsetLeft || 0) + 10;
  const bottom = top + (view?.height || innerHeight) - 20;
  const right = left + (view?.width || innerWidth) - 20;
  const below = bottom - rect.bottom - 6, above = rect.top - top - 6;
  const up = below < Math.min(list.scrollHeight, 344) && above > below;
  list.style.maxHeight = Math.min(344, Math.max(above, below)) + 'px';
  list.style.top = (up ? rect.top - 6 - list.offsetHeight : rect.bottom + 6) + 'px';
  const edge = rect.right > (left + right) / 2 ? rect.right - list.offsetWidth : rect.left;
  list.style.left = Math.max(left, Math.min(edge, right - list.offsetWidth)) + 'px';
  list.style.transformOrigin = up ? 'bottom center' : 'top center';
}
function focusOption(option) {
  option?.focus({ preventScroll: true });
  option?.scrollIntoView({ block: 'nearest' });
}
async function show(last = false) {
  if (props.disabled) return;
  open.value = true;
  await nextTick();
  if (!open.value || !panel.value) return;
  place();
  if (props.value == null && !last) {
    panel.value.focus({ preventScroll: true });
    return;
  }
  const list = options();
  focusOption(last ? list.at(-1) : list.find(el => el.dataset.value === props.value) || list[0]);
}
function navigate(event) {
  if (event.key === 'Tab') { close(true); return; }
  event.stopPropagation();
  if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
  const list = options();
  const i = list.indexOf(event.target);
  const step = props.groups.length > 1 ? 2 : 1;
  const next = { Home: 0, End: list.length - 1, ArrowDown: i <= 0 ? 1 : i + step, ArrowUp: i - step,
    ArrowLeft: i - 1, ArrowRight: i + 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  focusOption(list[Math.min(list.length - 1, Math.max(0, next))]);
}

watch(() => [p.generation, props.disabled, p.removing], () => close());
watch(open, (active, _, cleanup) => {
  if (!active) return;
  const unbind = bindOutsideDismiss(() => [trigger.value, panel.value], () => close());
  const onScroll = event => { if (!panel.value?.contains(event.target)) close(); };
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', place);
  window.visualViewport?.addEventListener('resize', place);
  cleanup(() => {
    unbind();
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', place);
    window.visualViewport?.removeEventListener('resize', place);
  });
});
</script>

<template>
  <div class="ui-select is-pill compose-choice">
    <button ref="trigger" v-bind="$attrs" type="button" class="ui-select-button" :class="{ 'is-empty': value == null }"
      :disabled="disabled" :value="value" aria-haspopup="listbox" :aria-expanded="open" :aria-controls="open ? id : undefined"
      :aria-label="label + '：' + (currentLabel || uiText('未选择，请选择'))" @click="open ? close() : show()"
      @keydown.down.stop.prevent="show()" @keydown.up.stop.prevent="show(true)">
      <slot />
      <span class="ui-select-label">{{ currentLabel || placeholder }}</span>
      <svg class="ui-select-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <Teleport v-if="open" to="#submitMask">
      <div ref="panel" :id="id" class="ui-select-list compose-choice-menu" :class="{ 'has-groups': groups.length > 1 }"
        role="listbox" tabindex="-1" :aria-label="label" @keydown="navigate">
        <div v-if="placeholder" class="compose-choice-heading">
          <strong>{{ uiText('所用模型') }}</strong>
          <button type="button" class="ui-select-option compose-choice-empty" role="option"
            :aria-selected="value === ''" data-value="" tabindex="-1" @click="choose('')">
            {{ uiText('不指定') }}<span v-if="value === ''" aria-hidden="true">✓</span>
          </button>
        </div>
        <div v-for="group in groups" :key="group.label" role="group" :aria-label="uiText(group.label)">
          <b v-if="groups.length > 1">{{ uiText(group.label) }}</b>
          <button v-for="item in group.items" :key="item.value" type="button" role="option" tabindex="-1"
            class="ui-select-option" :aria-selected="value === item.value" :data-value="item.value" @click="choose(item.value)">
            <span class="ui-select-option-label">{{ uiText(item.label) }}</span>
            <span v-if="value === item.value" class="ui-select-option-check" aria-hidden="true">✓</span>
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

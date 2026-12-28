<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { combineCandidates, linkedSources, markReturnChoice, sourceSelected, toggleSource } from './return-choice.js';

// 投稿器与我的投稿共用相同的参考来源控件，跟随实际的宿主面板回退。
const { uiText } = panelLanguage(inject('composer', null) ? 'compose' : 'mine');
const props = defineProps({
  choice: Object, modelValue: Array, images: Array, nsfw: Boolean, pure: Boolean, disabled: Boolean,
  excludeId: String, before: Number,
});
const emit = defineEmits(['update:modelValue']);
const { entries, api, active, refresh } = inject('returnCatalog');
const { RETURN_LIMIT } = api;
const candidates = shallowRef([]);
const selected = computed(() => props.choice?.ids || props.modelValue || []);
const linked = computed(() => linkedSources(selected.value, candidates.value));
const exact = computed(() => props.choice && candidates.value.some(x => x.full));
const hits = computed(() => props.choice && !props.choice.quiet && !selected.value.length
  ? candidates.value.filter(x => x.hit) : []);
const query = ref(''), draft = ref([]), dialog = ref(null), count = ref(20);
const isOpen = ref(false);
const results = computed(() => {
  const term = query.value.trim().toLowerCase();
  return term ? candidates.value.filter(x => [x.title, x.author].some(s => s?.toLowerCase().includes(term))) : candidates.value;
});
let timer;
function recompute() {
  clearTimeout(timer);
  if (!active.value || !entries.value) { candidates.value = []; return; }
  const { excludeId, before, nsfw, pure } = props;
  // 已有稿只补标来源，不追问。套图比较各张，整篇只显示一条询问。
  const images = props.images || [{}];
  candidates.value = combineCandidates(images.map(item => {
    const { prompt, negative, characterPrompts } = item;
    const rows = api.returnCandidates(entries.value, {
      prompt, negative, characterPrompts, nsfw, pure, excludeId, before, returnSourceIds: props.modelValue,
    });
    for (const row of rows) if (row.hit) row.imageKey = item.requestKey;
    return rows;
  }));
}
watch([entries, active, () => props.nsfw, () => props.pure, () => props.modelValue, () => props.before, () => props.excludeId],
  recompute, { immediate: true });
// 只在停止输入后匹配，分区、屏蔽和账号变化则在本轮视图更新前处理。
watch(() => props.images?.map(x => [x.requestKey, x.prompt, x.negative, x.characterPrompts]), () => {
  clearTimeout(timer);
  timer = setTimeout(recompute, 250);
}, { deep: true });
watch([hits, () => props.disabled], () => {
  const choice = props.choice;
  if (props.disabled || !hits.value.length || !active.value) return;
  choice.suggested = hits.value.map(item => item.id);
  if (!choice.shown) {
    choice.shown = true;
    api.trackReturnFeedback('shown');
  }
}, { immediate: true, flush: 'post' });

function apply(ids, no = false) {
  if (props.disabled) return;
  if (props.choice) markReturnChoice(props.choice, ids, candidates.value, no);
  else emit('update:modelValue', ids);
}
function close() { isOpen.value = false; dialog.value?.close(); }
async function open() {
  if (props.disabled) return;
  recompute();
  draft.value = selected.value.slice();
  query.value = '';
  count.value = 20;
  isOpen.value = true;
  await nextTick();
  if (isOpen.value) dialog.value?.showModal();
}
function toggle(item) {
  const next = toggleSource(draft.value, item);
  if (next.length <= RETURN_LIMIT) draft.value = next;
}
function choose() {
  if (hits.value.length > 1) return open();
  if (hits.value.length) apply([hits.value[0].id]);
}
function save() {
  // 可见性刚变化时，保留原来选过的 ID，但不添加任何失效的新选择。
  const ids = draft.value.filter(id => selected.value.includes(id) || candidates.value.some(x => x.id === id && !x.linkedIds));
  if (ids.length !== selected.value.length || ids.some((id, i) => id !== selected.value[i])) apply(ids);
  close();
}
watch([active, () => props.disabled, () => props.nsfw], close);
onBeforeUnmount(() => { clearTimeout(timer); close(); });
</script>

<template>
  <div class="return-sources">
    <div v-if="hits.length && !disabled" class="return-question" role="group" :aria-label="uiText('返图询问')">
      <button type="button" class="return-suggestion ui-press" :aria-label="uiText('查看参考作品')" @click="open">
        <img v-if="!hits[0].nsfw && hits[0].img" :src="hits[0].img" alt="">
        <span v-else-if="hits[0].nsfw" class="return-veil">NSFW</span>
        <span class="return-caption">
          <b>{{ uiText('创作时参考了') }}{{ hits.length > 1 ? uiText('其中的作品') : uiText('这篇作品') }}{{ uiText('吗？') }}</b>
          <small v-if="hits.length > 1">{{ uiText('有') }} {{ hits.length }} {{ uiText('篇相关作品，可自行选择') }}</small>
          <small v-else>《{{ hits[0].title }}》 · {{ hits[0].author }}</small>
        </span>
      </button>
      <div class="return-buttons">
        <button type="button" class="panel-action is-sm is-primary ui-press" data-return-yes @click="choose">{{ uiText('添加为返图') }}</button>
        <button type="button" class="panel-action is-sm ui-press" data-return-no @click="apply([], true)">{{ uiText('没有参考') }}</button>
      </div>
    </div>
    <small v-if="exact && !disabled" class="return-exact">{{ uiText('已找到同串作品。提示词相同会平级展示，不会自动标注来源。') }}</small>
    <div class="return-selection">
      <span v-for="(item, i) in linked" :key="item.id" class="return-chip">
        <span>{{ uiText('返图自《') }}{{ item.title }}》</span>
        <button type="button" :disabled="disabled" class="ui-press" :aria-label="(uiText('移除参考来源') + ' ') + (i + 1)"
          @click="apply(toggleSource(selected, item))">×</button>
      </span>
      <button type="button" class="return-add ui-press" data-return-open :disabled="disabled" @click="open">
        {{ linked.length ? uiText('管理参考来源') : uiText('＋ 添加参考来源') }}
      </button>
      <small v-if="!linked.length">{{ uiText('选填') }}</small>
    </div>
    <dialog ref="dialog" class="return-dialog" :aria-label="uiText('选择参考作品')" aria-modal="true" @keydown.stop @click.self="close" @close="isOpen = false">
      <div class="return-dialog-content">
        <div class="return-bar"><b>{{ uiText('参考作品') }}</b><button type="button" :aria-label="uiText('关闭来源选择')" class="return-close ui-press" @click="close">×</button></div>
        <input type="search" v-model="query" autocomplete="off" :aria-label="uiText('搜索参考作品')" :placeholder="uiText('搜索作品标题或作者')"
          @input="count = 20" @keydown.enter.prevent>
        <small>{{ uiText('可多选，只勾选实际参考的作品。同串不需要指定来源。') }}</small>
        <div v-if="isOpen" class="return-results sleek-scroll">
          <button type="button" v-for="item in results.slice(0, count)" :key="item.id" :aria-pressed="sourceSelected(draft, item)"
            :disabled="!sourceSelected(draft, item) && draft.length + (item.linkedIds?.length || 1) > RETURN_LIMIT"
            class="return-option ui-press" @click="toggle(item)">
            <img v-if="!item.nsfw && item.img" :src="item.img" alt="" loading="lazy">
            <span v-else-if="item.nsfw" class="return-veil">NSFW</span>
            <span class="return-caption"><b>{{ item.title }}</b>
              <small>{{ item.author }}{{ item.full ? (' ' + uiText('· 同串作品')) : item.hit ? (' ' + uiText('· 可能相关')) : '' }}</small>
            </span>
            <span class="return-tick" aria-hidden="true">✓</span>
          </button>
          <button v-if="count < results.length" type="button" class="return-add ui-press" @click="count += 20">{{ uiText('显示更多') }}</button>
          <small v-else-if="!results.length">{{ entries ? uiText('没有可选的作品') : uiText('正在读取作品…') }}
            <button v-if="!entries?.length && entries" type="button" class="return-add" @click="refresh">{{ uiText('重试') }}</button>
          </small>
        </div>
        <div class="return-bar"><small>{{ draft.length }} / {{ RETURN_LIMIT }}</small>
          <div class="return-buttons">
            <button type="button" class="panel-action is-sm ui-press" @click="close">{{ uiText('取消') }}</button>
            <button type="button" class="panel-action is-sm is-primary ui-press" data-return-save
              :disabled="disabled || draft.length > RETURN_LIMIT" @click="save">{{ uiText('完成') }}</button>
          </div>
        </div>
      </div>
    </dialog>
  </div>
</template>

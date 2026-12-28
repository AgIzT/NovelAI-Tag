<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, ref } from 'vue';
import Segment from './Segment.vue';
import Duplicates from './Duplicates.vue';

const { uiText } = panelLanguage('relay');
const props = defineProps({
  positive: Object, negative: Object, dedupe: Boolean,
  formats: Object, joins: Object, format: String, join: String,
  historyCount: Number, historyOpen: Boolean, commands: Object,
});
const expanded = ref(false);
const merged = computed(() => [...props.positive.merged, ...props.negative.merged]);
const fields = computed(() => [
  { key: 'Positive', label: uiText('正向'), rows: 3, result: props.positive },
  { key: 'Negative', label: uiText('负面'), rows: 2, result: props.negative },
]);
</script>

<template>
  <div class="tag-relay-output-actions">
    <button id="relayCopyAll" class="ui-press tag-relay-secondary" type="button"
      :disabled="!positive.text && !negative.text" :class="{ 'is-redundant': positive.text && !negative.text }"
      @click="commands.copy('both', $event.currentTarget)">{{ uiText('复制全部提示词') }}</button>
    <button id="relayCopyNegative" class="ui-press tag-relay-secondary" type="button"
      :disabled="!negative.text" :class="{ 'is-redundant': !negative.text }"
      @click="commands.copy('negative', $event.currentTarget)">{{ uiText('只复制负面') }}</button>
    <span class="tag-relay-output-gap"></span>
    <button id="relayOutputToggle" class="ui-press tag-relay-output-summary is-meta" type="button"
      :aria-expanded="expanded" aria-controls="relayOutputBoxes" @click="expanded = !expanded">
      <span id="relayOutputSummary">{{ formats[format] }} · {{ joins[join] }}</span>
      <svg class="relay-disclosure-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <button id="relayHistoryToggle" class="ui-press tag-relay-history-toggle is-meta" type="button"
      :aria-expanded="historyOpen" aria-controls="relayCopyHistory" @click="commands.history">{{ uiText('成品记录') }}<span
      id="relayHistoryStatus" class="tag-relay-history-count">{{ historyCount || '' }}</span></button>
  </div>
  <p id="relayOutputNote" class="tag-relay-output-note" :hidden="!merged.length">
    <Duplicates v-if="merged.length" :records="merged" :explain="commands.explain"/>
  </p>
  <div id="relayOutputBoxes" class="tag-relay-output-boxes" :hidden="!expanded">
    <label v-if="expanded" class="relay-dedupe-option"><input id="relayDedupe" type="checkbox"
      :checked="dedupe" @change="commands.dedupe($event.target.checked)">{{ uiText('合并输出中完全相同的 tag') }}</label>
    <div v-if="expanded" class="tag-relay-output-option">
      <div class="tag-relay-output-option-group">
        <span>{{ uiText('格式') }}</span>
        <Segment id="relayFormatControl" kind="format" :label="uiText('输出格式')" :options="formats" :selected="format"
          @select="commands.format"/>
      </div>
      <div class="tag-relay-output-option-group">
        <span>{{ uiText('连接') }}</span>
        <Segment id="relayJoinControl" kind="join" :label="uiText('连接方式')" :options="joins" :selected="join"
          @select="commands.join"/>
      </div>
    </div>
    <div v-for="field in fields" :key="field.key" class="tag-relay-output-box">
      <span v-if="expanded">
        <label :for="'relay' + field.key + 'Output'"><b>{{ field.label }}</b></label>
        <small :id="'relay' + field.key + 'Meta'">{{ field.result.count }} {{ uiText('段 ·') }} {{ field.result.text.length }} {{ uiText('字符') }}<Duplicates
          v-if="field.result.merged.length" :records="field.result.merged" prefix :explain="commands.explain"/></small>
      </span>
      <textarea :id="'relay' + field.key + 'Output'" :rows="field.rows" readonly
        :placeholder="field.label + uiText('输出会显示在这里')" :value="field.result.text"></textarea>
    </div>
  </div>
</template>

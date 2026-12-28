<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, ref } from 'vue';

const { uiText } = panelLanguage('relay');
const props = defineProps({
  chips: Array, total: Number, fav: Boolean, count: String, hits: String,
  finding: Boolean, empty: String, status: String, commands: Object,
});
const lookupLabel = computed(() => props.finding ? uiText('退出查找') : uiText('查找收藏标题'));
const tabs = ref(null);
function move(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? false : event.key === 'End' ? true : !props.fav;
  props.commands.select(next ? 'favorites' : 'inbox');
  tabs.value.querySelector('[aria-selected="true"]').focus();
}

let composing = false;
function search(event) {
  if (!composing && !event.isComposing && props.finding) props.commands.search(event.target.value);
}
function finishComposition(event) {
  composing = false;
  search(event);
}
function cancelSearch(event) {
  event.stopPropagation();
  if (event.defaultPrevented || event.isComposing || composing || event.keyCode === 229) return;
  event.preventDefault();
  props.commands.find(false);
}
function activate(event, chip, negativeOnly = false) {
  if (chip.locked) return;
  props.commands.add(chip.key, event.currentTarget, negativeOnly);
}
</script>

<template>
  <div class="tag-relay-zone-head">
    <span class="tag-relay-band">{{ uiText('素材') }}</span>
    <div ref="tabs" class="tag-relay-source-tabs" role="tablist" :aria-label="uiText('素材来源')"
      aria-orientation="horizontal" :hidden="finding" @keydown="move">
      <span class="tag-relay-source-slider" aria-hidden="true"></span>
      <button class="ui-press" id="relaySourceTabInbox" type="button" role="tab" data-relay-source="inbox"
        :data-source-label="uiText('最近复制')" :aria-selected="!fav" aria-controls="relaySourcePanel" :tabindex="fav ? -1 : 0"
        @click="commands.select('inbox')">{{ uiText('最近复制') }}<span id="relayInboxCount" class="tag-relay-source-count">{{ count }}</span></button>
      <button class="ui-press" id="relaySourceTabFavorites" type="button" role="tab" data-relay-source="favorites"
        :data-source-label="uiText('收藏')" :aria-selected="fav" aria-controls="relaySourcePanel" :tabindex="fav ? 0 : -1"
        @click="commands.select('favorites')">{{ uiText('收藏') }}</button>
    </div>
    <div class="relay-favorite-find" id="relayFavoriteFind" role="search" :aria-label="uiText('收藏素材')" :hidden="!finding">
      <input id="relayFavoriteQuery" type="search" :placeholder="uiText('查找收藏标题')" :aria-label="uiText('查找收藏标题')"
        aria-controls="relaySourceList" autocomplete="off" maxlength="120" @input="search"
        @compositionstart="composing = true" @compositionend="finishComposition" @blur="composing = false" @keydown.esc="cancelSearch">
      <span id="relayFavoriteHits" role="status" aria-live="polite">{{ hits }}</span>
    </div>
    <button id="relayFavoriteFindBtn" class="ui-press tag-relay-plan-more" type="button" :aria-label="lookupLabel"
      :title="lookupLabel" :aria-expanded="finding" aria-controls="relayFavoriteFind" :hidden="!fav"
      @click="commands.find(!finding)">
      <svg class="ai-ico" viewBox="0 0 24 24" aria-hidden="true" :hidden="finding || undefined"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m19.8 19.8-4.1-4.1"/></svg>
      <span :hidden="!finding">{{ uiText('返回') }}</span>
    </button>
    <div class="tag-relay-source-menu-wrap" :hidden="fav">
      <button id="relaySourceMenuBtn" class="ui-press tag-relay-plan-more" type="button" aria-haspopup="menu" aria-expanded="false" :aria-label="uiText('素材操作')">⋯</button>
      <div id="relaySourceMenu" class="tag-relay-plan-menu" role="menu" hidden>
        <button class="ui-press" id="tagRelayClear" type="button" role="menuitem" :disabled="fav || !count"
          @click="commands.clear">{{ uiText('清空最近复制') }}</button>
      </div>
    </div>
    <button id="relayShelfToggle" class="ui-press icon-btn relay-shelf-toggle" type="button" aria-expanded="false" aria-controls="relaySourcePanel"
      :aria-label="uiText('展开素材')" :title="uiText('展开素材')" hidden @click="commands.toggle"><svg class="relay-disclosure-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg></button>
  </div>
  <p id="relaySourceStatus" class="tag-relay-source-status" role="status" aria-live="polite">{{ status }}</p>
  <div id="relaySourcePanel" class="tag-relay-source-panel" role="tabpanel" :aria-label="fav ? uiText('收藏') : uiText('最近复制')" @scroll.passive="commands.more">
    <div id="relaySourceList" class="tag-relay-source-list" :hidden="!chips.length" :data-total="total"
      @scroll.passive="commands.more" @focusin="commands.more">
      <div v-for="chip in chips" :key="chip.key" v-memo="[chip]" class="tag-relay-chip" :data-relay-motion-key="chip.key"
        :class="{ 'is-locked': chip.locked, 'is-in-plan': chip.inPlan }">
        <!-- Chrome 的原生按钮会吞掉起拖。只有主体是拖拽把手，负面和移除保留真按钮。 -->
        <div class="tag-relay-chip-main" :class="{ 'ui-press': !chip.locked }" :draggable="!chip.locked"
          :role="chip.locked ? undefined : 'button'" :tabindex="chip.locked ? undefined : 0" :title="chip.hint"
          @click="activate($event, chip)" @keydown.enter.space.prevent="activate($event, chip)"
          @dragstart="commands.drag(chip.key, $event)" @dragend="commands.dragEnd">
          <span class="tag-relay-chip-dot" :class="{ 'is-blank': !chip.image }"
            :style="chip.image ? { backgroundImage: 'url(&quot;' + chip.image + '&quot;)' } : undefined"></span>
          <span class="tag-relay-chip-name">{{ chip.title }}</span>
        </div>
        <span v-if="chip.inPlan" class="tag-relay-chip-in" aria-hidden="true">✓</span>
        <button v-if="chip.negative" type="button" class="tag-relay-chip-negative ui-press" :title="uiText('只把这条的负面提示词加入方案')"
          :aria-label="uiText('只把') + chip.title + uiText('的负面提示词加入方案')" @click="activate($event, chip, true)">{{ uiText('负') }}</button>
        <button v-if="!fav" type="button" class="tag-relay-chip-x ui-press"
          :aria-label="uiText('从最近复制移除') + chip.title" @click="commands.remove(chip.key)">×</button>
      </div>
    </div>
    <p id="relaySourceEmpty" class="tag-relay-zone-empty" :hidden="!empty">{{ empty }}</p>
  </div>
</template>

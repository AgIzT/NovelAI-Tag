<script setup>
import { computed, watchEffect } from 'vue';
import { S } from '../state.js';
import { actions, currentView, syncSelection } from '../pages/feedback.js';
import FeedbackList from './FeedbackList.vue';
import FeedbackDetail from './FeedbackDetail.vue';

watchEffect(syncSelection);
const view = computed(currentView);
const draft = computed(() => S.fbDraft);
</script>

<template>
  <div class="toolbar">
    <div class="tabs">
      <button v-for="(label, key) in view.tabs" :key="key" class="tab"
              :class="{ on: key === view.tab }" :aria-pressed="key === view.tab"
              :data-fbtab="key" @click="actions.changeTab(key)">
        {{ label }}<b>{{ view.counts[key] }}</b>
      </button>
    </div>
  </div>
  <div class="inbox">
    <FeedbackList :key="view.tab" :view="view" @select="actions.select"
                  @more="actions.more" @reload="actions.reload" />
    <FeedbackDetail v-if="view.item && draft" :key="view.item.id" :item="view.item" :progress="view.progress"
                    :directory="view.directory" :link="view.link" :saving="view.saving"
                    v-model:reply="draft.reply" v-model:visible="draft.public" v-model:stage="draft.progress"
                    @save="actions.save" @copy="actions.copy" @remove="actions.remove" />
    <section v-else class="card empty">{{ view.rows.length ? '选择一条反馈。' : '' }}</section>
  </div>
</template>

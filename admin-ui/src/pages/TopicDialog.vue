<script setup>
import { computed, ref, watch } from 'vue';
import { D } from '../state.js';
import { loadTopic, saveTopic } from './plaza.js';
import Modal from '../shared/Modal.vue';

const emit = defineEmits(['close']);
const p = computed(() => D.plaza);
const draft = ref({ title: '', tag: '' });
const clearing = ref(false);
const dirty = ref(false);
const invalid = ref(false);
watch(() => p.value.topic, topic => {
  if (topic && !dirty.value && !clearing.value) draft.value = { title: topic.title || '', tag: topic.tag || '', revision: topic.revision };
}, { immediate: true });
function submit() {
  if (p.value.topic?.title && !draft.value.title.trim() && !draft.value.tag.trim()) clearing.value = true;
  else if (!draft.value.title.trim() || !draft.value.tag.trim().replace(/^#+/, '')) invalid.value = true;
  else if (saveTopic(draft.value)) emit('close');
}
function clear() {
  if (saveTopic({ title: '', tag: '', revision: draft.value.revision })) emit('close');
}
</script>

<template>
  <Modal title="征集话题" class="topic-dialog" @close="emit('close')">
    <div v-if="p.topicError" class="dlg-body" role="alert">
      话题没有读出来，{{ p.topicError }} <button class="btn ui-press" @click="loadTopic">重新读取</button>
    </div>
    <div v-else-if="!p.topic" class="dlg-body" role="status">正在读取…</div>
    <form v-else class="dlg-body stack" id="topicForm" data-form="topic" @submit.prevent="submit" @input="dirty = true; invalid = false">
      <div v-if="p.topic.title">本期征集「{{ p.topic.title }}」 · 已有 {{ p.tagged }} 篇投稿带 #{{ p.topic.tag }}</div>
      <div v-else class="muted">保存后，社区绘集将显示本期征集话题。</div>
      <label class="field">广场横幅标题<input class="input" name="title" maxlength="80" v-model="draft.title" placeholder="雨夜光影"></label>
      <label class="field">投稿标签<input class="input" name="tag" maxlength="30" v-model="draft.tag" placeholder="雨夜光影"></label>
      <div v-if="invalid" role="alert" class="pick-error">请同时填写横幅标题和投稿标签。</div>
    </form>
    <template #footer>
      <button v-if="p.topic?.title" class="btn danger ui-press" data-act="topic-clear" @click="clearing = true">关闭本期征集</button>
      <span class="grow"></span>
      <button class="btn ui-press" @click="emit('close')">取消</button>
      <button class="btn primary ui-press" type="submit" form="topicForm" :disabled="!p.topic || !!p.topicError">保存</button>
    </template>
  </Modal>
  <Modal v-if="clearing" title="关闭本期征集" @close="clearing = false">
    <div class="dlg-body">关闭「{{ p.topic.title }}」后，社区绘集将移除征集横幅，投稿和标签会保留。</div>
    <template #footer>
      <button class="btn ui-press" autofocus @click="clearing = false">取消</button>
      <button class="btn danger ui-press" @click="clear">确认关闭</button>
    </template>
  </Modal>
</template>

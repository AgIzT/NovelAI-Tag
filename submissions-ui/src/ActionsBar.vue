<script setup>
import { panelLanguage } from './panel-language.js';
import { computed, inject } from 'vue';
import Action from './Action.vue';

const { uiText } = panelLanguage('mine');
const props = defineProps({ item: { type: Object, required: true } });
const { p, assessment } = inject('submissions');
const warning = computed(() => {
  if (p.confirm === 'dismiss') return ['msbDismissWarn', uiText('从列表移除后无法恢复。'), uiText('确认移除')];
  if (p.confirm === 'discard') return ['msbDiscardWarn', uiText('放弃后将清除本次修改，广场上的原版不变。'), uiText('确认放弃')];
  const text = props.item.status === 'approved' ? uiText('撤回后从广场移除，恢复需重新审核。')
    : props.item.status === 'pending' ? uiText('撤回后停止审核，恢复需重新审核。') : uiText('撤回后无法恢复。');
  return ['msbWithdrawWarn', text, uiText('确认撤回')];
});
</script>

<template>
  <div v-if="p.editor" class="msb-drawer-foot">
    <small class="msb-foot-note" data-edit-note :class="{ 'is-review': assessment?.note.review }">{{ assessment?.note.text }}</small>
    <div class="msb-foot-actions" data-drawer-edit-actions>
      <Action :item="item" action="cancel">{{ uiText('取消') }}</Action>
      <Action v-if="assessment" :item="item" action="save" class="is-primary owner-edit-save" :disabled="!assessment.valid">{{ uiText('保存修改') }}</Action>
    </div>
  </div>
  <div v-else-if="p.confirm" class="msb-drawer-foot">
    <small :id="warning[0]" class="msb-foot-note is-danger">{{ warning[1] }}</small>
    <div class="msb-foot-actions">
      <Action :item="item" action="cancel">{{ uiText('取消') }}</Action>
      <Action :item="item" :action="'confirm-' + p.confirm" class="is-danger" :aria-describedby="warning[0]">{{ warning[2] }}</Action>
    </div>
  </div>
  <div v-else-if="!item.known" class="msb-drawer-foot">
    <small class="msb-foot-note" role="status">{{ p.refreshing ? uiText('正在查询投稿状态…') : uiText('暂时无法获取投稿状态') }}</small>
    <Action :item="item" action="refresh" :disabled="p.refreshing">{{ uiText('重新查询') }}</Action>
  </div>
  <div v-else-if="item.canManage" class="msb-drawer-foot">
    <div class="msb-foot-actions">
      <Action :item="item" action="withdraw" class="is-danger-ghost" :aria-label="uiText('撤回《') + item.title + '》'">{{ uiText('撤回投稿') }}</Action>
    </div>
    <div class="msb-foot-actions">
      <Action v-if="item.status === 'approved' && item.mine?.amendment" :item="item" action="discard">{{ uiText('放弃修改') }}</Action>
      <Action v-if="item.canEdit" :item="item" action="edit" class="is-primary"
        :aria-label="item.editLabel + '《' + item.title + '》'">{{ item.editLabel }}</Action>
    </div>
  </div>
  <div v-else-if="item.status === 'withdrawn'" class="msb-drawer-foot">
    <div class="msb-foot-actions">
      <Action :item="item" action="dismiss" class="is-danger-ghost" :aria-label="uiText('移除《') + item.title + '》'">{{ uiText('移除') }}</Action>
    </div>
    <div v-if="item.mine?.restorable" class="msb-foot-actions">
      <Action :item="item" action="restore" class="is-primary" :aria-label="uiText('恢复《') + item.title + '》'">{{ uiText('恢复投稿') }}</Action>
    </div>
  </div>
</template>

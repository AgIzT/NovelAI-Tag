<script setup>
import { computed } from 'vue';
import { uidForm, input, check, confirmChange, close } from './uid-dialog.js';
import Modal from '../shared/Modal.vue';

const ready = computed(() => ['free', 'used'].includes(uidForm.status?.state));
const chip = computed(() => ({ free: ['没人用过', 'green'], used: ['以前有人用过，现在空着', 'amber'], taken: ['已有人在用', 'red'],
  same: ['就是现在的号', ''], out: ['不能用', 'red'] })[uidForm.status?.state]);
const detail = computed(() => {
  const { state, holder, last } = uidForm.status || {};
  if (state === 'taken') return `${holder.name} · ${holder.emailMasked}`;
  if (state === 'out') return `填 1 到 ${last} 之间的号，更大的留给新注册`;
  return '';
});
</script>

<template>
  <Modal v-if="uidForm.active" id="uidDialog" :title="'改 UID · ' + uidForm.account.name" :busy="uidForm.busy" @close="close">
    <form id="uidChange" class="dlg-body" @submit.prevent="ready ? confirmChange() : check()">
      <label for="uidTo">新的 UID</label>
      <input class="input" id="uidTo" v-model="uidForm.to" inputmode="numeric" maxlength="8" autocomplete="off" autofocus
             aria-describedby="uidState" :disabled="uidForm.busy" style="margin:6px 0 10px" @input="input">
      <div id="uidState" class="uid-state" role="status">
        <span v-if="uidForm.checking" class="muted">正在查…</span>
        <template v-else-if="chip"><span class="chip" :class="chip[1]">{{ chip[0] }}</span><span v-if="detail" class="muted">{{ detail }}</span></template>
      </div>
      <div v-if="ready" class="confirm-sum">
        <div>UID <b>{{ uidForm.account.uid }}</b> 改为 <b>{{ uidForm.status.to }}</b></div>
        <div v-if="!uidForm.account.named">绘集署名改为「用户 #{{ uidForm.status.to }}」</div>
        <div class="muted">原来的 {{ uidForm.account.uid }} 停用</div>
      </div>
      <p v-if="uidForm.error" role="alert">{{ uidForm.error }}</p>
    </form>
    <template #footer>
      <button class="btn" :disabled="uidForm.busy" @click="close">取消</button>
      <button class="btn primary" type="submit" form="uidChange" data-act="uid-confirm" :disabled="!ready || uidForm.busy">
        {{ uidForm.busy ? '正在改…' : uidForm.status?.state === 'used' ? '仍然改为 ' + uidForm.status.to : ready ? '改为 ' + uidForm.status.to : '改 UID' }}
      </button>
    </template>
  </Modal>
</template>

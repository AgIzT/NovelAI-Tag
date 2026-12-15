<script setup>
import { computed } from 'vue';
import { VIA } from '../state.js';
import { when } from '../ui.js';
import { bus } from '../bus.js';
import { open } from '../pages/link-dialog.js';

const props = defineProps({ item: Object });
const owner = computed(() => props.item.owner);
</script>

<template>
  <div class="owner-row">
    <template v-if="!owner">
      <div><b>未关联账号</b><small>{{ item.hasOwnerToken ? '作者可在「我的投稿」里自己认领' : '旧稿没有凭据，只能在后台关联' }}</small></div>
      <button class="btn sm" data-act="link-sub" :data-id="item.id" @click="open('sub', item.id)">关联到账号</button>
    </template>
    <template v-else>
      <div><b class="mono">UID {{ owner.uid ?? '?' }}</b> <b v-if="owner.named">{{ owner.name }}</b> <span class="muted">{{ owner.emailMasked }}</span>
        <small>{{ VIA[owner.via] || owner.via }}{{ owner.linkedAt ? ' · ' + when(owner.linkedAt) : '' }}{{ owner.deleting ? ' · 账号注销中' : '' }}</small>
      </div>
      <button class="btn sm ghost" data-act="open-account" :data-uid="owner.uid" @click="bus.openAccount(owner.uid)">查看账号</button>
    </template>
  </div>
</template>

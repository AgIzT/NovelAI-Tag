<script setup>
import { computed, inject } from 'vue';

const { p, bindSubmitted, another } = inject('composer');
const canBind = computed(() => p.account.available && p.unlinked.length > 0);
</script>

<template>
  <section id="subSuccess" class="submit-success" aria-live="polite" :hidden="!p.success">
    <span aria-hidden="true">✓</span>
    <p id="subSuccessNote" :hidden="!p.successNote">{{ p.successNote }}</p>
    <p id="subTodayNote" :hidden="!p.reminder">{{ p.reminder }}</p>
    <p id="subClaimNote" :hidden="!canBind">加入账号后可跨设备管理，公开页面改用账号署名。</p>
    <div>
      <button type="button" class="panel-action is-primary" data-my-submissions-open>查看我的投稿</button>
      <button type="button" class="panel-action" data-bind-submission :hidden="!canBind" :disabled="p.binding" @click="bindSubmitted">
        {{ p.account.user ? '将本次投稿加入账号' : p.unlinked.length > 1 ? '登录并绑定本次投稿' : '登录并绑定此投稿' }}
      </button>
      <button type="button" class="panel-action" data-submit-another @click="another">再投一条</button>
    </div>
  </section>
</template>

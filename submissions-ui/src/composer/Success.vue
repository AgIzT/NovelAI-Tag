<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject } from 'vue';

const { uiText } = panelLanguage('compose');
const { p, bindSubmitted, another } = inject('composer');
const canBind = computed(() => p.account.available && p.unlinked.length > 0);
</script>

<template>
  <section id="subSuccess" class="submit-success" aria-live="polite" :hidden="!p.success">
    <span aria-hidden="true">✓</span>
    <p id="subSuccessNote" :hidden="!p.successNote">{{ p.successNote }}</p>
    <p id="subTodayNote" :hidden="!p.reminder">{{ p.reminder }}</p>
    <p id="subClaimNote" :hidden="!canBind">{{ uiText('加入账号后可跨设备管理，公开页面改用账号署名。') }}</p>
    <div>
      <button type="button" class="panel-action is-primary" data-my-submissions-open>{{ uiText('查看我的投稿') }}</button>
      <button type="button" class="panel-action" data-bind-submission :hidden="!canBind" :disabled="p.binding" @click="bindSubmitted">
        {{ p.account.user ? uiText('将本次投稿加入账号') : p.unlinked.length > 1 ? uiText('登录并绑定本次投稿') : uiText('登录并绑定此投稿') }}
      </button>
      <button type="button" class="panel-action" data-submit-another @click="another">{{ uiText('再投一条') }}</button>
    </div>
  </section>
</template>

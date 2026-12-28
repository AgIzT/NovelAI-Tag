<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject } from 'vue';
import Avatar from '../Avatar.vue';
import { editProfileForSubmissions } from '@site/app/account-slots.js';
import { effectiveDisplayName } from '@site/app/account-profile.js';
import { byline } from './draft.js';

const { uiText } = panelLanguage('compose');
const { p, login } = inject('composer');
const author = computed(() => byline(p, effectiveDisplayName));
</script>

<template>
  <div class="compose-identity">
    <div class="compose-byline compose-byline-card" id="subByline">
      <div class="compose-byline-lead">
        <span id="subBylineAvatar" aria-hidden="true"><Avatar :user="author.avatar" /></span>
        <div class="compose-byline-copy">
          <b id="subBylineName">{{ author.name }}</b>
          <small id="subBylineNote">{{ author.note }}</small>
        </div>
      </div>
      <div class="compose-byline-tools">
        <label class="compose-check" id="subAnonymousWrap" :hidden="!author.signedIn">
          <input type="checkbox" id="subAnonymous" v-model="p.anonymous" :disabled="p.sealed">{{ uiText('本次匿名') }}
        </label>
        <button type="button" class="panel-action is-sm" data-submit-edit-profile :hidden="!author.signedIn" :disabled="p.sealed"
          @click="editProfileForSubmissions()">{{ uiText('编辑资料') }}</button>
      </div>
    </div>
    <div id="subAccount" class="compose-account-strip" :hidden="!author.login">
      <span>{{ uiText('管理凭据仅存本机，登录后可跨设备管理。') }}</span>
      <button type="button" class="panel-action is-sm" data-submit-login :disabled="p.busy" @click="login">{{ uiText('登录以署名投稿') }}</button>
    </div>
  </div>
</template>

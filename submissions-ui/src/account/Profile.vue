<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, ref } from 'vue';
import { updateAccountProfile } from '@site/app/account-client.js';
import { PROFILE_LIMITS, avatarEquals, defaultDisplayName, validateAuthorUrl, validateDisplayName } from '@site/app/account-profile.js';
import { toast } from '@site/app/feedback.js';
import ActionButton from './ActionButton.vue';
import AvatarPicker from './AvatarPicker.vue';
import ProfilePreview from './ProfilePreview.vue';
import { useAccount } from './context.js';
import { useAvatar } from './avatar.js';

const { uiText } = panelLanguage('account');
const { account, back } = defineProps({ account: Object, back: Function });
const host = useAccount();
const { model } = host;
// 保留进入时的版本号。其他设备刷新资料时，本页未保存的输入不能被自动覆盖。
const initial = model.value.profile;
const name = ref(initial.displayName || ''), url = ref(initial.authorUrl || '');
const fallback = defaultDisplayName(initial.uid);
const canImport = initial.profileRevision === 0 && initial.profileSource === 'local';
const editor = useAvatar(initial.avatar || null, () => host.current() && account.current());
const saving = ref(false);
const nameBox = ref(null), urlBox = ref(null);
const nameCheck = computed(() => validateDisplayName(name.value));
const urlCheck = computed(() => validateAuthorUrl(url.value));
const preview = computed(() => ({
  ...initial, displayName: nameCheck.value.ok ? nameCheck.value.value : initial.displayName,
  avatar: editor.avatar,
}));
const canSave = computed(() => nameCheck.value.ok && urlCheck.value.ok && !editor.reading && (
  canImport || nameCheck.value.value !== (initial.displayName || '') || urlCheck.value.value !== (initial.authorUrl || '')
  || !!editor.image || !avatarEquals(editor.avatar, initial.avatar || null)
));
const leave = back || host.close;
host.setEscape(leave);

async function save() {
  if (!canSave.value || saving.value || !account.current() || !host.current()) return;
  saving.value = true;
  editor.error = '';
  try {
    const result = await updateAccountProfile({
      displayName: nameCheck.value.value, authorUrl: urlCheck.value.value, avatar: editor.output(),
    }, {
      expectedUserId: account.id, stillCurrent: account.current, user: model.value.user, revision: initial.profileRevision,
    });
    if (!account.current()) return;
    host.updateUser(result.user);
    document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { profile: true } }));
    toast(result.savedTo === 'server' ? uiText('已保存账号资料') : uiText('已保存账号资料（暂存本机）'));
    if (host.current()) leave();
  } catch (failure) {
    if (!host.current() || !account.current(true)) return;
    editor.error = failure.message || uiText('资料未保存，重试一次');
    if (failure.code === 'PROFILE_CHANGED') host.refreshProfile();
  } finally { saving.value = false; }
}
</script>

<template>
  <header class="acct-modal-head">
    <div>
      <h2 id="accountProfileTitle">{{ uiText('账号资料与署名') }}</h2>
      <p>{{ uiText('显示在账号栏与非匿名共创投稿中，修改后已公开作品自动同步。') }}</p>
    </div>
    <button class="acct-modal-close ui-press" type="button" :aria-label="uiText('关闭')" data-leave @click="leave">×</button>
  </header>
  <div class="acct-modal-body">
    <ProfilePreview :profile="preview" :editor="editor" :uid="model.uid" />
    <section class="acct-section">
      <div class="acct-name-head">
        <label class="acct-field-label" for="accountDisplayNameInput">{{ uiText('显示名称') }}</label>
        <span class="acct-name-count" data-name-count :class="{ 'is-over': !nameCheck.ok }">{{ [...name.trim()].length }} / {{ PROFILE_LIMITS.maxNameLength }}</span>
      </div>
      <div class="acct-inline">
        <input id="accountDisplayNameInput" ref="nameBox" v-model="name" class="panel-input" type="text" :readonly="saving"
          :maxlength="PROFILE_LIMITS.maxNameLength" autocomplete="nickname" :placeholder="fallback ? (uiText('留空则默认显示') + ' ') + fallback : uiText('填写显示名称')" />
        <button class="panel-action is-sm" type="button" data-clear-name :hidden="!name" :disabled="saving" @click="name = ''; nameBox.focus()">{{ uiText('清空') }}</button>
      </div>
      <p class="inline-error" role="alert" data-name-error :hidden="nameCheck.ok">{{ nameCheck.error }}</p>
    </section>
    <section class="acct-section">
      <div class="acct-name-head">
        <label class="acct-field-label" for="accountAuthorUrlInput">{{ uiText('创作者主页（可选）') }}</label>
        <span class="acct-name-count">{{ uiText('公开展示') }}</span>
      </div>
      <div class="acct-inline">
        <input id="accountAuthorUrlInput" ref="urlBox" v-model="url" class="panel-input" type="url" :readonly="saving"
          :maxlength="PROFILE_LIMITS.maxAuthorUrlLength" autocomplete="url" :placeholder="uiText('https://（显示在你的共创作品与主页头）')" />
        <button class="panel-action is-sm" type="button" data-clear-url :hidden="!url" :disabled="saving" @click="url = ''; urlBox.focus()">{{ uiText('清空') }}</button>
      </div>
      <p class="inline-error" role="alert" data-url-error :hidden="urlCheck.ok">{{ urlCheck.error }}</p>
    </section>
    <AvatarPicker :editor="editor" :profile="preview" :disabled="saving" />
  </div>
  <footer class="acct-modal-foot">
    <button class="panel-action is-sm" type="button" data-leave @click="leave">{{ back ? uiText('返回') : uiText('取消') }}</button>
    <ActionButton class="panel-action is-primary is-sm" data-save :disabled="!canSave" :busy="saving" @click="save">
      {{ saving ? uiText('保存中…') : canImport ? uiText('同步此设备资料') : uiText('保存资料') }}
    </ActionButton>
  </footer>
</template>

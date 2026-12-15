<script setup>
import { computed } from 'vue';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset } from '@site/app/account-profile.js';

const props = defineProps({ user: { type: Object, required: true } });
const initial = computed(() => avatarInitial(props.user.displayName, props.user.uid, props.user.emailMasked));
const preset = computed(() => findAvatarPreset(props.user.avatar?.preset) || AVATAR_PRESETS[0]);
</script>

<template>
  <span v-if="user.avatar?.kind === 'image' && user.avatar.src" class="acct-avatar is-image is-sm" aria-hidden="true">
    <img :src="user.avatar.src" alt="">
  </span>
  <span v-else-if="user.avatar?.kind === 'preset'" class="acct-avatar is-preset is-sm" aria-hidden="true"
    :style="{ '--av-bg': preset.bg, '--av-fg': preset.fg }">{{ initial }}</span>
  <span v-else-if="user.displayName" class="acct-avatar is-monogram is-sm" aria-hidden="true">{{ initial }}</span>
  <span v-else class="acct-avatar is-default is-sm" aria-hidden="true">
    <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>
  </span>
</template>

<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed } from 'vue';
import { displayIdentity, effectiveDisplayName } from '@site/app/account-profile.js';
import { ATLAS_ICONS } from '@site/app/icons.js';
import Avatar from '../Avatar.vue';
import AvatarCanvas from './AvatarCanvas.vue';

const { uiText } = panelLanguage('account');
const props = defineProps({ profile: Object, editor: Object, uid: String });
const identity = computed(() => displayIdentity(props.profile));
const samples = [
  { label: uiText('顶栏'), size: 'sm', wrap: 'acct-preview-topbar-chip' },
  { label: uiText('账号卡片'), size: 'md', wrap: '' },
  { label: uiText('共创署名'), size: 'xs', wrap: 'acct-preview-byline' },
];
</script>

<template>
  <section class="acct-preview-strip" :aria-label="uiText('多场景实时预览')">
    <div v-for="{ label, size, wrap } in samples" :key="size" class="acct-preview-cell" :class="{ 'is-topbar': size === 'sm' }">
      <span class="acct-preview-kicker">{{ label }}</span>
      <div class="acct-preview-sample" :class="{ 'acct-preview-card': size === 'md' }">
        <span :class="wrap" :style="wrap ? undefined : { display: 'contents' }">
          <span :data-preview-avatar="size">
            <span v-if="editor.image" class="acct-avatar is-image" :class="'is-' + size" aria-hidden="true">
              <AvatarCanvas class="acct-preview-canvas" :image="editor.image" :crop="editor.crop" />
            </span>
            <Avatar v-else :size="size" :user="profile"><span style="display:contents" v-html="ATLAS_ICONS.user"></span></Avatar>
          </span>
          <i v-if="size === 'sm'" class="sync-dot" aria-hidden="true"></i>
          <span v-else-if="size === 'md'" class="acct-preview-card-copy">
            <b data-preview-name>{{ identity.primary || uiText('未命名') }}</b>
            <small data-preview-sub>{{ [uid, identity.secondary].filter(Boolean).join(' · ') || uiText('邮箱账号') }}</small>
          </span>
          <b v-else data-preview-byline-name>{{ effectiveDisplayName(profile.displayName, profile.uid) || uiText('匿名投稿') }}</b>
        </span>
      </div>
    </div>
  </section>
</template>

<script setup>
defineProps({ avatar: Object });
</script>

<template>
  <span v-if="avatar.src" class="is-image" aria-hidden="true">
    <img :src="avatar.src" alt="" loading="lazy" decoding="async">
  </span>
  <span v-else-if="avatar.preset" class="is-preset" aria-hidden="true"
    :style="{ '--av-bg': avatar.preset.bg, '--av-fg': avatar.preset.fg }">{{ avatar.initial }}</span>
  <span v-else-if="avatar.isDefault" class="is-default" aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>
  </span>
  <span v-else aria-hidden="true">{{ avatar.initial }}</span>
</template>

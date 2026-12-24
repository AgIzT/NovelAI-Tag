<script setup>
defineProps({ busy: Boolean, disabled: Boolean });
</script>

<template>
  <button type="button" :disabled="busy || disabled" :aria-busy="busy || undefined" :class="{ 'is-waiting': busy }">
    <span v-if="busy" class="ui-loader" aria-hidden="true"></span>
    <span data-label><slot /></span>
  </button>
</template>

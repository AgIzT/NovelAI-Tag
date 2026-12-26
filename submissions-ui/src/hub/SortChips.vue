<script setup>
defineProps({ choices: Array, selected: String });
</script>

<template>
  <button v-for="[value, label] in choices" :key="value" type="button" class="hub-chip ui-press"
    data-hub-filter="sort" :data-value="value" :aria-pressed="selected === value">{{ label }}</button>
</template>

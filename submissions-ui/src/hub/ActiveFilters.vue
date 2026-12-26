<script setup>
defineProps({ labels: Array });
</script>

<template>
  {{ labels.join(' / ') }}<button type="button" class="hub-chip ui-press" data-hub-reset>清除筛选</button>
</template>

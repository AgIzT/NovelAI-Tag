<script setup>
defineProps({ message: String, actions: Array });
</script>

<template>
  <span>{{ message }}</span>
  <button v-for="action in actions" :key="action.label" type="button" @click="action.run">{{ action.label }}</button>
</template>

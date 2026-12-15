<script setup>
import { computed, ref, watch } from 'vue';
import { S } from '../state.js';
import { toast } from '../ui.js';
import { retry, drop, pendingSaves } from '../queue.js';

const saving = computed(pendingSaves);
const failed = computed(() => S.queue.filter(job => job.state === 'failed'));
const open = ref(false);
watch(failed, value => { if (!value.length) open.value = false; });
defineExpose({ close: () => { open.value = false; } });
function discard(id) {
  drop(id);
  toast('已放弃这项改动');
}
</script>

<template>
  <div class="savebox" id="saveBox">
    <button v-if="failed.length" class="save-pill failed" type="button" :aria-expanded="open" @click="open = !open">{{ failed.length }} 项未保存</button>
    <span v-else-if="saving" class="save-pill" role="status"><i class="spin"></i>保存中 {{ saving }}</span>
    <div v-if="open && failed.length" class="save-pop">
      <div v-for="job in failed" :key="job.id" class="save-row">
        <div><b>{{ job.label }}</b><small>{{ job.error }}</small></div>
        <button class="btn sm" @click="retry(job.id)">重试</button>
        <button class="btn sm ghost" @click="discard(job.id)">放弃</button>
      </div>
    </div>
  </div>
</template>

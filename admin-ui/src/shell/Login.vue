<script setup>
import { ref, watchPostEffect } from 'vue';

const props = defineProps({ phase: String, message: String });
const emit = defineEmits(['enter']);
const field = ref(null);
const password = ref('');
watchPostEffect(() => {
  if (props.phase === 'login') field.value?.focus();
});
function login() {
  const value = password.value.trim();
  password.value = '';
  emit('enter', value);
}
</script>

<template>
  <div class="gate" id="gate">
    <section class="card">
      <div class="brand"><span class="brand-mark">典</span><span><b>法典图鉴后台</b><small>共创广场 · 反馈 · 账号</small></span></div>
      <form v-if="phase === 'login'" @submit.prevent="login">
        <input class="input" ref="field" id="loginToken" type="password" v-model="password" autocomplete="current-password" placeholder="管理口令" aria-label="管理口令" required>
        <p v-if="message" class="error" role="alert">{{ message }}</p>
        <button class="btn primary" type="submit">进入后台</button>
      </form>
      <p v-else-if="phase === 'loading'" class="muted" role="status">正在进入后台…</p>
      <template v-else>
        <p role="alert">{{ message }}</p>
        <p style="margin-top:14px">
          <a v-if="phase === 'unavailable'" class="btn primary" href="/review.html">打开旧后台</a>
          <button v-else class="btn" type="button" @click="emit('enter')">重新加载</button>
        </p>
      </template>
    </section>
  </div>
</template>

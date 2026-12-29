<script setup>
import { ref, watchPostEffect } from 'vue';

const props = defineProps({ phase: String, message: String });
const emit = defineEmits(['enter','retry-logout']);
const field = ref(null);
const password = ref('');
const remember = ref(false);
watchPostEffect(() => {
  if (props.phase === 'login') field.value?.focus();
});
function login() {
  const value = password.value.trim();
  password.value = '';
  emit('enter', value, remember.value);
}
</script>

<template>
  <div v-if="phase==='loading'||phase==='leaving'" class="gate" role="status">{{ phase==='leaving'?'正在退出…':'正在打开管理后台…' }}</div>
  <div v-else class="gate" id="gate">
    <section class="card">
      <div class="brand"><img :src="'/assets/favicon.svg'" alt="" width="44" height="44"><span><b>法典图鉴</b><small>管理后台</small></span></div>
      <form v-if="phase === 'login'" @submit.prevent="login">
        <label class="field" for="loginToken">管理口令</label>
        <input class="input" ref="field" id="loginToken" type="password" v-model="password" autocomplete="current-password" placeholder="请输入管理口令" aria-label="管理口令" required>
        <label class="check remember-device" for="rememberAdmin">
          <input id="rememberAdmin" type="checkbox" v-model="remember" aria-describedby="rememberHint">
          记住这台设备 30 天
        </label>
        <p class="muted" id="rememberHint">{{ remember ? '仅在私人设备上使用。退出后将取消记住。' : '本次登录最多保留 12 小时，关闭浏览器后需重新登录。' }}</p>
        <p v-if="message" class="error" role="alert">{{ message }}</p>
        <button class="btn primary ui-press" type="submit">进入后台</button>

      </form>
      <template v-else-if="phase === 'logout-error'">
        <p class="error" role="alert">{{ message }}</p>
        <button class="btn primary" type="button" @click="emit('retry-logout')">重试退出</button>
      </template>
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

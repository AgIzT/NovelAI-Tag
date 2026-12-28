<script setup>
import { panelLanguage } from '../panel-language.js';
import { nextTick, onMounted, ref } from 'vue';
import { normalizeEmail, signIn } from '@site/app/account-client.js';
import { toast } from '@site/app/feedback.js';
import { shakeInvalid } from '@site/app/ui-motion.js';
import { prepareVerification, sendLoginCode } from './login-code.js';
import { isAccountPreview, useAccount, useCountdown } from './context.js';
import ActionButton from './ActionButton.vue';
import DialogHead from './DialogHead.vue';
import OtpInput from './OtpInput.vue';

const { uiText } = panelLanguage('account');
const props = defineProps({ email: String });
const host = useAccount();
const preview = isAccountPreview();
const email = ref(props.email || '');
const input = ref(null), human = ref(null), otp = ref(null);
const receiving = ref(false), sending = ref(false), verifying = ref(false);
const error = ref(''), code = ref('');
const { left, start } = useCountdown();

onMounted(() => {
  prepareVerification();
  requestAnimationFrame(() => {
    if (host.current()) { input.value?.focus(); input.value?.select(); }
  });
});

function changeEmail() { host.login({ email: email.value }); }

async function send(alreadySent = false) {
  if (sending.value || verifying.value || left.value) return;
  const address = normalizeEmail(email.value);
  if (!address) {
    error.value = uiText('邮箱格式看起来不对，请检查后重填哦');
    shakeInvalid(input.value);
    input.value.focus();
    return;
  }
  error.value = '';
  if (preview && alreadySent) return receive(address, 60);
  sending.value = true;
  let seconds;
  try {
    const sent = await sendLoginCode(address, human.value, host.signal);
    if (!host.current()) return;
    seconds = sent.resendAfter;
    if (receiving.value) { toast(uiText('已发送新验证码')); otp.value.clear(); }
  } catch (failure) {
    if (!host.current()) return;
    if (!receiving.value && failure.code === 'RESEND_WAIT') seconds = failure.retryAfter || 60;
    else {
      error.value = failure.message;
      if (receiving.value) start(failure.retryAfter || 1);
      else shakeInvalid(input.value);
      return;
    }
  } finally { sending.value = false; }
  await receive(address, seconds);
}

async function receive(address, seconds) {
  email.value = address;
  receiving.value = true;
  host.label('accountCodeTitle');
  start(seconds);
  await nextTick();
  if (host.current()) otp.value?.focus();
}

async function verify(digits) {
  if (digits.length !== 6 || verifying.value || sending.value) return;
  verifying.value = true;
  error.value = '';
  try {
    const result = await signIn(email.value, digits);
    // 登录成功会改变会话。关闭弹窗后仍接上同步，但不再打开合并预览。
    await host.afterLogin(result, host.current());
  } catch (failure) {
    if (!host.current()) return;
    verifying.value = false;
    error.value = failure.message;
    code.value = '';
    otp.value.markError();
  }
}
</script>

<template>
  <template v-if="!receiving">
    <DialogHead id="accountLoginTitle" :title="uiText('登录账号')">{{ preview ? uiText('本地预览会同步正式账号的收藏和资料。') : uiText('跨设备同步收藏与管理共创投稿。') }}</DialogHead>
    <div class="acct-modal-body">
      <form data-login-form novalidate @submit.prevent="send()">
        <label class="acct-field-label" for="accountEmailInput">{{ uiText('邮箱地址') }}</label>
        <input id="accountEmailInput" ref="input" v-model="email" class="panel-input" type="email"
          autocomplete="email" inputmode="email" placeholder="name@example.com" :readonly="sending" />
        <p class="inline-error" role="alert" data-error :hidden="!error">{{ error }}</p>
        <p class="inline-hint">{{ uiText('首次登录会自动注册') }}{{ preview ? ' · ' : '。' }}<button class="text-link" :class="{ 'acct-preview-link': preview }" type="button" data-privacy @click="host.privacy(changeEmail)">{{ uiText('隐私说明') }}</button></p>
        <div ref="human" class="acct-human" data-human hidden></div>
        <div class="acct-actions-top">
          <ActionButton class="panel-action is-primary acct-full" type="submit" data-send :busy="sending">
            {{ sending ? uiText('正在发送验证码…') : uiText('发送 6 位验证码') }}
          </ActionButton>
        </div>
        <div v-if="preview" class="acct-preview-code">
          <span>{{ uiText('本地验证失败？可在') }} <a class="acct-preview-link" href="https://novelai.quicktagcloud.com/" target="_blank" rel="noopener">{{ uiText('正式站') }} <span aria-hidden="true">↗</span></a> {{ uiText('用同一邮箱发码') }}</span>
          <button class="panel-action is-sm" type="button" :disabled="sending" @click="send(true)">
            {{ uiText('输入已收到的验证码') }} <span aria-hidden="true">→</span>
          </button>
        </div>
      </form>
    </div>
  </template>
  <template v-else>
    <DialogHead id="accountCodeTitle" :title="uiText('请输入验证码')">{{ uiText('已发往') }} <b>{{ email }}</b> · <button class="text-link"
      type="button" data-change :disabled="verifying" @click="changeEmail">{{ uiText('换个邮箱') }}</button></DialogHead>
    <div class="acct-modal-body">
      <OtpInput ref="otp" :disabled="verifying || sending" @change="code = $event" @complete="verify" />
      <p class="inline-error" role="alert" data-error :hidden="!error">{{ error }}</p>
      <div class="acct-row">
        <span class="inline-hint">{{ uiText('验证码在邮件标题里，10 分钟内有效。') }}</span>
        <button class="text-link" type="button" data-resend :disabled="!!left || sending || verifying" @click="send()">
          {{ left ? left + (' ' + uiText('秒后重发')) : uiText('重新发送') }}
        </button>
      </div>
      <div ref="human" class="acct-human" data-human hidden></div>
      <div class="acct-actions-mid">
        <ActionButton class="panel-action is-primary acct-full" data-verify :disabled="code.length < 6 || sending"
          :busy="verifying" @click="verify(code)">{{ verifying ? uiText('验证中…') : uiText('验证并登录') }}</ActionButton>
      </div>
    </div>
  </template>
</template>

<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, nextTick, onScopeDispose, ref } from 'vue';
import { changeEmail, deleteAccount, normalizeEmail, requestCode } from '@site/app/account-client.js';
import { shakeInvalid } from '@site/app/ui-motion.js';
import { toast } from '@site/app/feedback.js';
import ActionButton from './ActionButton.vue';
import OtpInput from './OtpInput.vue';
import { useAccount, useCountdown } from './context.js';

const { uiText } = panelLanguage('account');
const props = defineProps({ account: Object, deleting: Boolean, withdraw: Boolean, blocked: Boolean });
const emit = defineEmits(['redirect', 'busy']);
const host = useAccount();
const email = ref(''), sentTo = ref(''), digits = ref(''), error = ref('');
const input = ref(null), otp = ref(null);
const sending = ref(false), confirming = ref(false);
const { left, start, stop } = useCountdown();
const purpose = props.deleting ? 'delete' : 'change-email';
const key = props.deleting ? 'delete' : 'email';
const showCode = computed(() => !!sentTo.value && sentTo.value === normalizeEmail(email.value));
const enabled = computed(() => !sending.value && !confirming.value && !props.blocked);
let active = true;
const current = () => active && host.current() && props.account?.current();
onScopeDispose(() => { active = false; });

function edit() {
  error.value = '';
  if (sentTo.value && !showCode.value) {
    sentTo.value = '';
    digits.value = '';
    stop();
  }
}

async function send() {
  if (!enabled.value || !current() || left.value) return;
  const address = normalizeEmail(email.value);
  if (!address) {
    error.value = props.deleting ? uiText('填写本账号邮箱') : uiText('输入有效的新邮箱地址');
    shakeInvalid(input.value);
    return;
  }
  sending.value = true;
  error.value = '';
  try {
    const response = await requestCode(address, purpose);
    if (!current()) return;
    sentTo.value = address;
    start(response.resendAfter);
    await nextTick();
    otp.value?.clear();
  } catch (failure) {
    if (!current()) return;
    if (props.deleting && failure.code === 'DELETE_ON_MAIN') { emit('redirect'); return; }
    error.value = failure.message;
    shakeInvalid(input.value);
  } finally { sending.value = false; }
}

async function confirm() {
  if (!enabled.value || !showCode.value || !current() || digits.value.length !== 6) return;
  confirming.value = true;
  emit('busy', true);
  error.value = '';
  const { account, withdraw } = props;
  try {
    if (props.deleting) {
      await deleteAccount(sentTo.value, digits.value, { expectedUserId: account.id, withdrawSubmissions: withdraw });
      const finished = await host.finishAccount(account, { deleting: true });
      if (!finished) return;
      document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { accountDeleted: true } }));
      const message = withdraw ? uiText('已注销账号并撤回账号全部投稿') : uiText('已注销账号，已公开投稿已转为匿名');
      const notice = finished.paused ? uiText('。本机收藏已暂停读写，请释放浏览器空间后刷新。')
        : finished.guestRecovery ? uiText('。原游客收藏超出合并上限，可在「收藏备份与恢复」单独导出。') : '';
      toast(message + notice);
    } else {
      const user = await changeEmail(sentTo.value, digits.value, { expectedUserId: account.id, stillCurrent: account.current });
      if (!account.current()) return;
      host.updateUser({ ...host.read().user, ...user });
      toast((uiText('已将邮箱更换为') + ' ') + user.emailMasked);
      if (current()) host.account('security');
    }
  } catch (failure) {
    if (!active || !host.current() || !account.current(true)) return;
    if (props.deleting && failure.code === 'DELETE_ON_MAIN') { emit('redirect'); return; }
    digits.value = '';
    error.value = failure.message;
    otp.value?.markError();
  } finally {
    confirming.value = false;
    if (active) emit('busy', false);
  }
}

function complete() {
  // 只允许换邮箱自动提交。注销必须再次点按确认，包括粘贴和回车。
  if (!props.deleting) confirm();
}

defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <label v-if="!deleting" class="acct-field-label" for="accountNewEmail">{{ uiText('新邮箱地址') }}</label>
  <div :class="deleting ? 'acct-wrap' : 'acct-inline'">
    <input :id="deleting ? 'accountDeleteEmail' : 'accountNewEmail'" ref="input" v-model="email" class="panel-input" type="email"
      autocomplete="email" :style="deleting ? { flex: 1, minWidth: '150px' } : undefined" :readonly="!enabled"
      :placeholder="deleting ? uiText('填写本账号邮箱') : 'new-name@example.com'" @input="edit" />
    <ActionButton class="panel-action is-sm" :class="{ 'is-primary': !deleting }" :busy="sending"
      :disabled="!enabled || !!left" v-bind="{ ['data-send-' + key]: '' }" @click="send">{{ uiText('发送验证码') }}</ActionButton>
  </div>
  <div v-bind="{ ['data-' + key + '-code']: '' }" :hidden="!showCode">
    <OtpInput ref="otp" compact :disabled="!enabled" @change="digits = $event" @complete="complete" />
    <div class="acct-row">
      <span class="inline-hint">{{ deleting ? uiText('验证码已发往邮箱，10 分钟内有效。') : uiText('验证码已发往新邮箱，10 分钟内有效。') }}</span>
      <button class="text-link" type="button" :disabled="!!left || !enabled" v-bind="{ ['data-' + key + '-resend']: '' }" @click="send">
        {{ left ? left + (' ' + uiText('秒后重发')) : uiText('重新发送') }}
      </button>
    </div>
    <div class="acct-actions-mid">
      <ActionButton class="panel-action is-sm" :class="deleting ? 'is-danger' : 'is-primary'" :busy="confirming"
        :disabled="!enabled || digits.length < 6" v-bind="{ ['data-confirm-' + key]: '' }" @click="confirm">
        {{ deleting ? uiText('永久注销账号') : uiText('确认更换') }}
      </ActionButton>
    </div>
  </div>
  <p class="inline-error" role="alert" v-bind="{ ['data-' + key + '-error']: '' }" :hidden="!error">{{ error }}</p>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { shakeInvalid } from '@site/app/ui-motion.js';

const props = defineProps({ session: Object, tr: Function });
const emit = defineEmits(['accepted']);
const MIN_DESC = 10;
const busy = ref(false);
const status = ref('');
const tone = ref('');
const fallback = ref('');
const diagnostic = ref('');
const includeDetails = ref(false);
const copyText = computed(() => includeDetails.value ? diagnostic.value : fallback.value);

// 字段始终留在原生表单。Vue 只挂载操作区，下载完成时不替换正在输入的节点。
const { form } = props.session;
let composing = null;
function startComposition(event) { composing = event.target; }
function endComposition() { composing = null; }
onMounted(() => {
  form.addEventListener('submit', send);
  form.addEventListener('compositionstart', startComposition);
  form.addEventListener('compositionend', endComposition);
});
onBeforeUnmount(() => {
  form.removeEventListener('submit', send);
  form.removeEventListener('compositionstart', startComposition);
  form.removeEventListener('compositionend', endComposition);
});

function invalid(message, field) {
  tone.value = 'error';
  status.value = message;
  if (field) shakeInvalid(field);
}

async function send() {
  if (busy.value) return;
  const { feedbackType: type, feedbackDesc: description, feedbackContact: contact, feedbackHoneypot: honeypot } = form.elements;
  const submitted = [description, contact, honeypot].map(field => [field, field.value]);
  const fields = {
    type: type.value,
    description: description.value.trim(),
    contact: contact.value.trim(),
    honeypot: honeypot.value,
  };
  if (!fields.type) return invalid(props.tr('选择反馈类型。'), type);
  if (fields.description.length < MIN_DESC) return invalid(props.tr('描述至少 {count} 个字。', { count: MIN_DESC }), description);
  if (fields.description.length > description.maxLength) return invalid(props.tr('反馈内容最多 {count} 个字。', { count: description.maxLength }), description);
  if (fields.contact.length > contact.maxLength) return invalid(props.tr('联系方式最多 {count} 个字。', { count: contact.maxLength }), contact);

  busy.value = true;
  status.value = props.tr('正在提交…');
  tone.value = '';
  fallback.value = '';
  diagnostic.value = '';
  includeDetails.value = false;
  try {
    const result = await props.session.submit(fields);
    if (!result) return;
    if (!result.ok) {
      fallback.value = result.fallback;
      diagnostic.value = result.diagnostic;
      invalid(props.tr('提交失败，下面已生成可复制的反馈文本。'));
      return;
    }
    // 发送时会去掉首尾空白，回执只清空原值仍相同的字段，不打断下一段输入。
    for (const [field, value] of submitted) {
      if (field !== composing && field.value === value) field.value = '';
    }
    status.value = props.tr('反馈已提交。维护者确认公开后，会出现在「处理进度」中。');
    tone.value = 'success';
    emit('accepted');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport :to="form">
    <div id="feedbackFallback" class="feedback-fallback" :hidden="!fallback">
      <b>{{ tr('复制前请检查描述中的个人信息') }}</b>
      <label><input id="feedbackDiagnostic" v-model="includeDetails" type="checkbox" /> {{ tr('附带联系方式和页面详情，仅建议私发给维护者') }}</label>
      <textarea id="feedbackFallbackText" :aria-label="tr('将要复制的反馈文本')" rows="7" :value="copyText" readonly></textarea>
      <button id="feedbackCopyFallback" class="nsfw-secondary" type="button" @click="session.copy(copyText, $event.currentTarget)">{{ tr(includeDetails ? '复制含个人信息的诊断文本' : '复制反馈文本') }}</button>
    </div>
    <div id="feedbackStatus" class="feedback-status" :class="tone" aria-live="polite">{{ status }}</div>
    <div class="nsfw-actions">
      <button id="feedbackCancel" class="nsfw-secondary" type="button" @click="session.close">{{ tr('取消') }}</button>
      <button id="feedbackSubmit" class="panel-action is-primary feedback-submit"
        :class="{ 'is-waiting': busy }" type="submit" :disabled="busy" :aria-busy="busy || undefined">
        <span v-if="busy" class="ui-loader" aria-hidden="true"></span>{{ tr('提交反馈') }}
      </button>
    </div>
  </Teleport>
</template>

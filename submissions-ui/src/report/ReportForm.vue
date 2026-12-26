<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { shakeInvalid } from '@site/app/ui-motion.js';

const props = defineProps({ session: Object });
const emit = defineEmits(['accepted']);
const MIN_DESC = 10;
const busy = ref(false);
const status = ref('');
const tone = ref('');
const fallback = ref('');

// 字段始终留在原生表单。Vue 只挂载操作区，下载完成时不替换正在输入的节点。
const { form } = props.session;
onMounted(() => form.addEventListener('submit', send));
onBeforeUnmount(() => form.removeEventListener('submit', send));

function invalid(message, field) {
  tone.value = 'error';
  status.value = message;
  if (field) shakeInvalid(field);
}

async function send() {
  if (busy.value) return;
  const { feedbackType: type, feedbackDesc: description, feedbackContact: contact, feedbackHoneypot: honeypot } = form.elements;
  const fields = {
    type: type.value,
    description: description.value.trim(),
    contact: contact.value.trim(),
    honeypot: honeypot.value,
  };
  if (!fields.type) return invalid('选择反馈类型。', type);
  if (fields.description.length < MIN_DESC) return invalid(`描述至少 ${MIN_DESC} 个字。`, description);
  if (fields.description.length > description.maxLength) return invalid(`反馈内容最多 ${description.maxLength} 个字。`, description);
  if (fields.contact.length > contact.maxLength) return invalid(`联系方式最多 ${contact.maxLength} 个字。`, contact);

  busy.value = true;
  status.value = '正在提交…';
  tone.value = '';
  fallback.value = '';
  try {
    const result = await props.session.submit(fields);
    if (!result) return;
    if (!result.ok) {
      fallback.value = result.fallback;
      invalid('提交失败，下面已生成可复制的反馈文本。');
      return;
    }
    description.value = contact.value = honeypot.value = '';
    status.value = '反馈已提交。维护者确认公开后，会出现在「处理进度」中。';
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
      <b>提交失败时可复制这段内容发给作者或发到群里</b>
      <textarea id="feedbackFallbackText" rows="7" :value="fallback" readonly></textarea>
      <button id="feedbackCopyFallback" class="nsfw-secondary" type="button" @click="session.copy(fallback, $event.currentTarget)">复制反馈文本</button>
    </div>
    <div id="feedbackStatus" class="feedback-status" :class="tone" aria-live="polite">{{ status }}</div>
    <div class="nsfw-actions">
      <button id="feedbackCancel" class="nsfw-secondary" type="button" @click="session.close">取消</button>
      <button id="feedbackSubmit" class="panel-action is-primary feedback-submit"
        :class="{ 'is-waiting': busy }" type="submit" :disabled="busy" :aria-busy="busy || undefined">
        <span v-if="busy" class="ui-loader" aria-hidden="true"></span>提交反馈
      </button>
    </div>
  </Teleport>
</template>

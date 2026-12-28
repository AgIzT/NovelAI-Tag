<script setup>
import { panelLanguage } from '../panel-language.js';
import { useAccount } from './context.js';

const { uiText } = panelLanguage('account');
defineProps({ id: String, title: String });
const { close } = useAccount();
</script>

<template>
  <header class="acct-modal-head">
    <div><h2 :id="id">{{ title }}</h2><p v-if="$slots.default"><slot /></p></div>
    <button type="button" class="acct-modal-close ui-press" :aria-label="uiText('关闭')" data-dialog-close @click="close">×</button>
  </header>
</template>

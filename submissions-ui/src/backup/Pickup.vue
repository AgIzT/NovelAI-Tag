<script setup>
import { panelLanguage } from '../panel-language.js';
import { ref } from 'vue';

const { uiText } = panelLanguage('backup');
const props = defineProps({ model: Object, actions: Object });
const input = ref(null);
function redeem(event) {
  if (!event.isComposing && event.keyCode !== 229) props.actions.redeem(input.value);
}
</script>

<template>
  <section class="favorites-backup-section favorites-pickup-section" id="favoritesPickupSection" aria-labelledby="favoritesPickupTitle">
    <div class="favorites-backup-section-heading">
      <div>
        <h3 id="favoritesPickupTitle">{{ uiText('取件码') }}</h3>
        <p>{{ uiText('生成时上传当前收藏，10 分钟内有效，只能取一次。') }}</p>
      </div>
      <button id="favoritesPickupCreateBtn" class="panel-action is-primary favorites-backup-primary" type="button"
          :disabled="model.busy || model.noTransfer" :data-empty="model.noTransfer ? '1' : '0'" :title="model.emptyTitle"
          :class="{ 'is-waiting': model.task === 'create' }" :aria-busy="model.task === 'create' || undefined"
          @click="actions.createCode"><span v-if="model.task === 'create'" class="ui-loader" aria-hidden="true"></span>{{ uiText('生成取件码') }}</button>
    </div>
    <div id="favoritesPickupResult" class="favorites-pickup-result" :hidden="!model.pickup">
      <div class="favorites-pickup-code-wrap">
        <output id="favoritesPickupCode" class="favorites-pickup-code" :aria-label="uiText('取件码')">{{ model.pickup?.code }}</output>
        <span id="favoritesPickupExpiry" class="favorites-pickup-expiry">{{ model.pickup?.expiry }}</span>
      </div>
      <button id="favoritesPickupCopyBtn" class="panel-action favorites-backup-secondary" type="button" :disabled="model.busy" @click="actions.copyCode($event.currentTarget)">{{ uiText('复制取件码') }}</button>
    </div>
    <div class="favorites-pickup-redeem">
      <label for="favoritesPickupInput">{{ uiText('输入取件码') }}</label>
      <div class="favorites-pickup-row">
        <input id="favoritesPickupInput" class="panel-input favorites-pickup-input" type="text" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="16" placeholder="XXXX-XXXX" enterkeyhint="go"
          ref="input" :disabled="model.busy" @keydown.enter.prevent="redeem">
        <button id="favoritesPickupRedeemBtn" class="panel-action favorites-backup-secondary" type="button"
          :disabled="model.busy" :class="{ 'is-waiting': model.task === 'redeem' }" :aria-busy="model.task === 'redeem' || undefined"
          @click="redeem"><span v-if="model.task === 'redeem'" class="ui-loader" aria-hidden="true"></span>{{ uiText('取件') }}</button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { panelLanguage } from '../panel-language.js';
import { computed, inject, ref } from 'vue';
import * as returnApi from '@site/community/return-candidates.js';
import { provideReturnCatalog } from '../return-catalog.js';
import ArtworkRail from './ArtworkRail.vue';
import BatchRow from './BatchRow.vue';
import DropButton from './DropButton.vue';
import EntryFields from './EntryFields.vue';
import SharedFields from './SharedFields.vue';
import TopicPicker from './TopicPicker.vue';
import ZonePicker from './ZonePicker.vue';
import Success from './Success.vue';

const { uiText } = panelLanguage('compose');
const { p, bridge, decideSource, decideRemoval, clearSource, addFiles, clearInvalid, invalidAttrs,
  submit, submitLabel, dirty, editNote, hasUploads } = inject('composer');
provideReturnCatalog(() => p.opened && !!p.files.length && !p.success && !p.previewLocked, returnApi);
const picker = ref(null);
const topics = ref(null);
const waiting = computed(() => p.busy || p.parsing > 0);
function pick() { picker.value.click(); }
function choose(event) {
  void addFiles(event.target.files);
  event.target.value = '';
}
const source = computed(() => {
  const { refEntry, topic } = p.context;
  if (refEntry) return uiText('灵感来自《') + (refEntry.title || uiText('法典词条')) + '》';
  if (topic) return (uiText('参与话题 ·') + ' ') + topic;
  if (p.context.returnSourceIds?.length) {
    if (p.files.length) return '';
    if (p.returnChoice.ids.length) return uiText('已带入提示词，将标记为返图。可随时移除来源。');
  }
  return p.hasSource ? uiText('已带入来源提示词') : '';
});
</script>

<template>
  <form id="submitForm" class="dialog-panel submit-panel compose-panel" novalidate
    :class="{ 'has-files': p.files.length, 'is-batch': p.mode === 'batch', 'is-success': p.success, 'is-editing': !!p.editing }"
    @input="clearInvalid" @submit.prevent="topics.commit() && submit()">
    <header class="compose-head">
      <div class="compose-head-copy">
        <h2 id="submitTitle" aria-live="polite">{{ p.editing ? (p.editing.status === 'rejected' ? uiText('修改投稿') : uiText('编辑投稿')) :
          p.success ? uiText('投稿已提交') : uiText('投稿到社区绘集') }}</h2>
        <small v-if="p.editing" class="compose-signal">{{ p.editing.nsfw ? uiText('NSFW 区') : uiText('常规区') }}</small>
        <ZonePicker v-else />
      </div>
      <button class="ui-press dialog-close" type="button" data-close-submit :aria-label="uiText('关闭投稿弹窗')"
        :disabled="!!p.editing && p.busy" @click="bridge.close()">×</button>
    </header>
    <p v-if="p.zoneBlocked" role="alert" class="compose-zone-tip">{{ uiText('NSFW 区已关闭，草稿已保留。请等分区重新开放') }}{{ p.editing || p.sealed ? '。' : uiText('，或确认作品适合常规区后手动切换。') }}</p>
    <p class="compose-zone-tip" id="subZoneTip" :hidden="!p.zoneOpen || p.zone === 'nsfw' || Boolean(p.account.user)">{{ uiText('投「NSFW 区」要先登录') }}</p>
    <ul class="compose-zone-rules" id="subZoneRules" :hidden="!p.zoneOpen || !p.zoneRulesOpen">
      <template v-if="p.zone === 'nsfw'">
        <li>{{ uiText('一组作品只投一个区：只要有一张属于 NSFW，整组投这里。') }}</li>
        <li>{{ uiText('不收 R18G（血腥、猎奇、重口），审核判为 R18G 会退回。') }}</li>
      </template>
      <template v-else>
        <li>{{ uiText('轻度性感（擦边）的作品投这里。') }}</li>
        <li v-if="p.account.user">{{ uiText('审核判为 NSFW 的稿件会改投到「NSFW 区」，「我的投稿」里会标出。') }}</li>
        <li v-else>{{ uiText('游客稿件被判为 NSFW 会退回。') }}</li>
      </template>
    </ul>
    <div class="guard-box compose-guard" id="subDraftGuard" role="alert" :hidden="!p.pending">
      <b>{{ uiText('现在有尚未提交的图片') }}</b>
      <span>{{ uiText('清空这份草稿并使用新的投稿来源？') }}</span>
      <div class="guard-actions">
        <button type="button" class="panel-action is-danger is-sm" data-draft-replace @click="decideSource(true)">{{ uiText('清空并使用新来源') }}</button>
        <button type="button" class="panel-action is-sm" data-draft-keep @click="decideSource(false)">{{ uiText('保留草稿') }}</button>
      </div>
    </div>
    <div v-if="p.removing" class="guard-box compose-guard" role="alert">
      <b>{{ uiText('从草稿移除第') }} {{ p.removing.index + 1 }} {{ uiText('张图？') }}</b>
      <span v-if="p.files.length === 1">{{ uiText('移除最后一张图会清空这份草稿。') }}</span>
      <div class="guard-actions">
        <button type="button" class="panel-action is-sm" data-remove-cancel @click="decideRemoval(false)">{{ uiText('取消') }}</button>
        <button type="button" class="panel-action is-danger is-sm" data-remove-confirm @click="decideRemoval(true)">{{ uiText('确认移除') }}</button>
      </div>
    </div>
    <div class="compose-context" id="subContext" :hidden="!source" :inert="!!p.removing">
      <span>{{ source }}</span><button class="ui-press" type="button" :aria-label="uiText('清除投稿来源')" :disabled="p.sealed" @click="clearSource">×</button>
    </div>
    <div id="subEmptyWrap" class="compose-empty-wrap" :hidden="p.files.length > 0">
      <DropButton v-if="!p.files.length" @pick="pick" />
    </div>
    <input ref="picker" id="subFile" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden @change="choose">
    <div id="subWork" class="compose-work" :hidden="!p.files.length" :inert="!!p.removing">
      <aside v-if="p.previewLocked" class="compose-sidebar" role="status">{{ uiText('当前分区不可见，已隐藏图片。恢复分区显示后可继续编辑。') }}</aside>
      <ArtworkRail v-else-if="p.current" @pick="pick" />
      <div class="compose-workspace sleek-scroll">
        <p v-if="p.editing?.reason" class="compose-return-reason"><b>{{ uiText('退回原因') }}</b>{{ p.editing.reason }}</p>
        <EntryFields v-if="p.current && p.mode === 'set'" :key="p.current.requestKey" />
        <div id="subBatch" class="compose-batch" :hidden="p.mode !== 'batch'">
          <div id="subBatchRows" v-if="p.mode === 'batch'">
            <BatchRow v-for="(item, index) in p.files" :key="item.requestKey" :item="item" :index="index" />
          </div>
        </div>
        <SharedFields />
        <TopicPicker ref="topics" :key="p.draftId" />
        <p id="subProgress" class="compose-progress" aria-live="polite">{{ p.progress }}</p>
      </div>
    </div>
    <footer class="sub-actions" id="subActions" :inert="!!p.removing">
      <span v-if="p.editing && !hasUploads" class="compose-edit-note" data-edit-note>{{ editNote }}</span>
      <label class="compose-consent" id="subConsentWrap" :hidden="!p.current || (!!p.editing && !hasUploads)"
        :class="{ 'is-checked': p.consent, 'is-invalid': p.invalid?.name === 'consent' }">
        <input type="checkbox" id="subConsent" v-model="p.consent"
          :disabled="p.zoneBlocked || p.busy || p.previewLocked || (p.sealed && p.consent)" v-bind="invalidAttrs('consent')">
        <span>{{ uiText('我确认为本人生成或已获原作者授权，同意在本站公开展示并提供原图及参数。') }}</span>
      </label>
      <div class="compose-submit-group">
        <span id="subErr" class="sub-err" role="status">{{ p.error }}</span>
        <button class="ui-press" id="subGo" type="submit" :hidden="!p.current" :disabled="waiting || p.zoneBlocked || p.previewLocked || !!p.pending || (!!p.editing && !dirty)"
          :data-owner-action="p.editing ? 'save' : undefined"
          :aria-busy="waiting || undefined" :class="{ 'is-waiting': waiting }">
          <span v-if="waiting" class="ui-loader" aria-hidden="true"></span><span>{{ submitLabel }}</span>
        </button>
      </div>
    </footer>
    <Success />
  </form>
</template>

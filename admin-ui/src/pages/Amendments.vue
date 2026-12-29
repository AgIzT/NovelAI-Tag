<script setup>
import { ref } from 'vue';
import { MOD, cover, catOf } from '../state.js';
import { byline, when } from '../ui.js';
import { decideAmend } from './amendments.js';
import Photo from '../shared/Photo.vue';
import ArtworkComparison from './ArtworkComparison.vue';

defineProps({ items: Array });
const AMEND_FIELDS = { title: '标题', tags: '话题标签', comment: '创作说明' };
// 机审退回代号 → 后台看的叫法；作者那边只看到固定的一句理由。
const AMEND_CODES = { ads: '广告或联系方式', violence: '暴力恐怖', politics: '政治', sexual: '色情', abuse: '辱骂' };
const AMEND_REASONS = ['标题或说明含站外推广信息', '文字与作品无关', '含不当用语'];

const keys = a => Object.keys(AMEND_FIELDS).filter(key => key in a.fields);
const display = (s, key) => key === 'tags' ? (s[key] || []).join('、') : s[key] || '';
const verdict = m => MOD[m.decision] || ['机审结论', 'plain'];
const code = m => m?.decision === 'reject' && AMEND_CODES[m.code] ? ' · ' + AMEND_CODES[m.code] : '';
const rejecting = ref('');
const reason = ref('');
const custom = ref('');
function edit(id = '') {
  rejecting.value = id;
  reason.value = '';
  custom.value = '';
}
function reject(item) {
  decideAmend(item, 'reject', custom.value || reason.value);
  edit();
}
</script>

<template>
  <div class="amend-list">
    <article v-for="s in items" :key="s.amendment.id" class="card amend">
      <header class="amend-head">
        <Photo :image="cover(s)" />
        <div class="amend-title">
          <b>{{ s.title }}</b><small>{{ byline(s) }} · {{ catOf(s) }} · 修改于 {{ when(s.amendment.at) }}</small>
        </div>
        <span class="grow"></span>
        <span v-if="s.amendment.appeal" class="chip accent">作者请求复审</span>
        <span v-if="s.amendment.artwork" class="chip amber">{{ s.amendment.allReplaced ? '全部换图 · 人工复核' : '图文修改' }}</span>
        <span v-else class="chip amber">修改 {{ keys(s.amendment).length }} 项</span>
      </header>
      <ArtworkComparison v-if="s.amendment.artwork" :item="s" />
      <div v-if="keys(s.amendment).length" class="amend-diff">
        <div class="amend-row amend-row-head"><span></span><span>公开中</span><span>修改后</span></div>
        <div v-for="key in keys(s.amendment)" :key="key" class="amend-row">
          <span>{{ AMEND_FIELDS[key] }}</span><div class="old">{{ display(s, key) }}</div><div class="new">{{ display(s.amendment.fields, key) }}</div>
        </div>
      </div>
      <div v-if="s.amendment.appeal?.at" class="note amber">
        <b>作者请求人工复审</b><br>机审原结论：退回{{ code(s.amendment.moderation) }}，作者 {{ when(s.amendment.appeal.at) }} 请求人工复审
      </div>
      <div v-else-if="s.amendment.artwork && !s.amendment.moderation" class="note plain">请逐张核对图片、提示词和分区。通过后将整组替换为修改版。</div>
      <div v-else-if="!s.amendment.moderation?.decision" class="note plain">机审还没看这份修改。</div>
      <div v-else class="note" :class="verdict(s.amendment.moderation)[1]">
        <b>{{ verdict(s.amendment.moderation)[0] }}{{ code(s.amendment.moderation) }}</b>
        <template v-if="s.amendment.moderation.reasons?.length">：{{ s.amendment.moderation.reasons.join('；') }}</template>
        <template v-if="s.amendment.moderation.model"><br>判定模型　{{ s.amendment.moderation.model }}
          {{ s.amendment.moderation.channel || '' }}
          <span v-if="s.amendment.moderation.configuration"> · v{{ s.amendment.moderation.configuration }}</span>
          <span v-if="s.amendment.moderation.cached"> · 缓存</span><span v-else-if="s.amendment.moderation.fallback"> · 备用</span>
        </template>
      </div>
      <div v-if="rejecting === s.amendment.id" class="reject-box amend-reject" @keydown.esc.stop="edit()">
        <label class="field" for="amendRejectCustom" style="margin-bottom:6px">给作者的退回理由</label>
        <div class="reasons">
          <button v-if="s.amendment.artwork" :class="{ on: reason === '图片与提示词不符' }"
            @click="reason = '图片与提示词不符'; custom = ''">图片与提示词不符</button>
          <button v-for="one in AMEND_REASONS" :key="one" :class="{on: reason === one}" :data-amend-reason="one"
                  :data-id="s.id" @click="reason = one; custom = ''">{{ one }}</button>
        </div>
        <div class="reject-row">
          <input class="input" id="amendRejectCustom" maxlength="200" placeholder="或填写具体理由（作者看得到）" v-model="custom" @input="reason = ''">
          <button class="btn" data-amend="cancel" :data-id="s.id" @click="edit()">取消</button>
          <button class="btn danger" data-amend="confirm-reject" :data-id="s.id" :disabled="!(custom || reason).trim()" @click="reject(s)">确认退回</button>
        </div>
      </div>
      <div v-else class="amend-foot">
        <button class="btn danger" data-amend="reject" :data-id="s.id" @click="edit(s.amendment.id)">退回修改</button>
        <span class="grow"></span>
        <button class="btn primary" data-amend="approve" :data-id="s.id" @click="decideAmend(s, 'approve')">通过修改</button>
      </div>
    </article>
  </div>
</template>

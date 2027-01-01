<script setup>
import { computed, watch } from 'vue';
import { S, REASONS, catOf } from '../state.js';
import { byline, when, copyText, toast } from '../ui.js';
import { imageFileLabel, openOriginal } from '../media.js';
import { recheckParams } from '../params-check.js';
import { move, decide, cancelReject } from './review.js';
import { open } from './drawer.js';
import { localModels, promptsFor, suggestsNsfwZone, styleTarget, originalStyle } from './parts.js';
import Photo from '../shared/Photo.vue';
import ModerationNote from '../shared/ModerationNote.vue';
import ReturnNote from '../shared/ReturnNote.vue';
import DuplicateNote from '../shared/DuplicateNote.vue';
import OwnerRow from '../shared/OwnerRow.vue';
import Parameters from '../shared/Parameters.vue';
import PickOriginal from './PickOriginal.vue';

const props = defineProps({ item: Object, length: Number, total: Number });
const image = computed(() => props.item.images[S.imgIndex]);
const prompts = computed(() => promptsFor(props.item, S.imgIndex));
const roles = computed(() => prompts.value.characters.map(c =>
  c.label + '：' + c.prompt + (c.negative ? '\n  负面：' + c.negative : '')).join('\n'));
const reason = computed({
  get: () => REASONS.includes(S.rejectReason) ? '' : S.rejectReason,
  set: value => { S.rejectReason = value; },
});

watch(() => props.item, item => {
  S.imgIndex = Math.min(S.imgIndex, Math.max(0, item.images.length - 1));
  recheckParams(item);
}, { immediate: true });

async function copy() {
  await copyText(prompts.value.prompt || '');
  toast('已复制正向提示词');
}
</script>

<template>
  <div class="focus entering" :data-focus="item.id">
    <section class="card stage">
      <div class="stage-top">
        <span class="counter">第 {{ S.cursor + 1 }} / {{ total }} 篇</span><span class="grow"></span>
        <button class="btn sm ghost" data-act="prev" :disabled="!S.cursor" @click="move(-1)">上一篇 <kbd>K</kbd></button>
        <button class="btn sm ghost" data-act="next" :disabled="S.cursor >= length - 1" @click="move(1)">下一篇 <kbd>J</kbd></button>
        <button class="btn sm ghost" data-act="original" @click="openOriginal(image, item.title)">{{ imageFileLabel(image) }}</button>
      </div>
      <div class="stage-img"><Photo :image="image" eager /></div>
      <div v-if="item.images.length > 1" class="thumbs">
        <button v-for="(one, i) in item.images" :key="i" :class="{on: i === S.imgIndex}" :data-img="i"
                :aria-label="'第 ' + (i + 1) + ' 张'" :aria-pressed="i === S.imgIndex" @click="S.imgIndex = i"><Photo :image="one" /></button>
      </div>
    </section>
    <section class="card info">
      <div class="info-scroll">
        <h2>{{ item.title }}</h2>
        <div class="meta"><span>{{ byline(item) }}</span><span>{{ when(item.createdAt) }}</span><span>{{ catOf(item) }}</span><span>{{ item.images.length }} 张</span></div>
        <div class="chips">
          <span class="chip" :class="{red:item.nsfw}">{{ item.nsfw ? 'NSFW' : '全年龄' }}</span>
          <PickOriginal :item="item" />
          <span v-for="model in localModels(item)" :key="model" class="chip">{{ model }}</span>
          <span v-for="tag in item.tags" :key="tag" class="chip accent"># {{ tag }}</span>
        </div>
        <div class="block"><ModerationNote :item="item" /></div>
        <ReturnNote :item="item">
          <button v-if="styleTarget(item) && !item.featured && !originalStyle(item)" class="btn sm ui-press" data-act="return" @click="decide('return')">通过，仅作返图</button>
        </ReturnNote>
        <DuplicateNote :item="item" />
        <div v-if="item.comment" class="block"><h3>作品说明</h3><div>{{ item.comment }}</div></div>
        <div class="block">
          <h3>正向提示词{{ prompts.suffix }}<span class="grow"></span><button class="btn sm ghost" data-act="copy" @click="copy">复制</button></h3>
          <pre class="prompt">{{ prompts.prompt }}</pre>
        </div>
        <div v-if="prompts.negative" class="block"><h3>负面提示词{{ prompts.suffix }}</h3><pre class="prompt">{{ prompts.negative }}</pre></div>
        <div v-if="roles" class="block"><h3>角色提示词</h3><pre class="prompt">{{ roles }}</pre></div>
        <div class="block"><h3>参数与模型</h3><Parameters :item="item" :index="S.imgIndex" /></div>
        <div class="block"><h3>所属账号</h3><OwnerRow :item="item" /></div>
        <div class="block"><button class="btn sm ghost" data-act="edit" :data-id="item.id" @click="open(item.id)">编辑全部字段</button></div>
      </div>
      <div class="review-actions">
        <div v-if="S.rejectOpen" class="reject-box" @keydown.esc.stop="cancelReject">
          <label class="field" for="rejectCustom" style="margin-bottom:6px">给投稿人的退回原因</label>
          <div class="reasons">
            <button v-for="one in REASONS" :key="one" :data-reason="one" :class="{on: S.rejectReason === one}" @click="S.rejectReason = one">{{ one }}</button>
          </div>
          <div class="reject-row">
            <input class="input" id="rejectCustom" v-model="reason" maxlength="200" placeholder="或填写具体原因">
            <button class="btn" data-act="reject-cancel" @click="cancelReject">取消</button>
            <button class="btn danger" data-act="reject-confirm" :disabled="!S.rejectReason.trim()" @click="decide('reject')">确认退回</button>
          </div>
        </div>
        <div class="actionbar">
          <button class="btn danger" data-act="reject" @click="S.rejectOpen ? cancelReject() : decide('reject')">退回 <kbd>R</kbd></button>
          <button class="btn" data-act="nsfw" @click="decide('nsfw')">{{ item.nsfw ? '取消 NSFW' : '标为 NSFW' }} <kbd>N</kbd></button>
          <span class="grow"></span>
          <button v-if="!originalStyle(item)" class="btn" data-act="feature" @click="decide('feature')">通过并精选 <kbd>F</kbd></button>
          <button v-if="suggestsNsfwZone(item) && item.owner" class="btn" data-act="zone-approve" @click="decide('zone-approve')">改投「NSFW 区」并通过</button>
          <button class="btn primary" data-act="approve" @click="decide('approve')">{{ originalStyle(item) || item.returnOnly ? '通过，仅作返图' : styleTarget(item) ? '通过，在绘集展示' : '通过' }} <kbd>A</kbd></button>
        </div>
      </div>
    </section>
  </div>
</template>

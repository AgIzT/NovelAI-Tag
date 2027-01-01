<script setup>
import { S, MOD, CATS, cover } from '../state.js';
import { byline, when } from '../ui.js';
import { isReturn, localModels, suggestsNsfwZone, originalStyle } from './parts.js';
import { openSub, batchDo } from './review.js';
import { MERGE_LIMIT } from './merge-dialog.js';
import Photo from '../shared/Photo.vue';
import PickButton from './PickButton.vue';
import PickOriginal from './PickOriginal.vue';
import { stageSelected } from './picks.js';

defineProps({ items: Array });
const BATCH = {
  pending: [['approve', '通过'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  approved: [['merge', '合并为套图'], ['unpublish', '下架'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  hidden: [['publish', '恢复上架'], ['reject', '退回'], ['move', '移动分类'], ['delete', '删除']],
  rejected: [['publish', '公开'], ['move', '移动分类'], ['delete', '删除']],
  deleted: [['restore', '恢复'], ['purge', '永久删除']],
};

function move(event) {
  if (event.target.value) batchDo('move', event.target.value);
  event.target.value = '';
}
</script>

<template>
  <div class="grid">
    <div v-for="s in items" :key="s.id" class="tile" :class="{sel: S.selected.has(s.id)}" :data-open="s.id"
         role="button" tabindex="0" @click="openSub(s.id)" @keydown.enter.self.prevent="openSub(s.id)" @keydown.space.self.prevent="openSub(s.id)">
      <input type="checkbox" class="tile-check" :data-check="s.id" :value="s.id" v-model="S.selected"
             :disabled="!!s.mergeLocked" :title="s.mergeLocked ? '到套图详情里拆回' : undefined"
             :aria-label="'选择「' + s.title + '」'" @click.stop>
      <div class="art-cover">
        <Photo :image="cover(s)" />
        <PickButton v-if="S.reviewTab === 'approved'" :item="s" />
        <span v-if="s.images.length > 1" class="art-count">{{ s.images.length }} 张</span>
      </div>
      <b>{{ s.title }}</b><small>{{ byline(s) }} · {{ when(s.createdAt) }}</small>
      <div class="chips">
        <span v-if="S.reviewTab === 'pending' && MOD[s.moderation?.decision]" class="chip" :class="MOD[s.moderation.decision][1]">{{ MOD[s.moderation.decision][0] }}</span>
        <span v-if="s.returnOnly" class="chip accent">仅作返图</span>
        <span v-else-if="originalStyle(s)" class="chip accent">原配方 · 仅作返图</span>
        <span v-else-if="isReturn(s)" class="chip accent">返图</span>
        <span v-if="suggestsNsfwZone(s)" class="chip amber">建议改投 NSFW 区</span>
        <span v-if="S.reviewTab === 'pending' && s.appeal" class="chip accent">作者请求复审</span>
        <span v-if="S.picks.has(s.id)" class="chip amber">{{ S.picks.get(s.id).featured ? '待加入精选' : '待移出精选' }}</span>
        <span v-else-if="s.featured" class="chip accent">精选</span>
        <PickOriginal v-if="S.reviewTab === 'approved' || S.reviewTab === 'pending'" :item="s" />
        <span v-if="s.merge" class="chip accent">套图 · {{ s.merge.sources.length + 1 }} 篇合并</span>
        <span v-else-if="s.mergedInto" class="chip">已合并</span>
        <span v-if="s.nsfw" class="chip red">NSFW</span>
        <span v-for="model in localModels(s)" :key="model" class="chip">{{ model }}</span>
        <span v-if="!s.owner && S.reviewTab === 'approved'" class="chip">未关联账号</span>
        <span v-if="s.publicReason && S.reviewTab === 'rejected'" class="chip red">{{ s.publicReason }}</span>
      </div>
    </div>
  </div>
  <div v-if="S.selected.size" class="batchbar">
    <b>已选 {{ S.selected.size }} 篇</b><span class="grow"></span>
    <template v-if="S.reviewTab === 'approved'">
      <button class="btn ui-press" data-batch="feature" @click="stageSelected(true)">加入精选</button>
      <button class="btn ui-press" data-batch="unfeature" @click="stageSelected(false)">移出精选</button>
    </template>
    <template v-for="[action, label] in BATCH[S.reviewTab]" :key="action">
      <select v-if="action === 'move'" class="select" data-batch-move aria-label="移动分类" @change="move">
        <option value="">移动分类</option><option v-for="cat in CATS" :key="cat">{{ cat }}</option>
      </select>
      <button v-else-if="action === 'merge'" class="btn" data-batch="merge" :disabled="S.selected.size < 2 || S.selected.size > MERGE_LIMIT"
              :title="`选 2 到 ${MERGE_LIMIT} 篇`" @click="batchDo(action)">{{ label }}</button>
      <button v-else class="btn" :class="{danger: ['delete', 'purge', 'reject'].includes(action)}"
              :data-batch="action" @click="batchDo(action)">{{ label }}</button>
    </template>
    <button class="btn ghost" data-act="clear-sel" @click="S.selected.clear()">取消选择</button>
  </div>
</template>

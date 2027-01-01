<script setup>
import { computed, ref, watch, nextTick } from 'vue';
import { S, STATUS, CATS, sub, cover } from '../state.js';
import { byline, day, when } from '../ui.js';
import { bus } from '../bus.js';
import { imageFileLabel, openOriginal } from '../media.js';
import { drawerAct, saveEdits, close, actsFor, canSplit, split, splitting } from './drawer.js';
import { promptsFor, styleTarget, originalStyle } from './parts.js';
import EntryPicker from './EntryPicker.vue';
import PickOriginal from './PickOriginal.vue';
import Photo from '../shared/Photo.vue';
import Icon from '../shared/Icon.vue';
import OwnerRow from '../shared/OwnerRow.vue';
import Parameters from '../shared/Parameters.vue';
import ModerationNote from '../shared/ModerationNote.vue';
import ReturnNote from '../shared/ReturnNote.vue';
import DuplicateNote from '../shared/DuplicateNote.vue';
import { MODEL_GROUPS, isKnownModel, modelChoiceLabel } from '@site/community/constants.js';

const panel = ref(null);
const s = computed(() => sub(S.drawerId));
const draft = computed(() => S.drawerDraft);
const locked = computed(() => {
  const item = s.value;
  if (item.authorUid) return '跟随账号 #' + item.authorUid + ' 的资料，作者在账号里改';
  if (item.anonymizedAt) return '作者注销时已转匿名，署名和主页不能再改';
  return item.anonymous ? '作者选了匿名投稿，署名和主页不能改' : '';
});
const image = computed(() => s.value.images[draft.value.coverIndex] || cover(s.value));
const suffix = computed(() => promptsFor(s.value, 0).suffix);
const flags = { featured: '精选', nominate: '待入典', nsfw: 'NSFW' };
let previous;
watch(() => S.drawerId, (id, old) => {
  if (id) {
    if (!old) previous = document.activeElement;
    nextTick(() => panel.value?.focus({ preventScroll: true }));
  } else if (previous?.isConnected) previous.focus({ preventScroll: true });
});
watch(s, item => { if (!item && S.drawerId) close(); });
// 点下保存精选后立刻打开详情，失败回滚也要跟上。只同步未手动修改的勾选框。
watch(() => !!s.value?.featured, (value, before) => {
  if (draft.value?.featured === before) draft.value.featured = value;
});
</script>

<template>
  <div class="drawer-mask" id="drawerMask" :class="{ show: !!s }" @click="close"></div>
  <aside ref="panel" class="drawer" id="drawer" :class="{show: !!s}" :inert="!s" tabindex="-1" aria-label="投稿详情">
    <template v-if="s && draft">
      <div class="drawer-head"><b>{{ s.title }}</b><span class="chip">{{ STATUS[s.status] || s.status }}</span>
        <button class="btn sm ghost" data-act="drawer-close" aria-label="关闭" @click="close">关闭 <kbd>Esc</kbd></button>
      </div>
      <div class="drawer-body" :key="s.id">
        <div class="drawer-summary">
          <button type="button" class="drawer-photo" data-act="drawer-original" :aria-label="'查看' + imageFileLabel(image)" :disabled="!image?.file"
                  @click="openOriginal(image, s.title)">
            <Photo :image="image" eager />
            <span v-if="image?.file"><Icon name="external" />{{ imageFileLabel(image) }}</span>
          </button>
          <div>
            <b>{{ byline(s) }}</b>
            <div class="meta">{{ day(s.createdAt) }} · {{ s.images.length }} 张<PickOriginal :item="s" /></div>
            <div class="drawer-flags">
              <label class="check" v-for="(label, field) in flags" :key="field">
                <input type="checkbox" :data-draft="field" v-model="draft[field]" :disabled="field === 'featured' && (draft.returnOnly || S.picks.has(s.id))">{{ label }}
              </label>
            </div>
            <small v-if="S.picks.has(s.id)" class="draft-note">待{{ S.picks.get(s.id).featured ? '加入' : '移出' }}精选，请在精选改动中保存。</small>
          </div>
        </div>
        <div v-if="s.images.length > 1" class="block">
          <h3>封面 · 第 {{ draft.coverIndex + 1 }} 张</h3>
          <div class="cover-pick">
            <button v-for="(one, index) in s.images" :key="index" class="ui-press" type="button" :data-cover="index"
                    :class="{on:index === draft.coverIndex}" :aria-pressed="index === draft.coverIndex" :aria-label="'选第 ' + (index+1) + ' 张做封面'"
                    @click="draft.coverIndex = index"><Photo :image="one" /></button>
          </div>
        </div>
        <div v-if="s.merge" class="block">
          <div class="note plain"><b>由 {{ s.merge.sources.length + 1 }} 篇合并</b>：{{ when(s.merge.at) }}，并进了<template v-for="one in s.merge.sources" :key="one.id">「{{ one.title || one.id }}」</template></div>
        </div>
        <div v-else-if="s.mergedInto" class="block">
          <div class="note plain"><b>已合并到「{{ s.mergedInto.title || s.mergedInto.id }}」</b>：{{ when(s.mergedInto.at) }}。
            <template v-if="s.mergeLocked">要恢复这篇，到那张套图点「拆回」。
              <button class="btn sm ghost" :data-open="s.mergedInto.id" @click="bus.openSub(s.mergedInto.id)">打开套图</button>
            </template>
            <template v-else>那张套图已经拆回或永久删除，这篇可以照常恢复。</template>
          </div>
        </div>
        <div v-if="s.withdrawnAt" class="block"><div class="note amber"><b>作者已撤回</b>：{{ when(s.withdrawnAt) }}</div></div>
        <div v-if="s.publicReason" class="block"><div class="note" :class="s.status === 'rejected' ? 'red' : 'plain'">
          <b>{{ s.status === 'rejected' ? '退回原因' : '之前的退回原因' }}</b>：{{ s.publicReason }}</div></div>
        <div v-if="s.adminNote" class="block"><div class="note plain"><b>管理备注</b>：{{ s.adminNote }}</div></div>
        <ReturnNote v-if="s.status === 'pending' || s.refEntry || styleTarget(s)" :item="s" />
        <div v-if="!originalStyle(s) && (styleTarget(s, draft.refEntry) || draft.returnOnly)" class="block">
          <label class="field">展示范围
            <select class="select" data-draft="returnOnly" v-model="draft.returnOnly">
              <option :value="false">在绘集展示</option>
              <option :value="true" :disabled="draft.featured || S.picks.get(s.id)?.featured">仅作返图</option>
            </select>
          </label>
          <small v-if="draft.returnOnly" class="muted">保留词条返图、作者主页和分享链接，不进入绘集列表。</small>
          <small v-else-if="draft.featured || S.picks.get(s.id)?.featured" class="muted">取消精选后可改为仅作返图。</small>
        </div>
        <template v-if="s.status === 'pending'">
          <div class="block"><ModerationNote :item="s" /></div><DuplicateNote :item="s" />
        </template>
        <div class="block"><h3>所属账号</h3><OwnerRow :item="s" /></div>
        <div class="block">
          <h3>作品信息</h3>
          <div class="form-grid">
            <label class="field full">标题<input class="input" data-draft="title" v-model="draft.title"></label>
            <label class="field">投稿人<input class="input" data-draft="submitter" v-model="draft.submitter" :disabled="!!locked" :title="locked || undefined"></label>
            <label class="field">主页链接<input class="input" data-draft="authorUrl" v-model="draft.authorUrl" :disabled="!!locked" :title="locked || undefined"></label>
            <label class="field">分类<select class="select" data-draft="category" v-model="draft.category">
              <option v-for="cat in CATS" :key="cat">{{ cat }}</option>
            </select></label>
            <label class="field">标签（逗号分隔）<input class="input" data-draft="tags" v-model="draft.tags"></label>
            <label class="field full">作品说明<textarea class="textarea" data-draft="comment" v-model="draft.comment"></textarea></label>
            <label class="field full">正向提示词{{ suffix }}<textarea class="textarea mono" data-draft="prompt" v-model="draft.prompt"></textarea></label>
            <label class="field full">负面提示词{{ suffix }}<textarea class="textarea mono" data-draft="negative" v-model="draft.negative"></textarea></label>
            <EntryPicker v-if="!originalStyle(s)" v-model="draft.refEntry" />
            <label class="field full">管理备注<textarea class="textarea" data-draft="adminNote" v-model="draft.adminNote"></textarea></label>
          </div>
        </div>
        <div class="block">
          <h3>参数与模型</h3>
          <div v-for="(_, index) in s.images" :key="index" :style="{ marginTop: index ? '10px' : '0' }">
            <small v-if="s.images.length > 1" class="muted">第 {{ index + 1 }} 张</small>
            <Parameters :item="s" :index="index" />
            <label class="field" style="margin-top:6px">改正模型<select class="select" :data-model="index" v-model="draft.models[index]">
              <option value="">没有模型</option>
              <option v-if="draft.models[index] && !isKnownModel(draft.models[index])">{{ draft.models[index] }}</option>
              <optgroup v-for="group in MODEL_GROUPS" :key="group.id" :label="group.label">
                <option v-for="model in group.models" :key="model" :value="model">{{ modelChoiceLabel(model) }}</option>
              </optgroup>
            </select></label>
          </div>
        </div>
      </div>
      <div class="drawer-foot">
        <button v-for="[key,label,tone] in actsFor(s)" :key="key" class="btn" :class="tone" :data-dact="key"
                :disabled="splitting" @click="drawerAct(key)">{{ key === 'approve' && draft.returnOnly ? '通过，仅作返图' : label }}</button>
        <button v-if="canSplit(s)" class="btn" data-act="drawer-split" :disabled="splitting" @click="split(s)">拆回</button>
        <span class="grow"></span>
        <button class="btn primary" data-act="drawer-save" :disabled="splitting" @click="saveEdits(s)">保存修改</button>
      </div>
    </template>
  </aside>
</template>

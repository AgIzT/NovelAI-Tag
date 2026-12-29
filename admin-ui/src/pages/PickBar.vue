<script setup>
import { computed, ref, watchEffect, watch } from 'vue';
import { S, cover } from '../state.js';
import { byline } from '../ui.js';
import { canPick, changes, reconcilePicks, savePicks } from './picks.js';
import Icon from '../shared/Icon.vue';
import Modal from '../shared/Modal.vue';
import Photo from '../shared/Photo.vue';
import PickPreview from './PickPreview.vue';
import PickOriginal from './PickOriginal.vue';

const review = ref(false);
const discard = ref(false);
const preview = ref(null);
const visible = computed(() => ['overview', 'plaza'].includes(S.page) || (S.page === 'review' && S.reviewTab === 'approved' && !S.selected.size));
const groups = computed(() => [true, false].map(featured => ({
  featured, label: featured ? '加入' : '移出', rows: changes.value.filter(row => row.featured === featured),
})).filter(group => group.rows.length));
const failures = computed(() => changes.value.filter(row => row.error).length);
const blocked = computed(() => changes.value.some(row => !canPick(row.item)));
watchEffect(reconcilePicks);
watch([visible, () => S.picks.size, preview], ([show, n, looking]) => {
  if (!show || (!n && !looking)) {
    review.value = discard.value = false;
    preview.value = null;
  }
});
function showPreview(id) {
  preview.value = { id, ids: groups.value.flatMap(group => group.rows.map(row => row.id)) };
}
function save() {
  if (blocked.value) return;
  review.value = false;
  savePicks();
}
</script>

<template>
  <div v-if="visible && S.picks.size" class="pick-bar" aria-label="精选草稿">
    <div class="pick-summary" aria-live="polite">
      <Icon name="star" /><strong>精选改动</strong>
      <span v-for="group in groups" :key="group.label">{{ group.label }} {{ group.rows.length }}</span>
      <span v-if="failures" class="pick-error">{{ failures }} 篇未保存</span>
    </div>
    <button class="btn ghost ui-press" data-picks-clear @click="discard = true">重置</button>
    <button class="btn ui-press" data-picks-review @click="review = true">复核改动</button>
    <button class="btn primary ui-press" data-picks-save :disabled="blocked" @click="save">保存精选</button>
  </div>
  <Modal v-if="review" class="pick-review" title="复核精选改动" :style="{ '--review-cols': Math.max(2, Math.min(5, S.picks.size)) }" @close="review = false">
    <div class="dlg-body change-list">
      <template v-for="group in groups" :key="group.label">
        <div v-for="{ id, item, error } in group.rows" :key="id" class="change" :class="{removing: !group.featured}">
          <button v-if="item" class="change-image" @click="showPreview(id)">
            <Photo :image="cover(item)" />
            <span class="art-change"><Icon :name="group.featured ? 'plus' : 'minus'" />{{ group.label }}</span>
            <b :title="item.title"><PickOriginal :item="item" />{{ item.title }}</b>
          </button>
          <div class="change-line">
            <small v-if="item">{{ byline(item) }}</small>
            <button class="btn sm ghost ui-press" :aria-label="'撤销「' + (item?.title || id) + '」'" :data-undo="id" @click="S.picks.delete(id)">
              <Icon name="undo" />撤销
            </button>
          </div>
          <span v-if="error" class="pick-error">{{ error }}</span>
        </div>
      </template>
    </div>
    <template #footer>
      <button class="btn ui-press" @click="review = false">继续挑选</button>
      <button class="btn primary ui-press" data-confirm-picks :disabled="blocked" @click="save">保存精选（{{ S.picks.size }}）</button>
    </template>
  </Modal>
  <PickPreview v-if="preview" :ids="preview.ids" :start="preview.id" @close="preview = null" @edit="review = false" />
  <Modal v-if="discard" title="重置精选改动" @close="discard = false">
    <div class="dlg-body">丢弃这 {{ S.picks.size }} 篇尚未保存的改动？已经公开的精选保持原样。</div>
    <template #footer>
      <button autofocus class="btn ui-press" @click="discard = false">取消</button>
      <button class="btn danger ui-press" @click="S.picks.clear()">确认重置</button>
    </template>
  </Modal>
</template>

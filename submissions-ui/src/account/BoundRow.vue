<script setup>
import { nextTick, onMounted, onScopeDispose, ref, shallowRef } from 'vue';
import { toastLoadFailure } from '@site/app/page-version.js';
import { panelLanguage } from '../panel-language.js';
import { useAccount } from './context.js';

// 2026 合订本的小卡。查询失败或没有卡时整栏不出现。
const { uiText, uiMsg } = panelLanguage('account');
const host = useAccount();
const card = shallowRef(null), art = [], opening = ref(false);
let active = true;
onScopeDispose(() => { active = false; });

onMounted(async () => {
  try {
    const found = await host.bound();
    if (!active || !found) return;
    card.value = found;
    const [images] = await Promise.all([found.thumbs(), nextTick()]);
    if (active) images.forEach((image, i) => art[i]?.replaceChildren(image));
  } catch (error) { console.warn('[bound] 合订本小卡没能显示', error); }
});

function place({ page, works }) {
  if (!works.length) return uiMsg('第 {0} 页', page);
  return page ? uiMsg('第 {0} 页 · 投稿 {1} 篇', page, works.length) : uiMsg('投稿 {0} 篇', works.length);
}

async function open(event) {
  if (opening.value) return;
  opening.value = true;
  // 大卡关掉才算结束，等待标记只留到卡出现。
  try { await card.value.open(event.currentTarget, () => { opening.value = false; }); }
  catch (error) { void toastLoadFailure(error, uiText('合订本暂时打不开，请稍后重试')); }
  finally { opening.value = false; }
}
</script>

<template>
  <section v-if="card" class="acct-section">
    <button class="acct-bound ui-press" type="button" data-bound-open :aria-busy="opening || undefined" @click="open">
      <span v-for="(item, i) in card.cards" :key="item.kind" :ref="el => { art[i] = el; }" class="acct-bound-art" aria-hidden="true"></span>
      <span class="acct-bound-copy"><b>{{ uiText('2026 合订本') }}</b><small>{{ place(card) }}</small></span>
      <span v-if="opening" class="ui-loader" aria-hidden="true"></span>
      <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
    </button>
  </section>
</template>

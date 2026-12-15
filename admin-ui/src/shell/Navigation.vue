<script setup>
import { computed } from 'vue';
import { S, D } from '../state.js';

const emit = defineEmits(['theme', 'keys', 'logout']);
const counts = computed(() => {
  const o = D.overview;
  return {
    review: (o?.submissions.counts.pending || 0) + (o?.submissions.amendments || 0),
    feedback: o?.feedback.unread || 0,
    birthday: o?.birthday.counts.held || 0,
  };
});
</script>

<template>
  <nav class="rail" aria-label="后台导航">
    <div class="brand"><span class="brand-mark">典</span><span><b>法典图鉴后台</b><small>共创广场 · 反馈 · 账号</small></span></div>
    <div class="rail-group">日常</div>
    <a class="nav" href="#overview" data-nav="overview" :class="{on: S.page === 'overview'}" :aria-current="S.page === 'overview' ? 'page' : undefined"><svg viewBox="0 0 24 24"><path d="M4 13h6V4H4zm10 7h6v-9h-6zM4 20h6v-3H4zm10-13h6V4h-6z"/></svg><span>总览</span></a>
    <a class="nav" href="#review" data-nav="review" :class="{on: S.page === 'review'}" :aria-current="S.page === 'review' ? 'page' : undefined"><svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="m9 12 2 2 4-4"/></svg><span>投稿审核</span><b data-count="review" v-show="counts.review" :class="{ hot: D.overview?.submissions.hold }">{{ counts.review }}</b></a>
    <a class="nav" href="#ai" data-nav="ai" :class="{on: S.page === 'ai'}" :aria-current="S.page === 'ai' ? 'page' : undefined"><svg viewBox="0 0 24 24"><rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9.5 13h.01M14.5 13h.01M2.5 13h2.5M19 13h2.5"/></svg><span>机审结果</span></a>
    <a class="nav" href="#feedback" data-nav="feedback" :class="{on: S.page === 'feedback'}" :aria-current="S.page === 'feedback' ? 'page' : undefined"><svg viewBox="0 0 24 24"><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/></svg><span>反馈</span><b data-count="feedback" v-show="counts.feedback">{{ counts.feedback }}</b></a>
    <div class="rail-group">管理</div>
    <a class="nav" href="#accounts" data-nav="accounts" :class="{on: S.page === 'accounts'}" :aria-current="S.page === 'accounts' ? 'page' : undefined"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg><span>账号</span></a>
    <a class="nav" href="#plaza" data-nav="plaza" :class="{on: S.page === 'plaza'}" :aria-current="S.page === 'plaza' ? 'page' : undefined"><svg viewBox="0 0 24 24"><path d="m12 3 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/></svg><span>广场运营</span></a>
    <a class="nav" href="#birthday" data-nav="birthday" :class="{on: S.page === 'birthday'}" :aria-current="S.page === 'birthday' ? 'page' : undefined"><svg viewBox="0 0 24 24"><path d="M4 21h16M5 21v-8h14v8M12 13V9M12 6.5c-1-1-1-2.2 0-3.5 1 1.3 1 2.5 0 3.5z"/></svg><span>生日留言</span><b data-count="birthday" v-show="counts.birthday">{{ counts.birthday }}</b></a>
    <a class="nav" href="#settings" data-nav="settings" :class="{on: S.page === 'settings'}" :aria-current="S.page === 'settings' ? 'page' : undefined"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg><span>设置</span></a>
    <div class="rail-foot">
      <a class="nav" aria-label="打开共创广场" href="/?c=community" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg><span>打开共创广场</span></a>
      <button class="nav" type="button" aria-label="深浅色" data-act="theme" @click="emit('theme')"><svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg><span>深浅色</span></button>
      <button class="nav" type="button" aria-label="快捷键" data-act="keys" @click="emit('keys')"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/></svg><span>快捷键</span></button>
      <button class="nav" type="button" aria-label="退出" data-act="logout" @click="emit('logout')"><svg viewBox="0 0 24 24"><path d="M10 17l5-5-5-5M15 12H3M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/></svg><span>退出</span></button>
    </div>
  </nav>
</template>

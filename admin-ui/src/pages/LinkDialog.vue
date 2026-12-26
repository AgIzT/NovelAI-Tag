<script setup>
import { computed, ref, watch, nextTick } from 'vue';
import { STATUS, sub } from '../state.js';
import { accountLabel, day, byline } from '../ui.js';
import { link, find, filter, pick, confirmLink, close } from './link-dialog.js';
import Modal from '../shared/Modal.vue';
import Photo from '../shared/Photo.vue';

const search = ref(null);
const posts = computed(() => link.from === 'account');
const account = computed(() => link.account);
const title = computed(() => posts.value ? '关联投稿到 ' + accountLabel(account.value)
  : '关联「' + (sub(link.subId)?.title || '') + '」到账号');
const ready = computed(() => !!link.picked.size && account.value && !account.value.deleting && !link.searching);
watch(() => link.step, value => { if (value === 1) nextTick(() => search.value?.focus()); });
</script>

<template>
  <Modal v-if="link.active" id="linkDialog" class="link" :title="title" @close="close">
    <div class="dlg-body" :key="link.step">
      <template v-if="link.step === 1">
        <form @submit.prevent="find">
          <input class="input" ref="search" :id="posts ? 'linkQ' : 'linkAccQ'" v-model="link.query" autocomplete="off" autofocus
                 :placeholder="posts ? '标题、投稿人或投稿编号' : '名称、UID 或邮箱'" :aria-label="posts ? '标题、投稿人或投稿编号' : '名称、UID 或邮箱'"
                 style="margin-bottom:8px" @input="!$event.isComposing && filter()">
        </form>
        <p v-if="link.error" role="alert">{{ posts ? '投稿' : '账号' }}没有读出来：{{ link.error }}</p>
        <div v-else-if="link.searching" class="empty" role="status">正在读取…</div>
        <div v-else-if="!link.rows.length" class="empty">没有匹配的{{ posts ? '投稿' : '账号' }}。</div>
        <template v-else-if="posts">
          <label v-for="s in link.rows" :key="s.id" class="pick" :class="{off: s.owner}">
            <span v-if="s.owner" style="width:16px"></span>
            <input v-else type="checkbox" :data-pick="s.id" :checked="link.picked.has(s.id)" @change="pick(s, $event.target)">
            <Photo :image="s.cover" />
            <div><b>{{ s.title }}</b><small>{{ byline(s) }} · 投稿于 {{ day(s.createdAt) }} · {{ STATUS[s.status] || '' }}</small></div>
            <span v-if="s.owner?.uid === account.uid" class="chip green">已在这个账号下</span>
            <span v-else-if="s.owner" class="chip">已在 UID {{ s.owner.uid ?? '?' }} 下</span>
          </label>
        </template>
        <template v-else>
          <label v-for="a in link.rows" :key="a.uid" class="pick" :class="{off: a.deleting}">
            <input type="radio" name="linkAcc" :data-pick-acc="a.uid" :checked="account?.uid === a.uid" :disabled="a.deleting" @change="link.account = a">
            <div><b :class="{muted: !a.named}">{{ a.name || '—' }}</b><small>UID {{ a.uid ?? '?' }} · {{ a.emailMasked }} · 注册于 {{ day(a.createdAt) }} · 名下 {{ a.owned }} 篇</small></div>
            <span v-if="a.deleting" class="chip amber">注销中，不能关联</span>
          </label>
          <p v-if="link.rows.length < link.total" class="muted">共 {{ link.total }} 个，显示前 {{ link.rows.length }} 个</p>
        </template>
      </template>
      <template v-else>
        <div class="confirm-sum">把 <b>{{ link.picked.size }} 篇</b>投稿关联到 <b>{{ accountLabel(account) }}</b>（{{ account.emailMasked }}）</div>
        <div v-for="s in link.picked.values()" :key="s.id" class="pick">
          <Photo :image="s.cover" /><div><b>{{ s.title }}</b><small>署名 {{ byline(s) }}{{ s.authorUrl ? ' · ' + s.authorUrl : '' }} · 投稿于 {{ day(s.createdAt) }}</small></div>
        </div>
        <p class="muted" style="font-size:13px">关联后投稿使用账号的名称、UID、头像和主页。该账号可以在「我的投稿」里编辑作品，包括更换图片、修改提示词，也可以撤回投稿。注销账号时按作者的选择撤回或转匿名。</p>
      </template>
    </div>
    <template #footer>
      <template v-if="link.step === 1">
        <span v-if="posts" class="muted" id="pickCount" style="margin-right:auto">已选 {{ link.picked.size }} 篇</span>
        <button class="btn" @click="close">取消</button>
        <button class="btn primary" data-act="link-next" :disabled="!ready" @click="link.step = 2">下一步</button>
      </template>
      <template v-else>
        <button class="btn" data-act="link-back" @click="link.step = 1">上一步</button>
        <button class="btn primary" data-act="link-confirm" @click="confirmLink">确认关联</button>
      </template>
    </template>
  </Modal>
</template>

<script setup>
import { computed, ref, watch, onMounted } from 'vue';
import { S, D, STATUS, VIA } from '../state.js';
import { day, when, byline } from '../ui.js';
import { bus } from '../bus.js';
import { loading, lookup, back, filterAccounts, searchNow, loadAccounts, unlink } from './accounts.js';
import * as link from './link-dialog.js';
import { open as openUid } from './uid-dialog.js';
import Photo from '../shared/Photo.vue';

const stats = computed(() => D.overview?.accounts);
const list = computed(() => D.accounts);
const account = computed(() => D.account?.account);
const owned = computed(() => D.account?.submissions || []);
const search = ref(null);
watch(() => S.accountUid, uid => { if (!uid) search.value?.focus({ preventScroll: true }); }, { flush: 'post' });
onMounted(() => { if (document.activeElement === document.body) search.value?.focus({ preventScroll: true }); });
</script>

<template>
  <div class="stack">
    <section v-if="stats" class="card">
      <template v-if="stats.enabled">
        <div class="card-head"><h2>账号概况</h2></div>
        <div class="overview-strip">
          <div><b>{{ stats.registered }}</b><small>已注册</small></div>
          <div><b>{{ stats.mail.used }} / {{ stats.mail.cap }}</b><small>今日发信</small></div>
          <div><b>{{ stats.range ? stats.range.first + ' 起' : '—' }}</b><small>正式号段{{ stats.range ? ' · 余 ' + stats.range.remaining : '' }}</small></div>
          <div><b>{{ stats.linked }}</b><small>已关联投稿</small></div>
        </div>
      </template>
      <div v-else class="card-body muted">账号功能没有开启。</div>
    </section>

    <template v-if="S.accountUid">
      <div><button class="btn sm ghost" data-act="acc-back" @click="back">← 全部账号</button></div>
      <section v-if="!account" class="card">
        <div v-if="loading" class="card-body muted" role="status">正在查询…</div>
        <div v-else-if="S.accountMiss" class="card-body" role="alert">{{ S.accountMiss }}</div>
      </section>
      <template v-else>
        <section class="card acc-card">
          <span class="acc-uid">UID {{ account.uid ?? '?' }}</span>
          <div><b :class="{muted: !account.named}">{{ account.name || '—' }}</b><small>{{ account.emailMasked }} · 注册于 {{ day(account.createdAt) }}</small></div>
          <span class="chip dot" :class="account.deleting ? 'amber' : 'green'">{{ account.deleting ? '注销中' : '正常' }}</span>
          <button class="btn" data-act="change-uid" :disabled="account.deleting || account.uid == null"
                  :title="account.deleting ? '账号正在注销，不能改 UID' : undefined" @click="openUid">改 UID</button>
          <button class="btn primary" data-act="link-account" :disabled="account.deleting" :title="account.deleting ? '账号正在注销，不能关联' : undefined"
                  @click="link.open('account', account.uid)">关联投稿</button>
        </section>
        <section class="card">
          <div class="card-head"><h2>名下投稿</h2><span class="muted">{{ owned.length }} 篇</span></div>
          <div class="card-body acc-table">
            <table v-if="owned.length" class="tbl">
              <thead><tr><th></th><th>标题</th><th>状态</th><th>关联方式</th><th>关联时间</th><th></th></tr></thead>
              <tbody><tr v-for="s in owned" :key="s.id">
                <td><Photo :image="s.status === 'purged' ? null : s.cover" /></td>
                <td>
                  <template v-if="s.status === 'purged'">已永久删除的投稿（{{ s.id.slice(0, 8) }}）</template>
                  <template v-else><a href="#" :data-open="s.id" @click.prevent="bus.openSub(s.id)">{{ s.title }}</a>
                    <br><small class="muted">{{ byline(s) }} · 投稿于 {{ day(s.createdAt) }}</small>
                  </template>
                </td>
                <td>{{ s.status === 'purged' ? '已永久删除' : STATUS[s.status] || s.status }}{{ s.withdrawnAt ? ' · 已撤回' : '' }}</td>
                <td><span class="chip" :class="{accent: s.via === 'admin'}">{{ VIA[s.via] || s.via }}</span></td>
                <td>{{ s.linkedAt ? when(s.linkedAt) : '—' }}</td>
                <td style="text-align:right"><button class="btn sm danger" data-act="unlink" :data-id="s.id" :disabled="account.deleting"
                    :title="account.deleting ? '账号正在注销，等注销处理完再改' : undefined" @click="unlink(s.id)">解除关联</button></td>
              </tr></tbody>
            </table>
            <div v-else class="empty" style="padding:24px">没有关联的投稿。</div>
          </div>
        </section>
      </template>
    </template>

    <section v-else-if="list && list.enabled !== false" class="card">
      <div class="card-head"><h2>全部账号</h2><span v-if="list.loaded" class="muted">共 {{ list.total }} 个</span></div>
      <div class="card-body">
        <form class="acc-search" style="margin-bottom:10px" @submit.prevent="searchNow">
          <input class="input" id="accQ" ref="search" v-model="S.accountQ" placeholder="名称、UID 或邮箱" autocomplete="off"
                 aria-label="名称、UID 或邮箱" @input="!$event.isComposing && filterAccounts()">
          <button class="btn" type="submit">查询</button>
        </form>
        <div v-if="list.items.length" class="acc-table">
          <table class="tbl acc-list">
            <thead><tr><th>UID</th><th>名称</th><th>邮箱</th><th>注册时间</th><th>名下投稿</th><th></th></tr></thead>
            <tbody><tr v-for="a in list.items" :key="a.uid" :data-acc="a.uid" @click="lookup(a.uid)">
              <td class="mono">{{ a.uid ?? '?' }}</td>
              <td><a href="#" :data-acc="a.uid" :class="{muted: !a.named}" @click.prevent>{{ a.name || '—' }}</a></td>
              <td class="muted">{{ a.emailMasked }}</td><td>{{ day(a.createdAt) }}</td>
              <td>{{ a.owned ? a.owned + ' 篇' : '—' }}</td><td><span v-if="a.deleting" class="chip amber dot">注销中</span></td>
            </tr></tbody>
          </table>
        </div>
        <div v-if="list.error" class="more" role="alert">账号没有读出来：{{ list.error }} <button class="btn" @click="loadAccounts(list.more)">重试</button></div>
        <div v-else-if="list.loading" class="more muted" role="status">正在读取…</div>
        <div v-else-if="!list.items.length" class="empty">{{ list.q ? '没有匹配的账号。' : '还没有账号。' }}</div>
        <div v-else-if="list.nextOffset != null" class="more"><button class="btn" @click="loadAccounts(true)">加载更多</button></div>
      </div>
    </section>
  </div>
</template>

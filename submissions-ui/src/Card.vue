<script setup>
import { inject } from 'vue';
import Action from './Action.vue';
defineProps({ item: { type: Object, required: true } });
const { p, openDrawer, showEntry } = inject('submissions');
</script>

<template>
  <article class="compose-owner-record msb-card" :class="{ 'is-selected': p.drawerId === item.row.id, 'is-flash': p.flashes.has(item.row.id) }">
    <button type="button" class="msb-card-media" :data-ms-drawer="item.row.id" :aria-label="'查看《' + item.title + '》'"
      @click="openDrawer(item, $event.currentTarget)">
      <img v-if="item.thumb" class="compose-owner-thumb" loading="lazy" decoding="async" :src="item.thumb" alt="">
      <i v-else class="compose-owner-thumb placeholder" :class="{ 'is-nsfw-veil': item.hidden }" aria-hidden="true">{{ item.hidden ? 'NSFW' : '◇' }}</i>
      <em class="msb-media-status" :class="['state-' + (item.status || 'unknown'), { 'is-published': item.readable }]">
        <i class="msb-media-dot" aria-hidden="true"></i>{{ item.label }}
      </em>
      <span v-if="(p.catalog.zoneOpen && item.row.accountOwned && item.row.nsfw) || item.imageCount > 1" class="msb-media-badges">
        <span v-if="p.catalog.zoneOpen && item.row.accountOwned && item.row.nsfw" class="msb-media-pill is-nsfw">NSFW</span>
        <span v-if="item.imageCount > 1" class="msb-media-pill">{{ item.imageCount }} 图</span>
      </span>
    </button>
    <div class="msb-card-title-wrap"><h3 class="msb-card-title">{{ item.title }}</h3></div>
    <div class="msb-card-body">
      <div class="msb-card-meta">{{ item.meta }}</div>
      <div v-if="item.alert" class="msb-card-strip" :class="item.alert.cls">{{ item.alert.text }}</div>
    </div>
    <div class="msb-card-foot">
      <template v-if="item.status === 'withdrawn'">
        <Action v-if="item.mine.restorable" :item="item" action="restore" class="is-sm" :aria-label="'恢复《' + item.title + '》'">恢复</Action>
        <Action :item="item" action="dismiss" class="is-sm is-danger-ghost" :aria-label="'移除《' + item.title + '》'">移除</Action>
      </template>
      <template v-else>
        <Action v-if="!item.known" :item="item" action="refresh" class="is-sm" :disabled="p.refreshing">重新查询</Action>
        <Action v-else-if="item.status === 'rejected' && item.mine?.aiRejected" :item="item" action="appeal"
          class="is-primary is-sm" :aria-label="'请求人工复审《' + item.title + '》'">请求复审</Action>
        <Action v-else-if="item.canEdit" :item="item" action="edit" class="is-sm" :aria-label="'编辑《' + item.title + '》'">编辑</Action>
        <button v-if="item.readable" type="button" class="ui-press msb-btn is-sm" :data-my-submission-id="item.row.id"
          :aria-label="'查看《' + item.title + '》词条详情'" :aria-busy="p.opening === item.row.id" @click="showEntry(item.row.id)">详情 ↗</button>
        <button v-else type="button" class="ui-press msb-btn is-sm" :data-ms-drawer="item.row.id"
          @click="openDrawer(item, $event.currentTarget)">{{ item.canEdit ? '管理' : '查看' }}</button>
      </template>
    </div>
  </article>
</template>

<script setup>
import { CATS } from '../state.js';
import { day } from '../ui.js';
import Modal from '../shared/Modal.vue';
import Photo from '../shared/Photo.vue';
import { merge, images, columns, comparison, chooseCover, close, open, confirmMerge } from './merge-dialog.js';

const isCover = item => merge.value.cover.id === item.member.id && merge.value.cover.index === item.index;
</script>

<template>
  <Modal v-if="merge" id="dlg" class="merge" title="合并为套图" :busy="merge.busy" @close="close">
    <div class="dlg-body">
      <div v-if="merge.loading" class="empty" role="status">正在读取…</div>
      <template v-else-if="merge.data">
        <div v-if="merge.data.problems?.length" class="note red" role="alert">
          <b>不能合并</b><ul><li v-for="(problem, i) in merge.data.problems" :key="i">{{ problem }}</li></ul>
        </div>
        <div v-if="merge.data.notes?.length" class="note amber" :style="{marginTop:merge.data.problems?.length ? '10px' : '0'}">
          <b>合并前核对</b><ul><li v-for="(text, i) in merge.data.notes" :key="i">{{ text }}</li></ul>
        </div>
        <div class="confirm-sum" :style="{marginTop:merge.data.problems?.length || merge.data.notes?.length ? '10px' : '0'}">
          {{ merge.data.members.length }} 篇、{{ images.length }} 张合成一张套图，留下最早的「{{ merge.data.members[0].title }}」（{{ day(merge.data.members[0].createdAt) }}）。
          喜欢现在共 {{ merge.data.likes.total }} 个，同一台设备只算一个，合并后 {{ merge.data.likes.merged }} 个。
        </div>
        <h3 class="merge-h">封面</h3>
        <div class="merge-strip">
          <button v-for="(item, n) in images" :key="item.member.id + ':' + item.index" type="button" :class="{on: isCover(item)}"
                  :data-merge-cover="item.member.id + ':' + item.index" :aria-pressed="isCover(item)" :disabled="merge.busy"
                  :aria-label="'第 ' + (n + 1) + ' 张，来自「' + item.member.title + '」'" @click="chooseCover(item.member, item.index)">
            <Photo :image="item.image" /><small :title="item.member.title">{{ n + 1 }} · {{ item.member.title }}</small>
          </button>
        </div>
        <div class="form-grid" style="margin-top:12px" :inert="merge.busy">
          <label class="field full">标题<input class="input" data-merge="title" maxlength="60" v-model="merge.fields.title" @input="merge.touched.add('title')"></label>
          <label class="field">分类
            <select class="select" data-merge="category" v-model="merge.fields.category" @change="merge.touched.add('category')">
              <option v-for="cat in CATS" :key="cat">{{ cat }}</option>
            </select>
          </label>
          <label class="field">标签（逗号分隔）<input class="input" data-merge="tags" v-model="merge.fields.tags" @input="merge.touched.add('tags')"></label>
          <label class="field full">作品说明<textarea class="textarea" data-merge="comment" v-model="merge.fields.comment" @input="merge.touched.add('comment')"></textarea></label>
        </div>
        <p class="muted">标题、分类、标签、说明默认取封面所在那篇。</p>
        <h3 class="merge-h">各张参数</h3>
        <div class="merge-params-wrap">
          <table class="tbl merge-params">
            <thead><tr><th>张</th><th>来自</th><th v-for="(label, key) in columns" :key="key">{{ label }}</th><th>负面词</th><th>画师重合</th></tr></thead>
            <tbody>
              <tr v-for="(row, n) in comparison" :key="row.id">
                <td>{{ n + 1 }}</td><td class="clip">{{ row.title }}</td>
                <td v-for="(cell, i) in row.cells" :key="i" :class="{diff: cell.diff}">{{ cell.text }}</td>
                <td>{{ row.overlap }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted">和第 1 张不同的标红。画师重合按 artist: 开头的词算，写成「相同个数 / 两张合计个数」。</p>
        <p class="muted">另外几篇移到「已删除」并标「已合并」，作者在「我的投稿」里看到已合并。旧链接和收藏跳到这张套图。要撤销，在套图详情里点「拆回」。</p>
      </template>
    </div>
    <template #footer>
      <div v-if="merge.error" class="merge-error" role="alert">{{ merge.error }}</div>
      <button class="btn" data-act="dlg-close" :disabled="merge.busy" @click="close">取消</button>
      <button v-if="!merge.data && !merge.loading" class="btn primary" @click="open(merge.ids)">重新读取</button>
      <button v-else class="btn primary" data-act="merge-confirm" :disabled="!merge.data || merge.busy || !!merge.data.problems?.length || !merge.fields.title.trim()"
              @click="confirmMerge">{{ merge.busy ? '正在合并…' : '确认合并' }}</button>
    </template>
  </Modal>
</template>

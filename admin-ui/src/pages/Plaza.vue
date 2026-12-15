<script setup>
import { computed, ref, watch } from 'vue';
import { D, sub, cover, catOf } from '../state.js';
import { byline } from '../ui.js';
import { bus } from '../bus.js';
import { load, saveTopic, removeFlag } from './plaza.js';
import Photo from '../shared/Photo.vue';

const p = computed(() => D.plaza);
const flagged = field => computed(() => p.value[field].map(sub).filter(s => s?.status === 'approved' && s[field]));
const featured = flagged('featured');
const nominate = flagged('nominate');
const draft = ref({ title: '', tag: '' });
const dirty = ref(false);
watch(() => p.value?.topic, topic => {
  if (topic && !dirty.value) draft.value = { title: topic.title || '', tag: topic.tag || '' };
}, { immediate: true });
function save(clear = false) {
  const next = saveTopic(clear ? { title: '', tag: '' } : draft.value);
  if (next) {
    draft.value = { ...next };
    dirty.value = false;
  }
}
</script>

<template>
  <div v-if="p?.error" class="card empty" role="alert">
    没有读出来：{{ p.error }}<div class="more"><button class="btn" @click="load">重新读取</button></div>
  </div>
  <div v-else-if="!p?.loaded" class="card empty" role="status">正在读取…</div>
  <div v-else class="two">
    <section class="card">
      <div class="card-head">
        <h2>本期征集话题</h2><span class="grow"></span>
        <span class="chip" :class="{'green dot': p.topic.title}">{{ p.topic.title ? '进行中' : '未开启' }}</span>
      </div>
      <form class="card-body" data-form="topic" @submit.prevent="save()" @input="dirty = true">
        <div class="form-grid">
          <label class="field">广场横幅标题<input class="input" name="title" maxlength="80" v-model="draft.title" placeholder="雨夜光影"></label>
          <label class="field">投稿标签<input class="input" name="tag" maxlength="30" v-model="draft.tag" placeholder="雨夜光影"></label>
        </div>
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn danger" type="button" data-act="topic-clear" :disabled="!p.topic.title" @click="save(true)">关闭本期征集</button>
          <span style="flex:1"></span><button class="btn primary" type="submit">保存</button>
        </div>
        <p class="muted" style="font-size:12px;margin:10px 0 0">带这个标签的投稿：{{ p.topic.tag ? p.tagged : 0 }} 篇</p>
      </form>
    </section>
    <section class="card">
      <div class="card-head"><h2>精选</h2><span class="muted">{{ featured.length }} 篇</span></div>
      <div class="card-body">
        <div v-if="featured.length" class="feat-grid">
          <div v-for="s in featured" :key="s.id" class="feat">
            <Photo :image="cover(s)" /><span>{{ s.title }}</span>
            <button class="btn sm ghost" data-act="unfeature" :data-id="s.id" @click="removeFlag(s, 'featured')">取消精选</button>
          </div>
        </div>
        <div v-else class="empty" style="padding:20px">在投稿详情里勾「精选」，或审核时按 F。</div>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>待入典</h2><span class="grow"></span><span class="muted">{{ nominate.length }} 篇</span></div>
      <div class="card-body">
        <table v-if="nominate.length" class="tbl"><tbody>
          <tr v-for="s in nominate" :key="s.id">
            <td><Photo :image="cover(s)" /></td>
            <td><a href="#" :data-open="s.id" @click.prevent="bus.openSub(s.id)">{{ s.title }}</a><br><small class="muted">{{ byline(s) }} · {{ catOf(s) }}</small></td>
            <td style="text-align:right"><button class="btn sm ghost" data-act="unnominate" :data-id="s.id" @click="removeFlag(s, 'nominate')">移出</button></td>
          </tr>
        </tbody></table>
        <div v-else class="empty" style="padding:20px">在投稿详情里勾「待入典」。</div>
        <p class="muted" style="font-size:12px;margin:10px 0 0">收进静态法典用本机「共创精选入典」工具。</p>
      </div>
    </section>
  </div>
</template>

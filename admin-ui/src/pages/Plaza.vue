<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { D, S, CATS, sub, cover, catOf } from '../state.js';
import { byline, when } from '../ui.js';
import { pendingSaves } from '../queue.js';
import { GALLERY_SIZE, loadGallery, unnominate } from './plaza.js';
import { open as edit } from './drawer.js';
import Icon from '../shared/Icon.vue';
import Photo from '../shared/Photo.vue';
import PickButton from './PickButton.vue';
import PickOriginal from './PickOriginal.vue';
import PickPreview from './PickPreview.vue';
import TopicDialog from './TopicDialog.vue';

const tabs = [['', '全部作品'], ['unfeatured', '未精选'], ['featured', '已精选'], ['nominate', '待入典']];
const filter = S.plaza;
const p = computed(() => D.plaza);
const ids = computed(() => p.value.ids.filter(id => sub(id)?.status === 'approved' && !sub(id).withdrawnAt));
const items = computed(() => ids.value.map(sub));
const page = computed(() => Math.floor(filter.offset / GALLERY_SIZE) + 1);
const pages = computed(() => Math.max(1, Math.ceil(p.value.total / GALLERY_SIZE)));
const topicOpen = ref(false);
const preview = ref('');
const compact = ref(false);
const grid = ref(null);
const term = ref(filter.q);
const saving = computed(pendingSaves);
let timer;
try { compact.value = localStorage.getItem('fadian-pick-grid') === 'small'; } catch {}
function resize(small) {
  compact.value = small;
  try { localStorage.setItem('fadian-pick-grid', small ? 'small' : 'large'); } catch {}
}

function search() {
  clearTimeout(timer);
  filter.q = term.value.trim();
  filter.offset = 0;
  window.scrollTo(0, 0);
  loadGallery();
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(search, 280);
}
function reset() {
  term.value = filter.flag = filter.nsfw = filter.category = filter.original = '';
  search();
}
async function turn(step, fromPreview = false) {
  const offset = filter.offset;
  if (p.value.loading || page.value + step < 1 || page.value + step > pages.value) return;
  filter.offset += step * GALLERY_SIZE;
  if (!fromPreview) window.scrollTo(0, 0);
  await loadGallery({ refresh: fromPreview });
  if (p.value?.error && fromPreview) filter.offset = offset;
}
function jump(event) {
  const next = Number(event.target.value);
  if (next !== page.value) turn(next - page.value);
}
function finishPreview(id) {
  preview.value = '';
  nextTick(() => {
    const target = Array.from(grid.value?.querySelectorAll('[data-preview]') || []).find(el => el.dataset.preview === id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  });
}

// 保存结束后重读当前页，刷新全库计数，保持看图位置。草稿阶段不重排卡片。
watch(saving, n => { if (!n && S.page === 'plaza') loadGallery({ refresh: true }); });
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div class="plaza">
    <div class="toolbar gallery-head">
      <div class="tabs" role="group" aria-label="精选筛选">
        <button v-for="[flag, name] in tabs" :key="flag" class="tab ui-press" :data-gallery="flag || 'all'"
                :class="{on: filter.flag === flag}" :aria-pressed="filter.flag === flag" @click="filter.flag = flag; search()">
          {{ name }}<b>{{ p.groups[flag || 'all'] }}</b>
        </button>
      </div>
      <span class="grow"></span>
      <div v-if="pages > 1" class="page-jump">
        <button class="tool ui-press" :disabled="p.loading || page <= 1" aria-label="上一页作品" @click="turn(-1)"><Icon name="prev" /></button>
        <label>
          {{ page }} / {{ pages }}
          <select :value="page" aria-label="跳到第几页" :disabled="p.loading" @change="jump">
            <option v-for="i in pages" :key="i" :value="i">第 {{ i }} 页</option>
          </select>
        </label>
        <button class="tool ui-press" :disabled="p.loading || page >= pages" aria-label="下一页作品" @click="turn(1)"><Icon name="next" /></button>
      </div>
      <button class="btn ui-press topic-trigger" data-act="topic" aria-label="征集话题" :title="p.topic?.title || '管理征集话题'" @click="topicOpen = true">
        <Icon name="topic" />征集话题<i v-if="p.topic?.title"></i>
      </button>
    </div>
    <div class="toolbar gallery-controls">
      <div class="gallery-find">
        <label class="gallery-query">
          <Icon name="search" />
          <input type="search" class="input" maxlength="80" v-model="term" placeholder="搜索作品、标签或提示词" aria-label="搜索公开作品"
                 @input="!$event.isComposing && schedule()" @keydown.enter="!$event.isComposing && search()">
        </label>
        <button class="btn ui-press gallery-original" type="button" :aria-pressed="!!filter.original"
                title="套图须每张都含已验证的生成参数" @click="filter.original = filter.original ? '' : '1'; search()">
          <Icon :name="filter.original ? 'check' : 'image'" />仅看原图
        </button>
      </div>
      <select class="select" v-model="filter.category" aria-label="作品分类" @change="search">
        <option value="">全部分类</option><option v-for="cat in CATS" :key="cat">{{ cat }}</option>
      </select>
      <select class="select" v-model="filter.nsfw" aria-label="作品分区" @change="search">
        <option value="">全部分区</option><option value="sfw">常规</option><option value="nsfw">NSFW</option>
      </select>
      <span class="grow"></span>
      <select class="select" v-model="filter.sort" aria-label="作品排序" @change="search">
        <option value="published">最新公开</option><option value="oldest">最早公开</option>
        <option v-if="D.overview.likes.available" value="likes">最多喜欢</option>
      </select>
      <div class="seg density" aria-label="图片大小" role="group">
        <button class="ui-press" aria-label="大图" title="大图" :aria-pressed="!compact" :class="{on: !compact}" @click="resize(false)"><Icon name="large" /></button>
        <button class="ui-press" aria-label="紧凑" title="紧凑" :aria-pressed="compact" :class="{on: compact}" @click="resize(true)"><Icon name="small" /></button>
      </div>
    </div>
    <p v-if="filter.flag === 'nominate'" class="nomination-note">在投稿详情里勾选「待入典」，再用本机「共创精选入典」工具收录。这里的星标只影响社区绘集精选。</p>
    <div v-if="p.error" class="note amber gallery-error" role="alert">
      {{ p.loaded ? '刷新失败，仍显示上次的作品。' : '作品没有读出来。' }}{{ p.error }}
      <button class="btn sm ui-press" @click="loadGallery({refresh: p.loaded})">重新读取</button>
    </div>
    <div v-if="!p.loaded && !p.error" class="gallery-grid skeleton" :class="{dense: compact}" role="status" aria-label="正在读取作品">
      <span v-for="i in 6" :key="i"></span>
    </div>
    <div v-else-if="p.loaded && !items.length" class="card empty">
      <Icon name="image" /><p>{{ filter.flag === 'featured' && !p.groups.featured ? '还没有符合条件的精选作品。' : '没有符合条件的作品。' }}</p>
      <button v-if="filter.flag || filter.q || filter.category || filter.nsfw || filter.original" class="btn ui-press" @click="reset">查看全部作品</button>
    </div>
    <div v-else-if="p.loaded" class="gallery-grid" ref="grid" :class="{dense: compact}" :aria-busy="p.loading">
      <article v-for="s in items" :key="s.id" class="artwork" :class="{changed: S.picks.has(s.id), removing: S.picks.get(s.id)?.featured === false}">
        <div class="art-cover">
          <button class="art-open" :data-preview="s.id" :aria-label="'预览「' + s.title + '」'" @click="preview = s.id">
            <Photo :image="cover(s)" />
            <span v-if="s.nsfw" class="art-zone">NSFW</span>
            <span v-if="s.images.length > 1" class="art-count"><Icon name="images" />{{ s.images.length }}</span>
            <span v-if="S.picks.has(s.id)" class="art-change">{{ S.picks.get(s.id).featured ? '待加入' : '待移出' }}</span>
          </button>
          <PickButton :item="s" />
        </div>
        <button class="art-title" :data-open="s.id" :title="s.title + ' · 编辑投稿'" @click="edit(s.id)">
          <span v-if="s.returnOnly" class="chip">仅作返图</span>
          <PickOriginal :item="s" />{{ s.title || '未命名作品' }}
        </button>
        <div class="art-meta">
          <span :title="byline(s) + ' · ' + catOf(s) + ' · ' + when(s.publishedAt || s.createdAt)">{{ byline(s) }} · {{ catOf(s) }}</span>
          <small v-if="p.likes[s.id] != null" :title="p.likes[s.id] + ' 人喜欢'"><Icon name="heart" />{{ p.likes[s.id] }}</small>
        </div>
        <button v-if="filter.flag === 'nominate' && s.nominate" class="btn sm ui-press" data-act="unnominate" :disabled="!!saving" @click="unnominate(s)">移出待入典</button>
      </article>
    </div>
    <div v-if="p.loaded && pages > 1" class="gallery-pager">
      <button class="btn ui-press" :disabled="p.loading || page === 1" data-gallery-prev @click="turn(-1)"><Icon name="prev" />上一页</button>
      <span>{{ page }} / {{ pages }}</span>
      <button class="btn ui-press" :disabled="p.loading || page === pages" data-gallery-next @click="turn(1)">下一页<Icon name="next" /></button>
    </div>
    <PickPreview v-if="preview" :start="preview" :ids="ids" :offset="p.offset" :total="p.total" :loading="p.loading" :page-error="p.error"
                 @close="finishPreview" @page="turn($event, true)" />
    <TopicDialog v-if="topicOpen" @close="topicOpen = false" />
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { D } from '../state.js';
import { bus } from '../bus.js';
import { when } from '../ui.js';
import { usd, runStates, sources, changed, estimate, refresh, save, resume, find, saveWord } from './translations.js';
import Icon from '../shared/Icon.vue';

const s = computed(() => D.zh);
const data = computed(() => s.value?.data);
const stats = computed(() => ({ works:0, translated:0, pending:0, coverage:0, ...data.value.stats }));
const plan = computed(() => estimate(s.value));
const num = v => Number(v || 0).toLocaleString();
const summaries = computed(() => [
  ['中文覆盖', stats.value.works ? stats.value.coverage / 10 + '%' : '—',
    num(stats.value.translated) + ' 个词 · ' + num(stats.value.works) + ' 篇作品'],
  ['待翻译', num(stats.value.pending) + ' 个词', data.value.settings.enabled && data.value.waiting ? '新投稿审完后继续' : '约 ' + num(plan.value.calls) + ' 次请求' + (plan.value.cost == null ? '' : '，' + usd(plan.value.cost))],
  ['今日花费', usd(data.value.today.spend), num(data.value.today.calls) + ' 次请求 · 上限 ' + usd(data.value.settings.dailyCap)],
]);
</script>

<template>
  <div class="model-page stack" v-if="s" :aria-busy="s.loading">
    <div class="mm-bar">
      <div class="mm-actions" v-if="data">
        <span class="chip dot" :class="data.online?'green':'amber'">{{ data.online?'翻译服务在线':'翻译服务离线' }}</span>
        <span v-if="data.demo" class="chip amber">本机演示 · 不计费</span>
      </div>
      <button class="btn" :disabled="s.loading || s.busy" @click="refresh">刷新</button>
    </div>
    <div v-if="s.error" class="note amber" role="alert">{{ s.error }}</div>
    <template v-if="data && s.form">
      <div v-if="data.halted" class="note amber mm-bar" role="alert">
        <span>已自动停止翻译。{{ data.halted }}。</span>
        <button class="btn sm" :disabled="s.busy" @click="resume">恢复翻译</button>
      </div>
      <div class="zt-counts">
        <div v-for="[label,value,sub] in summaries" :key="label" class="card mm-pad">
          <small>{{ label }}</small><strong>{{ value }}</strong><small>{{ sub }}</small>
        </div>
      </div>
      <form class="card" @submit.prevent="save">
        <div class="card-head"><h2>翻译设置</h2></div>
        <div class="mm-row">
          <div class="mm-identity"><b>翻译模型</b><small>{{ data.model ? data.model.label + ' · ' + data.model.code : '还没有选择模型' }}</small></div>
          <button class="btn sm ghost" type="button" @click="bus.go('models',{task:'sentence'})">更换模型<Icon name="next"/></button>
        </div>
        <div class="mm-row">
          <div class="mm-identity">
            <label class="check"><input type="checkbox" v-model="s.form.enabled">自动翻译</label>
            <small>先补完待翻译的词，之后新词攒满 30 个或等满 1 小时翻一次。</small>
          </div>
        </div>
        <div class="mm-row"><label class="check"><input type="checkbox" v-model="s.form.nsfw">NSFW 区独有的词也交给模型</label></div>
        <div class="mm-row"><label class="check"><input type="checkbox" v-model="s.form.show">在网站显示绘集的中文对照</label></div>
        <div class="mm-row zt-money">
          <label v-if="!data.model?.rates" class="field">每次请求价格（美元）
            <input class="input" inputmode="decimal" autocomplete="off" v-model.trim="s.form.price" placeholder="未填写时不会翻译">
          </label>
          <div v-else class="mm-identity"><b>按 token 计费</b><small>每百万 token 输入 ${{ data.model.rates[0] }}，输出 ${{ data.model.rates[1] }}</small></div>
          <label class="field">每日上限（美元）<input class="input" inputmode="decimal" autocomplete="off" v-model.trim="s.form.cap"></label>
        </div>
        <div class="mm-row"><button class="btn primary" :disabled="s.busy || !changed(s)">保存设置</button></div>
      </form>
      <section class="card">
        <div class="card-head"><h2>修改译名</h2><span class="muted">只改绘集里的显示，约 10 分钟后生效</span></div>
        <form class="mm-row zt-find" @submit.prevent="find">
          <input class="input" type="search" aria-label="搜索英文词或译名" placeholder="英文词或译名" v-model.trim="s.query">
          <button class="btn" :disabled="!s.query || s.searching">搜索</button>
        </form>
        <div v-if="s.wordError" class="mm-row" role="alert">{{ s.wordError }}</div>
        <p v-if="s.words && !s.words.length" class="mm-row muted">没有找到。主站常用词在主站的人工译名表里修改。</p>
        <form v-for="w in s.words" :key="w.key" class="mm-row zt-find" @submit.prevent="saveWord(w,w.draft)">
          <div class="mm-identity"><code>{{ w.key }}</code><small>{{ w.edited ? '已改过' : sources[w.via] }}</small></div>
          <input class="input" :aria-label="w.key+' 的译名'" maxlength="160" v-model.trim="w.draft">
          <div class="mm-actions">
            <button class="btn sm" :disabled="!w.draft || w.draft===w.zh || !!s.saving">保存</button>
            <button v-if="w.edited" class="btn sm ghost" type="button" :disabled="!!s.saving" @click="saveWord(w,'')">恢复自动译名</button>
          </div>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>最近请求</h2></div>
        <div v-if="!data.runs.length" class="empty">还没有请求过模型。</div>
        <div class="mm-row" v-for="r in data.runs" :key="r.id">
          <div class="mm-identity"><b>{{ runStates[r.state] || r.state }} · {{ r.words }} / {{ r.items }} 个词</b>
            <small>{{ r.model_code }} · {{ when(r.created_at) }}</small></div>
          <div class="mm-identity">{{ usd(r.charge) }}
            <small>{{ r.input==null ? '渠道没有返回用量' : '输入 '+num(r.input)+' · 输出 '+num(r.output)+' token' }}</small></div>
        </div>
      </section>
    </template>
  </div>
</template>

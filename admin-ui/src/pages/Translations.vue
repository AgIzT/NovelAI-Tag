<script setup>
import { computed } from 'vue';
import { D } from '../state.js';
import { bus } from '../bus.js';
import { when } from '../ui.js';
import { modes, statuses, reasons, batchStates, slotName, usd, rawText, open, openField, inspect, refresh, select, supplement, retryLabel } from './translations.js';
import TranslationDialog from './TranslationDialog.vue';
import Icon from '../shared/Icon.vue';

const s=computed(()=>D.zh);
const data=computed(()=>s.value?.data);
const policy=computed(()=>data.value.settings);
const item=computed(()=>s.value.item);
const field=computed(()=>item.value?.fields.find(f=>f.slot===s.value.slot));
const active=computed(()=>data.value.batches.find(b=>['active','paused'].includes(b.state)));
const reviewCount=computed(()=>['preview','partial','failed','unknown','blocked'].reduce((n,k)=>n+(data.value.counts[k]||0),0)-(data.value.cancelled||0));
const summaries=computed(()=>[
  ['待处理栏位',(data.value.counts.waiting||0)+(data.value.counts.running||0),'处理中 '+(data.value.counts.running||0)+' 栏'+(data.value.runtime?.online && data.value.runtime.concurrency?' · 并发上限 '+data.value.runtime.concurrency:'')],
  ['待复核与异常',reviewCount.value,'待复核 '+(data.value.counts.preview||0)+' 栏'],
  ['今日用量',((data.value.usage.input||0)+(data.value.usage.output||0)).toLocaleString()+' token',
    data.value.usage.requests+' 次 · '+(data.value.usage.unpriced && data.value.usage.requests===data.value.usage.unpriced?'仅统计 token':
    '已计价 '+usd(data.value.usage.spend)+' / '+usd(policy.value.dailyCap)+(data.value.usage.unpriced?' · 另有 '+data.value.usage.unpriced+' 次未计价':''))],
]);
const tone = state => state==='ready'?'green':['blocked','unknown','failed','partial'].includes(state)?'amber':'';
const access=computed(()=>policy.value.external?(policy.value.nsfwExternal?'全部区域':'仅常规区'):'只查词库');
function editSettings(){
  open('settings',{form:{...policy.value},amount:policy.value.dailyCap/1e6 || 0.5,
    range:!policy.value.external?'local':policy.value.nsfwExternal?'all':'safe'});
}
</script>

<template>
  <div class="model-page stack" v-if="s">
    <div class="mm-bar">
      <div class="mm-actions"><h2>翻译任务</h2>
        <span class="chip dot" :class="data?.runtime?.online && !data.runtime.blocked?'green':'amber'">
          {{ !data?.runtime?.online?'翻译服务离线':data.runtime.blocked?'配置待核对':'翻译服务在线' }}
        </span>
        <span v-if="data?.demo" class="chip amber">本机模拟 · 不计费</span>
      </div>
      <div class="mm-actions">
        <button class="btn" :disabled="s.loading || s.busy" @click="refresh">刷新</button>
        <button class="btn primary" :disabled="!data || !!active || s.busy" @click="supplement()">一键补缺</button>
      </div>
    </div>
    <div v-if="s.error" class="note amber" role="alert">{{ s.error }}</div>
    <template v-if="data">
      <div class="zt-counts">
        <div v-for="[label,value,sub] in summaries" :key="label" class="card mm-pad">
          <small>{{ label }}</small><strong>{{ value }}</strong><small>{{ sub }}</small>
        </div>
      </div>
      <div class="zt-grid">
        <div class="stack">
          <section class="card">
            <div class="mm-row">
              <div class="mm-identity">
                <h3>{{ policy.show ? modes[policy.mode] : (policy.mode==='auto'?'自动翻译':modes[policy.mode])+' · 译文已隐藏' }}</h3>
                <small>{{ access }}{{ policy.external?' · 已定价模型每日上限 '+usd(policy.dailyCap):'' }}</small>
                <small v-if="data.usage.unsettled">{{ data.usage.unsettled }} 次待核账</small>
              </div>
              <button class="btn sm" :disabled="s.busy" @click="editSettings"><Icon name="settings" />翻译设置</button>
            </div>
            <div class="mm-row">
              <div class="mm-identity"><b>翻译模型</b>
                <small>{{ data.runtime?.tasks?.sentence?.model || data.runtime?.tasks?.tags?.model || '尚无可用模型' }}</small>
              </div>
              <button class="btn sm ghost" @click="bus.go('models',{task:'sentence'})">调整顺序<Icon name="next"/></button>
            </div>
          </section>
          <section class="card" v-if="data.batches.length">
            <div class="card-head"><h2>历史批次</h2></div>
            <div class="mm-row" v-for="b of data.batches.slice(0,3)" :key="b.id">
              <div class="mm-identity">
                <b>{{ b.zone==='all'?'全部缺项':b.zone==='safe'?'常规区':'NSFW 区' }} · {{ modes[b.mode] }} · {{ batchStates[b.state] }}</b>
                <small>已扫描 {{ b.position }} / {{ b.size }} 篇 · 跳过 {{ b.skipped }} 篇 · {{ b.state==='closed' && b.cancelled ? b.cancelled+' 栏已停止，可补缺' : '待处理 '+b.pending+' 栏' }}</small>
                <small>已计价 {{ usd(b.spend) }} / {{ usd(b.cap) }}{{ b.unpriced?' · '+b.unpriced+' 次仅统计 token':'' }} · {{ when(b.created_at) }}</small>
              </div>
              <div class="mm-actions">
                <button v-if="b.state==='active'" class="btn sm" @click="open('pause',{batch:b})">暂停</button>
                <template v-if="b.state==='paused'">
                  <button class="btn sm" @click="open('resume',{batch:b,amount:b.cap/1e6})">继续</button>
                  <button class="btn sm danger" @click="open('finish',{batch:b})">终止</button>
                </template>
              </div>
            </div>
          </section>
          <section class="card">
            <div class="mm-bar mm-pad"><h3>按栏位查看</h3>
              <select class="select" aria-label="筛选任务" :value="s.filter" @change="select($event.target.value)">
                <option value="">全部任务</option>
                <option v-for="k of Object.keys(statuses).filter(k=>k!=='missing')" :key="k" :value="k">{{ statuses[k] }}（{{ data.counts[k]||0 }}）</option>
              </select>
            </div>
            <div class="empty" v-if="!data.jobs.length">没有符合条件的任务</div>
            <button type="button" class="mm-row zt-job" v-for="r in data.jobs" :key="r.id" :data-zh-job="r.id"
                    :aria-pressed="r.work===s.work && r.image===s.index && r.slot===s.slot" @click="inspect(r.work,r.image,r.slot)">
              <span class="mm-identity"><b>{{ r.title || r.work }}</b>
                <small>第 {{ r.image+1 }} 张 · {{ slotName(r.slot) }} · {{ reasons[r.reason] || when(r.updated_at) }}</small>
              </span>
              <span class="chip" :class="tone(r.state)">{{ r.locked?'人工锁定':statuses[r.state] }}</span>
            </button>
            <div class="mm-actions mm-pad" v-if="s.offset || data.more">
              <button class="btn sm" :disabled="!s.offset" @click="select(s.filter,Math.max(0,s.offset-30))">上一页</button>
              <button class="btn sm" :disabled="!data.more" @click="select(s.filter,s.offset+30)">下一页</button>
            </div>
          </section>
        </div>
        <section class="card mm-pad zt-detail" aria-label="译文校对">
          <div class="mm-bar"><h2>译文校对</h2>
            <button v-if="s.work" class="btn sm ghost" :disabled="s.fetching" @click="inspect(s.work,s.index,s.slot)">重读本图</button>
          </div>
          <div v-if="s.detailError" class="note amber" role="alert">{{ s.detailError }}</div>
          <template v-if="item">
            <div class="mm-bar zt-controls">
              <strong>{{ item.title }}</strong>
              <select v-if="item.images>1" class="select" aria-label="选择图片" :value="s.index" @change="inspect(s.work,Number($event.target.value),s.slot)">
                <option v-for="i in item.images" :key="i" :value="i-1">第 {{ i }} 张</option>
              </select>
              <span v-else class="muted">第 1 张</span>
            </div>
            <div class="mm-actions zt-controls">
              <button class="btn sm" :disabled="!!active || s.fetching" @click="supplement('image')">补译本图缺项</button>
              <button v-if="item.images>1" class="btn sm" :disabled="!!active || s.fetching" @click="supplement('work')">补译整篇缺项</button>
              <small v-if="active">当前批次结束后可继续补译。</small>
            </div>
            <div class="mm-actions" v-if="item.fields.length">
              <button v-for="f of item.fields" :key="f.slot" class="btn sm" :class="{primary:f.slot===s.slot}" @click="s.slot=f.slot">{{ slotName(f.slot) }}</button>
            </div>
            <div v-else class="empty">这张图没有待翻译的提示词。</div>
            <template v-if="field">
              <div class="mm-actions zt-controls"><span class="chip" :class="tone(field.state)">{{ field.locked?'人工锁定':statuses[field.state] }}</span>
                <small v-if="field.pinned && !field.locked">保留 {{field.pinned}} 处人工修改</small>
                <small>{{ field.preview?'仅后台试译':'' }}{{ field.preview && field.reason?' · ':'' }}{{ reasons[field.reason] }}</small>
              </div>
              <div class="zt-words">
                <div v-for="p in field.parts" :key="p.i" :class="p.type==='tags'?'zt-word':'zt-sentence'">
                  <code>{{ rawText(field,p) }}</code>
                  <span lang="zh-CN"><em v-if="p.zh && (p.type==='sentence'||p.kept==='manual')">{{ p.via==='m'?'校对':p.via==='d'?'词库':'机翻' }}</em>{{ p.zh || (p.kept==='manual'?'保留原文':p.kept==='excluded'?'已跳过':'待补') }}</span>
                </div>
              </div>
              <details class="zt-raw">
                <summary>查看整栏原文</summary>
                <pre>{{ field.text }}</pre>
                <small v-if="field.dictionary" :title="field.dictionary">本栏词库 {{ field.dictionary.slice(0,12) }}{{ field.rechecking?' · 新版词库待复核':'' }}</small>
              </details>
              <details v-if="field.attempts?.length" class="zt-raw">
                <summary>最近模型调用 · {{ field.attempts.length }} 次</summary>
                <div class="mm-row" v-for="(t,i) of field.attempts" :key="i">
                  <div class="mm-identity">
                    <b>{{ t.model_code }} · v{{ t.version }}</b>
                    <small>供应商返回 {{ t.reported_model||'未知' }} · {{ t.state==='ok'?'成功':t.state==='reserved'?'已预留':reasons[t.state] || '待核对' }} · {{ when(t.created_at) }}</small>
                    <small>{{ t.input===null?'未返回用量':'输入 '+t.input+' · 输出 '+t.output+' token' }} · {{ t.charge==null?'仅统计 token':usd(t.charge) }}{{ t.elapsed!=null?' · '+t.elapsed+' ms':'' }}</small>
                    <small v-if="t.price_in!=null">每百万 token 单价　输入 ${{ t.price_in }} · 输出 ${{ t.price_out }}</small>
                  </div>
                </div>
              </details>
              <div class="mm-actions">
                <button v-if="field.preview && !field.locked && !['unknown','blocked','waiting','running'].includes(field.state)" class="btn primary" @click="openField('release',field)">发布本栏</button>
                <button class="btn" :disabled="['unknown','running','waiting'].includes(field.state)" @click="openField('correct',field)">校对译文</button>
                <button v-if="field.retryable!==false && !field.locked && !['blocked','running','waiting'].includes(field.state)" class="btn" @click="openField('retry',field)">
                  {{ retryLabel(field) }}
                </button>
              </div>
              <small>复制与选词保留作者原文。机器翻译不会覆盖人工校对。</small>
            </template>
          </template>
          <p class="mm-note" v-else-if="s.fetching">正在核对原稿…</p>
          <p class="mm-note" v-else>从任务列表选择一栏，或从已公开投稿的详情进入。</p>
        </section>
      </div>
      <TranslationDialog v-if="s.dialog" />
    </template>
  </div>
</template>

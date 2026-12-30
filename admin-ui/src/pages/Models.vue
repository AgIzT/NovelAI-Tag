<script setup>
import { computed } from 'vue';
import { D, S } from '../state.js';
import { when } from '../ui.js';
import Icon from '../shared/Icon.vue';
import ModelDialog from './ModelDialog.vue';
import ModelTest from './ModelTest.vue';
import ModelPrice from './ModelPrice.vue';
import {
  modules, purposes, roles, eligible, serviceFor, states, failure, effortNames, model, channel, usage, ready,
  evidence, testLabel, edit, move, open, refresh, canUse, blockedReason, rateMissing,
} from './models.js';

const s=computed(()=>D.modelManager);
const data=computed(()=>s.value?.data);
const draft=computed(()=>s.value.draft);
const current=computed(()=>s.value.task);
const all=computed(()=>current.value==='all');
const order=computed(()=>draft.value.order[current.value]||[]);
const others=computed(()=>draft.value.models.filter(m=>!order.value.includes(m.id)));
const available=computed(()=>others.value.filter(m=>eligible(m,current.value)));
const excluded=computed(()=>others.value.filter(m=>!eligible(m,current.value)));
const translating=computed(()=>serviceFor(current.value)==='translate');
const rows=computed(()=>all.value?draft.value.models:available.value);
const locked=computed(()=>s.value.busy || !!data.value.pending || s.value.stale || !!s.value.uncertain);
const service=role=>data.value.nodes.find(n=>n.role===role);
const waiting=role=>data.value.applied[role] && data.value.applied[role]!==service(role)?.applied;
const last=computed(()=>data.value.history[0]);
const history=computed(()=>[
  ...data.value.history.map(v=>({v,at:v.createdAt})),...data.value.probes.map(p=>({p,at:p.created_at})),
].sort((a,b)=>b.at-a.at));
const date=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const versionStatus=v=>v.state!=='live'?states[v.state]:v.version!==data.value.version?'历史版本':
  v.required.some(waiting)?'正在更新':v.required.some(r=>!service(r)?.online || service(r)?.blocked)?'待核对':'已生效';
const lines=computed(()=>data.value.usage.flatMap(u=>u.counters.map(c=>({...c,role:u.role,day:u.day}))));
const setup=computed(()=>Object.keys(roles).filter(k=>service(k)?.online && (!data.value.managed.includes(k)||service(k).blocked)));
const openApply=role=>open('apply',{opId:crypto.randomUUID(),takeover:role?[role]:[]});
const providerName=m=>channel(m.channel)?.name||'原渠道已移除';
const subtitle=m=>[providerName(m)!==m.label?providerName(m):'',m.code!==m.label?m.code:'',m.effort!=='default'?'思考强度 '+effortNames[m.effort]:''].filter(Boolean).join(' · ');
const taskHint=computed(()=>{
  if(all.value)return '在这里编辑型号、测试或停用模型。';
  if(translating.value && order.value.some(id=>rateMissing(model(id),current.value))){
    const next=order.value.find(id=>!blockedReason(model(id),current.value));
    return next?'未设单价的模型会跳过，作品翻译先用「'+model(next).label+'」。':
      '可以保存这个顺序。设好至少一个模型的单价后，才能用模型翻译作品。';
  }
  return order.value.length>1?'首选不可用时，按顺序尝试备用模型。':
    order.value.length?'当前只使用这一个模型。':'从下方选择一个模型作为首选。';
});
function needsCheck(m){
  if(ready(m,current.value))return '';
  const p=evidence(m,current.value);
  if(!p)return '需测试';
  if(p.state==='done' && p.code==='ok' && p.role==='review' && !p.calibrated_at)return '确认校准';
  return '';
}
</script>

<template>
  <div class="model-page mm-home stack" v-if="s">
    <div v-if="s.error" class="note amber mm-bar" role="alert">{{ s.error }}<button class="btn sm" @click="refresh">重试</button></div>
    <template v-if="data && draft">
      <div class="mm-bar mm-top">
        <div class="mm-actions">
          <template v-for="(name,key) in roles" :key="key">
            <span class="mm-service" :class="{bad:!service(key)?.online||service(key)?.blocked,waiting:waiting(key)}">
              {{ name }}{{ !service(key)?.online?'离线':service(key).blocked?'暂停':waiting(key)?'更新中':'在线' }}
            </span>
          </template>
          <span v-if="data.demo" class="chip amber">本机演示 · 不计费</span>
        </div>
        <div class="mm-actions">
          <button class="btn ghost" :disabled="s.loading || s.busy" @click="refresh">刷新</button>
          <button class="btn primary" :disabled="locked || !data.channels.some(c=>all||canUse(c,current))" @click="edit(null,all?'':current)"><Icon name="plus"/>添加模型</button>
        </div>
      </div>
      <div v-if="s.uncertain" class="note amber mm-bar" role="alert">
        <span>暂时无法确认是否保存成功。可安全重试，不会重复提交。</span>
        <button class="btn sm" @click="open('retry')">核对并重试</button>
      </div>
      <div v-if="data.pending" class="note plain mm-bar" role="status">
        <div>正在保存，完成前继续使用原设置。</div>
        <button class="btn sm" :disabled="s.busy" @click="open('cancel',{id:data.pending.opId})">取消更改</button>
      </div>
      <div v-else-if="last && ['expired','rejected'].includes(last.state)" class="note amber">v{{ last.version }} {{ last.note || states[last.state] }}，原配置未变。</div>
      <div v-if="S.modelDirty || s.stale" class="mm-draft mm-bar" role="status">
        <strong>{{ s.stale?'设置已在其他地方改动，请重新读取':'有未保存的更改' }}</strong>
        <div class="mm-actions">
          <button class="btn sm ghost" :disabled="s.busy" @click="open('discard')">{{ s.stale?'放弃草稿并刷新':'撤销更改' }}</button>
          <button class="btn primary" :disabled="locked" @click="openApply()">保存更改</button>
        </div>
      </div>
      <div class="mm-layout">
        <nav class="card mm-modules" aria-label="模型用途">
          <template v-for="(info,key) in modules" :key="key">
            <div v-if="key==='review'||key==='tags'" class="mm-group">{{ key==='review'?'投稿审核':'绘集翻译' }}</div>
            <button class="mm-module" :aria-pressed="current===key" @click="s.task=key">
              <Icon :name="info[1]"/><span>{{ info[0] }}</span><b>{{ draft.order[key].length }}</b>
            </button>
          </template>
          <button class="mm-module mm-every" :aria-pressed="all" @click="s.task='all'">
            <Icon name="models"/><span>全部模型</span><b>{{ draft.models.length }}</b>
          </button>
        </nav>
        <div class="stack mm-main">
          <section class="card mm-catalog">
            <header class="mm-pad">
              <div class="mm-bar">
                <h2>{{ all?'全部模型':modules[current][0] }}</h2>
                <small v-if="!all && !order.length && !available.length">暂无可用模型</small>
              </div>
              <p class="mm-note">{{ taskHint }}</p>
              <p v-if="translating" class="mm-note">单价用于控制作品翻译预算。测试和保存顺序都可以先不填。</p>
              <p v-if="!data.demo" class="mm-note">测试只发一次固定样例，可能产生费用。</p>
            </header>
            <template v-if="!all">
              <ol class="mm-order" v-if="order.length">
                <li v-for="(id,i) in order" :key="id" class="mm-step" :data-model="id">
                  <span class="mm-rank" :class="{primary:!i}">{{ i?'备用 '+i:'首选' }}</span>
                  <div class="mm-identity">
                    <div class="mm-actions"><strong>{{ model(id).label }}</strong>
                      <span v-if="blockedReason(model(id),current)" class="chip amber">{{ blockedReason(model(id),current) }}</span>
                      <button v-else-if="needsCheck(model(id))==='确认校准'" class="btn sm" :disabled="locked" @click="open('calibrate',{item:evidence(model(id),current)})">确认校准</button>
                      <span v-else-if="needsCheck(model(id))" class="mm-hint">需测试</span>
                    </div>
                    <small>{{ subtitle(model(id)) }}</small>
                    <ModelPrice v-if="translating" :item="model(id)" :locked="locked"/>
                  </div>
                  <div class="mm-actions mm-controls">
                    <ModelTest :item="model(id)" :task="current" :locked="locked" :key="current+id"/>
                    <div class="mm-actions mm-tools">
                      <button class="tool" :aria-label="'上移 '+model(id).label" title="上移" :disabled="locked||!i" @click="move(id,-1)"><Icon name="up"/></button>
                      <button class="tool" :aria-label="'下移 '+model(id).label" title="下移" :disabled="locked||i===order.length-1" @click="move(id,1)"><Icon name="down"/></button>
                      <button class="btn sm ghost" :disabled="locked" @click="edit(model(id))">编辑</button>
                      <button class="btn sm ghost" :aria-label="'移出 '+model(id).label" title="只从这个用途移出" :disabled="locked" @click="move(id,0)">移出</button>
                    </div>
                  </div>
                </li>
              </ol>
              <div v-else class="mm-empty">尚未设置首选模型</div>
              <div v-if="rows.length" class="mm-divider">可加入的模型</div>
            </template>
            <div class="mm-row mm-choice" v-for="m in rows" :key="m.id" :data-model="m.id">
              <div class="mm-identity">
                <strong>{{ m.label }}</strong> <span v-if="!m.enabled" class="chip">已停用</span>
                <small>{{ subtitle(m) }}</small>
                <ModelPrice v-if="all || translating" :item="m" :locked="locked"/>
                <small v-if="all">{{ usage(m.id).map(k=>modules[k][0]).join(' · ') || '暂未使用' }}</small>
              </div>
              <div class="mm-actions mm-controls">
                <ModelTest :item="m" :task="all?'':current" :locked="locked" />
                <div v-if="all" class="mm-actions">
                  <button class="btn sm" :disabled="locked" @click="edit(m)">编辑</button>
                  <button class="btn sm ghost" :disabled="locked" @click="open(m.enabled?'retire':'enable',{form:m,drop:false,replace:{}})">{{ m.enabled?'停用':'启用' }}</button>
                  <button class="btn sm ghost mm-danger" :disabled="locked" @click="open('retire',{form:m,drop:true,replace:{}})">删除</button>
                </div>
                <button v-else class="btn sm mm-join" :disabled="locked || order.length>=12" @click="move(m.id,0)"><Icon name="plus"/>{{ order.length?'加入备用':'设为首选' }}</button>
              </div>
            </div>
            <div v-if="!draft.models.length" class="mm-empty">请先添加模型。</div>
            <details v-if="!all && excluded.length && (serviceFor(current)==='translate'||excluded.some(m=>!m.enabled || canUse(channel(m.channel),current)))" class="mm-details" :key="current" :open="!available.length && serviceFor(current)==='translate'">
              <summary>暂不可用（{{ excluded.length }}）</summary>
              <div v-for="m in excluded" :key="m.id" class="mm-row">
                <span class="mm-identity"><strong>{{ m.label }}</strong><small>{{ subtitle(m) }}</small></span>
                <span class="mm-hint">{{ blockedReason(m,current) }}</span>
              </div>
              <p v-if="serviceFor(current)==='translate'" class="mm-help">复用已有中转，请在本机「管理模型渠道」选择「复用已有审核中转」。</p>
            </details>
            <details class="mm-details" v-if="all || !data.channels.length">
              <summary>管理渠道</summary>
              <p class="mm-help">新增渠道或更换密钥，请使用本机「管理模型渠道」。已有渠道可以直接添加型号。</p>
              <div class="mm-row" v-for="c in data.channels" :key="c.id">
                <div class="mm-identity"><strong>{{ c.name }}</strong><small>{{ Object.keys(modules).filter(k=>canUse(c,k)).map(k=>modules[k][0]).join('、') }} · 额度组 {{ c.pool }}</small></div>
                <button class="btn sm" :disabled="locked" @click="edit(null,'',c.id)">添加型号</button>
              </div>
            </details>
          </section>
          <section class="card mm-log">
            <details class="mm-details" v-if="setup.length" :open="setup.some(k=>service(k).blocked)">
              <summary>服务设置</summary>
              <div v-for="key in setup" :key="key" class="mm-row">
                <div class="mm-identity"><strong>{{ roles[key] }}服务</strong>
                  <small>{{ service(key).blocked?'渠道有变化，请核对后再使用。':'当前沿用服务器的原有顺序。' }}</small>
                </div>
                <button class="btn sm" :disabled="locked || S.modelDirty" @click="openApply(key)">{{ data.managed.includes(key)?'重新核对':'使用后台设置' }}</button>
              </div>
            </details>
            <details class="mm-details"><summary>操作记录与版本恢复</summary>
          <div v-if="!history.length" class="empty">暂无测试和配置记录</div>
          <div class="mm-row" v-for="{at,v,p} in history" :key="v?.opId || p.id">
            <template v-if="v">
              <div class="mm-identity"><strong>配置 v{{ v.version }}</strong>　<span class="chip accent">{{ versionStatus(v) }}</span>
                <small>{{ v.required.map(r=>roles[r]).join('、') }} · {{ v.config.models.length }} 个模型 · {{ date(at) }} {{ v.note }}</small>
              </div>
              <button class="btn sm" :disabled="locked || v.version===data.version" @click="open('restore',{version:v})">恢复到草稿</button>
            </template>
            <template v-else>
              <div class="mm-identity"><strong>{{ p.spec.label }} · {{ purposes[p.purpose] }}</strong>　<span class="chip" :class="p.code==='ok'?'green':'amber'">{{ testLabel(p) }}</span>
                <small>{{ date(at) }} · 请求 {{ p.spec.code }} · 返回 {{ p.actual || '未报告' }} · {{ p.elapsed ?? '—' }} ms</small>
              </div>
              <span v-if="p.calibrated_at" class="chip green">已确认校准</span>
              <button v-else-if="p.role==='review' && p.purpose!=='text' && p.code==='ok'" class="btn sm" :disabled="locked" @click="open('calibrate',{item:p})">确认已校准</button>
            </template>
          </div>
            </details>
            <details class="mm-details"><summary>近七天用量</summary>
              <div class="mm-help">按 UTC 日期统计，含测试和重试。费用以服务商账单为准。</div>
          <div class="empty" v-if="!lines.length">暂无用量回报</div>
          <div class="mm-row" v-for="u in lines" :key="u.day+u.role+u.task+u.id+u.model">
            <div class="mm-identity"><strong>{{ model(u.id)?.label || u.model || u.id }} · {{ purposes[u.task] || '连通测试' }}</strong>　<code v-if="u.model && model(u.id)">{{ u.model }}</code>
              <small>{{ u.day }} · {{ u.calls }} 次 · 失败 {{ u.failed }} 次 · 备用 {{ u.fallback }} 次 · 平均 {{ Math.round(u.elapsed/Math.max(u.calls,1)) }} ms</small>
              <small>输入 {{ u.input }} · 输出 {{ u.output }} token</small>
            </div>
            <span class="chip">{{ failure[u.code] || '未报告' }} · {{ when(u.last) }}</span>
          </div>
            </details>
          </section>
        </div>
      </div>
      <ModelDialog v-if="s.dialog"/>
    </template>
    <div v-else-if="!s.error" class="empty">正在读取模型…</div>
  </div>
</template>

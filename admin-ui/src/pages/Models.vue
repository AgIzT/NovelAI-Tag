<script setup>
import { computed, ref, watch } from 'vue';
import { D, S } from '../state.js';
import { when } from '../ui.js';
import Icon from '../shared/Icon.vue';
import ModelDialog from './ModelDialog.vue';
import {
  modules, purposes, roles, serviceFor, states, failure, effortNames, model, channel, usage, ready,
  eligible, evidence, testLabel, edit, move, test, open, refresh,
} from './models.js';

const s = computed(() => D.modelManager);
const data = computed(() => s.value?.data);
const draft = computed(() => s.value.draft);
const tabs = {order:'调用顺序',library:'模型库',channels:'渠道',history:'测试与变更',usage:'用量'};
const current = computed(() => s.value.task);
const order = computed(() => draft.value.order[current.value]);
const choices = computed(() => draft.value?.models.filter(m => eligible(m,current.value) && !order.value.includes(m.id)) || []);
const addition = ref('');
watch(choices, items => {
  if (!items.some(m => m.id === addition.value)) addition.value = items[0]?.id || '';
});
const locked = computed(() => s.value.busy || !!data.value.pending || s.value.stale || !!s.value.uncertain);
const service = role => data.value.nodes.find(n => n.role === role);
const waiting = role => data.value.applied[role] && data.value.applied[role] !== service(role)?.applied;
const last = computed(() => data.value.history[0]);
const history = computed(() => [
  ...data.value.history.map(v=>({v,at:v.createdAt})),
  ...data.value.probes.map(p=>({p,at:p.created_at})),
].sort((a,b)=>b.at-a.at));
const scenarios = {limit:'首选项目限流',offline:'首选渠道离线',blocked:'明确拒答',all:'全部离线',ok:'首选正常'};
const scenario = ref('limit');
const simulation = computed(() => {
  const path=[];
  const primary=channel(model(order.value[0])?.channel);
  for (const id of order.value) {
    const m=model(id), c=channel(m.channel);
    if (!c) continue;
    if (scenario.value==='blocked') {
      path.push([m.label+' · 拒答','amber'],[serviceFor(current.value)==='review'?'交给人工':'保留原文','']);
      return path;
    }
    if (scenario.value==='all' || scenario.value==='offline' && c.id===primary?.id || scenario.value==='limit' && c.pool===primary?.pool) {
      path.push([m.label+' · '+(scenario.value==='limit'?(path.length?'同组跳过':'限流'):'离线'),'amber']);
    } else {path.push([m.label+' · 完成','green']);return path;}
  }
  return [...path,[serviceFor(current.value)==='translate'?'保留原文，等待重试':'等待恢复或人工处理','']];
});
const operation = () => crypto.randomUUID();
const openApply = role => open('apply',{opId:operation(),takeover:role?[role]:[]});
const date = t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
const versionStatus = v=>v.state!=='live'?states[v.state]:v.version!==data.value.version?'历史版本':
  v.required.some(waiting)?'等待加载':v.required.some(r=>!service(r)?.online || service(r)?.blocked)?'待核对':'已生效';
const lines = computed(() => data.value.usage.flatMap(u=>u.counters.map(c=>({...c,role:u.role,day:u.day}))));
const latest = computed(()=>lines.value.filter(l=>l.task===current.value).sort((a,b)=>b.last-a.last)[0]);
</script>

<template>
  <div class="model-page stack" v-if="s">
    <div class="mm-bar">
      <div class="tabs" aria-label="模型管理">
        <button v-for="(name,key) of tabs" :key="key" class="tab" :class="{on:s.tab===key}" :aria-pressed="s.tab===key" @click="s.tab=key">{{ name }}</button>
      </div>
      <div class="mm-actions">
        <span class="muted" v-if="data">配置 v{{ data.version }}</span>
        <button class="btn sm" :disabled="s.loading || s.busy" @click="refresh">{{ s.loading?'读取中…':'刷新' }}</button>
      </div>
    </div>
    <div v-if="s.error" class="note amber" role="alert">{{ s.error }}</div>
    <template v-if="data && draft">
      <div v-if="data.demo" class="note plain">本机演示 · 本页测试由模拟渠道应答，不产生费用。</div>
      <div class="mm-actions">
        <template v-for="(name,key) in roles" :key="key">
          <span class="chip dot" :class="!service(key)?.online?'red':waiting(key)||service(key)?.blocked?'amber':'green'">
            {{ name }} · {{ !service(key)?.online?'服务离线':service(key).blocked?'已暂停':waiting(key)?'等待加载':!data.managed.includes(key)?'未接管':'已加载 v'+service(key).applied }}
          </span>
          <button v-if="service(key)?.online && (!data.managed.includes(key) || service(key).blocked)" class="btn sm ghost"
                  :disabled="locked || S.modelDirty" @click="openApply(key)">{{ data.managed.includes(key)?'重新核对':'接管' }}{{ name }}配置</button>
        </template>
      </div>
      <div v-if="s.uncertain" class="note amber mm-bar" role="alert">
        <span>请求结果未确认。先刷新核对，重试沿用原编号。</span>
        <button class="btn sm" @click="open('retry')">核对并重试</button>
      </div>
      <div v-if="data.pending" class="note plain mm-bar" role="status">
        <div>v{{ data.pending.version }} 等待 {{ data.pending.required.filter(r=>!data.pending.ready.includes(r)).map(r=>roles[r]).join('、') }}服务确认，旧配置继续使用。</div>
        <button class="btn sm" :disabled="s.busy" @click="open('cancel',{id:data.pending.opId})">撤销待确认版本</button>
      </div>
      <div v-else-if="last && ['expired','rejected'].includes(last.state)" class="note amber">v{{ last.version }} {{ last.note || states[last.state] }}，原配置未变。</div>
      <div v-if="S.modelDirty || s.stale" class="mm-draft mm-bar" role="status">
        <strong>{{ s.stale?'另一份配置或渠道已更新，请核对草稿':'有未应用的模型草稿' }}</strong>
        <div class="mm-actions">
          <button class="btn sm ghost" :disabled="s.busy" @click="open('discard')">{{ s.stale?'放弃草稿并刷新':'撤销草稿' }}</button>
          <button class="btn primary" :disabled="locked" @click="openApply()">检查并应用</button>
        </div>
      </div>
      <div v-if="!data.channels.length" class="note plain">服务还没有登记渠道。请先用本机渠道工具完成登记，部署对应服务，等它回报后刷新。模型密钥只保存在服务器。</div>
      <div v-if="s.tab==='order'" class="mm-layout">
        <div class="card mm-modules" aria-label="模块顺序">
          <template v-for="(info,key) in modules" :key="key">
            <div v-if="key==='review'||key==='tags'" class="mm-group">{{ key==='review'?'投稿审核':'绘集翻译' }}</div>
            <button class="mm-module" :aria-pressed="current===key" @click="s.task=key">
              <Icon :name="info[1]" />
              <span><b>{{ info[0] }}</b><small>{{ model(draft.order[key][0])?.label || '未设置' }} · {{ draft.order[key].length }} 个</small></span>
              <Icon name="next" />
            </button>
          </template>
        </div>
        <div class="stack">
          <section class="card mm-pad">
            <div class="mm-bar">
              <div class="mm-actions"><h2>{{ modules[current][0] }}</h2>
                <span v-if="service(serviceFor(current))?.online" class="chip dot" :class="service(serviceFor(current)).tasks[current]?.available?'green':'amber'">
                  {{ service(serviceFor(current)).tasks[current]?.available?'可用':'不可用' }}
                </span>
              </div>
              <button class="btn" :disabled="locked || !data.channels.some(c=>c.scopes.includes(current))" @click="edit(null,current)"><Icon name="plus" />添加模型</button>
            </div>
            <p class="mm-note">{{ modules[current][2] }}</p>
            <div class="mm-note" v-if="service(serviceFor(current))?.tasks[current]?.model">服务上报可用首位　<code>{{ service(serviceFor(current)).tasks[current].model }}</code></div>
            <div class="mm-note" v-if="latest">最近一次调用　<code>{{ latest.model || model(latest.id)?.code || latest.id }}</code>
              · {{ latest.usedFallback?'备用 · ':'' }}{{ failure[latest.code] || '未报告' }} · {{ when(latest.last) }}
            </div>
            <ol class="mm-order" v-if="order.length">
              <li v-for="(id,i) in order" :key="id" class="mm-step">
                <b class="mm-number">{{ i+1 }}</b>
                <div class="mm-identity">
                  <div class="mm-actions"><strong>{{ model(id).label }}</strong><span class="chip" :class="{accent:!i}">{{ !i?'首选':'备用 '+i }}</span>
                    <span v-if="!channel(model(id).channel)" class="chip red">渠道已移除</span>
                    <span v-else-if="!ready(model(id),current) && evidence(model(id),current)?.code!=='ok'" class="chip amber">待测试</span>
                    <span v-else-if="!ready(model(id),current) && serviceFor(current)==='review' && !evidence(model(id),current)?.calibrated_at" class="chip amber">待校准</span>
                  </div>
                  <small>{{ channel(model(id).channel)?.name }}　<code>{{ model(id).code }}</code></small>
                </div>
                <div class="mm-actions">
                  <button class="btn sm ghost" :disabled="locked || !channel(model(id).channel)" @click="test(model(id),current)"><Icon name="ping"/>测试</button>
                  <button class="tool" :aria-label="'上移 '+model(id).label" :disabled="locked||!i" @click="move(id,-1)"><Icon name="up"/></button>
                  <button class="tool" :aria-label="'下移 '+model(id).label" :disabled="locked||i===order.length-1" @click="move(id,1)"><Icon name="down"/></button>
                  <button class="tool" :aria-label="'移出 '+model(id).label" :disabled="locked" @click="move(id,0)"><Icon name="minus"/></button>
                </div>
              </li>
            </ol>
            <div v-else class="note plain">该模块没有可调用的模型。</div>
            <div v-if="choices.length" class="mm-actions mm-add">
              <select class="select" v-model="addition" aria-label="选择已有模型">
                <option v-for="m in choices" :key="m.id" :value="m.id">{{ m.label }} · {{ channel(m.channel).name }}</option>
              </select>
              <button class="btn" :disabled="locked || !addition || order.length>=12" @click="move(addition,0)"><Icon name="plus"/>加入顺序</button>
            </div>
            <small>共享项目限流时跳过同组候选。内容拦截不会换模型重问。</small>
          </section>
          <section class="card mm-pad">
            <div class="mm-bar">
              <div><h3>故障演练</h3><small>使用当前草稿模拟，不会调用模型。</small></div>
              <select class="select" v-model="scenario" aria-label="模拟故障"><option v-for="(name,key) of scenarios" :key="key" :value="key">{{ name }}</option></select>
            </div>
            <div class="mm-trace mm-actions" aria-live="polite">
              <template v-for="([name,cls],i) in simulation" :key="i"><Icon v-if="i" name="arrow"/><span class="chip" :class="cls">{{ name }}</span></template>
            </div>
          </section>
        </div>
      </div>
      <template v-else-if="s.tab==='library'">
        <div class="mm-bar"><span class="muted">同一渠道可添加多个型号。改动上游参数后需要重新测试。</span>
          <button class="btn primary" :disabled="locked || !data.channels.length" @click="edit()"><Icon name="plus"/>添加模型</button>
        </div>
        <section class="card">
          <div v-for="m in draft.models" :key="m.id" class="mm-row" :data-model="m.id">
            <div class="mm-identity">
              <strong>{{ m.label }}</strong>　<span v-if="!m.enabled" class="chip">已停用</span>
              <span v-else-if="evidence(m)" class="chip" :class="evidence(m).code==='ok'?'green':'amber'">{{ purposes[evidence(m).purpose] }} · {{ testLabel(evidence(m)) }}</span>
              <small>{{ channel(m.channel)?.name || '原渠道不存在' }}　<code>{{ m.code }}</code>　思考强度 · {{ effortNames[m.effort] }}</small>
              <small>{{ usage(m.id).map(k=>modules[k][0]).join(' · ') || '暂无使用' }}</small>
            </div>
            <div class="mm-actions">
              <button class="btn sm" :disabled="locked || !m.enabled || !channel(m.channel)" @click="test(m)"><Icon name="ping"/>测试</button>
              <button class="btn sm" :disabled="locked" @click="edit(m)">编辑</button>
              <button class="btn sm ghost" :disabled="locked" @click="open(m.enabled?'retire':'enable',{form:m,drop:false,replace:{}})">{{ m.enabled?'停用':'启用' }}</button>
              <button class="btn sm danger" :disabled="locked" @click="open('retire',{form:m,drop:true,replace:{}})">删除</button>
            </div>
          </div>
          <div v-if="!draft.models.length" class="empty">还没有模型。</div>
        </section>
      </template>
      <template v-else-if="s.tab==='channels'">
        <section class="card" v-if="data.channels.length">
          <div class="mm-row" v-for="c in data.channels" :key="c.id">
            <div class="mm-identity"><strong>{{ c.name }}</strong>　<span class="chip accent">{{ roles[c.role] }}</span>
              <small>{{ c.scopes.map(k=>modules[k][0]).join('、') }}</small><small>额度组 {{ c.pool }} · 凭据版本 {{ c.revision }}</small></div>
            <span class="muted">{{ draft.models.filter(m=>m.channel===c.id).length }} 个模型</span>
            <button class="btn sm" :disabled="locked" @click="edit(null,'',c.id)"><Icon name="plus"/>添加模型</button>
          </div>
        </section>
        <div class="note plain">新增渠道或轮换密钥时，使用本机「管理模型渠道」工具。新增型号和更改调用顺序可在这里完成。</div>
      </template>
      <template v-else-if="s.tab==='history'">
        <section class="card">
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
        </section>
      </template>
      <template v-else>
        <div class="note plain">最近七天的执行服务回报，按 UTC 日计。调用次数含重试，未返回的 token 不计。供应商账单以实际结算为准。</div>
        <section class="card">
          <div class="empty" v-if="!lines.length">暂无用量回报</div>
          <div class="mm-row" v-for="u in lines" :key="u.day+u.role+u.task+u.id+u.model">
            <div class="mm-identity"><strong>{{ model(u.id)?.label || u.model || u.id }} · {{ purposes[u.task] || '连通测试' }}</strong>　<code v-if="u.model && model(u.id)">{{ u.model }}</code>
              <small>{{ u.day }} · {{ u.calls }} 次 · 失败 {{ u.failed }} 次 · 备用 {{ u.fallback }} 次 · 平均 {{ Math.round(u.elapsed/Math.max(u.calls,1)) }} ms</small>
              <small>输入 {{ u.input }} · 输出 {{ u.output }} token</small>
            </div>
            <span class="chip">{{ failure[u.code] || '未报告' }} · {{ when(u.last) }}</span>
          </div>
        </section>
      </template>
      <ModelDialog v-if="s.dialog" />
    </template>
  </div>
</template>

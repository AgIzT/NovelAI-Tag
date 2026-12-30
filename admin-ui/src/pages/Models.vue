<script setup>
import { computed,watch,nextTick,ref } from 'vue';
import { D,S } from '../state.js';
import { when } from '../ui.js';
import Icon from '../shared/Icon.vue';
import ModelDialog from './ModelDialog.vue';
import ModelTest from './ModelTest.vue';
import ModelPrice from './ModelPrice.vue';
import { modules,roles,model,channel,usage,ready,eligible,evidence,blockedReason,edit,move,open,refresh,save,effortNames,states } from './models.js';

const s=computed(()=>D.modelManager);
const data=computed(()=>s.value.data);
const last=computed(()=>data.value.history[0]);
const draft=computed(()=>s.value.draft);
const locked=computed(()=>s.value.busy || !!data.value.pending || s.value.stale || !!s.value.uncertain);
const tabs={library:'模型库',order:'调用顺序',stats:'用量统计'};
const ordered=k=>draft.value.order[k];
const available=k=>draft.value.models.filter(m=>eligible(m,k)&&!ordered(k).includes(m.id));
const subtitle=m=>[channel(m.channel)?.name!==m.label?channel(m.channel)?.name:'',m.code!==m.label?m.code:'',
  m.effort!=='default'?'思考强度 '+effortNames[m.effort]:''].filter(Boolean).join(' · ');
const check=(m,k)=>k!=='sentence' && !ready(m,k) && !(evidence(m,k)?.calibrated_at && evidence(m,k)?.code==='ok');
const service=r=>data.value.nodes.find(n=>n.role===r);
const setup=computed(()=>Object.keys(roles).filter(r=>!service(r)?.online || (!data.value.demo&&!data.value.managed.includes(r))||service(r).blocked));
const takeover=r=>open('apply',{opId:crypto.randomUUID(),takeover:[r]});
const orderRoot=ref(null);
watch(()=>[s.value.panel,s.value.focus,!!draft.value],async ([panel,key,loaded])=>{
  if(panel!=='order'||!key||!loaded)return;
  await nextTick();
  orderRoot.value?.querySelector('[data-task="'+key+'"]')?.scrollIntoView({block:'nearest'});
  s.value.focus='';
},{immediate:true});
function add(k,event){
  const id=event.target.value;
  event.target.value='';
  if(id)move(k,id,0);
}
const fmt=n=>n.toLocaleString('zh-CN');
const totals=computed(()=>{
  const rows=new Map();
  function get(row){
    const key=row.id+'|'+row.model;
    if(!rows.has(key))rows.set(key,{key,id:row.id,code:row.model,calls:0,input:0,output:0,failed:0,spend:null,unpriced:0});
    return rows.get(key);
  }
  for(const day of data.value.usage)for(const u of day.counters){
    // 翻译以派发记录为准，含思考 token。测试和审核取执行端用量，避免重复相加。
    if(day.role==='translate' && u.task!=='test' && data.value.costs)continue;
    const row=get(u);
    for(const k of ['calls','input','output','failed'])row[k]+=u[k]||0;
  }
  for(const bill of data.value.costs||[]){
    const row=get(bill);
    for(const k of ['calls','input','output','failed'])row[k]+=bill[k]||0;
    row.spend=bill.spend;
    row.unpriced=bill.unpriced;
  }
  return [...rows.values()].sort((a,b)=>b.calls-a.calls);
});
const metrics=computed(()=>['calls','input','output'].map(k=>totals.value.reduce((sum,r)=>sum+r[k],0)));
</script>

<template>
  <div class="model-page mm-home stack" v-if="s" :aria-busy="!!(s.busy || s.watching || data?.pending)">
    <div v-if="s.error" class="note amber mm-bar" role="alert">{{ s.error }}<button class="btn sm" @click="refresh">重试</button></div>
    <template v-if="data && draft">
      <div class="mm-bar mm-top">
        <nav class="mm-tabs" aria-label="模型管理">
          <button v-for="(label,key) in tabs" :key="key" :aria-pressed="s.panel===key" @click="s.panel=key">{{ label }}</button>
        </nav>
        <div class="mm-actions">
          <span v-if="data.demo" class="chip amber">本机演示 · 不计费</span>
          <button v-if="s.panel==='library'" class="btn primary" :disabled="locked||!data.channels.length" @click="edit()"><Icon name="plus"/>添加模型</button>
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
      <div v-if="(S.modelDirty || s.stale) && !data.pending && !s.busy" class="mm-draft mm-bar" role="status">
        <strong>{{ s.stale?'设置已在其他地方改动，请重新读取':'有未保存的更改' }}</strong>
        <div class="mm-actions">
          <button class="btn sm ghost" :disabled="s.busy" @click="open('discard')">{{ s.stale?'放弃草稿并刷新':'撤销更改' }}</button>
          <button class="btn primary" :disabled="locked" @click="save()">保存更改</button>
        </div>
      </div>

      <div v-for="r in setup" :key="r" class="note amber mm-bar">
        {{ roles[r] }}服务{{ !service(r)?.online?'离线':service(r).blocked?'需要重新确认渠道':'仍在使用服务器原设置' }}
        <button v-if="service(r)?.online" class="btn sm" :disabled="locked||S.modelDirty" @click="takeover(r)">使用后台设置</button>
        <button v-else class="btn sm" @click="refresh">刷新</button>
      </div>
      <section v-if="s.panel==='library'" class="card mm-library" aria-label="模型库">
        <div class="mm-columns mm-th"><span>模型与渠道</span><span>已用于</span><span title="每百万 token 输入 / 输出美元价">翻译单价 · 选填</span><span>操作</span></div>
        <article v-for="m in draft.models" :key="m.id" class="mm-columns mm-choice" :data-model="m.id">
          <div class="mm-identity"><strong>{{ m.label }}</strong><small>{{ subtitle(m) }}</small></div>
          <div class="mm-actions mm-uses">
            <span v-if="!m.enabled" class="chip">已停用</span>
            <span v-else-if="!usage(m.id).length" class="mm-muted">暂未使用</span>
            <button v-for="k in usage(m.id)" :key="k" class="chip" @click="s.focus=k;s.panel='order'">{{ modules[k][0] }}</button>
          </div>
          <ModelPrice :item="m" :locked="locked"/>
          <div class="mm-actions mm-tools">
            <ModelTest :item="m" :locked="locked"/>
            <button class="btn sm ghost" :disabled="locked" @click="edit(m)">编辑</button>
          </div>
        </article>
        <div v-if="!draft.models.length" class="empty">暂无模型，点「添加模型」开始。</div>
      </section>
      <section v-else-if="s.panel==='order'" ref="orderRoot" class="mm-order-grid">
        <article v-for="(info,k) in modules" :key="k" :data-task="k" class="card mm-group-card">
          <h2><Icon :name="info[1]"/>{{ info[0] }}</h2>
          <ol class="mm-order">
            <li v-for="(id,i) in ordered(k)" :key="id" class="mm-step" :data-model="id">
              <span class="mm-rank" :class="{primary:!i}">{{ i?'备用 '+i:'首选' }}</span>
              <div class="mm-identity">
                <strong>{{ model(id).label }}</strong><small>{{ subtitle(model(id)) }}</small>
                <small v-if="blockedReason(model(id),k)" class="mm-hint">{{ blockedReason(model(id),k) }}</small>
                <template v-else-if="check(model(id),k)">
                  <button v-if="evidence(model(id),k)?.code==='ok'" class="btn sm" :disabled="locked" @click="open('calibrate',{item:evidence(model(id),k)})">确认已校准</button>
                  <ModelTest v-else :task="k" :item="model(id)" :locked="locked"/>
                </template>
              </div>
              <div class="mm-actions mm-arrows">
                <button class="tool" :aria-label="'上移 '+model(id).label" title="上移" :disabled="locked||!i" @click="move(k,id,-1)"><Icon name="up"/></button>
                <button class="tool" :aria-label="'下移 '+model(id).label" title="下移" :disabled="locked||i===ordered(k).length-1" @click="move(k,id,1)"><Icon name="down"/></button>
                <button class="tool" :aria-label="'移出 '+model(id).label" title="移出顺序" :disabled="locked" @click="move(k,id,0)"><Icon name="close"/></button>
              </div>
            </li>
          </ol>
          <div class="mm-add" v-if="available(k).length && ordered(k).length<12">
            <select class="select" :aria-label="info[0]+'添加模型'" :disabled="locked" @change="add(k,$event)">
              <option value="" disabled selected>{{ ordered(k).length?'＋ 添加备用模型':'＋ 选择首选模型' }}</option>
              <option v-for="m in available(k)" :value="m.id" :key="m.id">{{ m.label }} · {{ m.code }}</option>
            </select>
          </div>
          <button v-else-if="!ordered(k).length" class="btn sm" @click="s.panel='library'">前往模型库添加</button>
        </article>
      </section>
      <template v-else>
        <section class="card">
          <div class="mm-pad mm-bar"><h2>近 7 天</h2><button class="btn sm ghost" :disabled="s.loading" @click="refresh">刷新</button></div>
          <div class="mm-metrics"><div v-for="(name,i) in ['调用次数','输入 token','输出 token']" :key="name"><small>{{ name }}</small><strong>{{ fmt(metrics[i]) }}</strong></div></div>
          <div class="mm-row" v-for="r in totals" :key="r.key">
            <div class="mm-identity"><strong>{{ model(r.id)?.label || r.code || r.id }}</strong>
              <small>{{ r.code }} · {{ fmt(r.calls) }} 次{{ r.failed?' · 失败 '+r.failed+' 次':'' }}</small>
            </div>
            <div class="mm-identity">输入 {{ fmt(r.input) }} · 输出 {{ fmt(r.output) }} token
              <small v-if="r.spend!=null || r.unpriced">{{ [r.spend!=null?'翻译费用 $'+r.spend/1e6:'',r.unpriced?r.unpriced+' 次仅统计 token':''].filter(Boolean).join(' · ') }}</small>
            </div>
          </div>
          <div class="mm-help">按 UTC 日期统计，含测试和重试。翻译费用只含已定价的作品调用和预留。</div>
        </section>
        <details class="card mm-details"><summary>版本记录</summary>
          <div class="mm-row" v-for="v in data.history" :key="v.opId">
            <div class="mm-identity"><strong>v{{ v.version }} · {{ v.version===data.version?'当前版本':v.state==='live'?'历史版本':states[v.state] }}</strong><small>{{ when(v.createdAt) }} {{ v.note }}</small></div>
            <button class="btn sm" :disabled="locked || v.version===data.version" @click="open('restore',{version:v})">恢复到草稿</button>
          </div>
        </details>
      </template>
      <ModelDialog v-if="s.dialog" :key="s.dialog.kind"/>
    </template>
    <div v-else-if="!s.error" class="empty">正在读取模型…</div>
  </div>
</template>

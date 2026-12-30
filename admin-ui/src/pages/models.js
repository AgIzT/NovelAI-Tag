import { D, S } from '../state.js';
import { v2, v2Post, sessionId } from '../api.js';
import { toast } from '../ui.js';

export const modules = {
  review:['投稿审核','image'],
  sentence:['绘集翻译','translate'],
  adult:['NSFW 审核','shield'],
  edit:['修改审核','review'],
};
export const purposes = { text:'连通性',tags:'绘集翻译', ...Object.fromEntries(Object.entries(modules).map(([k,v])=>[k,v[0]])) };
export const roles = {review:'审核',translate:'翻译'};
export const serviceFor = k => ['tags','sentence'].includes(k) ? 'translate' : 'review';
export const failure = {ok:'通过',limit:'额度受限',network:'网络异常',timeout:'请求超时',refused:'内容拦截',server:'上游故障',
  format:'结果不合格',config:'参数或型号错误',auth:'凭据、账单或权限异常',stale:'渠道已变化',unsupported:'不支持',unavailable:'不可用'};
export const states = {pending:'等待确认',live:'已通过预检',cancelled:'已撤销',rejected:'未能应用',expired:'等待超时',
  claimed:'测试中…',queued:'测试中…',unknown:'结果未确认'};
export const effortNames = {default:'跟随默认',low:'低',medium:'中',high:'高',xhigh:'最高'};
export const copy = value => JSON.parse(JSON.stringify(value));
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const initial = () => ({data:null, draft:null, base:null, busy:false, loading:false, error:'', stale:false, panel:'library',
  tests:{}, dialog:null, watching:'', uncertain:null});
let controller, timer;

function reset(s) {
  s.base = { version:s.data.version, catalog:copy(s.data.catalog), config:copy(s.data.config) };
  s.draft = copy(s.data.config);
  s.stale = S.modelDirty = false;
}

export function dirty() {
  const s=D.modelManager;
  if(!same(s.draft.order.sentence,s.base.config.order.sentence))s.draft.order.tags=[...s.draft.order.sentence];
  if(s.draft.prices){
    s.draft.prices=s.draft.prices.filter(p=>s.draft.models.some(m=>matches(p,m)));
    if(!s.draft.prices.length)delete s.draft.prices;
  }
  S.modelDirty = !same(s.draft,s.base.config);
}

export function changes(s) {
  const before = s.base.config, after = s.draft;
  const out=[];
  for (const m of after.models) {
    const old=before.models.find(o=>o.id===m.id);
    if (!old || !same(m,old)) out.push((old?'修改':'新增')+'「'+m.label+'」 · '+m.code+' · '+effortNames[m.effort]+(m.enabled?'':' · 已停用'));
  }
  for(const m of before.models) if(!after.models.some(o=>o.id===m.id))out.push('退役「'+m.label+'」');
  const seen=new Set();
  for(const m of after.models){
    const p=priceInfo(m),old=before.prices?.find(v=>matches(v,m));
    const key=JSON.stringify([m.channel,m.code]);
    if(!p || seen.has(key) || same(old?.rates,p.custom))continue;
    seen.add(key);
    out.push('「'+p.name+' · '+m.code+'」翻译单价　'+(p.rates?'每百万 token 输入 $'+p.rates[0]+'，输出 $'+p.rates[1]:'仅统计 token'));
  }
  for(const key of Object.keys(modules)) {
    const order=after.order[key];
    if(!same(before.order[key],order))out.push(modules[key][0]+'　'+(order.map(id=>model(id)?.label).join(' → ')||'空'));
  }
  return out;
}

function schedule(s) {
  clearTimeout(timer);
  if (s!==D.modelManager || S.page!=='models') return;
  const probing=Object.values(s.tests).some(t=>!t.error)||s.data?.probes.some(p=>inProgress(p));
  const fast=s.data?.pending || s.watching;
  timer=setTimeout(() => {
    if(document.hidden || s.busy) schedule(s);
    else refresh();
  },probing?950:fast?1800:18000);
}

export async function refresh() {
  const s=D.modelManager;
  if(!s || s.busy || S.page!=='models')return;
  clearTimeout(timer);
  controller?.abort();
  controller=new AbortController();
  const {signal}=controller;
  s.loading=true;
  try {
    const data=await v2('models',{opId:s.watching},{signal});
    if(signal.aborted || s!==D.modelManager)return;
    if(!data.config || !Array.isArray(data.nodes) || !Array.isArray(data.probes)) throw Error('未收到完整模型配置');
    s.data=data;
    for(const [k,t] of Object.entries(s.tests)){
      if(data.probes.some(p=>p.id===t.body.opId))delete s.tests[k];
      else if(!t.error&&Date.now()-t.start>15000)t.error='结果未确认，请重试';
    }
    s.error='';
    const op=data.operation;
    if (op && op.state!=='pending') {
      if(op.state==='live') {
        if(op.version===data.version && s.base?.version!==op.version)reset(s);
        const done=op.required.every(r=>data.nodes.some(n=>n.role===r && n.online && n.applied===op.version && !n.blocked));
        if(done||op.version<data.version){
          toast(done?'模型设置已生效':'已加载最新设置');
          s.watching='';
        }
      } else {
        toast(op.note || states[op.state]);
        s.watching='';
      }
    }
    if(!s.base || (!S.modelDirty && !s.dialog))reset(s);
    else s.stale=s.base.version!==data.version || !same(s.base.catalog,data.catalog);
    if(s.uncertain && (data.history.some(v=>v.opId===s.uncertain.id)||data.probes.some(p=>p.id===s.uncertain.id)))s.uncertain=null;
  } catch(error) {
    if(!signal.aborted)s.error=error.message;
  } finally {
    if(!signal.aborted && s===D.modelManager){s.loading=false;schedule(s);}
  }
}

function load(options={}) {
  D.modelManager ??= initial();
  const s=D.modelManager;
  s.panel=options.task?'order':'library';
  s.focus=options.task==='tags'?'sentence':options.task;
  refresh();
}
function unmount() {
  clearTimeout(timer);
  controller?.abort();
  D.modelManager.dialog=null;
  D.modelManager.loading=false;
}
export const model=id=>D.modelManager.draft.models.find(m=>m.id===id);
export const channel=id=>D.modelManager.data.channels.find(c=>c.id===id);
export const usage=id=>Object.keys(modules).filter(k=>D.modelManager.draft.order[k].includes(id));
export const provider=(c,k)=>serviceFor(k)==='translate'&&c?.role==='review'?c.translation:c;
export const canUse=(c,k)=>!!provider(c,k)?.scopes.includes(k) && (k!=='sentence'||provider(c,k).scopes.includes('tags'));
export const eligible=(m,k)=>m.enabled && canUse(channel(m.channel),k) && !(k==='adult'&&/gemini/i.test(m.code));
const translation=m=>provider(channel(m.channel),'sentence');
const matches=(p,m)=>{
  const c=translation(m);
  return c && c.id===p.channel && c.revision===p.revision && p.code===m.code;
};
export function priceInfo(m){
  const c=translation(m);
  if(!c || !c.scopes.some(k=>serviceFor(k)==='translate'))return;
  const custom=D.modelManager.draft.prices?.find(p=>matches(p,m))?.rates;
  const base=c.quotes?.find(q=>q[0]===m.code)?.slice(1);
  return {name:c.name,base,custom,rates:custom||base,editable:!!c.quotes,
    missing:!!c.priced && !custom && !c.priced.includes(m.code)};
}
function savePrice(s,d,m){
  if(!d.amounts || !priceInfo(m)?.editable)return;
  const c=translation(m), rates=d.amounts.map(Number);
  const empty=d.amounts.every(v=>String(v).trim()==='');
  if(!empty && !rates.every(v=>Number.isFinite(v) && v>0 && v<=1000))
    return '请同时填写输入、输出单价（大于 0 且不超过 1000），或同时留空。';
  const p=priceInfo(m);
  if(!empty && same(rates,p.rates))return;
  const prices=(s.draft.prices||[]).filter(v=>!matches(v,m));
  if(!empty && !same(rates,p.base))prices.push({channel:c.id,revision:c.revision,code:m.code,rates});
  s.draft.prices=prices;
}
export function blockedReason(m,k){
  const c=channel(m.channel);
  if(!c)return '原渠道已移除';
  if(!m.enabled)return '已停用';
  if(serviceFor(k)==='translate' && c.role==='review' && !c.translation)return '未开放翻译';
  if(!eligible(m,k))return '不支持这项用途';
  return '';
}
export const ready=(m,k)=>{
  const c=provider(channel(m.channel),k);
  return c && D.modelManager.data.imported?.[k]?.includes(c.id) && m.code===c.seed.code && m.effort===c.seed.effort;
};
export function evidence(m,k) {
  const c=provider(channel(m.channel),k);
  if(!c)return;
  return D.modelManager.data.probes.find(p=>p.spec.channel===c.id && p.spec.code===m.code &&
    p.spec.effort===m.effort && p.spec.revision===c.revision && p.spec.policy===c.policy && p.purpose===k);
}
export const inProgress=p=>['queued','claimed'].includes(p?.state);
export const testLabel=p=>p.state==='done' ? (failure[p.code]||'测试失败') : states[p.state];
export function move(key,id,step) {
  const s=D.modelManager, order=s.draft.order[key], i=order.indexOf(id);
  if(step===0) { if(i>=0)order.splice(i,1);else if(order.length<12 && eligible(model(id),key))order.push(id); }
  else if(i>=0 && i+step>=0 && i+step<order.length) {
    order.splice(i,1);
    order.splice(i+step,0,id);
  }
  if(key==='sentence')s.draft.order.tags=[...order];
  dirty();
}
export function open(kind, props={}) {
  const s=D.modelManager;
  s.dialog={kind,error:'',...props};
}
export function edit(m=null, key='', provider='') {
  const s=D.modelManager;
  const c=channel(m?.channel || provider) || s.data.channels.find(v=>!key || canUse(v,key));
  if(!c && !m)return toast('此用途尚未登记渠道');
  const form=m?copy(m):{id:crypto.randomUUID(),label:'',channel:c.id,...c.seed,enabled:true};
  open('edit',{existing:!!m,form,key,join:!!key});
}
const testKey=(m,k,c)=>JSON.stringify([c.id,c.revision,c.policy,m.code,m.effort,k]);
export function testState(m,k){
  const c=provider(channel(m.channel),k);
  if(!c)return null;
  return D.modelManager.tests[testKey(m,k,c)] || null;
}

// 每次点击只测当前用途，回执不明时始终复用同一个操作号。
export async function test(m,k) {
  const s=D.modelManager,c=provider(channel(m.channel),k);
  if(!c||!m.enabled||s.stale||s.busy||inProgress(evidence(m,k)))return;
  const key=testKey(m,k,c),previous=s.tests[key];
  if(previous&&!previous.error)return;
  const body=previous?.uncertain?previous.body:{opId:crypto.randomUUID(),confirm:true,
    purpose:k,model:copy(m),catalog:s.data.catalog[c.role]};
  const session=sessionId();
  s.tests[key]={body,start:Date.now(),uncertain:true};
  try{
    const reply=await v2Post('models/probe',body);
    if(reply.probe?.id!==body.opId)throw Object.assign(new Error(),{uncertain:true});
  }catch(error){
    if(s!==D.modelManager || session!==sessionId() || s.tests[key]?.body.opId!==body.opId)return;
    const uncertain=!!error.uncertain || error.status>=500;
    s.tests[key]={body,uncertain,error:uncertain?'结果未确认，请重试':error.message};
  }finally{
    if(s===D.modelManager&&session===sessionId()&&S.page==='models')await refresh();
  }
}

async function post(s, path, body) {
  const d=s.dialog;
  const session=sessionId();
  s.busy=true;
  controller?.abort();
  s.loading=false;
  clearTimeout(timer);
  try {
    const data=await v2Post('models/'+path,body);
    if(session!==sessionId() || s!==D.modelManager)return;
    if(path==='apply' && data.operation?.opId!==body.opId ||
       path==='cancel' && data.cancelled!==true ||
       path==='calibrate' && data.id!==body.id)throw Object.assign(new Error('结果尚未确认'),{uncertain:true});
    s.uncertain=null;
    if(path==='apply')s.watching=body.opId;
    if(d===s.dialog)s.dialog=null;
    toast(path==='apply'?'正在保存模型设置…':path==='cancel'?'已取消更改':'已记录人工校准');
  } catch(error) {
    if(s!==D.modelManager)return;
    if(error.uncertain||error.status>=500){
      if(path==='apply'){
        s.uncertain={id:body.opId,path,body:copy(body)};
        s.watching=body.opId;
      }
      s.dialog=null;
      toast('回执未确认，请核对记录');
    } else if(d)d.error=error.message;
    else toast(error.message);
  } finally {
    if(s===D.modelManager){s.busy=false;await refresh();}
  }
}

export function save(takeover=[],opId=crypto.randomUUID()){
  const s=D.modelManager;
  if(s.busy||s.stale||s.data.pending||s.uncertain)return;
  return post(s,'apply',{opId,config:{prices:[],...s.draft},expectedVersion:s.base.version,catalog:s.base.catalog,takeover});
}
export function confirm() {
  const s=D.modelManager, d=s.dialog;
  if(s.busy || !d)return;
  d.error='';
  const m=d.form;
  const direct=!S.modelDirty && ['price','edit','retire','enable'].includes(d.kind);
  if(d.kind==='price'){
    d.error=savePrice(s,d,m);
    if(d.error)return;
  } else if(d.kind==='edit') {
    m.label=m.label.trim();
    m.code=m.code.trim();
    if(!/^[\p{L}\p{N} _.+·()（）-]{1,40}$/u.test(m.label) || !/^[A-Za-z0-9][a-zA-Z0-9_.:/@+-]{0,79}$/.test(m.code)
       || /(?:^|[^a-z0-9])(?:sk-|aiza|bearer\s|api[_-]?key)|:\/\/|\.\./i.test(m.code+' '+m.label))
      return d.error='请填写简短显示名称和有效的上游模型 ID，不要填写密钥和地址。';
    if(s.draft.models.some(x=>x.id!==m.id && (x.label===m.label || (x.channel===m.channel && x.code===m.code && x.effort===m.effort))))
      return d.error='模型名称或渠道、型号和参数组合重复。';
    if(!channel(m.channel) || usage(m.id).some(k=>!eligible(m,k)) || (d.join && !eligible(m,d.key)))
      return d.error='此渠道不支持关联的用途，请先调整顺序。';
    if(d.join&&s.draft.order[d.key].length>=12)return d.error='该用途最多可选 12 个模型。';
    if(channel(m.channel).role==='translate' && !channel(m.channel).compatible && !/^gemini-/i.test(m.code))return d.error='Google 官方渠道只支持 Gemini。';
    d.error=savePrice(s,d,m);
    if(d.error)return;
    if(d.existing)Object.assign(model(m.id),m);
    else s.draft.models.push(copy(m));
    if(d.join)s.draft.order[d.key].push(m.id);
  } else if(d.kind==='retire') {
    for(const key of usage(m.id)) {
      const ids=s.draft.order[key].filter(id=>id!==m.id);
      if(!ids.length && !d.replace[key]) return d.error='请先指定替代模型，或在调用顺序中明确移出。';
    }
    for(const key of usage(m.id)){
      const ids=s.draft.order[key].filter(id=>id!==m.id);
      s.draft.order[key]=ids.length?ids:[d.replace[key]];
    }
    if(d.drop)s.draft.models=s.draft.models.filter(x=>x.id!==m.id);
    else model(m.id).enabled=false;
  } else if(d.kind==='enable')model(m.id).enabled=true;
  else if(d.kind==='discard')reset(s);
  else if(d.kind==='restore') {
    // 旧版本只覆盖当时已登记的进程，后接入的翻译或审核服务保留现状。
    const restored=copy(d.version.config);
    for(const role of Object.keys(roles)) {
      const owns=m=>m.channel.startsWith(role+'-');
      if(restored.models.some(owns) || d.version.roles?.includes(role))continue;
      restored.models.push(...copy(s.base.config.models.filter(owns)));
      for(const key of Object.keys(s.base.config.order))if(serviceFor(key)===role)restored.order[key]=copy(s.base.config.order[key]);
    }
    restored.order.tags=[...restored.order.sentence];
    restored.prices=copy(s.base.config.prices||[]);
    s.draft=restored;
  } else if(d.kind==='calibrate')return post(s,'calibrate',{id:d.item.id,confirm:true});
  else if(d.kind==='apply')return save(d.takeover,d.opId);
  else if(d.kind==='cancel')return post(s,'cancel',{opId:d.id});
  else if(d.kind==='retry')return post(s,s.uncertain.path,s.uncertain.body);
  dirty();s.dialog=null;
  if(direct && S.modelDirty)return save();
}
export default { title:'模型管理',load,unmount };

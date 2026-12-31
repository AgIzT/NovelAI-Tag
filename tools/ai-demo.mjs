// 仅供显式 --ai-demo 的回环内存预览。用同一个服务路由领取任务，无供应商网络请求。
import { onRequestPost } from '../functions/api/ai/[[path]].js';
import { directory } from './ai-test-env.mjs';

export async function startAiDemo(env) {
  const versions = { review:0, translate:0 };
  const channels = { review:directory(), translate:directory('translate') };
  Object.assign(channels.review[0], {name:'主中转',pool:'常规项目',models:['gemini-demo-fast']});
  Object.assign(channels.review[1], {name:'中转 B',pool:'审核项目',models:['gpt-demo-2']});
  channels.review.splice(1,0,{...channels.review[0],id:'review-extra',name:'中转 A',pool:'备用项目',
    seed:{code:'gemini-demo-fast',effort:'default'}});
  Object.assign(channels.translate[0], {name:'Google 官方翻译',pool:'翻译项目',models:['gemini-demo-2'],
    priced:['gemini-demo'],quotes:[['gemini-demo',1.5,7.5]]});
  for(const c of channels.review){
    const {id,name,pool,revision,seed,models,family}=c;
    const priced=id==='review-extra'?[]:[...new Set([seed.code,...models])];
    channels.translate.push({id:'translate-'+id,linked:id,name,pool,revision,seed,models,family,
      scopes:['tags','sentence'],policy:'demo-t',defaults:[],compatible:true,priced,quotes:priced.map(code=>[code,1,5])});
  }
  const post=async (role,action,data)=>{
    const token=role==='review'?env.COMMUNITY_MODERATOR_TOKEN:env.COMMUNITY_TRANSLATOR_TOKEN;
    const request=new Request('http://127.0.0.1/api/ai/'+role+'/'+action,{method:'POST',
      headers:{Authorization:'Bearer '+token},body:JSON.stringify(data)});
    const res=await onRequestPost({env,request,params:{path:[role,action]}});
    const body=await res.json();
    if(!body.ok)throw Error('模拟执行器 '+action+' '+res.status);
    return body;
  };
  const actual={};
  async function tick(role) {
    const tasks={};
    for(const c of channels[role])for(const k of c.scopes){
      const cfg=actual[role];
      const model=cfg?cfg.models.find(m=>m.id===cfg.order[k][0])?.code:channels[role].find(x=>x.defaults.includes(k))?.seed.code;
      tasks[k]??={available:!!model,model};
    }
    const data=await post(role,'sync',{protocol:1,canProbe:true,directory:channels[role],applied:versions[role],
      usage:{day:new Date().toISOString().slice(0,10),rows:[{id:channels[role][0].id,task:'test',calls:1,code:'ok',last:Date.now()}]},
      runtime:{tasks,applied:versions[role],dictionary:role==='translate'?'demo':''}});
    if(data.candidate)await post(role,'prepare',{version:data.candidate.version,opId:data.candidate.opId,
      catalog:data.catalog,accept:true});
    if(data.active){versions[role]=data.active.version;actual[role]=data.active.config;}
    if(data.probe){
      const {id,lease,spec}=data.probe;
      await post(role,'probe-result',{id,lease,actual:spec.code,elapsed:175,code:spec.code.includes('unavailable')?'network':'ok'});
    }
  }
  // 真实服务按主站规则切词查库，这里只用几个固定的词演示同一组接口。
  const table={m:{},d:{night:'夜晚',rain:'下雨','train station':'火车站',backlighting:'逆光'},a:{}};
  const missing=['train interior','green coat','as the last train pulls away','a woman opens a red umbrella. its reflection ripples in a puddle.',
    'she steps into the carriage. the station lights slide past the window.'];
  const answers=['列车内景','绿色外套','末班车缓缓驶离时','一名女子撑开红伞，倒影在水洼里泛起涟漪。','她走进车厢，站台的灯光从窗外掠过。'];
  let previous='';
  async function translations(){
    // 演示里的待审稿都是刚生成的，时间调旧一些，否则翻译会一直给审核让路
    await env.COMMUNITY_DB.prepare(`UPDATE submissions SET created_at=created_at-900000,updated_at=updated_at-900000
      WHERE status='pending' AND MAX(created_at,updated_at)>?`).bind(Date.now()-600000).run();
    const {enabled,words}=await post('translate','words',{after:0,key:''});
    const cfg=actual.translate, base=channels.translate[0];
    const first=cfg?cfg.models.find(m=>m.id===cfg.order.tags[0]):{id:base.id,code:base.seed.code,rates:base.quotes[0].slice(1)};
    const pending=missing.filter(key=>!words.some(w=>w.key===key && (w.zh||w.manual)));
    if(enabled && first && pending.length){
      const id=crypto.randomUUID();
      const {granted}=await post('translate','begin',{id,modelId:first.id,model:first.code,items:pending.length,chars:900,rates:first.rates||null});
      if(granted)await post('translate','finish',{id,state:'ok',input:760,output:2400,
        words:pending.map(key=>[key,answers[missing.indexOf(key)],'a'])});
    }
    const shard={schema:1,m:{...table.m},d:{...table.d},a:{}};
    for(const w of words){
      if(w.manual){shard.m[w.key]=w.manual;delete shard.d[w.key];}
      else if(w.via==='a' && !shard.d[w.key])shard.a[w.key]=w.zh;
    }
    const total=Object.keys(table.d).length+missing.length;
    const stats={works:1,translated:total-pending.length,pending:pending.length,skipped:0,coverage:Math.round((1-pending.length/total)*1000)};
    const next=JSON.stringify([shard,stats]);
    if(next!==previous)await post('translate','publish',{shard,stats});
    previous=next;
  }
  async function both(){for(const role of ['review','translate'])await tick(role);}
  await both();
  let busy=false;
  setInterval(async()=>{
    if(busy)return;
    busy=true;
    try{await both();await translations();}catch(e){console.warn(e.message);}finally{busy=false;}
  },600).unref();
}

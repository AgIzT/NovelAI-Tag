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
  const dictionary='demo';
  const words={night:'夜晚',rain:'下雨','train station':'火车站',backlighting:'逆光','train interior':'列车内景',
    'green coat':'绿色外套',hat:'帽子',lowres:'低分辨率',cityscape:'城市风景'};
  const sentences=['末班车缓缓驶离时，一名女子撑开了红伞。','她脚边的水洼里，红伞的倒影随水波晃动。',
    '她走进车厢。','站台的灯光从窗外掠过。'];
  async function translations(){
    const data=await post('translate','scan',{dictionary});
    for(let i=0;i<8;i++){
      const {job}=await post('translate','claim',{});
      if(!job)break;
      const items=job.units.map(u=>{
        const str=Array.from(job.text).slice(u.start,u.end).join('');
        const n=['As the last','Its reflection','She steps','The station'].findIndex(a=>str.startsWith(a));
        const zh=words[u.key] || sentences[n] || '演示译文';
        return {i:u.i,zh,via:words[u.key]?'d':'a'};
      });
      await post('translate','result',{id:job.id,source:job.source,lease:job.lease,
        scopeVersion:job.scopeVersion,dictionary,opId:crypto.randomUUID(),items,reason:''});
    }
    return data;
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

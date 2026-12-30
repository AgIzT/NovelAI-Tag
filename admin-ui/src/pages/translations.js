import { D, S } from '../state.js';
import { v2, v2Post, sessionId } from '../api.js';
import { toast } from '../ui.js';

export const modes = { auto:'自动翻译并展示', preview:'仅后台试译', off:'暂停新稿翻译' };
export const statuses = { missing:'待安排',waiting:'排队中',running:'处理中',ready:'已完成',preview:'待复核',
  partial:'部分完成',failed:'未完成',blocked:'已拦截',unknown:'待核账' };
export const batchStates = {active:'进行中',paused:'已暂停',done:'已完成',closed:'已终止'};
export const reasons = { dictionary:'仅匹配词库',filtered:'本地过滤',refused:'内容拦截',unknown:'用量待核实',
  daily:'已到当日上限',budget:'批次额度不足',network:'网络异常',limit:'渠道限流',server:'服务中断',timeout:'超时',
  config:'型号或参数不兼容',auth:'凭据或账单异常',format:'译文不合格',skipped:'有片段未翻译',stale:'范围或版本变化',
  no_model:'没有可用的翻译模型',no_price:'旧版未计价任务，可重试',expired:'上次处理未确认',cancelled:'已终止',too_long:'超过单栏限制',duplicate:'付款状态未确认' };
export function slotName(slot) {
  const parts=slot.split('-');
  return (parts[0]==='character'?'角色 '+(Number(parts[2])+1)+' · ':'')+(parts.includes('negative')?'负面':'正向');
}
export const usd=v=>'$'+(Number(v)/1e6).toFixed(4);
export const rawText=(f,p)=>Array.from(f.text).slice(p.start,p.end).join('');
const initial=()=>({data:null,jobs:[],filter:'',offset:0,work:'',index:0,item:null,slot:'',error:'',detailError:'',
  busy:false,fetching:false,loading:false,dialog:null});
let reads, details, timer;
const isLive=s=>s===D.zh && S.page==='translations';

function schedule(s) {
  clearTimeout(timer);
  if(!isLive(s))return;
  timer=setTimeout(()=>{
    if(document.hidden || s.busy || s.dialog) schedule(s);
    else refresh();
  },s.data?.counts.running || s.data?.counts.waiting || s.data?.batches.some(b=>b.state==='active') ? 5000 : 25000);
}
export async function refresh() {
  const s=D.zh;
  if(!isLive(s)||s.busy)return;
  reads?.abort();
  reads=new AbortController();
  const {signal}=reads;
  s.loading=true;
  clearTimeout(timer);
  try {
    const data=await v2('translations',{state:s.filter,offset:s.offset},{signal});
    if(!isLive(s)||signal.aborted)return;
    if(!data.settings||!Array.isArray(data.jobs))throw Error('未收到完整任务列表');
    s.data=data;
    s.error='';
    if(s.item&&!s.dialog&&!s.fetching && s.item.fields.some(f=>['running','waiting'].includes(f.state)))inspect(s.work,s.index,s.slot,true);
  } catch(e){ if(!signal.aborted)s.error=e.message; }
  finally{if(!signal.aborted){s.loading=false;schedule(s);}}
}

export async function inspect(id,index=0,slot='',quiet=false) {
  const s=D.zh;
  details?.abort();
  details=new AbortController();
  const {signal}=details;
  s.work=id;s.index=index;s.fetching=true;s.detailError='';
  if(!quiet)s.item=null;
  try {
    const data=await v2('translations/image',{id,image:index},{signal});
    if(!isLive(s)||signal.aborted)return;
    if(data.item?.image!==index||!Array.isArray(data.item.fields))throw Error('未收到完整逐图内容');
    s.item=data.item;
    s.slot=data.item.fields.some(f=>f.slot===slot)?slot:data.item.fields[0]?.slot || '';
  } catch(e) {
    if(!signal.aborted){s.item=null;s.detailError=e.message;}
  } finally{if(!signal.aborted)s.fetching=false;}
}
export function open(kind,values={}) {
  D.zh.dialog={kind,opId:crypto.randomUUID(),error:'',...values};
}
export function supplement(scope='all'){
  const {data,item,work,index}=D.zh;
  const cfg=data.settings, all=scope==='all';
  const target=all ? {scope} : {scope,work,image:index,entryVersion:item.revision};
  open('estimate',{target,title:all?'':item.title,zone:all?'all':item.zone,
    mode:cfg.mode==='auto'&&cfg.show?'auto':'preview',
    amount:cfg.dailyCap/1e6||0.5,checked:0,items:[],take:30});
  return confirm();
}

export function retryLabel(field){
  if(field.state==='missing')return '安排翻译';
  return field.parts.some(p=>!p.zh&&!p.kept)?'补译剩余项':'重新翻译';
}
export function openField(kind,f) {
  const s=D.zh;
  const ref={work:s.work,image:s.index,slot:f.slot,source:f.source,entryVersion:s.item.revision,scopeVersion:s.data.settings.version,version:f.version};
  open(kind,{ref,field:f,lines:f.parts.map(p=>({i:p.i,raw:rawText(f,p),zh:p.zh || ''}))});
}
export function select(filter,offset=0) {
  D.zh.filter=filter;D.zh.offset=offset;refresh();
}
function payload(d) {
  const base={opId:d.opId,confirm:true};
  if(d.kind==='settings')return {...base,expectedVersion:d.form.version,mode:d.form.mode,show:d.form.show,
    external:d.range!=='local',nsfwExternal:d.range==='all',dailyCap:d.range==='local'?d.form.dailyCap:Math.round(d.amount*1e6)};
  if(d.kind==='estimate'||d.kind==='start')return {...base,zone:d.zone,limit:d.limit,mode:d.mode,
    ...d.target,cap:Math.round(d.amount*1e6),digest:d.estimate?.digest};
  if(d.ref)return {...base,...d.ref,reconciled:d.reconciled===true,...(d.kind==='correct'&&{items:d.lines.map(p=>({i:p.i,zh:p.zh.trim()})).filter(p=>p.zh)})};
  return {...base,id:d.batch.id,revision:d.batch.revision,...(d.kind==='resume'&&{cap:Math.round(d.amount*1e6)})};
}

export async function confirm() {
  const s=D.zh,d=s.dialog;
  if(s.busy || !d)return;
  const session=sessionId();
  const action=d.kind;
  d.error='';
  if(d.range!=='local' && d.amount!==undefined&&(!Number.isFinite(d.amount)||d.amount<=0 || d.amount>100)) {
    d.error='金额应大于 0 且不超过 100 美元。';return;
  }
  if(action==='retry' && d.field.state==='unknown'&&!d.reconciled){d.error='请先核对账单，避免重复计费。';return;}
  if(action==='resume'&& Math.round(d.amount*1e6)<d.batch.cap){d.error='预算不能低于原上限。';return;}
  const frozen=d.request || payload(d);
  s.busy=true;reads?.abort();s.loading=false;
  try{
    let data;
    if(action==='estimate' && d.target?.scope==='all'){
      const unique=new Map();
      d.opId=frozen.opId=crypto.randomUUID();
      for(let page=0;;page++){
        data=await v2Post('translations/estimate',{...frozen,page});
        if(!isLive(s)||s.dialog!==d || session!==sessionId())return;
        if(!data.estimate?.digest)throw Error('清单未完成，请重新扫描');
        const {items,checked,more}=data.estimate;
        d.checked=checked;
        for(const text of items)unique.set(text,1+(unique.get(text)||0));
        if(!more)break;
      }
      d.items=[...unique].sort((a,b)=>b[1]-a[1]);
    }else data=await v2Post('translations/'+action,frozen);
    if(s!==D.zh || session!==sessionId() || !isLive(s))return;
    if(action==='estimate'){
      if(!data.estimate?.digest)throw Error('未收到有效清单');
      d.estimate=data.estimate;d.kind='start';
      return;
    }
    if(data.opId!==d.opId && data.batch!==(d.batch?.id || d.opId))throw Object.assign(new Error('回执未确认'),{uncertain:true});
    s.dialog=null;
    toast(({correct:'已发布校对，保留手工修改',release:'已发布本栏译文',retry:'已加入翻译队列',start:'已安排补译任务'})[action] || '已保存');
    if(s.work)await inspect(s.work,s.index,s.slot);
  } catch(e) {
    if(!isLive(s))return;
    if(action!=='estimate'&&(e.uncertain||e.status>=500)){
      d.request=frozen;
      d.error='操作结果未确认。请先刷新核对，继续将使用原请求编号。';
    }else d.error=e.message;
  } finally{
    s.busy=false;
    if(isLive(s))refresh();
  }
}

function load(options={}) {
  D.zh??=initial();
  refresh();
  if(options.id)inspect(options.id,options.image||0);
}
function unmount(){
  reads?.abort();details?.abort();clearTimeout(timer);D.zh=null;
}
export default {title:'绘集翻译',load,unmount};

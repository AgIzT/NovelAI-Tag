import { logOp } from './_admin-ops.js';
import { ensure, identifier } from './_ai-config.js';
import { aiDigest, WRITABLE } from './_ai-models.js';
import { validId } from './_lib.js';
import { publicContext, publicWork, settings, readImage, resolvedFields, CURRENT, currentArgs } from './_zh-source.js';
import { segmentPrompt, checkTranslations, heldPositions } from './_zh-prompts.js';
import { gaps,inspectGaps,frozenGaps } from './_zh-gaps.js';
import { projectZh } from './_zh-display.js';

const MODES=['off','preview','auto'];
const STATES=['waiting','running','ready','preview','partial','failed','blocked','unknown'];
const audit=(env,action,summary,target)=>logOp(env,{action:'zh-'+action,summary,target,source:'v2'});
const firstDay=now=>now-now%86400000;
const money=value=>Number.isSafeInteger(value)&&value>=0&&value<=100000000;
const cleanSettings=c=>({version:c.revision,mode:c.mode,show:!!c.show_zh,external:!!c.external,
  nsfwExternal:!!c.nsfw_external,dailyCap:c.daily_cap,since:c.since_ms,dictionary:c.dictionary,lastScan:c.scanned_at});
const batchColumns=`b.id,b.revision,b.state,b.mode,b.cap,b.size,b.position,b.skipped,b.zone,b.created_at,b.started_at,
  (SELECT COALESCE(SUM(charge),0) FROM zh_attempts WHERE batch=b.id) AS spend,
  (SELECT COUNT(*) FROM zh_attempts WHERE batch=b.id AND price_in=0) AS unpriced,
  (SELECT COUNT(*) FROM zh_jobs WHERE batch=b.id AND state='failed' AND reason='cancelled') AS cancelled,
  (SELECT COUNT(*) FROM zh_jobs WHERE batch=b.id AND state IN ('waiting','running')) AS pending`;

async function overview(env,params,now) {
  const db=env.COMMUNITY_DB;
  const state=params.get('state') || '';
  const offset=Math.min(1000000,Math.max(0,parseInt(params.get('offset'),10)||0));
  const id=params.get('id') || '';
  ensure(!state || STATES.includes(state),'筛选条件无效');
  ensure(!id || validId(id),'作品编号格式不正确');
  const conditions=["j.state<>'gone'","s.status='approved'",'s.purged_at=0','s.withdrawn_at=0'];
  const args=[];
  if(state){conditions.push('j.state=?');args.push(state);}
  if(id){conditions.push('j.work=?');args.push(id);}
  const [cfg,node,counts,list,batches,spend]=await db.batch([
    db.prepare('SELECT * FROM zh_settings WHERE singleton=1'),
    db.prepare("SELECT runtime,seen_at FROM ai_nodes WHERE role='translate'"),
    db.prepare(`SELECT j.state,COUNT(*) AS n,SUM(j.reason='cancelled' AND j.state='failed') AS cancelled FROM zh_jobs j JOIN submissions s ON j.work=s.id
      WHERE j.state<>'gone' AND s.status='approved' AND s.purged_at=0 AND s.withdrawn_at=0 GROUP BY j.state`),
    db.prepare(`SELECT j.id,j.work,j.image,j.slot,j.state,j.reason,j.updated_at,j.locked,j.candidate IS NOT NULL AS preview,
       s.title FROM zh_jobs j JOIN submissions s ON j.work=s.id WHERE ${conditions.join(' AND ')}
       ORDER BY j.updated_at DESC,j.id LIMIT 31 OFFSET ?`).bind(...args,offset),
    db.prepare(`SELECT ${batchColumns} FROM zh_batches b ORDER BY b.created_at DESC LIMIT 10`),
    db.prepare(`SELECT COALESCE(SUM(charge),0) AS spend,COUNT(*) AS requests,
       COALESCE(SUM(input),0) AS input,COALESCE(SUM(output),0) AS output,
       COUNT(CASE WHEN price_in=0 THEN 1 END) AS unpriced,
       COUNT(CASE WHEN price_in>0 AND (state IN ('reserved','unknown') OR input IS NULL) THEN 1 END) AS unsettled
       FROM zh_attempts WHERE created_at>=?`).bind(firstDay(now)),
  ]);
  const status=node.results[0];
  return {demo:env.LOCAL_AI_DEMO===true,settings:cleanSettings(cfg.results[0]),
    runtime:status?{...JSON.parse(status.runtime),online:now-status.seen_at<120000}:null,
    counts:Object.fromEntries(counts.results.map(v=>[v.state,v.n])),cancelled:counts.results.find(v=>v.state==='failed')?.cancelled||0,
    jobs:list.results.slice(0,30),offset,
    more:list.results.length>30,batches:batches.results,usage:spend.results[0]};
}

async function saveSettings(env,input,now) {
  const db=env.COMMUNITY_DB;
  const { mode,show,external,nsfwExternal,dailyCap,expectedVersion }=input;
  const id=identifier(input.opId);
  const prev=await settings(env);
  if(prev.op_id===id)return {opId:id,settings:cleanSettings(prev)};
  ensure(MODES.includes(mode) && [show,external,nsfwExternal].every(v=>typeof v==='boolean') &&
    (!nsfwExternal||external) && money(dailyCap) && (!external||dailyCap>0),'请核对翻译模式、范围和每日预算');
  ensure(!external || input.confirm===true,'需要确认已获准的范围和付费额度');
  const row=await db.prepare(`UPDATE zh_settings SET mode=?,show_zh=?,external=?,nsfw_external=?,daily_cap=?,
    revision=revision+1,op_id=?,scanned=0,since_ms=CASE WHEN mode='off' AND ?<>'off' THEN ? ELSE since_ms END
    WHERE singleton=1 AND revision=? AND ${WRITABLE} RETURNING *`)
    .bind(mode,Number(show),Number(external),Number(nsfwExternal),dailyCap,id,mode,now,expectedVersion).first();
  ensure(row,'翻译设置已更新，请刷新核对',409);
  await audit(env,'settings','绘集翻译 '+mode+' · '+(external?(nsfwExternal?'两区允许外发':'仅常规区允许外发'):'只用词库'),id);
  return {opId:id,settings:cleanSettings(row)};
}

async function selectedFields(env,input,cfg) {
  const {work,image,scope}=input;
  ensure(validId(work)&&['image','work'].includes(scope),'请确认补译的作品与范围');
  const src=await publicWork(env,work);
  ensure(src && src.revision===input.entryVersion,'作品已变化，请刷新后核对',409);
  ensure(Number.isInteger(image)&&image>=0&&src.entry.images[image],'目标图片已变化',409);
  const external=!!cfg.external && (src.zone==='safe'||!!cfg.nsfw_external);
  const fields=await resolvedFields(env,src,scope==='image'?image:null);
  const {results}=await env.COMMUNITY_DB.prepare('SELECT source,state,revision,locked,reason,candidate,published,omitted,pinned FROM zh_jobs WHERE work=?').bind(work).all();
  const jobs=new Map(results.map(r=>[r.source,r]));
  const targets=[];
  let chars=0,units=0;
  for (const f of fields) {
    const prior=jobs.get(f.source);
    const missing=gaps(f,prior,external);
    if(!missing.length)continue;
    units+=missing.length;
    targets.push({source:f.source,image:f.image,slot:f.slot,version:prior?.revision||0});
    chars+=f.text.length;
  }
  const plan=targets.length?[[work,src.revision,targets]]:[];
  return {plan,zone:src.zone,scope,limit:1,size:plan.length,images:scope==='work'?src.entry.images.length:1,
    fields:targets.length,units,chars,digest:await aiDigest([cfg.revision,src.zone,scope,plan])};
}

async function estimate(env,input,cfg) {
  if(input.scope)return selectedFields(env,input,cfg);
  const limit=Number(input.limit),zone=input.zone;
  ensure([20,50,100,500,1000].includes(limit)&&['safe','nsfw'].includes(zone),'补译范围不正确');
  const ctx=await publicContext(env);
  ensure(zone==='safe'||ctx.nsfw,'NSFW 区已关闭',409);
  const {results}=await env.COMMUNITY_DB.prepare(`SELECT s.id,s.revision,s.image_count,length(s.record) AS chars
    FROM submissions s LEFT JOIN zh_seen z ON z.id=s.id WHERE s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0
      AND (COALESCE(z.enrolled,0)=0 OR EXISTS(SELECT 1 FROM zh_jobs j
        WHERE j.work=s.id AND j.locked=0 AND j.state IN ('partial','failed','ready')
          AND (j.reason='cancelled' OR (? AND j.reason='dictionary'))))
      AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=s.id)
      AND s.nsfw=? AND ${WRITABLE}
    ORDER BY s.published_at DESC,s.id LIMIT ?`).bind(Number(cfg.external && (zone==='safe'||!!cfg.nsfw_external)),Number(zone==='nsfw'),limit).all();
  const rows=results.filter(r=>!ctx.hidden.has(r.id)&&!ctx.sync.hidden.has(r.id));
  const plan=rows.map(r=>[r.id,r.revision]);
  const chars=rows.reduce((sum,r)=>sum+r.chars,0);
  return {plan,zone,limit,size:plan.length,images:rows.reduce((sum,r)=>sum+r.image_count,0),chars,
    digest:await aiDigest([cfg.revision,zone,limit,plan])};
}

async function batchAction(env,action,input,now) {
  const db=env.COMMUNITY_DB;
  const cfg=await settings(env);
  if(action==='estimate') {
    if(input.scope==='all')return inspectGaps(env,input,cfg,now);
    const {plan,...summary}=await estimate(env,input,cfg);
    return {estimate:summary};
  }
  const id=identifier(input.opId);
  if(action==='start') {
    const prior=await db.prepare('SELECT id FROM zh_batches WHERE op_id=?').bind(id).first();
    if(prior)return {batch:prior.id};
    const e=input.scope==='all'?await frozenGaps(db,id,cfg,now):await estimate(env,input,cfg);
    ensure(e.size && e.digest===input.digest,'待补清单已变化，请重新估量',409);
    ensure(input.confirm===true && money(input.cap) && input.cap>0 && ['preview','auto'].includes(input.mode),
      '请确认补译范围、模式和预算');
    const result=await db.prepare(`INSERT OR IGNORE INTO zh_batches
      (id,op_id,state,mode,cap,created_at,started_at,settings_version,size,chars,zone,plan)
      SELECT ?,?,'active',?,?,?,?,?,?,?,?,? WHERE ${WRITABLE}
       AND EXISTS(SELECT 1 FROM zh_settings WHERE revision=?)
       AND NOT EXISTS(SELECT 1 FROM zh_batches WHERE state IN ('active','paused')) RETURNING id`)
      .bind(id,id,input.mode,input.cap,now,now,cfg.revision,e.size,e.chars,e.zone,JSON.stringify(e.plan),cfg.revision).first();
    ensure(result,'有批次尚未结束，或设置已更改，请刷新核对',409);
    await audit(env,'start',(e.scope==='all'?'补齐全部缺项 · '+e.fields+' 栏':e.scope?'按'+(e.scope==='image'?'单图':'整篇')+'补译 · '+e.fields+' 栏':'启动历史补译 · '+e.size+' 篇')+' · '+input.mode,id);
    return {batch:id};
  }
  const target=identifier(input.id);
  ensure(['pause','resume','finish'].includes(action),'未知补译操作',404);
  const next={pause:'paused',resume:'active',finish:'closed'}[action];
  const batch=await db.prepare('SELECT * FROM zh_batches WHERE id=?').bind(target).first();
  ensure(batch,'批次已不存在',409);
  if(batch.last_op===id)return {batch:target};
  ensure(input.revision===batch.revision,'批次状态已改变，请刷新核对',409);
  const cap=action==='resume' && input.cap!==undefined ? input.cap : batch.cap;
  ensure(money(cap) && cap>=batch.cap && (cap===batch.cap || input.confirm===true),'追加预算需要确认，且不能低于原预算');
  const actions=[db.prepare(`UPDATE zh_batches SET state=?,cap=?,last_op=?,revision=revision+1
    WHERE id=? AND state=? AND revision=? AND ${WRITABLE} RETURNING id`)
    .bind(next,cap,id,target,action==='pause'?'active':'paused',batch.revision)];
  if(next==='closed')actions.push(db.prepare(`UPDATE zh_jobs SET
      state=CASE WHEN EXISTS(SELECT 1 FROM zh_attempts a WHERE a.job=zh_jobs.id AND a.lease=zh_jobs.lease
        AND a.state IN ('reserved','unknown','ok')) THEN 'unknown' ELSE 'failed' END,
      reason='cancelled',updated_at=?,lease='',recheck='',revision=revision+1
      WHERE batch=? AND state IN ('waiting','running') AND ${WRITABLE} AND
      EXISTS(SELECT 1 FROM zh_batches WHERE id=? AND state='closed' AND last_op=?)`).bind(now,target,target,id));
  const [updated]=await db.batch(actions);
  ensure(updated.results.length,'批次状态已改变，请刷新核对',409);
  await audit(env,action,'历史补译 · '+next+(cap!==batch.cap?' · 调整预算至 $'+cap/1e6:''),target);
  return {batch:target};
}

async function updateField(env,action,input,now) {
  const db=env.COMMUNITY_DB, op=identifier(input.opId);
  ensure(validId(input.work) && Number.isInteger(input.image) && input.image>=0 && input.image<25,'请核对作品和图片序号');
  const src=await publicWork(env,input.work);
  ensure(src,'作品尚未公开或已变更',409);
  const field=(await resolvedFields(env,src,input.image)).find(f=>f.slot===input.slot);
  ensure(field && field.source===input.source,'该栏原文已经变化，请刷新',409);
  const prior=await db.prepare('SELECT * FROM zh_jobs WHERE work=? AND source=?').bind(src.id,input.source).first();
  if(prior?.last_op===op)return {opId:op};
  ensure(input.entryVersion===src.revision && input.version===(prior?.revision || 0),'版本已经变化，请重新核对译文',409);
  const key=prior?.id||crypto.randomUUID();
  let saved;
  if(action==='correct') {
    // 只把管理员实际改过的片段标记为人工，未改动的译文保留来源。
    const existing=new Map(JSON.parse(prior?.candidate ?? prior?.published ?? '[]').map(p=>[p.i,p]));
    ensure(!['waiting','running','unknown'].includes(prior?.state),'请先等待任务结束或核对回执',409);
    const units=segmentPrompt(field.text,field.segment);
    const values=checkTranslations(units,input.items,true,existing);
    const pinned=new Set(JSON.parse(prior?.pinned||'[]'));
    const omitted=JSON.parse(prior?.omitted||'[]');
    for(const v of values){
      if(existing.get(v.i)?.zh===v.zh)v.via=existing.get(v.i).via;
      else pinned.add(v.i);
      // 被拦过的位置后来可以从词库拿到释义，校对别处不能把它重新放进外发队列。
      existing.delete(v.i);
    }
    // 由有译文变为留空是人工决定。之前从没填过的空白可以继续补。
    for(const i of existing.keys())pinned.add(i);
    ensure(values.length||pinned.size,'请至少填写一条中文');
    ensure(input.confirm===true,'请确认以人工译文发布');
    const locked=Number(!!prior?.locked || pinned.size===units.length);
    const complete=new Set([...pinned,...values.map(v=>v.i),...omitted]);
    const state=locked||complete.size===units.length?'ready':'partial';
    saved=await db.prepare(`INSERT INTO zh_jobs(id,work,source,image,slot,mode,state,locked,last_op,updated_at,published,pinned,omitted)
      SELECT ?,?,?,?,?,'auto',?,?,?,?,?,?,? WHERE ${CURRENT}
      ON CONFLICT(work,source) DO UPDATE SET state=excluded.state,reason='',locked=excluded.locked,
        pinned=excluded.pinned,omitted=excluded.omitted,redo=0,recheck='',
        image=excluded.image,slot=excluded.slot,published=excluded.published,candidate=NULL,lease='',
        revision=zh_jobs.revision+1,last_op=excluded.last_op,updated_at=excluded.updated_at
        WHERE zh_jobs.revision=? RETURNING id`)
      .bind(key,src.id,input.source,input.image,input.slot,state,locked,op,now,JSON.stringify(values),
        JSON.stringify([...pinned]),JSON.stringify(omitted),...currentArgs(src),input.version).first();
  } else if(action==='release'){
    ensure(input.confirm===true,'请先复核译文');
    const covered=heldPositions(prior);
    for(const value of JSON.parse(prior?.candidate||'[]'))covered.add(value.i);
    const state=covered.size===segmentPrompt(field.text,field.segment).length?'ready':'partial';
    saved=await db.prepare(`UPDATE zh_jobs SET state=?,published=candidate,candidate=NULL,
      revision=revision+1,last_op=?,updated_at=? WHERE id=? AND revision=? AND candidate IS NOT NULL
      AND locked=0 AND state NOT IN ('running','waiting','gone','blocked','unknown') AND ${CURRENT} RETURNING id`)
      .bind(state,op,now,key,input.version,...currentArgs(src)).first();
  } else {
    ensure(action==='retry'&&input.confirm===true,'请确认重试此栏');
    ensure(!prior?.locked && !['blocked','running','waiting'].includes(prior?.state),'人工译文、拦截项及在途任务不可重试',409);
    ensure(prior?.state!=='unknown'||input.reconciled===true,'请先核对供应商账单，确认可再次计费',409);
    const held=heldPositions(prior);
    const eligible=segmentPrompt(field.text,field.segment).filter(u=>!held.has(u.i));
    ensure(eligible.length,'本栏仅剩人工保留或已排除的条目，无需重译',409);
    const translated=new Set(JSON.parse(prior?.candidate??prior?.published??'[]').map(v=>v.i));
    const redo=Number(eligible.every(u=>translated.has(u.i)));
    const cfg=await settings(env);
    ensure(input.scopeVersion===cfg.revision,'外发范围或预算已变，请重新确认',409);
    if(prior?.batch)ensure(!await db.prepare("SELECT id FROM zh_batches WHERE id=? AND state IN ('active','paused')")
      .bind(prior.batch).first(),'该栏仍属于未结束的批次，请结束后再单独重试',409);
    saved=await db.prepare(`INSERT INTO zh_jobs(id,work,source,image,slot,mode,state,last_op,updated_at)
      SELECT ?,?,?,?,?,?,'waiting',?,? WHERE ${CURRENT} AND EXISTS(SELECT 1 FROM zh_settings WHERE revision=?)
      ON CONFLICT(work,source) DO UPDATE SET state='waiting',reason='',batch='',lease='',redo=?,recheck='',mode=excluded.mode,
        image=excluded.image,slot=excluded.slot,attempt=0,available_at=0,updated_at=excluded.updated_at,
        revision=zh_jobs.revision+1,last_op=excluded.last_op WHERE zh_jobs.revision=? AND locked=0 RETURNING id`)
      .bind(key,src.id,input.source,input.image,input.slot,cfg.mode==='auto' && !prior?.candidate?'auto':'manual',op,now,...currentArgs(src),cfg.revision,redo,input.version).first();
  }
  ensure(saved,'内容已经变化，未覆盖',409);
  if(action!=='retry')await projectZh(env,src.id).catch(()=>{});
  await audit(env,action,({release:'发布试译',retry:'重试翻译',correct:'校对译文'})[action]+' · 第 '+(field.image+1)+' 张',src.id);
  return {opId:op};
}

export async function adminTranslations(env,route,input,params) {
  const action=route.split('/')[1] || '';
  const now=Date.now();
  if(!input) {
    if(action==='image') {
      const result=await readImage(env,params.get('id'),Number(params.get('image')),true);
      ensure(result,'作品暂不可用或正在同步',409);
      return {item:result};
    }
    ensure(!action,'未知翻译接口',404);
    return overview(env,params,now);
  }
  if(action==='settings')return saveSettings(env,input,now);
  if(['estimate','start','pause','resume','finish'].includes(action))return batchAction(env,action,input,now);
  if(['release','correct','retry'].includes(action))return updateField(env,action,input,now);
  ensure(false,'未知翻译操作',404);
}

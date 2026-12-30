import { ensure, identifier, modelCode } from './_ai-config.js';
import { WRITABLE, aiDigest, validSharedRoutes } from './_ai-models.js';
import { publicContext, publicWork, indexWork, sourceForJob, settings, CURRENT, currentArgs } from './_zh-source.js';
import { checkTranslations, heldPositions } from './_zh-prompts.js';
import { tagZhKey, LOOKUP_ORDER } from '../site/assets/app/tag-zh-core.js';
import { nextGap } from './_zh-gaps.js';
import { projectZh } from './_zh-display.js';

// 领取只保护本次处理。派发前另占预算，已派发而结果不明的任务绝不自动重问。
const LEASE_MS=180000;
const activeBatch="EXISTS(SELECT 1 FROM zh_batches b WHERE b.id=zh_jobs.batch AND b.state='active')";
const canWork=`((batch='' AND (mode='manual' OR (SELECT mode FROM zh_settings WHERE singleton=1)<>'off')) OR ${activeBatch})`;
const notHidden="EXISTS(SELECT 1 FROM submissions s WHERE s.id=zh_jobs.work AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0)";
const uncertain=`EXISTS(SELECT 1 FROM zh_attempts a WHERE a.job=zh_jobs.id AND a.lease=zh_jobs.lease AND a.state IN ('reserved','ok','unknown','refused'))`;
// 可领取计数只提示执行器开多少个并发槽。真正领取仍由单条 UPDATE 判断并生成独立租约。
const waitingJobs=`SELECT j.id FROM zh_jobs j JOIN submissions s ON j.work=s.id
      WHERE j.state='waiting' AND j.locked=0 AND j.available_at<=? AND s.status='approved' AND s.purged_at=0 AND s.withdrawn_at=0
      AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=s.id)
      AND ((j.batch='' AND (j.mode='manual' OR (SELECT mode FROM zh_settings WHERE singleton=1)<>'off')) OR
          EXISTS(SELECT 1 FROM zh_batches b WHERE b.id=j.batch AND b.state='active'))
      ORDER BY j.batch<>'',j.available_at,j.updated_at,j.id`;
async function capacityHint(db,now,capacity) {
  if(!capacity)return {};
  const {results}=await db.prepare(`${waitingJobs} LIMIT ?`).bind(now,capacity).all();
  return {available:results.length};
}

const dayStart=now=>now-now%86400000;
const canSend=(cfg,zone)=>!!cfg.external && (zone==='safe'||!!cfg.nsfw_external);

async function recover(db,now) {
  await db.batch([
    db.prepare(`UPDATE zh_jobs SET state=CASE WHEN ${uncertain} THEN 'unknown' ELSE 'waiting' END,
      reason='expired',revision=revision+1,available_at=?,updated_at=?,lease=''
      WHERE state='running' AND expires<=? AND ${WRITABLE}`).bind(now+10000,now,now),
    db.prepare(`UPDATE zh_batches SET state='done',revision=revision+1 WHERE state='active' AND position>=size
      AND NOT EXISTS(SELECT 1 FROM zh_jobs j WHERE j.batch=zh_batches.id AND j.state IN ('waiting','running')) AND ${WRITABLE}`),
  ]);
}

// 人工指定图片或整篇时，先按确认过的栏位版本核对，不能把其它图片也带进批次。
async function indexSelection(db,batch,src,targets,dictionary,now) {
  const plan=targets.map(t=>({...t,id:crypto.randomUUID()}));
  await db.prepare(`INSERT INTO zh_jobs(id,work,source,image,slot,batch,mode,state,dictionary,updated_at)
    SELECT json_extract(p.value,'$.id'),?,json_extract(p.value,'$.source'),json_extract(p.value,'$.image'),
      json_extract(p.value,'$.slot'),?,?,'waiting',?,? FROM json_each(?) p
      LEFT JOIN zh_jobs j ON j.work=? AND j.source=json_extract(p.value,'$.source')
    WHERE COALESCE(j.revision,0)=json_extract(p.value,'$.version') AND COALESCE(j.locked,0)=0
      AND (j.id IS NULL OR j.state IN ('failed','partial','ready'))
      AND ${CURRENT} AND EXISTS(SELECT 1 FROM zh_batches WHERE id=? AND state='active')
    ON CONFLICT(work,source) DO UPDATE SET image=excluded.image,slot=excluded.slot,batch=excluded.batch,
      mode=CASE WHEN zh_jobs.candidate IS NOT NULL THEN 'preview' ELSE excluded.mode END,
      state='waiting',attempt=0,reason='',redo=0,recheck='',available_at=0,updated_at=excluded.updated_at,
      revision=zh_jobs.revision+1 WHERE zh_jobs.locked=0`)
    .bind(src.id,batch.id,batch.mode,dictionary,now,JSON.stringify(plan),src.id,...currentArgs(src),batch.id).run();
}

async function historyStep(env,batch,ctx,cfg,dictionary,now) {
  const db=env.COMMUNITY_DB;
  const [id,revision,targets,zone]=batch.zone==='all'?await nextGap(db,batch):JSON.parse(batch.plan)[batch.position];
  if (ctx.sync.pending && await db.prepare('SELECT id FROM community_public_changes WHERE id=?').bind(id).first()) return false;
  const src=await publicWork(env,id,ctx);
  const ok=src && src.revision===revision && src.zone===(zone||batch.zone);
  if(ok && targets)await indexSelection(db,batch,src,targets,dictionary,now);
  else if(ok && !await indexWork(env,src,cfg,dictionary,now,batch))return false;
  await db.prepare(`UPDATE zh_batches SET position=position+1,skipped=skipped+?
    WHERE id=? AND state='active' AND position=? AND ${WRITABLE}`)
    .bind(ok?0:1,batch.id,batch.position).run();
  return true;
}

// 词表更新只做本地精确匹配，不领模型租约，不进入派发、计费和重试流程。
async function nextLookup(env,ctx,dictionary){
  const db=env.COMMUNITY_DB;
  const job=await db.prepare(`SELECT j.* FROM zh_jobs j JOIN submissions s ON s.id=j.work
    WHERE j.recheck<>'' AND j.recheck=? AND j.locked=0 AND j.candidate IS NULL AND j.reason<>'cancelled'
    AND j.state IN ('partial','ready','failed','blocked') AND (j.published IS NOT NULL OR (j.mode='auto' AND (SELECT mode FROM zh_settings WHERE singleton=1)='auto'))
    AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND (s.nsfw=0 OR ?)
    AND NOT EXISTS(SELECT 1 FROM community_public_changes c WHERE c.id=s.id)
    AND NOT EXISTS(SELECT 1 FROM zh_batches WHERE state IN ('active','paused'))
    AND j.work NOT IN (SELECT value FROM json_each(?)) ORDER BY j.id LIMIT 1`)
    .bind(dictionary,Number(ctx.nsfw),JSON.stringify([...ctx.hidden,...ctx.sync.hidden])).first();
  if(!job)return;
  const src=await sourceForJob(env,job,ctx);
  if(!src){
    await db.prepare(`UPDATE zh_jobs SET recheck='' WHERE id=? AND revision=? AND recheck=? AND ${WRITABLE}`)
      .bind(job.id,job.revision,dictionary).run();
    return;
  }
  const chars=Array.from(src.field.text),pinned=new Set(JSON.parse(job.pinned));
  const units=src.units.flatMap(u=>{
    if(pinned.has(u.i))return [];
    const key=u.key||tagZhKey(chars.slice(u.start,u.end).join(''));
    return key?[{i:u.i,key}]:[];
  });
  return {id:job.id,revision:job.revision,source:job.source,dictionary,units};
}

async function applyLookup(env,input,now){
  const db=env.COMMUNITY_DB;
  const dictionary=identifier(input.dictionary);
  const job=await db.prepare(`SELECT * FROM zh_jobs WHERE id=? AND source=? AND revision=? AND recheck=?
    AND locked=0 AND candidate IS NULL AND reason<>'cancelled' AND state IN ('partial','ready','failed','blocked')`)
    .bind(identifier(input.id),input.source,input.revision,dictionary).first();
  if(!job)return {applied:false};
  const src=await sourceForJob(env,job);
  if(!src)return {applied:false};
  const pinned=new Set(JSON.parse(job.pinned));
  const current=new Map(JSON.parse(job.published||'[]').map(v=>[v.i,v]));
  for(const v of checkTranslations(src.units,input.items)){
    ensure(!pinned.has(v.i),'人工保留的编号不能自动覆盖');
    const old=current.get(v.i);
    if(!old || (v.via!=='a' && LOOKUP_ORDER.indexOf(v.via)<=LOOKUP_ORDER.indexOf(old.via)))current.set(v.i,v);
  }
  const values=checkTranslations(src.units,[...current.values()]);
  const body=values.length?JSON.stringify(values):job.published;
  const ready=new Set([...pinned,...current.keys()]).size===src.units.length;
  const row=await db.prepare(`UPDATE zh_jobs SET dictionary=?,recheck='',published=?,
    state=CASE WHEN ? THEN 'ready' WHEN ? AND state='failed' THEN 'partial' ELSE state END,
    reason=CASE WHEN ? THEN '' ELSE reason END,revision=revision+1,updated_at=CASE WHEN published IS NOT ? THEN ? ELSE updated_at END
    WHERE id=? AND revision=? AND recheck=? AND locked=0 AND candidate IS NULL AND ${CURRENT}
    AND (published IS NOT NULL OR (mode='auto' AND (SELECT mode FROM zh_settings WHERE singleton=1)='auto'))
    AND NOT EXISTS(SELECT 1 FROM zh_batches WHERE state IN ('active','paused')) RETURNING id`)
    .bind(dictionary,body,Number(ready),Number(values.length>0),Number(ready),body,now,job.id,job.revision,
      dictionary,...currentArgs(src)).first();
  if(row && body!==job.published)await projectZh(env,src.id).catch(()=>{});
  return {applied:!!row};
}

export async function scanTranslations(env,input,now) {
  const db=env.COMMUNITY_DB;
  const dictionary=identifier(input.dictionary);
  const capacity=input.capacity ?? 0;
  ensure(Number.isInteger(capacity) && capacity>=0 && capacity<=24,'并发数无效');
  await recover(db,now);
  const cfg=await settings(env);
  const active=await db.prepare("SELECT * FROM zh_batches WHERE state='active' LIMIT 1").first();
  if(cfg.mode==='off'&&!active){
    const projecting=await projectZh(env).catch(()=>false);
    const manual=await db.prepare(`SELECT 1 FROM zh_jobs WHERE state='waiting' AND mode='manual' AND batch=''
      AND available_at<=? LIMIT 1`).bind(now).first();
    return {more:projecting,idle:!manual&&!projecting,...(manual?await capacityHint(db,now,capacity):{available:0})};
  }
  const batch=active && active.position<active.size?active:null;
  const ctx=await publicContext(env);
  let more=false;
  // 每轮最多整理少量正文。没有新增时只查版本，避免每分钟重新扫描整张名单。
  if(cfg.mode!=='off' && (ctx.sync.publishedVersion!==cfg.scanned || cfg.last_zone!==Number(ctx.nsfw) ||
     cfg.dictionary!==dictionary || now-cfg.scanned_at>=3600000)) {
    const {results}=await db.prepare(`SELECT s.id,s.revision FROM submissions s LEFT JOIN zh_seen z ON z.id=s.id
      WHERE s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND (s.nsfw=0 OR ?=1)
      AND (z.id IS NULL OR z.revision<>s.revision OR z.dictionary<>?)
      AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=s.id)
      ORDER BY s.published_at DESC,s.id LIMIT 4`).bind(Number(ctx.nsfw),dictionary).all();
    for(const rec of results) {
      const src=await publicWork(env,rec.id,ctx);
      if(src)await indexWork(env,src,cfg,dictionary,now);
      else if(!ctx.hidden.has(rec.id)) {
        // 不公开的旧分级也要越过，不能反复占据队首。重新开放分区时重新核对。
        await db.prepare(`INSERT INTO zh_seen(id,revision,shape,dictionary,seen_at)
          SELECT ?,?,'hidden',?,? WHERE ${WRITABLE}
          ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,dictionary=excluded.dictionary,seen_at=excluded.seen_at`)
          .bind(rec.id,rec.revision,dictionary,now).run();
      }
    }
    more=results.length>=4;
    if(!more){
      // 修复旧版丢失的刷新标记。只重建已发布稿的展示结果，不把它们当作新的翻译任务。
      if(cfg.last_zone!==Number(ctx.nsfw) || !cfg.scanned || now-cfg.scanned_at>=3600000){
        await db.prepare(`INSERT OR IGNORE INTO zh_refresh(work)
          SELECT DISTINCT j.work FROM zh_jobs j JOIN submissions s ON s.id=j.work
          LEFT JOIN zh_display d ON d.work=j.work
          WHERE j.published IS NOT NULL AND j.state<>'gone' AND (d.work IS NULL OR d.revision<>s.revision)
          AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND (s.nsfw=0 OR ?) AND ${WRITABLE}`)
          .bind(Number(ctx.nsfw)).run();
      }
      await db.prepare(`UPDATE zh_settings SET scanned=?,scanned_at=?,dictionary=?,last_zone=?
        WHERE revision=? AND ${WRITABLE}`).bind(ctx.sync.publishedVersion,now,dictionary,Number(ctx.nsfw),cfg.revision).run();
    }
    await db.prepare(`UPDATE zh_jobs SET state='gone',revision=revision+1,lease='',updated_at=?
      WHERE state<>'gone' AND NOT ${notHidden} AND ${WRITABLE}`).bind(now).run();
  }
  // 同一轮只有一个扫描器推进历史游标。用空槽数约束预取，旧程序仍一次一篇。
  if(batch && (batch.zone!=='nsfw'||ctx.nsfw)){
    const end=Math.min(batch.size,batch.position+Math.min(capacity||1,4));
    for(let position=batch.position;position<end;position++){
      if(!await historyStep(env,{...batch,position},ctx,cfg,dictionary,now))break;
      more=true;
    }
  }
  const projecting=await projectZh(env,'',ctx).catch(()=>false);
  const lookup=input.lookup===true && !active ? await nextLookup(env,ctx,dictionary) : undefined;
  return {more:more||projecting||!!lookup,lookup,...await capacityHint(db,now,capacity)};
}

// 已按分区和原文摘要复核过的后台候选留在站点。只把缺项编号交给翻译进程，
// 后续派发和回写也用同一集合核对，避免一次短词重试重付整栏句子的费用。
function outstanding(job,src) {
  const {units}=src;
  const saved=job.candidate??job.published;
  const kept=saved?checkTranslations(units,JSON.parse(saved)):[];
  const done=heldPositions(job);
  if(!job.redo)for(const item of kept)done.add(item.i);
  return {units:units.filter(u=>!done.has(u.i)),kept};
}

async function claim(env,input,now) {
  const db=env.COMMUNITY_DB;
  const lease=crypto.randomUUID();
  const job=await db.prepare(`UPDATE zh_jobs SET state='running',lease=?,expires=?,attempt=attempt+1,revision=revision+1,
    updated_at=? WHERE id=(${waitingJobs} LIMIT 1) AND state='waiting' AND ${WRITABLE} RETURNING *`)
    .bind(lease,now+LEASE_MS,now,now).first();
  if(!job)return {job:null};
  const src=await sourceForJob(env,job);
  if(!src){
    await db.prepare(`UPDATE zh_jobs SET state='waiting',lease='',available_at=?
      WHERE id=? AND state='running' AND lease=? AND ${WRITABLE}`).bind(now+60000,job.id,lease).run();
    return {job:null,more:true};
  }
  const cfg=await settings(env);
  const allowed=canSend(cfg,src.zone);
  const {units,kept}=outstanding(job,src);
  // 用户明确要求整栏重译时，不再交回之前的句译缓存。补缺仍保留同稿复用。
  if(!units.length){
    // 兼容以前留下的空任务，不能让服务轮询到没有编号的工作。
    await db.prepare(`UPDATE zh_jobs SET state=?,lease='',redo=0,reason='skipped',revision=revision+1
      WHERE id=? AND state='running' AND lease=? AND ${WRITABLE}`)
      .bind(job.candidate?'preview':job.published?'ready':'failed',job.id,lease).run();
    return {job:null,more:true};
  }
  const replace=!!job.redo;
  const reuseScope=replace?null:await aiDigest(['zh-reuse',src.zone,src.id,src.revision]);
  return {job:{id:job.id,lease,source:job.source,slot:src.field.slot,zone:src.zone,text:src.field.text,
    segment:src.field.segment,reuseScope,
    units,external:allowed,scopeVersion:cfg.revision}};
}

async function leased(env,input,now) {
  const db=env.COMMUNITY_DB;
  const job=await db.prepare(`SELECT * FROM zh_jobs WHERE id=? AND lease=? AND source=? AND state='running'
    AND locked=0 AND expires>? AND ${WRITABLE}`)
    .bind(identifier(input.id),identifier(input.lease),input.source,now).first();
  ensure(job,'任务已过期或已由其他人处理',409);
  const src=await sourceForJob(env,job);
  ensure(src,'作品已经变化，原任务失效',409);
  return {job,src,cfg:await settings(env)};
}

async function dispatch(env,input,now) {
  const db=env.COMMUNITY_DB;
  const {job,src,cfg}=await leased(env,input,now);
  const id=identifier(input.attemptId), modelId=identifier(input.modelId);
  const purpose=input.purpose, reserved=input.reserved;
  const tokenOnly=input.rates===null && reserved===0;
  ensure(tokenOnly || (Array.isArray(input.rates) && input.rates.length===2 && input.rates.every(v=>Number.isFinite(v) && v>0 && v<=1000)),
    '无效的单价');
  ensure(['tags','sentence'].includes(purpose) && Number.isSafeInteger(reserved) && (tokenOnly||reserved>0) && reserved<=10000000,
    '费用预留或用途不正确');
  ensure(canSend(cfg,src.zone) && cfg.revision===input.scopeVersion,'当前内容范围禁止外发',409);
  const candidates=outstanding(job,src).units.filter(u=>u.type===purpose).map(u=>u.i);
  ensure(candidates.length,'此栏没有需要补译的该类内容');
  const units=input.units;
  if(units!==undefined){
    ensure(Array.isArray(units)&&units.length>0&&units.length<=(purpose==='tags'?30:32)&&
      units.every((n,i)=>candidates.includes(n)&&(!i||n>units[i-1])),'本次翻译编号无效');
  }
  // 旧协议拒答仍整栏停止。新协议只允许同模型在原批次的子集内隔离，不得原批重发。
  const previous=await db.prepare("SELECT model_id,units FROM zh_attempts WHERE job=? AND lease=? AND state='refused'")
    .bind(job.id,job.lease).all();
  for(const p of previous.results){
    ensure(units && p.units,'旧请求已拒答',409);
    const parent=JSON.parse(p.units);
    if(!units.some(i=>parent.includes(i)))continue;
    const middle=Math.floor(parent.length/2);
    ensure(modelId===p.model_id && units.length<parent.length &&
      [parent.slice(0,middle),parent.slice(middle)].some(part=>units.every(i=>part.includes(i))),
      '只能在原模型内检查明确拒答的子组',409);
  }
  const config=await db.prepare("SELECT version,manifest FROM ai_versions WHERE state='live' ORDER BY version DESC LIMIT 1").first();
  const m=config&&JSON.parse(config.manifest);
  ensure(m?.managed.includes('translate') && m.applied.translate===input.version && m.config.order[purpose].includes(modelId),
    '翻译模型配置已更改',409);
  const route=m.routes?.translate;
  const spec=route?.models.find(v=>v.id===modelId);
  ensure(tokenOnly===(spec?.tokenOnly===true),'计费方式与当前翻译配置不一致',409);
  if(route){
    ensure(spec && route.order[purpose].includes(modelId),'该型号未参与作品翻译',409);
    ensure(!spec.rates || spec.rates.every((rate,i)=>rate===input.rates[i]),'单价与当前翻译配置不一致',409);
  }
  ensure(await validSharedRoutes(db,m),'共用渠道已变化，请重新核对翻译顺序',409);
  const model=m.config.models.find(v=>v.id===modelId);
  ensure(model?.enabled && model.code===modelCode(input.model),'指定型号不可用',409);
  const [inserted]=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO zh_attempts(id,job,lease,batch,created_at,model_id,purpose,version,
      model_code,price_in,price_out,state,reserved,charge,units)
      SELECT ?,id,lease,batch,?,?,?,?,?,?,?,'reserved',?,?,? FROM zh_jobs WHERE id=? AND lease=? AND expires>?
      AND state='running' AND locked=0 AND ${CURRENT} AND ${canWork}
      AND (SELECT MAX(version) FROM ai_versions WHERE state='live')=?
      AND (SELECT revision FROM zh_settings WHERE singleton=1)=?
      AND NOT EXISTS(SELECT 1 FROM zh_attempts a WHERE a.job=zh_jobs.id AND a.lease=zh_jobs.lease AND a.state IN ('reserved','unknown'))
      AND (SELECT COUNT(*) FROM zh_attempts a WHERE a.job=zh_jobs.id AND a.lease=zh_jobs.lease AND a.state='refused')=?
      AND (?=1 OR ((SELECT COALESCE(SUM(charge),0) FROM zh_attempts WHERE created_at>=?)+?<=?
      AND (batch='' OR (SELECT COALESCE(SUM(charge),0) FROM zh_attempts a WHERE a.batch=zh_jobs.batch)+?
        <=(SELECT cap FROM zh_batches WHERE id=zh_jobs.batch)))) RETURNING id`)
      // 旧表价格与金额字段不可为空。双零专指未计价，展示层还原为 null。
      .bind(id,now,modelId,purpose,input.version,model.code,...(input.rates??[0,0]),reserved,reserved,units?JSON.stringify(units):null,job.id,job.lease,now,
        ...currentArgs(src),config.version,cfg.revision,previous.results.length,Number(tokenOnly),dayStart(now),reserved,cfg.daily_cap,reserved),
    db.prepare(`UPDATE zh_jobs SET expires=? WHERE id=? AND lease=?
      AND EXISTS(SELECT 1 FROM zh_attempts WHERE id=? AND job=? AND lease=? AND state='reserved')`)
      .bind(now+LEASE_MS,job.id,job.lease,id,job.id,job.lease),
  ]);
  if(inserted.results.length)return {granted:true,attemptId:id};
  // 回执不明时，不再为同一编号发第二个调用许可。
  const prior=await db.prepare('SELECT state FROM zh_attempts WHERE id=?').bind(id).first();
  if(prior)return {granted:false,reason:'duplicate'};
  ensure(!tokenOnly,'任务已变化，请重新核对',409);
  const batch=job.batch && await db.prepare('SELECT state,cap FROM zh_batches WHERE id=?').bind(job.batch).first();
  const spent=await db.prepare('SELECT COALESCE(SUM(charge),0) AS total FROM zh_attempts WHERE created_at>=?').bind(dayStart(now)).first();
  if(spent.total+reserved>cfg.daily_cap)return {granted:false,reason:'daily'};
  if(batch){
    const subtotal=await db.prepare('SELECT COALESCE(SUM(charge),0) AS total FROM zh_attempts WHERE batch=?').bind(job.batch).first();
    if(subtotal.total+reserved>batch.cap){
      await db.prepare(`UPDATE zh_batches SET state='paused',revision=revision+1
        WHERE id=? AND state='active' AND ${WRITABLE}`).bind(job.batch).run();
      return {granted:false,reason:'budget'};
    }
  }
  ensure(false,'任务或额度已变化，请重新核对',409);
}

// 计费回执不写译文。即使作者在模型请求期间撤回，也必须能结算已经发出的调用。
async function settle(env,input,now) {
  const db=env.COMMUNITY_DB, id=identifier(input.attemptId);
  const state=input.code;
  ensure(['ok','limit','auth','server','network','timeout','format','refused','config','unknown'].includes(state),'无效的结算类型');
  const counts=[input.charge,input.input,input.output];
  ensure(counts.every(v=>v===null || (Number.isSafeInteger(v)&&v>=0&&v<=1000000000)),'用量数据无效');
  const snapshot=await db.prepare('SELECT price_in,price_out FROM zh_attempts WHERE id=? AND job=? AND lease=?')
    .bind(id,identifier(input.id),identifier(input.lease)).first();
  ensure(snapshot,'未找到预留记录',409);
  const charge=snapshot.price_in>0 && input.input!==null && input.output!==null && (input.input+input.output)>0 ?
    Math.ceil(input.input*snapshot.price_in+input.output*snapshot.price_out):null;
  const elapsed=Number.isSafeInteger(input.elapsed) && input.elapsed>=0 ? Math.min(input.elapsed,180000) : null;
  let actual='';
  try { if(input.actual)actual=modelCode(input.actual); } catch { /* 供应商返回的型号不合规时省略 */ }
  const row=await db.prepare(`UPDATE zh_attempts SET state=?,finished_at=?,charge=COALESCE(?,reserved),input=?,output=?,
    reported_model=?,elapsed=? WHERE id=? AND job=? AND lease=? AND state='reserved' AND ${WRITABLE} RETURNING id`)
    .bind(state,now,charge,input.input,input.output,actual,elapsed,id,input.id,input.lease).first();
  if(!row)ensure(await db.prepare('SELECT id FROM zh_attempts WHERE id=? AND job=? AND lease=? AND state=?')
    .bind(id,input.id,input.lease,state).first(),'结算回执不匹配',409);
  return {attemptId:id};
}

const reasons=['','dictionary','limit','server','network','timeout','config','auth','format','filtered','refused',
  'budget','daily','no_model','no_price','unknown','stale','too_long','duplicate','skipped'];
const temporary=['limit','server','network','timeout'];
async function complete(env,input,now) {
  const db=env.COMMUNITY_DB;
  const op=identifier(input.opId);
  const prior=await db.prepare('SELECT state,last_op FROM zh_jobs WHERE id=?').bind(identifier(input.id)).first();
  if(prior?.last_op===op)return {opId:op,state:prior.state};
  const {job,src,cfg}=await leased(env,input,now);
  const beats=await db.prepare(`SELECT COUNT(*) AS n,
    MAX(CASE WHEN state IN ('reserved','unknown') THEN 1 ELSE 0 END) AS unconfirmed,
    MAX(CASE WHEN state='refused' THEN 1 ELSE 0 END) AS blocked,
    MAX(CASE WHEN state='ok' THEN 1 ELSE 0 END) AS success
    FROM zh_attempts WHERE job=? AND lease=?`).bind(job.id,job.lease).first();
  const {kept,units}=outstanding(job,src);
  const omitted=input.omitted??[];
  const allowed=new Set(units.map(u=>u.i));
  ensure(Array.isArray(omitted)&&omitted.every(i=>allowed.has(i)),'跳过编号无效');
  ensure(Array.isArray(input.items),'译文条数不匹配');
  const skip=new Set([...JSON.parse(job.omitted||'[]'),...omitted]);
  ensure(input.items.every(v=>allowed.has(v?.i)&&!skip.has(v.i)),'译文编号不属于本次缺项');
  // 重译中漏掉某项时仍用它的旧译文。先独立校验本轮，重复编号不能被 Map 吞掉。
  const received=checkTranslations(src.units,input.items);
  const byIndex=new Map(kept.map(v=>[v.i,v]));
  for(const v of received)byIndex.set(v.i,v);
  const values=checkTranslations(src.units,[...byIndex.values()]);
  let reason=input.reason;
  ensure(reasons.includes(reason),'译文状态无效');
  if(beats.unconfirmed)reason='unknown';
  if(beats.blocked && !beats.unconfirmed && (!input.omitted || !reason))reason='refused';
  if(beats.n && (!canSend(cfg,src.zone) || cfg.revision!==input.scopeVersion))reason='stale';
  if(!values.length && !reason)reason='format';
  const covered=new Set([...values.map(v=>v.i),...JSON.parse(job.pinned)]);
  if(!reason && covered.size!==src.units.length)reason='skipped';
  let state=reason?(values.length?'partial':'failed'):'ready';
  let available=0;
  if(['filtered','refused'].includes(reason) && (!values.length || !input.omitted))state='blocked';
  if(['unknown','duplicate'].includes(reason))state='unknown';
  if(!beats.success && !beats.unconfirmed && !beats.blocked &&
      (reason==='daily'||reason==='budget'||(temporary.includes(reason)&&job.attempt<4))) {
    state='waiting';
    available=reason==='daily'?dayStart(now)+86400000:reason==='budget'?now+30000:now+60000*2**job.attempt;
  }
  const visible=job.mode==='auto' && (job.batch || cfg.mode==='auto') && state!=='blocked';
  const write=!!values.length && !['unknown','waiting'].includes(state) && reason!=='stale';
  if(state==='ready'&&!visible)state='preview';
  const body=write?JSON.stringify(values):null;
  const result=await db.prepare(`UPDATE zh_jobs SET state=?,reason=?,available_at=?,lease='',expires=0,
    last_op=?,updated_at=?,revision=revision+1,dictionary=?,redo=CASE WHEN ?='waiting' THEN redo ELSE 0 END,recheck='',
    omitted=?,candidate=CASE WHEN ? THEN ? ELSE candidate END,
    published=CASE WHEN ? THEN ? ELSE published END
    WHERE id=? AND lease=? AND state='running' AND expires>? AND locked=0 AND ${CURRENT}
    AND (SELECT revision FROM zh_settings WHERE singleton=1)=?
    AND (batch='' OR EXISTS(SELECT 1 FROM zh_batches WHERE id=zh_jobs.batch AND state IN ('active','paused')))
    RETURNING state`)
    .bind(state,reason,available,op,now,identifier(input.dictionary),state,JSON.stringify([...skip]),Number(write),visible?null:body,
      Number(write&&visible),body,job.id,job.lease,now,...currentArgs(src),cfg.revision).first();
  ensure(result,'翻译版本或任务已改变',409);
  if(write&&visible)await projectZh(env,src.id).catch(()=>{});
  return {opId:op,state};
}

export async function translationRequest(env,action,input,now) {
  if(action==='scan')return scanTranslations(env,input,now);
  if(action==='claim')return claim(env,input,now);
  if(action==='lookup')return applyLookup(env,input,now);
  if(action==='dispatch')return dispatch(env,input,now);
  if(action==='settle')return settle(env,input,now);
  if(action==='result')return complete(env,input,now);
  ensure(false,'未知翻译服务操作',404);
}

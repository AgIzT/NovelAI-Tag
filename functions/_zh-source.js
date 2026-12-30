import { normalizeCommunityRecord, toEntry, validId } from './_lib.js';
import { readPublicSync, COMMUNITY_PUBLIC_KEY } from './_community-public-sync.js';
import { withdrawalState } from './_community-withdrawal.js';
import { publicCommunityEntry, safeForActivity, readNsfwZoneSettings } from './_community-hub.js';
import { ensure } from './_ai-config.js';
import { aiDigest, WRITABLE } from './_ai-models.js';
import { LEGACY_SEGMENT, PREVIOUS_SEGMENT, SEGMENT_VERSION, sourceKey, segmentPrompt, workFields, heldPositions } from './_zh-prompts.js';

export const settings = env => env.COMMUNITY_DB.prepare('SELECT * FROM zh_settings WHERE singleton=1').first();
export const CURRENT = `${WRITABLE}
  AND EXISTS(SELECT 1 FROM submissions WHERE id=? AND revision=? AND status='approved' AND withdrawn_at=0 AND purged_at=0)
  AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=?)`;
export const currentArgs = src => [src.id,src.revision,src.id];

// 未确认的公开快照、分区关闭、R2 版号漂移时不派发，也不退到旧稿。
export async function publicContext(env) {
  const [sync,head,withdrawals,zone]=await Promise.all([readPublicSync(env),
    env.STRINGS_BUCKET.head(COMMUNITY_PUBLIC_KEY),withdrawalState(env),readNsfwZoneSettings(env.STRINGS_BUCKET)]);
  ensure(sync?.publishedVersion && Number(head?.customMetadata?.publicVersion)===sync.publishedVersion,
    '公开列表正在同步',409);
  return { sync, hidden:withdrawals.hidden, nsfw:zone.enabled };
}

export async function publicWork(env,id,scope=null) {
  ensure(validId(id),'作品编号无效');
  const ctx=scope || await publicContext(env);
  if(ctx.hidden.has(id) || ctx.sync.hidden.has(id))return null;
  const row=await env.COMMUNITY_DB.prepare(`SELECT record,revision,created_at,published_at FROM submissions
    WHERE id=? AND status='approved' AND withdrawn_at=0 AND purged_at=0 AND ${WRITABLE}
    AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=?)`).bind(id,id).first();
  if(!row)return null;
  return publicSource(env,id,row,ctx);
}
export function publicSource(env,id,row,ctx) {
  if(ctx.hidden.has(id)||ctx.sync.hidden.has(id))return null;
  const record=normalizeCommunityRecord(JSON.parse(row.record),'approved');
  if(record.id!==id || record.withdrawnAt)return null;
  const entry=toEntry(env,record);
  if(!publicCommunityEntry(entry,ctx.nsfw))return null;
  return {id,revision:row.revision,zone:safeForActivity(entry)?'safe':'nsfw',entry,
    published:record.firstPublishedAt || row.published_at || row.created_at};
}

// 旧版译文只对原来的分段有效。相同原文有旧任务时保留原任务、人工锁及候选，
// 真正新增或改写的栏位才用新版。不同版本绝不共用索引或按编号拼接。
export async function resolvedFields(env,src,index=null,known=null){
  const fields=await workFields(src.entry,src.zone,index);
  if(!fields.length)return fields;
  const prior=await Promise.all(fields.map(f=>Promise.all([
    sourceKey(src.zone,f,LEGACY_SEGMENT),sourceKey(src.zone,f,PREVIOUS_SEGMENT),
  ])));
  const {results}=known?{results:known}:await env.COMMUNITY_DB.prepare(
    'SELECT source FROM zh_jobs WHERE work=? AND source IN (SELECT value FROM json_each(?))')
    .bind(src.id,JSON.stringify(prior.flat())).all();
  const existing=new Set(results.map(row=>row.source));
  return fields.map((f,i)=>{
    const [legacySource,second]=prior[i];
    const previousSource=existing.has(legacySource)?legacySource:second;
    const segment=existing.has(legacySource)?LEGACY_SEGMENT:existing.has(second)?PREVIOUS_SEGMENT:SEGMENT_VERSION;
    return {...f,legacySource,previousSource,segment,source:segment===SEGMENT_VERSION?f.source:previousSource};
  });
}

// 图序和角色槽发生变化后，按当前公开内容重新核对。任务上不存原文。
export async function sourceForJob(env,job,ctx=null) {
  const src=await publicWork(env,job.work,ctx);
  if(!src)return null;
  const f=(await resolvedFields(env,src,job.image)).find(field=>field.slot===job.slot);
  if(!f || f.source!==job.source)return null;
  return {...src,field:f,units:segmentPrompt(f.text,f.segment)};
}

export async function readImage(env,id,index,admin=false) {
  ensure(Number.isSafeInteger(index) && index>=0 && index<25,'图片序号不正确');
  const config=await settings(env);
  if(!admin && !config?.show_zh)return null;
  // 尚未安排翻译的作品不必读 R2 公开快照或整份投稿。命中后仍要重新核对可见性和原文。
  if(!admin && !await env.COMMUNITY_DB.prepare(`SELECT id FROM zh_jobs WHERE work=? AND
       (published IS NOT NULL OR (mode='auto' AND state IN ('waiting','running'))) LIMIT 1`).bind(id).first())return null;
  const src=await publicWork(env,id);
  if(!src || !src.entry.images[index])return null;
  const fields=await resolvedFields(env,src,index);
  if(!fields.length)return {image:index,fields:[],pending:false,zone:src.zone,
    ...(admin&&{title:src.entry.title,images:src.entry.images.length,revision:src.revision})};
  const db=env.COMMUNITY_DB;
  const {results}=await db.prepare(`SELECT source,id,state,reason,revision,locked,pinned,omitted,updated_at,mode,batch,published,
    ${admin?'candidate,dictionary,recheck':'NULL AS candidate'} FROM zh_jobs WHERE work=? AND source IN (SELECT value FROM json_each(?))`)
    .bind(id,JSON.stringify(fields.map(f=>f.source))).all();
  const map=new Map(results.map(r=>[r.source,r]));
  const attempts=admin && results.length ? (await db.prepare(`SELECT job,purpose,model_code,reported_model,
    NULLIF(price_in,0) AS price_in,NULLIF(price_out,0) AS price_out,version,state,input,output,
    CASE WHEN price_in>0 THEN charge END AS charge,elapsed,created_at FROM zh_attempts
    WHERE job IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC LIMIT 100`)
    .bind(JSON.stringify(results.map(r=>r.id))).all()).results:[];
  const data=[];
  let pending=false;
  for(const field of fields) {
    const row=map.get(field.source);
    const units=segmentPrompt(field.text,field.segment);
    if(!units.length)continue;
    const raw=admin ? row?.candidate ?? row?.published : row?.published;
    if(row && ['running','waiting'].includes(row.state) && row.mode==='auto')pending=true;
    if(!admin && !raw)continue;
    const values=new Map((raw?JSON.parse(raw):[]).map(v=>[v.i,v]));
    const pinned=new Set(JSON.parse(row?.pinned||'[]'));
    const held=heldPositions(row);
    const parts=units.flatMap(u=>{
      const hit=values.get(u.i);
      if(!admin && !hit)return [];
      return [{...u,...hit,...(admin && held.has(u.i) && {kept:pinned.has(u.i)?'manual':'excluded'})}];
    });
    if(!parts.length)continue;
    data.push({slot:field.slot,source:field.source,segment:field.segment,parts,...(admin && {
      text:field.text,id:row?.id || '',version:row?.revision || 0,state:row?.state || 'missing',
      reason:row?.reason || '',locked:!!row?.locked,pinned:pinned.size,retryable:units.some(u=>!held.has(u.i)),preview:!!row?.candidate,updatedAt:row?.updated_at || 0,
      dictionary:row?.dictionary || '',rechecking:!!row?.recheck,
      attempts:attempts.filter(a=>a.job===row?.id).slice(0,6),
    })});
  }
  const confirmed=await db.prepare(`SELECT 1 AS ok WHERE ${CURRENT}
    AND EXISTS(SELECT 1 FROM zh_settings WHERE singleton=1 AND revision=?)`).bind(...currentArgs(src),config.revision).first();
  if(!confirmed)return null;
  return {image:index,fields:data,pending,zone:src.zone,
    ...(admin&&{title:src.entry.title,images:src.entry.images.length,revision:src.revision})};
}

// 索引只追踪公开版的有效文字。匿名、标题和封面变动均可复用，更新原图位置不改译文和人工锁。
export async function indexWork(env,src,config,dictionary,now,batch=null) {
  const db=env.COMMUNITY_DB;
  const fields=await resolvedFields(env,src);
  const shape=await aiDigest(fields.map(f=>f.source).sort());
  const seen=await db.prepare('SELECT * FROM zh_seen WHERE id=?').bind(src.id).first();
  // 旧稿仅因分段版本升级而摘要变化时，更新索引但不把它当作新修改。
  const edited=seen && seen.shape!==shape &&
    seen.shape!==await aiDigest(fields.map(f=>f.previousSource).sort()) &&
    seen.shape!==await aiDigest(fields.map(f=>f.legacySource).sort());
  const enroll=!!batch || !!seen?.enrolled || (!seen && src.published>=config.since_ms && config.since_ms>0) ||
    !!(edited && config.since_ms>0);
  const current=fields.filter(f=>segmentPrompt(f.text,f.segment).length).map(f=>({
    id:crypto.randomUUID(),source:f.source,image:f.image,slot:f.slot,
  }));
  // 相同作品版本只因换词库再扫描时，仅复核已有记录。旧缺项和被终止的任务都等显式补缺。
  const plan=enroll && (batch || seen?.revision!==src.revision)?current:[];
  // 只有明确确认的历史批次可再次安排词库未覆盖的栏位或上次终止的任务。
  const retry=`(excluded.batch<>'' AND zh_jobs.locked=0 AND zh_jobs.state IN ('partial','failed','ready')
    AND (zh_jobs.reason='cancelled' OR (${config.external && (src.zone==='safe'||config.nsfw_external)?1:0}=1 AND zh_jobs.reason='dictionary')))`;
  const payload=JSON.stringify(plan);
  const guard=`${CURRENT} AND EXISTS(SELECT 1 FROM zh_settings WHERE singleton=1 AND revision=?)
    AND (?='' OR EXISTS(SELECT 1 FROM zh_batches WHERE id=? AND state='active'))`;
  const args=[...currentArgs(src),config.revision,batch?.id||'',batch?.id||''];
  const jobs=[
    db.prepare(`UPDATE zh_jobs SET state='gone',lease='',revision=revision+1,updated_at=?
      WHERE work=? AND state<>'gone' AND source NOT IN (SELECT json_extract(value,'$.source') FROM json_each(?)) AND ${guard}`)
      .bind(now,src.id,JSON.stringify(current),...args),
    db.prepare(`INSERT INTO zh_jobs(id,work,source,image,slot,batch,mode,state,dictionary,updated_at)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.source'),json_extract(value,'$.image'),
        json_extract(value,'$.slot'),?,?,'waiting',?,? FROM json_each(?) WHERE ${guard}
      ON CONFLICT(work,source) DO UPDATE SET image=excluded.image,slot=excluded.slot,
      state=CASE WHEN ${retry} THEN 'waiting' WHEN zh_jobs.state='gone' THEN CASE WHEN zh_jobs.reason='cancelled' THEN 'failed' WHEN zh_jobs.published IS NOT NULL THEN 'ready'
        WHEN zh_jobs.candidate IS NOT NULL THEN 'preview' ELSE 'waiting' END ELSE zh_jobs.state END,
      batch=CASE WHEN zh_jobs.state='gone' OR ${retry} THEN excluded.batch ELSE zh_jobs.batch END,
      mode=CASE WHEN zh_jobs.state='gone' OR ${retry} THEN excluded.mode ELSE zh_jobs.mode END,
      revision=zh_jobs.revision+CASE WHEN zh_jobs.state='gone' OR ${retry} THEN 1 ELSE 0 END,
      attempt=CASE WHEN ${retry} THEN 0 ELSE zh_jobs.attempt END,
      available_at=CASE WHEN ${retry} THEN 0 ELSE zh_jobs.available_at END,
      updated_at=CASE WHEN ${retry} THEN excluded.updated_at ELSE zh_jobs.updated_at END,
      reason=CASE WHEN ${retry} THEN '' ELSE zh_jobs.reason END`)
      .bind(src.id,batch?.id||'',batch?.mode||config.mode,dictionary,now,payload,...args),
    db.prepare(`INSERT INTO zh_seen(id,revision,shape,dictionary,seen_at,enrolled)
      SELECT ?,?,?,?,?,? WHERE ${guard}
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,shape=excluded.shape,
        dictionary=excluded.dictionary,seen_at=excluded.seen_at,enrolled=MAX(zh_seen.enrolled,excluded.enrolled)
      RETURNING id`).bind(src.id,src.revision,shape,dictionary,now,Number(enroll),...args),
    // 只标记可查本地词库的已结束任务。试译、在途、人工整栏锁及待核账保持不动。
    db.prepare(`UPDATE zh_jobs SET recheck=? WHERE work=? AND dictionary<>? AND locked=0
      AND state IN ('partial','ready','failed','blocked') AND candidate IS NULL AND reason<>'cancelled'
      AND NOT EXISTS (SELECT 1 FROM zh_batches b WHERE b.id=zh_jobs.batch AND b.state IN ('active','paused'))
      AND ${guard}`).bind(dictionary,src.id,dictionary,...args),
  ];
  const result=await db.batch(jobs);
  return result[2].results.length===1;
}

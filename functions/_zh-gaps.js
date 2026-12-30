import { ensure, identifier } from './_ai-config.js';
import { WRITABLE, aiDigest } from './_ai-models.js';
import { publicContext, publicSource, resolvedFields } from './_zh-source.js';
import { segmentPrompt, heldPositions } from './_zh-prompts.js';

// 不把作品原文写进清单。一个页面只处理一小组版本，后台自动向后扫描。
const PAGE=24;
const TTL=3600000;
export function gaps(field,prior,external){
  if(prior && (prior.locked || !['partial','failed','ready'].includes(prior.state)))return [];
  if(prior?.reason==='dictionary' && !external)return [];
  const present=heldPositions(prior);
  for(const x of JSON.parse(prior?.candidate??prior?.published??'[]'))present.add(x.i);
  return segmentPrompt(field.text,field.segment).filter(u=>!present.has(u.i));
}

export async function inspectGaps(env,input,cfg,now) {
  const scan=identifier(input.opId),page=input.page??0;
  ensure(Number.isSafeInteger(page)&&page>=0,'页码不正确');
  const db=env.COMMUNITY_DB,ctx=await publicContext(env);
  const previous=page?await db.prepare('SELECT * FROM zh_gap_pages WHERE scan=? AND page=?').bind(scan,page-1).first():null;
  ensure(!page || (previous&&!previous.done&&previous.created>now-TTL&&previous.settings_version===cfg.revision),'清单过期或设置有变化，请重新扫描',409);
  if(!page)await db.prepare(`DELETE FROM zh_gap_pages WHERE created<? AND NOT EXISTS
    (SELECT 1 FROM zh_batches WHERE id=zh_gap_pages.scan AND state IN ('active','paused')) AND ${WRITABLE}`).bind(now-TTL).run();
  const summary=previous?JSON.parse(previous.summary):{scope:'all',zone:'all',size:0,images:0,fields:0,units:0,chars:0,safe:0,nsfw:0,checked:0};
  const allowNsfw=ctx.nsfw && (!cfg.external || !!cfg.nsfw_external);
  const {results:rows}=await db.prepare(`SELECT s.id,s.record,s.revision,s.published_at,s.created_at FROM submissions s
    WHERE s.id>? AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND (s.nsfw=0 OR ?)
    AND NOT EXISTS(SELECT 1 FROM community_public_changes c WHERE c.id=s.id)
    ORDER BY s.id LIMIT ?`).bind(previous?.cursor||'',Number(allowNsfw),PAGE+1).all();
  const more=rows.length>PAGE;
  if(more)rows.pop();
  const {results:jobs}=await db.prepare(`SELECT work,source,locked,state,reason,revision,omitted,pinned,candidate,published FROM zh_jobs
    WHERE work IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(rows.map(r=>r.id))).all();
  const plan=[],items=[];
  const first=summary.size;
  for(const row of rows){
    summary.checked++;
    const src=publicSource(env,row.id,row,ctx);
    if(!src || (src.zone==='nsfw'&&!allowNsfw))continue;
    const existing=jobs.filter(j=>j.work===src.id);
    const bySource=new Map(existing.map(j=>[j.source,j]));
    const fields=await resolvedFields(env,src,null,existing);
    const targets=[];
    for(const f of fields){
      const prior=bySource.get(f.source);
      const missing=gaps(f,prior,!!cfg.external && (src.zone==='safe'||!!cfg.nsfw_external));
      if(!missing.length)continue;
      targets.push({source:f.source,slot:f.slot,image:f.image,version:prior?.revision||0});
      const chars=Array.from(f.text);
      for(const u of missing){
        const text=u.key || chars.slice(u.start,u.end).join('');
        items.push(text);
        summary.chars+=text.length;
      }
      summary.units+=missing.length;
      summary.fields++;
    }
    if(targets.length){
      plan.push([src.id,src.revision,targets,src.zone]);
      summary.size++;summary[src.zone]++;
      summary.images+=new Set(targets.map(t=>t.image)).size;
    }
  }
  const cursor=rows.at(-1)?.id||previous?.cursor||'';
  summary.digest=await aiDigest([scan,page,cfg.revision,previous?.summary||'',plan,cursor,more]);
  const write=await db.prepare(`INSERT OR IGNORE INTO zh_gap_pages
    (scan,page,created,settings_version,first_pos,next_pos,cursor,done,plan,summary)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${WRITABLE} AND EXISTS(SELECT 1 FROM zh_settings WHERE singleton=1 AND revision=?)
    AND NOT EXISTS(SELECT 1 FROM zh_batches WHERE id=?) RETURNING page`)
    .bind(scan,page,previous?.created??now,cfg.revision,first,summary.size,cursor,Number(!more),JSON.stringify(plan),JSON.stringify(summary),cfg.revision,scan).first();
  if(!write){
    const stored=await db.prepare('SELECT summary FROM zh_gap_pages WHERE scan=? AND page=?').bind(scan,page).first();
    ensure(stored?.summary===JSON.stringify(summary),'数据已更新，请重新扫描',409);
  }
  return {estimate:{...summary,more,items}};
}

export async function frozenGaps(db,id,cfg,now) {
  const row=await db.prepare('SELECT summary FROM zh_gap_pages WHERE scan=? AND done=1 AND settings_version=? AND created>?')
    .bind(id,cfg.revision,now-TTL).first();
  ensure(row,'数据已更新，请重新扫描',409);
  return {...JSON.parse(row.summary),plan:[]};
}

export async function nextGap(db,batch){
  const row=await db.prepare('SELECT first_pos,plan FROM zh_gap_pages WHERE scan=? AND first_pos<=? AND next_pos>? LIMIT 1')
    .bind(batch.id,batch.position,batch.position).first();
  ensure(row,'补译清单不可用',409);
  return JSON.parse(row.plan)[batch.position-row.first_pos];
}

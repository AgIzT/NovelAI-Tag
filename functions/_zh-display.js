// 译文在写入时完成分段，读取绘集时按公开作品版本批量合并。只输出范围、来源和译文。
import { publicContext, publicSource, publicWork, resolvedFields, CURRENT, currentArgs } from './_zh-source.js';
import { imageFields, segmentPrompt } from './_zh-prompts.js';

export async function projectZh(env,work='',ctx=null) {
  const db=env.COMMUNITY_DB;
  let request;
  if(work){
    request=await db.prepare('SELECT * FROM zh_refresh WHERE work=?').bind(work).first();
  }else{
    // 暂停展示的分区保留刷新标记，不能让它挡在其它作品前面。
    if(!ctx && !await db.prepare('SELECT 1 FROM zh_refresh LIMIT 1').first())return false;
    ctx ||= await publicContext(env);
    request=await db.prepare(`SELECT r.* FROM zh_refresh r JOIN submissions s ON s.id=r.work
      WHERE s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND (s.nsfw=0 OR ?)
      AND NOT EXISTS(SELECT 1 FROM community_public_changes c WHERE c.id=r.work)
      AND r.work NOT IN (SELECT value FROM json_each(?)) ORDER BY r.work LIMIT 1`)
      .bind(Number(ctx.nsfw),JSON.stringify([...ctx.hidden,...ctx.sync.hidden])).first();
  }
  if(!request)return false;
  const id=request.work;
  const src=await publicWork(env,id,ctx);
  if(!src)return false;
  const fields=await resolvedFields(env,src);
  const {results}=await db.prepare('SELECT source,published,pinned FROM zh_jobs WHERE work=? AND published IS NOT NULL AND state<>?')
    .bind(id,'gone').all();
  const values=new Map(results.map(r=>[r.source,r]));
  const positions=new Map();
  for(let i=0;i<src.entry.images.length;i++)for(const f of imageFields(src.entry,i)){
    const key=f.slot+'\0'+f.text;
    if(!positions.has(key))positions.set(key,[]);
    positions.get(key).push(i);
  }
  const packed=[];
  for(const f of fields){
    const row=values.get(f.source);
    if(!row)continue;
    const hits=new Map(JSON.parse(row.published).map(v=>[v.i,v]));
    const pinned=new Set(JSON.parse(row.pinned));
    const units=segmentPrompt(f.text,f.segment);
    const parts=[];
    for(const u of units){
      const hit=hits.get(u.i);
      // 主动清空的位置让前端保留原文，不再被公共词表补回来。
      if(!hit && pinned.has(u.i))parts.push([u.start,u.end,Number(u.type==='sentence'),'m','']);
      if(hit && ['m','d','a'].includes(hit.via) && typeof hit.zh==='string')
        parts.push([u.start,u.end,Number(u.type==='sentence'),hit.via,hit.zh]);
    }
    if(parts.length)packed.push([positions.get(f.slot+'\0'+f.text),f.slot,parts]);
  }
  await db.batch([
    db.prepare(`INSERT OR REPLACE INTO zh_display(work,revision,body) SELECT ?,?,?
      WHERE ${CURRENT} AND EXISTS(SELECT 1 FROM zh_refresh WHERE work=? AND generation=?)`)
      .bind(id,src.revision,JSON.stringify(packed),...currentArgs(src),id,request.generation),
    db.prepare(`DELETE FROM zh_refresh WHERE work=? AND generation=? AND ${CURRENT}`)
      .bind(id,request.generation,...currentArgs(src)),
  ]);
  return true;
}

// 旧库、冻结和读失败都退到原文。关闭展示必须同时使公共体与 meta 的旧缓存失效。
export async function zhStamp(env) {
  try {
    const row=await env.COMMUNITY_DB?.prepare(`SELECT show_zh,COALESCE((SELECT MAX(seq) FROM zh_display),0) AS seq
      FROM zh_settings WHERE singleton=1 AND (SELECT value FROM store_settings WHERE name='community_store')='d1'`).first();
    return row?.show_zh&&row.seq ? String(row.seq) : '';
  } catch {return '';}
}

// 仅对同一公开版本的小批校对做增量。大批次或任何版本不确定仍读取完整列表。
export async function changedZh(env,ctx,previous,stamp){
  if(!stamp)return {clear:true};
  const after=Number(previous||0);
  if(!Number.isSafeInteger(after)||after<0||after>=Number(stamp))return;
  const db=env.COMMUNITY_DB;
  const {results}=await db.prepare(`SELECT s.id,s.record,s.revision,z.seq,z.body FROM zh_display z
    JOIN submissions s ON s.id=z.work AND s.revision=z.revision
    WHERE z.seq>? AND z.seq<=? AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0
    AND (s.nsfw=0 OR ?) AND (SELECT show_zh FROM zh_settings WHERE singleton=1)=1
    AND NOT EXISTS(SELECT 1 FROM community_public_changes c WHERE c.id=s.id)
    ORDER BY z.seq LIMIT 33`).bind(after,Number(stamp),Number(ctx.nsfw)).all();
  if(results.length>32 || results.reduce((n,r)=>n+r.body.length,0)>64000)return;
  const rows=[];
  for(const r of results)if(publicSource(env,r.id,r,ctx))rows.push([r.id,r.seq,JSON.parse(r.body)]);
  return {rows};
}

export async function zhForEntries(env,entries,stamp) {
  const out=new Map();
  if(!stamp||!entries.length)return out;
  const db=env.COMMUNITY_DB;
  for(let i=0;i<entries.length;i+=200){
    const ids=entries.slice(i,i+200).map(e=>e.id);
    const {results}=await db.prepare(`SELECT z.work,z.body,z.seq FROM zh_display z JOIN submissions s ON z.work=s.id
      WHERE z.work IN (SELECT value FROM json_each(?)) AND z.revision=s.revision AND z.seq<=?
      AND s.status='approved' AND s.withdrawn_at=0 AND s.purged_at=0 AND z.body<>'[]'
      AND (SELECT show_zh FROM zh_settings WHERE singleton=1)=1
      AND NOT EXISTS(SELECT 1 FROM community_public_changes WHERE id=z.work)`)
      .bind(JSON.stringify(ids),Number(stamp)).all();
    for(const row of results)out.set(row.work,{zh:JSON.parse(row.body),zhRevision:row.seq});
  }
  return out;
}

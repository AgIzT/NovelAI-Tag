import { ROLE_TASKS, ensure, identifier, modelCode, directoryFor, roleConfig } from './_ai-config.js';
import { directoryKey, routeKey, WRITABLE, PREPARE_MS, expireWork, validSharedRoutes } from './_ai-models.js';

const tests = ['ok','auth','limit','timeout','network','server','config','refused','format','stale','unavailable','unsupported'];
const number = (v,max=1e12) => Number.isSafeInteger(v) && v>=0 ? Math.min(max,v) : 0;
const actualCode = v => {
  if (!v) return '';
  try {return modelCode(v);} catch {return '';}
};

function runtime(role,value) {
  const tasks={};
  for (const key of ROLE_TASKS[role]) {
    const item=value?.tasks?.[key] || {};
    tasks[key]={available:item.available===true, model:actualCode(item.model), reason:tests.includes(item.reason)?item.reason:''};
  }
  return { applied:number(value?.applied), tasks, blocked:value?.blocked===true, protocol:1,
    ...(role==='translate' && {concurrency:number(value?.concurrency,24)||1}),
    dictionary:role==='translate' && value?.dictionary ? identifier(value.dictionary) : '' };
}

function counters(role,rows) {
  ensure(Array.isArray(rows) && rows.length<=200,'用量项过多');
  return rows.map(r=>{
    ensure(ROLE_TASKS[role].includes(r.task) || r.task==='test','用量类型不适用');
    return { task:r.task, id:identifier(r.id), calls:number(r.calls), failed:number(r.failed),
      model:actualCode(r.model), usedFallback:r.usedFallback===true,
      input:number(r.input), output:number(r.output), elapsed:number(r.elapsed),
      last:number(r.last,8640000000000000), code:tests.includes(r.code)?r.code:'', fallback:number(r.fallback) };
  });
}

async function register(db,role,input,now) {
  const directory=directoryFor(role,input.directory);
  const rt=runtime(role,input.runtime);
  const catalog=await directoryKey(directory);
  const updates=[db.prepare(`INSERT INTO ai_nodes(role,directory,catalog,runtime,seen_at)
    SELECT ?,?,?,?,? WHERE ${WRITABLE}
    ON CONFLICT(role) DO UPDATE SET directory=excluded.directory,catalog=excluded.catalog,runtime=excluded.runtime,seen_at=excluded.seen_at
    WHERE ai_nodes.seen_at<=excluded.seen_at`).bind(role,JSON.stringify(directory),catalog,JSON.stringify(rt),now),
    // 两个服务分别预检，前者确认后若换了目录，后者的确认也不能提升已失效的配置。
    db.prepare(`UPDATE ai_versions SET state='rejected',finished_at=?,note='渠道目录已变化'
      WHERE state='pending' AND need_${role}=1 AND json_extract(catalog,'$.${role}')<>?
      AND EXISTS(SELECT 1 FROM ai_nodes WHERE role=? AND catalog=?) AND ${WRITABLE}`).bind(now,catalog,role,catalog)];
  if (input.usage) {
    const day=new Date(now).toISOString().slice(0,10);
    if (input.usage.day===day) updates.push(db.prepare(`INSERT INTO ai_usage(role,day,counters,updated_at)
      SELECT ?,?,?,? WHERE ${WRITABLE}
      ON CONFLICT(role,day) DO UPDATE SET counters=excluded.counters,updated_at=excluded.updated_at
      WHERE ai_usage.updated_at<=excluded.updated_at`).bind(role,day,JSON.stringify(counters(role,input.usage.rows)),now));
  }
  await db.batch(updates);
}

function scoped(v,role,candidate=false) {
  if(!v)return null;
  const m=JSON.parse(v.manifest);
  if(!m.managed.includes(role))return null;
  const version=candidate?v.version:m.applied[role];
  return { version, opId:v.op_id, catalog:m.catalog[role], config:m.routes?.[role] || roleConfig(m.config,role) };
}

// 只有定期登记或业务状态变化时写心跳，普通轮询按索引读。测试一经领取不重复下发。
export async function syncModels(env,role,input,now) {
  const db=env.COMMUNITY_DB;
  ensure(input.protocol===1,'请升级执行服务',409);
  if (input.directory) {
    await register(db,role,input,now);
    await expireWork(db,now);
  }
  const [node,current,candidate,queued] = await db.batch([
    db.prepare('SELECT * FROM ai_nodes WHERE role=?').bind(role),
    db.prepare("SELECT * FROM ai_versions WHERE state='live' ORDER BY version DESC LIMIT 1"),
    db.prepare(`SELECT * FROM ai_versions WHERE state='pending' AND need_${role}=1 AND ready_${role}=0 AND created_at>?`)
      .bind(now-PREPARE_MS),
    db.prepare("SELECT id FROM ai_probes WHERE role=? AND state='queued' AND created_at>? ORDER BY created_at LIMIT 1")
      .bind(role,now-120000),
  ]);
  const n=node.results[0];
  if(!n)return {protocol:1,register:true};
  const catalog=n.catalog;
  const active=scoped(current.results[0],role);
  if(active && active.catalog!==catalog) {
    const bound=JSON.parse(current.results[0].manifest).bindings?.[role];
    if(bound && bound===await routeKey(JSON.parse(n.directory),active.config))active.catalog=catalog;
  }
  if(role==='translate' && active && !await validSharedRoutes(db,JSON.parse(current.results[0].manifest))){
    active.catalog='revoked';
  }
  const result={protocol:1,catalog,applied:active?.version || 0,
    active:active && (active.version!==input.applied || active.catalog!==catalog) ? active:null,
    candidate:scoped(candidate.results[0],role,true), warm:n.warm_until>now, probe:null };
  if(queued.results[0] && input.canProbe===true) {
    const row=await db.prepare(`UPDATE ai_probes SET state='claimed',lease=?,claimed_at=?
      WHERE id=? AND role=? AND state='queued' AND created_at>? AND ${WRITABLE} RETURNING *`)
      .bind(crypto.randomUUID(),now,queued.results[0].id,role,now-120000).first();
    if(row){
      const spec=JSON.parse(row.spec);
      const peer=role==='translate'&&JSON.parse(n.directory).find(c=>c.id===spec.channel);
      if(peer?.linked){
        const owner=await db.prepare("SELECT directory FROM ai_nodes WHERE role='review'").first();
        if(!owner||!JSON.parse(owner.directory).some(c=>c.id===peer.linked&&c.revision===peer.revision&&c.scopes.includes('review'))){
          await finishProbe(env,role,{id:row.id,lease:row.lease,code:'stale'},now);
          return result;
        }
      }
      result.probe={id:row.id,lease:row.lease,spec,purpose:row.purpose};
    }
  }
  return result;
}

export async function finishProbe(env,role,input,now) {
  const db=env.COMMUNITY_DB;
  const id=identifier(input.id), lease=identifier(input.lease);
  ensure(tests.includes(input.code),'测试结果无效');
  const saved=await db.prepare(`UPDATE ai_probes SET state='done',finished_at=?,code=?,elapsed=?,actual=?
    WHERE role=? AND id=? AND lease=? AND state='claimed' AND claimed_at>? AND ${WRITABLE} RETURNING id`)
    .bind(now,input.code,number(input.elapsed,180000),actualCode(input.actual),role,id,lease,now-180000).first();
  if(!saved) {
    const prev=await db.prepare("SELECT id FROM ai_probes WHERE role=? AND id=? AND lease=? AND code=? AND state='done'")
      .bind(role,id,lease,input.code).first();
    ensure(prev,'测试已过期或已被处理',409);
  }
  return {id};
}

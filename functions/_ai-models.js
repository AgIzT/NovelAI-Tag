// 管理后台和两个执行服务共用的版本状态。审核与翻译只需各自确认受影响的部分。
import {
  ROLE_TASKS, ROLES, TASKS, ensure, identifier, modelFor, supports, fingerprint,
  inherited, parseConfig, effectiveConfig, serviceConfig, sharedChannels, channelFor,
} from './_ai-config.js';
import { logOp } from './_admin-ops.js';
import { readModerationSettings } from './_community-moderation.js';
import { readAmendmentSettings } from './_community-amendment.js';
import { readNsfwZoneSettings } from './_community-hub.js';

export const LIVE = "COALESCE((SELECT MAX(version) FROM ai_versions WHERE state='live'),0)";
export const WRITABLE = "(SELECT value FROM store_settings WHERE name='community_store')='d1'";
export const PREPARE_MS = 180000;
export const ONLINE_MS = 120000;
const parse = JSON.parse;
const encode = JSON.stringify;
const audit = (env, action, summary, target) => logOp(env, { action, summary, target, source:'v2' });
const selectProbes = 'SELECT id,role,spec,purpose,state,created_at,claimed_at,finished_at,code,elapsed,actual,calibrated_at FROM ai_probes';
const pending = db => db.prepare("SELECT * FROM ai_versions WHERE state='pending'").first();

export async function aiDigest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encode(value)));
  return [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2,'0')).join('');
}

export const directoryKey = rows => aiDigest(rows.map(({ models, priced, quotes, ...channel }) => channel));
// 增加无关渠道不应中断已接管的用途。只把实际使用渠道的凭据版本、范围和策略绑定到生效配置。
export function routeKey(channels,config) {
  const ids=new Set(Object.values(config.order).flat());
  const used=new Set(config.models.filter(m=>ids.has(m.id)).map(m=>m.channel));
  return directoryKey(channels.filter(c=>used.has(c.id)).sort((a,b)=>a.id<b.id?-1:1));
}
export async function expireWork(db, now) {
  await db.batch([
    db.prepare(`UPDATE ai_versions SET state='expired',finished_at=? WHERE state='pending' AND created_at<=? AND ${WRITABLE}`)
      .bind(now,now-PREPARE_MS),
    db.prepare(`UPDATE ai_probes SET state='expired',finished_at=? WHERE state='queued' AND created_at<=? AND ${WRITABLE}`)
      .bind(now,now-120000),
    db.prepare(`UPDATE ai_probes SET state='unknown',finished_at=? WHERE state='claimed' AND claimed_at<=? AND ${WRITABLE}`)
      .bind(now,now-180000),
  ]);
}
export async function modelState(db) {
  const [current, waiting, nodes] = await db.batch([
    db.prepare("SELECT * FROM ai_versions WHERE state='live' ORDER BY version DESC LIMIT 1"),
    db.prepare("SELECT * FROM ai_versions WHERE state='pending' LIMIT 1"),
    db.prepare('SELECT * FROM ai_nodes ORDER BY role'),
  ]);
  const live = current.results[0];
  const active = live ? parse(live.manifest) : null;
  const registered = nodes.results.flatMap(n => parse(n.directory));
  const channels = sharedChannels(registered);
  const catalog = Object.fromEntries(nodes.results.map(n => [n.role,n.catalog]));
  // 只承认首次接管时的默认组合。凭据轮换、规则变更或新增渠道必须重测对应能力。
  const trusted=Object.fromEntries(TASKS.map(key=>[key,channels
    .filter(c=>c.defaults.includes(key) && (!active?.managed.includes(c.role) ||
      active.trusted?.[key]?.includes(fingerprint(c.seed,c))))
    .map(c=>fingerprint(c.seed,c))]));
  return { version:live?.version || 0, active, trusted, catalog, channels, registered, config:effectiveConfig(active, channels),
    nodes:nodes.results.map(n => ({ role:n.role, seenAt:n.seen_at, ...parse(n.runtime) })), waiting:waiting.results[0] };
}
function publicVersion(v) {
  if (!v) return null;
  const manifest = parse(v.manifest);
  return { version:v.version, parent:v.parent, opId:v.op_id, state:v.state, note:v.note,
    config:manifest.config, roles:manifest.managed, createdAt:v.created_at, finishedAt:v.finished_at,
    required:ROLES.filter(k => v['need_'+k]), ready:ROLES.filter(k => v['ready_'+k]) };
}
async function dashboard(env, now, opId) {
  const db = env.COMMUNITY_DB;
  await expireWork(db,now);
  // 只在管理页活跃时加快后续拉取，不让管理页面每秒写入心跳。
  await db.prepare(`UPDATE ai_nodes SET warm_until=? WHERE warm_until<? AND ${WRITABLE}`).bind(now+60000,now+30000).run();
  const [state, versions, probes, usage, op, first, costs] = await Promise.all([
    modelState(db),
    db.prepare('SELECT * FROM ai_versions ORDER BY version DESC LIMIT 16').all(),
    db.prepare(selectProbes+' ORDER BY created_at DESC LIMIT 100').all(),
    db.prepare('SELECT role,day,counters FROM ai_usage WHERE day>=? ORDER BY day DESC LIMIT 14')
      .bind(new Date(now-6*86400000).toISOString().slice(0,10)).all(),
    opId && db.prepare('SELECT * FROM ai_versions WHERE op_id=?').bind(identifier(opId)).first(),
    db.prepare("SELECT manifest,created_at FROM ai_versions WHERE state='live' ORDER BY version LIMIT 1").first(),
    db.prepare(`SELECT model_id AS id,model_code AS model,COUNT(*) AS calls,
      COALESCE(SUM(input),0) AS input,COALESCE(SUM(output),0) AS output,
      COUNT(CASE WHEN state NOT IN ('ok','reserved') THEN 1 END) AS failed,
      SUM(CASE WHEN price_in=0 AND price_out=0 THEN 1 ELSE 0 END) AS unpriced,
      SUM(CASE WHEN price_in>0 THEN charge END) AS spend FROM zh_attempts WHERE created_at>=?
      GROUP BY model_id,model_code`).bind(now-now%86400000-6*86400000).all(),
  ]);
  const { version, active, channels, config, nodes, waiting, catalog } = state;
  const history=versions.results.map(publicVersion);
  if(first) {
    const original=parse(first.manifest).original;
    if(original)history.push({version:0,opId:'initial',state:'live',required:[],ready:[],createdAt:first.created_at-1,config:original});
  }
  return { demo:env.LOCAL_AI_DEMO===true, version, channels, config, catalog, managed:active?.managed || [], applied:active?.applied || {},
    imported:Object.fromEntries(TASKS.map(k=>[k,channels.filter(c=>state.trusted[k].includes(fingerprint(c.seed,c))).map(c=>c.id)])),
    nodes:nodes.map(n => ({...n,online:now-n.seenAt < ONLINE_MS})), pending:publicVersion(waiting),
    history, operation:publicVersion(op),costs:costs.results,
    probes:probes.results.map(p => ({ ...p, spec:parse(p.spec) })),
    usage:usage.results.map(v => ({ ...v, counters:parse(v.counters) })) };
}

async function validateRoutes(env, config, state, changed, routes) {
  const { channels } = state;
  const [mod, zone, edits] = await Promise.all([readModerationSettings(env.STRINGS_BUCKET),
    readNsfwZoneSettings(env.STRINGS_BUCKET),readAmendmentSettings(env.STRINGS_BUCKET)]);
  const wanted = {review:mod.mode!=='off',adult:mod.mode!=='off'&&zone.enabled,edit:edits.mode!=='off'};
  const prior=state.active?.routes?.translate?.order || state.config.order;
  if(changed.includes('translate') && ROLE_TASKS.translate.some(k=>!routes.translate.order[k].length && prior[k].length)) {
    const zh=await env.COMMUNITY_DB.prepare(`SELECT external,mode,
      EXISTS(SELECT 1 FROM zh_batches WHERE state IN ('active','paused')) AS batches FROM zh_settings WHERE singleton=1`).first();
    wanted.tags=wanted.sentence=zh.external && (zh.mode!=='off'||zh.batches);
  }
  const checks = [];
  for (const role of changed) {
    for (const key of ROLE_TASKS[role]) {
      const list = routes[role].order[key];
      // 允许保留从未有过专用渠道的旧环境，但不能悄悄拆掉启用中的最后一个。
      ensure(list.length || !wanted[key] || !(role==='translate'?prior:state.config.order)[key].length,
        role==='translate'?'正在翻译作品，请至少保留一个翻译模型':'正在使用的模块缺少替代模型');
      // 机审需要校准。翻译按配置选择可用渠道，不要求先付费跑两份样例。
      if(role==='translate')continue;
      for (const id of list) {
        const model = config.models.find(m => m.id === id);
        const c = channelFor(channels.find(c => c.id === model.channel),key);
        if (inherited(model,c,key) && state.trusted[key].includes(fingerprint(model,c))) continue;
        checks.push({role,label:model.label,key,query:env.COMMUNITY_DB.prepare(`SELECT code,calibrated_at FROM ai_probes
          WHERE fingerprint=? AND purpose=? AND state='done' ORDER BY finished_at DESC,created_at DESC LIMIT 1`)
          .bind(fingerprint(model,c),key)});
      }
    }
  }
  if (checks.length) {
    const evidence = await env.COMMUNITY_DB.batch(checks.map(c=>c.query));
    for (const [i,{results:[row]}] of evidence.entries()) {
      const check=checks[i],purpose={tags:'TAG 补译',sentence:'自然语言翻译',review:'常规看图',adult:'NSFW 看图',edit:'文字修改审'}[check.key];
      ensure(row?.code === 'ok', '请在「'+purpose+'」中测试「'+check.label+'」，通过后即可保存',409);
      ensure(checks[i].role!=='review'||row.calibrated_at,'审核模型还没有确认该用途的校准结果',409);
    }
  }
}

async function stage(env, input, now) {
  const db = env.COMMUNITY_DB;
  const opId = identifier(input.opId);
  const state = await modelState(db);
  ensure(!state.config.prices?.length || input.config?.prices!==undefined,'此窗口未加载单价，请刷新后再保存',409);
  const config = parseConfig(input.config,state.channels);
  const requestHash = await aiDigest([input.expectedVersion,input.catalog,config,input.takeover || []]);
  const previous = await db.prepare('SELECT * FROM ai_versions WHERE op_id=?').bind(opId).first();
  if (previous) {
    ensure(parse(previous.manifest).requestHash===requestHash,'操作号已经用于其它配置',409);
    return publicVersion(previous);
  }
  ensure(state.version===input.expectedVersion && !state.waiting,'配置已变更或正在等待服务器，请刷新核对',409);
  const takeover=input.takeover || [];
  ensure(Array.isArray(takeover)&&takeover.every(r=>ROLES.includes(r)), '接管范围无效');
  const changed = ROLES.filter(role => takeover.includes(role) ||
    (role==='translate' && encode(state.config.prices||[])!==encode(config.prices||[])) ||
    encode(serviceConfig(state.config,role))!==encode(serviceConfig(config,role)));
  ensure(changed.length, '没有配置变化');
  for (const role of changed) {
    const node = state.nodes.find(n=>n.role===role);
    ensure(node && now-node.seenAt<ONLINE_MS,'执行服务离线，草稿仍可保留',409);
    ensure(input.catalog?.[role]===state.catalog[role], '渠道目录发生变化，请刷新后核对',409);
  }
  const managed = ROLES.filter(r => changed.includes(r) || state.active?.managed.includes(r));
  const applied = {...state.active?.applied};
  // 只保存受影响角色的目录校验值。未参与发布的进程继续使用自己的上一个已确认版本。
  const catalog = {...state.active?.catalog};
  const bindings = {...state.active?.bindings};
  const routes={...state.active?.routes};
  for (const r of changed) {
    catalog[r]=state.catalog[r];
    routes[r]=serviceConfig(config,r,state.channels);
    bindings[r]=await routeKey(state.registered,routes[r]);
    applied[r]=0;
  }
  await validateRoutes(env,config,state,changed,routes);
  const manifest = encode({config,managed,routes,trusted:state.trusted,catalog,bindings,applied,requestHash,...(!state.version&&{original:state.config})});
  const item = await db.prepare(`INSERT OR IGNORE INTO ai_versions
    (op_id,parent,manifest,catalog,state,need_review,need_translate,created_at)
    SELECT ?,?,?,?,'pending',?,?,? WHERE ${LIVE}=? AND ${WRITABLE} RETURNING *`)
    .bind(opId,state.version,manifest,encode(catalog),Number(changed.includes('review')),Number(changed.includes('translate')),now,state.version).first();
  if (!item) {
    const existing=await db.prepare('SELECT * FROM ai_versions WHERE op_id=?').bind(opId).first();
    ensure(existing && parse(existing.manifest).requestHash===requestHash, '另一窗口已提交配置，请刷新核对',409);
    return publicVersion(existing);
  }
  await audit(env,'ai-prepare','模型配置 v'+item.version+' 等待执行服务确认',opId);
  return publicVersion(item);
}

export async function prepareModelVersion(env,role,input,now) {
  const db = env.COMMUNITY_DB;
  const item=await pending(db);
  ensure(item && item.version===input.version && item.op_id===input.opId && item['need_'+role],
    '候选版本已过期或不属于此服务',409);
  const manifest=parse(item.manifest);
  const same=manifest.catalog[role]===input.catalog && (!item.need_translate || await validSharedRoutes(db,manifest));
  const ok=input.accept===true && same;
  const note=!same?'渠道目录已变化':role==='review'?'审核服务拒绝配置':'翻译服务拒绝配置';
  // role 已由固定路由白名单核对。只有最新待确认版本可被提升。
  const [ack, promoted]=await db.batch([
    db.prepare(`UPDATE ai_versions SET ready_${role}=?, state=?,note=?,finished_at=?
      WHERE version=? AND state='pending' AND created_at>? AND parent=${LIVE} AND ${WRITABLE} RETURNING version`)
      .bind(Number(ok),ok?'pending':'rejected',ok?'':note,ok?0:now,item.version,now-PREPARE_MS),
    db.prepare(`UPDATE ai_versions SET state='live',finished_at=?,
      manifest=json_set(manifest,'$.applied.review',CASE WHEN need_review THEN version ELSE json_extract(manifest,'$.applied.review') END,
       '$.applied.translate',CASE WHEN need_translate THEN version ELSE json_extract(manifest,'$.applied.translate') END)
      WHERE version=? AND state='pending' AND ready_review>=need_review AND ready_translate>=need_translate
      AND (need_review=0 OR EXISTS(SELECT 1 FROM ai_nodes n WHERE n.role='review' AND n.catalog=json_extract(ai_versions.catalog,'$.review')))
      AND (need_translate=0 OR EXISTS(SELECT 1 FROM ai_nodes n WHERE n.role='translate' AND n.catalog=json_extract(ai_versions.catalog,'$.translate')))
      AND created_at>? AND parent=${LIVE} AND ${WRITABLE} RETURNING version`).bind(now,item.version,now-PREPARE_MS),
  ]);
  ensure(ack.results.length,'配置已过期，请重新检查',409);
  if(promoted.results.length || !ok) await audit(env,'ai-confirm','模型配置 v'+item.version+(ok?' 已通过预检，等待加载':' 已拒绝'),item.op_id);
  return { version:item.version, accepted:ok, live:!!promoted.results.length };
}

// 翻译通道与原审核通道必须同时有效，换密钥后老绑定立即失效。
export async function validSharedRoutes(db,manifest){
  const part=manifest.routes?.translate;
  if(!part)return true;
  const ids=new Set(Object.values(part.order).flat());
  const links=manifest.config.models.filter(m=>ids.has(m.id)&&m.channel.startsWith('review-'));
  if(!links.length)return true;
  const {results}=await db.prepare("SELECT directory FROM ai_nodes WHERE role IN ('review','translate')").all();
  const rows=results.flatMap(n=>parse(n.directory));
  const visible=sharedChannels(rows);
  return links.every(m=>{
    const peer=visible.find(c=>c.id===m.channel)?.translation;
    const spec=peer && part.models.find(t=>t.id===m.id && t.channel===peer.id);
    return spec && (spec.tokenOnly===true || spec.rates || peer.priced?.includes(m.code));
  }) && await routeKey(rows,part)===manifest.bindings.translate;
}

async function requestProbe(env,input,now) {
  const db=env.COMMUNITY_DB;
  const state=await modelState(db);
  const id=identifier(input.opId);
  const model=modelFor(input.model,state.channels);
  const origin=state.channels.find(c=>c.id===model.channel);
  const purpose=input.purpose;
  ensure(input.confirm===true && supports(origin,model,purpose),'当前渠道未开放这项用途');
  const channel=channelFor(origin,purpose);
  const role=channel.role;
  ensure(input.catalog===state.catalog[role],'渠道发生变化，请刷新后重试',409);
  const spec=encode({...model,channel:channel.id,revision:channel.revision,policy:channel.policy});
  const key=fingerprint(model,channel);
  const inserted=await db.prepare(`INSERT OR IGNORE INTO ai_probes(id,role,spec,fingerprint,purpose,state,created_at)
    SELECT ?,?,?,?,?,'queued',? WHERE ${WRITABLE}
    AND EXISTS(SELECT 1 FROM ai_nodes WHERE role=? AND seen_at>?)
    AND (SELECT COUNT(*) FROM ai_probes WHERE created_at>?)<20
    AND NOT EXISTS(SELECT 1 FROM ai_probes WHERE fingerprint=? AND purpose=? AND state IN ('claimed','queued'))
    RETURNING id`).bind(id,role,spec,key,purpose,now,role,now-ONLINE_MS,now-60000,key,purpose).first();
  const saved=await db.prepare('SELECT * FROM ai_probes WHERE id=?').bind(id).first();
  ensure(saved,'服务离线、已有同项测试或测试过于频繁，请稍后核对',409);
  ensure(saved.spec===spec && saved.purpose===purpose,'测试操作号已用于其它请求',409);
  if(inserted)await db.prepare('UPDATE ai_nodes SET warm_until=? WHERE role=? AND '+WRITABLE).bind(now+90000,role).run();
  if(inserted) await audit(env,'ai-probe','安排模型测试 · '+model.label+' · '+purpose,id);
  return {id,state:saved.state};
}

export async function adminModels(env,route,input=null,params=null) {
  const db=env.COMMUNITY_DB;
  const now=Date.now();
  if (input===null && route==='models') return await dashboard(env,now,params?.get('opId'));
  ensure(input && typeof input==='object','未知的模型管理接口',404);
  await expireWork(db,now);
  if (route==='models/apply') return {operation:await stage(env,input,now)};
  if (route==='models/probe') return {probe:await requestProbe(env,input,now)};
  if (route==='models/cancel') {
    const opId=identifier(input.opId);
    const row=await db.prepare(`UPDATE ai_versions SET state='cancelled',finished_at=?
      WHERE op_id=? AND state='pending' AND ${WRITABLE} RETURNING version`).bind(now,opId).first();
    ensure(row,'配置状态已改变，请刷新',409);
    await audit(env,'ai-cancel','撤销候选 v'+row.version,opId);
    return {opId,cancelled:true};
  }
  if (route==='models/calibrate') {
    const id=identifier(input.id);
    ensure(input.confirm===true,'需确认已按该用途校准');
    const row=await db.prepare(`UPDATE ai_probes SET calibrated_at=?
      WHERE id=? AND state='done' AND code='ok' AND role='review' AND purpose<>'text'
      AND calibrated_at IS NULL AND ${WRITABLE} RETURNING purpose`).bind(now,id).first();
    ensure(row,'请先完成对应的审核能力测试并核对校准状态',409);
    await audit(env,'ai-calibrate','人工确认审核校准 · '+row.purpose,id);
    return {id,calibratedAt:now};
  }
  ensure(false,'未知的模型管理接口',404);
}

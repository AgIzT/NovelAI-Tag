// 固定的服务端任务协议，不提供对任意模型的转发入口。
import { requireScopedToken, json, err } from '../../_lib.js';
import { storeMode } from '../../_store.js';
import { ensure } from '../../_ai-config.js';
import { prepareModelVersion } from '../../_ai-models.js';
import { syncModels, finishProbe } from '../../_ai-runner.js';
import { zhService, SHARD_LIMIT } from '../../_zh-words.js';

export async function onRequestPost(context) {
  const { request, env }=context;
  const parts=context.params?.path;
  const [role,action,...more]=Array.isArray(parts)?parts:String(parts||'').split('/');
  if (!['review','translate'].includes(role) || more.length) return err('未知执行接口',404);
  const denied=await requireScopedToken(context, role==='review'?'COMMUNITY_MODERATOR_TOKEN':'COMMUNITY_TRANSLATOR_TOKEN');
  if(denied)return denied;
  try {
    const limit=role==='translate' && action==='publish'?SHARD_LIMIT:262144;
    ensure(Number(request.headers.get('content-length')||0)<=limit,'数据过大',413);
    const raw=await request.text();
    ensure(raw.length<=limit,'数据过大',413);
    let input;
    try {input=JSON.parse(raw);} catch {return err('请求格式错误');}
    ensure(input && typeof input==='object' && !Array.isArray(input),'请求格式错误');
    ensure(await storeMode(env,{fresh:true})==='d1','存储暂不可写',409);
    const now=Date.now();
    const handle={sync:syncModels,prepare:prepareModelVersion,'probe-result':finishProbe};
    if(role==='translate' && !Object.hasOwn(handle,action))return json({ok:true,...await zhService(env,action,input,now)});
    if(!Object.hasOwn(handle,action))return err('未知执行接口',404);
    return json({ok:true,...await handle[action](env,role,input,now)});
  } catch(error) {
    return error?.aiError ? err(error.message,error.status) : err('模型服务状态暂不可用，请核对迁移',503);
  }
}

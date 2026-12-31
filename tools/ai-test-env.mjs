import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { readMigrations } from './sqlite-d1-test-harness.mjs';
import { storeDb } from './store-test-env.mjs';
import * as admin from '../functions/api/admin/v2/[[path]].js';
import * as service from '../functions/api/ai/[[path]].js';

export const tokens={review:'r'.repeat(43),translate:'t'.repeat(43),admin:'only-for-admin'};
export function directory(role='review') {
  const review=role==='review';
  const channel = {id:role+'-base',name:role+' 1',pool:role+' A', revision:'v1',policy:'p1',family:'gemini',
    seed:{code:'gemini-demo',effort:'default'},models:[],scopes:review?['review']:['tags','sentence']};
  return [{...channel,defaults:channel.scopes},...(review?[{...channel,id:'review-back',name:'Review B',
    pool:'B',family:'gpt',seed:{code:'gpt-demo',effort:'high'},scopes:['review','adult','edit'],defaults:['review','adult','edit']}]:[])];
}
export async function aiEnv(...extra) {
  const env={ COMMUNITY_DB:storeDb('d1',await readMigrations('0010_admin_ops.sql','0013_community_public_sync.sql','0014_ai_models.sql',...new Set(['0016_community_zh.sql','0018_zh_words.sql',...extra]))),
    ADMIN_TOKEN:tokens.admin, COMMUNITY_MODERATOR_TOKEN:tokens.review,COMMUNITY_TRANSLATOR_TOKEN:tokens.translate,
    STRINGS_BUCKET:new MemoryR2(), STRINGS_PUBLIC_BASE:'https://cdn.example.test' };
  async function call(path,input,token,api=admin) {
    const method=input==null?'GET':'POST';
    const res=await api[method==='GET'?'onRequestGet':'onRequestPost']({ env,params:{path:path.split('?')[0].split('/')},
      request:new Request('https://example.test/api/'+path,{method,headers:{authorization:'Bearer '+token,
        'content-type':'application/json'},body:input==null?null:JSON.stringify(input)}) });
    const data=await res.json();
    return {...data,status:res.status};
  }
  const adminApi=(path,data,token=tokens.admin)=>call(path,data,token);
  const runner=(role,path,data={},token=tokens[role])=>call(role+'/'+path,data,token,service);
  const sync=(role,extra={})=>runner(role,'sync',{protocol:1,directory:directory(role),...extra});
  return {env,db:env.COMMUNITY_DB,admin:adminApi,runner,sync};
}

import assert from 'node:assert/strict';
import { aiEnv, tokens, directory } from './ai-test-env.mjs';
import { aiDigest } from '../functions/_ai-models.js';
import { createCommunitySource } from '../site/assets/app/community-codex.js';
import { indexWork, publicWork } from '../functions/_zh-source.js';
import { normalizeCommunityRecord, rebuildCommunity } from '../functions/_lib.js';
import { writeRecord, readRecord } from '../functions/_store.js';
import { readPublicSync } from '../functions/_community-public-sync.js';
import { writeNsfwZoneSettings } from '../functions/_community-hub.js';
import { segmentPrompt, checkTranslations, sourceKey, SEGMENT_VERSION } from '../functions/_zh-prompts.js';
import { onRequestGet } from '../functions/api/community-zh.js';
import { onRequestGet as publicList } from '../functions/api/community.js';
import { nextGap } from '../functions/_zh-gaps.js';

const text='night, 1.2::rain::, As the last train pulls away, a woman opens a red umbrella. Its reflection ripples in a puddle.';
const split=segmentPrompt(text);
assert.deepEqual(split.map(p=>text.slice(p.start,p.end)),['night','1.2::rain::',
  'As the last train pulls away, a woman opens a red umbrella.','Its reflection ripples in a puddle.']);
assert.deepEqual(segmentPrompt('artist:somebody, 夜晚, 1.1::city_lights::')[0].key,'city lights');
assert.deepEqual(segmentPrompt('🌂, She walks. 彼女は傘を開く。 비가 내린다.').map(u=>u.type),['sentence','sentence','sentence']);
const slices=t=>segmentPrompt(t).map(u=>[u.type,Array.from(t).slice(u.start,u.end).join('')]);
assert.deepEqual(slices('She smiles, blue eyes, A cat sits at her feet.'),[
  ['sentence','She smiles'],['tags','blue eyes'],['sentence','A cat sits at her feet.']]);
assert.deepEqual(slices('1girl, in the rain, holding umbrella, Her hair flows in the wind.').map(v=>v[0]),['tags','tags','tags','sentence']);
assert.deepEqual(slices('The sign says 「GO, NOW」. A woman stands by it.')[0],['sentence','The sign says 「GO, NOW」.']);
assert.deepEqual(slices('She watches the light (pale, almost silver) fade.')[0],['sentence','She watches the light (pale, almost silver) fade.']);
assert.equal(slices('She walks into the station\nand opens her umbrella.').length,1);
assert.equal(slices('She walks into the station\n\nand opens her umbrella.').length,2);
// 逗号既可能是词条分隔符，也可能是从句、修饰语或并列项的一部分。
const clauses=[
  'The baker turns around, looking at us with a small, careful smile.',
  'Beyond the wide studio windows, trees sway in the wind.',
  'In an illustration drawn in pen, the bridge, railing, and river remain grey while a boat alone is red.',
  'The room is in focus, lit by a cool, diffuse light.',
  'Only the edge of the desk, the lamp, and a nearby book catch the light.',
  'Silver reflections fall solely on the leaves, wet stones, and scattered petals.',
  'Every curve leads to the window, leaving the whole area around the vase, bowl, and tall glass clear.',
  'Delicate folds, small beads, and translucent layers fade into blue.',
  'A quiet, personal smile.',
  'Slightly to the left, written in ink, is the word "WIND, RAIN".',
  'The rays touch her face, neck, fingertips and shoulders, making the outlines glow',
  'the lamp is her only light: its glow lights her face, nose, lips, chin and eyes, leaving the room dark',
];
for(const line of clauses)assert.deepEqual(slices(line),[['sentence',line]],line);
assert.deepEqual(slices('rain, blue_eyes, '+clauses[2]+' night, soft light').map(x=>x[0]),['tags','tags','sentence','tags','tags']);
assert.deepEqual(slices('fog, 2::water::, blurry, night, street, shiny, stone, pond, grass, bare tree').map(x=>x[0]),Array(10).fill('tags'));
assert.deepEqual(slices('They look above, artist:noone, flowers, The light fades.').map(x=>x[1]),['They look above','flowers','The light fades.']);
assert.deepEqual(slices('The hills glow, 1.5::soft rim light::, low angle, lineart').map(x=>x[0]),['sentence','tags','tags','tags']);
assert.deepEqual(slices('A cat is outside, blue eyes, hair ribbon, 1girl, petals, short hair.').slice(0,3).map(x=>x[1]),['A cat is outside','blue eyes','hair ribbon']);
assert.deepEqual(slices('The camera follows him, close-up, night, She is already gone.').map(x=>x[0]),['sentence','tags','tags','sentence']);
assert.deepEqual(slices('The road is empty, clouds, fog, mist, red hair').map(x=>x[0]),['sentence','tags','tags','tags','tags']);
assert.deepEqual(slices('She smiles, blue eyes, yellow hair, ribbon.').map(x=>x[0]),['sentence','tags','tags','tags']);
assert.deepEqual(slices('an unusual, deserted cove, very dark exposure.').map(x=>x[1]),['an unusual, deserted cove','very dark exposure.']);
assert.deepEqual(slices('The cup rests on a shelf, not touching the wall, the window reflects a tree').map(x=>x[1]),['The cup rests on a shelf, not touching the wall','the window reflects a tree']);
assert.deepEqual(slices('A bird watches the waves (quiet, silver), then turns away.').map(x=>x[0]),['sentence']);
assert.equal(slices('The road is empty.\nShe looks away.').length,2);
assert.equal(slices('The girl in front of the shop wears a striped scarf.\n\nA dog sleeps, eyes closed.').length,2);
assert.equal(SEGMENT_VERSION,'zh-3');
const qualified='carlotta (wuthering waves)';
assert.equal(segmentPrompt(qualified,'zh-2')[0].type,'sentence','不重排已存旧稿');
assert.deepEqual(slices(qualified+', chisa_(wuthering_waves), sky').map(p=>p[0]),['tags','tags','tags']);
assert.equal(segmentPrompt('ㄱ, ㅏ').length,2);
assert.equal(segmentPrompt('ㄱ, ㅏ','zh-2').length,0);
assert.ok(segmentPrompt(clauses[0],'zh-1').length>1);
assert.notEqual(await sourceKey('safe',{slot:'positive',text}),await sourceKey('safe',{slot:'positive',text},'zh-1'));
const long='At the station '+('where there are long shadows and cold light '.repeat(160))+'a train arrives.';
assert.deepEqual(slices(long),[['sentence',long]]);
assert.equal(checkTranslations(segmentPrompt(long),[{i:0,zh:'站台'.repeat(500),via:'a'}])[0].zh.length,1000);
assert.deepEqual(slices('night, -1.2::She watches the river.::, artist:do_not_send, city lights').map(r=>r[0]),['tags','sentence','tags']);
assert.throws(()=>checkTranslations(split,[{i:1,zh:'雨',via:'a'},{i:1,zh:'雨',via:'a'}]));
assert.throws(()=>checkTranslations(split,[{i:1,zh:'雨',via:'a',raw:'rewrite'}]));

const {env,admin,db,runner,sync}=await aiEnv('0016_community_zh.sql');
const id=crypto.randomUUID();
const legacy=crypto.randomUUID();
const show=async (work=id,image=0)=>(await onRequestGet({env,request:new Request('https://example.test/api/community-zh?id='+work+'&image='+image)})).json();
const site=async (path='',body)=>admin('translations'+(path?'/'+path:''),body);
const image=async (work=id,i=0)=>(await site('image?id='+work+'&image='+i)).item;
const call=(path,body={})=>runner('translate',path,body);
const scan=()=>call('scan',{dictionary:'demo'});
const checked=async res=>{const v=await res;assert.ok(v.ok,JSON.stringify(v));return v};
const claim=async()=> (await checked(call('claim'))).job;
const row=(work=id)=>readRecord(env,'community',work);
async function save(work,status,fields={},publish=true) {
  const old=await row(work);
  const data=normalizeCommunityRecord({...old?.record,id:work,...fields},status);
  const out=await writeRecord(env,'community',work,old,{status,record:data});
  if(publish)await rebuildCommunity(env);
  return out;
}
const op=()=>crypto.randomUUID();
async function configure(values) {
  const prev=(await site()).settings;
  return (await checked(site('settings',{...prev,expectedVersion:prev.version,opId:op(),confirm:true,...values}))).settings;
}
const submit=(job,values={})=>call('result',{id:job.id,source:job.source,lease:job.lease,scopeVersion:job.scopeVersion,
  opId:op(),dictionary:'demo',items:job.units.map(u=>({i:u.i,zh:'中文'+u.i,via:'a'})),reason:'',...values});
const fixture={title:'station',prompt:text,submitter:'private name',adminNote:'private notes',images:[{file:'a.webp'}],firstPublishedAt:1};
assert.equal((await admin('translations',null,tokens.translate)).status,401);
assert.equal((await runner('review','scan')).status,404);
await save(legacy,'approved',fixture);
await configure({mode:'preview'});
await checked(scan());
assert.equal(await claim(),null,'history must not run automatically');
const batchInput={mode:'preview',limit:20,zone:'safe',cap:500000};
const plan=(await checked(site('estimate',batchInput))).estimate;
assert.equal(plan.size,1);
assert.equal((await site('start',{...batchInput,opId:op(),confirm:true,digest:'stale'})).status,409);
const start={...batchInput,opId:op(),confirm:true,digest:plan.digest};
const batch=(await checked(site('start',start))).batch;
assert.equal((await checked(site('start',start))).batch,batch);
await checked(scan());
const pausing={id:batch,opId:op(),revision:1};
await checked(site('pause',pausing));await checked(site('pause',pausing));
assert.equal(await claim(),null);
assert.equal((await site('resume',{id:batch,opId:op(),revision:1})).status,409);
assert.equal((await site('resume',{id:batch,opId:op(),revision:2,cap:750000})).status,400);
await checked(site('resume',{id:batch,opId:op(),revision:2,cap:750000,confirm:true}));
assert.equal((await site()).batches[0].cap,750000);
const oldJob=await claim();
assert.equal(oldJob.external,false);
assert.equal(oldJob.segment,SEGMENT_VERSION);
assert.match(oldJob.reuseScope,/^[\da-f]{64}$/);
assert.ok(!JSON.stringify(oldJob).includes(legacy),'不把作品编号直接给翻译进程');
assert.ok(!JSON.stringify(oldJob).includes('private'));
await checked(submit(oldJob));
assert.equal((await show(legacy)).fields.length,0);
const oldImage=await image(legacy);
assert.equal(oldImage.fields[0].preview,true);
const patchFor=(item,f,work=id)=>({work,entryVersion:item.revision,image:item.image,source:f.source,
  slot:f.slot,version:f.version,confirm:true,opId:op()});
await checked(site('release',patchFor(oldImage,oldImage.fields[0],legacy)));
assert.equal((await show(legacy)).fields[0].parts.length,4);
await checked(scan());
assert.equal((await site()).batches[0].state,'done');
const baseChannel={...directory('translate')[0],priced:['gemini-demo'],quotes:[['gemini-demo',2,8]]};
await sync('translate',{directory:[baseChannel]});
const state=await admin('models');
state.config.models.push({...state.config.models[0],id:'tokens',label:'Tokens',code:'gemini-unpriced'});
for(const k of ['tags','sentence'])state.config.order[k].push('tokens');
state.config.prices=[{channel:baseChannel.id,revision:baseChannel.revision,code:'gemini-demo',rates:[1.5,7.5]}];
await checked(admin('models/apply',{opId:op(),config:state.config,expectedVersion:0,catalog:state.catalog,takeover:['translate']}));
const {candidate}=await sync('translate',{directory:[baseChannel]});
assert.deepEqual(candidate.config.models[0].rates,[1.5,7.5]);
assert.equal(candidate.config.models[1].tokenOnly,true);
await checked(call('prepare',{version:candidate.version,opId:candidate.opId,accept:true,catalog:candidate.catalog}));
await configure({external:true,mode:'auto',dailyCap:1000});
await save(id,'pending',fixture);
await checked(scan());
assert.equal(await claim(),null);
await save(id,'approved',{firstPublishedAt:Date.now()+1000,images:[{file:'a.webp'},{file:'b.webp',rawTag:'green eyes',negative:'',characterPrompts:[]},
  {file:'c.webp'}],coverIndex:1,negative:'bad quality',characterPrompts:[{prompt:'black coat',negative:'white coat'}]},false);
await checked(scan());
assert.equal(await claim(),null,'publication unconfirmed');
await rebuildCommunity(env);
await checked(scan());
const original=await row(),before=await readPublicSync(env);
const jobs=(await Promise.all([claim(),claim(),claim(),claim(),claim(),claim()])).filter(Boolean);
assert.equal(jobs.length,5);
assert.equal(new Set(jobs.map(j=>j.id)).size,5);
const job=jobs.find(j=>j.text===text);
assert.equal(job.external,true);
assert.equal(new Set(jobs.map(j=>j.reuseScope)).size,1);
assert.notEqual(job.reuseScope,oldJob.reuseScope);
const attempt=(j,v=650)=>({id:j.id,source:j.source,lease:j.lease,scopeVersion:j.scopeVersion,
  purpose:j.units.some(u=>u.type==='sentence')?'sentence':'tags',attemptId:op(),rates:[1.5,7.5],reserved:v,modelId:'translate-base',model:'gemini-demo',version:candidate.version});
const a=attempt(job);
assert.equal((await call('dispatch',{...a,rates:null})).status,400);
assert.equal((await call('dispatch',{...a,rates:null,reserved:0})).status,409,'有单价的请求不可绕开预算');
assert.equal((await call('dispatch',{...a,rates:[2,8]})).status,409,'执行端不能用旧价申请预算');
const auth=await checked(call('dispatch',a));
assert.equal(auth.granted,true);
assert.equal((await checked(call('dispatch',a))).granted,false);
assert.equal((await checked(call('dispatch',attempt(jobs.find(j=>j!==job))))).reason,'daily');
const other=jobs.find(j=>j!==job);
const tokenCall={...attempt(other),modelId:'tokens',model:'gemini-unpriced',rates:null,reserved:0};
assert.equal((await call('dispatch',{...tokenCall,rates:[1,2],reserved:10})).status,409);
assert.equal((await checked(call('dispatch',tokenCall))).granted,true);
assert.equal((await checked(call('dispatch',tokenCall))).granted,false);
await checked(call('settle',{...tokenCall,code:'ok',input:19,output:8,charge:null,elapsed:123}));
const metered=(await site()).usage;
assert.deepEqual([metered.input,metered.output,metered.unpriced,metered.spend],[19,8,1,650]);
const rollup=(await admin('models')).costs.find(r=>r.id==='tokens');
assert.deepEqual([rollup.calls,rollup.input,rollup.output,rollup.unpriced,rollup.spend],[1,19,8,1,null]);
const paid={...a,code:'ok',charge:1,input:16,output:4,actual:'gemini-demo-returned',elapsed:212};
await checked(call('settle',paid));await checked(call('settle',paid));
assert.equal((await site()).usage.spend,54,'按派发时的价格与实际用量独立核算');
assert.equal((await submit(job,{items:[{i:9999,zh:'越界',via:'a'}]})).status,400);
await checked(submit(job));
assert.equal((await submit(job)).status,409);
for (const j of jobs.filter(j=>j!==job))await checked(submit(j));
assert.equal((await row()).revision,original.revision);
assert.equal((await readPublicSync(env)).version,before.version);
assert.equal((await show()).fields.length,4);
assert.equal((await show(id,1)).fields.length,1);
assert.equal((await show(id,2)).fields[0].source,(await show()).fields[0].source);
assert.ok(!/private|model|lease|attemptId|imageUrl|adminNote/.test(JSON.stringify(await show())));
const item=await image();
const unpriced=[item,await image(id,1)].flatMap(i=>i.fields).flatMap(f=>f.attempts).find(t=>t.model_code==='gemini-unpriced');
assert.deepEqual([unpriced.price_in,unpriced.price_out,unpriced.charge],[null,null,null]);
assert.equal(item.fields[0].attempts[0].reported_model,'gemini-demo-returned');
assert.equal(item.fields[0].attempts[0].charge,54);
assert.equal(item.fields[0].attempts[0].elapsed,212);
const catalog=async(view='public')=>(await publicList({env,request:new Request('https://example.test/api/community?view='+view)})).json();
const publicBefore=await catalog(),publishedRow=publicBefore.entries.find(e=>e.id===id);
assert.ok(publishedRow.zh.some(([images,slot,parts])=>images.includes(0)&&slot==='positive'&&parts.some(p=>p[4]==='中文0')));
assert.equal(publicBefore.metaStamp,(await catalog('meta')).metaStamp);
assert.ok(!/private|attemptId|lease/.test(JSON.stringify(publishedRow.zh)));
const fix={...patchFor(item,item.fields[0]),items:[{i:0,zh:'人工校对'},{i:1,zh:'中文1'}]};
await checked(site('correct',fix));
assert.equal((await show()).fields[0].parts[0].zh,'人工校对');
const afterCorrection=await catalog();
assert.notEqual(afterCorrection.metaStamp,publicBefore.metaStamp);
assert.ok(JSON.stringify(afterCorrection.entries.find(e=>e.id===id).zh).includes('人工校对'));
assert.deepEqual((await show()).fields[0].parts.map(p=>p.via),['m','a']);
assert.equal((await site('correct',{...fix,opId:op()})).status,409);
const locked=await image();
assert.equal((await site('retry',patchFor(locked,locked.fields[0]))).status,409);
await save(id,'approved',{title:'renamed',featured:true,coverIndex:2});
await checked(scan());
assert.equal(await claim(),null);
assert.equal((await show()).fields[0].parts[0].zh,'人工校对');
await save(id,'approved',{prompt:'The rain stopped.'});
await checked(scan());
assert.equal((await show()).fields.some(f=>f.slot==='positive'),false);
assert.ok(!JSON.stringify((await catalog()).entries.find(e=>e.id===id)).includes('人工校对'));
const changed=await claim();
assert.equal(changed.text,'The rain stopped.');
assert.notEqual(changed.reuseScope,job.reuseScope);
const more=attempt(changed);
await checked(call('dispatch',more));
db.rows('UPDATE zh_jobs SET expires=1 WHERE id=?',changed.id);
await checked(scan());
assert.equal((await site()).counts.unknown,1,'do not repeat an uncertain billable attempt');
const unknownItem=await image();
assert.equal((await site('retry',patchFor(unknownItem,unknownItem.fields[0]))).status,409);
assert.equal(await claim(),null);
await save(id,'approved',{nsfw:true});
assert.equal((await show()).fields.length,0);
await writeNsfwZoneSettings(env.STRINGS_BUCKET,true);
await checked(scan());
const restricted=await claim();
assert.equal(restricted.external,false);
await save(id,'hidden',{withdrawnAt:Date.now()},false);
assert.equal((await submit(restricted)).status,409);
assert.equal((await show()).fields.length,0);
// 合法子组可分别结算。相同拒答批次、已隔离的同一单项和跨渠道重投均不允许。
const isolated=op();
await configure({mode:'auto',external:true,dailyCap:500000});
await save(isolated,'approved',{...fixture,prompt:'olive, cherry, lychee',firstPublishedAt:Date.now()+1000});
await checked(scan());
const group=await claim();
assert.equal(group.units.length,3);
const fragment=(units)=>({...attempt(group,20),units});
async function subcall(units,code){
  const body=fragment(units);
  assert.ok((await checked(call('dispatch',body))).granted);
  await checked(call('settle',{...body,code,input:1,output:1,charge:9,elapsed:5}));
}
await subcall([0,1,2],'refused');
assert.equal((await call('dispatch',fragment([0,1,2]))).status,409);
assert.equal((await call('dispatch',{...fragment([0]),modelId:'tokens',model:'gemini-unpriced',reserved:0,rates:null})).status,409);
await subcall([0],'ok');
await subcall([1,2],'refused');
await subcall([1],'refused');
assert.equal((await call('dispatch',fragment([1]))).status,409);
await subcall([2],'ok');
await checked(submit(group,{reason:'refused',omitted:[1],items:[{i:0,via:'a',zh:'橄榄'},{i:2,via:'a',zh:'荔枝'}]}));
assert.deepEqual((await show(isolated)).fields[0].parts.map(p=>p.i),[0,2]);
const doneGroup=await image(isolated);
assert.equal((await site('estimate',{scope:'work',work:isolated,entryVersion:doneGroup.revision,image:0})).estimate.size,0);
// 词库试译后可另开明确授权的补译批次。已锁定及已发布的其它来源不重新排队。
await configure({mode:'preview',external:false});
const missing=crypto.randomUUID();
await save(missing,'approved',{...fixture,firstPublishedAt:Date.now()+5000});
await checked(scan());
const partial=await claim();
assert.ok(partial && !partial.external);
await checked(submit(partial,{reason:'dictionary',items:[{i:0,zh:'夜晚',via:'d'},
  {i:2,zh:'列车驶离时，她撑起一把红伞。',via:'a'},{i:3,zh:'水洼里的倒影泛起涟漪。',via:'a'}]}));
assert.equal((await site('estimate',batchInput)).estimate.size,0);
await configure({external:true});
const supplement=(await checked(site('estimate',batchInput))).estimate;
assert.equal(supplement.size,1);
await checked(site('start',{...batchInput,opId:op(),confirm:true,digest:supplement.digest}));
await checked(scan());
const again=await claim();
assert.equal(again.id,partial.id);
assert.ok(again.external);
assert.deepEqual(again.units.map(u=>[u.i,u.key]),[[1,'rain']],'只发送还没有候选的短词');
assert.equal((await call('dispatch',{...attempt(again,50),purpose:'sentence'})).status,400,'已翻译的句子不可再次计费');
assert.equal((await submit(again,{items:[{i:0,zh:'改写',via:'a'}]})).status,400);
assert.equal((await submit(again,{items:null})).status,400);
await checked(submit(again,{items:[],reason:'format'}));
await checked(scan());
const failedOnce=await image(missing);
assert.equal(failedOnce.fields[0].state,'partial');
assert.equal(failedOnce.fields[0].parts.filter(p=>p.zh).length,3,'本轮失败仍保留上轮译文');
await checked(site('retry',{...patchFor(failedOnce,failedOnce.fields[0],missing),scopeVersion:(await site()).settings.version}));
const justOne=await claim();
assert.deepEqual(justOne.units,again.units);
await checked(submit(justOne));
const supplemented=(await image(missing)).fields[0];
assert.equal(supplemented.state,'preview');
assert.deepEqual(supplemented.parts.map(p=>[p.i,p.zh,p.via]),[
  [0,'夜晚','d'],[1,'中文1','a'],[2,'列车驶离时，她撑起一把红伞。','a'],[3,'水洼里的倒影泛起涟漪。','a']]);
assert.equal((await show(missing)).fields.length,0);
await checked(scan());
assert.equal((await site('estimate',batchInput)).estimate.size,0);
// 暂停或终止时不再派发，已发出的账单仍可结算，晚到结果不得发布。
await configure({mode:'off'});
const closing=crypto.randomUUID();
await save(closing,'approved',fixture);
const closePlan=(await checked(site('estimate',batchInput))).estimate;
const closed=(await checked(site('start',{...batchInput,digest:closePlan.digest,opId:op(),confirm:true}))).batch;
await checked(scan());
const late=await claim();
const ticket=attempt(late,100);
assert.equal((await checked(call('dispatch',ticket))).granted,true);
await checked(site('pause',{id:closed,opId:op(),revision:1}));
await checked(site('finish',{id:closed,opId:op(),revision:2}));
assert.equal((await submit(late)).status,409);
await checked(call('settle',{...ticket,code:'ok',charge:20,input:5,output:5}));
assert.equal((await show(closing)).fields.length,0);
assert.equal((await image(closing)).fields[0].state,'unknown');
assert.equal((await checked(scan())).idle,true);
// 指定本图不会把其它图塞进试译。整篇再安排时跳过人工稿、已处理的相同栏位。
const picked=crypto.randomUUID();
await save(picked,'approved',{...fixture,negative:'low detail',images:[{file:'a.webp'},
  {file:'b.webp',rawTag:'The train arrives.',negative:'',characterPrompts:[]}]});
const target=await image(picked,1);
const one={scope:'image',work:picked,entryVersion:target.revision,image:1,mode:'preview',cap:500000};
const selected=(await checked(site('estimate',one))).estimate;
assert.equal(selected.fields,1);
const openSelection=(o,digest)=>site('start',{...o,digest,opId:op(),confirm:true});
await checked(openSelection(one,selected.digest));
await checked(scan());
const firstSelected=await claim();
assert.equal(firstSelected.text,'The train arrives.');
assert.equal(await claim(),null);
await checked(submit(firstSelected));
await checked(scan());
const work={...one,scope:'work'};
const beforeEdit=(await checked(site('estimate',work))).estimate;
assert.equal(beforeEdit.fields,2);
const cover=await image(picked,0);
await checked(site('correct',{...patchFor(cover,cover.fields[1],picked),items:[{i:0,zh:'细节较少'}]}));
assert.equal((await openSelection(work,beforeEdit.digest)).status,409);
const full=(await checked(site('estimate',work))).estimate;
assert.equal(full.fields,1);
await checked(openSelection(work,full.digest));
await checked(scan());
const finalField=await claim();
assert.equal(finalField.text,text);
assert.equal(await claim(),null);
await checked(submit(finalField));await checked(scan());
assert.equal((await image(picked,0)).fields[1].locked,true);
assert.equal((await site('estimate',work)).estimate.size,0);
await save(picked,'approved',{prompt:'She arrives later.'});
assert.equal((await site('estimate',work)).status,409);
const changedScope={...work,entryVersion:(await image(picked)).revision};
const pendingSelection=await checked(site('estimate',changedScope));
const outdated=(await checked(openSelection(changedScope,pendingSelection.estimate.digest))).batch;
await save(picked,'approved',{prompt:'Another change.'});
await checked(scan());
assert.equal(await claim(),null);
assert.equal((await site()).batches.find(b=>b.id===outdated).skipped,1);
await checked(scan());
const versionNow=(await site()).settings.version;
const manualTarget=await image(picked);
const manualReq=patchFor(manualTarget,manualTarget.fields[0],picked);
assert.equal((await site('retry',{...manualReq,scopeVersion:versionNow-1})).status,409);
await checked(site('retry',{...manualReq,scopeVersion:versionNow}));
assert.equal((await checked(scan())).idle,false);
const direct=await claim();
assert.equal(direct.text,'Another change.');
await checked(submit(direct));
assert.equal((await image(picked)).fields[0].preview,true);
const explicitAgain=await image(picked);
await checked(site('retry',{...patchFor(explicitAgain,explicitAgain.fields[0],picked),scopeVersion:versionNow}));
const forceAgain=await claim();
assert.equal(forceAgain.reuseScope,null,'明确重译完整栏位时不能直接复用上一轮句译');
await checked(submit(forceAgain));
assert.equal((await show(picked)).fields.some(f=>f.slot==='positive'),false);
assert.equal((await checked(scan())).idle,true);
// 旧锁、旧候选和旧回执不能用新版分段错位读取，只有换原文才自动改用新版。
const priorWork=op(), source1=await sourceKey('safe',{slot:'positive',text:clauses[0]},'zh-1');
await save(priorWork,'approved',{...fixture,prompt:clauses[0]});
const oldParts=segmentPrompt(clauses[0],'zh-1').map(u=>({i:u.i,zh:'旧译文'+u.i,via:'a'}));
db.rows("INSERT INTO zh_jobs(id,work,source,image,slot,mode,state,updated_at,candidate) VALUES(?,?,?,0,'positive','preview','preview',?,?)",
  op(),priorWork,source1,Date.now(),JSON.stringify(oldParts));
const oldField=await image(priorWork);
assert.equal(oldField.fields[0].segment,'zh-1');
assert.deepEqual(oldField.fields[0].parts.map(t=>t.zh),oldParts.map(t=>t.zh));
const priorRef=patchFor(oldField,oldField.fields[0],priorWork);
assert.equal((await site('correct',{...priorRef,source:await sourceKey('safe',{slot:'positive',text:clauses[0]}),items:oldParts})).status,409);
await checked(site('correct',{...priorRef,items:[{i:0,zh:'人工首项'},...oldParts.slice(1)]}));
const oldPublished=(await show(priorWork)).fields[0];
assert.equal(oldPublished.segment,'zh-1');
assert.equal(oldPublished.parts.at(-1).zh,oldParts.at(-1).zh);
assert.equal((await image(priorWork)).fields[0].pinned,1,'保留人工处理的编号，其他短词仍可单独更新');
assert.equal((await image(priorWork)).fields[0].parts[0].kept,'manual');
await save(priorWork,'approved',{prompt:clauses[1]});
assert.equal((await show(priorWork)).fields.length,0);
assert.equal((await image(priorWork)).fields[0].segment,SEGMENT_VERSION);
// 仅分段算法升级，未授权的历史旧稿不能被误判为新编辑。
const held=op();
await save(held,'approved',{...fixture,prompt:clauses[0]});
const historical=await publicWork(env,held);
const oldShape=await aiDigest([await sourceKey('safe',{slot:'positive',text:clauses[0]},'zh-1')]);
db.rows("INSERT INTO zh_seen(id,revision,shape,dictionary,seen_at,enrolled) VALUES(?,?,?,?,1,0)",held,historical.revision,oldShape,'before');
const savedConfig=(await env.COMMUNITY_DB.prepare('SELECT * FROM zh_settings').first());
const future={...savedConfig,since_ms:Date.now()+5000,mode:'preview'};
await indexWork(env,historical,future,'new',Date.now());
assert.equal(db.rows('SELECT COUNT(*) n FROM zh_jobs WHERE work=?',held)[0].n,0,'分段升级不能自动补历史');
await save(held,'approved',{prompt:clauses[1]});
await indexWork(env,await publicWork(env,held),future,'new',Date.now());
assert.equal(db.rows('SELECT COUNT(*) n FROM zh_jobs WHERE work=?',held)[0].n,1,'实际修改仍可入队');
await configure({show:false});
assert.equal((await show(legacy)).fields.length,0);
assert.ok((await catalog()).entries.every(e=>!e.zh));
db.rows("UPDATE store_settings SET value='freeze'");
assert.equal((await call('claim')).status,409);
// 1000 不是截断点。冻结清单之后改稿不会扩大发送范围，再扫仅保留尚缺编号。
{
  const x=await aiEnv();
  const gap=(action,body)=>checked(x.admin('translations/'+action,body));
  const ids=[];
  for(let i=0;i<1005;i++){
    const work='aaaaaaaa-1111-4111-8111-'+String(i).padStart(12,'0');
    ids.push(work);
    const record=normalizeCommunityRecord({...fixture,id:work,prompt:'pear, plum'},'approved');
    await writeRecord(x.env,'community',work,null,{status:'approved',record});
  }
  await rebuildCommunity(x.env);
  const scope={opId:op(),scope:'all',cap:500000,mode:'auto',confirm:true};
  let e,seen=0;
  for(let page=0;page<50;page++){
    e=(await gap('estimate',{...scope,page})).estimate;
    seen+=e.items.length;
    if(!e.more)break;
  }
  assert.deepEqual([e.more,e.checked,e.size,e.units,seen],[false,1005,1005,2010,2010]);
  assert.equal(x.db.rows('SELECT count(*) n FROM zh_jobs')[0].n,0);
  assert.equal((await x.admin('translations/start',{...scope,digest:'invalid'})).status,409);
  const start={...scope,digest:e.digest};
  await gap('start',start);await gap('start',start);
  assert.equal((await nextGap(x.db,{id:scope.opId,position:1004}))[0],ids[1004]);
  const run=(path,body)=>checked(x.runner('translate',path,body));
  await run('scan',{dictionary:'demo'});
  const first=(await run('claim',{})).job;
  await run('result',{...first,opId:op(),dictionary:'demo',reason:'format',items:[{i:0,zh:'梨',via:'d'}]});
  await gap('pause',{opId:op(),id:scope.opId,revision:1});
  await gap('finish',{opId:op(),id:scope.opId,revision:2});
  const second={...scope,opId:op()};
  const page=(await gap('estimate',second)).estimate;
  assert.equal(page.items[0],'plum');
  assert.equal(page.items.length,47);
  let tail=page;
  for(let i=1;tail.more;i++)tail=(await gap('estimate',{...second,page:i})).estimate;
  await gap('start',{...second,digest:tail.digest});
  await run('scan',{dictionary:'demo'});
  const again=(await run('claim',{})).job;
  assert.deepEqual(again.units.map(u=>u.i),[1]);
  await run('result',{...again,opId:op(),dictionary:'demo',reason:'',items:[{i:1,zh:'梅',via:'d'}]});
  assert.deepEqual(JSON.parse(x.db.rows('SELECT published FROM zh_jobs WHERE id=?',again.id)[0].published).map(t=>t.zh),['梨','梅']);
}
// 分区临时关闭时改标题。重新开放只要求显示原来的公开译文，不能排队重翻。
{
  const x = await aiEnv();
  const run = (path, input={}) => checked(x.runner('translate',path,input));
  const site = (path, input) => checked(x.admin('translations'+path,input));
  const settings = (await site('')).settings;
  await site('/settings',{...settings,mode:'auto',show:true,opId:op(),expectedVersion:settings.version,confirm:true});
  const id = op();
  async function publishTitle(title) {
    const old = await readRecord(x.env,'community',id);
    const record = normalizeCommunityRecord({...fixture,id,title,nsfw:true,prompt:'night',firstPublishedAt:Date.now()+2000},'approved');
    await writeRecord(x.env,'community',id,old,{status:'approved',record});
    await rebuildCommunity(x.env);
  }
  const visible = async () => (await (await publicList({env:x.env,request:new Request('https://example.test/api/community?view=public')})).json()).entries.find(e=>e.id===id)?.zh;
  await writeNsfwZoneSettings(x.env.STRINGS_BUCKET,true);
  await publishTitle('first');
  const scan = () => run('scan',{dictionary:'demo'});
  await scan();
  const j = (await run('claim')).job;
  await run('result',{...j,opId:op(),dictionary:'demo',reason:'',items:[{i:0,zh:'夜晚',via:'d'}]});
  const original = await visible();
  assert.ok(original);
  await writeNsfwZoneSettings(x.env.STRINGS_BUCKET,false);
  await publishTitle('edited');
  await scan();
  assert.equal(await visible(),undefined);
  await writeNsfwZoneSettings(x.env.STRINGS_BUCKET,true);
  await scan();await scan();
  assert.deepEqual(await visible(),original,'分区重新启用应从已发布记录恢复');
  assert.equal((await run('claim')).job,null);
}
// 发布部分试译不能把缺项标成已完成，换词表也不应提前放出候选。
{
  const x=await aiEnv(), id=op(), env=x.env;
  const site=(path='',data)=>checked(x.admin('translations'+path,data));
  const run=(path,data={})=>checked(x.runner('translate',path,data));
  const {settings}=await site();
  await site('/settings',{...settings,expectedVersion:settings.version,mode:'preview',confirm:true,opId:op()});
  const record=normalizeCommunityRecord({...fixture,id,prompt:'plum, peach',firstPublishedAt:Date.now()+5000},'approved');
  await writeRecord(env,'community',id,null,{status:'approved',record});
  await rebuildCommunity(env);
  const image=async()=> (await site('/image?id='+id+'&image=0')).item;
  await run('scan',{dictionary:'first',lookup:true});
  const job=(await run('claim')).job;
  await run('result',{...job,opId:op(),dictionary:'first',reason:'format',items:[{i:0,via:'d',zh:'梅'}]});
  assert.equal((await run('scan',{dictionary:'next',lookup:true})).lookup,undefined);
  const draft=await image();
  assert.equal(draft.fields[0].preview,true);
  await site('/release',patchFor(draft,draft.fields[0],id));
  const published=(await image()).fields[0];
  assert.equal(published.preview,false);
  assert.equal(published.state,'partial');
  const estimate=(await site('/estimate',{scope:'all',opId:op()})).estimate;
  assert.deepEqual(estimate.items,['peach']);
  assert.equal((await run('claim')).job,null);
}
// 并发领取不能重复派发。终止后保留未发栏位供下次显式补缺，词库切换不唤醒旧任务。
{
  const x=await aiEnv(),env=x.env;
  const api=(p='',body)=>checked(x.admin('translations'+p,body));
  const svc=(p,body={})=>checked(x.runner('translate',p,body));
  await checked(x.sync('translate',{runtime:{concurrency:24}}));
  const info=await api();
  assert.equal(info.runtime.concurrency,24);
  await api('/settings',{...info.settings,mode:'auto',expectedVersion:info.settings.version,confirm:true,opId:op()});
  for(let i=0;i<31;i++){
    const work='bbbbbbbb-0111-4111-8111-'+String(i).padStart(12,'0');
    const record=normalizeCommunityRecord({...fixture,id:work,prompt:'pear, plum',firstPublishedAt:Date.now()-300000},'approved');
    await writeRecord(env,'community',work,null,{status:'approved',record});
  }
  await rebuildCommunity(env);
  const scope={opId:op(),scope:'all',mode:'auto',cap:500000,confirm:true};
  let e;
  for(let page=0;!e||e.more;page++)e=(await api('/estimate',{...scope,page})).estimate;
  assert.equal(e.size,31);
  await api('/start',{...scope,digest:e.digest});
  const scan=(dictionary='old')=>svc('scan',{capacity:24,dictionary,lookup:true});
  assert.equal((await x.runner('translate','scan',{capacity:25,dictionary:'old'})).status,400);
  let scanned;
  for(let i=0;i<8;i++)scanned=await scan();
  assert.equal(scanned.available,24);
  const running=(await Promise.all(Array.from({length:24},()=>svc('claim')))).map(t=>t.job);
  assert.equal(new Set(running.map(j=>j.id)).size,24);
  assert.equal(new Set(running.map(j=>j.lease)).size,24);
  assert.equal((await scan()).available,7);
  await api('/pause',{id:scope.opId,opId:op(),revision:1});
  assert.equal((await scan()).available,0);
  assert.equal((await svc('claim')).job,null);
  for(const j of running)await svc('result',{...j,items:[{i:0,via:'d',zh:'梨'},{i:1,via:'d',zh:'梅'}],opId:op(),dictionary:'old',reason:''});
  await api('/finish',{id:scope.opId,opId:op(),revision:2});
  const stopped=await api();
  assert.equal(stopped.batches[0].cancelled,7);
  assert.equal(stopped.cancelled,7);
  // 旧一次刷新已被另一个写回者清空，慢到的旧标记不能再匹配新一次。
  const pending=idsForRefresh();
  function idsForRefresh(){
    const row=x.db.rows("SELECT work FROM zh_jobs WHERE published IS NOT NULL LIMIT 1")[0];
    x.db.rows("INSERT OR IGNORE INTO zh_refresh(work) VALUES (?)",row.work);
    return x.db.rows("SELECT * FROM zh_refresh WHERE work=?",row.work)[0];
  }
  x.db.rows("DELETE FROM zh_refresh WHERE work=?",pending.work);
  const newer=idsForRefresh();
  assert.equal(newer.work,pending.work);
  assert.notEqual(newer.generation,pending.generation);
  x.db.rows("DELETE FROM zh_refresh WHERE work=? AND generation=?",pending.work,pending.generation);
  assert.equal(x.db.rows("SELECT generation FROM zh_refresh WHERE work=?",pending.work)[0].generation,newer.generation);
  const looked=new Set();
  for(let i=0;i<33;i++){
    const {available,lookup}=await scan('new');
    assert.equal(available,0,'升级时不自动补译');
    if(lookup){
      assert.ok(running.some(j=>j.id===lookup.id));
      looked.add(lookup.id);
      await svc('lookup',{...lookup,items:[]});
    }
  }
  assert.equal(looked.size,24);
  assert.equal((await svc('claim')).job,null);
  assert.equal(x.db.rows("SELECT COUNT(*) AS n FROM zh_jobs WHERE reason='cancelled' AND published IS NULL AND recheck=''")[0].n,7);
  const next={...scope,opId:op()};
  let gaps;
  for(let page=0;!gaps||gaps.more;page++)gaps=(await api('/estimate',{...next,page})).estimate;
  assert.equal(gaps.size,7);
  assert.equal(gaps.units,14);
  assert.equal(x.db.rows('SELECT COUNT(*) AS n FROM zh_attempts')[0].n,0);
}
// 只锁定人工修改和主动清空的位置。未曾填过的词仍可补缺。
{
  const x=await aiEnv(), id=op(), env=x.env;
  const site=(path='',data)=>checked(x.admin('translations'+path,data));
  const run=(path,data={})=>checked(x.runner('translate',path,data));
  const scan=(dictionary='first')=>run('scan',{dictionary,lookup:true});
  const state=await site();
  const settings=(await site('/settings',{...state.settings,expectedVersion:state.settings.version,mode:'auto',confirm:true,opId:op()})).settings;
  const record=normalizeCommunityRecord({...fixture,id,prompt:'pear, plum, lime, peach, apple',firstPublishedAt:Date.now()+5000},'approved');
  await writeRecord(env,'community',id,null,{status:'approved',record});await rebuildCommunity(env);
  const image=async()=> (await site('/image?id='+id+'&image=0')).item;
  const ref=async()=>{const a=await image();return {...patchFor(a,a.fields[0],id),scopeVersion:settings.version}};
  const view=async()=> (await image()).fields[0];
  await scan();
  const job=(await run('claim')).job;
  await run('result',{...job,opId:op(),dictionary:'first',reason:'format',omitted:[3],
    items:[{i:0,via:'a',zh:'旧名'},{i:1,via:'d',zh:'梅'},{i:4,via:'a',zh:'苹果'}]});
  const calls=[];
  const source=createCommunitySource({storage:null,fetcher:async(url,options)=>{
    const view=new URL(url).searchParams.get('view');
    calls.push(view);
    if(view==='my-likes')return Response.json({available:true,hasActor:false,ids:[]});
    return publicList({env,request:new Request(url,options)});
  }});
  const initial=await source.load();
  calls.length=0;
  await site('/correct',{...await ref(),items:[{i:0,zh:'人工梨'},{i:4,zh:'苹果'}]});
  const updated=await source.load({checkMeta:true});
  assert.deepEqual(calls,['meta'],'同一份原文只读变化的译文');
  assert.equal(initial.entries[0].zh[0][2][0][4],'旧名');
  assert.equal(updated.entries[0].zh[0][2][0][4],'人工梨');
  assert.equal(updated.entries[0].zh[0][2][1][4],'','主动清空保留一个不显示的位置');
  assert.equal(updated.communityContentStamp,initial.communityContentStamp);
  assert.notEqual(updated.communityStamp,initial.communityStamp);
  const plan={scope:'all',opId:op(),mode:'auto',confirm:true,cap:500000};
  const estimate=(await site('/estimate',plan)).estimate;
  assert.deepEqual(estimate.items,['lime'],'锁定已改词、留空词和明确排除项，剩下的照常补');
  await site('/start',{...plan,digest:estimate.digest});await scan();
  const supplement=(await run('claim')).job;
  assert.deepEqual(supplement.units.map(u=>u.i),[2]);
  await run('result',{...supplement,opId:op(),dictionary:'first',reason:'',items:[{i:2,via:'a',zh:'青柠'}]});
  await scan();
  assert.deepEqual((await view()).parts.map(p=>p.zh),['人工梨',undefined,'青柠',undefined,'苹果']);
  const refresh=(await scan('next')).lookup;
  assert.ok(refresh);
  assert.deepEqual(refresh.units.map(u=>u.i),[2,3,4]);
  const change={...refresh,items:[{i:2,via:'m',zh:'青柠檬'},{i:3,via:'d',zh:'桃'}]};
  assert.equal((await x.runner('translate','lookup',{...change,items:[{i:0,via:'m',zh:'不可覆盖'}]})).status,400);
  await run('lookup',change);
  assert.equal((await run('claim')).job,null,'换词库不派发模型任务');
  assert.deepEqual((await view()).parts.map(p=>p.zh),['人工梨',undefined,'青柠檬','桃','苹果']);
  assert.equal((await scan('next')).lookup,undefined);
  assert.equal((await view()).dictionary,'next');
  assert.equal((await view()).rechecking,false);
  const corrected=(await view()).parts.filter(v=>v.zh).map(({i,zh})=>({i,zh:i===0?'梨子':zh}));
  await site('/correct',{...await ref(),items:corrected});
  assert.equal((await view()).parts[3].kept,'excluded','校对其它词时不能撤销由词库补回的单项拒答记录');
  await site('/retry',await ref());
  const explicit=(await run('claim')).job;
  assert.deepEqual(explicit.units.map(u=>u.i),[2,4],'即使查到新释义，已排除的编号也不提交给模型');
  assert.equal(explicit.reuseScope,null);
  await run('result',{...explicit,opId:op(),dictionary:'next',reason:'format',items:[{i:4,via:'a',zh:'红苹果'}]});
  assert.deepEqual((await view()).parts.map(p=>p.zh),['梨子',undefined,'青柠檬','桃','红苹果']);
  await site('/settings',{...settings,show:false,opId:op(),confirm:true,expectedVersion:settings.version});
  const disabled=await source.load({checkMeta:true});
  assert.equal(disabled.entries[0].zh,undefined);
  assert.deepEqual(calls,['meta','meta'],'只关展示无需重取全部稿件');
}
console.log('Community translation: billing, recovery, auto display, frozen 1005-work scan, missing-only retry: PASS');

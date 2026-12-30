import { t as uiText } from './ui-language.js';
import { renderHighlightedText } from './search.js';
import { renderTagZhPrompt } from './tag-zh.js';

// 只取当前图片，原文不进 URL。站点给的是 Unicode 码点范围，切换 SD 预览时不复用原文坐标。
export async function fieldKey(zone,slot,text,version='zh-2') {
  if(version!=='zh-1'&&version!=='zh-2')return null;
  const value=new TextEncoder().encode(JSON.stringify([version,zone,slot,text]));
  const bytes=await crypto.subtle.digest('SHA-256',value);
  return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
}

function parseField(text,parts) {
  if(!Array.isArray(parts) || !parts.length)return null;
  const chars=Array.from(text);
  const extra={m:new Map(),d:new Map(),a:new Map()};
  let end=0, cursor=0;
  const groups=[];
  for(const part of parts){
    const {start,end:to,type,via,zh,key}=part;
    if(!Number.isInteger(start)||start<end || !Number.isInteger(to)||to<=start || to>chars.length ||
       !['m','a','d'].includes(via)||typeof zh!=='string'||!zh.trim())return null;
    end=to;
    if(type==='tags'&&typeof key==='string')extra[via].set(key,zh);
    else if(type==='sentence'){
      if(start>cursor)groups.push({text:chars.slice(cursor,start).join('')});
      groups.push({text:chars.slice(start,to).join(''),via,zh});
      cursor=to;
    } else return null;
  }
  if(cursor<chars.length)groups.push({text:chars.slice(cursor).join('')});
  return {text,extra,groups};
}

function draw(pre,source,field,shards,terms) {
  if(!field || field.text!==source || pre.classList.contains('sd-previewing'))return false;
  const fragment=document.createDocumentFragment();
  const tables=[field.extra,...(shards||[])];
  for(const group of field.groups) {
    if(!group.zh) {
      const span=document.createElement('span');
      if(!renderTagZhPrompt(span,group.text,{shards:tables,terms}))renderHighlightedText(span,group.text,terms);
      fragment.append(span);
      continue;
    }
    const pair=document.createElement('span');
    pair.className='zh-sentence';
    const original=document.createElement('span');
    original.className='tag-zh-en';
    renderHighlightedText(original,group.text,terms);
    const translation=document.createElement('span');
    translation.className='tag-zh-zh zh-line';
    translation.lang='zh-CN';
    const label=document.createElement('span');
    label.className='zh-by';
    label.textContent=group.via==='m'?uiText('人工校对'):uiText('AI 机翻');
    translation.append(label,document.createTextNode(group.zh));
    pair.append(original,translation);
    fragment.append(pair);
  }
  pre.replaceChildren(fragment);
  return true;
}

export async function readCommunityZh({id,index,signal,blocks,current,ready}) {
  const url=new URL('api/community-zh',document.baseURI);
  url.searchParams.set('id',id);
  url.searchParams.set('image',String(index));
  for(const delay of [0,4500,14000]) {
    if(delay)await new Promise(resolve=>{
      const timer=setTimeout(resolve,delay);
      signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
    });
    if(signal.aborted || !current())return;
    if(document.hidden)await new Promise(resolve=>{
      function resume(){
        if(document.hidden && !signal.aborted)return;
        document.removeEventListener('visibilitychange',resume);
        signal.removeEventListener('abort',resume);
        resolve();
      }
      signal.addEventListener('abort',resume,{once:true});
      document.addEventListener('visibilitychange',resume);
    });
    if(signal.aborted || !current())return;
    const controller=new AbortController();
    const abort=()=>controller.abort();
    signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,10000);
    let data;
    try {
      const res=await fetch(url,{cache:'no-store',credentials:'omit',signal:controller.signal});
      if(!res.ok)return;
      data=await res.json();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
    }
    if(signal.aborted || !current())return;
    const fields=new WeakMap();
    let loaded=false;
    if(data?.ok && data.image===index && Array.isArray(data.fields)) {
      await Promise.all(data.fields.map(async item=>{
        const block=blocks.get(item.slot);
        if(!block || !item.source || await fieldKey(data.zone,item.slot,block.text,item.segment??'zh-1')!==item.source)return;
        const field=parseField(block.text,item.parts);
        if(field){fields.set(block.pre,field);loaded=true;}
      }));
    }
    if(signal.aborted || !current())return;
    ready(loaded ? (pre,text,shards,terms)=>draw(pre,text,fields.get(pre),shards,terms) : null);
    if(!data?.pending)return;
  }
}

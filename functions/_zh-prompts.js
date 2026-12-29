// 把已公开的单图原文变成可校对范围，坐标以 Unicode 码点计。不能依赖模型返回原文或偏移。
import { stripNaiDefaultTags } from '../site/assets/app/nai-default-tags.js';
import { tagZhKey, bareTag } from '../site/assets/app/tag-zh-core.js';
import { aiDigest } from './_ai-models.js';
import { ensure } from './_ai-config.js';

export const SEGMENT_VERSION = 'zh-1';
export function imageFields(entry, index) {
  const image=entry.images?.[index];
  if (!image) return [];
  const out=[];
  function add(slot,text) {
    if (typeof text==='string' && text.trim()) out.push({slot,text,image:index});
  }
  add('positive',stripNaiDefaultTags(image.rawTag ?? entry.prompt ?? ''));
  add('negative',image.negative ?? entry.negative);
  for (const [i,c] of (image.characterPrompts ?? entry.characterPrompts ?? []).entries()) {
    add('character-positive-'+i,c.prompt);
    add('character-negative-'+i,c.negative);
  }
  return out;
}
export const sourceKey=(zone,field)=>aiDigest([SEGMENT_VERSION,zone,field.slot,field.text]);
export async function workFields(entry,zone,index=null) {
  const all=index==null?entry.images.flatMap((_,i)=>imageFields(entry,i)):imageFields(entry,index);
  const unique=new Map();
  for(const f of all) {
    const key=f.slot+'\\0'+f.text;
    if(!unique.has(key))unique.set(key,f);
  }
  return Promise.all([...unique.values()].map(async f=>({...f,source:await sourceKey(zone,f)})));
}

const NEEDS=/[a-z가-힣ぁ-ヿ]/i;
const ARTIST=/\b(?:artists?|by artist)\s*:/i;
const SUBJECT=/^(?:the|she|he|they|it|her|his|their|its|there|while|when|as|a|an|in the|on the|behind the|above the|under the|across the|beneath the)\s/i;
const CLAUSE=/^(?:he|she|they|it|there|when|while|as|and|but|so|which|who|whose|that|if|because|although)\s/i;
const CONTINUATION=/^(?:and|or|with|while|which|where|but|as|so|then|her|his|their|whose|who|wearing|holding)\s/i;
const VERB=/\b(?:is|are|was|were|has|have|does|do|can|will|seems?|stands?|sits?|looks?|holds?|opens?|walks?|wears?|appears?|lies|leans?|floats?|falls?|reflects?|glows?|casts?|smiles?|waves?)\b/i;
const ASIAN=/[가-힣ぁ-ヿ]/;
const END=/[。！？!?]$|[a-z가-힣ぁ-ヿ]\.$/i;
const PREFIX=/^\s*(?:-?\d+(?:\.\d+)?::|[{\[(])*/;
const MARKUP=/^(?:style|year|copyright|character|series|text|rating|quality)\s*:|^<\/?[^>]+>$/i;

function prose(text) {
  const x=text.replace(PREFIX,'').trim();
  if(!NEEDS.test(x)||ARTIST.test(x)||MARKUP.test(x))return false;
  if(ASIAN.test(x))return END.test(x)||Array.from(x).length>=13;
  const count=x.match(/[a-z]+(?:[-'][a-z]+)*/ig)?.length || 0;
  return count>=9 || count>=5 && SUBJECT.test(x) || count>=3 && VERB.test(x) ||
    count>=2 && (END.test(x)||CLAUSE.test(x));
}

const quotes={'"':'"','“':'”','「':'」','『':'』','‘':'’'};
function ranges(chars) {
  const parts=[];
  let first=0, quote='',depth=0;
  const push=(end,sep)=>{
    let start=first;
    while(start<end&&/\s/.test(chars[start]))start++;
    while(end>start&&/\s/.test(chars[end-1]))end--;
    if(end>start)parts.push({start,end,value:chars.slice(start,end).join(''),sep});
  };
  for(let i=0;i<chars.length;i++){
    const ch=chars[i];
    if(ch==='\\'){i++;continue;}
    if(ch==='\n'||ch==='\r'){
      push(i,'line');first=i+1;quote='';depth=0;continue;
    }
    if(quote){if(ch===quote)quote='';continue;}
    if(quotes[ch]){quote=quotes[ch];continue;}
    // 保留括号里的自然语言插语和附加说明。纯 tag 的加权括号仍按现有查词规则处理。
    if(ch==='('&&(depth||prose(chars.slice(first,Math.min(i,first+192)).join('')))){depth++;continue;}
    if(depth&&ch===')'){depth--;continue;}
    if(depth)continue;
    if(ch===','||ch==='，'){push(i,'comma');first=i+1;continue;}
    const period=ch==='.' && (!chars[i+1]||/\s|[,，]/.test(chars[i+1]))
      && !/\b(?:Mr|Mrs|Ms|Dr|St|e\.g|i\.e|etc|[A-Z])\.$/.test(chars.slice(Math.max(first,i-4),i+1).join(''));
    if(period||'。？！!?'.includes(ch)){
      while(i+1<chars.length && '。？！!?'.includes(chars[i+1]))i++;
      push(i+1,'end');first=i+1;
    }
  }
  push(chars.length,'line');
  return parts;
}

export function segmentPrompt(source) {
  const chars=Array.from(source), parts=ranges(chars);
  const units=[];
  for(let i=0;i<parts.length;i++){
    const p=parts[i];
    if(!NEEDS.test(p.value)||ARTIST.test(p.value))continue;
    let end=p.end;
    if(prose(p.value)) {
      // 描述里的逗号从属于句子。后面若确认为短标签，保留它的独立查词机会。
      while(['line','comma'].includes(parts[i].sep) && parts[i+1]){
        const next=parts[i+1];
        if(ARTIST.test(next.value)||MARKUP.test(next.value)||!NEEDS.test(next.value))break;
        const newline=parts[i].sep==='line';
        const gap=chars.slice(end,next.start).join('');
        if(newline && (END.test(parts[i].value) || /\n\s*\n/.test(gap) || !/^[a-z]/.test(next.value)))break;
        const continued=prose(next.value) || CONTINUATION.test(next.value);
        if(!continued)break;
        end=next.end;i++;
      }
      const chunk=chars.slice(p.start,end).join('');
      if(!ARTIST.test(chunk))units.push({type:'sentence',start:p.start,end});
    } else {
      const key=tagZhKey(p.value);
      if(key && !MARKUP.test(bareTag(p.value)))units.push({type:'tags',start:p.start,end,key});
    }
  }
  return units.map((u,i)=>({...u,i}));
}

// 结果只携带编号、来源与译文。范围重新由同版本代码计算，拒收额外字段、错号和空文。
export function checkTranslations(units, input, manual=false) {
  ensure(Array.isArray(input)&&input.length<=units.length,'译文条数不匹配');
  const seen=new Set();
  const out=input.map(item=>{
    const index=item?.i;
    ensure(Number.isInteger(index)&&index>=0&&index<units.length&&!seen.has(index),'译文编号不匹配');
    seen.add(index);
    ensure(Object.keys(item).every(k=>['i','zh','via'].includes(k)),'译文含额外字段');
    const u=units[index];
    const zh=typeof item.zh==='string'?item.zh.trim():'';
    ensure(zh && zh.length<=Math.min(12000,Math.max(160,(u.end-u.start)*3)) &&
      !/[\x00-\x1f\x7f]/.test(zh) && /[\p{Script=Han}]/u.test(zh),'请检查中文译文和长度');
    ensure(manual || ['m','a','d'].includes(item.via),'译名来源不正确');
    return {i:index,zh,via:manual?'m':item.via};
  });
  ensure(JSON.stringify(out).length<=100000,'单栏翻译过长');
  return out.sort((a,b)=>a.i-b.i);
}

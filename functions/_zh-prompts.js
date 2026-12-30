// 把已公开的单图原文变成可校对范围，坐标以 Unicode 码点计。不能依赖模型返回原文或偏移。
import { stripNaiDefaultTags } from '../site/assets/app/nai-default-tags.js';
import { tagZhKey, bareTag, NEEDS_ZH } from '../site/assets/app/tag-zh-core.js';
import { aiDigest } from './_ai-models.js';
import { ensure } from './_ai-config.js';

export const SEGMENT_VERSION = 'zh-3';
export const PREVIOUS_SEGMENT = 'zh-2';
export const LEGACY_SEGMENT = 'zh-1';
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
export const sourceKey=(zone,field,version=SEGMENT_VERSION)=>aiDigest([version,zone,field.slot,field.text]);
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

function legacySegments(source) {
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

// 先识别句子和明显的标签边界，再决定逗号是否切开。旧候选仍按原版编号解释。
const INTRO=/^(?:a|an|the|he|she|they|her|his|their|its|it|there|this|these|that|those|every|each|no|only|in|on|at|behind|outside|beyond|across|above|below|beneath|inside|from|between|among|through|near|under|over|along|while|when|as|slightly)\s/i;
const NEW_SUBJECT=/^(?:The|She|He|They|It|This|There|A|An|Her|His|Their|Every|Each)\s/;
const GRAMMAR=/^(?:-?\d+(?:\.\d+)?::|[-+]?[\d.]+\s*$|\d+(?:girls?|boys?|others?)\b|BREAK\b)|::|[{}[\]<>_]|(?:https?:\/\/|@)/i;
const BRIDGE=/^(?:and|or|with|while|which|where|but|as|so|then|giving|leaving|keeping|making|showing|revealing|facing|catching|not\s+[a-z]+ing|wearing|holding)\b/i;
const CONJUNCTION=/\b(?:and|or)\b/i;
const ARTICLE=/^(?:a|an)\s+\S+$/i;

function describe(part, current) {
  const text=part.value;
  // 作品限定名中的 waves、smile 等是名称成分，不能据此把它和相邻词并成一句话。
  const bare=bareTag(text);
  const qualified=current && !INTRO.test(bare) && /^[^(),\s]+(?:\s+[^(),\s]+){0,3}\s+\([^(),]+\)$/u.test(bare);
  const fixed=qualified||!NEEDS.test(text)||ARTIST.test(text)||MARKUP.test(bare)||GRAMMAR.test(text);
  const words=text.match(/[a-z]+(?:[-'][a-z]+)*/ig)?.length||0;
  const capital=/^(?:[A-Z][a-z]|A\s)/.test(text);
  const opener=!fixed && (capital && (words>=3 || INTRO.test(text)) ||
    words>=4 && (INTRO.test(text)||VERB.test(text)) || ASIAN.test(text)&&prose(text));
  return {...part,qualified,fixed,words,capital,opener,prose:!fixed && (prose(text) || (words>=4 && NEW_SUBJECT.test(text)))};
}

// 不跨段落、模板指令或独立新句。保留真实换行位置，英文换行续写可以连读。
function runEnd(chars,parts,first) {
  let end=first;
  while(end+1<parts.length){
    const a=parts[end],b=parts[end+1];
    if(a.fixed || b.fixed || a.sep==='end')break;
    const gap=chars.slice(a.end,b.start).join('');
    if((a.sep==='line' || /[\r\n]/.test(gap)) && (!/^[a-z]/.test(b.value) || /\n\s*\n/.test(gap)))break;
    if(b.opener && NEW_SUBJECT.test(b.value))break;
    end++;
  }
  return end;
}

// 枚举的中间项即使只有一个词，仍属于原来的谓语。只向前查看有限个分句。
function listEnd(parts,i,last){
  for(let j=i+1;j<=Math.min(last,i+7);j++){
    const x=parts[j];
    if(x.words>0&&CONJUNCTION.test(x.value) &&
       (j===last && x.sep==='end' || j<last && /^(?:giving|leaving|keeping|making|creating|showing|casting|forming|reflecting|which|that|all)\b/i.test(parts[j+1].value)))return j;
    if(x.words>6 || x.sep!=='comma')break;
  }
  return i;
}

export function segmentPrompt(source,version=SEGMENT_VERSION) {
  if(version===LEGACY_SEGMENT)return legacySegments(source);
  const current=version===SEGMENT_VERSION;
  ensure(current || version===PREVIOUS_SEGMENT,'不支持的分段版本');
  const needs=current?NEEDS_ZH:NEEDS;
  const chars=Array.from(source),parts=ranges(chars).map(p=>describe(p,current)),out=[];
  function emit(i,j,asText) {
    const u=parts[i],start=u.start,end=parts[j].end;
    if(!needs.test(u.value)||ARTIST.test(u.value)||MARKUP.test(bareTag(u.value)))return;
    if(asText)out.push({type:'sentence',start,end});
    else{
      const key=tagZhKey(u.value);
      if(key)out.push({type:'tags',start,end,key});
    }
  }
  for(let first=0;first<parts.length;){
    const last=runEnd(chars,parts,first);
    const tail=parts[last];
    let whole=-1;
    // 不把长串逗号式提示合成一条数百字的译文。尾部的并列项仍由下方局部规则保护。
    const compact=last-first<=7 && tail.end-parts[first].start<=680;
    for(let j=first;compact&&j<last;j++){
      const x=parts[j];
      if(x.fixed)continue;
      if(x.capital && x.words>=2 && /^(?:and|or)\s/i.test(tail.value) && tail.words>=4 && tail.sep==='end'){
        whole=j;break;
      }
      if(!x.opener)continue;
      const rest=parts.slice(j+1,last+1);
      if(!ARTICLE.test(x.value) && rest.length>=2 &&
        rest.every(p=>p.words<=3 && !p.opener && !BRIDGE.test(p.value) && !CONJUNCTION.test(p.value)))continue;
      // 有句末标点或首段明确为长句时，保留插语、并列名词和短修饰词。
      if(tail.sep==='end' && (x.capital || x.words>=4&&VERB.test(x.value)) ||
        x.capital && x.words>=9 && INTRO.test(x.value) && rest.some(p=>BRIDGE.test(p.value))){
        whole=j;
        break;
      }
    }
    for(let i=first;i<=last;i++){
      const u=parts[i];
      if(i===whole){emit(i,last,true);break;}
      const limit=whole<0?last:whole-1;
      if(ARTICLE.test(u.value) && limit-i>0 && limit-i<=3 && parts[limit].sep==='end'){
        let noun=i+1;
        while(noun<limit && parts[noun].words===1)noun++;
        emit(i,noun,true);i=noun;continue;
      }
      // 原始权重照常显示，不把语法或画师串合并到相邻自然语言中。
      const sentence=u.prose || (u.fixed && !u.qualified && !ARTIST.test(u.value) && prose(u.value));
      if(!sentence){emit(i,i,false);continue;}
      let end=i;
      while(end<limit){
        const next=parts[end+1];
        if(ARTICLE.test(next.value) && limit-end<=4 && parts[limit].sep==='end')break;
        const through=listEnd(parts,end,limit);
        if(through>end){end=through;continue;}
        if(/^not\s+[a-z]+ing\b/i.test(parts[end].value) && INTRO.test(next.value))break;
        if(!next.prose && !CONTINUATION.test(next.value) && !BRIDGE.test(next.value))break;
        end++;
      }
      emit(i,end,true);
      i=end;
    }
    first=last+1;
  }
  return out.map((u,i)=>({...u,i}));
}

export function heldPositions(job) {
  return new Set([...JSON.parse(job?.pinned||'[]'),...JSON.parse(job?.omitted||'[]')]);
}

// 结果只携带编号、来源与译文。范围重新由同版本代码计算，拒收额外字段、错号和空文。
export function checkTranslations(units, input, manual=false, previous=null) {
  ensure(Array.isArray(input)&&input.length<=units.length,'译文条数不匹配');
  const seen=new Set();
  const out=input.map(item=>{
    const index=item?.i;
    ensure(Number.isInteger(index)&&index>=0&&index<units.length&&!seen.has(index),'译文编号不匹配');
    seen.add(index);
    ensure(Object.keys(item).every(k=>['i','zh','via'].includes(k)),'译文含额外字段');
    const u=units[index];
    const zh=typeof item.zh==='string'?item.zh.trim():'';
    // 主站社区词库保留部分专名与字面符号。模型结果和手工新填项仍要求中文。
    const literal=zh.length<=160 && (manual ? previous?.get(index)?.via==='d' && previous.get(index).zh===zh : item.via==='d');
    ensure(zh && zh.length<=Math.min(12000,Math.max(160,(u.end-u.start)*3)) &&
      !/[\x00-\x1f\x7f]/.test(zh) && (literal || /[\p{Script=Han}]/u.test(zh)),'请检查中文译文和长度');
    ensure(manual || ['m','a','d'].includes(item.via),'译名来源不正确');
    return {i:index,zh,via:manual?'m':item.via};
  });
  ensure(JSON.stringify(out).length<=100000,'单栏翻译过长');
  return out.sort((a,b)=>a.i-b.i);
}

import{At as e,B as t,H as n,I as r,It as i,J as a,K as o,L as s,Mt as c,Nt as l,P as u,R as d,Rt as f,U as p,V as m,W as h,Y as g,_t as _,ct as v,dt as y,et as b,f as ee,ft as x,gt as S,h as C,it as w,l as T,lt as E,m as te,nt as ne,ot as re,p as ie,pt as D,q as ae,rt as oe,st as O,tt as se,ut as ce,z as le}from"./main-b4a82067.js";import{_ as ue,d as k,f as de,g as fe,h as A,l as j,m as M,o as N,p as pe,u as me,v as he,y as ge}from"./owner-records-c031b37a.js";const _e=`fadian-favs-cloud`,ve=`

---

`,P=2e4,ye=new TextEncoder,be=1e3,xe=2**53-1,Se=Object.freeze({push:`/api/sync/push`,pull:`/api/sync/pull`,snapshots:`/api/sync/snapshots`}),Ce=Object.freeze({NETWORK:`收藏没同步：网络连接失败，联网后会再同步`,QUOTA:`收藏没同步：浏览器存储已满。在「浏览记录」里清空最近浏览，或在中转站清空「成品记录」后重试`,SIGNED_OUT:`登录已失效，重新登录后继续同步`,ACCOUNT_CHANGED:`登录账号已切换，请重新打开账号面板`,LONG_NOTE:`超长备注只保存在本机，其他收藏改动可以继续同步`,LIMIT:`云端收藏已满，超出的收藏只存在本机`,LIBRARY:`收藏没同步：收藏数据没能写入，刷新页面后重试`,SERVER:`收藏没同步：同步服务暂时出错，过一会儿重试`});var F=class extends Error{constructor(e,t=Ce[e]||Ce.SERVER,n=0){super(t),this.name=`FavoritesSyncError`,this.code=e,this.status=n}};function I(e){let t=String(e||``),n=0x811c9dc5;for(let e=0;e<t.length;e+=1)n^=t.charCodeAt(e),n=Math.imul(n,16777619)>>>0;return t.length+`:`+n.toString(36)}const L=(e,t)=>e+`
`+t,we=e=>{let t=e.indexOf(`
`);return[e.slice(0,t),e.slice(t+1)]};function Te(e){return{format:`novelai-tag-favorites-cloud`,version:1,userId:e,generation:0,cursor:0,presetsSeeded:0,items:{},folders:{},members:{}}}function Ee(e){try{let t=JSON.parse(e?.getItem(`fadian-favs-cloud`)||`null`);if(!t||t.format!==`novelai-tag-favorites-cloud`||t.version!==1||typeof t.userId!=`string`)return null;for(let e of[`items`,`folders`,`members`])if(!t[e]||typeof t[e]!=`object`)return null;return t}catch{return null}}function De(e,t){try{e.setItem(_e,JSON.stringify(t))}catch(e){throw new F(/quota/i.test(String(e?.name))?`QUOTA`:`LIBRARY`)}}function Oe(e,t){for(let n of Object.keys(e.members))t(n,e.members[n])&&delete e.members[n]}function ke(e){return Object.entries(e.folders).sort(([e,t],[n,r])=>t.o-r.o||(e<n?-1:+(e>n))).map(([e])=>e)}function Ae(e){return{items:new Map(e.items.map(e=>[e.key,e])),folders:new Map(e.folders.map(e=>[e.id,e])),pairs:new Set(e.memberships.map(e=>L(e.itemKey,e.folderId)))}}function je(e){return[...e.folders].sort((e,t)=>e.order-t.order)}function Me(e,t){return e?!t||t===e||(ve+e+ve).includes(ve+t+ve)?e:e+ve+t:t}function Ne(e,t){e.note=t,delete e.noteParts}function Pe(e,t,n){let r=new Set(t.filter(e=>e.id!==n).map(e=>e.name));if(!r.has(e))return e;for(let t=2;;t+=1){let n=` `+t,i=[...e].slice(0,20-n.length).join(``).trimEnd()+n;if(!r.has(i))return i}}function Fe(e,t,n){let r=e.memberships.length;return e.memberships=e.memberships.filter(e=>{let r=n(e);return r&&t.pairs.delete(L(e.itemKey,e.folderId)),!r}),e.memberships.length!==r}function Ie(e,t,n,r){let i=n.id;t.folders.delete(i),n.id=r,t.folders.set(r,n);let a=/* @__PURE__ */ new Set;e.memberships=e.memberships.filter(e=>{e.folderId===i&&(e.folderId=r);let t=L(e.itemKey,e.folderId);return!a.has(t)&&(a.add(t),!0)}),t.pairs=new Set(a)}function Le(e){return[...(e.items||[]).map(e=>({kind:`item`,...e})),...(e.folders||[]).map(e=>({kind:`folder`,...e})),...(e.memberships||[]).map(e=>({kind:`member`,...e}))].sort((e,t)=>e.seq-t.seq)}function Re(e,t,n){let r=Ae(e),i=ke(t),a=t.deferred||{},o=!1;function s(n,i){let a=t.items[n.key],s=t.folders[n.folderId];return!a||!s?!1:(n.seq<=Math.max(a.clearedSeq||0,s.clearedSeq||0)||(!r.pairs.has(i)&&!Object.hasOwn(t.members,i)&&r.items.has(n.key)&&r.folders.has(n.folderId)&&(e.memberships.push({itemKey:n.key,folderId:n.folderId,addedAt:n.addedAt||(/* @__PURE__ */ new Date()).toISOString()}),r.pairs.add(i),o=!0),t.members[i]=n.seq),!0)}let c=(n,i)=>{for(let a of Object.keys(t.members))if(!(!n(a)||t.members[a]>i)&&(delete t.members[a],r.pairs.has(a))){let[t,n]=we(a);Fe(e,r,e=>e.itemKey===t&&e.folderId===n)&&(o=!0)}};for(let i of Le(n))if(i.kind===`item`){let n=t.items[i.key],a=r.items.get(i.key);if(i.deleted)n&&a&&(e.items=e.items.filter(e=>e.key!==i.key),r.items.delete(i.key),Fe(e,r,e=>e.itemKey===i.key),o=!0),delete t.items[i.key],Oe(t,e=>e.startsWith(i.key+`
`));else{if(!a){if(!n){let t={key:i.key,addedAt:i.addedAt||null,note:i.note||``};e.items.push(t),r.items.set(i.key,t),o=!0}}else if(n){if(I(a.note)===n.h)a.note!==i.note&&(Ne(a,i.note||``),o=!0);else if(I(i.note)!==n.h){let e=Me(i.note||``,a.note||``);e!==a.note&&(Ne(a,e),o=!0)}}else if(a.note!==i.note){let e=Me(i.note||``,a.note||``);e!==a.note&&(Ne(a,e),o=!0)}t.items[i.key]={h:I(i.note),r:i.noteRev,a:i.addedAt||null,clearedSeq:i.clearedSeq},c(e=>e.startsWith(i.key+`
`),i.clearedSeq)}}else if(i.kind===`folder`){let n=t.folders[i.id],a=r.folders.get(i.id);if(i.deleted)n&&a&&(e.folders=e.folders.filter(e=>e.id!==i.id),r.folders.delete(i.id),Fe(e,r,e=>e.folderId===i.id),o=!0),delete t.folders[i.id],Oe(t,e=>e.endsWith(`
`+i.id));else{let s=e.folders.find(e=>e.name===i.name&&e.id!==i.id);if(!a&&!n)s&&!t.folders[s.id]?Ie(e,r,s,i.id):(s&&(s.name=Pe(s.name,e.folders.filter(e=>e!==s).concat({id:``,name:i.name}),s.id)),a={id:i.id,name:i.name,coverItemId:``,order:e.folders.length,createdAt:i.createdAt||(/* @__PURE__ */ new Date()).toISOString()},e.folders.push(a),r.folders.set(i.id,a)),o=!0;else if(a&&(!n||a.name===n.n)&&a.name!==i.name){if(s&&!t.folders[s.id]){e.memberships.forEach(e=>{e.folderId===s.id&&(e.folderId=i.id)}),e.folders=e.folders.filter(e=>e!==s),r.folders.delete(s.id);let t=/* @__PURE__ */ new Set;e.memberships=e.memberships.filter(e=>{let n=L(e.itemKey,e.folderId);return!t.has(n)&&(t.add(n),!0)}),r.pairs=t}else s&&(s.name=Pe(s.name,e.folders.filter(e=>e!==s).concat({id:``,name:i.name}),s.id));a.name=i.name,o=!0}t.folders[i.id]={n:i.name,o:i.order,c:i.createdAt||null,clearedSeq:i.clearedSeq},c(e=>e.endsWith(`
`+i.id),i.clearedSeq)}}else{let n=L(i.key,i.folderId),c=Object.hasOwn(t.members,n);delete a[n],i.deleted?(c&&r.pairs.has(n)&&Fe(e,r,e=>e.itemKey===i.key&&e.folderId===i.folderId)&&(o=!0),delete t.members[n]):s(i,n)||(a[n]=i)}for(let[e,t]of Object.entries(a))(s(t,e)||!n.more)&&delete a[e];return Object.keys(a).length?t.deferred=a:delete t.deferred,Number(n.presetsSeeded)>(Number(e.presetsSeeded)||0)&&(e.presetsSeeded=Number(n.presetsSeeded),o=!0),t.presetsSeeded=Math.max(Number(t.presetsSeeded)||0,Number(n.presetsSeeded)||0),ze(e,i,ke(t))&&(o=!0),t.cursor=n.cursor,t.generation=n.generation,o}function ze(e,t,n){let r=je(e),i=new Set(n),a=new Set(t),o=r.filter(e=>a.has(e.id)&&i.has(e.id)).map(e=>e.id),s=t.filter(e=>o.includes(e));if(o.join(`
`)!==s.join(`
`))return!1;let c=new Map(n.map((e,t)=>[e,t])),l=[...r.filter(e=>i.has(e.id)).sort((e,t)=>c.get(e.id)-c.get(t.id)),...r.filter(e=>!i.has(e.id))],u=!1;return l.forEach((e,t)=>{e.order!==t&&(e.order=t,u=!0)}),u||l.some((e,t)=>r[t]!==e)}function Be(){return[...globalThis.crypto.getRandomValues(/* @__PURE__ */ new Uint8Array(12))].map(e=>e.toString(16).padStart(2,`0`)).join(``)}function Ve(e,t,n={items:/* @__PURE__ */ new Set,folders:/* @__PURE__ */ new Set}){let r=Ae(e),i=je(e),a=/* @__PURE__ */ new Map,o=ke(t),s=i.filter(e=>t.folders[e.id]).map(e=>e.id),c=o.filter(e=>r.folders.has(e)),l=s.join(`
`)!==c.join(`
`),u=Math.max(-1,...Object.values(t.folders).map(e=>e.o))+1;i.forEach((e,r)=>{let i=t.folders[e.id];n.folders.has(e.id)||(i?(l||i.n!==e.name)&&a.set(e.id,{type:`folder.put`,id:e.id,name:e.name,order:l?r:i.o,createdAt:e.createdAt||i.c||null}):a.set(e.id,{type:`folder.put`,id:e.id,name:e.name,order:u++,createdAt:e.createdAt||null}))});let d=[...a.values()],f=/* @__PURE__ */ new Set,p=/* @__PURE__ */ new Set;for(let r of e.items){let e=t.items[r.key],i=r.note||``;e?i.length<=P&&e.r>=0&&I(i)!==e.h&&d.push({type:`note.set`,key:r.key,text:i,baseRev:e.r}):n.items.has(r.key)||d.push({type:`item.put`,key:r.key,addedAt:r.addedAt||null,note:i.length>P?``:i})}for(let r of e.memberships){let e=L(r.itemKey,r.folderId);Object.prototype.hasOwnProperty.call(t.members,e)||n.items.has(r.itemKey)||n.folders.has(r.folderId)||d.push({type:`member.put`,key:r.itemKey,folderId:r.folderId,addedAt:r.addedAt||null})}for(let e of Object.keys(t.items))r.items.has(e)||f.add(e);for(let e of Object.keys(t.folders))r.folders.has(e)||p.add(e);for(let e of Object.keys(t.members)){if(r.pairs.has(e))continue;let[t,n]=we(e);!f.has(t)&&!p.has(n)&&d.push({type:`member.del`,key:t,folderId:n})}for(let e of f)d.push({type:`item.del`,key:e});for(let e of p)d.push({type:`folder.del`,id:e});return(Number(e.presetsSeeded)||0)>(Number(t.presetsSeeded)||0)&&d.push({type:`presets.set`,version:Number(e.presetsSeeded)}),d.map(e=>({opId:Be(),...e}))}function*He(e,t){let n=ye.encode(JSON.stringify({generation:t,ops:[]})).length,r=[],i=n;for(let t of e){let e=ye.encode(JSON.stringify(t)).length;(r.length===200||i+e+ +!!r.length>1048576)&&(yield r,r=[],i=n),i+=e+ +!!r.length,r.push(t)}r.length&&(yield r)}const Ue=e=>Number.isSafeInteger(e?.noteRev)?e.noteRev:-1;function We(e,t,n,r){let i={folders:/* @__PURE__ */ new Set,pairs:/* @__PURE__ */ new Set,notes:/* @__PURE__ */ new Map};return t.forEach((t,a)=>{let o=n[a],s=o?.status,c=s===`applied`||s===`merged`||s===`renamed`;if(t.type===`item.put`){if(c){let n=typeof o.note==`string`?o.note:t.note;e.items[t.key]={h:I(n),r:Ue(o),a:t.addedAt},n!==t.note&&i.notes.set(t.key,{from:t.note,to:Me(n,t.note)})}else s===`limit`&&r.items.add(t.key)}else if(t.type===`note.set`){if(c&&e.items[t.key]){let n=s===`merged`&&typeof o.note==`string`?o.note:t.text;e.items[t.key]={...e.items[t.key],h:I(n),r:Ue(o)},n!==t.text&&i.notes.set(t.key,{from:t.text,to:n})}else s===`ignored`?delete e.items[t.key]:s===`limit`&&r.items.add(t.key)}else if(t.type===`item.del`)delete e.items[t.key],Oe(e,e=>e.startsWith(t.key+`
`));else if(t.type===`folder.put`)c?e.folders[t.id]={n:t.name,o:t.order,c:t.createdAt}:s===`limit`?r.folders.add(t.id):s===`ignored`&&(delete e.folders[t.id],i.folders.add(t.id));else if(t.type===`folder.del`)delete e.folders[t.id],Oe(e,e=>e.endsWith(`
`+t.id));else if(t.type===`member.put`){let n=L(t.key,t.folderId);c?e.members[n]=xe:(delete e.members[n],s===`ignored`&&i.pairs.add(n))}else t.type===`member.del`?delete e.members[L(t.key,t.folderId)]:t.type===`presets.set`&&c&&(e.presetsSeeded=Math.max(Number(e.presetsSeeded)||0,t.version))}),i}function Ge(e){return typeof structuredClone==`function`?structuredClone(e):JSON.parse(JSON.stringify(e))}function Ke({store:e=null,fetch:t=(...e)=>globalThis.fetch(...e),getStorage:n=()=>globalThis.localStorage,getLocks:r=()=>globalThis.navigator?.locks,eventTarget:i=globalThis.document,debounceMs:a=3e3,resyncMinMs:o=3e4}={}){let s=e?Promise.resolve(e):null,c=``,l=null,u=!1,d=null,f=null,p=!1,m=new AbortController,h={items:/* @__PURE__ */ new Set,folders:/* @__PURE__ */ new Set},g=/* @__PURE__ */ new Set,_={state:`idle`,userId:``,pending:0,lastSyncedAt:0,error:null,rejected:0,progress:null},v=()=>s||=import(`./main-b4a82067.js`).then(e=>e.F);function y(e){Object.assign(_,e,{rejected:h.items.size+h.folders.size});let t=b();for(let e of g)try{e(t)}catch(e){console.warn(`[favorites-sync] 订阅者出错`,e)}}function b(){return{..._,error:_.error?{..._.error}:null,progress:_.progress?{..._.progress}:null}}function ee(e){return typeof e==`function`?(g.add(e),()=>g.delete(e)):()=>{}}function x(e=c){if(!e||typeof e!=`string`)throw new F(`SIGNED_OUT`);return{id:e,signal:m.signal,hadHint:A(n())?.id===e}}function S(e){if(e.signal.aborted)throw new F(`CANCELLED`);let t=A(n())?.id;if((t||e.hadHint)&&t!==e.id)throw new F(`ACCOUNT_CHANGED`)}async function C(e,n,r,i=`POST`){S(e);let a;try{a=await t(n,{method:i,cache:`no-store`,credentials:`same-origin`,signal:e.signal,headers:{"x-expected-user-id":e.id,...i===`POST`?{"content-type":`application/json`}:{}},body:i===`POST`?JSON.stringify(r):void 0})}catch{throw S(e),new F(`NETWORK`)}let o=null;try{o=await a.json()}catch{}if(S(e),a.ok&&o?.ok){if(o.userId!==e.id)throw new F(`ACCOUNT_CHANGED`);return o}if(a.status===409&&(o?.code===`RESYNC`||o?.code===`RETRY`))return{conflict:o.code};throw a.status===401?new F(`SIGNED_OUT`,Ce.SIGNED_OUT,401):new F(typeof o?.code==`string`?o.code:`SERVER`,o?.error||Ce.SERVER,a.status)}let w=0;async function T(e,t){let{commitLibrary:n}=await v();S(e),w+=1;let r;try{r=await n(n=>{S(e),t(n)},{changed:`all`,silent:!0})}finally{--w}if(S(e),!r.ok)throw new F(r.reason===`quota`?`QUOTA`:`LIBRARY`)}async function E(){let{librarySnapshot:e}=await v();return e()}async function te(e,t,n){let r=JSON.parse(JSON.stringify(t));if(!Re(Ge(await E()),r,n))return r;let i=null;return await T(e,e=>{i=JSON.parse(JSON.stringify(t)),Re(e,i,n)}),i}async function ne(e,t){let r=t;for(let t=0;t<be;t+=1){let t=await C(e,Se.pull,{since:r.cursor,generation:r.generation});if(S(e),t.conflict)r=Te(r.userId),De(n(),r);else if(r=await te(e,r,t),S(e),De(n(),r),!t.more)return r}throw new F(`SERVER`)}async function re(e,t){(t.folders.size||t.pairs.size||t.notes.size)&&await T(e,e=>{e.folders=e.folders.filter(e=>!t.folders.has(e.id)),e.memberships=e.memberships.filter(e=>!t.folders.has(e.folderId)&&!t.pairs.has(L(e.itemKey,e.folderId)));for(let n of e.items){let e=t.notes.get(n.key);e&&(n.note||``)===e.from&&Ne(n,e.to)}})}async function ie(e){let t=Ee(n());if(S(e),!t||t.userId!==e.id){y({state:`unlinked`,pending:0});return}y({state:`syncing`,error:null}),t=await ne(e,t);for(let r=0;r<5;r+=1){let r=Ve(await E(),t,h);if(S(e),y({pending:r.length}),!r.length)break;let i=0;for(let a of He(r,t.generation)){y({progress:{done:i,total:r.length}});let o=await C(e,Se.push,{generation:t.generation,ops:a});if(S(e),o.conflict)break;let s=We(t,a,o.results||[],h);De(n(),t),await re(e,s),S(e),i+=a.length,y({progress:{done:i,total:r.length}})}t=await ne(e,t)}let r=await E();S(e);let i=Ve(r,t,h).length,a=r.items.some(e=>e.note?.length>P&&I(e.note)!==t.items[e.key]?.h),o=h.items.size||h.folders.size?`LIMIT`:a?`LONG_NOTE`:``;y({state:`idle`,pending:i,progress:null,lastSyncedAt:Date.now(),error:o?{code:o,message:Ce[o]}:null})}async function D(e){let t=r();if(!t?.request)return ie(e);let n=!1,i;return await t.request(`fadian-favs-cloud:sync`,{ifAvailable:!0},async t=>{t&&(n=!0,i=await ie(e))}),!n&&!e.signal.aborted&&O(a),i}function ae(e){let t=e instanceof F?e.code:`SERVER`;e instanceof F||console.warn(`[favorites-sync] 同步出错`,e),y({state:t===`SIGNED_OUT`?`signed-out`:`error`,progress:null,error:{code:t,message:e?.message||Ce.SERVER}}),(t===`SIGNED_OUT`||t===`ACCOUNT_CHANGED`||t===`ACCOUNT_DELETING`)&&k()}async function oe(){if(!c)return;if(l)return u=!0,l;let e=x(),t=D(e).catch(t=>{e.signal.aborted||ae(t)}).finally(()=>{l===t&&(l=null,u&&(u=!1,O(0)))});return l=t}function O(e=a){clearTimeout(d),d=setTimeout(()=>{d=null,p&&oe()},e),d?.unref?.()}let se=()=>_.state===`idle`&&!_.pending&&_.lastSyncedAt>0&&Date.now()-_.lastSyncedAt<o,ce=()=>{i?.visibilityState===`hidden`||se()||O(0)},le=()=>{se()||O(0)};async function ue({userId:e}={}){if(typeof e!=`string`||!e)throw new F(`SIGNED_OUT`);k(),c!==e&&(h.items.clear(),h.folders.clear(),y({pending:0,progress:null,lastSyncedAt:0})),c=e,p=!0;let t=x(e);y({userId:e,error:null,..._.state===`signed-out`?{state:`idle`}:{}});let{subscribeLibrary:r}=await v();if(!t.signal.aborted)return f=r((e,t)=>{if(t?.source!==`local`||w)return;let r=Ee(n());r&&r.userId===c&&_.state!==`syncing`&&y({pending:Ve(e,r,h).length}),O()}),i?.addEventListener?.(`visibilitychange`,ce),globalThis.addEventListener?.(`online`,le),oe()}function k(){m.abort(),m=new AbortController,l=null,u=!1,p=!1,clearTimeout(d),d=null,f?.(),f=null,i?.removeEventListener?.(`visibilitychange`,ce),globalThis.removeEventListener?.(`online`,le)}async function de(e){let t=Te(e.id),n={...Ge(await E()),items:[],folders:[],memberships:[]};delete n.presetsSeeded;for(let r=0;r<be;r+=1){let r=await C(e,Se.pull,{since:t.cursor,generation:t.generation});if(S(e),r.conflict)throw new F(`SERVER`);if(Re(n,t,r),!r.more)return{cloud:n,mirror:t}}throw new F(`SERVER`)}async function fe({userId:e}={}){if(c&&c!==e)throw new F(`ACCOUNT_CHANGED`);let t=x(e),n=await E(),{cloud:r}=await de(t),i=/* @__PURE__ */ new Set([...n.items.map(e=>e.key),...r.items.map(e=>e.key)]),a=/* @__PURE__ */ new Set([...n.folders.map(e=>e.name),...r.folders.map(e=>e.name)]);return{local:n.items.length,cloud:r.items.length,merged:i.size,overlap:n.items.length+r.items.length-i.size,localOnly:i.size-r.items.length,localFolders:n.folders.length,cloudFolders:r.folders.length,mergedFolders:a.size}}async function j({userId:e,mode:t=`merge`}={}){if(typeof e!=`string`||!e)throw new F(`SIGNED_OUT`);if(t!==`merge`&&t!==`cloud`)throw new F(`SERVER`,`同步方式无效`);if(c&&c!==e)throw new F(`ACCOUNT_CHANGED`);let r=x(e);if(S(r),t===`cloud`){let{cloud:e,mirror:t}=await de(r);await T(r,n=>{n.items=e.items,n.folders=je(e).map((e,t)=>({...e,order:t})),n.memberships=e.memberships,Number(t.presetsSeeded)>(Number(n.presetsSeeded)||0)&&(n.presetsSeeded=t.presetsSeeded)}),S(r),De(n(),t)}else De(n(),Te(e));return c=e,y({userId:e}),await oe(),b()}async function M({force:e=!1,stillCurrent:t}={}){let r=m.signal,i=Ee(n()),a=i?.userId===c?Ve(await E(),i,h).length:0;if(r.aborted||t&&!t()||a&&!e)return{ok:!1,pending:a};k();try{n()?.removeItem(_e)}catch{}return c=``,h.items.clear(),h.folders.clear(),y({state:`unlinked`,userId:``,pending:0,error:null}),{ok:!0,pending:a}}async function N(){let e=Ee(n());return!e||!c||e.userId!==c?0:Ve(await E(),e,h).length}function pe(e=c){let t=Ee(n());return!!(t&&e&&t.userId===e)}async function me(){return(await C(x(),Se.snapshots,null,`GET`)).snapshots||[]}async function he(e){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(e)))throw new F(`NOT_FOUND`,`这一天没有云端历史`);return(await C(x(),`${Se.snapshots}/${e}`,null,`GET`)).library}return{start:ue,stop:k,syncNow:oe,status:b,subscribe:ee,previewLink:fe,link:j,unlink:M,isLinked:pe,pendingCount:N,listSnapshots:me,readSnapshot:he}}let qe=null;function Je(){return qe||=Ke()}function Ye(e,t=Date.now()){if(!e)return`刚刚`;let n=Math.max(0,t-e);if(n<6e4)return`刚刚`;if(n<36e5)return`${Math.floor(n/6e4)} 分钟前`;let r=new Date(e),i=new Date(t),a=`${String(r.getHours()).padStart(2,`0`)}:${String(r.getMinutes()).padStart(2,`0`)}`;return r.toDateString()===i.toDateString()?`今天 ${a}`:`${r.getMonth()+1} 月 ${r.getDate()} 日`}function Xe({user:e,expired:t,status:n}){return t||n.state===`signed-out`?`expired`:e?n.state===`unlinked`?`unlinked`:n.state===`syncing`?`syncing`:n.state===`error`?n.error?.code===`NETWORK`?`pending`:`error`:n.pending>0?`pending`:n.error?.code===`LONG_NOTE`?`partial`:`synced`:`guest`}function Ze(e,t,{online:n=!0,now:r=Date.now()}={}){let i=Ye(t.lastSyncedAt,r);switch(e){case`synced`:return{led:``,title:`已同步`,sub:`上次同步：${i}`,pillClass:`is-synced`,pillText:`已同步 · ${i}`};case`syncing`:return{led:`is-syncing`,title:`正在同步…`,sub:`上传最新收藏改动`,pillClass:`is-syncing`,pillText:`同步中…`,loader:!0};case`pending`:{let e=!n||t.error?.code===`NETWORK`,r=t.pending;return{led:`is-pending`,title:r?`${r} 项待同步`:`等待联网`,sub:e?`本地已保存，等待上传`:`本地已保存，几秒后上传`,pillClass:`is-pending`,pillText:r?`${r} 项待同步`:`等待联网`}}case`error`:return{led:`is-error`,title:`同步未完成`,sub:t.error?.message||`同步服务暂时出错`,pillClass:`is-error`,pillText:`同步未完成 · 重试`};case`partial`:return{led:`is-pending`,title:`部分备注仅本机`,sub:t.error.message,pillClass:`is-pending`,pillText:`部分备注仅本机`};case`expired`:return{led:`is-expired`,title:`登录已过期`,sub:`本机改动已暂存`,pillClass:`is-expired`,pillText:`登录已过期`};case`unlinked`:return{led:`is-pending`,title:`未合并`,sub:`选择本机与云端收藏的同步方式`,pillClass:`is-pending`,pillText:`未合并 · 待选择同步方式`};default:return{led:``,title:`未登录`,sub:`收藏仅保存在当前浏览器`,pillClass:`is-guest`,pillText:`本地模式 · 未同步`}}}function Qe(e){return e?e<1024?`${e} B`:e<1048576?`${Math.max(1,Math.round(e/1024))} KB`:`${(e/1024/1024).toFixed(1)} MB`:``}function $e(e,t=Date.now()){let[,n,r]=String(e.day).split(`-`).map(Number),i=new Date(t+288e5).toISOString().slice(0,10),a=(/* @__PURE__ */ new Date(t+288e5-864e5)).toISOString().slice(0,10),o=e.createdAt?new Date(e.createdAt):null,s=o?`${String(o.getHours()).padStart(2,`0`)}:${String(o.getMinutes()).padStart(2,`0`)}`:``;return e.day===i?s?`今天 · ${s}`:`今天`:e.day===a?s?`昨天 · ${s}`:`昨天`:`${n} 月 ${r} 日`}function et(e){return e===`unlinked`||e===`partial`?`pending`:[`synced`,`syncing`,`pending`,`error`,`expired`,`guest`].includes(e)?e:`synced`}function tt(e){let t=et(e);return`<span class="sync-matrix-box is-${t}" aria-hidden="true"><i class="sync-matrix is-${t}"></i></span>`}function nt(e){return`<i class="sp-matrix is-${et(e)}" aria-hidden="true"></i>`}function rt(e){switch(e){case`synced`:return`云端一致`;case`syncing`:return`传输中`;case`pending`:return`待上传`;case`partial`:return`部分同步`;case`unlinked`:return`待合并`;case`error`:return`已中断`;case`expired`:return`已过期`;default:return`仅本机`}}const it=`fadian-account-available`,at=`https://novelai.quicktagcloud.com/`,ot=()=>globalThis.matchMedia?.(`(max-width:600px)`).matches,R=Object.freeze({user:t.user,history:t.history,submissions:t.submissions,logout:t.logout,edit:t.edit,upload:t.upload}),z=Je(),B={started:!1,available:!1,user:null,verified:!1,expired:!1,lastEmail:``,lastUid:null,getCodexes:()=>[],dialog:null};let st=z.status(),ct=!1,lt=null,ut=0,dt=0,ft=0,pt=0,mt=null;function V(){return Xe({user:B.user,expired:B.expired,status:st})}function ht(){return Ze(V(),st,{online:globalThis.navigator?.onLine!==!1})}function gt(){let e=r();return{items:e.items.length,folders:e.folders.length}}function H(){return B.user?.emailMasked||B.lastEmail||A()?.emailMasked||``}function _t(){let e=B.user?.id,t=A()?.id,n=pt;return!e||t&&t!==e?null:{id:e,current(r=!1){let i=A()?.id;return pt===n&&B.user?.id===e&&(i?i===e:r||!t)}}}function vt(){let e=B.user?.uid??B.lastUid??A()?.uid;return Number.isInteger(e)?`UID ${e}`:``}function yt(){if(B.user)return D(B.user);let e=A();return e?bt(e):{id:``,uid:B.lastUid??null,emailMasked:B.lastEmail||``,displayName:``,avatar:null,authorUrl:``}}function bt(e){let{id:t,uid:n,emailMasked:r,profileRevision:i}=e,a=i>0?{displayName:e.displayName||``,avatar:e.avatar??null,authorUrl:e.authorUrl||``}:{};return D({id:t,uid:n??B.lastUid??null,emailMasked:r||B.lastEmail||``,profileRevision:i,...a})}function xt(e,{size:t=`md`,showDefaultIcon:n=!0}={}){let r=e?.avatar||null,i=oe(e?.displayName,e?.uid,e?.emailMasked);if(r?.kind===`image`&&r.src)return`<span class="acct-avatar is-image is-${t}" aria-hidden="true"><img src="${f(r.src)}" alt=""></span>`;if(r?.kind===`preset`){let e=y(r.preset)||b[0];return`<span class="acct-avatar is-preset is-${t}" style="--av-bg:${e.bg};--av-fg:${e.fg}" aria-hidden="true">${f(i)}</span>`}return e?.displayName?`<span class="acct-avatar is-monogram is-${t}" aria-hidden="true">${f(i)}</span>`:n?`<span class="acct-avatar is-default is-${t}" aria-hidden="true">${R.user}</span>`:``}let U=null;function St(){return U||(U=document.createElement(`div`),U.id=`accountDialog`,U.className=`acct-modal-mask`,U.hidden=!0,U.innerHTML=`<div class="acct-modal-panel" role="dialog" aria-modal="true" tabindex="-1"></div>`,document.body.append(U),h(U,{onClose:()=>{B.dialog?.cleanup?.(),B.dialog=null,lt?.resolve(lt.user),lt=null}}),m(U,()=>{B.dialog?.locked||W()}),U.addEventListener(`keydown`,e=>{e.key===`Escape`?(e.preventDefault(),e.stopPropagation(),B.dialog?.locked||(B.dialog?.onEscape?B.dialog.onEscape():W())):g(e,U)}),U)}function Ct({name:e,size:t=``,labelledBy:n,html:r,mount:i,onEscape:a,historyMode:o}){let s=St(),c=s.firstElementChild;B.dialog?.cleanup?.(),c.className=`acct-modal-panel`+(t?` is-`+t:``),c.setAttribute(`aria-labelledby`,n),c.innerHTML=r,B.dialog={name:e,cleanup:null,onEscape:a,locked:!1};for(let e of c.querySelectorAll(`[data-dialog-close]`))e.addEventListener(`click`,()=>W());let l=i?.(c);return B.dialog&&(B.dialog.cleanup=typeof l==`function`?l:null),s.classList.contains(`show`)?(wt(c.querySelector(`.acct-modal-body`)),c.contains(document.activeElement)||c.focus({preventScroll:!0})):(s.classList.remove(`is-stacked`),ae(s,document.activeElement,{historyMode:o||`push`}),c.contains(document.activeElement)||c.focus({preventScroll:!0})),c}function wt(t){e(t,[{opacity:.45,translate:`0 4px`},{opacity:1,translate:`0 0`}],{duration:180})}function W(){U&&o(U)&&p(U)}function Tt(e,t,n,r=`关闭`){return`<header class="acct-modal-head"><div><h2 id="${e}">${t}</h2>${n?`<p>${n}</p>`:``}</div><button class="acct-modal-close ui-press" type="button" aria-label="${r}" data-dialog-close>×</button></header>`}function Et(e,t){let n=e.querySelector(`[data-label]`);n?n.textContent=t:e.textContent=t}function G(e,t,n){e&&(e.disabled=t,c(e,t),n&&Et(e,n))}function K(e,t){e.textContent=t,e.hidden=!t}function Dt(){document.querySelector(`[data-favorites-backup-open]`)?.click()}function Ot(){let e=document.getElementById(`favoritesBackupPanel`);e&&!e.hidden&&document.getElementById(`favoritesBackupClose`)?.click()}function kt(){let e=document.getElementById(`settings`);e&&!e.hidden&&document.getElementById(`settingsClose`)?.click()}function At(e=!1){return`<div class="otp-grid${e?` is-compact`:``}" data-otp aria-label="6 位数字验证码">`+[0,1,2,3,4,5].map(e=>`<input class="otp-cell" type="text" inputmode="numeric" maxlength="6" aria-label="第 ${e+1} 位" autocomplete="${e===0?`one-time-code`:`off`}">`).join(``)+`</div>`}function jt(e,{onChange:t,onComplete:n}={}){let r=[...e.querySelectorAll(`.otp-cell`)],i=!1,a=()=>r.map(e=>e.value).join(``),o=()=>r.forEach(e=>e.classList.remove(`is-error`)),s=()=>{r.forEach(e=>e.classList.toggle(`is-filled`,!!e.value)),t?.(a())},c=(e,t=0)=>{o(),e.length>=r.length&&(i=!1),e.split(``).forEach((e,n)=>{r[t+n]&&(r[t+n].value=e)}),s(),r[Math.min(r.length-1,t+e.length)]?.focus(),a().length===r.length&&!i&&n?.(a())};return r.forEach((e,t)=>{e.addEventListener(`focus`,()=>e.select()),e.addEventListener(`input`,()=>{o();let l=e.value.replace(/\D/g,``);l.length>1?c(l.slice(0,r.length),l.length>=r.length?0:t):(e.value=l,s(),l&&t<r.length-1&&r[t+1].focus(),a().length!==r.length||i&&t!==r.length-1||(i=!1,n?.(a())))}),e.addEventListener(`keydown`,c=>{c.key===`Backspace`&&!e.value&&t>0?(c.preventDefault(),o(),r[t-1].value=``,r[t-1].focus(),s()):c.key===`ArrowLeft`&&t>0?r[t-1].focus():c.key===`ArrowRight`&&t<r.length-1?r[t+1].focus():c.key===`Enter`&&a().length===r.length&&(c.preventDefault(),i=!1,n?.(a()))}),e.addEventListener(`paste`,e=>{e.preventDefault();let n=(e.clipboardData?.getData(`text`)||``).replace(/\D/g,``).slice(0,r.length);n&&c(n,n.length>=r.length?0:t)})}),{code:a,clear(){i=!1,o(),r.forEach(e=>{e.value=``}),s(),r[0]?.focus()},focus(){r[0]?.focus()},shake(){l(e)},markError(){i=!0,r.forEach(e=>e.classList.add(`is-error`)),l(e),r[0]?.focus(),r[0]?.select()},disable(e){r.forEach(t=>{t.disabled=e})}}}function Mt(e,t,n){let r=Math.max(1,Math.ceil(t)),i=null,a=()=>clearInterval(i),o=()=>{e.isConnected?r<=0?(a(),e.disabled=!1,e.textContent=`重新发送`,n?.()):(e.disabled=!0,e.textContent=`${r} 秒后重发`,--r):a()};return o(),i=setInterval(o,1e3),a}function q({email:e=``,historyMode:t}={}){Q(),Bt(e,t)}function Nt(){if(lt)return lt.promise;let e,t=new Promise(t=>{e=t});return lt={promise:t,resolve:e,user:null},q(),t}const Pt=`fadian-human-check-key`;let Ft=(()=>{try{return sessionStorage.getItem(Pt)||``}catch{return``}})(),It=null;function Lt(){return It||=new Promise((e,t)=>{if(globalThis.turnstile){e(globalThis.turnstile);return}let n=()=>{It=null,t(new j(`HUMAN_CHECK_LOAD`,`人机验证没加载出来，检查网络后重试`))},r=document.createElement(`script`);r.src=`https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit`,r.async=!0,r.onload=()=>globalThis.turnstile?e(globalThis.turnstile):n(),r.onerror=n,document.head.append(r)})}async function Rt(e){let t=await Lt();return new Promise((n,r)=>{e.replaceChildren(),e.hidden=!1;let i=null,a=()=>{try{i!==null&&t.remove(i)}catch{}e.hidden=!0};i=t.render(e,{sitekey:Ft,action:`account-code`,appearance:`interaction-only`,language:`zh-cn`,callback:e=>{a(),n(e)},"error-callback":()=>{a(),r(new j(`HUMAN_CHECK_FAILED`,`人机验证没通过，重新验证一次`))},"expired-callback":()=>t.reset(i)})})}async function zt(e,t){let n=async()=>fe(e,`login`,Ft?{turnstileToken:await Rt(t)}:{});try{return await n()}catch(e){if(![`HUMAN_CHECK_REQUIRED`,`HUMAN_CHECK_FAILED`].includes(e.code)||!e.siteKey)throw e;Ft=e.siteKey;try{sessionStorage.setItem(Pt,Ft)}catch{}return n()}}function Bt(e=``,t){Ct({name:`login`,size:`narrow`,labelledBy:`accountLoginTitle`,historyMode:t,html:Tt(`accountLoginTitle`,`登录账号`,`跨设备同步收藏与管理共创投稿。`)+`
      <div class="acct-modal-body">
        <form data-login-form novalidate>
          <label class="acct-field-label" for="accountEmailInput">邮箱地址</label>
          <input id="accountEmailInput" class="panel-input" type="email" autocomplete="email" inputmode="email" placeholder="name@example.com" value="${f(e)}">
          <p class="inline-error" role="alert" data-error hidden></p>
          <p class="inline-hint">首次登录会自动注册。<button class="text-link" type="button" data-privacy>隐私说明</button></p>
          <div class="acct-human" data-human hidden></div>
          <div class="acct-actions-top">
            <button class="panel-action is-primary acct-full" type="submit" data-send><span data-label>发送 6 位验证码</span></button>
          </div>
        </form>
      </div>`,mount(e){let t=e.querySelector(`[data-login-form]`),n=e.querySelector(`#accountEmailInput`),r=e.querySelector(`[data-error]`),i=e.querySelector(`[data-send]`);Ft&&Lt().catch(()=>{}),requestAnimationFrame(()=>{n.focus(),n.select()}),e.querySelector(`[data-privacy]`).addEventListener(`click`,()=>rn({back:()=>Bt(n.value)})),t.addEventListener(`submit`,async t=>{if(t.preventDefault(),i.disabled)return;let a=M(n.value);if(!a){K(r,`邮箱格式看起来不对，请检查后重填哦`),l(n),n.focus();return}K(r,``),G(i,!0,`正在发送验证码…`);let o=B.dialog;try{let t=await zt(a,e.querySelector(`[data-human]`));if(B.dialog!==o)return;Vt(a,t.resendAfter)}catch(e){if(B.dialog!==o)return;if(e.code===`RESEND_WAIT`){Vt(a,e.retryAfter||60);return}if(!i.isConnected)return;G(i,!1,`发送 6 位验证码`),K(r,e.message),l(n)}})}})}function Vt(e,t=60){Ct({name:`login`,size:`narrow`,labelledBy:`accountCodeTitle`,html:Tt(`accountCodeTitle`,`请输入验证码`,`已发往 <b>${f(e)}</b> · <button class="text-link" type="button" data-change>换个邮箱</button>`)+`
      <div class="acct-modal-body">
        ${At()}
        <p class="inline-error" role="alert" data-error hidden></p>
        <div class="acct-row">
          <span class="inline-hint">验证码在邮件标题里，10 分钟内有效。</span>
          <button class="text-link" type="button" data-resend disabled>60 秒后重发</button>
        </div>
        <div class="acct-human" data-human hidden></div>
        <div class="acct-actions-mid">
          <button class="panel-action is-primary acct-full" type="button" data-verify disabled><span data-label>验证并登录</span></button>
        </div>
      </div>`,mount(n){let r=n.querySelector(`[data-error]`),a=n.querySelector(`[data-verify]`),o=n.querySelector(`[data-resend]`),s=!1,c=async()=>{let t=l.code();if(s||t.length<6)return;s=!0,K(r,``),G(a,!0,`验证中…`),l.disable(!0);let n=B.dialog;try{await Ht(await ue(e,t),B.dialog===n)}catch(e){if(s=!1,!a.isConnected)return;l.disable(!1),G(a,!1,`验证并登录`),a.disabled=!0,K(r,e.message),l.markError()}},l=jt(n.querySelector(`[data-otp]`),{onChange:e=>{s||(a.disabled=e.length<6)},onComplete:c});a.addEventListener(`click`,c),n.querySelector(`[data-change]`).addEventListener(`click`,()=>Bt(e));let u=Mt(o,t);return o.addEventListener(`click`,async()=>{o.disabled=!0;try{let t=await zt(e,n.querySelector(`[data-human]`));i(`已发送新验证码`),K(r,``),l.clear(),u(),u=Mt(o,t.resendAfter)}catch(e){K(r,e.message),u(),u=Mt(o,e.retryAfter||1)}}),requestAnimationFrame(()=>l.focus()),()=>u()}})}async function Ht({user:e},t){++pt,B.user=e,B.verified=!0,B.lastEmail=e.emailMasked,B.lastUid=e.uid??null,B.expired=!1,yn(!0),gn(),i(`已登录 ${e.emailMasked}`),lt&&t&&(lt.user=e,W(),t=!1),await Ut({interactive:t})}async function Ut({interactive:e}){if(!B.user)return;let t=B.user.id,n=B.dialog,r=n?.name,o=a(),s=++ft,c=()=>s===ft&&B.user?.id===t&&!B.expired,l=()=>c()&&(!e||B.dialog===n&&B.dialog?.name===r&&a()===o);if(z.isLinked(t))e&&W(),await z.start({userId:t});else try{if(await z.start({userId:t}),!l())return;let n=await z.previewLink({userId:t});if(!l())return;if(!n.local||!n.cloud){if(e&&W(),await z.link({userId:t,mode:`merge`}),!c()||z.status().state===`error`)return;n.cloud&&!n.local?i(`已从云端同步 ${n.cloud} 条收藏`):n.local&&!n.cloud&&i(`已将本机 ${n.local} 条收藏同步到云端`);return}e&&Wt(n)}catch(t){e&&l()&&(W(),i(t.message,`!`))}}function Wt(e,t){let n=B.user?.id;n&&Ct({name:`merge`,labelledBy:`accountMergeTitle`,historyMode:t,html:Tt(`accountMergeTitle`,`合并本机与云端收藏`,`账号 <b>${f(H())}</b> 的云端与当前浏览器都有收藏，选择同步方式。`,`稍后处理`)+`
      <div class="acct-modal-body">
        <dl class="merge-stats">
          <div class="merge-stat"><dt>当前浏览器</dt><dd>${e.local} 条</dd><small>${e.localFolders} 个收藏夹</small></div>
          <div class="merge-stat"><dt>云端账号</dt><dd>${e.cloud} 条</dd><small>${e.cloudFolders} 个收藏夹</small></div>
          <div class="merge-stat is-result"><dt>合并后预计</dt><dd>${e.merged} 条</dd><small>${e.mergedFolders} 个夹 · 重合 ${e.overlap} 条</small></div>
        </dl>
        <div class="radio-cards" role="radiogroup" aria-label="同步方式">
          <label class="radio-card">
            <input type="radio" name="accountMergeMode" value="merge" checked>
            <div><b>合并两端收藏（推荐）</b><small>保留本机与云端全部条目，同名收藏夹自动合并。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountMergeMode" value="cloud">
            <div><b>用云端覆盖本机</b><small>放弃当前浏览器里未同步的 ${e.localOnly} 条收藏。</small></div>
          </label>
        </div>
        <div class="guard-box" data-replace-warn hidden>
          <b>确认放弃本机独有的 ${e.localOnly} 条收藏？</b>
          <span>覆盖后本机未上传的条目会被云端列表替换。建议先导出本机 JSON 备份。</span>
        </div>
        <div data-progress hidden>
          <div class="progress-head"><span>正在分批同步收藏…</span><span data-pct>0%</span></div>
          <div class="progress-track" role="progressbar" aria-label="同步进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-track><div class="progress-fill" data-fill style="width:0%"></div></div>
        </div>
        <p class="inline-error" role="alert" data-error hidden></p>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-ghost" type="button" data-export>先导出本机 JSON</button>
        <button class="panel-action is-primary" type="button" data-confirm><span data-label>合并并开启同步</span></button>
      </footer>`,mount(e){let t=e.querySelector(`[data-replace-warn]`),r=e.querySelector(`[data-confirm]`),a=e.querySelector(`[data-export]`),o=e.querySelector(`[data-progress]`),s=e.querySelector(`[data-track]`),c=e.querySelector(`[data-fill]`),l=e.querySelector(`[data-pct]`),u=e.querySelector(`[data-error]`),d=()=>e.querySelector(`input[name="accountMergeMode"]:checked`).value;for(let n of e.querySelectorAll(`input[name="accountMergeMode"]`))n.addEventListener(`change`,()=>{let e=d()===`cloud`;t.hidden=!e,r.className=e?`panel-action is-danger`:`panel-action is-primary`,Et(r,e?`确认用云端覆盖`:`合并并开启同步`)});a.addEventListener(`click`,()=>{U.classList.add(`is-stacked`),Dt()});let f=null;return r.addEventListener(`click`,async()=>{if(B.user?.id!==n)return;let e=B.dialog,t=d();K(u,``),r.disabled=!0,a.disabled=!0,o.hidden=!1,e.locked=!0,f=z.subscribe(e=>{if(!e.progress?.total)return;let t=Math.round(e.progress.done/e.progress.total*100);c.style.width=`${t}%`,l.textContent=`${t}%`,s?.setAttribute(`aria-valuenow`,String(t))});let p=null;try{await z.link({userId:n,mode:t})}catch(e){p=e}finally{f?.(),f=null,e.locked=!1}if(B.dialog!==e||B.user?.id!==n)return;let m=z.status();if(p||m.state===`error`||m.state===`signed-out`){if(!r.isConnected)return;o.hidden=!0,r.disabled=!1,a.disabled=!1,K(u,p?.message||m.error?.message||`同步没完成，重试一次`)}else c.style.width=`100%`,l.textContent=`100%`,s?.setAttribute(`aria-valuenow`,`100`),W(),i(t===`cloud`?`已用云端收藏覆盖本机`:`已完成合并并开启云端同步`)}),()=>f?.()}})}const Gt=[`overview`,`history`,`security`];function J(e=`overview`,t){if(Q(),!B.user){q({historyMode:t});return}let n=Math.max(0,Gt.indexOf(e)),r=yt(),i=O(r,H()),a=B.user.createdAt?new Date(B.user.createdAt):null,o=a?`注册于 ${a.getFullYear()}-${String(a.getMonth()+1).padStart(2,`0`)}-${String(a.getDate()).padStart(2,`0`)}`:``,s=[i.secondary,o].filter(Boolean),c=[`概览与同步`,`云端历史`,`安全与注销`];Ct({name:`account:`+Gt[n],size:`wide`,labelledBy:`accountModalTitle`,historyMode:t,html:`<header class="acct-modal-head is-profile">
        <div class="acct-head-identity">
          <button class="acct-avatar-trigger ui-press" type="button" data-edit-profile title="修改头像与名称" aria-label="修改头像与名称">
            ${xt(r,{size:`lg`})}
            <span class="acct-avatar-edit-dot" aria-hidden="true">${R.edit}</span>
          </button>
          <div class="acct-head-copy">
            <div class="acct-head-title-row">
              <h2 id="accountModalTitle"${i.hasCustomName||i.hasDefaultName?``:` class="is-mono"`}>${f(i.primary||`我的账号`)}</h2>
              ${vt()?`<span class="ap-tag">${f(vt())}</span>`:``}
            </div>
            ${s.length?`<p>${s.map((e,t)=>t===0&&e.includes(`@`)?`<b>${f(e)}</b>`:f(e)).join(` · `)}</p>`:``}
          </div>
        </div>
        <div class="acct-head-controls">
          <button class="panel-action is-sm" type="button" data-edit-profile>编辑资料</button>
          <button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-dialog-close>×</button>
        </div>
      </header>
      <div class="acct-modal-body">
        <div class="seg-tabs" role="tablist" aria-label="我的账号" style="--seg-count:3;--seg-index:${n};margin-bottom:14px">
          ${Gt.map((e,t)=>`<button type="button" role="tab" id="account-tab-${e}" aria-controls="accountTabContent" aria-selected="${t===n}" tabindex="${t===n?0:-1}" data-tab="${e}">${c[t]}</button>`).join(``)}
        </div>
        <div id="accountTabContent" role="tabpanel" data-tab-body></div>
      </div>`,mount(e){for(let t of e.querySelectorAll(`[data-edit-profile]`))t.addEventListener(`click`,()=>nn({back:()=>J(Gt[n])}));let t=e.querySelector(`[role="tablist"]`),r=[...t.querySelectorAll(`[data-tab]`)],i=e.querySelector(`[data-tab-body]`),a,o=(e,n)=>{let o=r[e];if(n&&o.focus({preventScroll:!0}),i.getAttribute(`aria-labelledby`)===o.id)return;a?.(),t.style.setProperty(`--seg-index`,String(e)),r.forEach((t,n)=>{t.tabIndex=n===e?0:-1,t.setAttribute(`aria-selected`,String(n===e))}),B.dialog.name=`account:`+Gt[e],i.setAttribute(`aria-labelledby`,o.id);let s=document.createElement(`div`);i.replaceChildren(s),a=[qt,Jt,Xt][e](s),n&&wt(s)};return r.forEach((e,t)=>{e.addEventListener(`click`,()=>o(t,!0)),e.addEventListener(`keydown`,e=>{if(![`ArrowLeft`,`ArrowRight`,`Home`,`End`].includes(e.key))return;e.preventDefault();let n=e.key===`Home`?0:e.key===`End`?r.length-1:(t+(e.key===`ArrowRight`?1:-1)+r.length)%r.length;o(n,!0)})}),o(n,!1),()=>a?.()}})}function Kt({flashDone:e=!1}={}){let t=V(),n=ht(),r=et(t),i=gt(),a=t===`expired`?`<button class="panel-action is-primary is-sm" type="button" data-relogin>重新登录</button>`:t===`unlinked`?`<button class="panel-action is-primary is-sm" type="button" data-merge>选择同步方式</button>`:`<button class="panel-action is-primary is-sm" type="button" data-sync><span data-label>${e?`✓ 已更新`:t===`error`?`重试同步`:`立即同步`}</span></button>`,o=t===`pending`&&st.pending>0?`待上传改动`:t===`unlinked`?`同步状态`:`上次同步`,s=t===`pending`&&st.pending>0?`${st.pending}<small>项</small>`:t===`unlinked`?`待选择`:t===`expired`?`需重登`:f(Ye(st.lastSyncedAt)),c=t===`synced`?`各设备收藏与收藏夹保持一致`:n.sub;return`
    <section class="acct-sync-console is-${r}">
      <div class="acct-sync-console-main">
        <div class="acct-sync-console-lead">
          ${tt(t)}
          <div class="acct-sync-console-text">
            <div class="acct-sync-console-title">
              <h3>${f(n.title)}</h3>
              <span class="acct-sync-badge">${f(rt(t))}</span>
            </div>
            <p>${f(c)}</p>
          </div>
        </div>
        ${a}
      </div>
      <dl class="acct-telemetry">
        <div class="acct-telemetry-cell"><dt>收藏条目</dt><dd>${i.items}<small>条</small></dd></div>
        <div class="acct-telemetry-cell"><dt>收藏夹</dt><dd>${i.folders}<small>个</small></dd></div>
        <div class="acct-telemetry-cell"><dt>${o}</dt><dd>${s}</dd></div>
      </dl>
      ${t===`error`?`
        <div class="guard-box">
          <b>同步中断说明</b>
          <span>还没上传的收藏改动仍在当前浏览器里。可以重试同步，或先导出 JSON 备份。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-backup>导出 JSON</button></div>
        </div>`:``}
    </section>
    <section class="acct-section">
      <div class="acct-section-head"><div><h3>同步范围</h3></div></div>
      <div class="scope-grid">
        <div class="scope-box is-on"><strong>账号云同步</strong>法典与共创收藏、账号下共创投稿。</div>
        <div class="scope-box is-off"><strong>仅本机</strong>设置、屏蔽词与浏览记录。</div>
      </div>
    </section>
    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>离线备份与隐私</h3></div>
        <div class="acct-section-actions">
          <button class="panel-action is-sm" type="button" data-backup>JSON 备份</button>
          <button class="panel-action is-sm" type="button" data-privacy>隐私说明</button>
        </div>
      </div>
    </section>`}function qt(e){let t=null,n=(r={})=>{e.innerHTML=Kt(r),e.querySelector(`[data-relogin]`)?.addEventListener(`click`,()=>q()),e.querySelector(`[data-merge]`)?.addEventListener(`click`,()=>Ut({interactive:!0}));let i=e.querySelector(`[data-sync]`);i?.addEventListener(`click`,async()=>{if(clearTimeout(t),G(i,!0,`同步中…`),await z.syncNow(),!e.isConnected||B.dialog?.name!==`account:overview`)return;let r=V()===`synced`;n({flashDone:r}),r&&(t=setTimeout(()=>{e.isConnected&&B.dialog?.name===`account:overview`&&!e.querySelector(`[aria-busy="true"]`)&&n()},1200))});for(let t of e.querySelectorAll(`[data-backup]`))t.addEventListener(`click`,()=>{U.classList.add(`is-stacked`),Dt()});e.querySelector(`[data-privacy]`)?.addEventListener(`click`,()=>rn({back:()=>J(`overview`)}))};n();let r=z.subscribe(()=>{B.dialog?.name===`account:overview`&&e.isConnected&&!e.querySelector(`[aria-busy="true"]`)&&n()});return()=>{clearTimeout(t),r()}}function Jt(e){e.innerHTML=`
    <section class="acct-section">
      <div class="acct-section-head"><div><h3>近 7 天云端快照</h3></div></div>
      <div class="snap-list" data-list><p class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在读取云端历史…</p></div>
    </section>`;let t=e.querySelector(`[data-list]`),n=_t();if(!n)return;let r=!0;return z.listSnapshots().then(e=>{if(r&&t.isConnected&&n.current()){if(!e.length)t.innerHTML=`<p class="snap-empty">还没有云端历史。</p>`;else{t.innerHTML=e.map((e,t)=>`
      <div class="snap-row">
        <div class="snap-meta">
          <b>${f(e.day)} <span>· ${f($e(e))}</span></b>
          <small>${e.items} 条收藏 · ${e.folders} 个收藏夹${e.bytes?` · `+Qe(e.bytes):``}</small>
        </div>
        <button class="panel-action is-sm" type="button" data-restore="${t}">预览恢复</button>
      </div>`).join(``);for(let r of t.querySelectorAll(`[data-restore]`))r.addEventListener(`click`,()=>Yt(e[Number(r.dataset.restore)],n))}}}).catch(e=>{r&&t.isConnected&&n.current()&&(t.innerHTML=`<p class="inline-error">${f(e.message)}</p>`)}),()=>{r=!1}}function Yt(e,t){t.current()&&Ct({name:`snapshot`,size:`narrow`,labelledBy:`accountSnapshotTitle`,onEscape:()=>J(`history`),html:`<header class="acct-modal-head"><div><h2 id="accountSnapshotTitle">恢复 ${f(e.day)} 快照</h2><p>${e.items} 条收藏 · ${e.folders} 个收藏夹 · 恢复结果会自动同步到全部设备。</p></div><button class="acct-modal-close ui-press" type="button" aria-label="返回" data-back>×</button></header>
      <div class="acct-modal-body">
        <div data-snap-preview><p class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在对比当前收藏…</p></div>
        <div class="radio-cards" role="radiogroup" aria-label="恢复方式">
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="merge" checked>
            <div><b>合并到当前收藏</b><small>保留现有收藏，只补回这份快照里有、现在缺少的条目。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="replace">
            <div><b>恢复为当天状态（覆盖）</b><small>以 ${f(e.day)} 的快照替换当前收藏，并同步到云端。</small></div>
          </label>
        </div>
        <div class="guard-box" data-snap-warn hidden>
          <b data-snap-warn-title></b>
          <span>可以先导出 JSON 留底。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-snap-export>导出 JSON</button></div>
        </div>
        <p class="inline-error" role="alert" data-error hidden></p>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-sm" type="button" data-back>返回</button>
        <button class="panel-action is-primary is-sm" type="button" data-confirm><span data-label>确认恢复</span></button>
      </footer>`,mount(n){let a=B.dialog;for(let e of n.querySelectorAll(`[data-back]`))e.addEventListener(`click`,()=>J(`history`));let o=n.querySelector(`[data-confirm]`),c=n.querySelector(`[data-error]`),l=n.querySelector(`[data-snap-preview]`),p=n.querySelector(`[data-snap-warn]`),m=()=>n.querySelector(`input[name="accountSnapMode"]:checked`).value,h=!0,g=()=>h&&B.dialog===a&&t.current(),_=null,v=null,y=()=>{let t=m()===`replace`;if(o.className=`panel-action is-sm `+(t?`is-danger`:`is-primary`),Et(o,t?`覆盖恢复`:`确认恢复`),p.hidden=!(t&&v?.dropped>0),v?.dropped&&(n.querySelector(`[data-snap-warn-title]`).textContent=`覆盖后，当前多出的 ${v.dropped} 条收藏会被删去`),!v)return;let r=t?v.snap:v.merged,i=t?[v.dropped&&`删去 ${v.dropped} 条`,v.restored&&`补回 ${v.restored} 条`].filter(Boolean).join(` · `)||`条目不变`:v.restored?`补回 ${v.restored} 条`:`条目不变`;l.innerHTML=`
          <dl class="merge-stats snap-compare">
            <div class="merge-stat"><dt>当前</dt><dd>${v.current} 条</dd><small>${v.currentFolders} 个收藏夹</small></div>
            <div class="merge-stat"><dt>${f(e.day)} 快照</dt><dd>${v.snap} 条</dd><small>${v.snapFolders} 个收藏夹</small></div>
            <div class="merge-stat is-result"><dt>${t?`覆盖后`:`合并后`}</dt><dd>${r} 条</dd><small>${i}</small></div>
          </dl>`};for(let e of n.querySelectorAll(`input[name="accountSnapMode"]`))e.addEventListener(`change`,y);n.querySelector(`[data-snap-export]`).addEventListener(`click`,()=>{U.classList.add(`is-stacked`),Dt()});let b=B.getCodexes()||[];return z.readSnapshot(e.day).then(e=>{if(!g()||!l.isConnected)return;let t=le(JSON.stringify(s({library:e,codexes:b})),b),n=r(),i=d({backup:t,currentLibrary:n,mode:`merge`,codexes:b}).nextLibrary,a=new Set(n.items.map(e=>e.key)),o=new Set((t.library?.items||[]).map(e=>e.key));_=t,v={current:a.size,currentFolders:n.folders.length,snap:o.size,snapFolders:(t.library?.folders||[]).length,merged:i.items.length,restored:[...o].filter(e=>!a.has(e)).length,dropped:[...a].filter(e=>!o.has(e)).length},y()}).catch(()=>{g()&&l.replaceChildren()}),y(),o.addEventListener(`click`,async()=>{if(!g())return;let t=m();G(o,!0),K(c,``);try{let n=_||le(JSON.stringify(s({library:await z.readSnapshot(e.day),codexes:b})),b);if(!g()||(await u({backup:n,mode:t,codexes:b,stillCurrent:g}),!g()))return;W(),i(`已从 ${e.day} 快照恢复`),z.syncNow()}catch(e){if(!g()||!o.isConnected)return;G(o,!1),K(c,e.message||`恢复没完成，重试一次`)}}),()=>{h=!1}}})}function Xt(e){let t=[],n=_t();e.innerHTML=`
    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>更换绑定邮箱</h3><p>当前为 ${f(H())}。</p></div>
        <button class="panel-action is-sm" type="button" data-toggle-email aria-expanded="false" aria-controls="accountEmailChange">更换邮箱</button>
      </div>
      <div class="sec-divider" id="accountEmailChange" data-email-box hidden>
        <label class="acct-field-label" for="accountNewEmail">新邮箱地址</label>
        <div class="acct-inline">
          <input id="accountNewEmail" class="panel-input" type="email" autocomplete="email" placeholder="new-name@example.com">
          <button class="panel-action is-primary is-sm" type="button" data-send-email><span data-label>发送验证码</span></button>
        </div>
        <div data-email-code hidden>
          ${At(!0)}
          <div class="acct-row">
            <span class="inline-hint">验证码已发往新邮箱，10 分钟内有效。</span>
            <button class="text-link" type="button" data-email-resend disabled>60 秒后重发</button>
          </div>
          <div class="acct-actions-mid"><button class="panel-action is-primary is-sm" type="button" data-confirm-email disabled><span data-label>确认更换</span></button></div>
        </div>
        <p class="inline-error" role="alert" data-email-error hidden></p>
      </div>
    </section>

    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>退出登录</h3><p>退出当前设备后，本机收藏不再同步。「退出所有设备」会立即使全部已登录终端下线。</p></div>
      </div>
      <div class="acct-wrap">
        <button class="panel-action is-sm" type="button" data-logout>退出本设备</button>
        <button class="panel-action is-sm" type="button" data-logout-all>退出所有设备</button>
      </div>
      <div data-guard-slot></div>
    </section>

    <section class="acct-section">
      <div class="sec-card is-danger">
        <div class="sec-head">
          <div><h3>注销账号</h3><p>永久删除云端账号、云端收藏与历史，操作不可撤销。浏览器本地收藏不受影响。</p></div>
        </div>
        <div class="acct-wrap" data-delete-on-main hidden>
          <a class="panel-action is-sm" href="${at}">前往正式站登录并注销</a>
        </div>
        <div data-delete-controls>
          <label class="acct-withdraw"><input type="checkbox" data-withdraw-submissions><span>同时下架全部共创投稿</span></label>
          <p class="inline-hint">不勾选时，已公开投稿将转为匿名继续留在社区绘集。</p>
          <div class="acct-wrap">
            <input id="accountDeleteEmail" class="panel-input" type="email" autocomplete="email" placeholder="填写本账号邮箱" style="flex:1;min-width:150px">
            <button class="panel-action is-sm" type="button" data-send-delete><span data-label>发送验证码</span></button>
          </div>
          <div data-delete-code hidden>
            ${At(!0)}
            <div class="acct-row">
              <span class="inline-hint">验证码已发往邮箱，10 分钟内有效。</span>
              <button class="text-link" type="button" data-delete-resend disabled>60 秒后重发</button>
            </div>
            <div class="acct-actions-mid"><button class="panel-action is-danger is-sm" type="button" data-confirm-delete disabled><span data-label>永久注销账号</span></button></div>
          </div>
          <p class="inline-error" role="alert" data-delete-error hidden></p>
        </div>
      </div>
    </section>`;let r=e.querySelector(`[data-email-box]`),a=e.querySelector(`#accountNewEmail`),o=e.querySelector(`[data-send-email]`),s=e.querySelector(`[data-email-code]`),c=e.querySelector(`[data-email-error]`),u=e.querySelector(`[data-confirm-email]`),d=e.querySelector(`[data-email-resend]`),p=``,m=jt(s.querySelector(`[data-otp]`),{onChange:e=>{u.disabled=e.length<6},onComplete:()=>u.click()});e.querySelector(`[data-toggle-email]`).addEventListener(`click`,e=>{r.hidden=!r.hidden,e.currentTarget.setAttribute(`aria-expanded`,String(!r.hidden)),r.hidden||a.focus()});let h=async()=>{let e=M(a.value);if(!e)K(c,`输入有效的新邮箱地址`),l(a);else{K(c,``),G(o,!0);try{let n=await fe(e,`change-email`);p=e,s.hidden=!1,m.clear(),t.push(Mt(d,n.resendAfter))}catch(e){K(c,e.message)}finally{G(o,!1)}}};o.addEventListener(`click`,h),d.addEventListener(`click`,h),u.addEventListener(`click`,async()=>{if(!(u.disabled&&u.getAttribute(`aria-busy`)===`true`)){G(u,!0),K(c,``);try{let t=await me(p,m.code());B.user={...B.user,...t},gn(),i(`已将邮箱更换为 ${t.emailMasked}`),e.isConnected&&B.dialog?.name===`account:security`&&J(`security`)}catch(e){G(u,!1),u.disabled=!0,K(c,e.message),m.markError()}}});let g=e.querySelector(`[data-guard-slot]`);e.querySelector(`[data-logout]`).addEventListener(`click`,()=>$t({slot:g,account:n})),e.querySelector(`[data-logout-all]`).addEventListener(`click`,()=>{if(!n?.current())return;g.innerHTML=`
      <div class="guard-box">
        <b>确认退出全部设备？</b>
        <span>其它手机和电脑上的登录态会立即失效，需重新登录。</span>
        <div class="guard-actions">
          <button class="panel-action is-danger is-sm" type="button" data-confirm-all><span data-label>确认全部退出</span></button>
          <button class="panel-action is-sm" type="button" data-cancel>取消</button>
        </div>
      </div>`;let e=g.querySelector(`[data-confirm-all]`);e.addEventListener(`click`,async()=>{n.current()&&(G(e,!0),await en(`已退出所有设备`,n,{all:!0})||G(e,!1))}),g.querySelector(`[data-cancel]`).addEventListener(`click`,()=>{g.innerHTML=``})});let _=e.querySelector(`[data-delete-on-main]`),v=()=>{e.querySelector(`[data-delete-controls]`).hidden=!0,_.hidden=!1};if(B.user.deleteAccountUrl===at)return v(),()=>t.forEach(e=>e());let y=e.querySelector(`#accountDeleteEmail`),b=e.querySelector(`[data-send-delete]`),ee=e.querySelector(`[data-delete-code]`),x=e.querySelector(`[data-delete-error]`),S=e.querySelector(`[data-confirm-delete]`),C=e.querySelector(`[data-delete-resend]`),w=e.querySelector(`[data-withdraw-submissions]`),T=e=>e.code===`DELETE_ON_MAIN`&&(v(),_.querySelector(`a`).focus(),!0),E=``,te=jt(ee.querySelector(`[data-otp]`),{onChange:e=>{S.disabled=e.length<6}}),ne=async()=>{if(!n?.current())return;let e=M(y.value);if(!e)K(x,`填写本账号邮箱`),l(y);else{K(x,``),G(b,!0);try{let r=await fe(e,`delete`);if(!n.current()||!b.isConnected)return;E=e,ee.hidden=!1,te.clear(),t.push(Mt(C,r.resendAfter))}catch(e){if(!n.current()||!b.isConnected||T(e))return;K(x,e.message),l(y)}finally{G(b,!1)}}};return b.addEventListener(`click`,ne),C.addEventListener(`click`,ne),S.addEventListener(`click`,async()=>{if(!n?.current())return;G(S,!0),K(x,``);let e=w.checked;w.disabled=!0;try{if(await de(E,te.code(),{withdrawSubmissions:e,expectedUserId:n.id}),!await tn(n))return;document.dispatchEvent(new CustomEvent(`community:owner-changed`,{detail:{accountDeleted:!0}})),i(e?`已注销账号并撤回账号全部投稿`:`已注销账号，已公开投稿已转为匿名`)}catch(e){if(!n.current(!0)||!S.isConnected||T(e))return;w.disabled=!1,G(S,!1),S.disabled=!0,K(x,e.message),te.markError()}}),()=>t.forEach(e=>e())}function Zt(e,t){return`
    <div class="guard-box">
      <b>${e?`还有 ${e} 项收藏改动未同步到云端`:`超长备注仅保留在本机`}</b>
      ${e?`<span>直接退出时，这 ${e} 项仍会留在本地。</span>`:``}
      ${t?`<span>${f(t)}。退出后仍可在当前浏览器查看。</span>`:``}
      <div class="guard-actions">
        ${e?`<button class="panel-action is-primary is-sm" type="button" data-sync-out><span data-label>先同步再退出</span></button>`:``}
        <button class="panel-action is-sm" type="button" data-just-out>直接退出</button>
      </div>
      <p class="inline-error" role="alert" data-guard-error hidden></p>
    </div>`}function Qt(e,t){let n=e.querySelector(`[data-sync-out]`),r=e.querySelector(`[data-guard-error]`);n?.addEventListener(`click`,async()=>{if(!t.current())return;G(n,!0),await z.syncNow();let i=await z.pendingCount();t.current()&&e.isConnected&&(i===0&&z.status().state!==`error`?await en(z.status().error?.code===`LONG_NOTE`?`已退出登录，超长备注保留在本地`:`已同步并退出登录`,t):(G(n,!1),K(r,z.status().error?.message||`还有 ${i} 项没同步上去，过一会儿重试`)))}),e.querySelector(`[data-just-out]`).addEventListener(`click`,()=>en(`已退出登录，未同步改动保留在本地`,t))}async function $t({slot:e,account:t=_t()}={}){if(!t?.current())return;let n=B.dialog;Q();let r=await z.pendingCount();if(!t.current()||B.dialog!==n||e&&!e.isConnected)return;let i=z.status().error?.code===`LONG_NOTE`?z.status().error.message:``;!r&&!i?await en(`已退出登录，本机收藏保持不变`,t):e?.isConnected?(e.innerHTML=Zt(r,i),Qt(e,t)):Ct({name:`logout`,size:`narrow`,labelledBy:`accountLogoutTitle`,html:Tt(`accountLogoutTitle`,`退出前确认`,``)+`<div class="acct-modal-body" style="padding-top:6px" data-guard>${Zt(r,i)}</div>`,mount(e){Qt(e.querySelector(`[data-guard]`),t)}})}async function en(e,t,{all:n=!1}={}){if(!t.current())return!1;try{await he({all:n,expectedUserId:t.id},{stillCurrent:t.current})}catch(e){if(!t.current(!0))return!1;if(e.code!==`SIGNED_OUT`)return i(e.message,`!`),!1}return await tn(t)?(i(e),!0):!1}async function tn(e){let t=()=>e.current(!0);return!t()||(await z.unlink({force:!0,stillCurrent:t}),!t())?!1:(++pt,B.user=null,B.verified=!1,B.expired=!1,Q(),W(),gn(),!0)}function nn({back:e,historyMode:t}={}){if(Q(),!B.user){q({historyMode:t});return}let n=_t();if(!n)return;let r=yt(),a=r.displayName||``,o=r.avatar||null,s=r.authorUrl||``,c=re(r.uid),u=o?.kind===`image`?`upload`:`preset`,d=r.profileRevision===0&&r.profileSource===`local`,p=d?`同步此设备资料`:`保存资料`,m=()=>e?e():W();Ct({name:`profile`,size:`wide`,labelledBy:`accountProfileTitle`,historyMode:t,onEscape:m,html:`<header class="acct-modal-head">
        <div>
          <h2 id="accountProfileTitle">账号资料与署名</h2>
          <p>显示在账号栏与非匿名共创投稿中，修改后已公开作品自动同步。</p>
        </div>
        <button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave>×</button>
      </header>
      <div class="acct-modal-body">
        <section class="acct-preview-strip" aria-label="多场景实时预览">
          <div class="acct-preview-cell is-topbar">
            <span class="acct-preview-kicker">顶栏</span>
            <div class="acct-preview-sample">
              <span class="acct-preview-topbar-chip">
                <span data-preview-avatar="sm"></span>
                <i class="sync-dot" aria-hidden="true"></i>
              </span>
            </div>
          </div>
          <div class="acct-preview-cell">
            <span class="acct-preview-kicker">账号卡片</span>
            <div class="acct-preview-sample acct-preview-card">
              <span data-preview-avatar="md"></span>
              <span class="acct-preview-card-copy">
                <b data-preview-name></b>
                <small data-preview-sub></small>
              </span>
            </div>
          </div>
          <div class="acct-preview-cell">
            <span class="acct-preview-kicker">共创署名</span>
            <div class="acct-preview-sample">
              <span class="acct-preview-byline">
                <span data-preview-avatar="xs"></span>
                <b data-preview-byline-name></b>
              </span>
            </div>
          </div>
        </section>

        <section class="acct-section">
          <div class="acct-name-head">
            <label class="acct-field-label" for="accountDisplayNameInput">显示名称</label>
            <span class="acct-name-count" data-name-count>0 / ${se.maxNameLength}</span>
          </div>
          <div class="acct-inline">
            <input id="accountDisplayNameInput" class="panel-input" type="text" maxlength="${se.maxNameLength}" autocomplete="nickname" placeholder="${f(c?`留空则默认显示 ${c}`:`填写显示名称`)}" value="${f(a)}">
            <button class="panel-action is-sm" type="button" data-clear-name${a?``:` hidden`}>清空</button>
          </div>
          <p class="inline-error" role="alert" data-name-error hidden></p>
        </section>

        <section class="acct-section">
          <div class="acct-name-head">
            <label class="acct-field-label" for="accountAuthorUrlInput">创作者主页（可选）</label>
            <span class="acct-name-count">公开展示</span>
          </div>
          <div class="acct-inline">
            <input id="accountAuthorUrlInput" class="panel-input" type="url" maxlength="${se.maxAuthorUrlLength}" autocomplete="url" placeholder="https://（显示在你的共创作品与主页头）" value="${f(s)}">
            <button class="panel-action is-sm" type="button" data-clear-url${s?``:` hidden`}>清空</button>
          </div>
          <p class="inline-error" role="alert" data-url-error hidden></p>
        </section>

        <section class="acct-section">
          <div class="acct-section-head">
            <div><h3>自定义头像</h3></div>
            <button class="panel-action is-sm" type="button" data-avatar-reset${o?``:` disabled`}>恢复默认</button>
          </div>
          <div class="seg-tabs acct-avatar-tabs" role="tablist" aria-label="头像来源" style="--seg-count:2;--seg-index:${+(u===`upload`)}">
            <button type="button" role="tab" data-av-tab="preset" aria-selected="${u===`preset`}">预设色卡</button>
            <button type="button" role="tab" data-av-tab="upload" aria-selected="${u===`upload`}">上传图片</button>
          </div>

          <div data-av-pane="preset"${u===`preset`?``:` hidden`}>
            <div class="acct-preset-grid" role="radiogroup" aria-label="预设色卡头像" data-preset-grid>
              ${b.map(e=>`
                <button class="acct-preset-card ui-press" type="button" role="radio" data-preset="${e.id}" aria-checked="${o?.kind===`preset`&&o.preset===e.id}">
                  <span class="acct-avatar is-preset is-md" style="--av-bg:${e.bg};--av-fg:${e.fg}" data-preset-initial aria-hidden="true"></span>
                  <span class="acct-preset-label">${f(e.label)}</span>
                  <span class="acct-preset-check" aria-hidden="true">✓</span>
                </button>`).join(``)}
            </div>
          </div>

          <div data-av-pane="upload"${u===`upload`?``:` hidden`}>
            <input class="acct-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-av-file>
            <div class="acct-avatar-drop" data-av-drop tabindex="0" role="button" aria-label="选择或拖入头像图片"${o?.kind===`image`?` hidden`:``}>
              <span class="acct-avatar-drop-ico" aria-hidden="true">${R.upload}</span>
              <div class="acct-avatar-drop-copy">
                <b>选择或拖入图片</b>
                <small>PNG / JPG / WebP，最大 5 MB；自动裁为 256×256 并清除原图元数据。</small>
              </div>
            </div>
            <div class="acct-avatar-current" data-av-current${o?.kind===`image`?``:` hidden`}>
              <span data-current-img></span>
              <div class="acct-avatar-current-copy">
                <b>当前自定义头像</b>
                <small>点击右侧更换图片，或直接把新图拖到这里。</small>
              </div>
              <button class="panel-action is-sm" type="button" data-av-pick>更换图片</button>
            </div>
            <div class="acct-crop-box" data-av-crop hidden>
              <div class="acct-crop-stage-wrap">
                <div class="acct-crop-stage" data-crop-stage>
                  <canvas class="acct-crop-canvas" data-crop-canvas aria-label="拖拽调整头像构图"></canvas>
                  <div class="acct-crop-viewfinder" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                </div>
                <div class="acct-crop-controls">
                  <div class="acct-crop-zoom-head">
                    <span>缩放</span>
                    <b data-zoom-label>100%</b>
                  </div>
                  <div class="acct-crop-zoom-row">
                    <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="-0.15" aria-label="缩小">−</button>
                    <input class="acct-zoom-range" type="range" min="${se.minZoom}" max="${se.maxZoom}" step="0.02" value="1" aria-label="裁剪缩放" data-zoom-range>
                    <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="0.15" aria-label="放大">+</button>
                  </div>
                  <div class="acct-crop-actions">
                    <button class="panel-action is-sm" type="button" data-crop-reset>复位构图</button>
                    <button class="panel-action is-sm" type="button" data-av-pick>换一张</button>
                  </div>
                  <p class="inline-hint">拖拽画面调整位置，滚轮或滑块缩放。导出时自动去除原图元数据。</p>
                </div>
              </div>
            </div>
          </div>

          <p class="inline-error" role="alert" data-av-error hidden></p>
        </section>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-sm" type="button" data-leave>${e?`返回`:`取消`}</button>
        <button class="panel-action is-primary is-sm" type="button" data-save disabled><span data-label>${p}</span></button>
      </footer>`,mount(e){let t=e.querySelector(`#accountDisplayNameInput`),c=e.querySelector(`[data-name-count]`),u=e.querySelector(`[data-clear-name]`),f=e.querySelector(`[data-name-error]`),h=e.querySelector(`#accountAuthorUrlInput`),g=e.querySelector(`[data-clear-url]`),y=e.querySelector(`[data-url-error]`),b=e.querySelector(`[data-avatar-reset]`),ee=e.querySelector(`[data-av-file]`),C=e.querySelector(`[data-av-drop]`),T=e.querySelector(`[data-av-current]`),te=e.querySelector(`[data-current-img]`),re=e.querySelector(`[data-av-crop]`),ie=e.querySelector(`[data-crop-stage]`),D=e.querySelector(`[data-crop-canvas]`),ae=e.querySelector(`[data-zoom-range]`),le=e.querySelector(`[data-zoom-label]`),ue=e.querySelector(`[data-av-error]`),k=e.querySelector(`[data-save]`),de=e.querySelector(`.acct-avatar-tabs`),fe=[...de.querySelectorAll(`[data-av-tab]`)],A=[...e.querySelectorAll(`[data-preset]`)],j=o,M=null,N={zoom:1,offsetX:0,offsetY:0},pe=0,me=()=>{let e=_(t.value),n=S(h.value);return{...r,displayName:e.ok?e.value:a,authorUrl:n.ok?n.value:s,avatar:j}},he=()=>{let e=_(t.value),n=S(h.value),r=e.ok&&e.value!==a,i=n.ok&&n.value!==s,c=!!M||!ne(j,o);return r||i||c},_e=()=>{let e=_(t.value),n=S(h.value);k.disabled=!e.ok||!n.ok||!d&&!he(),b.disabled=!M&&!j},ve=()=>{pe=0,M&&(N=v(D,M.img,M.width,M.height,N),ae.value=String(N.zoom),le.textContent=`${Math.round(N.zoom*100)}%`);let t=me(),n=O(t,H()),r=oe(t.displayName,t.uid,t.emailMasked);e.querySelector(`[data-preview-name]`).textContent=n.primary||`未命名`,e.querySelector(`[data-preview-sub]`).textContent=[vt(),n.secondary].filter(Boolean).join(` · `)||`邮箱账号`,e.querySelector(`[data-preview-byline-name]`).textContent=E(t.displayName,t.uid)||`匿名投稿`;for(let t of e.querySelectorAll(`[data-preset-initial]`))t.textContent=r;for(let n of e.querySelectorAll(`[data-preview-avatar]`)){let e=n.dataset.previewAvatar;if(M){let t=n.querySelector(`canvas`);t||=(n.innerHTML=`<span class="acct-avatar is-image is-${e}" aria-hidden="true"><canvas class="acct-preview-canvas"></canvas></span>`,n.querySelector(`canvas`)),v(t,M.img,M.width,M.height,N)}else n.innerHTML=xt(t,{size:e})}te&&j?.kind===`image`&&!M&&(te.innerHTML=xt(t,{size:`lg`})),_e()},P=()=>{pe||=requestAnimationFrame(ve)},ye=()=>{let e=!!M,t=!e&&j?.kind===`image`;re.hidden=!e,T.hidden=!t,C.hidden=e||t},be=()=>{let e=!M&&j?.kind===`preset`?j.preset:``;A.forEach(t=>t.setAttribute(`aria-checked`,String(t.dataset.preset===e)))},xe=t=>{let n=fe.findIndex(e=>e.dataset.avTab===t);de.style.setProperty(`--seg-index`,String(n)),fe.forEach(e=>e.setAttribute(`aria-selected`,String(e.dataset.avTab===t)));for(let n of e.querySelectorAll(`[data-av-pane]`))n.hidden=n.dataset.avPane!==t;t===`upload`&&M&&P()},Se=async t=>{if(t){K(ue,``);try{let n=await x(t);if(!e.isConnected)return;M=n,N={zoom:1,offsetX:0,offsetY:0},xe(`upload`),ye(),be(),P()}catch(e){K(ue,e.message||`图片读取失败`),l(C.hidden?ie:C)}}},Ce=()=>{let e=t.value,n=_(e);c.textContent=`${[...e.trim()].length} / ${se.maxNameLength}`,c.classList.toggle(`is-over`,!n.ok),u.hidden=!e,K(f,n.ok?``:n.error),P()},F=()=>{let e=h.value,t=S(e);g.hidden=!e,K(y,t.ok?``:t.error),_e()};for(let t of e.querySelectorAll(`[data-leave]`))t.addEventListener(`click`,m);t.addEventListener(`input`,Ce),u.addEventListener(`click`,()=>{t.value=``,Ce(),t.focus()}),h.addEventListener(`input`,F),g.addEventListener(`click`,()=>{h.value=``,F(),h.focus()}),fe.forEach(e=>e.addEventListener(`click`,()=>xe(e.dataset.avTab))),A.forEach(e=>e.addEventListener(`click`,()=>{K(ue,``),M=null,j={kind:`preset`,preset:e.dataset.preset},ye(),be(),P()})),b.addEventListener(`click`,()=>{K(ue,``),M=null,j=null,ye(),be(),P()});let I=()=>{ee.value=``,ee.click()};C.addEventListener(`click`,I),C.addEventListener(`keydown`,e=>{(e.key===`Enter`||e.key===` `)&&(e.preventDefault(),I())});for(let t of e.querySelectorAll(`[data-av-pick]`))t.addEventListener(`click`,I);ee.addEventListener(`change`,()=>{ee.files?.[0]&&Se(ee.files[0])});for(let e of[C,T,ie])e.addEventListener(`dragover`,t=>{t.preventDefault(),e.classList.add(`is-drag`)}),e.addEventListener(`dragleave`,()=>e.classList.remove(`is-drag`)),e.addEventListener(`drop`,t=>{t.preventDefault(),e.classList.remove(`is-drag`);let n=t.dataTransfer?.files?.[0];n&&Se(n)});let L=null;D.addEventListener(`pointerdown`,e=>{M&&(L={id:e.pointerId,x:e.clientX,y:e.clientY,ox:N.offsetX,oy:N.offsetY},D.setPointerCapture?.(e.pointerId),ie.classList.add(`is-dragging`))}),D.addEventListener(`pointermove`,e=>{if(!L||L.id!==e.pointerId||!M)return;let t=Math.max(1,D.clientWidth||196);N=w(M.width,M.height,{zoom:N.zoom,offsetX:L.ox+(e.clientX-L.x)/t,offsetY:L.oy+(e.clientY-L.y)/t}),P()});let we=e=>{!L||e&&L.id!==e.pointerId||(L=null,ie.classList.remove(`is-dragging`))};D.addEventListener(`pointerup`,we),D.addEventListener(`pointercancel`,we),D.addEventListener(`wheel`,e=>{if(!M)return;e.preventDefault();let t=e.deltaY<0?.1:-.1;N=w(M.width,M.height,{...N,zoom:N.zoom+t}),P()},{passive:!1}),ae.addEventListener(`input`,()=>{M&&(N=w(M.width,M.height,{...N,zoom:Number(ae.value)}),P())});for(let t of e.querySelectorAll(`[data-zoom-step]`))t.addEventListener(`click`,()=>{M&&(N=w(M.width,M.height,{...N,zoom:N.zoom+Number(t.dataset.zoomStep)}),P())});return e.querySelector(`[data-crop-reset]`).addEventListener(`click`,()=>{M&&(N={zoom:1,offsetX:0,offsetY:0},P())}),k.addEventListener(`click`,async()=>{if(k.disabled||!n.current())return;let e=_(t.value);if(!e.ok){K(f,e.error),l(t),t.focus();return}let a=S(h.value);if(!a.ok)K(y,a.error),l(h),h.focus();else{K(ue,``),G(k,!0,`保存中…`);try{let t=j;M&&(t={kind:`image`,src:ce(M.img,M.width,M.height,N).dataUrl});let o=await ge({displayName:e.value,avatar:t,authorUrl:a.value},{expectedUserId:n.id,stillCurrent:n.current,user:B.user,revision:r.profileRevision});if(!n.current())return;B.user=o.user,gn(),document.dispatchEvent(new CustomEvent(`community:owner-changed`,{detail:{profile:!0}})),i(o.savedTo===`server`?`已保存账号资料`:`已保存账号资料（暂存本机）`),m()}catch(e){if(!k.isConnected)return;G(k,!1,p),K(ue,e.message||`资料未保存，重试一次`),e.code===`PROFILE_CHANGED`&&Sn()}}}),ye(),be(),F(),Ce(),()=>{pe&&cancelAnimationFrame(pe)}}})}function rn({back:e}={}){let t=()=>e?e():W();Ct({name:`privacy`,labelledBy:`accountPrivacyTitle`,onEscape:t,html:`<header class="acct-modal-head"><div><h2 id="accountPrivacyTitle">账号与隐私说明</h2><p>关于邮箱验证与云端数据的存储范围。</p></div><button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave>×</button></header>
      <div class="acct-modal-body">
        <section class="acct-section">
          <div class="acct-section-head"><h3>云端存储内容</h3></div>
          <ul class="privacy-list">
            <li>邮箱的加密摘要与打码显示（如 <code>ab***@qq.com</code>）。</li>
            <li>自定义名称、头像与创作者主页（非匿名共创投稿公开展示）。</li>
            <li>收藏条目键、收藏夹、归属关系、备注，以及近 7 天压缩快照。</li>
            <li>社区绘集提交或手动认领的投稿关联关系，以及登录会话摘要。</li>
          </ul>
        </section>
        <section class="acct-section">
          <div class="acct-section-head"><h3>不存储内容</h3></div>
          <ul class="privacy-list">
            <li>明文邮箱、密码。</li>
            <li>浏览记录、搜索记录、屏蔽词、Tag 中转站与设置。</li>
          </ul>
        </section>
        <section class="acct-section">
          <div class="acct-section-head"><h3>边界说明</h3></div>
          <ul class="privacy-list">
            <li>发信服务日志会短暂记录收件地址。</li>
            <li>云端收藏未做端到端加密；如需完全离线保管，请勿登录同步并改用本地 JSON 导出。</li>
            <li>由于不存明文邮箱，原邮箱丢失时站方无法核实身份，不提供人工找回。</li>
          </ul>
        </section>
      </div>
      <footer class="acct-modal-foot"><button class="panel-action is-primary is-sm" type="button" data-leave>知道了</button></footer>`,mount(e){for(let n of e.querySelectorAll(`[data-leave]`))n.addEventListener(`click`,t)}})}let Y=null,X=null,Z=null,an=null;function on(){if(Y)return;let e=document.querySelector(`.topbar-actions`),t=e?.querySelector(`.more-wrap`);if(!e)return;Y=document.createElement(`div`),Y.className=`account-anchor-wrap`,Y.hidden=!0,Y.innerHTML=`
    <button class="account-login-pill ui-press" type="button" data-login-pill>${R.user}<span>登录</span></button>
    <button class="account-icon-btn ui-press" type="button" aria-haspopup="dialog" aria-controls="accountPopover" aria-expanded="false" aria-label="账号与同步" title="账号与同步" data-account-btn hidden>
      ${R.user}<i class="sync-dot" aria-hidden="true"></i>
    </button>
    <div id="accountPopover" class="account-popover" role="dialog" aria-label="账号概览" hidden inert></div>`,e.insertBefore(Y,t||null),an=Y.querySelector(`[data-login-pill]`),Z=Y.querySelector(`[data-account-btn]`),X=Y.querySelector(`.account-popover`),an.addEventListener(`click`,()=>q()),Z.addEventListener(`click`,e=>{e.stopPropagation(),X.hidden?sn(e.detail===0):Q({focusButton:!0})}),n([X,Z],()=>Q()),Y.addEventListener(`focusout`,e=>{e.relatedTarget&&!Y.contains(e.relatedTarget)&&Q()}),document.addEventListener(`keydown`,e=>{e.key===`Escape`&&X&&!X.hidden&&(e.preventDefault(),Q({focusButton:!0}))}),X.addEventListener(`click`,e=>{let t=e.target.closest(`[data-pop]`);if(!t)return;let n=t.dataset.pop;if(n===`sync`){if(t.disabled)return;t.disabled=!0,t.textContent=`同步中…`,z.syncNow().then(()=>{if(!X||X.hidden)return;let e=V()===`synced`;ln({flashDone:e}),e&&setTimeout(()=>{X&&!X.hidden&&ln()},1200)})}else Q({focusButton:!0}),n===`relogin`?q():n===`merge`?Ut({interactive:!0}):n===`profile`?nn():n===`account`?J(`overview`):n===`history`?J(`history`):n===`logout`&&$t()});let r=document.getElementById(`moreBtn`);if(r&&!r.querySelector(`.more-alert-dot`)){let e=document.createElement(`i`);e.className=`more-alert-dot`,e.setAttribute(`aria-hidden`,`true`),r.append(e)}}function sn(e){ln(),X.inert=!1,X.hidden=!1,Z.setAttribute(`aria-expanded`,`true`),T(),e&&X.querySelector(`button:not(:disabled)`)?.focus({preventScroll:!0})}function Q({focusButton:e=!1}={}){X&&!X.hidden&&(X.inert=!0,X.hidden=!0,Z.setAttribute(`aria-expanded`,`false`),e&&Z.focus({preventScroll:!0}))}function cn(e,{flashDone:t=!1}={}){return e===`expired`?`<button class="ap-sync-btn ui-press" type="button" data-pop="relogin">重新登录</button>`:e===`unlinked`?`<button class="ap-sync-btn ui-press" type="button" data-pop="merge">选择</button>`:e===`syncing`?`<button class="ap-sync-btn" type="button" data-pop="sync" disabled>同步中…</button>`:t?`<button class="ap-sync-btn is-done ui-press" type="button" data-pop="sync">✓ 已更新</button>`:`<button class="ap-sync-btn ui-press" type="button" data-pop="sync">${e===`error`?`重试`:`立即同步`}</button>`}function ln(e={}){if(!X)return;let t=V(),n=ht(),r=et(t),i=yt(),a=O(i,H());X.innerHTML=`
    <div class="ap-head">
      <div class="ap-identity">
        <button class="ap-profile-link ui-press" type="button" data-pop="profile" title="修改头像与名称">
          ${xt(i,{size:`md`})}
          <span class="ap-id-copy">
            <span class="${a.hasCustomName||a.hasDefaultName?`ap-name`:`ap-email`}">${f(a.primary)}</span>
            <small class="ap-id-sub">${f([a.secondary,vt()||`邮箱账号`].filter(Boolean).join(` · `))}</small>
          </span>
        </button>
        <button class="ap-edit-btn ui-press" type="button" data-pop="profile" aria-label="编辑资料" title="编辑资料">${R.edit}</button>
      </div>
      <div class="ap-sync-row is-${r}">
        <div class="ap-sync-info">
          ${tt(t)}
          <div class="ap-sync-copy"><b>${f(n.title)}</b><small>${f(n.sub)}</small></div>
        </div>
        ${cn(t,e)}
      </div>
    </div>
    <div class="ap-list">
      <button class="ap-item ui-press" type="button" data-pop="account">${R.user}<span>我的账号</span></button>
      <button class="ap-item ui-press" type="button" data-pop="history">${R.history}<span>云端历史</span></button>
      <button class="ap-item ui-press" type="button" data-pop="submissions" data-my-submissions-open>${R.submissions}<span>我的投稿</span><em data-claim-badge${ut?``:` hidden`}>${ut} 篇待认领</em></button>
    </div>
    <div class="ap-foot">
      <button class="ap-item is-muted ui-press" type="button" data-pop="logout">${R.logout}<span>退出登录</span></button>
    </div>`}function un(){if(!Y)return;Y.hidden=!B.available;let e=!!B.user||B.expired;an.hidden=e,Z.hidden=!e;let t=V();if(e){let e=yt(),n=O(e,H()),r=xt(e,{size:`sm`,showDefaultIcon:!1}),i=!!r;Z.classList.toggle(`has-avatar`,i);let a=n.effectiveName?`${n.effectiveName} · 账号与同步`:`账号与同步`;Z.title=a,Z.setAttribute(`aria-label`,a);let o=`sync-dot`+({syncing:` is-syncing`,pending:` is-pending`,unlinked:` is-pending`,error:` is-error`,expired:` is-expired`}[t]||``);Z.innerHTML=`${i?r:R.user}<i class="${o}" aria-hidden="true"></i>`}e?X.hidden||ln():Q(),document.getElementById(`moreBtn`)?.classList.toggle(`has-account-alert`,B.available&&(t===`error`||t===`expired`))}let $=null;function dn(){if($)return;let e=document.getElementById(`moreMenu`);e&&($=document.createElement(`div`),$.className=`more-group more-group-account`,$.setAttribute(`role`,`group`),$.setAttribute(`aria-label`,`账号`),$.hidden=!0,e.prepend($),$.addEventListener(`click`,e=>{let t=e.target.closest(`[data-more]`);if(!t)return;let n=t.dataset.more,r=ot()?`replace`:`push`;T(),n===`login`||n===`relogin`?q({historyMode:r}):n===`profile`?nn({historyMode:r}):n===`account`?J(`overview`,r):n===`merge`?Ut({interactive:!0}):n===`sync`&&z.syncNow()}))}function fn(){if(!$||($.hidden=!B.available,!B.available))return;if(!B.user&&!B.expired){$.innerHTML=`
      <div class="more-account-card">
        <div class="more-account-card-top"><b class="is-plain">账号与云同步</b></div>
        <small>登录后同步收藏与管理投稿。</small>
        <div class="more-account-card-actions is-single"><button class="panel-action is-primary is-sm" type="button" data-more="login">登录</button></div>
      </div>`;return}let e=V(),t=ht(),n=et(e),r=yt(),i=O(r,H()),a=e===`expired`?`<button class="more-account-sync-btn is-primary ui-press" type="button" data-more="relogin">重登</button>`:e===`unlinked`?`<button class="more-account-sync-btn is-primary ui-press" type="button" data-more="merge">合并</button>`:`<button class="more-account-sync-btn ui-press" type="button" data-more="sync">${e===`error`?`重试`:`同步`}</button>`;$.innerHTML=`
    <div class="more-account-card">
      <div class="more-account-card-top">
        <button class="more-account-id ui-press" type="button" data-more="profile" title="修改头像与名称">
          ${xt(r,{size:`sm`})}
          <span class="more-account-id-copy">
            <b${i.hasCustomName||i.hasDefaultName?` class="is-plain"`:``}>${f(i.primary)}</b>
            ${i.secondary?`<em>${f(i.secondary)}</em>`:``}
          </span>
        </button>
        ${vt()?`<span class="ap-tag">${f(vt())}</span>`:``}
      </div>
      <div class="more-account-sync is-${n}">
        <span class="more-account-card-state">${t.loader?`<span class="ui-loader" aria-hidden="true"></span>`:nt(e)}<span>${f(t.title)}</span></span>
        ${a}
      </div>
      <small>${f(t.sub)}</small>
      <div class="more-account-card-actions">
        <button class="panel-action is-sm" type="button" data-more="account">我的账号</button>
        <button class="panel-action is-sm" type="button" data-more="submissions" data-my-submissions-open>我的投稿<span data-claim-badge${ut?``:` hidden`}>${ut} 篇待认领</span></button>
      </div>
    </div>`}function pn(e){return e===`guest`||e===`expired`?()=>q():e===`error`?()=>z.syncNow():e===`unlinked`?()=>Ut({interactive:!0}):()=>J(`overview`)}function mn(e,t){e.dataset.accountBound||(e.dataset.accountBound=`1`,e.addEventListener(`click`,e=>{e.preventDefault(),t()}))}function hn(e){let t=e.dataset.accountSlot,n=B.available,r=V();if(t===`sync-pill`){if(e.hidden=!n,!n)return;let t=ht();e.className=`sync-pill ui-press ${t.pillClass}`,e.innerHTML=`${t.loader?`<span class="ui-loader" aria-hidden="true"></span>`:nt(r)}<span>${f(t.pillText)}</span>`,e.onclick=()=>pn(V())()}else if(t===`history-btn`)e.hidden=!(n&&B.user),mn(e,()=>J(`history`));else if(t===`empty-login`)e.hidden=!(n&&!B.user),mn(e,()=>q());else if(t===`empty-note`)e.textContent=n?B.user?`当前已开启云端同步，收藏后各设备保持一致。`:`未登录时收藏保存在当前浏览器；登录账号可跨设备同步。`:e.dataset.accountFallback||``;else if(t===`backup-cloud`){if(e.hidden=!n,!n)return;let t=ht(),i=et(B.user?r:`guest`),a=O(yt(),H());e.innerHTML=`
      <section class="acct-slot-bar is-${i}">
        <div class="acct-slot-lead">
          ${tt(B.user?r:`guest`)}
          <div class="acct-slot-copy">
            <h3>账号云端同步</h3>
            <p>${B.user?`${f(a.primary)} · ${f(t.title)}（${f(t.sub)}）`:`登录账号后，各设备自动保持收藏一致。`}</p>
          </div>
        </div>
        ${B.user?`<button class="panel-action is-sm" type="button" data-backup-history>查看云端历史</button>`:`<button class="panel-action is-primary is-sm" type="button" data-backup-login>登录同步</button>`}
      </section>`,e.querySelector(`[data-backup-history]`)?.addEventListener(`click`,()=>{Ot(),J(`history`)}),e.querySelector(`[data-backup-login]`)?.addEventListener(`click`,()=>{Ot(),q()})}else if(t===`settings-summary`){if(e.hidden=!n,!n)return;let t=ht(),i=!!B.user||B.expired,a=et(i?r:`guest`),o=yt(),s=O(o,H());e.innerHTML=`
      <div class="acct-slot-bar is-${a} account-settings-summary">
        <div class="acct-slot-lead">
          ${i?xt(o,{size:`md`,showDefaultIcon:!1})||tt(r):tt(`guest`)}
          <div class="acct-slot-copy">
            <h3${i&&!s.hasCustomName&&!s.hasDefaultName?` class="is-mono"`:``}>${i?f(s.primary):`登录账号`}</h3>
            <p>${i?`${vt()?f(vt())+` · `:``}${f(t.title)} · ${f(t.sub)}`:`跨设备同步收藏与管理共创投稿`}</p>
          </div>
        </div>
        <button class="panel-action is-sm${i?``:` is-primary`}" type="button" data-settings-account>${i?`管理`:`登录`}</button>
      </div>`,e.querySelector(`[data-settings-account]`).addEventListener(`click`,()=>{kt(),r===`expired`||!B.user?q():J(`overview`)})}else t===`settings-note`&&(e.hidden=!n)}function gn(){ct=!1;let e=B.available&&B.verified&&!B.expired?B.user:null;te().user?.id!==e?.id&&(ut=0),C(B.available,e,Nt,nn);let t=document.activeElement,n=t?.dataset.more,r=t?.dataset.pop;un(),fn(),n&&$?.querySelector(`[data-more="${CSS.escape(n)}"]`)?.focus({preventScroll:!0}),r&&!X?.hidden&&X?.querySelector(`[data-pop="${CSS.escape(r)}"]`)?.focus({preventScroll:!0}),ee()}async function _n(){let e=++dt,t=te().user,n=0;if(t&&N([]).length)try{let e=await pe({expectedUserId:t.id});n=N(e).length}catch{}if(e===dt){ut=n;for(let e of document.querySelectorAll(`[data-claim-badge]`))e.hidden=!n,e.textContent=`${n} 篇待认领`}}function vn(){ct||(ct=!0,requestAnimationFrame(gn))}function yn(e){B.available=e;try{sessionStorage.setItem(it,e?`1`:`0`)}catch{}vn()}function bn(){return new Promise(e=>{typeof requestIdleCallback==`function`?requestIdleCallback(()=>e(),{timeout:4e3}):setTimeout(e,1500)})}async function xn(){let e=A();e&&(B.lastEmail=e.emailMasked||``,B.lastUid=e.uid??null);let t=B.user,n=null;try{n=sessionStorage.getItem(it)}catch{}if(!e&&n===`0`)yn(!1);else if(!e&&n===`1`?yn(!0):e||await bn(),B.user===t)try{let n=await k();if(B.user!==t)return;yn(!0),n?(B.user=n,B.verified=!0,B.expired=!1,vn(),await Ut({interactive:!1})):e&&(B.expired=!0,vn())}catch(n){if(B.user!==t||n.code===`ACCOUNT_CHANGED`)return;if(n.code===`UNAVAILABLE`){yn(!1);return}e&&(B.user={...bt(e),createdAt:0},B.verified=!1,yn(!0),z.start({userId:e.id}).catch(()=>{}))}}function Sn(){if(mt||!B.verified||B.expired||!Number.isSafeInteger(B.user?.profileRevision))return mt;let e=_t();return e?mt=k({passive:!0}).then(t=>{e.current(!0)&&(t?t.id===e.id&&t.profileRevision>B.user.profileRevision&&(B.user=t,vn()):(B.expired=!0,vn()))}).catch(()=>{}).finally(()=>{mt=null}):null}function Cn(e){if(e.key===`fadian-account-profile-v1`){B.user&&(B.user=D(B.user),gn());return}if(e.key!==`fadian-account-hint`)return;let t=A();B.user&&B.user.id!==t?.id&&(++pt,z.stop(),B.user=null,B.verified=!1,B.expired=!1,Q(),W(),gn()),t&&(!B.verified||!B.user||B.user.emailMasked!==t.emailMasked)?k({passive:!0}).then(e=>{e&&e.id===t.id&&A()?.id===e.id&&(B.user=e,B.verified=!0,B.expired=!1,yn(!0),Ut({interactive:!1}))}).catch(()=>{}):t?.profileRevision>B.user?.profileRevision&&Sn()}async function wn({getCodexes:e}={}){B.started||document.body.classList.contains(`local-edition`)||(B.started=!0,typeof e==`function`&&(B.getCodexes=e),on(),dn(),ie(hn),z.subscribe(e=>{st=e,e.state===`signed-out`&&B.user&&(B.expired=!0),vn()}),window.addEventListener(`storage`,Cn),document.addEventListener(`visibilitychange`,()=>{document.visibilityState===`visible`&&Sn()}),document.addEventListener(`account:changed`,_n),document.addEventListener(`community:receipts-changed`,_n),window.addEventListener(`online`,()=>{B.user&&!B.verified?xn():(vn(),Sn())}),window.addEventListener(`offline`,vn),setInterval(()=>{B.user&&vn()},6e4),await xn())}export{wn as setupAccountUi};

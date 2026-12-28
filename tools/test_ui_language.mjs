// 离线验证语言加载和原文边界。与站内账号、统计和写入接口无关。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { uiPacks } from '../admin-ui/ui-packs.mjs';
import { activateUi, fillUi, hasUiGroup, isKorean, labelUi, loadUiGroup, t, uiCount, uiLocale, uiMsg } from '../site/assets/app/ui-language.js';
import { uiServiceMessage } from '../site/assets/app/ui-service-message.js';
import { panelLanguage } from '../submissions-ui/src/panel-language.js';

const root = new URL('../site/', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('assets/dist.json', root), 'utf8'));
const assets = fileURLToPath(new URL('assets/', root));
const { ui, files } = uiPacks(assets);
assert.deepEqual(ui, manifest.ui);
const [,attrs,source] = html.match(/<script id="uiLocale"([^>]*)>([\s\S]+?)<\/script>/);
const dataset = Object.fromEntries([...attrs.matchAll(/\bdata-(\w+)="([^"]+)"/g)].map(([,key,value]) => [key,value]));
const baseWords = JSON.parse(files[ui.base]);
for (const [group,file] of Object.entries(ui)) {
  assert.equal(dataset[group], 'assets/dist/' + file);
  assert.equal(readFileSync(new URL(dataset[group],root),'utf8'), files[file]);
}
function launch(saved, response, navigator = {}) {
  const calls = [];
  const env = {
    URL, navigator, window: {}, document: { currentScript: { dataset }, baseURI: 'https://local.invalid/', documentElement: { lang: 'zh-CN' } },
    localStorage: { getItem(key) {
      assert.equal(key,'fadian-ui-locale');
      if (saved === 'blocked') throw Error('storage blocked');
      return saved;
    } },
    async fetch(url,options) {
      calls.push({url:url.href,priority:options.priority});
      const file=url.pathname.split('/').pop();
      return {ok:true,json:async () => response ? response(file, calls.length) : JSON.parse(files[file])};
    },
  };
  vm.runInNewContext(source,env);
  return {loader:env.window.__atlasUi,doc:env.document,calls};
}
for (const pref of [undefined,'zh-CN','ko-KR','invalid','blocked']) {
  const {calls,doc}=launch(pref);
  assert.deepEqual(calls,[]);
  assert.equal(doc.documentElement.lang,'zh-CN');
}
// 首页和独立错误页都只读取首选语言。手动选择优先，自动模式不写回检测结果。
const missingHtml = readFileSync(new URL('404.html', root), 'utf8');
const missingPage = missingHtml.match(/<script>\s*\/\* 用 textContent[\s\S]*?<\/script>/)[0].slice(8,-9);
for (const [saved, languages, language, mode, expected] of [
  [null, ['ko-KR','zh-CN'], 'zh-CN', 'auto', 'ko'],
  ['invalid', ['KO'], '', 'auto', 'ko'],
  ['auto', ['en-US','ko-KR'], 'ko-KR', 'auto', 'zh-CN'],
  ['blocked', [], 'ko-KR', 'auto', 'ko'],
  [null, [], 'ko', 'auto', 'ko'],
  [null, ['kok-IN'], '', 'auto', 'zh-CN'],
  ['zh-CN', ['ko-KR'], 'ko', 'zh-CN', 'zh-CN'],
  ['ko', ['zh-CN'], 'zh-CN', 'ko', 'ko'],
]) {
  const nav = {languages, language};
  const c = launch(saved, null, nav);
  assert.equal(c.loader.mode,mode);
  assert.equal(c.doc.documentElement.lang,expected);
  assert.equal(c.calls.length,Number(expected==='ko'));
  if (expected==='ko') assert.ok(await c.loader.requested);
  const node={replaceChildren(){}};
  const errorDoc={documentElement:{lang:'zh-CN'},querySelector:()=>node,getElementById:()=>node,createElement:()=>node};
  vm.runInNewContext(missingPage,{document:errorDoc,navigator:nav,location:{},localStorage:{getItem(){
    if(saved==='blocked') throw Error('blocked');
    return saved;
  }}});
  assert.equal(errorDoc.documentElement.lang,expected);
}
assert.ok(!html.includes('id="languageMenu"'));
assert.ok(html.indexOf('id="themeControl"')<html.indexOf('id="languageBox"') && html.indexOf('id="languageBox"')<html.indexOf('id="fontControl"'));
const {loader,calls}=launch('ko');
const first=loader.load('base');
assert.equal(first,loader.load('base'));
const words=await first;
assert.equal(calls.length,1);
assert.equal(calls[0].priority,'low');
assert.equal(words['设置'],baseWords['设置']);
assert.equal(Object.getPrototypeOf(words),null);
assert.ok(!Object.hasOwn(words,'_ui'));
const incomplete={...baseWords}; delete incomplete['收藏'];
const malformed=[null,[],{},'<html>',incomplete,JSON.parse(files[ui.account]),{...baseWords,'设置':'<i>bad</i>'}];
for (const bad of malformed) {
  const c=launch('ko',(_,n)=>n===1?bad:{...baseWords});
  assert.equal(await c.loader.load('base'),null);
  assert.equal(c.loader.base,undefined);
  assert.ok(await c.loader.load('base'));
  assert.equal(c.calls.length,2);
}
assert.equal(uiLocale(),'zh-CN');
assert.equal(t('收藏'),'收藏');
assert.equal(panelLanguage('account').uiText('取消'),'取消');
const nodes={languageStatus:{},languageBox:{querySelector(){return nodes.languageStatus;},querySelectorAll(){return [];}}};
globalThis.document={
  title:'保留页面标题',
  documentElement:{lang:'ko'},
  getElementById(id){return nodes[id];},
  querySelectorAll(){return [];},
};
globalThis.__atlasUi=loader;
const hub=loadUiGroup('hub');
assert.equal(hasUiGroup('hub'),false);
activateUi();
await hub;
assert.equal(hasUiGroup('hub'),true);
assert.equal(isKorean(),true);
assert.equal(uiLocale(),'ko-KR');
assert.equal(document.title,'保留页面标题');
assert.notEqual(t('收藏'),t('收藏','add'));
assert.equal(t('缺译保持原文'),'缺译保持原文');
const sample='입력「任意文本」 <tag> $& {0}';
words['双参数 {0} {1}']='{1} 뒤 {0}';
assert.equal(uiMsg('双参数 {0} {1}',sample,12),'12 뒤 '+sample);
assert.equal(fillUi('{0} {1}',sample,0),sample+' 0');
for (const n of [0,1,12,99999]) assert.ok(uiCount('{count} 条受限',n).includes(String(n)));
assert.equal(uiServiceMessage(sample),sample);
words['剩余 {0} 次']='{0}회 남음';
assert.equal(uiServiceMessage('剩余 17 次'),'17회 남음');
const child={nodeType:3,data:'  设置  '};
const button={value:'设置',childNodes:[child],attr:{'aria-label':'设置',title:sample},
 getAttribute(k){return this.attr[k];},setAttribute(k,v){this.attr[k]=v;}};
labelUi({querySelectorAll(){return [button];}},'[data-ui]',words);
assert.equal(child.data,'  '+t('设置')+'  ');
assert.equal(button.attr['aria-label'],t('设置'));
assert.equal(button.attr.title,sample);
assert.equal(button.value,'设置');
const fallback=panelLanguage('account');
assert.equal(fallback.uiText('取消'),'取消');
await loadUiGroup('account');
assert.equal(panelLanguage('account').uiText('取消'),t('取消'));
assert.equal(fallback.uiText('取消'),'取消');
const n=calls.length;
await loadUiGroup('account');
assert.equal(n,calls.length);
assert.equal(calls.length,3);
console.log('PASS UI language packs, startup, retry, fallback, interpolation, data and panel isolation');

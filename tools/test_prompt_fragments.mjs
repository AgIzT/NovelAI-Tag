import assert from 'node:assert/strict';
import { tokenizePrompt, serializeSelection, splitDraft } from '../site/assets/app/prompt-fragments.js';
import { naiToSd } from '../site/assets/app/nai-sd.js';

const rawPieces = raw => tokenizePrompt(raw).map(piece => piece.raw);
assert.deepEqual(rawPieces('backpack, gloves， blue sky\nforest'), ['backpack', 'gloves', 'blue sky', 'forest']);
assert.deepEqual(rawPieces('1.2::backpack, gloves::'), ['1.2::backpack::', '1.2::gloves::']);
assert.deepEqual(rawPieces('{{red hair, blue eyes}}'), ['{{red hair}}', '{{blue eyes}}']);
assert.deepEqual(rawPieces('[forest, blue sky]'), ['[forest]', '[blue sky]']);
assert.deepEqual(rawPieces('(backpack, gloves:1.25)'), ['(backpack:1.25)', '(gloves:1.25)']);
assert.deepEqual(rawPieces('1.2::{backpack, [gloves, beanie]}::'), [
  '1.2::{backpack}::', '1.2::{[gloves]}::', '1.2::{[beanie]}::',
]);
assert.deepEqual(rawPieces('1.2::1.3::backpack, gloves::::'), [
  '1.2::1.3::backpack, gloves::::',
]);
assert.equal(tokenizePrompt('1.2::{1.3::backpack, gloves::}::')[0].opaque, true);
assert.equal(serializeSelection('1.2::{backpack, gloves}::', ['p1']), '1.2::{gloves}::');
assert.equal(naiToSd(serializeSelection('1.2::{backpack, gloves}::', ['p1'])), '((gloves:1.05):1.2)');
assert.deepEqual(rawPieces('blue sky, [forest:city:0.5]'), ['blue sky', '[forest:city:0.5]']);
assert.equal(tokenizePrompt('[forest:city:0.5]')[0].opaque, true);
assert.deepEqual(rawPieces('blue sky, (forest|city)'), ['blue sky', '(forest|city)']);
assert.deepEqual(rawPieces('forest, 1.2::backpack, gloves'), ['forest', '1.2::backpack, gloves']);
assert.deepEqual(rawPieces('{backpack, gloves]'), ['{backpack, gloves]']);
assert.deepEqual(rawPieces('prefix {backpack, gloves}'), ['prefix {backpack, gloves}']);
assert.deepEqual(rawPieces('label\\, variant, sky'), ['label\\, variant', 'sky']);
assert.deepEqual(rawPieces('"blue sky, sunlight", forest'), ['"blue sky, sunlight"', 'forest']);
assert.deepEqual(rawPieces('{}'), ['{}']);
assert.deepEqual(rawPieces(',,\n'), []);
assert.deepEqual(rawPieces(', forest,'), ['forest']);

const source = '  {{red_hair, blue eyes}}, forest\n';
const pieces = tokenizePrompt(source);
assert.equal(pieces[0].key, 'red hair');
assert.equal(serializeSelection(source, [pieces[1].id]), '{{blue eyes}}');
assert.equal(serializeSelection(source, pieces.map(piece => piece.id)), source);
assert.equal(serializeSelection(source, []), '');
assert.equal(naiToSd(serializeSelection('{{red hair, blue eyes}}', ['p1'])), '(blue eyes:1.103)');
assert.equal(serializeSelection('forest, forest', ['p1']), 'forest');
assert.equal(new Set(tokenizePrompt('forest, forest').map(piece => piece.id)).size, 2);
assert.equal(tokenizePrompt('{-1.2::rain, fog::}')[1].negative, true);
assert.equal(serializeSelection('{-1.2::rain, fog::}', ['p1']), '{-1.2::fog::}');

/* 已确认的前缀可选；异常尾段不按内部逗号猜拆，复制保留原权重与异常标记。 */
const weightedPrefix = '1.2::{backpack, [gloves, beanie]}::, {blue sky';
assert.deepEqual(rawPieces(weightedPrefix), [
  '1.2::{backpack}::', '1.2::{[gloves]}::', '1.2::{[beanie]}::', '{blue sky',
]);
assert.equal(serializeSelection(weightedPrefix, ['p1']), '1.2::{[gloves]}::');
assert.equal(tokenizePrompt(weightedPrefix).at(-1).opaque, true);
for (const [text, expected] of [
  ['forest, [backpack}, gloves, blue sky', ['forest', '[backpack}, gloves, blue sky']],
  ['forest, "backpack, gloves, blue sky', ['forest', '"backpack, gloves, blue sky']],
  ['"blue sky, sunlight", {forest', ['"blue sky, sunlight"', '{forest']],
  ['label\\, variant, {forest', ['label\\, variant', '{forest']],
  ['1.2::{backpack, gloves', ['1.2::{backpack, gloves']],
  ['forest, }', ['forest', '}']],
  ['::bad::, forest', ['::bad::, forest']],
]) {
  assert.deepEqual(rawPieces(text), expected, `recover only confirmed prefix: ${text}`);
  assert.equal(tokenizePrompt(text).at(-1).opaque, true);
}

/* 社区图包词条的异常尾段，复现选择 tag 整段降级。 */
const affected = '1.5:: artist:ask (askzy) ::, 1girl, -1:: character background, multiple views ::, '
  + '::-1::thick eyebrows::, ::-2::featureless black, pitch black, deep black::, no text, professional illustration';
const affectedPieces = tokenizePrompt(affected);
assert.deepEqual(affectedPieces.map(piece => piece.raw), [
  '1.5::artist:ask (askzy)::', '1girl', '-1::character background::', '-1::multiple views::',
  '::-1::thick eyebrows::, ::-2::featureless black, pitch black, deep black::, no text, professional illustration',
]);
assert.equal(affectedPieces.at(-1).opaque, true);
assert.equal(affectedPieces[2].negative, true);
assert.equal(serializeSelection(affected, ['p0']), '1.5::artist:ask (askzy)::');
assert.equal(serializeSelection(affected, ['p2']), '-1::character background::');
assert.equal(serializeSelection(affected, ['p4']), affectedPieces.at(-1).raw);
const exactSource = ` \t{{red_hair, blue eyes}}，\r\n forest, ${affected}\n `;
assert.deepEqual(
  Buffer.from(serializeSelection(exactSource, tokenizePrompt(exactSource).map(piece => piece.id))),
  Buffer.from(exactSource),
  '完整选择必须逐字节返回原文（空白、全角逗号、换行、异常标记均保留）',
);

assert.deepEqual(splitDraft(', blue sky, soft lighting'), { committed: ['blue sky'], tail: ' soft lighting' });
assert.deepEqual(splitDraft('forest，gloves\n'), { committed: ['forest', 'gloves'], tail: '' });
assert.deepEqual(splitDraft('1.2::backpack, gloves::,sunlight'), {
  committed: ['1.2::backpack, gloves::'], tail: 'sunlight',
});
assert.deepEqual(splitDraft('{{red hair, blue eyes}}, (forest, sunlight:1.2),'), {
  committed: ['{{red hair, blue eyes}}', '(forest, sunlight:1.2)'], tail: '',
});
assert.deepEqual(splitDraft('forest, {backpack, gloves'), { committed: ['forest'], tail: ' {backpack, gloves' });
assert.deepEqual(splitDraft('forest, [backpack}, gloves,'), { committed: ['forest'], tail: ' [backpack}, gloves,' });
// 真正的服务端分段 → 公共列表码点 → 主站阅读与选词，不能再按同名词合并位置。
import { segmentPrompt } from '../functions/_zh-prompts.js';
import { communityField } from '../site/assets/app/community-zh.js';
import { splitPromptPieces, lookupTagZh } from '../site/assets/app/tag-zh-core.js';
function aligned(text,translations) {
  const rows = segmentPrompt(text).map(({start,end,type},i)=>[start,end,Number(type==='sentence'),'m',translations[i]]);
  const field = communityField({zh:[[[0],'positive',rows]]},0,'positive',text);
  assert.ok(field);
  const read = splitPromptPieces(text,field);
  assert.equal(read.map(p=>p.lead+p.text+p.sep).join(''),text);
  const select = tokenizePrompt(text,field);
  for(const parts of [read,select]) assert.deepEqual(parts.filter(p=>p.hit).map(p=>p.hit.zh),translations,text);
  assert.equal(serializeSelection(text,select.map(p=>p.id),select),text);
  return {read,select};
}
aligned('🌦，delta, delta, rain. snow.', ['三角洲','希腊字母','雨','雪']);
aligned('carlotta_(wuthering_waves), (blue eyes:1.2)', ['珂莱塔','蓝瞳']);
{
  const text='night, As the train leaves, the light fades. The sun rises. blue eyes';
  const {select}=aligned(text,['夜','列车离开时，灯光变暗。','太阳升起。','蓝瞳']);
  assert.equal(serializeSelection(text,['p1','p2'],select),'As the train leaves, the light fades. The sun rises.');
  assert.equal(serializeSelection(text,['p0','p2'],select),'night, The sun rises.');
}
{
  const text='-1.2::rain, The rain falls, sky::, blue eyes';
  const {read,select}=aligned(text,['雨','雨落下','天空','蓝瞳']);
  assert.deepEqual(read.filter(p=>p.hit).map(p=>p.weight),[-1.2,-1.2,-1.2,null]);
  assert.deepEqual(select.map(p=>p.negative),[true,true,true,false]);
  assert.equal(serializeSelection(text,['p1'],select),'-1.2::The rain falls::');
}
{
  const raw='rain, {sky, fog';
  const field=communityField({zh:[[[0],'positive',[[0,4,0,'d','雨'],[6,10,0,'d','天空'],[12,15,0,'d','雾']]]]},0,'positive',raw);
  const grouped=tokenizePrompt(raw,field);
  assert.equal(grouped.length,2,'损坏尾段不能拆开复制');
  assert.equal(serializeSelection(raw,['p1'],grouped),'{sky, fog');
  assert.deepEqual(grouped[1].group.map(p=>p.hit.zh),['天空','雾']);
}
{
  // 断句在括号内结束时，范围可以含外层倍率，不可把末尾符号当成另一个译词。
  const text='-1.5::light (blue sky, rain!)::, snow';
  const rows=segmentPrompt(text).map(({start,end,type},i)=>[start,end,Number(type==='sentence'),'a','词'+i]);
  const field=communityField({zh:[[[0],'positive',rows]]},0,'positive',text);
  const select=tokenizePrompt(text,field);
  assert.equal(select.length,2);
  assert.deepEqual(select[0].group.map(r=>r.hit.zh),['词0','词1']);
  assert.ok(select[0].group.every(r=>r.weight===-1.5));
  assert.equal(serializeSelection(text,['p0'],select),'-1.5::light (blue sky, rain!)::');
}
const corrected={source:'m',zh:'本处释义'},coreGlossary=[{m:new Map([['name','专名']])}];
assert.equal(lookupTagZh(coreGlossary,'name',{source:'a',zh:'旧机翻'}).zh,'专名');
assert.equal(lookupTagZh(coreGlossary,'name',corrected),corrected);
assert.equal(communityField({zh:[[[0],'positive',[[0,5,0,'a','错误']]]]},0,'positive','a'),null);
console.log('prompt fragments: selection weights, opaque syntax and draft boundaries passed');

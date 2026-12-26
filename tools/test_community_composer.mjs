import assert from 'node:assert/strict';
import { addSubmissionTags } from '../site/assets/community/submission-tags.js';
import { needsModelChoice } from '../site/assets/community/compose-core.js';
import { extractTextParams, paramsFromFields } from '../functions/_params_core.js';
import { canPickModel, encodeSubmissionPreview, homepage, imageDraft, parseSubmissionTags, pickModel, sensitiveHint, submissionBody, suggestCategory, toggleSubmissionTag } from '../site/assets/community/compose-core.js';
import { COMMUNITY_CATEGORIES, COMMUNITY_PRESET_TAGS, normalizeCommunityCategory, resolveCommunityCategory } from '../site/assets/community/constants.js';
import { categoryReason, modelOptions, sourceLabel } from '../site/assets/community/compose-display.js';

const fields = {
  Software:'NovelAI', Source:'NovelAI Diffusion V4.5 Full',
  Comment:JSON.stringify({
    v4_prompt:{caption:{base_caption:'portrait',char_captions:[{char_caption:'first'}, {}]}},
    v4_negative_prompt:{caption:{base_caption:'grain',char_captions:[{}, {}, {char_caption:'third negative only'}]}},
  }),
};
const expected = {
  prompt:'portrait', negative:'grain', source:'NovelAI', model:'NAI v4.5',
  characterPrompts:[{label:'char1',prompt:'first',negative:''},{label:'char3',prompt:'',negative:'third negative only'}],
};
assert.deepEqual(paramsFromFields(fields),expected);
assert.equal(paramsFromFields({...fields,Source:'NovelAI'}).model,'NAI');
assert.equal(paramsFromFields({...fields,Source:'NovelAI Diffusion V5 Full'}).model,'NAI v5');
assert.equal(paramsFromFields({workflow:'{"nodes":[]}'}).source,'ComfyUI');
assert.equal(paramsFromFields({
  Software:'NovelAI',
  Comment:JSON.stringify({prompt:'portrait',width:832,height:1216,request_type:'NativeInfillingRequest'}),
},{width:832,height:1216}).derived,'inpaint');
assert.equal(paramsFromFields({
  Software:'NovelAI',
  Comment:JSON.stringify({prompt:'portrait',width:832,height:1216,request_type:'Img2ImgRequest'}),
},{width:1467,height:2144}).derived,'inpaint');
assert.equal(paramsFromFields({
  Software:'NovelAI',
  Comment:JSON.stringify({prompt:'portrait',width:832,height:1216,request_type:'PromptGenerateRequest'}),
},{width:1664,height:2432}).derived,'upscale');
assert.equal(paramsFromFields({
  Software:'NovelAI',
  Comment:JSON.stringify({prompt:'portrait',width:832,height:1216,request_type:'PromptGenerateRequest'}),
},{width:640,height:936}).derived,undefined);
assert.equal(paramsFromFields({
  Software:'NovelAI',
  Comment:JSON.stringify({prompt:'',uc:'lowres',width:832,height:1216}),
},{width:832,height:1216}),null);

function tiffUserComment(comment) {
  const text = Buffer.concat([Buffer.from('ASCII\0\0\0'),Buffer.from(comment)]);
  const tiff = Buffer.alloc(26 + text.length);
  tiff.write('II'); tiff.writeUInt16LE(42,2); tiff.writeUInt32LE(8,4);
  tiff.writeUInt16LE(1,8); tiff.writeUInt16LE(0x9286,10); tiff.writeUInt16LE(7,12);
  tiff.writeUInt32LE(text.length,14); tiff.writeUInt32LE(26,18); text.copy(tiff,26);
  return tiff;
}
function exifJpeg(tiff) {
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const jpeg = Buffer.alloc(exif.length + 8);
  jpeg.writeUInt16BE(0xffd8); jpeg.writeUInt16BE(0xffe1,2); jpeg.writeUInt16BE(exif.length+2,4);
  exif.copy(jpeg,6); jpeg.writeUInt16BE(0xffd9,jpeg.length-2);
  return jpeg;
}
function exifWebp(tiff) {
  const webp = Buffer.alloc(20 + tiff.length); webp.write('RIFF'); webp.writeUInt32LE(webp.length-8,4);
  webp.write('WEBPEXIF',8); webp.writeUInt32LE(tiff.length,16); tiff.copy(webp,20);
  return webp;
}
function exifPng(tiff, text = []) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type,4);
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1); ihdr.writeUInt32BE(1,4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR',ihdr),
    ...text.map(([key, value]) => chunk('tEXt', Buffer.from(`${key}\0${value}`, 'latin1'))),
    chunk('eXIf',tiff), chunk('IEND',Buffer.alloc(0))]);
}
const read = bytes => extractTextParams(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
const naiTiff = tiffUserComment(JSON.stringify(fields));
for (const bytes of [exifJpeg(naiTiff),exifWebp(naiTiff)]) assert.deepEqual(await read(bytes),{...expected,via:'exif'});

// UserComment 是通用字段：截图、修图 App 写的内容不是生成参数，不能标成原图参数
const appJson = JSON.stringify({data:{pictureId:'7f97',appversion:'11.9.0',os:'android',product:'retouch'}});
for (const comment of [appJson,'Screenshot','tree, sky\nNegative prompt: blur']) {
  const tiff = tiffUserComment(comment);
  for (const bytes of [exifJpeg(tiff),exifWebp(tiff),exifPng(tiff)]) assert.equal(await read(bytes),null,comment);
}
const infotext = 'tree, sky\nNegative prompt: blur\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 1, Size: 832x1216';
const webuiTiff = tiffUserComment(infotext);
const webui = {prompt:'tree, sky',negative:'blur',source:'SD-WEBUI',model:'本地模型',characterPrompts:[]};
for (const bytes of [exifJpeg(webuiTiff),exifWebp(webuiTiff)]) assert.deepEqual(await read(bytes),{...webui,via:'exif'});
assert.deepEqual(await read(exifPng(webuiTiff)),{...webui,via:'text'});
// PNG 自带的 parameters 文本块照旧；截图 eXIf 不影响它
assert.deepEqual(await read(exifPng(tiffUserComment('Screenshot'),[['parameters',infotext]])),{...webui,via:'text'});

const thumbs = new Blob(['thumbnail'],{type:'image/jpeg'});
const sample = new File(['metadata sample'],'sample.webp',{type:'image/webp'});
const item = {...imageDraft(sample,expected), file:sample, blob:thumbs, width:10,height:12};
const body = submissionBody([item],{requestKey:item.requestKey,consent:true,refEntry:{codexId:'book',entryId:'id',title:'作品'}});
assert.equal(body.get('images').name,'1.jpg');
assert.equal(body.get('consent'),'1'); assert.equal(body.has('allowCodex'),false);
assert.equal(body.get('requestKey'),item.requestKey);
assert.deepEqual(JSON.parse(body.get('imagesMeta'))[0].characterPrompts,expected.characterPrompts);
assert.equal(body.get('originals').name,'1.webp');
const preview = await encodeSubmissionPreview({ toBlob(callback, type, quality) {
  assert.equal(type, 'image/webp');
  assert.equal(quality, 0.8);
  callback(new Blob(['compressed'], { type }));
} });
const webpBody = submissionBody([{ ...item, blob: preview }], { requestKey: item.requestKey });
assert.equal(webpBody.get('images').name, '1.webp');
assert.equal(webpBody.get('images').type, 'image/webp');
assert.equal(await webpBody.get('originals').text(), 'metadata sample');
const fallbackRequests = [];
const fallback = await encodeSubmissionPreview({ toBlob(callback, type, quality) {
  fallbackRequests.push([type, quality]);
  callback(type === 'image/webp' ? new Blob(['unsupported'], { type: 'image/png' }) : thumbs);
} });
assert.deepEqual(fallbackRequests, [['image/webp', 0.8], ['image/jpeg', 0.85]]);
assert.equal(fallback, thumbs);
// 读到模型的不能改；读不到的由作者选，只认名单里的
pickModel(item, 'Anima');
assert.equal(item.model, 'NAI v4.5');
assert.equal(needsModelChoice(item), false, '已识别的模型不需要再选');
const unread = { ...imageDraft(new File(['sample'], 'snap.png'), null), file: new File(['sample'], 'snap.png'), blob: thumbs };
const metaOf = one => JSON.parse(submissionBody([one], { requestKey: one.requestKey }).get('imagesMeta'))[0];
assert.equal(canPickModel(unread), true);
assert.equal(needsModelChoice(unread), true);
assert.equal('modelBy' in metaOf(unread), false, '不选就不带');
pickModel(unread, '');
assert.equal(needsModelChoice(unread), false, '主动选择不指定后可以提交');
assert.equal(metaOf(unread).model, '');
assert.equal('modelBy' in metaOf(unread), false);
assert.equal('modelUnspecified' in metaOf(unread), false, '选择状态只存在草稿里');
pickModel(unread, 'Krea2');
assert.equal(needsModelChoice(unread), false);
assert.deepEqual([metaOf(unread).model, metaOf(unread).modelBy], ['Krea2', 'author']);
pickModel(unread, 'made up');
assert.equal(unread.model, '');
assert.equal(needsModelChoice(unread), true, '无效模型不能视为主动选择不指定');
// 只认出是本地出图、认不出底模的，也由作者选；不指定时仍算本地模型
const upscaled = { prompt: 'a', negative: '', source: 'ComfyUI', via: 'text', model: '本地模型', characterPrompts: [] };
const vague = { ...unread, ...imageDraft(unread.file, upscaled), modelUnspecified: false };
assert.deepEqual([canPickModel(vague), needsModelChoice(vague)], [true, true]);
pickModel(vague, '');
assert.deepEqual([needsModelChoice(vague), metaOf(vague).model, metaOf(vague).modelBy], [false, '本地模型', undefined]);
pickModel(vague, '本地模型');
assert.deepEqual([metaOf(vague).model, metaOf(vague).modelBy], ['本地模型', undefined]);
pickModel(vague, 'Krea2');
assert.deepEqual([metaOf(vague).model, metaOf(vague).modelBy], ['Krea2', 'author']);
const animaMeta = { prompt: 'a', negative: '', source: 'ComfyUI', via: 'text', model: 'Anima', checkpoint: 'Anima Base v1.0', characterPrompts: [] };
assert.equal(metaOf({ ...unread, ...imageDraft(unread.file, animaMeta) }).checkpoint, 'Anima Base v1.0');
assert.equal(sourceLabel(animaMeta), 'Anima · Anima Base v1.0 · PNG 文本块');
assert.equal(sourceLabel({ source: 'ComfyUI', model: '本地模型', via: 'text' }), '本地模型 · ComfyUI · PNG 文本块');
assert.match(modelOptions('Krea2'), /^<option value="">不填<\/option><optgroup label="NovelAI">.*<option value="Krea2" selected>Krea2<\/option>/);

const plain = imageDraft(new File(['sample'],'snap.png'),null,{prompt:'cloud',negative:'rain'});
assert.deepEqual([plain.prompt,plain.negative,plain.model],['cloud','rain','']);
assert.equal(suggestCategory('forest, sky'),'场景氛围');
assert.equal(suggestCategory('from above, 1girl'), '构图动作');
assert.equal(suggestCategory('running, 1girl'), '构图动作');
assert.equal(suggestCategory('blue dress, 1girl'), '服装穿搭');
assert.equal(suggestCategory('1.4::artist:a::, 0.8::artist:b::, artist:c, masterpiece, best quality, year 2026, 1girl, solo'), '画风');
assert.equal(suggestCategory('artist:a, artist:b, artist:c, 1girl, blue dress, snowy street, cafe window, warm lighting, coffee cup, scarf, breath vapor, twilight, bokeh, snowing, winter coat, smile'), '整图分享', '完整成图即使带 3+ 画师串也不误推画风');
assert.equal(suggestCategory('artist:a, artist:b, artist:c, masterpiece', [{ label: 'char1', prompt: '1girl, smile', negative: '' }]), '整图分享', '带角色分栏的成图默认留给作者自选');
assert.equal(suggestCategory('2girls, a vibrant painterly anime illustration with soft lighting captured from above wearing a dress'), '整图分享', '自然语言长句不被零散词误猜');
assert.deepEqual(COMMUNITY_CATEGORIES, ['整图分享', '画风', '构图动作', '场景氛围', '服装穿搭']);
assert.deepEqual(COMMUNITY_PRESET_TAGS, ['同人二创', '纯画师串', '海报分格', '玩梗趣图', '美食静物', 'OC人设']);
for (const [legacy, expected] of [
  ['随手分享', '整图分享'], ['人物', '整图分享'], ['角色', '整图分享'],
  ['构图', '构图动作'], ['动作', '构图动作'],
  ['场景', '场景氛围'], ['背景', '场景氛围'],
  ['服装', '服装穿搭'], ['穿搭', '服装穿搭'],
  ['画风', '画风'],
]) {
  assert.equal(resolveCommunityCategory(legacy), expected, `旧分类 ${legacy} 应映射到 ${expected}`);
  assert.equal(normalizeCommunityCategory(legacy), expected);
}
assert.equal(resolveCommunityCategory('不存在'), '');
assert.equal(normalizeCommunityCategory('不存在'), '整图分享');
assert.match(categoryReason({ prompt: 'forest, sky', characterPrompts: [] }, '场景氛围'), /按环境词推荐/);
assert.deepEqual(parseSubmissionTags('#同人二创, OC人设，同人二创, , 美食静物'), ['同人二创', 'OC人设', '美食静物']);
assert.deepEqual(addSubmissionTags('海报分格', '#海报分格，＃远山, 雨 夜 #月色'), { value: '海报分格, 远山, 雨 夜, 月色' });
assert.ok(addSubmissionTags('海报分格', '#， ,').error);
assert.ok(addSubmissionTags('', 'a'.repeat(31)).error);
assert.ok(addSubmissionTags('a,b,c,d,e,f,g', 'h,i').error);
assert.equal(addSubmissionTags('a,b,c,d,e,f,g,h', '#h').value, 'a, b, c, d, e, f, g, h');
const addedTag = toggleSubmissionTag('水彩', '同人二创', 8);
assert.deepEqual(addedTag, { tags: ['水彩', '同人二创'], value: '水彩, 同人二创', added: true, limitReached: false });
const removedTag = toggleSubmissionTag(addedTag.value, '同人二创', 8);
assert.deepEqual(removedTag, { tags: ['水彩'], value: '水彩', added: false, limitReached: false });
const cappedTag = toggleSubmissionTag('a,b,c,d,e,f,g,h', '同人二创', 8);
assert.equal(cappedTag.limitReached, true);
assert.equal(cappedTag.tags.length, 8);
assert.equal(sensitiveHint('forest',[{prompt:'nsfw'}]),true);
assert.equal(homepage('javascript:alert(1)'),''); assert.equal(homepage('https://name:pass@example.org/'),'');
assert.equal(homepage('https://example.org'),'https://example.org/');
console.log('community composer: PASS structured roles, model evidence, NAI JPEG/WebP EXIF, non-generation EXIF ignored, multipart, consent, fallback and homepage');

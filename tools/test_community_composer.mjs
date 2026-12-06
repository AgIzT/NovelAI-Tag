import assert from 'node:assert/strict';
import { extractTextParams, paramsFromFields } from '../functions/_params_core.js';
import { encodeSubmissionPreview, homepage, imageDraft, sensitiveHint, submissionBody, suggestCategory } from '../site/assets/community/compose-core.js';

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
assert.equal(paramsFromFields({...fields,Source:'NovelAI'}).model,'');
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

function tiffUserComment(fields) {
  const text = Buffer.concat([Buffer.from('ASCII\0\0\0'),Buffer.from(JSON.stringify(fields))]);
  const tiff = Buffer.alloc(26 + text.length);
  tiff.write('II'); tiff.writeUInt16LE(42,2); tiff.writeUInt32LE(8,4);
  tiff.writeUInt16LE(1,8); tiff.writeUInt16LE(0x9286,10); tiff.writeUInt16LE(7,12);
  tiff.writeUInt32LE(text.length,14); tiff.writeUInt32LE(26,18); text.copy(tiff,26);
  return tiff;
}
const tiff = tiffUserComment(fields);
const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
const jpeg = Buffer.alloc(exif.length + 8);
jpeg.writeUInt16BE(0xffd8); jpeg.writeUInt16BE(0xffe1,2); jpeg.writeUInt16BE(exif.length+2,4);
exif.copy(jpeg,6); jpeg.writeUInt16BE(0xffd9,jpeg.length-2);
const webp = Buffer.alloc(20 + tiff.length); webp.write('RIFF'); webp.writeUInt32LE(webp.length-8,4);
webp.write('WEBPEXIF',8); webp.writeUInt32LE(tiff.length,16); tiff.copy(webp,20);
for (const bytes of [jpeg,webp]) {
  assert.deepEqual(await extractTextParams(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length)),{...expected,via:'exif'});
}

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
const plain = imageDraft(new File(['sample'],'snap.png'),null,{prompt:'cloud',negative:'rain'});
assert.deepEqual([plain.prompt,plain.negative,plain.model],['cloud','rain','']);
assert.equal(suggestCategory('forest, sky'),'场景'); assert.equal(sensitiveHint('forest',[{prompt:'nsfw'}]),true);
assert.equal(homepage('javascript:alert(1)'),''); assert.equal(homepage('https://name:pass@example.org/'),'');
assert.equal(homepage('https://example.org'),'https://example.org/');
console.log('community composer: PASS structured roles, model evidence, NAI JPEG/WebP EXIF, multipart, consent, fallback and homepage');

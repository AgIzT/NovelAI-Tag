// 投稿后端内存流测试：原图收录 + 服务端参数验证 + schema 透出 + 前后端识别核心防漂移
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MemoryR2 as MemoryR2Base } from './memory-r2-test-harness.mjs';
import { readRecord } from '../functions/_store.js';
import { seedRecord, storeDb, storeEnv, TEST_STORE } from './store-test-env.mjs';

import { onRequestPost as submitPost } from '../functions/api/submit.js';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestGet as adminGet, onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { toEntry, normalizeCommunityRecord, LIMITS } from '../functions/_lib.js';
import { readPngTextChunks, PARAMS_INFLATE_LIMITS } from '../functions/_params_core.js';

// ---- 防漂移：functions/_params_core.js 必须与 site 端字节一致（Pages 构建不跨目录 import 的保守复制方案） ----
{
  const a = await readFile(new URL('../functions/_params_core.js', import.meta.url), 'utf-8');
  const b = await readFile(new URL('../site/assets/community/params-core.js', import.meta.url), 'utf-8');
  assert.equal(a, b, 'functions/_params_core.js 与 site/assets/community/params-core.js 漂移了，请重新同步');
}

class MemoryR2 extends MemoryR2Base {
  async put(key, value, options) {
    let raw;
    if (typeof value === 'string') raw = new TextEncoder().encode(value);
    else if (value instanceof Uint8Array) raw = value;
    else raw = new Uint8Array(await new Response(value).arrayBuffer());
    return super.put(key, raw, options);
  }
}

/* ---- 手工构造测试图片字节（解析器不校验 CRC，置零即可） ---- */

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  return out;
}

function makePng({ width = 96, height = 80, texts = {} } = {}) {
  const enc = new TextEncoder();
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width, false);
  new DataView(ihdr.buffer).setUint32(4, height, false);
  ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
  ];
  for (const [keyword, text] of Object.entries(texts)) {
    parts.push(pngChunk('tEXt', enc.encode(`${keyword}\0${text}`)));
  }
  parts.push(pngChunk('IDAT', new Uint8Array(0)), pngChunk('IEND', new Uint8Array(0)));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function makeJpg(size = 64) {
  const out = new Uint8Array(Math.max(size, 4));
  out.set([0xff, 0xd8, 0xff, 0xe0]);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

const NAI_TEXTS = {
  Description: '1girl, test prompt',
  Software: 'NovelAI',
  Comment: JSON.stringify({ prompt: '1girl, test prompt', uc: 'lowres' }),
};

function submitContext(fields, images) {
  const fd = new FormData();
  fd.append('consent', '1');
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const metas = [];
  images.forEach((im, i) => {
    fd.append('images', new File([im.thumb], `${i + 1}.jpg`, { type: 'image/jpeg' }));
    if (im.orig) fd.append('originals', new File([im.orig], `${i + 1}.${im.origName || 'png'}`, { type: im.origType || 'image/png' }));
    metas.push(im.meta || {});
  });
  fd.append('imagesMeta', JSON.stringify(metas));
  return {
    env,
    request: new Request('https://example.test/api/submit', { method: 'POST', body: fd }),
  };
}

const bucket = new MemoryR2();
const env = {
  STRINGS_BUCKET: bucket,
  STRINGS_PUBLIC_BASE: 'https://cdn.example.test',
  ADMIN_TOKEN: 'test-token',
  ...storeEnv(),
};

// ---- 0. Content-Length 预检：超大 multipart 在 formData 缓冲前直接拒绝 ----
{
  const res = await submitPost({
    env,
    request: new Request('https://example.test/api/submit', {
      method: 'POST',
      headers: { 'content-length': String(69 * 1024 * 1024) },
    }),
  });
  const data = await res.json();
  assert.equal(res.status, 413, JSON.stringify(data));
  assert.match(data.error, /总体积超过 \d+ MB/);
  assert.equal(bucket.objects.size, 0, '请求体预检失败不得写入 R2');
}

async function pendingRecord(id) {
  return (await readRecord(env, 'community', id)).record;
}

// ---- 1. 带 NAI 文本块原图：origKey / IHDR 尺寸 / 服务端验证参数 ----
{
  const res = await submitPost(submitContext(
    { prompt: 'hand prompt', category: '画风' },
    [{ thumb: makeJpg(), orig: makePng({ width: 832, height: 1216, texts: NAI_TEXTS }), meta: { width: 1, height: 1 } }],
  ));
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  const rec = await pendingRecord(data.id);
  const im = rec.images[0];
  assert.equal(im.key, `community/img/${data.id}/1.jpg`);
  assert.equal(im.origKey, `community/img/${data.id}/1.orig.png`);
  assert.equal(im.width, 832, 'PNG 尺寸应以服务端 IHDR 为准，不信客户端上报');
  assert.equal(im.height, 1216);
  assert.deepEqual(im.params, { source: 'NovelAI', via: 'text', verified: true });
  assert.ok(bucket.objects.has(im.origKey), '原图字节应已写入 R2');
  console.log('  ok  submit: NAI 原图 + 服务端验证');
}

// ---- 1b. NAI 重绘、等比放大、缩小与清空正向词的原图参数判定 ----
{
  const inpaintPng = makePng({ width: 1024, height: 1024, texts: {
    Software: 'NovelAI',
    Comment: JSON.stringify({ prompt: '1girl', uc: 'lowres', width: 1024, height: 1024, request_type: 'NativeInfillingRequest' }),
  } });
  const upscalePng = makePng({ width: 1664, height: 2432, texts: {
    Software: 'NovelAI',
    Comment: JSON.stringify({ prompt: '1girl', uc: 'lowres', width: 832, height: 1216, request_type: 'PromptGenerateRequest' }),
  } });
  const shrunkPng = makePng({ width: 640, height: 936, texts: {
    Software: 'NovelAI',
    Comment: JSON.stringify({ prompt: '1girl', uc: 'lowres', width: 832, height: 1216, request_type: 'PromptGenerateRequest' }),
  } });
  const hollowPng = makePng({ width: 832, height: 1216, texts: {
    Software: 'NovelAI',
    Comment: JSON.stringify({ prompt: '', uc: 'lowres, bad anatomy', width: 832, height: 1216, request_type: 'PromptGenerateRequest' }),
  } });
  const res = await submitPost(submitContext(
    { prompt: 'derived cases', category: '画风' },
    [
      { thumb: makeJpg(), orig: inpaintPng },
      { thumb: makeJpg(), orig: upscalePng },
      { thumb: makeJpg(), orig: shrunkPng },
      { thumb: makeJpg(), orig: hollowPng },
    ],
  ));
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  const rec = await pendingRecord(data.id);
  assert.deepEqual(rec.images[0].params, { source: 'NovelAI', via: 'text', verified: true, derived: 'inpaint' });
  assert.deepEqual(rec.images[1].params, { source: 'NovelAI', via: 'text', verified: true, derived: 'upscale' });
  assert.deepEqual(rec.images[2].params, { source: 'NovelAI', via: 'text', verified: true }, '缩小图不标放大');
  assert.equal(rec.images[3].params, undefined, '正向清空、只剩负面词的空壳原图不标已验证');
  console.log('  ok  submit: 重绘/放大识别与空壳过滤');
}

// ---- 2. 无文本参数原图 + 客户端隐写声明：记录 verified:false ----
let stealthId;
{
  const res = await submitPost(submitContext(
    { prompt: 'stealth prompt' },
    [{
      thumb: makeJpg(),
      orig: makePng({ width: 128, height: 128 }),
      meta: { width: 128, height: 128, params: { source: 'NovelAI', via: 'stealth' } },
    }],
  ));
  const data = await res.json();
  assert.equal(res.status, 201);
  stealthId = data.id;
  const rec = await pendingRecord(data.id);
  assert.deepEqual(rec.images[0].params, { source: 'NovelAI', via: 'stealth', verified: false });
  console.log('  ok  submit: 隐写声明落库 verified:false');
}

// ---- 2b. 模型：图里读到的为准；读不到才用作者选的；隐写跟着浏览器读到的走；名单外的丢弃 ----
let modelsId;
{
  const anima = JSON.stringify({
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'anima-base-v1.0.safetensors' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'forest, sky' } },
    3: { class_type: 'KSampler', inputs: { steps: 20, model: ['1', 0], positive: ['2', 0] } },
  });
  const res = await submitPost(submitContext({ prompt: 'models', model: 'made up' }, [
    { thumb: makeJpg(), orig: makePng({ texts: { prompt: anima } }), meta: { model: 'Krea2', modelBy: 'author', checkpoint: 'fake' } },
    { thumb: makeJpg(), orig: makePng(), meta: { model: 'Krea2', checkpoint: 'fake' } },
    { thumb: makeJpg(), orig: makePng(), meta: { model: 'Pony', checkpoint: 'ponyDiffusionV6XL', params: { source: 'SD-WEBUI', via: 'stealth' } } },
    { thumb: makeJpg(), orig: makePng(), meta: { model: 'made up', modelBy: 'author' } },
    { thumb: makeJpg(), orig: makePng({ texts: NAI_TEXTS }), meta: { model: 'NAI v5' } },
  ]));
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  modelsId = data.id;
  const rec = await pendingRecord(modelsId);
  const of = im => [im.model, im.checkpoint, im.modelBy];
  assert.deepEqual(rec.images.map(of), [
    ['Anima', 'Anima Base v1.0', undefined], ['Krea2', undefined, 'author'], ['Pony', 'ponyDiffusionV6XL', undefined],
    [undefined, undefined, undefined], ['NAI', undefined, undefined],
  ]);
  assert.equal(rec.model, 'Anima');
  assert.deepEqual(rec.images[0].params, { source: 'ComfyUI', via: 'text', verified: true });
  assert.equal(rec.images[0].rawTag, 'forest, sky', 'ComfyUI 图的提示词也能读出来');
  assert.equal(rec.images[1].params, undefined, '作者自己选模型不算读到参数');
  console.log('  ok  submit: 模型以图为准、作者可补填');
}
{
  // 只有放大工作流：认得出是 ComfyUI，认不出底模
  const upscale = JSON.stringify({
    1: { class_type: 'LoadImage', inputs: { image: 'base.png' } },
    2: { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x-UltraSharp.pth' } },
    3: { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } },
    4: { class_type: 'SaveImage', inputs: { filename_prefix: 'out', images: ['3', 0] } },
  });
  const res = await submitPost(submitContext({ prompt: 'upscaled' }, [
    { thumb: makeJpg(), orig: makePng({ texts: { prompt: upscale } }), meta: { model: 'Krea2', modelBy: 'author' } },
    { thumb: makeJpg(), orig: makePng({ texts: { prompt: upscale } }), meta: { model: '本地模型' } },
    { thumb: makeJpg(), orig: makePng({ texts: { prompt: upscale } }), meta: { model: 'made up', modelBy: 'author' } },
  ]));
  const { id } = await res.json();
  assert.equal(res.status, 201);
  const of = im => [im.model, im.modelBy, im.params?.verified];
  let rec = await pendingRecord(id);
  assert.deepEqual(rec.images.map(of), [['Krea2', 'author', true], ['本地模型', undefined, true], ['本地模型', undefined, true]]);
  assert.equal(rec.model, 'Krea2');
  const recheck = (target, model) => adminPost(adminContext('POST', 'params', {
    ...target, model, params: { source: 'ComfyUI', via: 'text', verified: true },
  }));
  const firstReview = await reviewedImage(id, 0, 'pending');
  assert.equal((await recheck({ id, imageIndex: 0 }, 'Anima')).status, 409, '缺少审阅凭据不能覆盖作者选择');
  assert.equal((await recheck({ ...firstReview, origKey: rec.images[1].origKey }, 'Anima')).status, 409, '复检结果不能套到另一张图');
  assert.equal((await recheck(firstReview, '本地模型')).status, 200);
  rec = await pendingRecord(id);
  assert.deepEqual(of(rec.images[0]), ['Krea2', 'author', true], '复检仍认不出底模时，不覆盖作者选的');
  assert.equal((await recheck(firstReview, 'Anima')).status, 409, '旧版复检不能改写模型');
  assert.equal((await recheck(await reviewedImage(id, 0, 'pending'), 'Anima')).status, 200);
  rec = await pendingRecord(id);
  assert.deepEqual(of(rec.images[0]), ['Anima', undefined, true]);
  console.log('  ok  submit: 认不出底模时用作者选的');
}

// ---- 3. 伪造 text 声明（服务端读不到）→ 参数被丢弃 ----
{
  const res = await submitPost(submitContext(
    { prompt: 'fake claim' },
    [{
      thumb: makeJpg(),
      orig: makePng({ width: 64, height: 64 }),
      meta: { params: { source: 'NovelAI', via: 'text' } },
    }],
  ));
  const data = await res.json();
  const rec = await pendingRecord(data.id);
  assert.equal(rec.images[0].params, undefined, '服务端验证不过的 text 声明必须丢弃');
  assert.ok(rec.images[0].origKey, '原图本身仍保留');
  console.log('  ok  submit: 伪造 text 声明被丢弃');
}

// ---- 4. 原图超限 → 静默降级只留压缩图 ----
{
  const big = new Uint8Array(10 * 1024 * 1024 + 16);
  big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const res = await submitPost(submitContext(
    { prompt: 'oversized original' },
    [{ thumb: makeJpg(), orig: big, meta: { width: 500, height: 700 } }],
  ));
  const data = await res.json();
  assert.equal(res.status, 201);
  const rec = await pendingRecord(data.id);
  assert.equal(rec.images[0].origKey, undefined);
  assert.equal(rec.images[0].width, 500, '客户端尺寸仍可用于瀑布流比例');
  assert.equal([...bucket.objects.keys()].filter(k => k.startsWith(`community/img/${data.id}/`)).length, 1);
  console.log('  ok  submit: 超限原图降级');
}

// ---- 5. 无原图投稿（老前端语义）照常工作 ----
{
  const res = await submitPost(submitContext({ prompt: 'thumb only' }, [{ thumb: makeJpg() }]));
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  const rec = await pendingRecord(data.id);
  assert.equal(rec.images[0].origKey, undefined);
  assert.equal(rec.images[0].params, undefined);
  console.log('  ok  submit: 仅压缩图兼容');
}

// ---- 6. 审核通过 → 公开聚合透出 original/params；旧记录零迁移兼容 ----
{
  const { expectedReviewVersion } = await reviewedImage(stealthId, 0, 'pending');
  const decideRes = await adminPost(adminContext('POST', 'approve', { id: stealthId, expectedReviewVersion }));
  assert.equal(decideRes.status, 200, JSON.stringify(await decideRes.json()));

  const publicRes = await communityGet({ env });
  const data = await publicRes.json();
  const entry = data.entries.find(e => e.id === stealthId);
  assert.ok(entry, '通过的投稿应出现在公开聚合');
  const image = entry.images[0];
  assert.equal(image.file, `https://cdn.example.test/community/img/${stealthId}/1.jpg`);
  assert.equal(image.original, `https://cdn.example.test/community/img/${stealthId}/1.orig.png`);
  assert.equal(image.width, 128);
  assert.deepEqual(image.params, { source: 'NovelAI', via: 'stealth', verified: false });
  console.log('  ok  approve: 聚合透出 original/params');
}

// ---- 6b. 2026-11-30 起不收 NSFW 投稿；社区绘集不展示已有的 NSFW 作品（记录仍在） ----
{
  const refused = await submitPost(submitContext({ prompt: 'nsfw try', nsfw: '1' }, [{ thumb: makeJpg() }]));
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, '请谅解，本站不接收 NSFW 类投稿');

  const isolated = { STRINGS_BUCKET: new MemoryR2() };
  const entry = (id, extra) => ({ id, title: id, prompt: 'p', category: '随手分享', images: [{ file: 'community/img/' + id + '/1.jpg' }], ...extra });
  await isolated.STRINGS_BUCKET.put('community/community.json', JSON.stringify({ entries: [
    entry('safe-1', {}), entry('flag-1', { nsfw: true }), entry('rated-1', { rating: 'R18' }), entry('level-1', { level: 'restricted' }),
    entry('label-1', { images: [{ file: 'community/img/label-1/1.jpg', label: 'nsfw' }] }),
  ] }));
  const listed = await (await communityGet({ env: isolated })).json();
  assert.deepEqual(listed.entries.map(e => e.id), ['safe-1'], 'NSFW 作品临时下架：公开列表只剩常规作品');
  assert.equal(listed.imagedCount, 1);
  console.log('  ok  nsfw: 拒收投稿、广场不展示');
}

// ---- 7a. 管理端 asset 代理：合法 key 出字节，越权 key 拒绝 ----
function adminContext(method, path, body, query = '') {
  const options = { method, headers: { authorization: 'Bearer test-token' } };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  return {
    env,
    params: { path: path ? [path] : [] },
    request: new Request(`https://admin.example.test/api/admin/community/${path || ''}${query}`, options),
  };
}
{
  const key = `community/img/${stealthId}/1.orig.png`;
  const res = await adminGet(adminContext('GET', 'asset', undefined, `?key=${encodeURIComponent(key)}`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(bytes[0], 0x89, '应返回原图字节');
  const bad = await adminGet(adminContext('GET', 'asset', undefined, `?key=${encodeURIComponent('community/pending/x.json')}`));
  assert.equal(bad.status, 400, '非图片前缀 key 必须拒绝');
  console.log('  ok  admin: asset 代理与 key 白名单');
}

// ---- 7b. 管理端 params 动作：复检结论覆盖 / 移除，approved 触发聚合重建 ----
async function reviewedImage(id, imageIndex, status) {
  const list = await adminGet(adminContext('GET', '', undefined, '?status=' + status));
  const item = (await list.json()).items.find(one => one.id === id);
  assert.ok(item.reviewVersion && item.images[imageIndex].origKey);
  return { id, imageIndex, expectedReviewVersion: item.reviewVersion, origKey: item.images[imageIndex].origKey };
}
{
  const expected = await reviewedImage(stealthId, 0, 'approved');
  const verified = await adminPost(adminContext('POST', 'params', {
    ...expected, params: { source: 'NovelAI', via: 'stealth', verified: true },
  }));
  const verifiedData = await verified.json();
  assert.equal(verified.status, 200, JSON.stringify(verifiedData));
  assert.deepEqual(verifiedData.item.images[0].params, { source: 'NovelAI', via: 'stealth', verified: true });

  let aggregate = JSON.parse(new TextDecoder().decode(bucket.objects.get('community/community.json')));
  let entry = aggregate.entries.find(e => e.id === stealthId);
  assert.equal(entry.images[0].params.verified, true, 'approved 记录复检后应重建公开聚合');

  assert.equal((await adminPost(adminContext('POST', 'params', { ...expected, params: null }))).status, 409, '不能拿上一版复检清除新标注');
  const removed = await adminPost(adminContext('POST', 'params', { ...await reviewedImage(stealthId, 0, 'approved'), params: null }));
  const removedData = await removed.json();
  assert.equal(removed.status, 200, JSON.stringify(removedData));
  assert.equal(removedData.item.images[0].params, null, '复检未检出应移除标注');
  aggregate = JSON.parse(new TextDecoder().decode(bucket.objects.get('community/community.json')));
  entry = aggregate.entries.find(e => e.id === stealthId);
  assert.equal(entry.images[0].params, undefined, '公开聚合徽标应随之消失');
  assert.equal(entry.images[0].original, `https://cdn.example.test/community/img/${stealthId}/1.orig.png`, '原图不受影响');
  console.log('  ok  admin: params 复检持久化');
}

// ---- 7c. 后台改正模型；复检结论带上模型，没检出就连隐写报上来的模型一起去掉 ----
{
  const edit = models => adminPost(adminContext('POST', 'update', { id: modelsId, status: 'pending', edits: { models } }));
  const refused = await edit(['Anima', 'Krea2', 'Pony', 'made up', 'NAI']);
  assert.equal(refused.status, 400);
  assert.equal((await edit(['Anima'])).status, 400, '数量对不上不改');
  assert.equal((await edit(['Illustrious', 'Krea2', 'Pony', 'Flux', ''])).status, 200);
  let rec = await pendingRecord(modelsId);
  assert.deepEqual(rec.images.map(im => [im.model, im.checkpoint, im.modelBy]), [
    ['Illustrious', undefined, undefined], ['Krea2', undefined, 'author'], ['Pony', 'ponyDiffusionV6XL', undefined], ['Flux', undefined, undefined],
    [undefined, undefined, undefined],
  ], '只动改过的那几张');
  assert.equal(rec.model, 'Illustrious', '首图的模型就是整篇的模型');

  const recheck = async (params, extra) => adminPost(adminContext('POST', 'params', {
    ...await reviewedImage(modelsId, 2, 'pending'), params, ...extra,
  }));
  assert.equal((await recheck({ source: 'SD-WEBUI', via: 'stealth', verified: true }, { model: 'NoobAI', checkpoint: 'noob_v1' })).status, 200);
  rec = await pendingRecord(modelsId);
  assert.deepEqual([rec.images[2].model, rec.images[2].checkpoint], ['NoobAI', 'noob_v1']);
  assert.equal((await recheck(null)).status, 200);
  rec = await pendingRecord(modelsId);
  assert.equal(rec.images[2].model, undefined);

  const entry = toEntry(env, rec);
  assert.deepEqual([entry.model, entry.images[1].model, entry.images[1].modelBy], ['Illustrious', 'Krea2', 'author']);
  console.log('  ok  admin: 改正模型与复检');
}

// ---- 7. 旧 schema 图片（只有 key/label）经 toEntry 不变形 ----
{
  const legacy = normalizeCommunityRecord({
    id: 'legacy01', prompt: 'p', images: [{ key: 'community/img/legacy01/1.jpg', label: 'gallery' }],
  });
  const entry = toEntry(env, legacy);
  assert.equal(entry.images[0].file, 'https://cdn.example.test/community/img/legacy01/1.jpg');
  assert.equal(entry.images[0].original, undefined);
  assert.equal(entry.images[0].params, undefined);
  assert.equal(entry.images[0].label, 'gallery');
  console.log('  ok  legacy: 旧记录零迁移兼容');
}

// ---- 8. 压缩文本块解压有上限：单块超限整块跳过，同图合计超限后续块跳过，正常块照常读取 ----
{
  const enc = new TextEncoder();
  const deflate = async bytes => new Uint8Array(await new Response(
    new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')),
  ).arrayBuffer());
  const ztxt = async (keyword, text) => {
    const body = await deflate(enc.encode(text));
    const data = new Uint8Array(keyword.length + 2 + body.length);
    data.set(enc.encode(keyword), 0); // keyword \0 method(0) compressed-text
    data.set(body, keyword.length + 2);
    return pngChunk('zTXt', data);
  };
  const withChunks = (base, chunks) => {
    const iend = base.length - 12; // makePng 以空 IEND 结尾
    const parts = [base.subarray(0, iend), ...chunks, base.subarray(iend)];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };
  const { chunkBytes, totalBytes } = PARAMS_INFLATE_LIMITS;

  const small = withChunks(makePng({ texts: { Software: 'NovelAI' } }), [await ztxt('Comment', '{"prompt":"zipped"}')]);
  const smallChunks = await readPngTextChunks(small.buffer);
  assert.equal(smallChunks.find(c => c.keyword === 'Comment')?.text, '{"prompt":"zipped"}', '正常压缩块照常解压');

  const oversized = withChunks(makePng({ texts: { Software: 'NovelAI' } }), [await ztxt('Comment', 'a'.repeat(chunkBytes + 1))]);
  const oversizedChunks = await readPngTextChunks(oversized.buffer);
  assert.equal(oversizedChunks.some(c => c.keyword === 'Comment'), false, '单块解压超过上限时整块跳过');
  assert.equal(oversizedChunks.find(c => c.keyword === 'Software')?.text, 'NovelAI', '同图其它块不受影响');

  const slice = Math.floor(chunkBytes * 0.75);
  assert.ok(slice * 3 > totalBytes && slice * 2 <= totalBytes, '夹具要让第三块越过合计上限');
  const many = withChunks(makePng(), [
    await ztxt('one', 'b'.repeat(slice)), await ztxt('two', 'c'.repeat(slice)), await ztxt('three', 'd'.repeat(slice)),
  ]);
  const manyChunks = await readPngTextChunks(many.buffer);
  assert.deepEqual(manyChunks.map(c => c.keyword), ['one', 'two'], '合计超过上限后，后续压缩块不再解压');
  console.log('  ok  params: 压缩文本块解压上限');
}

// ---- 9. 待审区已满时，在读表单、解析原图之前就拒绝 ----
{
  const fullBucket = new MemoryR2();
  const fullEnv = { ...env, STRINGS_BUCKET: fullBucket, ...(TEST_STORE === 'd1' && { COMMUNITY_DB: storeDb() }) };
  for (let i = 0; i < LIMITS.pendingMax; i++) {
    await seedRecord(fullEnv, 'community', 'pending', { id: `f${String(i).padStart(7, '0')}` }, { key: `community/pending/full-${i}.json` });
  }
  const before = fullBucket.objects.size;
  const fd = new FormData();
  fd.append('consent', '1');
  fd.append('prompt', 'queue full');
  fd.append('images', new File([new Uint8Array([1, 2, 3, 4])], '1.jpg', { type: 'image/jpeg' }));
  const res = await submitPost({
    env: fullEnv,
    request: new Request('https://example.test/api/submit', { method: 'POST', body: fd }),
  });
  const data = await res.json();
  assert.equal(res.status, 429, JSON.stringify(data));
  assert.match(data.error, /待审投稿已满/, '队列已满应先于图片校验返回，而不是报「不是有效图片」');
  assert.equal(fullBucket.objects.size, before, '队列已满时不得写入任何对象');
  console.log('  ok  submit: 队列已满先于解析拒绝');
}

console.log('community submit backend: PASS');

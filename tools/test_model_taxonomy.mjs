import assert from 'node:assert/strict';
import { checkpointName, classifyModel, comfyPrompts, parseLooseJson } from '../functions/model-taxonomy.js';
import { MODEL_GROUPS, isKnownModel, isLocalModel } from '../site/assets/community/constants.js';
import { paramsFromFields } from '../functions/_params_core.js';
import * as pagesCopy from '../functions/model-taxonomy.js';

const is = (fields, model, checkpoint = '', note = '') =>
  assert.deepEqual(classifyModel(fields), { model, checkpoint }, note || `${model} ${checkpoint}`);

/* ---- NovelAI ---- */
for (const [source, model] of [
  ['NovelAI Diffusion V5 0ADF9AB7', 'NAI v5'], ['NovelAI Diffusion V4.5 4BDE2A90', 'NAI v4.5'], ['NovelAI Diffusion V4 37442FCA', 'NAI v4'],
  ['Stable Diffusion XL 7BCCAA2C', 'NAI v3'], ['Stable Diffusion 1D44365E', 'NAI v1/v2'], ['NovelAI', 'NAI'],
]) is({ Software: 'NovelAI', Source: source, Comment: '{"prompt":"a","uc":"b"}' }, model);
is({ Software: 'NovelAI', Source: 'NovelAI', Comment: '{"prompt":"a","model":"nai-diffusion-4-5-full"}' }, 'NAI v4.5');
is({ Comment: '{"prompt":"a","uc":"b","sampler":"k_euler"}' }, 'NAI', '', '去掉 Software 的 NAI 图按请求字段认');

/* ---- ComfyUI 接口图：每个家族一个底模文件名 ---- */
const graph = (loader, extra = {}) => ({
  1: loader,
  2: { class_type: 'CLIPTextEncode', inputs: { text: 'forest, sky', clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
  5: { class_type: 'KSampler', inputs: { steps: 20, denoise: 1, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
  ...extra,
});
const unet = name => ({ class_type: 'UNETLoader', inputs: { unet_name: name } });
const checkpoint = name => ({ class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: name } });
const prompt = (...args) => ({ prompt: JSON.stringify(graph(...args)) });
const samples = {
  Anima: ['anima-base-v1.0.safetensors', 'Anima Base v1.0'],
  Krea2: ['krea2_turbo_fp8_e4m3fn.safetensors', 'Krea2 Turbo'],
  Illustrious: ['waiIllustriousSDXL_v150.safetensors', 'WAI-Illustrious v15'],
  NoobAI: ['noobaiXLNAIXL_vPred10Version.safetensors', 'noobaiXLNAIXL_vPred10Version'],
  Pony: ['ponyDiffusionV6XL.safetensors', 'ponyDiffusionV6XL'],
  SDXL: ['sd_xl_base_1.0.safetensors', 'sd_xl_base_1.0'],
  'SD1.5': ['v1-5-pruned-emaonly.ckpt', 'v1-5-pruned-emaonly'],
  SD3: ['sd3.5_large.safetensors', 'sd3.5_large'],
  Flux: ['flux1-dev-fp8.safetensors', 'flux1-dev'],
  Chroma: ['Chroma1-HD.safetensors', 'Chroma1-HD'],
  'Z-Image': ['z_image_turbo_bf16.safetensors', 'z_image_turbo'],
  'Qwen-Image': ['qwen_image_2.1.safetensors', 'Qwen-Image 2.1'],
  'MOSS-Image': ['moss-image-sft-turbo.safetensors', 'MOSS-Image SFT Turbo'],
  NewBie: ['newbie-image-exp0.1.safetensors', 'newbie-image-exp0.1'],
  HiDream: ['hidream_i1.safetensors', 'hidream_i1'],
  HunyuanImage: ['hunyuanimage2.1.safetensors', 'hunyuanimage2.1'],
  Lumina: ['lumina_2.safetensors', 'lumina_2'],
  Wan: ['wan2.1_t2i.safetensors', 'wan2.1_t2i'],
};
const localFamilies = MODEL_GROUPS.find(group => group.id === 'local').models;
for (const family of localFamilies.filter(name => name !== '本地模型')) {
  assert.ok(samples[family], `缺 ${family} 的样本`);
  is(prompt(unet(samples[family][0])), family, samples[family][1]);
}

// 只认真正出图的底模：放大模型、没接上的加载器、二次采样器都不算
is(prompt(unet('anima-base-v1.0.safetensors'), {
  6: { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x-UltraSharp.pth' } },
  7: checkpoint('ponyDiffusionV6XL.safetensors'),
  8: { class_type: 'FaceDetailer', inputs: { steps: 20, denoise: 0.4, model: ['7', 0] } },
}), 'Anima', 'Anima Base v1.0');
// 中间隔着 LoRA
is(prompt({ class_type: 'LoraLoader', inputs: { lora_name: 'pony_style.safetensors', model: ['9', 0] } }, { 9: unet('krea2_turbo.safetensors') }), 'Krea2', 'Krea2 Turbo');
// 名字认不出：看文本编码器；自带编码器的按出图尺寸
is(prompt(unet('my_mix.safetensors'), { 9: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_06b_base.safetensors', type: 'stable_diffusion' } } }), 'Anima', 'my_mix');
is(prompt(checkpoint('my_mix.safetensors')), 'SDXL', 'my_mix');
is(prompt(unet('my_mix.safetensors')), '本地模型', 'my_mix');

/* ---- ComfyUI 工作流（没有接口图时），含子图 ---- */
const ksampler = { id: 2, type: 'KSampler', widgets_values: [1, 'randomize', 20, 7, 'euler', 'normal', 1], inputs: [{ name: 'model', link: 1 }] };
is({ workflow: JSON.stringify({ nodes: [{ id: 1, type: 'UNETLoader', widgets_values: ['anima-base-v1.0.safetensors'] }, ksampler], links: [[1, 1, 0, 2, 0, 'MODEL']] }) }, 'Anima', 'Anima Base v1.0');
is({ workflow: JSON.stringify({
  nodes: [{ id: 9, type: 'sub-1', widgets_values: ['krea2_turbo.safetensors'], inputs: [{ name: 'unet_name', widget: { name: 'unet_name' } }] }], links: [],
  definitions: { subgraphs: [{ id: 'sub-1', inputs: [{ name: 'unet_name' }],
    nodes: [{ id: 1, type: 'UNETLoader', widgets_values: ['anima-base-v1.0.safetensors'], inputs: [{ name: 'unet_name', widget: { name: 'unet_name' }, link: 5 }] }, ksampler],
    links: [{ id: 1, origin_id: 1, origin_slot: 0 }, { id: 5, origin_id: -10, origin_slot: 0 }] }] },
}) }, 'Krea2', 'Krea2 Turbo', '子图外面改过的底模才是实际用的');
is({ workflow: '{"nodes":[]}' }, '本地模型');

/* ---- webui ---- */
const webui = model => ({ parameters: `forest\nNegative prompt: blur\nSteps: 28, Sampler: Euler a, CFG scale: 7, Seed: 1, Size: 832x1216${model ? ', Model: ' + model : ''}` });
is(webui('Hassaku XL (Illustrious)_v1.3 - Style A'), 'Illustrious', 'Hassaku XL (Illustrious)_v1.3 - Style A');
is(webui(''), '本地模型');
is({}, ''); is(null, ''); is({ Software: 'Photoshop', Comment: 'hello' }, '');

/* ---- 提示词 ---- */
assert.deepEqual(comfyPrompts(JSON.stringify(graph(unet('a.safetensors')))), { prompt: 'forest, sky', negative: 'blurry' });
assert.deepEqual(comfyPrompts(graph(unet('a.safetensors'), { 2: { class_type: 'FluxGuidance', inputs: { conditioning: ['7', 0] } },
  7: { class_type: 'CLIPTextEncode', inputs: { text: ['8', 0] } }, 8: { class_type: 'PrimitiveString', inputs: { value: 'rain' } } })).prompt, 'rain');
const comfy = paramsFromFields(prompt(unet('anima-base-v1.0.safetensors')));
assert.deepEqual(comfy, { prompt: 'forest, sky', negative: 'blurry', source: 'ComfyUI', model: 'Anima', checkpoint: 'Anima Base v1.0', characterPrompts: [] });
// ComfyUI 把 NaN 写进 JSON
assert.deepEqual(parseLooseJson('{"a":NaN,"b":"NaN, -Infinity","c":[-Infinity]}'), { a: null, b: 'NaN, -Infinity', c: [null] });
assert.equal(paramsFromFields({ prompt: JSON.stringify(graph(unet('anima-base-v1.0.safetensors'))).replace('"steps":20', '"steps":20,"is_changed":NaN') }).model, 'Anima');

/* ---- 残缺、循环和超大的图：在限时内给出结果，不报错 ---- */
const broken = [
  { prompt: '{"1":{"class_type":"KSampler","inputs":{"model":["1",0],"latent_image":["1",0],"positive":["1",0]}}}' },
  { prompt: '{"1":{"class_type":"KSampler"},"2":null,"3":{"class_type":5,"inputs":[]}}' },
  { prompt: '{"__proto__":{"class_type":"KSampler"},"constructor":{"class_type":"UNETLoader","inputs":{"unet_name":["constructor",0]}}}' },
  { workflow: '{"nodes":[null,{"id":1},{"id":2,"type":"KSampler","inputs":"x"}],"links":[null,[1]],"definitions":{"subgraphs":[null,{"id":"a","nodes":[{"id":1,"type":"a"}]}]}}' },
  { prompt: '{"nodes"', workflow: '[1,2' }, { prompt: 'plain text' }, { generation_data: '{"models":5}', extra: 'x' },
];
for (const fields of broken) { assert.doesNotThrow(() => classifyModel(fields)); assert.doesNotThrow(() => paramsFromFields(fields)); }
const chain = {};
for (let i = 0; i < 3900; i++) {
  chain[i] = { class_type: i % 2 ? 'KSampler' : 'ConditioningCombine', inputs: {
    steps: 1, model: [String((i * 7 + 1) % 3900), 0], latent_image: [String((i * 3 + 1) % 3900), 0], positive: [String((i + 1) % 3900), 0],
    conditioning: [String((i + 2) % 3900), 0], conditioning_1: [String((i + 3) % 3900), 0], input: [String((i * 5 + 2) % 3900), 0],
  } };
}
const huge = Object.fromEntries(Array.from({ length: 60000 }, (_, i) => [i, { class_type: 'KSampler', inputs: { model: [String(i + 1), 0] } }]));
for (const fields of [{ prompt: JSON.stringify(chain) }, { prompt: JSON.stringify(huge) }, { prompt: JSON.stringify(huge), workflow: JSON.stringify({ nodes: Object.values(huge).map((node, id) => ({ id, type: 'KSampler' })) }) },
  { parameters: 'Steps: 1, ' + 'Model: "'.repeat(20000) }, { UserComment: 'Steps: 2, ' + ', '.repeat(60000) }]) {
  const started = performance.now();
  paramsFromFields(fields);
  const spent = performance.now() - started;
  assert.ok(spent < 1500, `识别用了 ${Math.round(spent)} 毫秒`);
}

/* ---- 名单与副本 ---- */
assert.equal(checkpointName('x'.repeat(400) + '.safetensors').length, 120);
assert.ok(isKnownModel('NAI v5') && !isLocalModel('NAI v5') && isLocalModel('Anima') && !isKnownModel('SD') && !isKnownModel('constructor'));
assert.deepEqual(Object.keys(pagesCopy).filter(name => /^onRequest/.test(name)), [], 'functions/model-taxonomy.js 不能变成接口');
console.log('model taxonomy: PASS NAI versions, ComfyUI API / workflow / subgraph, webui, prompts, limits');

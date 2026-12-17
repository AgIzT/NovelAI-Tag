// 生成模型归类（纯逻辑，无 DOM）：从图片参数字段判断是哪个模型家族、具体用了哪个底模。
// 规则移植自维护者的「图片参数分类器.html」（model_taxonomy.py 的 JS 版），改规则时两边对照。
// 规则只有这一份，functions/model-taxonomy.js 只做转出口。
//
// 判断顺序：NovelAI 元数据 → ComfyUI 接口图（沿采样器往上找真正加载的底模）→ 站点数据 → webui 参数 → ComfyUI 工作流。
// 返回 { model, checkpoint }：model 是家族名（名单在 constants.js 的 MODEL_GROUPS），checkpoint 是具体底模名，只有本地模型才有。

import { CHECKPOINT_MAX, LOCAL_UNKNOWN } from './constants.js';

// 投稿接口会对匿名上传的图跑这套规则，工作流再大也要在有限步数内结束。真实工作流几十到几百个节点。
const MAX_NODES = 4000;
const MAX_SAMPLERS = 64;
const MAX_NAME = 400;
const MAX_SETTINGS = 64 * 1024;

const SDXL_FAMILIES = ['Illustrious', 'NoobAI', 'Pony', 'SDXL'];

/* ---- 取值 ---- */

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const get = (object, key) => (isObject(object) && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : null);
const inputsOf = node => (isObject(get(node, 'inputs')) ? node.inputs : {});
const listOf = value => (Array.isArray(value) ? value : []);
const textOf = value => (typeof value === 'string' ? value.trim().slice(0, MAX_NAME) : '');
const classOf = (node, key = 'class_type') => String(get(node, key) ?? '').slice(0, MAX_NAME);
const basename = name => name.trim().split(/[\\/]/).pop();

// ComfyUI 会把 NaN / Infinity 直接写进 JSON，标准解析不认，换成 null 再读一次。
const NON_FINITE = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|-?\bInfinity\b|\bNaN\b/g;
export function parseLooseJson(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch {}
  if (!/NaN|Infinity/.test(text)) return null;
  try { return JSON.parse(text.replace(NON_FINITE, token => (token[0] === '"' ? token : 'null'))); } catch { return null; }
}

function load(value) {
  if (value && typeof value === 'object') return value;
  return typeof value === 'string' && /^\s*[{[]/.test(value) ? parseLooseJson(value) : null;
}

// 名字里常夹中文，\b 只认英文会误断词；这里按「前后不是文字或数字」判断。不用后行断言，旧 Safari 不支持。
const WORD = '\\p{L}\\p{N}_';
const word = source => new RegExp(source.replaceAll('<b>', `(?:^|[^${WORD}])`).replaceAll('</b>', `(?![${WORD}])`), 'iu');

/* ---- NovelAI ---- */

const NAI_LABELS = { 5: 'NAI v5', 4.5: 'NAI v4.5', 4: 'NAI v4', 3: 'NAI v3', 2: 'NAI v1/v2', 1: 'NAI v1/v2' };
const NAI_VERSIONS = [
  /(?:novelai|nai)[\s_-]*diffusion[\s_-]*v(\d+(?:\.\d+)?)/i,
  /\bNAI[\s_-]?v(\d+(?:[._]\d+)?)/i,
  /nai-diffusion-(?:furry-|anime-)?(\d+)(?:-(\d+))?(?=-|$)/i,
  /^\s*v(\d+(?:\.\d+)?)\s*(?:完整版|精选版|full|curated|furry|$)/i,
];

export function naiVersion(value) {
  const text = textOf(value);
  if (!text) return '';
  for (const pattern of NAI_VERSIONS) {
    const found = pattern.exec(text);
    if (found) return NAI_LABELS[found[2] ? `${found[1]}.${found[2]}` : found[1].replace('_', '.')] || '';
  }
  if (/^stable diffusion xl\b/i.test(text)) return 'NAI v3';
  if (/^stable diffusion [0-9A-F]{8}\b/i.test(text)) return 'NAI v1/v2';
  return '';
}

const NAI_REQUEST_KEYS = ['uc', 'uncond_scale', 'legacy_v3_extend', 'v4_prompt', 'signed_hash', 'request_type', 'noise_schedule', 'sm_dyn', 'cfg_rescale'];
function looksLikeNaiRequest(comment) {
  if (!isObject(comment)) return false;
  if (NAI_REQUEST_KEYS.filter(key => key in comment).length >= 2) return true;
  return 'uc' in comment && textOf(comment.sampler).startsWith('k_');
}

function fromNovelai(fields) {
  const source = textOf(fields.Source);
  const raw = ['Comment', 'comment', 'UserComment'].map(key => fields[key]).find(value => (typeof value === 'string' ? value.trim() : isObject(value)));
  let comment = load(raw);
  if (!isObject(comment) && looksLikeNaiRequest(fields)) comment = fields;
  const isNai = /novelai|nai\b|nai-diffusion/i.test(textOf(fields.Software)) || naiVersion(source)
    || ['novelai', 'image_edit_workspace'].includes(source.toLowerCase()) || looksLikeNaiRequest(comment);
  if (!isNai) return '';
  for (const candidate of [source, ...['model', 'model_name', 'modelName'].map(key => get(comment, key))]) {
    const version = naiVersion(candidate);
    if (version) return version;
  }
  const nested = typeof raw === 'string' && /DiffusionModelMetaName\.NAIv\d+(?:_\d+)?|nai-diffusion-(?:furry-)?\d+(?:-\d+)?/.exec(raw);
  return (nested && naiVersion(nested[0])) || 'NAI';
}

/* ---- 名字 → 家族 ---- */

// 放大、分割、打标、ControlNet 这类辅助模型不算底模。
const AUXILIARY = word('seedvr|esrgan|ultrasharp|animesharp|remacri|swinir|swin2sr|<b>hat</b>|omnisr|nmkd|' +
  'realplksr|ani4k|janai|clearreality|nomos|superscale|upscale|(?:^|[\\\\/_\\-])(?:sam|sam2|sam3)[._v\\-]|sam_vit|groundingdino|birefnet|rmbg|' +
  'yolo|bbox[\\\\/]|segm[\\\\/]|detector|depth[_\\-]?anything|midas|dwpose|openpose|sdpose|' +
  'controlnet|control_v\\d|control-lora|ip[\\-_]?adapter|clip[_\\-]?vision|tagger|wd-|gfpgan|codeformer|\\.pth$|\\.pt$|\\.onnx$');

const NAME_RULES = [
  ['HunyuanImage', 'hunyuan'], // 排在 Anima 前面：hunyuANIMAge 里也有 anima
  ['Krea2', 'krea[\\s_\\-]?2'],
  ['MOSS-Image', 'moss[\\s_\\-]?image|(?:^|[\\\\/_\\[])moss(?:[\\\\/_\\]\\-]|融模)|pornmastermoss|haremmoss'],
  ['Anima', 'anima(?!gine|te|tion|l)|<b>amina[\\-_]|qingwei|\\[anima\\]'],
  ['Qwen-Image', 'qwen[\\s_\\-]?image|qwen[\\-_]rapid'],
  ['Flux', 'flux'],
  ['Chroma', 'chroma'],
  ['Z-Image', 'z[\\s_\\-]?image'],
  ['NewBie', 'newbie'],
  ['HiDream', 'hidream'],
  ['Lumina', 'lumina'],
  ['SD3', '<b>sd3|sd[\\s_\\-]?3\\.5|stable[\\s_\\-]?diffusion[\\s_\\-]?3'],
  ['Wan', '(?:^|[\\\\/_\\-])wan[\\s_\\-]?2'],
  ['NoobAI', 'noob|nai[\\s_\\-]?xl|ckxl|chenkin|v[\\s_\\-]?pred|shadow(?:neo)?forge'],
  ['Pony', 'pony|pdxl|autismmix'],
  ['Illustrious', 'illustrious|illu|(?:^|[^a-z])il(?:xl|v?\\d)|_il[v\\d]|(?:^|[^a-z])ill(?:[^a-z]|$)|' +
    'wai[\\s_\\-]?(?:nsfw|illu)|obsession|plant[\\s_]?milk|rouwei|nova[a-z]{0,8}xl|ritual|miaomiao[\\s_]?(?:20)?harem|angir'],
  ['SDXL', 'animagine'],
  ['SD1.5', 'sd[\\s_\\-]?1\\.?5|sd15|v1-5|<b>sd1</b>'],
  ['SDXL', 'sdxl|<b>xl</b>|_xl|xl_|-xl'],
].map(([family, source]) => [family, word(source)]);

const SITE_BASES = [
  ['HunyuanImage', /hunyuan/i], ['Krea2', /krea[\s_]?2/i], ['Anima', /anima/i], ['MOSS-Image', /moss/i], ['Qwen-Image', /qwen/i], ['NoobAI', /noob/i],
  ['Illustrious', /illustrious/i], ['Pony', /pony/i], ['Flux', /flux/i], ['Chroma', /chroma/i], ['Z-Image', /z[\s_-]?image/i],
  ['HiDream', /hidream/i], ['SD3', /sd[\s_]?3/i], ['SD1.5', /sd[\s_]?1(?:\.?5)?(?![0-9])/i], ['SDXL', /sdxl|xl/i],
];
const firstFamily = (rules, value) => (value ? rules.find(([, pattern]) => pattern.test(value))?.[0] || '' : '');
const nameFamily = name => firstFamily(NAME_RULES, name);
const siteFamily = base => firstFamily(SITE_BASES, base);

// 底模文件名看不出家族时，看它配的文本编码器。
function encoderFamily(kind, name) {
  kind = kind.toLowerCase();
  name = basename(name).toLowerCase();
  if (kind === 'krea2' || /qwen[_-]?3[_-]?vl[_-]?4b|qwen3vl4b|krea2text/.test(name)) return 'Krea2';
  if (kind === 'moss_image' || name.includes('moss')) return 'MOSS-Image';
  if (kind === 'flux2' || /qwen[_-]?3[_-]?8b|qwen38b|fluxklein/.test(name)) return 'Flux';
  if (/qwen[_-]?3[_-]?0?\.?6b|qwen306b|qwen3-0\.6b|qwen3508b|anima.*_txt/.test(name)) return 'Anima';
  if (kind === 'qwen_image' || /qwen[_-]?2\.?5[_-]?vl|qwen3vl[_-]?8b|qwen3\.5.*qwen_image/.test(name)) return 'Qwen-Image';
  if (kind === 'chroma') return 'Chroma';
  if (kind === 'hidream') return 'HiDream';
  if (kind === 'hunyuan_image' || kind === 'hunyuan_image_2') return 'HunyuanImage';
  if (kind === 'sd3') return 'SD3';
  if (/qwen[_-]?3[_-]?4b(?!.*vl)/.test(name)) return 'Z-Image';
  if (kind === 'lumina2') return name.includes('newbie') ? 'NewBie' : 'Lumina';
  return kind === 'flux' ? 'Flux' : '';
}

/* ---- ComfyUI 通用 ---- */

const FAMILY_LOADERS = [['MOSS-Image', /^moss.*load/i], ['Anima', /^anima.*load/i], ['NewBie', /newbie.*load/i]];
const NODE_FAMILIES = [['Anima', /^anima|anima(?:booster|pid|teacache|flow)/i], ['Krea2', /krea2/i], ['MOSS-Image', /^moss/i], ['NewBie', /newbie/i]];
const NAI_NODES = /^NAI|NovelAI|NAID$|^GenerateNAID|^ModelOptionNAID/i;
const LOADER_CLASS = /load|checkpoint|unet|diffusionmodel/i;
const NOT_IMAGE_LOADER = /upscale|sam|detector|yolo|tagger|llm|llama|seedvr|controlnet|clip|vae|lora|ipadapter|style|bbox|segm|grounding|depth|birefnet|rmbg|image$|imageloader|loadimage/i;
const MODEL_KEYS = ['ckpt_name', 'unet_name', 'model_name', 'diffusion_model', 'base_ckpt_name'];
const UPSTREAM_KEYS = ['model', 'guider', 'unet', 'diffusion_model', 'model_opt', 'pipe', 'basic_pipe', 'sdxl_tuple', 'model1', 'base_model'];
const LATENT_KEYS = ['latent_image', 'latent', 'samples', 'latents', 'LATENT'];
const MODEL_FILE = /\.(?:safetensors|ckpt|gguf|sft|pt|bin)$/i;
const SAMPLER = /sampler|detailer|hiresfix/i;
const NOT_SAMPLER = /select|scheduler|sigma|NAI|NovelAI|sampler_name/i;

const isLink = value => Array.isArray(value) && value.length === 2 && (typeof value[0] === 'string' || Number.isInteger(value[0])) && Number.isInteger(value[1]);
const isSampler = cls => SAMPLER.test(cls) && !NOT_SAMPLER.test(cls);
const loaderFamily = cls => firstFamily(FAMILY_LOADERS, cls);

function majority(families) {
  const counts = new Map();
  for (const family of families) counts.set(family, (counts.get(family) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; // 票数相同取先出现的
}

// 0 空白潜空间（出图主采样器）、2 从图片编码、3 接在另一个采样器后面、1 不确定
function latentKind(cls) {
  if (/empty.*latent|latent.*empty/i.test(cls)) return 0;
  if (/vaeencode|encode.*latent|inpaint/i.test(cls)) return 2;
  return isSampler(cls) ? 3 : null;
}

function compareKeys(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

const newEvidence = () => ({
  primary: '', primaryFamily: '', loaded: [], loaderFamilies: [], siteBase: '', siteName: '',
  encoders: [], nodes: [], nai: '', bundled: false, latentArea: 0,
});

function addEncoder(evidence, cls, kind, name) {
  const family = encoderFamily(kind, name) || loaderFamily(cls) || (cls.includes('Anima') ? 'Anima' : '');
  if (family) evidence.encoders.push(family);
}

function addLatentSize(evidence, width, height) {
  if (typeof width === 'number' && typeof height === 'number') evidence.latentArea = Math.max(evidence.latentArea, Math.trunc(width) * Math.trunc(height));
}

/* ---- ComfyUI 接口图（prompt 字段） ---- */

export function isApiGraph(graph) {
  return isObject(graph) && Object.values(graph).some(node => isObject(node) && 'class_type' in node);
}

function linkedFile(graph, value) {
  for (let step = 0; step < 4 && isLink(value); step++) {
    const node = get(graph, String(value[0]));
    if (!isObject(node)) return '';
    const inputs = Object.values(inputsOf(node));
    const file = inputs.find(item => typeof item === 'string' && MODEL_FILE.test(item.trim()));
    if (file) return file;
    value = inputs.find(isLink);
  }
  return '';
}

function nodeModelName(node, graph) {
  const cls = classOf(node);
  const inputs = inputsOf(node);
  for (const key of MODEL_KEYS) {
    let value = get(inputs, key);
    if (isLink(value) && LOADER_CLASS.test(cls)) value = linkedFile(graph, value);
    value = textOf(value);
    if (!value || AUXILIARY.test(value)) continue;
    if (key === 'model_name' && (!LOADER_CLASS.test(cls) || NOT_IMAGE_LOADER.test(cls))) continue;
    return value;
  }
  return '';
}

function latentOrigin(graph, node) {
  for (let step = 0; step < 10; step++) {
    const inputs = inputsOf(node);
    const key = LATENT_KEYS.find(name => isLink(get(inputs, name)));
    if (!key) return 1;
    node = get(graph, String(inputs[key][0]));
    if (!isObject(node)) return 1;
    const kind = latentKind(classOf(node));
    if (kind !== null) return kind;
  }
  return 1;
}

function traceLoader(graph, start) {
  const seen = new Set();
  let frontier = [start];
  for (let step = 0; step < 40 && frontier.length; step++) {
    const next = [];
    for (const id of frontier) {
      if (seen.has(id)) continue;
      seen.add(id);
      const node = get(graph, id);
      if (!isObject(node)) continue;
      if (id !== start) {
        const name = nodeModelName(node, graph);
        if (name) return [name, ''];
        const family = loaderFamily(classOf(node));
        if (family) return ['', family];
      }
      const inputs = inputsOf(node);
      let found = UPSTREAM_KEYS.map(key => get(inputs, key)).filter(isLink);
      if (id !== start && !found.length) {
        found = Object.entries(inputs).filter(([key, value]) => isLink(value) && /model|input|any|on_true|on_false|select/i.test(key)).map(([, value]) => value);
      }
      next.push(...found.map(link => String(link[0])));
    }
    frontier = next;
  }
  return ['', ''];
}

// 出图的主采样器排最前：先看是不是从空白开始，再看是不是满降噪，最后按节点号。
function orderedSamplers(graph) {
  const rows = [];
  for (const [id, node] of Object.entries(graph)) {
    if (!isObject(node)) continue;
    const cls = classOf(node);
    const inputs = inputsOf(node);
    if (!isSampler(cls) && !('steps' in inputs && ['model', 'guider', 'pipe'].some(key => key in inputs))) continue;
    const denoise = typeof inputs.denoise === 'number' ? inputs.denoise : /detailer|upscale|hiresfix/i.test(cls) ? 0.5 : 1;
    const head = id.split(':')[0];
    const digits = /^\d+$/.test(head);
    rows.push({ id, node, key: [latentOrigin(graph, node), denoise < 0.99 ? 1 : 0, digits ? 0 : 1, digits ? Number(head) : id] });
    if (rows.length >= MAX_SAMPLERS) break;
  }
  return rows.sort((a, b) => compareKeys(a.key, b.key));
}

function readApiGraph(graph, evidence) {
  for (const node of Object.values(graph)) {
    if (!isObject(node)) continue;
    const cls = classOf(node);
    const inputs = inputsOf(node);
    if (NAI_NODES.test(cls)) {
      const version = naiVersion(inputs.model) || naiVersion(inputs.model_name);
      if (version) evidence.nai = version;
      else if (/sampler|generate|texttoimage/i.test(cls) && !evidence.nai) evidence.nai = 'NAI';
    }
    const name = nodeModelName(node, graph);
    if (name) {
      evidence.loaded.push(name);
      if ('ckpt_name' in inputs && !/unet|diffusion/i.test(cls)) evidence.bundled = true;
    }
    const isEncoder = /cliploader|textencoderloader|clip_loader/i.test(cls);
    if (!isEncoder && !name && loaderFamily(cls)) evidence.loaderFamilies.push(loaderFamily(cls));
    evidence.siteBase ||= textOf(inputs._base_model) || textOf(inputs.base_model_type);
    evidence.siteName ||= textOf(inputs.tams_ckpt_name);
    if (isEncoder) {
      for (const key of ['clip_name', 'clip_name1', 'clip_name2', 'clip_name3', 'text_encoder']) {
        if (typeof inputs[key] === 'string') addEncoder(evidence, cls, textOf(inputs.type), textOf(inputs[key]));
      }
    }
    for (const [family, pattern] of NODE_FAMILIES) if (pattern.test(cls)) evidence.nodes.push(family);
    if (/emptylatent|emptysd3latent|emptyflux2latent/i.test(cls)) addLatentSize(evidence, inputs.width, inputs.height);
    if (textOf(inputs.sampler_name).toLowerCase().includes('sdxl')) evidence.nodes.push('SDXL');
    const task = siteFamily(textOf(inputs.task_type));
    if (task) evidence.nodes.push(task);
  }
  for (const { id } of orderedSamplers(graph)) {
    const [name, family] = traceLoader(graph, id);
    if (name || family) { evidence.primary = name; evidence.primaryFamily = family; break; }
  }
}

/* 主采样器接的正负面提示词。文字可能隔着几层节点（条件合并、Flux 引导、字符串节点）。
   找不到就返回空串，由投稿人自己填。 */
const TEXT_KEYS = ['text', 'text_g', 'prompt', 'positive', 'string', 'value', 'conditioning', 'conditioning_1'];
function linkedText(graph, link, seen = new Set()) {
  const id = isLink(link) ? String(link[0]) : '';
  if (!id || seen.has(id) || seen.size > 40) return '';
  seen.add(id);
  const inputs = inputsOf(get(graph, id));
  for (const key of TEXT_KEYS) {
    const value = get(inputs, key);
    if (typeof value === 'string' && value.trim()) return value;
    const found = linkedText(graph, value, seen);
    if (found) return found;
  }
  return '';
}

export function comfyPrompts(value) {
  const graph = load(value);
  const empty = { prompt: '', negative: '' };
  if (!isApiGraph(graph) || Object.keys(graph).length > MAX_NODES) return empty;
  for (const { node } of orderedSamplers(graph)) {
    const inputs = inputsOf(node);
    const guider = isLink(inputs.guider) ? inputsOf(get(graph, String(inputs.guider[0]))) : {};
    const prompt = linkedText(graph, inputs.positive) || linkedText(graph, guider.positive) || linkedText(graph, guider.conditioning);
    if (prompt) return { prompt, negative: linkedText(graph, inputs.negative) || linkedText(graph, guider.negative) };
  }
  return empty;
}

/* ---- ComfyUI 工作流（workflow 字段，含子图） ---- */

const UI_LOADER = /checkpointloader|unetloader|unet loader|diffusionmodelloader|easy (?:full|comfy|a1111)loader|efficient loader|eff\. loader/i;
const UI_ENCODER = /cliploader/i;
const SUBGRAPH_INPUT = -10;
const WIDGET_INDEX = { ckpt_name: 0, unet_name: 0, clip_name: 0, vae_name: 0, model_name: 0, type: 1 };
const isMuted = node => [2, 4].includes(get(node, 'mode'));
const widgetSlots = node => listOf(get(node, 'inputs')).filter(slot => isObject(slot) && slot.widget);

// 子图外面改过的控件值，换算成「子图第几个输入 → 值」。
function promotedValues(definition, instance) {
  const values = get(instance, 'widgets_values');
  const out = new Map();
  if (!Array.isArray(values)) return out;
  const slots = listOf(get(definition, 'inputs')).filter(isObject).map(slot => slot.name);
  const names = widgetSlots(instance).map(slot => slot.name);
  if (names.length && names.length === values.length) {
    slots.forEach((name, index) => { if (names.includes(name)) out.set(index, values[names.lastIndexOf(name)]); });
  } else if (values.length === slots.length) {
    values.forEach((value, index) => out.set(index, value));
  }
  return out;
}

function uiGraphs(workflow) {
  const definitions = new Map();
  const pending = [workflow];
  while (pending.length && definitions.size < MAX_NODES) {
    for (const subgraph of listOf(get(get(pending.pop(), 'definitions'), 'subgraphs'))) {
      if (isObject(subgraph) && !definitions.has(subgraph.id)) { definitions.set(subgraph.id, subgraph); pending.push(subgraph); }
    }
  }
  const result = [];
  const queue = [[workflow, null]];
  const entered = new Set();
  let total = 0;
  while (queue.length) {
    const [current, instance] = queue.shift();
    const list = listOf(get(current, 'nodes')).filter(node => isObject(node) && 'id' in node);
    total += list.length;
    if (total > MAX_NODES) return [];
    const nodes = new Map(list.map(node => [node.id, node]));
    const links = new Map();
    for (const link of listOf(get(current, 'links'))) {
      if (Array.isArray(link) && link.length >= 3) links.set(link[0], [link[1], link[2]]);
      else if (isObject(link) && 'id' in link) links.set(link.id, [link.origin_id, link.origin_slot]);
    }
    result.push({ nodes, links, promoted: promotedValues(current, instance) });
    for (const node of nodes.values()) {
      if (definitions.has(node.type) && !entered.has(node.type) && !isMuted(node)) {
        entered.add(node.type);
        queue.push([definitions.get(node.type), node]);
      }
    }
  }
  return result;
}

function uiInput({ nodes, links }, node, names) {
  const slot = listOf(get(node, 'inputs')).find(item => isObject(item) && names.includes(item.name) && item.link != null);
  const origin = slot && links.get(slot.link);
  return (origin && nodes.get(origin[0])) || null;
}

function uiStrings({ links, promoted }, node) {
  const values = listOf(get(node, 'widgets_values')).slice();
  if (promoted.size) {
    const slots = widgetSlots(node);
    const positional = slots.length === values.length;
    slots.forEach((slot, index) => {
      const origin = slot.link != null && links.get(slot.link);
      if (!origin || origin[0] !== SUBGRAPH_INPUT || !promoted.has(origin[1])) return;
      const target = positional ? index : WIDGET_INDEX[slot.name];
      if (target < values.length) values[target] = promoted.get(origin[1]);
    });
  }
  return values.map(textOf).filter(Boolean);
}

function uiTrace(graph, node) {
  for (let step = 0; step < 30; step++) {
    node = uiInput(graph, node, ['model', 'guider', 'MODEL', 'unet', 'pipe']);
    if (!node) break;
    const kind = classOf(node, 'type');
    const [name] = uiStrings(graph, node);
    if (UI_LOADER.test(kind) && name && !AUXILIARY.test(name)) return [name, ''];
    if (loaderFamily(kind) && !UI_ENCODER.test(kind)) return ['', loaderFamily(kind)];
  }
  return ['', ''];
}

function uiLatentOrigin(graph, node) {
  for (let step = 0; step < 10; step++) {
    node = uiInput(graph, node, LATENT_KEYS);
    if (!node) return 1;
    const kind = latentKind(classOf(node, 'type'));
    if (kind !== null) return kind;
  }
  return 1;
}

function readWorkflow(workflow, evidence) {
  const samplers = [];
  for (const graph of uiGraphs(workflow)) {
    for (const node of graph.nodes.values()) {
      if (isMuted(node)) continue;
      const kind = classOf(node, 'type');
      const values = listOf(get(node, 'widgets_values'));
      const strings = uiStrings(graph, node);
      if (NAI_NODES.test(kind)) evidence.nai = strings.map(naiVersion).find(Boolean) || evidence.nai;
      if (UI_LOADER.test(kind) && strings.length && !AUXILIARY.test(strings[0])) {
        evidence.loaded.push(strings[0]);
        if (/checkpoint/i.test(kind)) evidence.bundled = true;
      } else if (UI_ENCODER.test(kind) && strings.length) {
        addEncoder(evidence, kind, strings[1] || '', strings[0]);
      } else if (loaderFamily(kind)) {
        evidence.loaderFamilies.push(loaderFamily(kind));
      }
      for (const [family, pattern] of NODE_FAMILIES) if (pattern.test(kind)) evidence.nodes.push(family);
      if (/emptylatent/i.test(kind)) addLatentSize(evidence, values[0], values[1]);
      if (isSampler(kind) && samplers.length < MAX_SAMPLERS) {
        const denoise = kind === 'KSampler' && values.length >= 7 && typeof values[6] === 'number' ? values[6] : 1;
        samplers.push({ graph, node, key: [uiLatentOrigin(graph, node), denoise < 0.99 ? 1 : 0, samplers.length] });
      }
    }
  }
  if (evidence.primary || evidence.primaryFamily) return;
  for (const { graph, node } of samplers.sort((a, b) => compareKeys(a.key, b.key))) {
    const [name, family] = uiTrace(graph, node);
    if (name || family) { evidence.primary = name; evidence.primaryFamily = family; return; }
  }
  evidence.primary = evidence.loaded[0] || '';
}

/* ---- 在线出图站与 webui ---- */

function readSiteData(fields, evidence) {
  const data = load(fields.generation_data);
  if (!isObject(data)) return;
  const models = listOf(data.models).filter(isObject);
  const checkpoint = models.find(model => ['CHECKPOINT', 'UNET', 'BASE_MODEL'].includes(String(model.type || '').toUpperCase()));
  evidence.siteName ||= textOf(checkpoint?.label) || textOf(checkpoint?.modelFileName);
  evidence.siteBase ||= textOf(checkpoint?.baseModel) || models.map(model => textOf(model.baseModel)).find(Boolean) || textOf(data.baseModel);
}

function readWebui(text, evidence, useModelName) {
  const tail = text.slice(Math.max(0, text.lastIndexOf('\nSteps:'))).slice(0, MAX_SETTINGS);
  const airs = [...tail.matchAll(/\burn:air:([a-z0-9._-]+):(checkpoint|lora|lycoris|locon|embedding|dora)\b/gi)];
  const checkpoints = airs.filter(found => found[2].toLowerCase() === 'checkpoint');
  evidence.siteBase ||= majority((checkpoints.length ? checkpoints : airs).map(found => found[1]));
  const settings = {};
  const plain = tail.replace(/"[^"\\]*(?:\\.[^"\\]*)*"/g, '""'); // 引号里是 LoRA、提示词模板，会混进同名的键
  for (const [, key, value] of plain.matchAll(/(?:^|,\s*|\n)(Model|Size|Module 1|Sampler|Version):\s*([^,\n]*)/g)) settings[key] ??= value.trim();
  const model = textOf(settings.Model);
  if (useModelName && model && !AUXILIARY.test(model) && model.toLowerCase() !== 'none') {
    evidence.primary = model;
    evidence.loaded.push(model);
    evidence.bundled ||= !/comfyui/i.test(settings.Version || '');
  }
  const size = /^(\d{1,6})\s*x\s*(\d{1,6})/.exec(settings.Size || '');
  if (size) evidence.latentArea = Number(size[1]) * Number(size[2]);
  const encoder = settings['Module 1'] && encoderFamily('', textOf(settings['Module 1']));
  if (encoder) evidence.encoders.push(encoder);
  if (/sdxl/i.test(settings.Sampler || '')) evidence.nodes.push('SDXL');
}

/* ---- 底模显示名 ---- */

const CANONICAL = [
  [/^anima[-_ ]?base[-_ ]?(?:202605[-_])?v?1\.?0|^animabasev10|^anima_base-v1\.0/i, 'Anima Base v1.0'],
  [/^anima[-_ ]?preview[-_ ]?3/i, 'Anima Preview 3'],
  [/^anima[-_ ]?preview/i, 'Anima Preview'],
  [/^anima[-_ ]?aesthetic[-_ ]?v?1\.?1/i, 'Anima Aesthetic v1.1'],
  [/^anima[-_ ]?aesthetic[-_ ]?v?1\.?0/i, 'Anima Aesthetic v1.0'],
  [/^anima[-_ ]?turbo[-_ ]?v?1\.?1/i, 'Anima Turbo v1.1'],
  [/^anima[-_ ]?turbo[-_ ]?v?1\.?0/i, 'Anima Turbo v1.0'],
  [/^anima[-_ ]?2\.?9b[-_ ]?preview/i, 'Anima 2.9B Preview'],
  [/^anima[-_ ]?2\.?9b/i, 'Anima 2.9B'],
  [/^krea2[-_ ]?turbo[-_ ]?anime/i, 'Krea2 Turbo Anime'],
  [/^krea2[-_ ]?turbo(?!.*(?:nsfw|uncensored))/i, 'Krea2 Turbo'],
  [/^moss[-_ ]?image[-_ ]?sft[-_ ]?turbo/i, 'MOSS-Image SFT Turbo'],
  [/^moss[-_ ]?image[-_ ]?sft/i, 'MOSS-Image SFT'],
  [/^moss[-_ ]?image[-_ ]?heal/i, 'MOSS-Image Heal'],
  [/^moss[-_ ]?image[-_ ]?base/i, 'MOSS-Image Base'],
  [/^qwen[-_ ]?image[-_ ]?edit[-_ ]?\d+/i, 'Qwen-Image Edit'],
  [/^qwen[-_ ]?image[-_ ]?2\.?1/i, 'Qwen-Image 2.1'],
  [/^flux[-_ .]?2[-_ ]?klein[-_ ]?9b(?:[-_ ]?(?:kv|fp8|bf16|q\d)|$)/i, 'Flux.2 Klein 9B'],
  [/^flux[-_ .]?2[-_ ]?klein[-_ ]?4b(?:[-_ ]?(?:kv|fp8|bf16|q\d)|$)/i, 'Flux.2 Klein 4B'],
  [/^animagine[-_ ]?xl[-_ ]?4/i, 'Animagine XL 4.0'],
];
const WAI = /wai[-_ ]?(?:nsfw[-_ ]?)?illustrious(?:[-_ ]?sdxl)?[-_ ]?v?(\d{2,3})/i;
// 文件名末尾的量化、精度、日期后缀，同一个底模不该因此拆成几个。
const QUANT_SUFFIX = /(?:[-_. ](?:fp8(?:_e4m3fn)?(?:_scaled)?|fp16|bf16|fp32|int8(?:[-_]?convrot)?(?:[-_]?attn)?|int8c|int8mixed|convrot(?:[-_]?int8mixed)?|nvfp4|mxfp8(?:mixed)?|fp8mixed|w4a4|w4a8(?:_gptq)?|q\d_k(?:_[ms])?|q\d_0|pruned|scaled|full|\d{6,8})|\.[A-Za-z0-9]{4})+$/i;
const trimEnds = (text, chars) => {
  let from = 0, to = text.length;
  while (from < to && chars.includes(text[from])) from++;
  while (to > from && chars.includes(text[to - 1])) to--;
  return text.slice(from, to);
};

export function checkpointName(name) {
  if (!name) return '';
  let stem = basename(name).replace(/\.(?:safetensors|ckpt|gguf|pt|pth|bin|sft)$/i, '').replace(/\.(?:safetensors|ckpt|gguf)$/i, '');
  stem = trimEnds(stem.replace(/\s*\(\d+\)$/, ''), ' .').replace(/\s*\[[0-9a-f]{8,10}\]$/i, '');
  const known = CANONICAL.find(([pattern]) => pattern.test(stem));
  if (known) return known[1];
  const wai = WAI.exec(stem);
  if (wai) return 'WAI-Illustrious v' + (wai[1].length === 3 && wai[1].endsWith('0') ? wai[1].slice(0, 2) : wai[1]);
  const trimmed = trimEnds(stem.replace(QUANT_SUFFIX, ''), ' -_.');
  return [...([...trimmed].length < 4 ? stem : trimmed)].slice(0, CHECKPOINT_MAX).join('');
}

/* ---- 汇总 ---- */

const CLEARLY_SDXL = /illustrious|noob|pony|sdxl|naixl|nai[_-]xl|vpred|v-pred/i;
function decide(evidence) {
  if (evidence.nai) return { model: evidence.nai, checkpoint: '' };
  const name = evidence.primary || (evidence.primaryFamily ? '' : evidence.loaded[0] || '');
  // Tensor.Art 把底模存成「EMS-编号-EMS」，名字要看站点自己写的那份。
  const ems = /^EMS-(\d+)-EMS/.exec(basename(name));
  const display = !name || ems ? evidence.siteName || (ems ? 'Tensor.Art #' + ems[1] : '') : '';
  const byLoader = evidence.primaryFamily || majority(evidence.loaderFamilies);
  const byEncoder = majority(evidence.encoders);
  let family = nameFamily(name) || nameFamily(display);
  // 名字只是沾了 xl、il 这类字样，加载器或编码器却明确是别的架构：以后者为准。
  const other = byLoader || byEncoder;
  if (SDXL_FAMILIES.includes(family) && other && !SDXL_FAMILIES.includes(other) && !CLEARLY_SDXL.test(name)) family = other;
  family ||= evidence.primaryFamily || siteFamily(evidence.siteBase) || byLoader || byEncoder || majority(evidence.nodes);
  // 名字认不出、但底模自带文本编码器：按出图尺寸分 SDXL 和 SD1.5。
  if (!family && name && evidence.bundled) {
    if (evidence.latentArea >= 700000) family = 'SDXL';
    else if (evidence.latentArea > 0 && evidence.latentArea <= 450000) family = 'SD1.5';
  }
  return { model: family || LOCAL_UNKNOWN, checkpoint: checkpointName(display || name) };
}

/* fields 是图片里读出的「键 → 文本」。认不出是什么图时返回空串，不猜。 */
export function classifyModel(fields) {
  const none = { model: '', checkpoint: '' };
  if (!isObject(fields)) return none;
  try {
    const graph = load(fields.prompt);
    const workflow = load(fields.workflow);
    const parameters = typeof fields.parameters === 'string' ? fields.parameters
      : typeof fields.UserComment === 'string' && fields.UserComment.includes('Steps:') ? fields.UserComment : '';
    const comfy = Boolean(workflow) || /^comfyui$/i.test(textOf(fields.Version)) || /version: comfyui/i.test(parameters);
    const nai = fromNovelai(fields);
    if (nai && !(comfy && graph)) return { model: nai, checkpoint: '' };

    const evidence = newEvidence();
    const apiGraph = isApiGraph(graph);
    if (apiGraph && Object.keys(graph).length <= MAX_NODES) readApiGraph(graph, evidence);
    readSiteData(fields, evidence);
    if (parameters && !evidence.nai) readWebui(parameters, evidence, !(evidence.primary || evidence.primaryFamily));
    if (isObject(workflow) && !evidence.nai && !(apiGraph && evidence.primary)) readWorkflow(workflow, evidence);
    const task = siteFamily(textOf(get(load(fields.extra), 'task_type')));
    if (task) evidence.nodes.push(task);

    if (nai && !evidence.primary && !evidence.nai) return { model: nai, checkpoint: '' };
    const found = evidence.nai || evidence.primary || evidence.primaryFamily || evidence.siteBase || evidence.siteName
      || evidence.loaded.length || evidence.loaderFamilies.length || evidence.encoders.length || evidence.nodes.length;
    if (found) return decide(evidence);
    return apiGraph || isObject(workflow) || parameters ? { model: LOCAL_UNKNOWN, checkpoint: '' } : none;
  } catch {
    return none;
  }
}

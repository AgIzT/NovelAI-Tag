// 纯配方只按有效正向词比对，不读取标题、署名、标签、种子或画面。分片随词典发布。
import { createAtlasDataReader, normalizedDataPrefix } from './_atlas_data.js';
import { STYLE_RETURN_BOOKS } from '../site/assets/community/constants.js';

const DEFAULTS = new Set(['masterpiece', 'very aesthetic', 'no text']);
const models = ['NAI v5', 'NAI v4.5'];
const failure = (message, status) => Object.assign(new Error(message), { status });

export function styleTokens(text) {
  const tokens = String(text || '').replace(/<\/?artist>/gi, '').split(/[,，\r\n]/)
    .map(s => s.toLowerCase().replaceAll('_', ' ').replace(/\\([()])/g, '$1').replace(/\s+/g, ' ').trim().replace(/ *: */g, ':'))
    .filter(Boolean);
  while (tokens.length >= 3) {
    const end = tokens.slice(-3);
    if (new Set(end).size !== 3 || !end.every(tag => DEFAULTS.has(tag))) break;
    tokens.length -= 3;
  }
  return tokens;
}

export async function styleDigest(tokens) {
  const bytes = new TextEncoder().encode(JSON.stringify(tokens));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function styleInputs(record) {
  const prompts = new Map();
  for (const image of record.images || []) {
    const roles = Array.isArray(image.characterPrompts) ? image.characterPrompts : record.characterPrompts;
    if (roles?.some(slot => slot?.prompt?.trim())) return null;
    const tokens = styleTokens(typeof image.rawTag === 'string' ? image.rawTag : record.prompt);
    if (!tokens.length) return null;
    prompts.set(JSON.stringify(tokens), tokens);
  }
  return prompts.size ? [...prompts.values()] : null;
}

// 同名、同串可在两本书或多条例图出现。优先保留明确指定的同款，再选对应模型的词条。
// 未指定来源时只标「同款画风」，并不代表作者从那里取得了提示词。
export async function lookupOriginal(record, prompts, readShard) {
  let common;
  for (const tokens of prompts) {
    const hash = await styleDigest(tokens);
    const shard = await readShard(hash[0]);
    const matches = (shard[hash] || []).filter(([book, id, adult]) =>
      STYLE_RETURN_BOOKS[book] && id && (!adult || record.nsfw));
    if (!matches.length) return null;
    common = common ? common.filter(([book, id]) => matches.some(row => row[0] === book && row[1] === id)) : matches;
  }
  if (!common?.length) throw Object.assign(failure('这些图片只用了不同的站内画风，请按词条分开投稿。', 400),
    { splitStyles: true });
  const preferred = record.refEntry;
  const model = models.indexOf(record.images[0]?.model || record.model);
  const [book, entryId, restricted] = common.find(([n, id]) => STYLE_RETURN_BOOKS[n] === preferred?.codexId && id === preferred?.entryId)
    || common.find(([n]) => n === model) || common[0];
  return { codexId: STYLE_RETURN_BOOKS[book], entryId, ...(restricted && { restricted: true }) };
}

// 只查新稿或改过提示词的稿件。旧数据版本没有分片时沿用已有机审比对，已核实的原样稿始终受限。
// 读取有故障仍可收稿，在批准前重试。不能把读取失败当作没有命中。
export async function checkOriginalStyle(env, record, { publishing = false } = {}) {
  if (record.styleOriginal || (record.styleChecked && !publishing) || !env.ATLAS_DATA_BUCKET) return;
  const prompts = styleInputs(record);
  if (!prompts) return;
  try {
    const prefix = normalizedDataPrefix(env);
    const reader = createAtlasDataReader(env.ATLAS_DATA_BUCKET, prefix);
    const { release } = await reader.pointer(env.ATLAS_DATA_POINTER || 'current.json');
    if (record.styleChecked === release) return;
    const v2 = release.startsWith('r2-');
    if (v2) {
      const { files } = await reader.manifest(release);
      if (!Object.keys(files).some(path => path.startsWith('style_returns/'))) return;
    }
    const shards = new Map();
    let legacy = false;
    async function readShard(key) {
      if (shards.has(key)) return shards.get(key);
      const path = 'style_returns/' + key + '.json';
      let shard;
      if (v2) shard = await reader.json(release, path);
      else {
        const file = await env.ATLAS_DATA_BUCKET.get(prefix + '/releases/' + release + '/' + path);
        if (!file) {
          // 旧版 v1 没有清单。只有整套分片不存在时才沿用未核对的旧流程。
          const sentinel = key === '0' ? '1' : '0';
          if (shards.size || await env.ATLAS_DATA_BUCKET.head(prefix + '/releases/' + release + '/style_returns/' + sentinel + '.json')) {
            throw failure('缺少画风分片', 503);
          }
          legacy = true;
          return {};
        }
        shard = await file.json();
      }
      shards.set(key, shard);
      return shard;
    }
    const ref = await lookupOriginal(record, prompts, readShard);
    if (ref) record.styleOriginal = ref;
    if (!legacy) record.styleChecked = release;
  } catch (error) {
    if (error.splitStyles) throw error;
    if (publishing) throw failure('暂时无法核对画师词典，投稿仍未公开，请稍后重试。', 503);
  }
}

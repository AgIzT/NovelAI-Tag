// 只附带词典和后台比对信息。既不询问模型，也不据此更改审核结果。
import { createAtlasDataReader, normalizedDataPrefix } from './_atlas_data.js';
import { communityRef, hasPublicHistory } from './_lib.js';
import { styleInputs } from './_style-original.js';
import { STYLE_RETURN_BOOKS } from '../site/assets/community/constants.js';

async function currentRelease(env) {
  if (!env.ATLAS_DATA_BUCKET) return '';
  try {
    const reader = createAtlasDataReader(env.ATLAS_DATA_BUCKET, normalizedDataPrefix(env));
    return (await reader.pointer(env.ATLAS_DATA_POINTER || 'current.json')).release;
  } catch {
    // 词典不可用时不改变原有审核结果，也不根据旧词典猜测来源。
    return '';
  }
}

export async function attachStyleContext(env, items) {
  if (!items.length) return;
  const release = await currentRelease(env);
  if (release) for (const item of items) item.styleRelease = release;
}

// 原配方由站内索引核对。旧数据缺索引时才使用同版本词典的整套精确比对。
export async function readStyleReview(env, run, record, input) {
  if (record.styleOriginal || !input.styleRelease || hasPublicHistory(record) || record.returnOnly
    || !Array.isArray(input.images) || !record.images.length || input.images.length !== record.images.length) return;
  const ref = communityRef(input.styleRef);
  if (!ref || !STYLE_RETURN_BOOKS.includes(ref.codexId)) return;
  if (record.refEntry && (record.refEntry.codexId !== ref.codexId || record.refEntry.entryId !== ref.entryId)) return;
  if (!record.refEntry && record.returnSourceIds?.length) return;
  const indices = new Set(input.images.map(image => image?.index));
  if (indices.size !== record.images.length || record.images.some((_, i) => !indices.has(i))) return;
  const exact = input.styleExact === true;
  const series = typeof input.styleSeries === 'string' && /^[0-9a-f]{32}$/.test(input.styleSeries) ? input.styleSeries : '';
  if (exact ? input.styleSeries != null || record.styleChecked || !styleInputs(record) : !series) return;
  run.styleRelease ??= await currentRelease(env);
  if (input.styleRelease !== run.styleRelease) return;
  return { refEntry: ref, matched: !record.refEntry, ...(exact ? { level: 'same' } : { series }) };
}

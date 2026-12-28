// 编辑稿只按当前草稿序号复用旧图，换图只认本次上传清单。客户端不能指定存储路径、原图参数可信度或其他稿件的图片。
import { LIMITS, characterSlots, cleanText, imageUrl, normalizeImageFile, normCommunityImage } from './_lib.js';
import { applyParams, invalidRoles } from './_submission_image_fields.js';
import { digestHex, submissionIdentity, validRequestKey } from './_community-owner.js';
import { collectUploads, finishManifest, manifestParts, partKey, readManifest, UPLOAD_TYPES } from './_submission_uploads.js';
import { SUBMISSION_LIMITS } from '../site/assets/community/submission-limits.js';
import { isKnownModel } from '../site/assets/community/constants.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const reject = (error, status = 400) => ({ error, status });
export const draftVersion = found => digestHex(JSON.stringify([found.status, found.revision, found.etag, found.record]));

function words(image, record) {
  return { rawTag: image.rawTag ?? record.prompt, negative: image.negative ?? record.negative,
    characterPrompts: image.characterPrompts ?? record.characterPrompts ?? [] };
}

function expand(record) {
  const fallback = record.images.some(image => image.model) ? '' : record.model;
  return record.images.map(image => normCommunityImage({ ...image, ...words(image, record), model: image.model || fallback }));
}

export function artworkDraft(env, record, visible) {
  const draft = record.amendment?.artwork || record;
  return expand(draft).map((image, index) => ({
    index, url: !visible ? '' : image.key ? imageUrl(env, image.key) : normalizeImageFile(image.file),
    prompt: image.rawTag, negative: image.negative, characterPrompts: image.characterPrompts,
    model: image.model || '', promptEdited: !!image.promptEdited, hasParams: Boolean(image.params),
  }));
}

function editWords(image, row) {
  const next = { rawTag: cleanText(row.prompt, LIMITS.prompt), negative: cleanText(row.negative, LIMITS.negative),
    characterPrompts: characterSlots(row.characterPrompts) };
  if (!same(words(image, {}), next)) image.promptEdited = true;
  if ((image.model || '') !== row.model) {
    delete image.checkpoint;
    delete image.modelBy;
    delete image.model;
    if (row.model) Object.assign(image, { model: row.model, modelBy: 'author' });
  }
  return normCommunityImage({ ...image, ...next });
}

// 用独立的名称保存编辑图，不覆盖首发时上传的同名文件。
const editKey = (id, part) => `community/img/${id}/edit-${part.sha256}${part.kind === 'original' ? '.orig' : ''}.${part.ext}`;

// 临时上传与投稿分开命名，最终路径仍归原投稿。流式复制，单张原图可达 50 MB。
async function storeUploads(env, manifest, id) {
  const bucket = env.STRINGS_BUCKET;
  const parts = [...new Map(manifestParts(manifest.images).map(part => [editKey(id, part), part]))];
  for (let i = 0; i < parts.length; i += 3) {
    await Promise.all(parts.slice(i, i + 3).map(async ([key, part]) => {
      const source = await bucket.get(partKey(manifest.id, part));
      if (!source) throw new Error('图片上传已失效');
      await bucket.put(key, source.body, { sha256: part.sha256, onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: UPLOAD_TYPES[part.ext], cacheControl: 'public, max-age=31536000, immutable' } });
    }));
  }
}

export async function prepareArtwork(env, record, body, requestKey) {
  const rows = body.artworks;
  if (!Array.isArray(rows) || !rows.length || rows.length > SUBMISSION_LIMITS.imageCount) {
    return reject(`例图数量应为 1 至 ${SUBMISSION_LIMITS.imageCount} 张`);
  }
  const source = record.amendment?.artwork || record;
  const original = expand(record), current = expand(source);
  const seen = new Set(), images = [];
  const additions = rows.filter(row => row?.index === null).length;
  let manifest, ready;
  if (additions) {
    if (body.consent !== true) return reject('请确认新图片的授权');
    if (!validRequestKey(requestKey)) return reject('上传凭据无效');
    manifest = await readManifest(env, (await submissionIdentity(requestKey, true)).id);
    if (!manifest || manifest.images.length !== additions || !(ready = await collectUploads(env, manifest))) {
      return reject('图片还没传完，请重试', 409);
    }
  }
  let uploaded = 0;
  for (const [i, row] of rows.entries()) {
    const label = '第 ' + (i + 1) + ' 张';
    if (!row || typeof row.prompt !== 'string' || !row.prompt.trim() || row.prompt.length > LIMITS.prompt ||
        typeof row.negative !== 'string' || row.negative.length > LIMITS.negative ||
        !Array.isArray(row.characterPrompts) || invalidRoles(row.characterPrompts) ||
        row.characterPrompts.some(role => typeof role.prompt !== 'string' || typeof role.negative !== 'string')) {
      return reject(label + '的提示词无效，请填写正向并核对角色词和长度');
    }
    if (row.index !== null && !Number.isInteger(row.index)) return reject('例图序号无效');
    const existing = current[row.index];
    if (typeof row.model !== 'string' || (row.model && row.model !== existing?.model && !isKnownModel(row.model))) {
      return reject(label + '请选择模型或明确选择「不指定」');
    }
    if (row.index !== null) {
      if (!existing || seen.has(row.index)) return reject('例图已变化，请重新打开编辑', 409);
      seen.add(row.index);
      images.push(editWords({ ...existing }, row));
      continue;
    }
    const image = ready[uploaded], parts = manifest.images[uploaded++];
    if (row.hash !== parts.original.sha256 || row.previewHash !== parts.preview.sha256) return reject('上传图片与本次编辑不一致', 409);
    const problem = applyParams(image, { rawTag: row.prompt, negative: row.negative, characterPrompts: row.characterPrompts,
      model: row.model, modelBy: 'author', params: row.params }, i);
    if (problem) return reject(label + '的提示词或角色数超限');
    if (row.modelEdited && row.model !== image.model) {
      delete image.model;
      delete image.modelBy;
      delete image.checkpoint;
      if (row.model) Object.assign(image, { model: row.model, modelBy: 'author' });
    }
    if (image.parsed) {
      const raw = { rawTag: cleanText(image.parsed.prompt, LIMITS.prompt), negative: cleanText(image.parsed.negative, LIMITS.negative),
        characterPrompts: characterSlots(image.parsed.characterPrompts) };
      image.promptEdited = !same(raw, words(image, {}));
    } else image.promptEdited = row.promptEdited === true || !image.params;
    image.key = editKey(record.id, parts.preview);
    image.origKey = editKey(record.id, parts.original);
    image.width ||= row.width;
    image.height ||= row.height;
    images.push(normCommunityImage(image));
  }
  const coverIndex = body.coverIndex;
  if (!Number.isInteger(coverIndex) || !images[coverIndex]) return reject('请选择有效的封面');
  const changed = !same(current, images) || source.coverIndex !== coverIndex;
  const first = images[0];
  const artwork = { images, coverIndex, prompt: first.rawTag, negative: first.negative,
    characterPrompts: first.characterPrompts, model: first.model || '', perImagePrompts: true };
  // 单纯删图、换序和换封面不用重审。不把待审图因二次编辑直接转成已公开图。
  const available = [...original];
  const review = images.some(image => {
    const pos = available.findIndex(old => same(old, image));
    if (pos < 0) return true;
    available.splice(pos, 1);
    return false;
  });
  // 原图一张没留的整组换图交人工。单图稿一换一没有「局部」可言，照常先由机审看图。
  const swapOne = original.length === 1 && images.length === 1;
  const allReplaced = !swapOne && !images.some((image, i) => rows[i].index !== null && original.some(old =>
    (old.key || old.file) === (image.key || image.file) && old.origKey === image.origKey));
  return { artwork, changed, review, allReplaced, additions, sameAsPublished: same(images, original) && record.coverIndex === coverIndex,
    store: () => manifest && storeUploads(env, manifest, record.id),
    finish: () => manifest && finishManifest(env, manifest, { images: [] }) };
}

'use strict';

// 后台把同一账号的几篇已公开投稿合成一张套图，以及拆回（2026-12，规则见 docs/运维/投稿反馈后端.md「合并与拆回」）。
// 只在存储开关为 d1 时可用（新后台本来就要求）。
//
// 留下最早那篇的 ID；别的稿的图复制到它的目录下（文件名带本次合并号，不复用 key：图片按 immutable 长缓存），
// 来源稿改成已删除并记 mergedInto，记录和原目录图片都保留，拆回时照原样恢复。
// 记录、图片摘要表、挪赞、操作记录放在同一个 D1 batch 里提交。

import {
  LIMITS, COMMUNITY_ASSET_KEY_RE, PROTECTED_COMMUNITY_MEDIA_PREFIX,
  validId, cleanLine, characterSlots, normalizeCommunityRecord, rebuildCommunityAfterWrite, mergeInfo,
} from './_lib.js';
import { readRecord, commitCommunityBatch, storeMode } from './_store.js';
import {
  requireMergeLikeTables, mergeLikeStatements, splitLikeStatements, mergeLikeSummary,
} from './_engagements.js';

const MIN_MEMBERS = 2;

function fail(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

const quote = record => `「${record.title || record.id}」`;

/* ---- 读取与检查 ---- */

function memberIds(value) {
  const ids = Array.isArray(value) ? [...new Set(value.map(String).filter(validId))] : [];
  if (ids.length < MIN_MEMBERS) throw fail('至少选两篇才能合并');
  if (ids.length > LIMITS.imageCount) throw fail(`一次最多合并 ${LIMITS.imageCount} 篇`);
  return ids;
}

// found 保留原始记录（写回时不重新规范化，免得丢掉离开公开态时会被规范化掉的字段），record 是规范化后的读法。
async function readMember(env, id) {
  const found = await readRecord(env, 'community', id);
  if (!found || found.deleted) throw fail('有一篇投稿不存在或已永久删除，刷新后重选', 404);
  return { id, found, raw: found.record, record: normalizeCommunityRecord(found.record, found.status), status: found.status };
}

async function requireD1(env) {
  if (await storeMode(env) !== 'd1') throw fail('合并要先把存储切到 D1', 409);
}

// submission_id → user_id。没绑账号库返回 null（确认不了作者，一律拦下）。
async function ownerIds(env, ids) {
  const users = env?.USER_DB;
  if (!users || typeof users.prepare !== 'function') return null;
  const { results } = await users.prepare(`
    SELECT submission_id, user_id FROM submission_owners
    WHERE submission_id IN (${ids.map(() => '?').join(', ')}) AND (catalog IS NULL OR catalog = ?)
  `).bind(...ids, env.ACCOUNT_SUBMISSION_CATALOG || null).all();
  return new Map(results.map(row => [row.submission_id, row.user_id]));
}

const ratingOf = record => String(record.rating || record.level || '').toLowerCase();
const refKey = ref => (ref ? JSON.stringify([ref.codexId, ref.entryId]) : '');

function imageKeyOwner(key) {
  return COMMUNITY_ASSET_KEY_RE.exec(String(key || ''))?.[1] || '';
}

// 能不能合在一起。返回给人看的原因列表，空数组表示可以。
export function mergeProblems(members, owners) {
  const problems = [];
  for (const { record, status } of members) {
    const name = quote(record);
    if (status !== 'approved') problems.push(`${name}不是已公开的稿`);
    else if (record.withdrawnAt) problems.push(`${name}已被作者撤回`);
    if (record.amendment?.state === 'pending') problems.push(`${name}有待审的修改，先处理修改`);
    if (record.merge) problems.push(`${name}已经是合并出来的套图，要加篇先拆回再合`);
    if (record.mergedInto) problems.push(`${name}已经合并进别的套图`);
    if (!record.images.length) problems.push(`${name}没有图片`);
    else if (record.images.some(image => imageKeyOwner(image.key) !== record.id
      || (image.origKey && imageKeyOwner(image.origKey) !== record.id))) {
      problems.push(`${name}的图片不在投稿目录里（早期人工条目），不能合并`);
    }
  }
  if (!owners) problems.push('读不到账号库，确认不了是不是同一个作者');
  else {
    const unlinked = members.filter(({ id }) => !owners.get(id));
    for (const { record } of unlinked) problems.push(`${quote(record)}没有关联账号，确认不了作者`);
    if (!unlinked.length && new Set(members.map(({ id }) => owners.get(id))).size > 1) problems.push('这几篇不是同一个账号投的');
  }
  if (new Set(members.map(({ record }) => record.nsfw)).size > 1) problems.push('常规区和 NSFW 区的稿不能合在一起');
  if (new Set(members.map(({ record }) => ratingOf(record))).size > 1) problems.push('分级不同的稿不能合在一起');
  if (new Set(members.map(({ record }) => refKey(record.refEntry)).filter(Boolean)).size > 1) problems.push('这几篇挂在不同的法典词条下');
  const total = members.reduce((sum, { record }) => sum + record.images.length, 0);
  if (total > LIMITS.imageCount) problems.push(`合并后有 ${total} 张图，超过 ${LIMITS.imageCount} 张上限`);
  return problems;
}

// 按投稿时间排，最早的那篇留下来。
function ordered(members) {
  return [...members].sort((a, b) => (a.record.createdAt || 0) - (b.record.createdAt || 0) || a.id.localeCompare(b.id));
}

// 每张图写明自己的正向、负面、角色词和模型：原来缺省的从那篇的顶层补上。
function explicitPrompts(image, record) {
  const out = {
    ...image,
    rawTag: typeof image.rawTag === 'string' ? image.rawTag : record.prompt,
    negative: typeof image.negative === 'string' ? image.negative : record.negative,
    characterPrompts: characterSlots(Array.isArray(image.characterPrompts) ? image.characterPrompts : record.characterPrompts),
  };
  const model = image.model || record.model;
  if (model) out.model = model;
  return out;
}

async function loadMembers(env, ids) {
  const members = await Promise.all(ids.map(id => readMember(env, id)));
  return { members: ordered(members), owners: await ownerIds(env, ids) };
}

/* ---- 预览（合并对话框） ---- */

export async function previewMerge(env, rawIds, toItem) {
  await requireD1(env);
  const ids = memberIds(rawIds);
  const { members, owners } = await loadMembers(env, ids);
  const likes = await mergeLikeSummary(env, ids);
  return {
    targetId: members[0].id,
    problems: mergeProblems(members, owners),
    likes,
    members: members.map(({ record, status }) => ({
      ...toItem(record, status),
      effectiveImages: record.images.map(image => {
        const prompts = explicitPrompts(image, record);
        return { rawTag: prompts.rawTag, negative: prompts.negative, characterPrompts: prompts.characterPrompts, model: prompts.model || '' };
      }),
    })),
  };
}

/* ---- 合并 ---- */

function copyKey(from, targetId, mark, n) {
  const prefix = from.startsWith(PROTECTED_COMMUNITY_MEDIA_PREFIX) ? PROTECTED_COMMUNITY_MEDIA_PREFIX : 'community/img/';
  const file = from.slice(from.lastIndexOf('/') + 1);
  const dot = file.indexOf('.');
  return `${prefix}${targetId}/m${mark}-${n}${dot >= 0 ? file.slice(dot) : ''}`;
}

async function removeObjects(bucket, keys) {
  if (!keys.length) return;
  try {
    await bucket.delete(keys);
  } catch (error) {
    // 删不掉的副本都在目标目录下，永久删除目标时整目录会一并清掉。
    console.error(JSON.stringify({ message: 'community merge copy cleanup failed', count: keys.length, error: String(error?.message || error) }));
  }
}

async function copyObjects(bucket, pairs, names) {
  const done = [];
  try {
    for (const [from, to] of pairs) {
      const object = await bucket.get(from);
      if (!object) throw fail(`${names.get(from) || '有一张图'}在存储里找不到，不能合并`, 409);
      const body = typeof object.arrayBuffer === 'function' ? await object.arrayBuffer() : object.body;
      await bucket.put(to, body, { httpMetadata: object.httpMetadata, customMetadata: { mergedFrom: from } });
      done.push(to);
    }
  } catch (error) {
    await removeObjects(bucket, done);
    throw error;
  }
  return done;
}

function minPositive(values, fallback = 0) {
  const list = values.map(Number).filter(value => Number.isSafeInteger(value) && value > 0);
  return list.length ? Math.min(...list) : fallback;
}

const has = (body, name) => Object.prototype.hasOwnProperty.call(body, name);

// body: { ids, cover: { id, index }, title?, category?, comment?, tags? }。标题等没给就取封面所在那篇的。
export async function mergeSubmissions(env, body = {}) {
  await requireD1(env);
  await requireMergeLikeTables(env);
  const ids = memberIds(body.ids);
  const { members, owners } = await loadMembers(env, ids);
  const problems = mergeProblems(members, owners);
  if (problems.length) throw fail(problems[0], 409, { problems });

  const target = members[0];
  const coverId = String(body.cover?.id || target.id);
  const coverMember = members.find(member => member.id === coverId);
  const coverImage = Math.floor(Number(body.cover?.index) || 0);
  if (!coverMember || coverImage < 0 || coverImage >= coverMember.record.images.length) throw fail('封面选得不对，刷新后重选');

  const now = Date.now();
  const opId = crypto.randomUUID();
  const mark = opId.replaceAll('-', '').slice(0, 8);
  const images = [];
  const pairs = [];
  const names = new Map();
  const copied = new Map();
  let coverIndex = 0;
  let n = 0;
  for (const member of members) {
    const keys = [];
    member.record.images.forEach((image, index) => {
      if (member === coverMember && index === coverImage) coverIndex = images.length;
      const next = explicitPrompts(image, member.record);
      if (member !== target) {
        n += 1;
        for (const field of ['key', 'origKey']) {
          if (!image[field]) continue;
          next[field] = copyKey(image[field], target.id, mark, n);
          pairs.push([image[field], next[field]]);
          names.set(image[field], `${quote(member.record)}第 ${index + 1} 张`);
          keys.push(next[field]);
        }
      }
      images.push(next);
    });
    copied.set(member.id, keys);
  }

  const defaults = coverMember.record;
  const own = target.raw;
  const featuredMember = members.find(member => member.record.featured === true);
  const ref = members.map(member => member.record.refEntry).find(Boolean) || null;
  const record = normalizeCommunityRecord({
    ...own,
    title: has(body, 'title') ? body.title : defaults.title,
    category: has(body, 'category') ? body.category : defaults.category,
    comment: has(body, 'comment') ? body.comment : defaults.comment,
    tags: has(body, 'tags') ? body.tags : defaults.tags,
    images, perImagePrompts: true, coverIndex,
    firstPublishedAt: minPositive(members.map(member => member.record.firstPublishedAt), Number(own.firstPublishedAt) || 0),
    ...(featuredMember ? { featured: true, featuredAt: target.record.featured === true ? target.record.featuredAt : featuredMember.record.featuredAt } : {}),
    nominate: members.some(member => member.record.nominate === true),
    refEntry: ref,
    merge: {
      at: now, opId,
      sources: members.slice(1).map(member => ({
        id: member.id, title: member.record.title, createdAt: member.record.createdAt, copiedKeys: copied.get(member.id),
      })),
      backup: {
        title: own.title, category: own.category, comment: own.comment || '', tags: own.tags || [],
        coverIndex: Number(own.coverIndex) || 0, images: own.images || [], perImagePrompts: own.perImagePrompts === true,
        featured: own.featured === true, featuredAt: Number(own.featuredAt) || 0, nominate: own.nominate === true,
        refEntry: own.refEntry || null, firstPublishedAt: Number(own.firstPublishedAt) || 0,
      },
    },
    updatedAt: now,
  }, 'approved', now);
  if (!record.prompt) throw fail(`${quote(target.record)}没有正向提示词，不能当留下的那篇`);

  const sources = members.slice(1).map(member => ({
    found: member.found,
    status: 'deleted',
    record: {
      ...member.raw, status: 'deleted', deletedAt: now, previousStatus: member.status, wasPublished: true,
      mergedInto: { id: target.id, title: record.title, at: now, count: members.length }, updatedAt: now,
    },
  }));

  const copiedKeys = await copyObjects(env.STRINGS_BUCKET, pairs, names);
  try {
    await commitCommunityBatch(env, {
      writes: [{ found: target.found, status: 'approved', record }, ...sources],
      extra: mergeLikeStatements(env.COMMUNITY_DB, { opId, targetId: target.id, sourceIds: members.slice(1).map(member => member.id), now }),
      log: {
        action: 'merge', target: target.id,
        summary: `合并${members.map(member => quote(member.record)).join('')}为套图「${record.title}」`,
        detail: { target: target.id, ids: members.map(member => member.id) },
      },
    });
  } catch (error) {
    // 确定没提交（版本冲突等）才收回副本；结果不明时副本可能已被记录引用，留着。
    if (error?.canonicalNotAttempted) await removeObjects(env.STRINGS_BUCKET, copiedKeys);
    throw error;
  }
  await rebuildCommunityAfterWrite(env);
  return { target: { record, status: 'approved' }, sources: sources.map(({ record: source }) => ({ record: source, status: 'deleted' })) };
}

/* ---- 拆回 ---- */

export async function splitSubmission(env, body = {}) {
  await requireD1(env);
  await requireMergeLikeTables(env);
  const id = String(body.id || '');
  if (!validId(id)) throw fail('无效的内容 id');
  const target = await readMember(env, id);
  const merge = mergeInfo(target.raw);
  if (!merge) throw fail('这篇不是合并出来的套图', 409);
  if (!['approved', 'hidden'].includes(target.status) || target.record.withdrawnAt) {
    throw fail('只有已公开或已下架的套图能拆回，先把它恢复上架或下架', 409);
  }
  const members = await Promise.all(merge.sources.map(async source => {
    const found = await readRecord(env, 'community', String(source?.id || ''));
    if (!found || found.deleted || found.status !== 'deleted' || found.record?.mergedInto?.id !== id || found.record.withdrawnAt) {
      throw fail(`原稿「${cleanLine(source?.title, 60) || source?.id}」已经不在合并状态，不能拆回`, 409);
    }
    return { id: found.id, found, raw: found.record };
  }));

  const now = Date.now();
  const opId = crypto.randomUUID();
  const { merge: _merge, ...rest } = target.raw;
  const backup = merge.backup;
  const restored = normalizeCommunityRecord({
    ...rest,
    title: backup.title, category: backup.category, comment: backup.comment, tags: backup.tags,
    coverIndex: backup.coverIndex, images: backup.images, perImagePrompts: backup.perImagePrompts === true,
    featured: backup.featured === true, nominate: backup.nominate === true, refEntry: backup.refEntry || null,
    firstPublishedAt: Number(backup.firstPublishedAt) || 0, updatedAt: now,
    ...(backup.featured === true ? { featuredAt: Number(backup.featuredAt) || 0 } : {}),
  }, target.status, now);
  if (backup.featured !== true) delete restored.featuredAt;
  const sources = members.map(member => {
    const { mergedInto: _into, previousStatus: _previous, ...raw } = member.raw;
    return {
      found: member.found,
      status: target.status,
      record: { ...raw, status: target.status, deletedAt: 0, hiddenAt: target.status === 'hidden' ? now : 0, updatedAt: now },
    };
  });

  await commitCommunityBatch(env, {
    writes: [{ found: target.found, status: target.status, record: restored }, ...sources],
    extra: splitLikeStatements(env.COMMUNITY_DB, { opId, targetId: id, sourceIds: members.map(member => member.id) }),
    log: {
      action: 'split', target: id,
      summary: `拆回套图「${target.record.title}」为 ${members.length + 1} 篇`,
      detail: { target: id, ids: [id, ...members.map(member => member.id)] },
    },
  });
  await removeObjects(env.STRINGS_BUCKET, merge.sources.flatMap(source => (Array.isArray(source?.copiedKeys) ? source.copiedKeys : []))
    .filter(key => imageKeyOwner(key) === id));
  await rebuildCommunityAfterWrite(env);
  return { target: { record: restored, status: target.status }, sources: sources.map(({ record, status }) => ({ record, status })) };
}

/* ---- 已合并来源的锁 ---- */

// 来源稿在套图还在、且套图的 merge.sources 里有它时被锁住：普通恢复、上架、永久删除都要先拆回。
// 套图被永久删除或已拆回后锁自动失效。返回锁住它的套图 { id, title }，没锁返回 null。
export async function mergeLock(env, record) {
  const into = record?.mergedInto;
  if (!into?.id || !validId(String(into.id))) return null;
  const target = await readRecord(env, 'community', String(into.id));
  if (!target || target.deleted) return null;
  const merge = mergeInfo(target.record);
  return merge?.sources.some(source => source?.id === record.id) ? { id: target.id, title: target.record.title || into.title || '' } : null;
}

export async function assertNotMergeLocked(env, record) {
  const lock = await mergeLock(env, record);
  if (lock) throw fail(`这篇已合并进套图「${lock.title}」，要恢复请到那张套图点「拆回」`, 409);
}

// 投稿的共用判断、逐图提示词、单篇和批量操作。
import { S, D, sub, putItems, bumpCount } from '../state.js';
import { toast } from '../ui.js';
import { submissionAction } from '../api.js';
import { save, laterJobsFor } from '../queue.js';
import { isLocalModel, STYLE_RETURN_BOOKS } from '@site/community/constants.js';
import { communityImagePrompts } from '@site/app/community-codex.js';

export function suggestsNsfwZone(s) {
  return s.status === 'pending' && !s.nsfw && s.moderation?.suggestZone === 'nsfw';
}

// 这篇用到的本地模型家族，审核时一眼看出不是 NovelAI 的图。
export const localModels = s => [...new Set((s.images || []).map(image => image.model).filter(isLocalModel))];

// 作者从法典词条或绘集作品点「返图」投来的稿：只写画师名很正常，审核时要和普通投稿分开看。
export const isReturn = s => Boolean(s.refEntry || s.returnSourceIds?.length);
export const originalStyle = s => !!s.styleOriginal || s.moderation?.styleReview?.level === 'same';
export function styleTarget(item, ref = item.refEntry) {
  const proposal = item.moderation?.styleReview;
  if (item.styleOriginal) return item.styleOriginal;
  const target = ref || (!item.refEntry && !item.returnSourceIds?.length && !item.merge
    && (originalStyle(item) || (item.status === 'approved' && proposal?.matched)) && proposal?.refEntry);
  return STYLE_RETURN_BOOKS.includes(target?.codexId) ? target : null;
}

// 只提交点选的这一篇。两种展示范围共用原有审阅版本、保存队列、回执校验和失败回滚。
export function chooseDisplay(item, only) {
  const target = styleTarget(item);
  if (!target || item.withdrawnAt || item.merge || item.mergeLocked) return;
  if (!only && originalStyle(item)) return toast('原样使用站内配方，只能作为词条返图');
  if (only && (item.featured || S.picks.get(item.id)?.featured)) return toast('请先取消精选');
  const edits = { returnOnly: only, ...(only && !item.refEntry && { refEntry: target }) };
  const label = (only ? '仅作返图' : '在绘集展示') + '「' + item.title + '」';
  if (item.status === 'pending') return runItemAction(item, 'approve', { edits, label });
  if (item.status === 'approved' && !!item.returnOnly !== only && runEdit(item, label, edits)) return label;
}

export function judgedBy(m) {
  const seen = new Set();
  for (const image of Array.isArray(m.images) ? m.images : []) {
    if (image?.model) seen.add([image.model, image.channel, image.configuration && 'v'+image.configuration,
      image.cached ? '缓存' : image.fallback ? '备用' : ''].filter(Boolean).join(' · '));
  }
  return seen.size ? '判定模型：' + [...seen].join('、') : '';
}

export function promptsFor(s, index) {
  const image = s.images?.[index] || {};
  const fields = communityImagePrompts({ tags: s.prompt, negative: s.negative, characterPrompts: s.characterPrompts || [] }, image);
  const perImage = s.perImagePrompts || 'rawTag' in image || 'negative' in image || 'characterPrompts' in image;
  return {
    prompt: fields.tags,
    negative: fields.negative,
    characters: fields.characterPrompts,
    suffix: perImage && s.images.length > 1 ? `（第 ${index + 1} 张）` : '',
  };
}

/* ---- 状态变化与计数 ---- */

const isHold = item => item.status === 'pending' && item.moderation?.decision === 'hold';

export function setStatus(item, to) {
  if (item.status === to) return;
  const hold = D.overview?.submissions;
  if (hold && isHold(item)) hold.hold = Math.max(0, hold.hold - 1);
  bumpCount(item.status, to);
  item.status = to;
  if (hold && isHold(item)) hold.hold += 1;
}

const TARGET = { approve: 'approved', feature: 'approved', 'zone-approve': 'approved', reject: 'rejected', delete: 'deleted', unpublish: 'hidden', publish: 'approved',
  restore: 'hidden', purge: 'purged' };

export function actionName(action, item) {
  return { approve: '通过', feature: '通过并精选', 'zone-approve': '改投 NSFW 区并通过', reject: '退回', delete: '删除', unpublish: '下架',
    publish: item?.status === 'hidden' ? '恢复上架' : '公开', restore: '恢复', purge: '永久删除', move: '移动' }[action] || action;
}

const snapshot = item => ({ status: item.status, featured: item.featured, publicReason: item.publicReason, adminNote: item.adminNote,
  category: item.category, nsfw: item.nsfw, returnOnly: item.returnOnly, refEntry: item.refEntry });

function restore(item, prev) {
  setStatus(item, prev.status);
  Object.assign(item, prev);
  if (!D.items.has(item.id)) D.items.set(item.id, item);
}

function applyAction(item, action, { reason = '', category = '', edits = {} } = {}) {
  if (action === 'move') { item.category = [category]; return; }
  setStatus(item, TARGET[action]);
  if (action === 'approve') {
    if ('returnOnly' in edits) item.returnOnly = edits.returnOnly;
    if ('refEntry' in edits) item.refEntry = edits.refEntry;
  }
  if (action === 'feature') item.featured = true;
  if (action === 'zone-approve') item.nsfw = true;
  if (action === 'reject') item.publicReason = reason;
  if (action === 'unpublish' && reason) item.adminNote = reason;
}

function requestBody(item, action, fromStatus, { reason = '' } = {}) {
  if (action === 'feature') return ['approve', { id: item.id, edits: { featured: true } }];
  if (action === 'zone-approve') return ['approve', { id: item.id, edits: { nsfw: true } }];
  if (action === 'reject') return ['reject', { id: item.id, publicReason: reason }];
  if (action === 'unpublish') return ['unpublish', { id: item.id, reason }];
  if (action === 'restore') return ['restore', { id: item.id, targetStatus: 'hidden' }];
  return [action, { id: item.id, status: fromStatus }];
}

function finish(data, job, id) {
  if (data.action === 'purge') { D.items.delete(id); return; }
  if (data.item && !laterJobsFor(job, id)) {
    if (S.drawerId === id && S.drawerDraft?.reviewVersion === sub(id)?.reviewVersion) {
      S.drawerDraft.reviewVersion = data.item.reviewVersion;
    }
    putItems([data.item]);
  }
}

function revertSubmission(error, job, item, rollback) {
  if (!error.current) return rollback();
  job.stale = true;
  if (sub(item.id) !== item || laterJobsFor(job, item.id)) return;
  setStatus(item, error.current.status);
  putItems([error.current]);
}

// 上一次分区或正文修改尚未明确成功时，不能把同一稿件作为独立请求通过。其它稿件仍可连续审核。
export function readyToReview(items) {
  const ids = new Set(items.map(item => item.id));
  const other = S.queue.find(job => job.ids.some(id => ids.has(id)));
  if (other) {
    toast(other.state === 'saving' ? '这篇投稿还在保存，请稍后再操作'
      : S.drawerId ? '请先关闭详情，处理右上角的「未保存」' : '这篇投稿有改动未保存，请先处理右上角的「未保存」');
    return false;
  }
  if (items.some(item => !item.reviewVersion || item.reviewVersion !== sub(item.id)?.reviewVersion)) {
    toast('投稿已变化，请刷新后重新核对');
    return false;
  }
  return true;
}

// 单篇动作：立刻改本地，保存排队。返回提示用的动作名。
export function runItemAction(item, action, options = {}) {
  if (!readyToReview([item])) return;
  if (action === 'feature' && originalStyle(item)) return toast('原样使用站内配方，不能设为精选');
  const prev = snapshot(item);
  const label = options.label || `${actionName(action, item)}「${item.title}」`;
  const [serverAction, body] = requestBody(item, action, item.status, options);
  body.expectedReviewVersion = item.reviewVersion;
  if (options.edits && Object.keys(options.edits).length) body.edits = JSON.parse(JSON.stringify(options.edits));
  let attempts = 0;
  save(label, {
    ids: [item.id],
    apply: () => applyAction(item, action, options),
    revert: (error, job) => revertSubmission(error, job, item, () => restore(item, prev)),
    request: () => submissionAction(serverAction, body, { retry: attempts++ > 0 }),
    done: (data, job) => finish(data, job, item.id),
  });
  return label;
}

// 编辑字段（NSFW、精选、待入典、分类……）：edits 原样发给 update。
export function runEdit(item, label, edits) {
  if (!readyToReview([item])) return;
  const status = item.status;
  const body = { id: item.id, status, expectedReviewVersion: item.reviewVersion, edits: JSON.parse(JSON.stringify(edits)) };
  const { models, editFirstImagePrompts, ...plain } = body.edits;
  const local = { ...plain, ...(edits.category && { category: [edits.category] }), ...(typeof edits.tags === 'string' && { tags: edits.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) }),
    ...(models && { images: item.images.map((image, i) => (models[i] === (image.model || '') ? image : { ...image, model: models[i], checkpoint: '', modelBy: '' })) }) };
  if (editFirstImagePrompts && item.images.length) {
    const [first, ...rest] = local.images || item.images;
    local.images = [{ ...first, ...('prompt' in plain && { rawTag: plain.prompt }),
      ...('negative' in plain && { negative: plain.negative }) }, ...rest];
  }
  const prev = Object.fromEntries(Object.keys(local).map(key => [key, item[key]]));
  let attempts = 0;
  return save(label, {
    ids: [item.id],
    apply: () => Object.assign(item, local),
    revert: (error, job) => revertSubmission(error, job, item, () => Object.assign(item, prev)),
    request: () => submissionAction('update', body, { retry: attempts++ > 0 }),
    done: (data, job) => finish(data, job, item.id),
  });
}

const BATCH_SERVER = { move: 'moveCategory' };

export function runBatch(items, action, { reason = '', category = '', status = '' } = {}) {
  if (!readyToReview(items)) return;
  const prevs = new Map(items.map(item => [item.id, snapshot(item)]));
  const ids = items.map(item => item.id);
  const label = action === 'move' ? `移动 ${ids.length} 篇投稿到「${category}」` : `${actionName(action, items[0])} ${ids.length} 篇投稿`;
  const body = { action: BATCH_SERVER[action] || action, ids, status,
    expectedReviewVersions: Object.fromEntries(items.map(item => [item.id, item.reviewVersion])),
    ...(action === 'reject' && { publicReason: reason }), ...(action === 'move' && { category }), ...(action === 'restore' && { targetStatus: 'hidden' }) };
  let remaining = ids;
  let attempts = 0;
  const conflicts = new Map();
  function reviewed(id) {
    const current = sub(id);
    return current?.reviewVersion === body.expectedReviewVersions[id] ? current : null;
  }
  function rollback(id) {
    const item = reviewed(id);
    if (item) restore(item, prevs.get(id));
  }
  function accept(data, job) {
    for (const entry of [...data.succeeded, ...data.failed]) {
      const { id, item } = entry;
      if (laterJobsFor(job, id)) continue;
      if (entry.missing || entry.action === 'purge') {
        if (sub(id)) setStatus(sub(id), 'purged');
        D.items.delete(id);
      } else if (item) {
        if (sub(id)) setStatus(sub(id), item.status);
        putItems([item]);
      } else rollback(id);
    }
    for (const row of data.failed) if (!row.unconfirmed) conflicts.set(row.id, row.error);
    if (conflicts.size) toast(`${conflicts.size} 篇没有${actionName(action, items[0])}：${conflicts.values().next().value}`);
    else if (attempts > 1 && !data.failed.length) toast(`已核对 ${ids.length} 篇投稿的处理结果`);
  }
  save(label, {
    ids,
    apply: () => remaining.map(reviewed).filter(Boolean).forEach(item => applyAction(item, action, { reason, category })),
    revert: (error, job) => {
      if (!error.partial) return remaining.forEach(rollback);
      accept(error.partial, job);
      remaining = error.partial.failed.filter(row => row.unconfirmed).map(row => row.id);
      job.ids = remaining;
      job.label = `${actionName(action, items[0])} ${remaining.length} 篇投稿`;
      if (conflicts.size) job.error = `${conflicts.size} 篇需重新核对，另有 ${job.error}`;
    },
    request: () => submissionAction('batch', { ...body, ids: remaining }, { retry: attempts++ > 0 }),
    done: accept,
  });
  return label;
}

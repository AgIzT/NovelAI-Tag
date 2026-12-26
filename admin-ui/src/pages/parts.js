// 投稿的共用判断、逐图提示词、单篇和批量操作。
import { D, sub, putItems, bumpCount } from '../state.js';
import { toast } from '../ui.js';
import { submissionAction } from '../api.js';
import { save, laterJobsFor } from '../queue.js';
import { isLocalModel } from '@site/community/constants.js';

export function suggestsNsfwZone(s) {
  return s.status === 'pending' && !s.nsfw && s.moderation?.suggestZone === 'nsfw';
}

// 这篇用到的本地模型家族，审核时一眼看出不是 NovelAI 的图。
export const localModels = s => [...new Set((s.images || []).map(image => image.model).filter(isLocalModel))];

// 作者从法典词条或绘集作品点「返图」投来的稿：只写画师名很正常，审核时要和普通投稿分开看。
export const isReturn = s => Boolean(s.refEntry || s.returnSourceIds?.length);

export function judgedBy(m) {
  const seen = new Set();
  for (const image of Array.isArray(m.images) ? m.images : []) {
    if (image?.model) seen.add(image.channel ? `${image.model}（${image.channel}）` : image.model);
  }
  return seen.size ? '判定模型：' + [...seen].join('、') : '';
}

export function promptsFor(s, index) {
  const image = s.images?.[index] || {};
  const perImage = s.perImagePrompts && typeof image.rawTag === 'string';
  return {
    prompt: perImage ? image.rawTag : s.prompt,
    negative: perImage ? (image.negative ?? '') : s.negative,
    characters: image.characterPrompts?.length ? image.characterPrompts : (s.characterPrompts || []),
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
  category: item.category, nsfw: item.nsfw });

function restore(item, prev) {
  setStatus(item, prev.status);
  Object.assign(item, { featured: prev.featured, publicReason: prev.publicReason, adminNote: prev.adminNote, category: prev.category, nsfw: prev.nsfw });
  if (!D.items.has(item.id)) D.items.set(item.id, item);
}

function applyAction(item, action, { reason = '', category = '' } = {}) {
  if (action === 'move') { item.category = [category]; return; }
  setStatus(item, TARGET[action]);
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
  if (data.item && !laterJobsFor(job, id)) putItems([data.item]);
}

// 单篇动作：立刻改本地，保存排队。返回提示用的动作名。
export function runItemAction(item, action, options = {}) {
  const prev = snapshot(item);
  const label = `${actionName(action, item)}「${item.title}」`;
  const [serverAction, body] = requestBody(item, action, item.status, options);
  save(label, {
    ids: [item.id],
    apply: () => applyAction(item, action, options),
    revert: () => restore(item, prev),
    request: () => submissionAction(serverAction, body),
    done: (data, job) => finish(data, job, item.id),
  });
  return label;
}

// 编辑字段（NSFW、精选、待入典、分类……）：edits 原样发给 update。
export function runEdit(item, label, edits) {
  const status = item.status;
  const { models, ...plain } = edits;
  const local = { ...plain, ...(edits.category && { category: [edits.category] }), ...(typeof edits.tags === 'string' && { tags: edits.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) }),
    ...(models && { images: item.images.map((image, i) => (models[i] === (image.model || '') ? image : { ...image, model: models[i], checkpoint: '', modelBy: '' })) }) };
  const prev = Object.fromEntries(Object.keys(local).map(key => [key, item[key]]));
  save(label, {
    ids: [item.id],
    apply: () => Object.assign(item, local),
    revert: () => Object.assign(item, prev),
    request: () => submissionAction('update', { id: item.id, status, edits }),
    done: (data, job) => finish(data, job, item.id),
  });
}

const BATCH_SERVER = { move: 'moveCategory' };

export function runBatch(items, action, { reason = '', category = '', status = '' } = {}) {
  const prevs = new Map(items.map(item => [item.id, snapshot(item)]));
  const ids = items.map(item => item.id);
  const label = action === 'move' ? `移动 ${ids.length} 篇投稿到「${category}」` : `${actionName(action, items[0])} ${ids.length} 篇投稿`;
  const body = { action: BATCH_SERVER[action] || action, ids, status,
    ...(action === 'reject' && { publicReason: reason }), ...(action === 'move' && { category }), ...(action === 'restore' && { targetStatus: 'hidden' }) };
  save(label, {
    ids,
    apply: () => items.forEach(item => applyAction(item, action, { reason, category })),
    revert: () => items.forEach(item => restore(item, prevs.get(item.id))),
    request: () => submissionAction('batch', body),
    done: (data, job) => {
      for (const entry of data.succeeded || []) {
        if (action === 'purge') D.items.delete(entry.id);
        else if (entry.item && !laterJobsFor(job, entry.id)) putItems([entry.item]);
      }
      const failed = data.failed || [];
      for (const entry of failed) {
        const item = sub(entry.id) || items.find(one => one.id === entry.id);
        if (item) restore(item, prevs.get(entry.id));
      }
      if (failed.length) toast(`${failed.length} 篇没有${actionName(action, items[0])}：${failed[0].error}`);
    },
  });
  return label;
}

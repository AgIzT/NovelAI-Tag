'use strict';

// 作者确认的社区返图。仅存作品 ID，不保存候选分数、作者资料或作品标题。
// 与法典的 refEntry 独立，同串展示不经过这里。
import { validId } from './_community-fields.js';
import { publicCommunityEntry, safeForActivity } from './_community-hub.js';
import { MAX_RETURN_SOURCES } from '../site/assets/community/submission-limits.js';

export function parseReturnSources(value) {
  if (!Array.isArray(value) || value.length > MAX_RETURN_SOURCES
    || value.some(id => typeof id !== 'string' || !validId(id))) return null;
  return [...new Set(value)];
}

export function returnSources(record) {
  return parseReturnSources(record.returnSourceIds) || [];
}

// 已有关系可以保留或解除。单纯重排和移除不更新通知时间。
export function setReturnSources(record, ids, now) {
  const previous = returnSources(record);
  if (ids.length) {
    if (ids.some(id => !previous.includes(id))) record.returnUpdatedAt = now;
    record.returnSourceIds = ids;
  } else {
    delete record.returnSourceIds;
    delete record.returnUpdatedAt;
  }
}

export const published = item => Number(item.firstPublishedAt) || Number(item.createdAt) || 0;

// 明确的来源时间总是递减。合并例外：留下最早一篇时，后几篇的参考作品可能晚于这篇。
// 先保留正常的边，再检查这些例外，避免合并及别名重定向后产生回路。
export function reaches(byId, from, to) {
  const todo = [from], visited = new Set();
  while (todo.length) {
    const id = todo.pop();
    if (id === to) return true;
    if (visited.has(id)) continue;
    visited.add(id);
    todo.push(...(byId.get(id)?.returnSourceIds || []));
  }
  return false;
}

// 仅对刚构造好的公开投影原地处理，绝不改作者原记录。下架、换区、拆回均按当前快照生效。
// 返回套图所指向的最晚后发来源时间，供上面的补标检查快速排除不可能的回路。
export function filterReturnSources(entries, aliases) {
  if (!entries.some(item => item.returnSourceIds || item.returnUpdatedAt)) return 0;
  const byId = new Map(entries.map(item => [item.id, item]));
  const merged = new Set(Object.values(aliases || {}));
  const exceptions = [];
  for (const entry of entries) {
    if (!entry.returnSourceIds && !entry.returnUpdatedAt) continue;
    const ids = new Set();
    for (const raw of returnSources(entry)) {
      const id = aliases?.[raw] || raw;
      const target = byId.get(id);
      if (!target || entry.id === id || entry.catalogSource !== target.catalogSource
        || !publicCommunityEntry(target, true) || !publicCommunityEntry(entry, true)
        || safeForActivity(entry) !== safeForActivity(target)
        || (entry.authorUid && entry.authorUid === target.authorUid)) continue;
      ids.add(id);
    }
    const earlier = [...ids].filter(id => published(byId.get(id)) < published(entry));
    if (earlier.length) entry.returnSourceIds = earlier;
    else delete entry.returnSourceIds;
    if (merged.has(entry.id) && ids.size > earlier.length) exceptions.push([entry, ids]);
    else if (!earlier.length) delete entry.returnUpdatedAt;
  }
  let forwardThrough = 0;
  for (const [entry, ids] of exceptions) {
    const valid = [...ids].filter(id => !reaches(byId, id, entry.id));
    for (const id of valid) {
      const time = published(byId.get(id));
      if (time >= published(entry)) forwardThrough = Math.max(forwardThrough, time);
    }
    if (valid.length) entry.returnSourceIds = valid;
    else delete entry.returnUpdatedAt;
  }
  return forwardThrough;
}

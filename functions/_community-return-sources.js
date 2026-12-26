'use strict';

// 作者确认的社区返图。仅存作品 ID，不保存候选分数、作者资料或作品标题。
// 与法典的 refEntry 独立，同串展示不经过这里。
import { validId, findCommunityRecord, mergeInfo } from './_lib.js';
import { nsfwZoneEnabled, publicCommunityEntry, safeForActivity } from './_community-hub.js';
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

const published = item => Number(item.firstPublishedAt) || Number(item.createdAt) || 0;
const unavailable = '参考作品已不可用或不能关联，请重新选择或移除';

// 只核对本次新增的来源。允许作者在早稿撤回后照常编辑本稿，公开时另按当下可见范围过滤。
export async function validateReturnSources(env, record, ids, { userId, edit = false, watch } = {}) {
  const old = returnSources(record);
  const added = ids.filter(id => !old.includes(id));
  if (!added.length) return '';
  const regular = safeForActivity(record);
  if (!publicCommunityEntry(record, !regular && await nsfwZoneEnabled(env))) return unavailable;
  // 使用本站权威记录，预览环境不能把只读的 production-public 目录当成本地来源。
  // 严格指向更早公开的稿件，即使两个作者并发补标也不能互相指向。
  let hasUpstream = false;
  for (let at = 0; at < added.length; at += 4) {
    const valid = await Promise.all(added.slice(at, at + 4).map(async id => {
      if (id === record.id) return false;
      const found = await findCommunityRecord(env, id, ['approved']);
      const target = found?.record;
      if (!target || target.withdrawnAt || target.id !== id || target.catalogSource || !publicCommunityEntry(target, !regular)
        || safeForActivity(target) !== regular || !(published(target) > 0 && published(target) < published(record))) return false;
      // 旧关系仍指向合并前的成员，别把同一套图作为新的来源再选一次。
      if (mergeInfo(target)?.sources.some(source => ids.includes(source?.id))) return false;
      if (watch) watch.push({ id, revision: found.revision });
      const upstream = returnSources(target);
      if (upstream.length) hasUpstream = true;
      return !upstream.includes(record.id); // 套图里的后发成员可能已经引用了本稿。
    }));
    if (!valid.every(Boolean)) return unavailable;
  }
  if (edit && record.status === 'approved' && hasUpstream && await closesReturnCycle(env, record, added)) return unavailable;
  // 编辑可以只带管理凭据，不能用当前浏览器的账号代替稿件的真实归属。
  if (env.USER_DB && (edit || userId)) {
    const catalog = env.ACCOUNT_SUBMISSION_CATALOG || null;
    const lookup = edit ? [record.id, ...added] : added;
    const { results } = await env.USER_DB.prepare(`
      SELECT submission_id, user_id FROM submission_owners WHERE (catalog IS NULL OR catalog = ?)
        AND submission_id IN (${lookup.map(() => '?').join(', ')})
    `).bind(catalog, ...lookup).all();
    const owners = new Map(results.map(row => [row.submission_id, row.user_id]));
    const owner = edit ? owners.get(record.id) : userId;
    if (owner && added.some(id => owners.get(id) === owner)) return unavailable;
  }
  return '';
}

// 明确的来源时间总是递减。合并例外：留下最早一篇时，后几篇的参考作品可能晚于这篇。
// 先保留正常的边，再检查这些例外，避免合并及别名重定向后产生回路。
function reaches(byId, from, to) {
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

// 只有补标已经公开的稿、且拟选来源自己也引用了别篇时才查。正常关系严格按时间递减，
// 若没有套图例外能回到本稿的发布时间，读快照头就能排除回路。并发修改仍由公开投影兜底。
async function closesReturnCycle(env, record, added) {
  const key = 'community/community.json';
  const head = await env.STRINGS_BUCKET.head(key);
  if (!(Number(head?.customMetadata?.returnForwardThrough) >= published(record))) return false;
  const snapshot = await env.STRINGS_BUCKET.get(key);
  const { entries } = await snapshot.json();
  const byId = new Map(entries.map(item => [item.id, item]));
  return added.some(id => reaches(byId, id, record.id));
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

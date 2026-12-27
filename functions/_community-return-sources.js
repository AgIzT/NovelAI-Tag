'use strict';

// 来源校验需要读取权威记录。公开投影只依赖不查库的关系处理，保留原导出兼容现有调用方。
import { findCommunityRecord, mergeInfo } from './_lib.js';
import { nsfwZoneEnabled, publicCommunityEntry, safeForActivity } from './_community-hub.js';
import { published, reaches, returnSources } from './_community-return-links.js';
export { filterReturnSources, parseReturnSources, returnSources, setReturnSources } from './_community-return-links.js';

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

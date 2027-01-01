// 只在管理端查看已进绘集的作品。提醒没有审核状态，不占待审，也不改变公开结果。
import { attachAdminAuthors } from './_account-submissions.js';
import { communityRef } from './_lib.js';
import { STYLE_RETURN_BOOKS } from '../site/assets/community/constants.js';

const byTime = (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

export function groupStyleReviews(rows) {
  const buckets = new Map();
  for (const row of rows) {
    if (row.status !== 'approved' || row.returnOnly || row.styleOriginal || row.withdrawnAt || row.merge || row.mergedInto
      || !Number.isSafeInteger(row.authorUid) || row.authorUid <= 0 || row.anonymous || row.anonymizedAt
      || !STYLE_RETURN_BOOKS.includes(row.book) || !row.entry || !/^[0-9a-f]{32}$/.test(row.series || '')) continue;
    const key = JSON.stringify([row.authorUid, !!row.nsfw, row.series]);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  const groups = [];
  for (const members of buckets.values()) {
    const styles = new Set(members.map(row => JSON.stringify([row.book, row.entry])));
    if (styles.size < 2) continue;
    members.sort(byTime);
    groups.push({ nsfw: !!members[0].nsfw, at: members.at(-1).createdAt, styles: styles.size, ids: members.map(row => row.id) });
  }
  return groups.sort((a, b) => b.at - a.at || b.ids.length - a.ids.length || a.ids[0].localeCompare(b.ids[0]));
}

// 只读比对所需字段，先按分区和新增词筛掉无对照的稿，再按公开账号确认归属。
export async function styleReviewIndex(env) {
  const { results } = await env.COMMUNITY_DB.prepare(
    "SELECT id, status, created_at AS createdAt, nsfw, submitter,"
    + " json_extract(record, '$.anonymous') AS anonymous, json_extract(record, '$.accountByline') AS accountByline,"
    + " json_extract(record, '$.catalogSource') AS catalogSource,"
    + " json_extract(record, '$.refEntry') AS declared, json_extract(record, '$.moderation.styleReview') AS suggestion,"
    + " json_array_length(record, '$.returnSourceIds') AS workSources"
    + " FROM submissions WHERE status = 'approved' AND purged_at = 0 AND withdrawn_at = 0 AND anonymized_at = 0"
    + " AND json_type(record, '$.moderation.styleReview.series') = 'text'"
    + " AND json_type(record, '$.returnOnly') IS NOT 'true' AND json_type(record, '$.styleOriginal') IS NOT 'object'"
    + " AND json_type(record, '$.merge') IS NOT 'object' AND json_extract(record, '$.mergedInto') IS NULL"
  ).all();
  const buckets = new Map();
  for (const row of results) {
    const review = JSON.parse(row.suggestion);
    const ref = communityRef(review.refEntry);
    if (!STYLE_RETURN_BOOKS.includes(ref?.codexId) || review.level === 'same') continue;
    const declared = row.declared?.startsWith?.('{') && communityRef(JSON.parse(row.declared));
    if (declared ? declared.codexId !== ref.codexId || declared.entryId !== ref.entryId
      : row.workSources || !review.matched) continue;
    const key = JSON.stringify([row.nsfw, review.series]);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ ...row, accountByline: !!row.accountByline, book: ref.codexId, entry: ref.entryId, series: review.series });
  }
  const candidates = [...buckets.values()].filter(group => group.length > 1).flat();
  return { groups: groupStyleReviews(await attachAdminAuthors(env, candidates)) };
}

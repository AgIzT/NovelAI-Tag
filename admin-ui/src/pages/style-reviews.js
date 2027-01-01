import { D, S, PAGE_SIZE, putItems, sub } from '../state.js';
import { protectRead, writeRevision } from '../queue.js';
import { v2 } from '../api.js';
import { styleTarget, originalStyle } from './parts.js';

const GROUPS_PER_PAGE = 8;
let generation = 0;

// 角标独立读取。失败不影响审核列表，切到提醒页时再读取并显示错误。
export async function loadStyleCount(signal) {
  const current = ++generation;
  const revision = writeRevision();
  try {
    const { groups } = await v2('style-reviews', {}, { signal });
    if (!signal.aborted && current === generation && revision === writeRevision()) {
      D.styles.total = groups.length;
      D.styles.shown = [];
    }
  } catch { /* 提醒不阻塞审核 */ }
}

// 分页按组取正文，确保同一组全部到齐。改动只作用于选中的那一篇。
export async function loadStyleReviews(signal, { more = false } = {}) {
  generation++;
  const list = D.styles;
  list.loading = true;
  list.error = '';
  const changed = protectRead();
  try {
    if (!more) {
      list.loaded = false;
      list.shown = [];
      const { groups } = await v2('style-reviews', {}, { signal });
      if (signal.aborted) return;
      list.total = groups.length;
      list.groups = groups.filter(g => !S.filter.nsfw || g.nsfw === (S.filter.nsfw === 'nsfw'));
    }
    const page = [];
    const ids = [];
    for (const group of list.groups.slice(list.shown.length, list.shown.length + GROUPS_PER_PAGE)) {
      if (ids.length && ids.length + group.ids.length > PAGE_SIZE) break;
      page.push(group);
      ids.push(...group.ids);
    }
    const rows = [];
    for (let n = 0; n < ids.length; n += PAGE_SIZE) {
      const data = await v2('style-reviews', { ids: ids.slice(n, n + PAGE_SIZE).join(',') }, { signal });
      if (signal.aborted) return;
      rows.push(...data.items);
    }
    putItems(rows.filter(item => !changed(item.id)));
    const received = new Set(rows.map(s => s.id));
    // 中途撤回或下架时，不读回其它页面缓存的旧稿。
    list.shown.push(...page.map(group => ({ ...group, ids: group.ids.filter(id => received.has(id)) })));
    list.loaded = true;
  } catch (error) {
    if (!signal.aborted) list.error = error.message;
  } finally {
    if (!signal.aborted) list.loading = false;
  }
}

export function styleCount(rows) {
  return new Set(rows.map(row => {
    const ref = styleTarget(row);
    return JSON.stringify([ref?.codexId, ref?.entryId]);
  })).size;
}

// 归属或内容变化后放弃旧组。手工调整为返图的版本留在原位方便改选，刷新后再移出。
export function styleGroupRows(group) {
  const rows = group.ids.map(sub);
  if (rows.length < 2 || rows.some(s => !s || s.status !== 'approved' || s.withdrawnAt || s.merge || s.mergedInto
    || !s.authorUid || s.authorUid !== rows[0].authorUid || s.anonymous || s.anonymizedAt
    || !!s.nsfw !== group.nsfw || originalStyle(s))) return [];
  for (const row of rows) {
    const review = row.moderation?.styleReview;
    const target = styleTarget(row);
    if (!review?.series || review.series !== rows[0].moderation?.styleReview?.series || !target
      || target.codexId !== review.refEntry?.codexId || target.entryId !== review.refEntry?.entryId) return [];
  }
  return styleCount(rows) > 1 ? rows : [];
}

export function styleAlertCount() {
  const cleared = D.styles.shown.filter(g => styleCount(styleGroupRows(g).filter(s => !s.returnOnly)) < 2);
  return Math.max(0, D.styles.total - cleared.length);
}

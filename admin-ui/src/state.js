// 页面状态 S（看哪页、哪个分组、勾了哪些……）与数据 D（从接口取来的投稿、反馈等），以及各处共用的叫法。

import { reactive } from 'vue';
import { COMMUNITY_CATEGORIES, normalizeCommunityCategory } from '@site/community/constants.js';
import { FEEDBACK_PROGRESS } from '@site/app/feedback-progress.js';
import { toast } from './ui.js';

export const CATS = COMMUNITY_CATEGORIES;
export const STATUS = { pending: '待审', approved: '已公开', hidden: '已下架', rejected: '已退回', deleted: '已删除' };
export const STATUS_KEYS = Object.keys(STATUS);
// 给投稿人看的退回原因预设，沿用旧审核页（作者已经见过这几句）。
export const REASONS = ['请补全提示词后重投', '请补充作品来源或授权说明', '图片与所填提示词不符', '重复投稿'];
export const VIA = { submit: '登录投稿', claim: '作者认领', admin: '后台关联' };
export const MOD = { approve: ['机审建议通过', 'green'], reject: ['机审建议退回', 'red'], hold: ['机审转人工', 'amber'] };
export const MOD_REJECT = { scale: '尺度', gore: '重口', mismatch: '图文不符' };
export const MODERATION_MODES = { off: '关', shadow: '只给建议', enforce: '自动处理' };
export const PROGRESS = Object.fromEntries(Object.entries(FEEDBACK_PROGRESS).map(([key, value]) => [key, [value.label, value.description, value.status]]));
export const FB_TABS = { pending: '进行中', resolved: '已完成', ignored: '暂不采纳' };
// 早期反馈没有进度字段，按所在分组补一个。
export const progressOf = item => (PROGRESS[item?.progressStatus] ? item.progressStatus
  : { resolved: 'completed', ignored: 'declined' }[item?.status] || 'unread');
export const PAGE_SIZE = 60;

const initialState = () => ({
  page: 'overview', reviewTab: 'pending', reviewMode: 'grid', cursor: 0, imgIndex: 0, rejectOpen: false, rejectReason: '',
  filter: { cat: '', nsfw: '', mod: '', display: '' }, selected: new Set(), drawerId: null, drawerDraft: null,
  fbTab: 'pending', fbId: null, fbDraft: null, accountQ: '', accountUid: '', accountMiss: '',
  queue: [],
  plaza: { flag: '', sort: 'published', nsfw: '', category: '', original: '', q: '', offset: 0 },
  picks: new Map(),       // id → { featured, error }，保存前不改已公开的记录
  aiView: 'reject', aiRange: 'week', modelDirty: false,
});

const initialData = () => ({
  overview: null, modelManager: null, zh: null,
  items: new Map(),       // 投稿 id → 最新一份后台条目
  styles: { groups: [], shown: [], total: 0, loading: false, loaded: false, error: '' },
  lists: new Map(),       // 列表键 → { ids, total, nextOffset, loading, error }
  ai: new Map(),          // 机审结果「分组|时间」→ { ids, total, counts, nextOffset, loading, error }
  amendments: { items: [], loaded: false, loading: false, error: '', saving: 0, revision: 0 },
  duplicates: {},         // 重复图提示里的投稿 id → { title, status }
  feedback: new Map(),    // 反馈分组 → { items, nextCursor, total, loading, error }
  fbCounts: null,
  accounts: null,         // 账号页的全部账号 { q, items, total, nextOffset, loading, error }
  account: null,          // 账号页正在看的 { account, submissions }
  plaza: null,            // 当前一页作品、分组计数和征集话题
  settings: null,         // { moderation, ops }
});

export const S = reactive(initialState());
export const D = reactive(initialData());

export function resetState() {
  Object.assign(S, initialState());
  Object.assign(D, initialData());
}

export const sub = id => D.items.get(id);

export function putItems(items) {
  let changed = 0;
  for (const item of items) if (item?.id) {
    if (S.selected.has(item.id) && sub(item.id)?.reviewVersion !== item.reviewVersion) {
      S.selected.delete(item.id);
      changed++;
    }
    D.items.set(item.id, item);
  }
  if (changed) toast(`${changed} 篇已更新并取消勾选，请核对后重新选择`);
}

export function listKey(tab = S.reviewTab, filter = S.filter) {
  return [tab, filter.cat, filter.nsfw, tab === 'pending' ? filter.mod : tab === 'approved' ? filter.display : ''].join('|');
}

// 某个列表当前该显示的条目：已取来的 id 里，状态仍是这个分组的（点完通过就从待审里消失）。
export function listItems(tab = S.reviewTab) {
  const list = D.lists.get(listKey(tab));
  if (!list) return [];
  return list.ids.map(sub).filter(item => item && item.status === tab && matchesFilter(item, tab));
}

export function matchesFilter(item, tab, filter = S.filter) {
  if (filter.cat && catOf(item) !== filter.cat) return false;
  if (filter.nsfw && (filter.nsfw === 'nsfw') !== !!item.nsfw) return false;
  if (tab === 'approved' && filter.display && (filter.display === 'returnOnly') !== !!item.returnOnly) return false;
  if (tab === 'pending' && filter.mod) {
    const decision = item.moderation?.decision || '';
    if (filter.mod === 'none' ? decision : decision !== filter.mod) return false;
  }
  return true;
}

// 后台各处计数：先用总览接口的数，点完立刻在本地加减，保存失败时再加减回去。
export function bumpCount(from, to, n = 1) {
  const counts = D.overview?.submissions?.counts;
  if (!counts) return;
  if (from && from in counts) counts[from] = Math.max(0, counts[from] - n);
  if (to && to in counts) counts[to] += n;
}

export const cover = item => item?.images?.[item.coverIndex] || item?.images?.[0] || null;
export const catOf = item => normalizeCommunityCategory((item?.category || [])[0]);

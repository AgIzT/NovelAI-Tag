// 列表、状态统计和详情共用同一份按投稿 ID 合并的记录，不在搜索/输入时重新扫描存储。
const labels = { pending: '待审核', approved: '已公开', rejected: '未通过', deleted: '已移除', hidden: '已下架', withdrawn: '已撤回', merged: '已合并' };
const STAGE_LABELS = {
  pending: { machine: '等待机审', held: '转人工审核', manual: '等待人工审核', appeal: '人工复审中' },
  rejected: { ai: 'AI 机审退回', manual: '人工审核退回', appeal: '复审未通过' },
};
export const STAGE_NOTES = {
  'pending:machine': 'AI 机审后自动公开、退回，或转人工审核。',
  'pending:held': 'AI 机审没有直接通过，已转给维护者人工审核。',
  'pending:manual': '维护者人工审核后公开或退回。',
  'approved:ai': 'AI 机审通过',
  'approved:manual': '人工审核通过',
  'approved:appeal': '人工复审通过',
  'hidden:': '维护者已下架，广场不再显示。',
  'withdrawn:': '已撤回，广场不再显示。',
};

const FIELD_NAMES = {
  artwork: '例图与提示词',
  title: '标题', tags: '话题标签', comment: '创作说明', category: '分类',
  coverIndex: '封面', anonymous: '署名', prompt: '正向提示词', negative: '负面提示词',
  returnSourceIds: '参考来源',
};
export const AMENDMENT_STAGES = { machine: '等待机审', manual: '等待人工审核', appeal: '人工复审中' };

export const fieldNames = keys => (keys || []).map(key => FIELD_NAMES[key]).filter(Boolean).join('、');

export function formatDate(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  try { return new Date(time).toLocaleDateString('zh-CN'); } catch { return ''; }
}

function formatShortDate(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '';
  const date = new Date(time);
  return (date.getMonth() + 1) + '/' + date.getDate();
}

function stateLabel(status, mine) {
  if (status === 'withdrawn' && mine?.publicSyncPending) return '撤回同步中';
  const stage = mine?.stage || (status === 'rejected' && mine?.aiRejected ? 'ai' : '');
  return STAGE_LABELS[status]?.[stage] || labels[status];
}

function isArchivedStatus(status) {
  return status === 'hidden' || status === 'withdrawn' || status === 'deleted' || status === 'merged';
}

function needsAttention(row, status, mine, loggedIn) {
  if (status === 'rejected' && mine?.aiRejected) return true;
  if (status === 'approved' && mine?.amendment?.state === 'rejected') return true;
  if (loggedIn && !row.accountOwned && row.ownerToken) return true;
  return false;
}

function matchesStatusFilter(row, status, mine, f, loggedIn) {
  if (!f) return true;
  if (f === 'attention') return needsAttention(row, status, mine, loggedIn);
  if (f === 'pending') return status === 'pending' || (status === 'approved' && mine?.amendment?.state === 'pending');
  if (f === 'archived') return isArchivedStatus(status);
  return status === f;
}

function resolveThumb(row, status, publicEntry, safePublic, nsfwVisible) {
  const localThumb = row.accountOwned ? row.localThumbnail : row.thumbnail;
  const safeThumb = row.ownerToken && localThumb?.length <= 24000 && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(localThumb);
  // 已并进套图的稿照常显示自己的封面，和待审稿一样不靠公开列表。
  const own = status === 'pending' || status === 'merged' || safePublic;
  const privateThumb = row.accountOwned && (!row.nsfw || nsfwVisible) && own
    && /^(?:https:\/\/|\/(?!\/))/.test(row.thumbnail || '') ? row.thumbnail : '';
  // 编辑通过后以公开封面为准，本机旧投稿凭据可能还保存着首发时的缩略图。
  if (safePublic && /^https?:\/\//i.test(publicEntry?.image || '')) return publicEntry.image;
  return privateThumb || (own && !row.nsfw && safeThumb ? localThumb : '');
}

// 特殊进度占用原有的副标题行。具体理由、待审字段和所有操作留在管理面板。
function cardNote(row, mine, status, loggedIn) {
  if (status === 'rejected' && mine?.aiRejected) return { cls: 'is-danger', text: '可请求人工复审' };
  if (status === 'approved' && mine?.amendment?.state === 'rejected') return { cls: 'is-danger', text: '修改未通过 · 原版公开' };
  if (status === 'approved' && mine?.amendment?.state === 'pending') return { cls: 'is-warn', text: '修改待审核 · 原版公开' };
  if (status === 'pending' && mine?.appealedAt && (mine.stage || 'appeal') === 'appeal') return { cls: 'is-ok', text: '已请求人工复审' };
  if (loggedIn && !row.accountOwned && row.ownerToken) return { cls: 'is-warn', text: '仅本机 · 可加入账号' };
  return null;
}

export function mergeRecords(legacy, receipts, cloud) {
  const all = new Map(legacy.map(row => [row.id, row]));
  for (const [id, record] of receipts) all.set(id, record);
  for (const row of cloud || []) {
    const local = all.get(row.id);
    all.set(row.id, { ...local, ...row, accountOwned: true, localThumbnail: local?.thumbnail });
  }
  return [...all.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function makeItem(row, statuses, catalog, loggedIn) {
  const mine = row.accountOwned ? row : statuses.get(row.id);
  const status = mine?.status;
  const entry = catalog.entries.get(row.id);
  const readable = status === 'approved' && Boolean(entry);
  const hidden = Boolean((row.nsfw || mine?.nsfw) && !catalog.nsfwVisible) || Boolean(entry && !catalog.canPreview(entry));
  const publicEntry = readable && !hidden ? entry : null;
  const thumb = hidden ? '' : resolveThumb(row, status, entry, Boolean(publicEntry), catalog.nsfwVisible);
  const title = mine?.title || row.title || '未命名投稿';
  const category = mine?.category || publicEntry?.path?.[0] || '';
  const imageCount = Number(mine?.imageCount) || publicEntry?.images?.length || 0;
  const likeCount = Number(publicEntry?.likeCount) || 0;
  const stats = mine?.workStats;
  const workStats = (status === 'approved' || status === 'merged') && stats
    && [stats.views, stats.copies].every(n => Number.isSafeInteger(n) && n >= 0) ? stats : null;
  const meta = [category, formatShortDate(row.createdAt), readable && catalog.likesEnabled ? '♡ ' + likeCount : '']
    .filter(Boolean).join(' · ');
  return {
    row, mine, status, readable, publicEntry, hidden, thumb, title, category, imageCount, likeCount, workStats, meta,
    known: Boolean(labels[status]), canManage: status !== 'withdrawn' && status !== 'merged',
    canEdit: status === 'pending' || status === 'approved' || status === 'rejected',
    editLabel: status === 'rejected' ? '修改投稿' : '编辑投稿',
    label: stateLabel(status, mine) || mine?.error || '查询中…',
    note: cardNote(row, mine, status, loggedIn),
  };
}

export function statusCounts(items, loggedIn) {
  const counts = { all: items.length, approved: 0, pending: 0, attention: 0, rejected: 0, archived: 0 };
  for (const { row, status, mine } of items) {
    for (const key of ['approved', 'pending', 'attention', 'rejected', 'archived']) {
      if (matchesStatusFilter(row, status, mine, key, loggedIn)) counts[key]++;
    }
  }
  return counts;
}

export function filterItems(items, { query, filter, zone, sort, catalog, account }) {
  const q = query.trim().toLowerCase();
  const visible = items.filter(({ row, status, mine, title, category, publicEntry }) => {
    if (!matchesStatusFilter(row, status, mine, filter, Boolean(account.user))) return false;
    if (catalog.zoneOpen && zone && (zone === 'nsfw') !== Boolean(row.nsfw)) return false;
    return !q || [title, category, mine?.comment, ...(publicEntry?.communityTags || [])]
      .join(' ').toLowerCase().includes(q);
  });
  if (catalog.likesEnabled && sort === 'likes') {
    visible.sort((a, b) => b.likeCount - a.likeCount || b.row.createdAt - a.row.createdAt);
  }
  return visible;
}

export function legacyLinks(rows, filter, entries) {
  return rows.filter(row => !row.ownerToken && !row.accountOwned && (!filter || (filter === 'approved' && entries.has(row.id))))
    .map(row => ({ id: row.id, title: row.title || '未命名投稿', readable: entries.has(row.id) }));
}

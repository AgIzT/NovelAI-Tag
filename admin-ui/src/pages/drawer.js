// 抽屉草稿只保存与当前记录不同的字段。状态动作与审核页面共用同一保存队列。
import { ref } from 'vue';
import { S, REASONS, sub, catOf, putItems } from '../state.js';
import { toast } from '../ui.js';
import { v2Post } from '../api.js';
import { markWrite, pendingSaves } from '../queue.js';
import { recheckParams } from '../params-check.js';
import { bus } from '../bus.js';
import { runItemAction, runEdit, actionName, promptsFor, styleTarget, originalStyle } from './parts.js';

const ACTS = {
  pending: [['approve', '通过', 'primary'], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  approved: [['unpublish', '下架', ''], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  hidden: [['publish', '恢复上架', 'primary'], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  rejected: [['publish', '公开', 'primary'], ['delete', '删除', 'danger']],
  deleted: [['restore', '恢复', 'primary'], ['purge', '永久删除', 'danger']],
};

const FIELDS = ['title', 'submitter', 'authorUrl', 'category', 'tags', 'comment', 'prompt', 'negative', 'coverIndex', 'models', 'nsfw', 'featured', 'nominate', 'refEntry', 'returnOnly', 'adminNote'];

function draftOf(s) {
  const first = promptsFor(s, 0);
  return {
    reviewVersion: s.reviewVersion,
    returnOnly: s.returnOnly === true || originalStyle(s),
    title: s.title || '', submitter: s.submitter || '', authorUrl: s.authorUrl || '', category: catOf(s), tags: (s.tags || []).join(', '),
    comment: s.comment || '', prompt: first.prompt || '', negative: first.negative || '', coverIndex: s.coverIndex || 0, models: s.images.map(image => image.model || ''),
    nsfw: !!s.nsfw, featured: !!s.featured, nominate: !!s.nominate, refEntry: s.refEntry || null, adminNote: s.adminNote || '',
  };
}

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameRef = (a, b) => (a?.codexId || '') === (b?.codexId || '') && (a?.entryId || '') === (b?.entryId || '');

function edits(s) {
  const base = draftOf(s);
  const draft = S.drawerDraft;
  if (!draft || draft.reviewVersion !== s.reviewVersion) {
    toast('投稿已变化，请重新打开详情核对');
    return null;
  }
  const out = {};
  for (const key of FIELDS) {
    // 精选草稿有单独的确认步骤，编辑其他字段时不能顺带提交它。
    if (key === 'featured' && S.picks.has(s.id)) continue;
    const same = key === 'refEntry' ? sameRef : key === 'models' ? sameList : Object.is;
    if (!same(draft[key], base[key])) out[key] = draft[key];
  }
  if ('tags' in out) out.tags = draft.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
  if ('refEntry' in out && !out.refEntry) out.refEntry = null;
  if (draft.returnOnly) {
    const target = styleTarget(s, draft.refEntry);
    if (!target) { toast('请先关联画师词典，或改为在绘集展示'); return null; }
    if (draft.featured || S.picks.get(s.id)?.featured) { toast('请先取消精选'); return null; }
    if (!draft.refEntry && !originalStyle(s)) out.refEntry = target;
  }
  if (out.title !== undefined && !out.title.trim()) delete out.title;
  if ('prompt' in out || 'negative' in out) out.editFirstImagePrompts = true;
  return out;
}

// 合并出来的套图：列出原来的几篇，已公开或已下架时能拆回。被并掉的稿：指向套图；套图还认它时不能恢复或永久删除。
export const canSplit = s => !!s.merge && ['approved', 'hidden'].includes(s.status) && !s.withdrawnAt;
export const actsFor = s => (s.mergeLocked ? [] : ACTS[s.status] || []);

export const splitting = ref(false);

export async function split(s) {
  if (!canSplit(s) || splitting.value) return;
  if (pendingSaves()) { toast('还有改动在保存，等保存完再拆回'); return; }
  const n = s.merge.sources.length + 1;
  if (!confirm(`拆回「${s.title}」？套图会拆回原来的 ${n} 篇，喜欢也还回原来那篇。\n\n标题、说明、分类、标签、图片和封面都会恢复到合并前。合并后新增或替换的图片不会保留在拆回的作品里。`)) return;
  splitting.value = true;
  try {
    const data = await v2Post('split', { id: s.id });
    markWrite(data.items.map(item => item.id));
    putItems(data.items);
    if (S.drawerId === s.id) S.drawerDraft = draftOf(sub(s.id));
    toast(`已拆回为 ${data.items.length} 篇` + (data.warning ? `。${data.warning}` : ''));
    bus.refreshOverview();
    bus.go(S.page); // 重取当前列表：拆回的几篇回到原来的分组
  } catch (error) {
    toast(`没有拆回：${error.message}`);
  } finally {
    splitting.value = false;
  }
}

export const isOpen = () => !!S.drawerId;

export function open(id) {
  const item = sub(id);
  if (!item || item.status === 'purged') return;
  S.drawerDraft = draftOf(item);
  S.drawerId = id;
  recheckParams(item);
}

export function close() {
  S.drawerId = null;
  S.drawerDraft = null;
}

export function saveEdits(s) {
  const changed = edits(s);
  if (!changed) return false;
  if (!Object.keys(changed).length) {
    toast('没有改动');
    return false;
  }
  const label = `保存「${s.title}」的修改`;
  if (!runEdit(s, label, changed)) return false;
  S.drawerDraft = draftOf(s);
  toast(`正在${label}`);
  return true;
}

export function drawerAct(action) {
  const s = sub(S.drawerId);
  if (!s || !actsFor(s).some(([key]) => key === action)) return;
  const name = actionName(action, s);
  if (action === 'purge' && !confirm(`永久删除「${s.title}」？图片和喜欢记录一并删除，无法恢复。`)) return;
  if (action === 'delete' && !confirm(`删除「${s.title}」？之后仍可在「已删除」里恢复。`)) return;
  let reason = '';
  if (action === 'reject') {
    reason = (prompt('给投稿人的退回原因（作者可见）', REASONS[0]) || '').trim();
    if (!reason) return;
  }
  if (action === 'unpublish') {
    const typed = prompt('下架原因（只记在管理备注里）', '');
    if (typed === null) return;
    reason = typed.trim();
  }
  const changed = action === 'purge' ? {} : edits(s);
  if (!changed || !runItemAction(s, action, { reason, edits: changed })) return;
  toast(`正在${name}「${s.title}」`);
  close();
}

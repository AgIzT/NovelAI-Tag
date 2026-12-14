// 投稿详情抽屉：查看、编辑全部字段、按当前状态能做的操作。
// 表单值记在草稿 S.drawerDraft 里（整页重画时不丢），点「保存修改」只把改过的字段发给 update。

import { S, STATUS, CATS, REASONS, sub, cover, catOf, putItems } from '../state.js';
import { $, esc, day, when, toast, byline } from '../ui.js';
import { v2Post } from '../api.js';
import { pendingSaves } from '../queue.js';
import { ph, openOriginal } from '../media.js';
import { recheckParams } from '../params-check.js';
import { bus } from '../bus.js';
import { modNote, dupNote, ownerRow, paramsBlock, runItemAction, runEdit, actionName } from './parts.js';
import * as picker from './entry-picker.js';

const ACTS = {
  pending: [['approve', '通过', 'primary'], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  approved: [['unpublish', '下架', ''], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  hidden: [['publish', '恢复上架', 'primary'], ['reject', '退回', 'danger'], ['delete', '删除', 'danger']],
  rejected: [['publish', '公开', 'primary'], ['delete', '删除', 'danger']],
  deleted: [['restore', '恢复', 'primary'], ['purge', '永久删除', 'danger']],
};

const FIELDS = ['title', 'submitter', 'authorUrl', 'category', 'tags', 'comment', 'prompt', 'negative', 'coverIndex', 'nsfw', 'featured', 'nominate', 'refEntry', 'adminNote'];

function draftOf(s) {
  return {
    title: s.title || '', submitter: s.submitter || '', authorUrl: s.authorUrl || '', category: catOf(s), tags: (s.tags || []).join(', '),
    comment: s.comment || '', prompt: s.prompt || '', negative: s.negative || '', coverIndex: s.coverIndex || 0,
    nsfw: !!s.nsfw, featured: !!s.featured, nominate: !!s.nominate, refEntry: s.refEntry || null, adminNote: s.adminNote || '',
  };
}

const sameRef = (a, b) => (a?.codexId || '') === (b?.codexId || '') && (a?.entryId || '') === (b?.entryId || '');

function edits(s) {
  const base = draftOf(s);
  const draft = S.drawerDraft;
  const out = {};
  for (const key of FIELDS) {
    if (key === 'refEntry' ? !sameRef(draft.refEntry, base.refEntry) : draft[key] !== base[key]) out[key] = draft[key];
  }
  if ('tags' in out) out.tags = draft.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean);
  if ('refEntry' in out && !out.refEntry) out.refEntry = null;
  return out;
}

// 合并出来的套图：列出原来的几篇，已公开或已下架时能拆回。被并掉的稿：指向套图；套图还认它时不能恢复或永久删除。
const canSplit = s => !!s.merge && ['approved', 'hidden'].includes(s.status) && !s.withdrawnAt;
const actsFor = s => (s.mergeLocked ? [] : ACTS[s.status] || []);

function mergeNote(s) {
  if (s.merge) {
    const titles = s.merge.sources.map(one => `「${esc(one.title || one.id)}」`).join('');
    return `<div class="block"><div class="note plain"><b>由 ${s.merge.sources.length + 1} 篇合并</b>：${when(s.merge.at)}，并进了${titles}</div></div>`;
  }
  if (!s.mergedInto) return '';
  const target = `「${esc(s.mergedInto.title || s.mergedInto.id)}」`;
  return `<div class="block"><div class="note plain"><b>已合并到${target}</b>：${when(s.mergedInto.at)}。${s.mergeLocked
    ? `要恢复这篇，到那张套图点「拆回」。<button class="btn sm ghost" data-open="${esc(s.mergedInto.id)}">打开套图</button>`
    : '那张套图已经拆回或永久删除，这篇可以照常恢复。'}</div></div>`;
}

async function split(s) {
  if (pendingSaves()) { toast('还有改动在保存，等保存完再拆回'); return; }
  const n = s.merge.sources.length + 1;
  if (!confirm(`拆回「${s.title}」？套图回到合并前的 ${n} 篇，喜欢也还回原来那篇。合并之后改过的标题、说明、分类和标签会回到合并前。`)) return;
  try {
    const data = await v2Post('split', { id: s.id });
    putItems(data.items);
    S.drawerDraft = null;
    toast(`已拆回为 ${data.items.length} 篇`);
    bus.refreshOverview();
    bus.go(S.page); // 重取当前列表：拆回的几篇回到原来的分组
  } catch (error) {
    toast(`没有拆回：${error.message}`);
  }
}

export const isOpen = () => !!S.drawerId;

export function open(id) {
  const s = sub(id);
  if (!s) return;
  S.drawerId = id;
  S.drawerDraft = draftOf(s);
  picker.resetPicker();
  recheckParams(s);
  render();
  $('#drawer').inert = false;
  $('#drawer').classList.add('show');
  $('#drawerMask').classList.add('show');
  $('#drawer').focus({ preventScroll: true });
}

export function close() {
  if (!S.drawerId) return;
  S.drawerId = null;
  S.drawerDraft = null;
  picker.resetPicker();
  $('#drawer').classList.remove('show');
  $('#drawer').inert = true; // 关着时旧内容还在页面里，读屏和 Tab 键都跳过
  $('#drawerMask').classList.remove('show');
}

export function render() {
  const s = sub(S.drawerId);
  if (!s || s.status === 'purged') { close(); return; }
  if (!S.drawerDraft) S.drawerDraft = draftOf(s);
  const d = S.drawerDraft;
  // 署名跟随账号资料、作者选了匿名或注销时已转匿名，这两项都不能在后台改（与旧审核页一致）
  const lockedWhy = s.authorUid ? `跟随账号 #${s.authorUid} 的资料，作者在账号里改`
    : s.anonymizedAt ? '作者注销时已转匿名，署名和主页不能再改'
    : s.anonymous ? '作者选了匿名投稿，署名和主页不能再改' : '';
  const locked = lockedWhy ? ` disabled title="${esc(lockedWhy)}"` : '';
  const field = (key, label, extra = '') => `<label class="field${extra}">${label}<input class="input" data-draft="${key}" value="${esc(d[key])}"${key === 'submitter' || key === 'authorUrl' ? locked : ''}></label>`;
  const area = (key, label, mono) => `<label class="field full">${label}<textarea class="textarea${mono ? ' mono' : ''}"${mono ? ' style="font-size:13px"' : ''} data-draft="${key}">${esc(d[key])}</textarea></label>`;
  const check = (key, label) => `<label class="check"><input type="checkbox" data-draft="${key}" ${d[key] ? 'checked' : ''}>${label}</label>`;
  $('#drawer').setAttribute('tabindex', '-1');
  $('#drawer').innerHTML = `
    <div class="drawer-head"><b>${esc(s.title)}</b><span class="chip">${STATUS[s.status] || s.status}</span><button class="btn sm ghost" data-act="drawer-close" aria-label="关闭">关闭 <kbd>Esc</kbd></button></div>
    <div class="drawer-body" data-keep-scroll="drawer-${esc(s.id)}">
      <div style="max-width:220px">${ph(s.images[d.coverIndex] || cover(s))}</div>
      <div class="meta" style="margin-top:8px"><span>${esc(byline(s))}</span><span>${day(s.createdAt)}</span><span>${s.images.length} 张</span>
        <button class="btn sm ghost" data-act="drawer-original">原图</button></div>
      ${mergeNote(s)}
      ${s.withdrawnAt ? `<div class="block"><div class="note amber"><b>作者已撤回</b>：${when(s.withdrawnAt)}</div></div>` : ''}
      ${s.publicReason ? `<div class="block"><div class="note ${s.status === 'rejected' ? 'red' : 'plain'}"><b>${s.status === 'rejected' ? '退回原因' : '之前的退回原因'}</b>：${esc(s.publicReason)}</div></div>` : ''}
      ${s.adminNote ? `<div class="block"><div class="note plain"><b>管理备注</b>：${esc(s.adminNote)}</div></div>` : ''}
      ${s.status === 'pending' ? `<div class="block">${modNote(s)}</div>${dupNote(s)}` : ''}
      <div class="block"><h3>所属账号</h3>${ownerRow(s)}</div>
      <div class="block"><h3>编辑</h3>
        <div class="form-grid">
          ${field('title', '标题', ' full')}
          ${field('submitter', '投稿人')}
          ${field('authorUrl', '主页链接')}
          <label class="field">分类<select class="select" data-draft="category">${CATS.map(cat => `<option ${cat === d.category ? 'selected' : ''}>${esc(cat)}</option>`).join('')}</select></label>
          ${field('tags', '标签（逗号分隔）')}
          ${area('comment', '作品说明')}
          ${area('prompt', s.perImagePrompts && s.images.length > 1 ? '正向提示词（第 1 张）' : '正向提示词', true)}
          ${area('negative', s.perImagePrompts && s.images.length > 1 ? '负面提示词（第 1 张）' : '负面提示词', true)}
          ${s.images.length > 1 ? `<div class="field full">封面<div class="cover-pick">${s.images.map((image, index) => `<button type="button" class="${index === d.coverIndex ? 'on' : ''}" data-cover="${index}" aria-label="第 ${index + 1} 张做封面">${ph(image)}</button>`).join('')}</div></div>` : ''}
          <div class="field full" style="flex-direction:row;gap:18px;flex-wrap:wrap">${check('nsfw', 'NSFW')}${check('featured', '精选')}${check('nominate', '待入典')}</div>
          ${picker.refField(d.refEntry)}
          ${area('adminNote', '管理备注')}
        </div>
      </div>
      <div class="block"><h3>图里读出的参数</h3>${s.images.length > 1
        ? s.images.map((image, index) => `<div style="margin-top:${index ? 10 : 0}px"><small class="muted">第 ${index + 1} 张</small>${paramsBlock(s, index)}</div>`).join('')
        : paramsBlock(s, 0)}</div>
    </div>
    <div class="drawer-foot">${actsFor(s).map(([key, label, cls]) => `<button class="btn ${cls}" data-dact="${key}">${label}</button>`).join('')}${canSplit(s) ? '<button class="btn" data-act="drawer-split">拆回</button>' : ''}<span class="grow"></span>
      <button class="btn primary" data-act="drawer-save">保存修改</button></div>`;
}

// 先把没保存的修改排进队列，再做状态操作（队列按顺序发，修改先落地）
function saveEdits(s, { quiet = false } = {}) {
  const changed = edits(s);
  if (changed.title !== undefined && !changed.title.trim()) delete changed.title; // 标题清空不算改动
  if (!Object.keys(changed).length) {
    if (!quiet) toast('没有改动');
    return false;
  }
  const label = `保存「${s.title}」的修改`;
  runEdit(s, label, changed);
  S.drawerDraft = null;
  if (!quiet) toast(`已${label}`);
  return true;
}

function drawerAct(action) {
  const s = sub(S.drawerId);
  if (!s) return;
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
  if (action !== 'purge') saveEdits(s, { quiet: true });
  runItemAction(s, action, { reason });
  toast(`已${name}「${s.title}」`);
  close();
  bus.render();
}

const refHandlers = {
  onPick: ref => { S.drawerDraft.refEntry = ref; },
  onClear: () => { S.drawerDraft.refEntry = null; },
};

export function click(event) {
  if (!event.target.closest('#drawer')) return false;
  if (picker.click(event, refHandlers)) return true;
  const t = event.target.closest('[data-dact],[data-cover],[data-act]');
  if (!t) return false;
  const s = sub(S.drawerId);
  if (t.dataset.dact) { drawerAct(t.dataset.dact); return true; }
  if (t.dataset.cover) { event.preventDefault(); S.drawerDraft.coverIndex = +t.dataset.cover; render(); return true; }
  switch (t.dataset.act) {
    case 'drawer-close': close(); return true;
    case 'drawer-split': if (s) split(s); return true;
    case 'drawer-save': if (s) { saveEdits(s); bus.render(); } return true;
    case 'drawer-original': if (s) openOriginal(s.images[S.drawerDraft?.coverIndex ?? 0] || cover(s), s.title); return true;
    default: return false;
  }
}

export function change(event) {
  if (!event.target.closest('#drawer')) return false;
  if (picker.change(event)) return true;
  const t = event.target;
  const key = t.dataset.draft;
  if (!key || !S.drawerDraft) return false;
  S.drawerDraft[key] = t.type === 'checkbox' ? t.checked : t.value;
  return true;
}

export function input(event) {
  if (!event.target.closest('#drawer')) return false;
  if (picker.input(event)) return true;
  const key = event.target.dataset.draft;
  if (!key || !S.drawerDraft || event.target.type === 'checkbox') return false;
  S.drawerDraft[key] = event.target.value;
  return true;
}

export function keydown(event) {
  if (!event.target.closest?.('#drawer')) return false;
  return picker.keydown(event, refHandlers);
}

export const submit = () => false;

// 审核页和详情抽屉共用：机审结论、重复图、提示词、参数、所属账号几块的渲染，以及单篇 / 批量动作。

import { D, STATUS, MOD, MOD_REJECT, VIA, sub, putItems, bumpCount, catOf } from '../state.js';
import { esc, when, toast } from '../ui.js';
import { submissionAction } from '../api.js';
import { save, laterJobsFor } from '../queue.js';
import { checking } from '../params-check.js';
import { bus } from '../bus.js';

/* ---- 渲染 ---- */

export function modNote(s) {
  const m = s.moderation;
  if (!m?.decision) return '<div class="note plain">机审还没看这篇。</div>';
  const [label, tone] = MOD[m.decision] || ['机审结论', 'plain'];
  const code = m.decision === 'reject' && MOD_REJECT[m.rejectCode] ? ` · ${MOD_REJECT[m.rejectCode]}` : '';
  const reasons = Array.isArray(m.reasons) ? m.reasons : [];
  const category = m.suggestedCategory && m.suggestedCategory !== catOf(s) ? `<br>建议分类：${esc(m.suggestedCategory)}` : '';
  const rerun = m.rerunAt ? `<br>已安排重新机审 · ${when(m.rerunAt)}` : '';
  const appeal = s.appeal?.at
    ? `<br>机审原结论：退回${MOD_REJECT[s.appeal.rejectCode] ? ' · ' + MOD_REJECT[s.appeal.rejectCode] : ''}，作者 ${when(s.appeal.at)} 请求人工复审` : '';
  // NSFW 区开着时，常规区的稿被判成 NSFW：机审不再按尺度退回，改为建议改投。
  const zone = s.nsfw && s.zoneMovedAt ? `<br>已改投 NSFW 区 · ${when(s.zoneMovedAt)}`
    : suggestsNsfwZone(s) ? `<br>建议改投 NSFW 区${s.owner ? '' : '（游客稿只能退回）'}` : '';
  return `<div class="note ${tone}"><b>${label}${code}</b>${reasons.length === 1 ? '：' + esc(reasons[0]) : ''}`
    + `${reasons.length > 1 ? `<ul>${reasons.map(reason => `<li>${esc(reason)}</li>`).join('')}</ul>` : ''}${category}${zone}${judgedBy(m)}${rerun}${appeal}</div>`;
}

export function suggestsNsfwZone(s) {
  return s.status === 'pending' && !s.nsfw && s.moderation?.suggestZone === 'nsfw';
}

// 主备渠道的模型判定口径不同，对账时要分得清哪篇是谁判的。12-05 以前的结论没有逐图记，不显示。
export function judgedBy(m) {
  const seen = new Set();
  for (const image of Array.isArray(m.images) ? m.images : []) {
    if (image?.model) seen.add(image.channel ? `${image.model}（${image.channel}）` : image.model);
  }
  return seen.size ? `<br>判定模型：${esc([...seen].join('、'))}` : '';
}

export function dupNote(s) {
  const dups = (s.duplicateImages || []).filter(dup => dup.ids?.length);
  if (!dups.length) return '';
  const name = id => {
    const found = D.duplicates[id] || sub(id);
    return found ? `${STATUS[found.status] || ''}的「${esc(found.title)}」` : `投稿 ${esc(id.slice(0, 8))}`;
  };
  return `<div class="block"><div class="note amber"><b>重复图</b>：${dups.map(dup => `第 ${dup.index + 1} 张和${dup.ids.map(name).join('、')}是同一张图`).join('；')}</div></div>`;
}

export function ownerRow(s) {
  if (!s.owner) {
    return `<div class="owner-row"><div><b>未关联账号</b><small>${s.hasOwnerToken ? '作者可在「我的投稿」里自己认领' : '旧稿没有凭据，只能在后台关联'}</small></div>
      <button class="btn sm" data-act="link-sub" data-id="${esc(s.id)}">关联到账号</button></div>`;
  }
  const o = s.owner;
  return `<div class="owner-row"><div><b class="mono">UID ${esc(o.uid ?? '?')}</b>${o.named ? ` <b>${esc(o.name)}</b>` : ''} <span class="muted">${esc(o.emailMasked)}</span>
    <small>${esc(VIA[o.via] || o.via)}${o.linkedAt ? ' · ' + when(o.linkedAt) : ''}${o.deleting ? ' · 账号注销中' : ''}</small></div>
    <button class="btn sm ghost" data-act="open-account" data-uid="${esc(o.uid ?? '')}">查看账号</button></div>`;
}

const VIAS = { text: '文本块', exif: 'EXIF', stealth: '隐写' };
const DERIVED = { inpaint: '重绘 / 图生图', upscale: '放大' };

export function paramsBlock(s, index) {
  const image = s.images?.[index];
  const p = image?.params;
  if (!p) return '<div class="note plain">图里没有读到生成参数。</div>';
  const sig = p.tampered ? ['原图被改动', 'red'] : checking.has(`${s.id}:${index}`) ? ['复检中', 'amber']
    : p.verified ? (p.derived ? ['已验证 · ' + (p.derived === 'inpaint' ? '重绘' : '放大'), 'green'] : ['已验证', 'green'])
    : ['待复检', 'amber'];
  return `<div class="params">
    <div><small>来源</small><span>${esc(p.source)}</span></div><div><small>读取方式</small><span>${esc(VIAS[p.via] || p.via)}</span></div>
    <div><small>校验</small><span class="chip ${sig[1]}">${sig[0]}</span></div>
    ${DERIVED[p.derived] ? `<div style="grid-column:1/-1"><small>处理</small><span>${esc(DERIVED[p.derived])}</span></div>` : ''}
    <div style="grid-column:1/-1"><small>模型</small><span>${esc(image.model || '没有识别出模型')}</span></div></div>`;
}

// 逐图提示词的稿，正向、负面跟着当前看的那张图走。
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

export function promptBlocks(s, index = 0) {
  const p = promptsFor(s, index);
  return `<div class="block"><h3>正向提示词${p.suffix}<span class="grow"></span><button class="btn sm ghost" data-act="copy" data-text="${esc(p.prompt)}" data-what="正向提示词">复制</button></h3>
      <pre class="prompt">${esc(p.prompt)}</pre></div>
    ${p.negative ? `<div class="block"><h3>负面提示词${p.suffix}</h3><pre class="prompt">${esc(p.negative)}</pre></div>` : ''}
    ${p.characters.length ? `<div class="block"><h3>角色提示词</h3><pre class="prompt">${p.characters.map(c => esc(`${c.label}：${c.prompt}${c.negative ? `\n  负面：${c.negative}` : ''}`)).join('\n')}</pre></div>` : ''}`;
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
  const prev = Object.fromEntries(Object.keys(edits).map(key => [key, item[key]]));
  const local = { ...edits, ...(edits.category && { category: [edits.category] }), ...(typeof edits.tags === 'string' && { tags: edits.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) }) };
  save(label, {
    ids: [item.id],
    apply: () => Object.assign(item, local),
    revert: () => Object.assign(item, prev),
    request: () => submissionAction('update', { id: item.id, status: item.status, edits }),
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
      bus.render();
    },
  });
  return label;
}

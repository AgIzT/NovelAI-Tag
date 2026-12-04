// 反馈收件箱：三个分组、八档进度、回复、公开勾选、复制、永久删除。J / K 切换。

import { S, D, PROGRESS, FB_TABS, progressOf } from '../state.js';
import { $, esc, when, toast, copyText } from '../ui.js';
import { v2, saveFeedback, deleteFeedback } from '../api.js';
import { save, laterJobsFor } from '../queue.js';
import { bus } from '../bus.js';

let wanted = ''; // 从搜索打开的那条，不在第一页时接着往后翻
let observer = null;

/* ---- 数据 ---- */

const slot = tab => D.feedback.get(tab);
const counts = () => D.fbCounts || D.overview?.feedback || { pending: 0, resolved: 0, ignored: 0, unread: 0 };
const busyIds = () => new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));

async function loadTab(tab = S.fbTab, { more = false } = {}) {
  const current = slot(tab) || { items: [], nextCursor: '', loaded: false };
  if (current.loading) return;
  if (more && !current.nextCursor) return;
  current.loading = true;
  current.error = '';
  D.feedback.set(tab, current);
  bus.render();
  try {
    const data = await v2('feedback', { status: tab, cursor: more ? current.nextCursor : '' });
    // 还在保存的那几条保留本地版本
    const busy = busyIds();
    const mine = new Map(current.items.map(item => [item.id, item]));
    const fresh = data.items.map(item => (busy.has(item.id) && mine.get(item.id)) || item);
    current.items = more ? [...current.items, ...fresh.filter(item => !mine.has(item.id))] : fresh;
    current.nextCursor = data.nextCursor || '';
    current.loaded = true;
    if (data.counts && !S.queue.some(job => job.state === 'saving')) {
      D.fbCounts = data.counts;
      if (D.overview) D.overview.feedback = { ...data.counts };
    }
  } catch (error) {
    current.error = error.message;
  }
  current.loading = false;
  if (wanted && tab === S.fbTab) {
    if (current.items.some(item => item.id === wanted)) { S.fbId = wanted; S.fbDraft = null; wanted = ''; }
    else if (current.nextCursor && !current.error) setTimeout(() => loadTab(tab, { more: true }));
    else wanted = '';
  }
  bus.render();
}

function fbList(tab = S.fbTab) {
  return (slot(tab)?.items || []).filter(item => item.status === tab);
}

const findItem = id => [...D.feedback.values()].flatMap(one => one.items).find(item => item.id === id);

export function openFeedback(item) {
  S.fbTab = FB_TABS[item.status] ? item.status : 'pending';
  S.fbId = item.id;
  S.fbDraft = null;
  wanted = item.id;
  bus.go('feedback');
}

// 计数随保存立刻加减：分组之间挪动、待查看数
function shift(item, to) {
  for (const target of [D.fbCounts, D.overview?.feedback]) {
    if (!target) continue;
    if (item.status !== to.status) {
      if (item.status in FB_TABS) target[item.status] = Math.max(0, (target[item.status] || 0) - 1);
      if (to.status in FB_TABS) target[to.status] = (target[to.status] || 0) + 1;
    }
    const was = item.status === 'pending' && progressOf(item) === 'unread';
    const now = to.status === 'pending' && to.progressStatus === 'unread';
    target.unread = Math.max(0, (target.unread || 0) + (now ? 1 : 0) - (was ? 1 : 0));
  }
}

/* ---- 渲染 ---- */

function directory(ctx) {
  const path = ctx.entry?.path || ctx.route?.path;
  return Array.isArray(path) ? path.map(String).filter(Boolean).join(' › ') : '';
}

function entryLink(ctx) {
  const codex = ctx.entry?.sourceCodexId || ctx.codex?.id;
  const entry = ctx.entry?.id;
  return codex && entry ? `/share/${encodeURIComponent(codex)}/${encodeURIComponent(entry)}` : '';
}

function render(root) {
  const list = fbList();
  const state = slot(S.fbTab);
  if (!list.some(item => item.id === S.fbId) && !(wanted && state?.loading)) { S.fbId = list[0]?.id || null; S.fbDraft = null; }
  const f = list.find(item => item.id === S.fbId);
  if (f && !S.fbDraft) S.fbDraft = { progress: progressOf(f), reply: f.adminReply || '', public: !!f.publicVisible };
  const c = counts();
  let rows;
  if (!state?.loaded) rows = state?.error ? `<div class="empty" role="alert">反馈没有读出来：${esc(state.error)}<div class="more"><button class="btn" data-act="fb-reload">重新读取</button></div></div>`
    : '<div class="empty" role="status">正在读取…</div>';
  else if (!list.length) rows = '<div class="empty">没有反馈。</div>';
  else {
    rows = list.map(item => {
      const ctx = item.context || {};
      const progress = progressOf(item);
      return `
      <button class="fb-row ${item.id === S.fbId ? 'on' : ''}" data-fb="${esc(item.id)}">
        <div class="top"><span class="chip ${progress === 'unread' ? 'accent dot' : ''}">${PROGRESS[progress][0]}</span>${esc(item.typeLabel || item.type)}<time>${when(item.createdAt)}</time></div>
        <p>${esc(item.description)}</p>${ctx.entry?.title ? `<small>${esc(ctx.codex?.title || '')} › ${esc(ctx.entry.title)}</small>` : ''}
      </button>`;
    }).join('');
    if (state.nextCursor) {
      rows += `<div class="more" data-fb-more>${state.loading ? '<span class="muted" role="status">正在加载…</span>'
        : state.error ? `<span class="muted" role="alert">没有加载出来：${esc(state.error)}</span>&nbsp;<button class="btn" data-act="fb-more">重试</button>`
          : '<button class="btn" data-act="fb-more">加载更多</button>'}</div>`;
    }
  }
  root.innerHTML = `
  <div class="toolbar"><div class="tabs">${Object.entries(FB_TABS).map(([key, label]) => `<button class="tab ${key === S.fbTab ? 'on' : ''}" data-fbtab="${key}">${label}<b>${c[key] ?? ''}</b></button>`).join('')}</div></div>
  <div class="inbox">
    <section class="card inbox-list" data-keep-scroll="fb-${S.fbTab}">${rows}</section>
    ${f ? detail(f) : `<section class="card empty">${list.length ? '选择一条反馈。' : ''}</section>`}
  </div>`;
  watchMore();
}

function detail(f) {
  const ctx = f.context || {};
  const link = entryLink(ctx);
  const dir = directory(ctx);
  const d = S.fbDraft;
  return `<section class="card">
      <div class="card-head"><h2>${esc(f.typeLabel || f.type)}</h2><span class="grow"></span><span class="muted" style="font-size:13px">${when(f.createdAt)}</span></div>
      <div class="card-body">
        <p style="margin:0 0 14px;font-size:15px;white-space:pre-wrap">${esc(f.description)}</p>
        <dl class="ctx">
          ${ctx.codex?.title || ctx.codex?.id ? `<dt>法典</dt><dd>${esc(ctx.codex.title || ctx.codex.id)}</dd>` : ''}
          ${ctx.entry?.title || ctx.entry?.id ? `<dt>词条</dt><dd>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(ctx.entry.title || ctx.entry.id)} ↗</a>` : esc(ctx.entry.title || ctx.entry.id)}</dd>` : ''}
          ${dir ? `<dt>目录</dt><dd>${esc(dir)}</dd>` : ''}${ctx.page?.url ? `<dt>页面地址</dt><dd>${esc(ctx.page.url)}</dd>` : ''}
          <dt>联系方式</dt><dd>${f.contact ? esc(f.contact) : '<span class="muted">未留</span>'}</dd>
        </dl>
        <div class="block"><h3>展示进度</h3>
          <div class="progress">${Object.entries(PROGRESS).map(([key, value], index) => (index === 6 ? '<span class="sep"></span>' : '')
            + `<button class="${d.progress === key ? 'on' : ''}" data-progress="${key}">${value[0]}</button>`).join('')}</div>
          <p class="progress-desc">${PROGRESS[d.progress][1]}</p></div>
        <div class="block"><h3>回复</h3><textarea class="textarea" id="fbReply" maxlength="2000" placeholder="反馈人能在反馈进度里看到">${esc(d.reply)}</textarea>
          <label class="check" style="margin-top:8px"><input type="checkbox" id="fbPublic" ${d.public ? 'checked' : ''}>公开到反馈进度</label></div>
      </div>
      <div class="actionbar"><button class="btn" data-act="fb-copy">复制</button><button class="btn danger" data-act="fb-delete">永久删除</button>
        <span class="grow"></span><button class="btn primary" data-act="fb-save">保存</button></div>
    </section>`;
}

// 列表滚到底自动接着取
function watchMore() {
  observer?.disconnect();
  const node = $('[data-fb-more]');
  if (!node || !('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver(entries => {
    const state = slot(S.fbTab);
    if (entries.some(entry => entry.isIntersecting) && state?.nextCursor && !state.loading && !state.error) loadTab(S.fbTab, { more: true });
  }, { root: $('.inbox-list') });
  observer.observe(node);
}

/* ---- 动作 ---- */

function fbMove(step) {
  const list = fbList();
  const index = list.findIndex(item => item.id === S.fbId);
  const next = list[index + step];
  if (next) { S.fbId = next.id; S.fbDraft = null; bus.render(); }
}

function fbSave() {
  const f = fbList().find(item => item.id === S.fbId);
  if (!f) return;
  const draft = { ...S.fbDraft };
  const group = PROGRESS[draft.progress][2];
  const prev = { status: f.status, progressStatus: f.progressStatus, adminReply: f.adminReply, publicVisible: f.publicVisible };
  const next = { status: group, progressStatus: draft.progress, adminReply: draft.reply, publicVisible: draft.public };
  const source = { id: f.id, status: f.status };
  const list = fbList();
  const index = list.indexOf(f);
  const leaves = group !== S.fbTab;
  save(`保存反馈「${f.description.slice(0, 12)}…」`, {
    ids: [f.id],
    apply: () => {
      shift(f, next);
      Object.assign(f, next);
      const target = slot(f.status);
      if (target && !target.items.includes(f)) target.items.unshift(f);
    },
    revert: () => {
      shift(f, prev);
      Object.assign(f, prev);
      const target = slot(f.status);
      if (target && !target.items.includes(f)) target.items.unshift(f);
    },
    request: () => saveFeedback(source, draft),
    done: (data, job) => { if (data.item && !laterJobsFor(job, f.id)) Object.assign(f, data.item); },
  });
  if (leaves) {
    const rest = list.filter(item => item !== f);
    S.fbId = (rest[index] || rest[index - 1])?.id || null;
  }
  S.fbDraft = null;
  const label = PROGRESS[draft.progress][0];
  const tab = FB_TABS[group];
  toast(leaves ? (label === tab ? `已标为「${label}」` : `已标为「${label}」，移到「${tab}」`)
    : `已保存 · ${label} · ${draft.public ? '已公开' : '仅后台'}`);
  bus.render();
}

function fbDelete() {
  const f = fbList().find(item => item.id === S.fbId);
  if (!f || !confirm('永久删除这条反馈？删除后无法恢复。')) return;
  const list = fbList();
  const index = list.indexOf(f);
  const holder = slot(f.status);
  const at = holder.items.indexOf(f);
  const source = { id: f.id, status: f.status };
  const gone = { status: 'deleted', progressStatus: '' };
  save('永久删除反馈', {
    ids: [f.id],
    apply: () => { shift(f, gone); holder.items = holder.items.filter(item => item !== f); },
    revert: () => { shift({ ...gone }, f); if (!holder.items.includes(f)) holder.items.splice(at, 0, f); },
    request: () => deleteFeedback(source),
    done: () => {},
  });
  const rest = list.filter(item => item !== f);
  S.fbId = (rest[index] || rest[index - 1])?.id || null;
  S.fbDraft = null;
  toast('已删除反馈');
  bus.render();
}

function feedbackText(f) {
  const ctx = f.context || {};
  const lines = [
    '【法典图鉴反馈】',
    `类型：${f.typeLabel || f.type}`,
    `展示进度：${PROGRESS[progressOf(f)][0]}`,
    `后台分组：${FB_TABS[f.status] || f.status}`,
    `公开展示：${f.publicVisible ? '是' : '否'}`,
    `描述：${f.description}`,
    `联系方式：${f.contact || '未填写'}`,
    `页面：${ctx.page?.url || ''}`,
    `词条：${ctx.entry?.title || ctx.entry?.id || ''}`,
    `词条目录：${directory(ctx) || '无'}`,
    `维护者回复：${f.adminReply || '未回复'}`,
    '',
    '【完整上下文】',
    JSON.stringify(ctx, null, 2),
  ];
  return lines.join('\n');
}

function click(event) {
  const t = event.target.closest('[data-fbtab],[data-fb],[data-progress],[data-act]');
  if (!t) return false;
  const d = t.dataset;
  if (d.fbtab) { S.fbTab = d.fbtab; S.fbId = null; S.fbDraft = null; wanted = ''; bus.render(); loadTab(); return true; }
  if (d.fb) { S.fbId = d.fb; S.fbDraft = null; bus.render(); return true; }
  if (d.progress) { if (S.fbDraft) { S.fbDraft.progress = d.progress; bus.render(); } return true; }
  switch (d.act) {
    case 'fb-save': fbSave(); return true;
    case 'fb-delete': fbDelete(); return true;
    case 'fb-copy': {
      const f = findItem(S.fbId);
      if (f) copyText(feedbackText(f)).then(() => toast('已复制反馈内容'));
      return true;
    }
    case 'fb-more': loadTab(S.fbTab, { more: true }); return true;
    case 'fb-reload': loadTab(); return true;
    default: return false;
  }
}

function input(event) {
  if (event.target.id !== 'fbReply' || !S.fbDraft) return false;
  S.fbDraft.reply = event.target.value;
  return true;
}

function change(event) {
  if (event.target.id !== 'fbPublic' || !S.fbDraft) return false;
  S.fbDraft.public = event.target.checked;
  return true;
}

function key(event, k) {
  if (event.ctrlKey || event.metaKey) return;
  if (k === 'j' || k === 'k') fbMove(k === 'j' ? 1 : -1);
}

export default {
  title: '反馈',
  load: () => loadTab(),
  render,
  click,
  input,
  change,
  key,
};

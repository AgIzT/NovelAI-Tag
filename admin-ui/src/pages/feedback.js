// 反馈收件箱：三个分组、八档进度、回复、公开勾选、复制、永久删除。J / K 切换。

import { ref } from 'vue';
import { S, D, PROGRESS, FB_TABS, progressOf } from '../state.js';
import { when, toast, copyText } from '../ui.js';
import { v2, saveFeedback, deleteFeedback } from '../api.js';
import { save, laterJobsFor } from '../queue.js';
import { bus } from '../bus.js';

const targetId = ref(''); // 从搜索打开的那条，不在第一页时接着往后翻
let reading = null;

/* ---- 数据 ---- */

function slot(tab) {
  if (!D.feedback.has(tab)) D.feedback.set(tab, { items: [], nextCursor: '', loaded: false });
  return D.feedback.get(tab);
}

const counts = () => D.fbCounts || D.overview?.feedback || { pending: 0, resolved: 0, ignored: 0, unread: 0 };
const busyIds = () => new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));

function cancelRead() {
  if (!reading) return;
  reading.controller.abort();
  reading.slot.loading = false;
  reading = null;
}

async function loadTab(more = false) {
  const tab = S.fbTab;
  const current = slot(tab);
  if (more && (current.loading || !current.nextCursor)) return;
  cancelRead();
  const request = { controller: new AbortController(), slot: current, changed: busyIds() };
  reading = request;
  current.loading = true;
  current.error = '';
  current.more = more;

  try {
    const data = await v2('feedback', { status: tab, cursor: more ? current.nextCursor : '' },
      { signal: request.controller.signal });
    if (request !== reading) return;
    // 请求发出后可能已经保存或撤回。不能让过期的列表把操作过的条目和计数盖回去。
    const fresh = data.items.filter(item => !request.changed.has(item.id));
    if (more) {
      const known = new Set(current.items.map(item => item.id));
      current.items.push(...fresh.filter(item => !known.has(item.id)));
    } else {
      const local = current.items.filter(item => request.changed.has(item.id));
      current.items = [...local, ...fresh];
    }
    current.nextCursor = data.nextCursor || '';
    current.loaded = true;
    if (data.counts && !request.changed.size && !S.queue.some(job => job.state === 'saving')) {
      D.fbCounts = data.counts;
      if (D.overview) D.overview.feedback = { ...data.counts };
    }
  } catch (error) {
    if (request !== reading) return;
    current.error = error.message;
  }
  reading = null;
  current.loading = false;
  if (targetId.value && !current.error) {
    if (!fbList().some(item => item.id === targetId.value) && current.nextCursor) return loadTab(true);
    targetId.value = '';
  }
}

function fbList(tab = S.fbTab) {
  return slot(tab).items.filter(item => item.status === tab);
}

export function openFeedback(item) {
  S.fbTab = FB_TABS[item.status] ? item.status : 'pending';
  S.fbId = item.id;
  S.fbDraft = null;
  targetId.value = item.id;
  bus.go('feedback');
}

// 计数随保存立刻加减：分组之间挪动、待查看数
function shift(item, to) {
  reading?.changed.add(item.id);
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

export function syncSelection() {
  const list = fbList();
  let f = list.find(item => item.id === S.fbId);
  if (!f && !targetId.value) {
    f = list[0];
    S.fbId = f?.id || null;
    S.fbDraft = null;
  }
  if (f && !S.fbDraft) S.fbDraft = feedbackDraft(f);
}

function feedbackDraft(f) {
  return { progress: progressOf(f), reply: f.adminReply || '', public: !!f.publicVisible, editVersion: f.editVersion || '' };
}

const describe = draft => [PROGRESS[draft.progress][0], draft.public ? '公开' : '仅后台', draft.reply || '无回复'].join(' · ');

export function currentView() {
  const state = slot(S.fbTab);
  const list = fbList();
  const rows = list.map(f => ({
    id: f.id, label: f.typeLabel || f.type, description: f.description, time: when(f.createdAt),
    stage: progressOf(f), context: f.context, contact: f.contact,
  }));
  const f = list.find(item => item.id === S.fbId);
  const ctx = f?.context || {};
  return {
    tabs: FB_TABS, tab: S.fbTab, progress: PROGRESS, counts: counts(),
    loaded: state.loaded, loading: state.loading, nextCursor: state.nextCursor, error: state.error,
    rows, item: rows.find(row => row.id === S.fbId), saving: busyIds().has(S.fbId),
    directory: directory(ctx), link: entryLink(ctx),
  };
}

function unmount() {
  cancelRead();
  targetId.value = '';
}

/* ---- 动作 ---- */

function select(id) {
  if (S.fbId === id) return;
  targetId.value = '';
  S.fbId = id;
  S.fbDraft = null;

}

function fbMove(step) {
  const list = fbList();
  const index = list.findIndex(item => item.id === S.fbId);
  const next = list[index + step];
  if (next) select(next.id);
}

function fbSave() {
  const list = fbList();
  const f = list.find(item => item.id === S.fbId);
  if (!f || busyIds().has(f.id)) return;
  const draft = { ...S.fbDraft };
  const group = PROGRESS[draft.progress][2];
  const prev = { status: f.status, progressStatus: f.progressStatus, adminReply: f.adminReply, publicVisible: f.publicVisible };
  const next = { status: group, progressStatus: draft.progress, adminReply: draft.reply, publicVisible: draft.public };
  const source = { id: f.id, status: f.status, editVersion: draft.editVersion };
  const index = list.indexOf(f);
  const leaves = group !== S.fbTab;
  const label = PROGRESS[draft.progress][0];
  const tab = FB_TABS[group];
  function change(fields, position = 0) {
    shift(f, fields);
    // 即使目标组尚未打开也要接住这条记录，否则保存期间刷新来源组会让它从两边消失。
    if (f.status !== fields.status) {
      const from = slot(f.status);
      from.items = from.items.filter(item => item.id !== f.id);
    }
    Object.assign(f, fields);
    const target = slot(f.status);
    const at = target.items.findIndex(item => item.id === f.id);
    if (at < 0) target.items.splice(position, 0, f);
    else target.items[at] = f;
  }
  // 当前页仍允许继续输入。只替换仍与这次操作一致的草稿。
  function matchDraft(value) {
    const current = S.fbDraft;
    return S.fbId === f.id && current && current.progress === value.progress &&
      current.reply === value.reply && current.public === value.public;
  }
  save(`保存反馈「${f.description.slice(0, 12)}…」`, {
    ids: [f.id], replaceKey: 'feedback-update:' + f.id,
    apply() {
      if (matchDraft(feedbackDraft(prev))) S.fbDraft = { ...draft };
      change(next);
    },
    revert(error, job) {
      const server = error.data?.item;
      if (error.data?.code === 'FEEDBACK_CHANGED' && server?.id === f.id) {
        const latest = feedbackDraft(server);
        job.conflict = { server: describe(latest), proposed: describe(draft) };
        source.editVersion = latest.editVersion;
        Object.assign(prev, server);
        if (matchDraft(draft)) S.fbDraft = latest;
      }
      change(prev, index);
    },
    request: () => saveFeedback(source, draft),
    done(data, job) {
      if (!data.item || laterJobsFor(job, f.id)) return;
      Object.assign(f, data.item);
      if (S.fbId === f.id && S.fbDraft) S.fbDraft.editVersion = f.editVersion;
      toast(leaves ? (label === tab ? `已标为「${label}」` : `已标为「${label}」，移到「${tab}」`)
        : `已保存 · ${label} · ${draft.public ? '已公开' : '仅后台'}`);
    },
  });
  if (leaves) {
    const rest = list.filter(item => item !== f);
    S.fbId = (rest[index] || rest[index - 1])?.id || null;
    S.fbDraft = null;
  }
  toast('正在保存反馈');
}

function fbDelete() {
  const list = fbList();
  const f = list.find(item => item.id === S.fbId);
  if (!f || !confirm('永久删除这条反馈？删除后无法恢复。')) return;
  const index = list.indexOf(f);
  const holder = slot(f.status);
  const at = holder.items.indexOf(f);
  const source = { id: f.id, status: f.status };
  const gone = { id: f.id, status: 'deleted', progressStatus: '' };
  save('永久删除反馈', {
    ids: [f.id],
    apply: () => { shift(f, gone); holder.items = holder.items.filter(item => item.id !== f.id); },
    revert: () => { shift(gone, f); if (!holder.items.some(item => item.id === f.id)) holder.items.splice(at, 0, f); },
    request: () => deleteFeedback(source),
    done: () => toast('已删除反馈'),
  });
  const rest = list.filter(item => item !== f);
  S.fbId = (rest[index] || rest[index - 1])?.id || null;
  S.fbDraft = null;
  toast('正在删除反馈');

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

export const actions = {
  select,
  changeTab(tab) {
    if (tab !== S.fbTab) {
      S.fbTab = tab;
      S.fbId = S.fbDraft = null;
    }
    targetId.value = '';
    loadTab();
  },
  more() { loadTab(true); },
  reload() { loadTab(slot(S.fbTab).more); },
  save: fbSave,
  remove: fbDelete,
  copy() {
    const f = fbList().find(item => item.id === S.fbId);
    if (f) copyText(feedbackText(f)).then(() => toast('已复制反馈内容'));
  },
};

function key(event, k) {
  if (event.ctrlKey || event.metaKey) return;
  if (k === 'j' || k === 'k') fbMove(k === 'j' ? 1 : -1);
}

export default { title: '反馈', load: loadTab, unmount, key };

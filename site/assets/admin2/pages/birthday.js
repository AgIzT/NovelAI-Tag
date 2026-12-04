// 生日留言：五个状态的留言、留言墙开关（调旧接口 /api/admin/birthday-messages）。

import { S, D, WISH, WISH_ACTION } from '../state.js';
import { $, esc, when, toast } from '../ui.js';
import { birthdayApi } from '../api.js';
import { save } from '../queue.js';
import { bus } from '../bus.js';

const ACTIONS = {
  pending: [['approved', '通过'], ['held', '待你定'], ['rejected', '退回']],
  held: [['approved', '通过'], ['rejected', '退回']],
  approved: [['hidden', '隐藏']],
  rejected: [['approved', '通过']],
  hidden: [['approved', '重新显示']],
};

async function load() {
  D.birthday = { ...(D.birthday || {}), loading: true, error: '' };
  bus.render();
  try {
    const data = await birthdayApi();
    const busy = new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));
    const mine = new Map((D.birthday.messages || []).map(m => [m.id, m]));
    Object.assign(D.birthday, { wall: data.wall, counts: data.counts, messages: data.messages.map(m => (busy.has(m.id) && mine.get(m.id)) || m), loaded: true });
    if (D.overview && !busy.size) D.overview.birthday = { enabled: true, counts: { ...data.counts } };
  } catch (error) {
    D.birthday.error = error.message;
  }
  D.birthday.loading = false;
  bus.render();
}

function bump(from, to) {
  for (const counts of [D.birthday?.counts, D.overview?.birthday?.counts]) {
    if (!counts) continue;
    if (from in counts) counts[from] = Math.max(0, counts[from] - 1);
    if (to in counts) counts[to] += 1;
  }
}

function render(root) {
  $('#pageSub').textContent = '每年 10 月 27 日到月底开放留言';
  const b = D.birthday;
  if (!b?.loaded) {
    root.innerHTML = b?.error ? `<div class="card empty" role="alert">留言没有读出来：${esc(b.error)}<div class="more"><button class="btn" data-act="wish-reload">重新读取</button></div></div>`
      : '<div class="card empty" role="status">正在读取…</div>';
    return;
  }
  const list = b.messages.filter(m => m.status === S.wishTab).sort((x, y) => y.created_at - x.created_at);
  root.innerHTML = `
  <section class="card">
    <div class="card-head"><div class="tabs">${Object.entries(WISH).map(([key, label]) => `<button class="tab ${key === S.wishTab ? 'on' : ''}" data-wtab="${key}">${label}<b>${b.counts[key] || 0}</b></button>`).join('')}</div>
      <span class="grow"></span><label class="switch"><input type="checkbox" data-act="wall" ${b.wall ? 'checked' : ''}>留言墙${b.wall ? '开' : '关'}</label></div>
    <div class="card-body">${list.length ? list.map(m => `<div class="msg"><div><p>${esc(m.body)}</p><small>${m.name ? esc(m.name) + ' · ' : ''}${when(m.created_at)}${m.decided_by && m.decided_by !== 'admin' ? ' · 审核 agent：' + esc(m.decided_by) : ''}</small></div>
      <div class="acts">${(ACTIONS[m.status] || []).map(([key, label]) => `<button class="btn sm ${key === 'rejected' || key === 'hidden' ? 'danger' : ''}" data-wish="${esc(m.id)}" data-to="${key}">${label}</button>`).join('')}</div></div>`).join('')
      : `<div class="empty">没有${WISH[S.wishTab]}的留言。</div>`}${b.messages.length >= 500 ? '<p class="muted" style="font-size:12px;margin:10px 0 0">只列出今年最近的 500 条。</p>' : ''}</div>
  </section>`;
}

function decide(id, to) {
  const m = D.birthday.messages.find(one => one.id === id);
  if (!m || !WISH_ACTION[to]) return;
  const prev = { status: m.status, decided_by: m.decided_by, decided_at: m.decided_at };
  save(`留言改为「${WISH[to]}」`, {
    ids: [id],
    apply: () => { bump(m.status, to); Object.assign(m, { status: to, decided_by: 'admin', decided_at: Date.now() }); },
    revert: () => { bump(m.status, prev.status); Object.assign(m, prev); },
    request: () => birthdayApi({ id, action: WISH_ACTION[to] }),
    done: () => {},
  });
  toast(`已改为「${WISH[to]}」`);
  bus.render();
}

function setWall(on) {
  save(on ? '打开留言墙' : '关闭留言墙', {
    apply: () => { D.birthday.wall = on; },
    revert: () => { D.birthday.wall = !on; },
    request: () => birthdayApi({ action: 'wall', on }),
    done: data => { D.birthday.wall = data.wall; },
  });
  toast(on ? '已打开留言墙' : '已关闭留言墙');
  bus.render();
}

function click(event) {
  const t = event.target.closest('[data-wtab],[data-wish],[data-act="wish-reload"]');
  if (!t) return false;
  if (t.dataset.wtab) { S.wishTab = t.dataset.wtab; bus.render(); return true; }
  if (t.dataset.wish) { decide(t.dataset.wish, t.dataset.to); return true; }
  load();
  return true;
}

function change(event) {
  if (event.target.dataset.act !== 'wall') return false;
  setWall(event.target.checked);
  return true;
}

export default {
  title: '生日留言',
  load,
  render,
  click,
  change,
};

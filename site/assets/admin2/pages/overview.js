// 总览：待办三卡、投稿统计、喜欢趋势和前五。

import { D, STATUS, CATS, MODERATION_MODES } from '../state.js';
import { $, esc } from '../ui.js';
import { bus } from '../bus.js';

function render(root) {
  const o = D.overview;
  if (!o) { root.innerHTML = '<div class="card empty" role="status">正在读取…</div>'; return; }
  const counts = o.submissions.counts;
  const hold = o.submissions.hold;
  const amend = o.submissions.amendments || 0;
  const fb = o.feedback;
  const wish = o.birthday.counts;
  const cats = CATS.map(cat => [cat, o.submissions.categories[cat] || 0]);
  const maxCat = Math.max(1, ...cats.map(([, n]) => n));
  const likes = o.likes;
  const trend = likes.trend14d || [];
  const maxLike = Math.max(1, ...trend.map(day => day.adds));
  const top = (likes.top || []).slice(0, 5);
  const mod = o.moderation;
  $('#pageSub').textContent = `机审：${MODERATION_MODES[mod.mode] || mod.mode} · ${mod.online ? '服务在线' : '服务离线'}`;
  root.innerHTML = `
  <div class="todo-grid">
    <button class="todo ${counts.pending || amend ? '' : 'zero'}" data-go="review"><small>待审投稿</small><strong>${counts.pending}</strong>
      ${hold ? `<span class="chip amber">机审转人工 ${hold} 篇</span>` : '<span class="chip">没有转人工</span>'}${amend ? `<span class="chip accent">修改待审 ${amend} 份</span>` : ''}</button>
    <button class="todo ${o.submissions.aiRejectedWeek ? '' : 'zero'}" data-go="ai"><small>近 7 天 AI 退回</small><strong>${o.submissions.aiRejectedWeek || 0}</strong>
      <span class="chip">机审：${MODERATION_MODES[mod.mode] || mod.mode}</span></button>
    <button class="todo ${fb.unread ? '' : 'zero'}" data-go="feedback"><small>反馈待查看</small><strong>${fb.unread}</strong>
      <span class="chip">进行中共 ${fb.pending} 条</span></button>
    <button class="todo ${wish.held ? '' : 'zero'}" data-go="birthday"><small>生日留言待你定</small><strong>${wish.held}</strong>
      <span class="chip">待审 ${wish.pending} 条</span></button>
  </div>
  <div class="ov-grid">
    <section class="card">
      <div class="card-head"><h2>投稿</h2></div>
      <div class="card-body">
        <div class="stat-row">${Object.entries(STATUS).map(([key, label]) => `<div class="stat"><b>${counts[key] || 0}</b><small>${label}</small></div>`).join('')}</div>
        <div class="bars">${cats.map(([cat, n]) => `<div class="bar"><span>${esc(cat)}</span><span><i style="width:${n / maxCat * 100}%"></i></span><span>${n}</span></div>`).join('')}</div>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>喜欢</h2><span class="grow"></span>${likes.available
        ? `<span class="muted" style="font-size:13px">近 14 日新增 ${trend.reduce((sum, day) => sum + day.adds, 0)}</span>` : ''}</div>
      <div class="card-body">${likes.available ? `
        <div class="spark">${trend.map(day => `<i style="height:${day.adds / maxLike * 100}%" title="${day.date.slice(5)} 新增 ${day.adds}"></i>`).join('')}</div>
        ${top.length ? `<ol class="top-list">${top.map((item, index) => `<li><em>${index + 1}</em><span>${esc(item.title)}</span><small class="muted">${item.likeCount}</small></li>`).join('')}</ol>`
          : '<div class="empty" style="padding:20px">还没有喜欢记录。</div>'}`
        : '<div class="empty" style="padding:20px">没有读到喜欢统计。</div>'}
      </div>
    </section>
  </div>`;
}

export default {
  title: '总览',
  load: () => bus.refreshOverview(),
  render,
};

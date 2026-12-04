// 广场运营：本期征集话题、精选、待入典。

import { S, D, sub, putItems, cover, catOf } from '../state.js';
import { esc, toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { ph } from '../media.js';
import { bus } from '../bus.js';
import { runEdit } from './parts.js';

const busyIds = () => new Set(S.queue.filter(job => job.state === 'saving').flatMap(job => job.ids));

async function load() {
  D.plaza = { ...(D.plaza || { topic: null, tagged: 0, featured: [], nominate: [] }), loading: true, error: '' };
  bus.render();
  try {
    const [topic, featured, nominate] = await Promise.all([
      v2('topic'),
      v2('submissions', { status: 'approved', flag: 'featured', limit: 100 }),
      v2('submissions', { status: 'approved', flag: 'nominate', limit: 100 }),
    ]);
    const busy = busyIds();
    putItems([...featured.items, ...nominate.items].filter(item => !busy.has(item.id)));
    Object.assign(D.plaza, { topic: topic.topic, tagged: topic.tagged, featured: featured.items.map(item => item.id), nominate: nominate.items.map(item => item.id),
      featuredTotal: featured.total, nominateTotal: nominate.total, loaded: true });
  } catch (error) {
    D.plaza.error = error.message;
  }
  D.plaza.loading = false;
  bus.render();
}

function render(root) {
  const p = D.plaza;
  if (!p?.loaded) {
    root.innerHTML = p?.error ? `<div class="card empty" role="alert">没有读出来：${esc(p.error)}<div class="more"><button class="btn" data-act="plaza-reload">重新读取</button></div></div>`
      : '<div class="card empty" role="status">正在读取…</div>';
    return;
  }
  const topic = p.topic || { title: '', tag: '' };
  const feat = p.featured.map(sub).filter(s => s && s.status === 'approved' && s.featured);
  const nom = p.nominate.map(sub).filter(s => s && s.status === 'approved' && s.nominate);
  root.innerHTML = `<div class="two">
    <section class="card"><div class="card-head"><h2>本期征集话题</h2><span class="grow"></span>${topic.title ? '<span class="chip green dot">进行中</span>' : '<span class="chip">未开启</span>'}</div>
      <form class="card-body" data-form="topic"><div class="form-grid">
        <label class="field">广场横幅标题<input class="input" name="title" maxlength="80" value="${esc(topic.title)}" placeholder="雨夜光影"></label>
        <label class="field">投稿标签<input class="input" name="tag" maxlength="30" value="${esc(topic.tag)}" placeholder="雨夜光影"></label></div>
        <div style="display:flex;gap:8px;margin-top:12px"><button class="btn danger" type="button" data-act="topic-clear" ${topic.title ? '' : 'disabled'}>关闭本期征集</button><span style="flex:1"></span><button class="btn primary" type="submit">保存</button></div>
        <p class="muted" style="font-size:12px;margin:10px 0 0">带这个标签的投稿：${topic.tag ? p.tagged : 0} 篇</p></form></section>
    <section class="card"><div class="card-head"><h2>精选</h2><span class="muted">${feat.length} 篇</span></div>
      <div class="card-body">${feat.length ? `<div class="feat-grid">${feat.map(s => `<div class="feat">${ph(cover(s))}<span>${esc(s.title)}</span>
        <button class="btn sm ghost" data-act="unfeature" data-id="${esc(s.id)}">取消精选</button></div>`).join('')}</div>` : '<div class="empty" style="padding:20px">在投稿详情里勾「精选」，或审核时按 F。</div>'}</div></section>
    <section class="card"><div class="card-head"><h2>待入典</h2><span class="grow"></span><span class="muted">${nom.length} 篇</span></div>
      <div class="card-body">${nom.length ? `<table class="tbl"><tbody>${nom.map(s => `<tr><td>${ph(cover(s))}</td><td><a href="#" data-open="${esc(s.id)}">${esc(s.title)}</a><br><small class="muted">${s.submitter ? esc(s.submitter) : '未署名'} · ${esc(catOf(s))}</small></td>
        <td style="text-align:right"><button class="btn sm ghost" data-act="unnominate" data-id="${esc(s.id)}">移出</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty" style="padding:20px">在投稿详情里勾「待入典」。</div>'}
        <p class="muted" style="font-size:12px;margin:10px 0 0">收进静态法典用本机「共创精选入典」工具。</p></div></section>
  </div>`;
}

function saveTopic(next, label) {
  const prev = { ...D.plaza.topic };
  const prevTagged = D.plaza.tagged;
  save(label, {
    apply: () => { Object.assign(D.plaza.topic, next); },
    revert: () => { D.plaza.topic = prev; D.plaza.tagged = prevTagged; },
    // 版本号在发请求时才取，前一次保存回来的新版本号会接上
    request: () => v2Post('topic', { ...next, revision: D.plaza.topic.revision }),
    done: data => {
      D.plaza.topic = data.topic;
      v2('topic').then(fresh => { D.plaza.tagged = fresh.tagged; bus.render(); }).catch(() => {});
    },
  });
  toast('已' + label);
  bus.render();
}

function click(event) {
  const t = event.target.closest('[data-act]');
  if (!t) return false;
  const s = sub(t.dataset.id);
  switch (t.dataset.act) {
    case 'unfeature': if (s) { runEdit(s, `取消精选「${s.title}」`, { featured: false }); toast(`已取消精选「${s.title}」`); bus.render(); } return true;
    case 'unnominate': if (s) { runEdit(s, `移出待入典「${s.title}」`, { nominate: false }); toast(`已移出待入典「${s.title}」`); bus.render(); } return true;
    case 'topic-clear': saveTopic({ title: '', tag: '' }, '关闭本期征集'); return true;
    case 'plaza-reload': load(); return true;
    default: return false;
  }
}

function submit(event) {
  if (event.target.dataset.form !== 'topic') return false;
  const form = new FormData(event.target);
  const next = { title: String(form.get('title') || '').trim(), tag: String(form.get('tag') || '').trim().replace(/^#+/, '') };
  if (Boolean(next.title) !== Boolean(next.tag)) { toast('标题和标签要同时填写，或同时清空'); return true; }
  saveTopic(next, next.title ? '保存征集话题' : '关闭本期征集');
  return true;
}

export default {
  title: '广场运营',
  load,
  render,
  click,
  submit,
};

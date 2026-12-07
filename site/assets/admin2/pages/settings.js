// 设置：机审三档和在线状态、修改审三档、社区绘集 NSFW 区开关、重建公开列表、操作记录。

import { D, MODERATION_MODES } from '../state.js';
import { esc, when, toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { bus } from '../bus.js';

const MODES = [
  ['off', '投稿全部人工审核，服务器不取稿。'],
  ['shadow', '服务器给每篇写结论，通过和退回仍由人工点。'],
  ['enforce', '机审直接通过或退回；转人工的才推送通知。服务器离线超过 10 分钟，新投稿照常推送。'],
];
// 修改审：公开稿改了标题、话题标签或创作说明。和投稿机审各自一个开关。
const AMEND_MODES = [
  ['off', '修改全部人工审核，服务器不取。'],
  ['shadow', '服务器给每份修改写结论，通过和退回仍由人工点。'],
  ['enforce', '机审直接通过或退回；转人工的才推送通知。服务器离线超过 10 分钟，新修改照常推送。'],
];

async function loadOps() {
  try {
    const data = await v2('ops', { limit: 20 });
    D.settings.ops = data.items;
    D.settings.opsError = '';
  } catch (error) {
    D.settings.opsError = error.message;
  }
  bus.render();
}

async function load() {
  D.settings = { ...(D.settings || { moderation: D.overview?.moderation || null, ops: null }), error: '' };
  bus.render();
  await Promise.all([(async () => {
    try {
      const data = await v2('moderation');
      D.settings.moderation = data.moderation;
      D.settings.relayHeld = data.relayHeld;
      if (D.overview) D.overview.moderation = data.moderation;
    } catch (error) {
      D.settings.error = error.message;
    }
  })(), (async () => {
    try {
      D.settings.amend = (await v2('amendment-moderation')).amendmentModeration;
      D.settings.amendError = '';
    } catch (error) {
      D.settings.amendError = error.message;
    }
  })(), (async () => {
    try {
      D.settings.zone = (await v2('nsfw-zone')).nsfwZone;
      D.settings.zoneError = '';
    } catch (error) {
      D.settings.zoneError = error.message;
    }
  })()]);
  bus.render();
  loadOps();
}

function amendCard(s) {
  const amend = s.amend;
  return `<section class="card"><div class="card-head"><h2>修改审（标题、标签、说明）</h2><span class="grow"></span>${amend
    ? `<span class="chip ${amend.online ? 'green' : 'red'} dot">${amend.online ? '服务在线' : '服务离线'}</span>` : ''}</div>
    <div class="card-body">${amend ? `<div class="modes">${AMEND_MODES.map(([key, text]) =>
      `<label class="mode"><input type="radio" name="amend" value="${key}" ${amend.mode === key ? 'checked' : ''}><span><b>${MODERATION_MODES[key]}</b><small>${text}</small></span></label>`).join('')}</div>
      <p class="muted" style="margin:12px 0 0;font-size:12.5px">机审只看文字，查广告引流、暴力恐怖、政治、色情和辱骂。</p>`
      : s.amendError ? `<p role="alert" style="margin:0;color:var(--danger-text)">修改审设置没有读出来：${esc(s.amendError)}</p>` : '<p class="muted" role="status" style="margin:0">正在读取…</p>'}</div></section>`;
}

// 社区绘集分成常规 / NSFW 两区（2026-12-06）。关着时和 11-30 起一样：不收 NSFW 投稿，NSFW 作品不公开。
const ZONE_MODES = [
  ['off', '关', '不收 NSFW 投稿，NSFW 作品不公开。'],
  ['on', '开', '社区绘集侧栏出现「常规 / NSFW」分区。NSFW 区只收登录账号的投稿，不收 R18G。'],
];

function zoneCard(s) {
  const zone = s.zone;
  const chip = !zone ? '' : zone.serverReady ? '<span class="chip green dot">机审认得 NSFW 区规则</span>'
    : '<span class="chip amber dot">机审服务未升级 · NSFW 稿人工审核</span>';
  return `<section class="card"><div class="card-head"><h2>社区绘集 NSFW 区</h2><span class="grow"></span>${chip}</div>
    <div class="card-body">${zone ? `<div class="modes">${ZONE_MODES.map(([key, label, text]) =>
      `<label class="mode"><input type="radio" name="zone" value="${key}" ${(zone.enabled ? 'on' : 'off') === key ? 'checked' : ''}><span><b>${label}</b><small>${text}</small></span></label>`).join('')}</div>`
      : s.zoneError ? `<p role="alert" style="margin:0;color:var(--danger-text)">NSFW 区设置没有读出来：${esc(s.zoneError)}</p>` : '<p class="muted" role="status" style="margin:0">正在读取…</p>'}</div></section>`;
}

// 服务器因中转站断线没审成、写成转人工的稿，可以重新交给机审。
function rerunRow(s) {
  const held = Number(s.relayHeld) || 0;
  const off = s.moderation?.mode === 'off';
  return `<div style="display:flex;align-items:center;gap:12px;margin-top:14px">
    <span style="flex:1">因中转站断线转人工：${held} 篇${held && off ? '<br><small class="muted">机审关着，拨到「只给建议」或「自动处理」后才会重审。</small>' : ''}</span>
    <button class="btn" data-act="rerun" ${held ? '' : 'disabled'}>重新机审</button></div>`;
}

function render(root) {
  const s = D.settings || {};
  const mod = s.moderation;
  const beat = mod?.heartbeat;
  root.innerHTML = `<div class="two">
    <div class="stack">
      <section class="card"><div class="card-head"><h2>共创机审</h2><span class="grow"></span>${mod?.online && beat?.blocked
        ? '<span class="chip amber dot">每日自检没过 · 自动处理暂停</span>'
        : mod?.online && beat?.available === false
        ? '<span class="chip amber dot">中转站断线 · 每小时探测一次</span>' : ''}${mod
        ? `<span class="chip ${mod.online ? 'green' : 'red'} dot">${mod.online ? '服务在线' : '服务离线'}${beat?.at ? ' · ' + when(beat.at) : ''}</span>` : ''}</div>
        <div class="card-body">${mod ? `<div class="modes">${MODES.map(([key, text]) =>
          `<label class="mode"><input type="radio" name="mod" value="${key}" ${mod.mode === key ? 'checked' : ''}><span><b>${MODERATION_MODES[key]}</b><small>${text}</small></span></label>`).join('')}</div>
          ${rerunRow(s)}`
          : s.error ? `<p role="alert" style="margin:0;color:var(--danger-text)">机审设置没有读出来：${esc(s.error)}</p>` : '<p class="muted" role="status" style="margin:0">正在读取…</p>'}</div></section>
      ${amendCard(s)}
      ${zoneCard(s)}
      <section class="card"><div class="card-head"><h2>维护</h2></div>
        <div class="card-body" style="display:flex;align-items:center;gap:12px"><span style="flex:1">公开列表和投稿状态对不上时，重建一次公开列表。</span>
          <button class="btn" data-act="rebuild">重建公开列表</button></div></section>
    </div>
    <div class="stack">
      <section class="card"><div class="card-head"><h2>操作记录</h2></div>
        <div class="card-body">${s.ops ? (s.ops.length ? `<table class="tbl"><tbody>${s.ops.map(op => `<tr><td class="muted" style="white-space:nowrap">${when(op.at)}</td><td>${esc(op.summary)}</td></tr>`).join('')}</tbody></table>`
          : '<div class="empty" style="padding:20px">还没有操作记录。</div>')
          : s.opsError ? `<p role="alert" style="margin:0;color:var(--danger-text)">操作记录没有读出来：${esc(s.opsError)}</p>` : '<p class="muted" role="status" style="margin:0">正在读取…</p>'}</div></section>
    </div>
  </div>`;
}

function setMode(mode) {
  const s = D.settings;
  const prev = s.moderation.mode;
  save(`切换机审为「${MODERATION_MODES[mode]}」`, {
    apply: () => { s.moderation.mode = mode; },
    revert: () => { s.moderation.mode = prev; },
    request: () => v2Post('moderation', { mode }),
    done: data => {
      s.moderation = data.moderation;
      s.relayHeld = data.relayHeld;
      if (D.overview) D.overview.moderation = data.moderation;
      loadOps();
    },
  });
  toast(`已切换机审为「${MODERATION_MODES[mode]}」`);
  bus.render();
}

function setAmendMode(mode) {
  const s = D.settings;
  const prev = s.amend.mode;
  save(`切换修改审为「${MODERATION_MODES[mode]}」`, {
    apply: () => { s.amend.mode = mode; },
    revert: () => { s.amend.mode = prev; },
    request: () => v2Post('amendment-moderation', { mode }),
    done: data => {
      s.amend = data.amendmentModeration;
      loadOps();
    },
  });
  toast(`已切换修改审为「${MODERATION_MODES[mode]}」`);
  bus.render();
}

function setZone(enabled) {
  const s = D.settings;
  const prev = s.zone.enabled;
  const label = enabled ? '开放 NSFW 区' : '关闭 NSFW 区';
  save(label, {
    apply: () => { s.zone.enabled = enabled; },
    revert: () => { s.zone.enabled = prev; },
    request: () => v2Post('nsfw-zone', { enabled }),
    done: data => {
      s.zone = data.nsfwZone;
      loadOps();
    },
  });
  toast('已' + label);
  bus.render();
}

function rerun() {
  const s = D.settings;
  const prev = s.relayHeld;
  save('重新机审断线转人工的稿', {
    apply: () => { s.relayHeld = 0; },
    revert: () => { s.relayHeld = prev; },
    request: () => v2Post('moderation/rerun'),
    done: data => {
      s.moderation = data.moderation;
      s.relayHeld = data.relayHeld;
      if (D.overview) D.overview.moderation = data.moderation;
      toast(data.rerun.length ? `已安排 ${data.rerun.length} 篇重新机审` : '没有要重新机审的稿');
      loadOps();
      bus.render();
    },
  });
  bus.render();
}

function click(event) {
  const act = event.target.closest('[data-act]')?.dataset.act;
  if (act === 'rerun') {
    rerun();
    return true;
  }
  if (act !== 'rebuild') return false;
  save('重建公开列表', {
    apply: () => {},
    revert: () => {},
    request: () => v2Post('rebuild'),
    done: () => { toast('已重建公开列表'); loadOps(); },
  });
  return true;
}

function change(event) {
  if (event.target.name === 'zone' && D.settings?.zone) {
    setZone(event.target.value === 'on');
    return true;
  }
  if (event.target.name === 'amend' && D.settings?.amend) {
    setAmendMode(event.target.value);
    return true;
  }
  if (event.target.name !== 'mod' || !D.settings?.moderation) return false;
  setMode(event.target.value);
  return true;
}

export default {
  title: '设置',
  load,
  render,
  click,
  change,
};

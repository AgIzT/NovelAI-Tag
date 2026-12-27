// 设置：机审三档和在线状态、修改审三档、社区绘集 NSFW 区开关、重建公开列表、操作记录。

import { S, D, MODERATION_MODES } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';

export const MODES = [
  ['off', '投稿全部人工审核，服务器不取稿。'],
  ['shadow', '服务器给每篇写结论，通过和退回仍由人工点。'],
  ['enforce', '机审直接通过或退回；转人工的才推送通知。服务器离线超过 10 分钟，新投稿照常推送。'],
];
// 纯文字修改单独控制，涉及图片的修改还要看投稿机审开关。
export const AMEND_MODES = [
  ['off', '修改全部人工审核，服务器不取。'],
  ['shadow', '提供审核建议，由人工通过或退回。'],
  ['enforce', '机审可以处理文字修改。图文修改遇到争议时交给人工。'],
];

export const ZONE_MODES = [
  ['off', '关', '不收 NSFW 投稿，NSFW 作品不公开。'],
  ['on', '开', '社区绘集侧栏出现「常规 / NSFW」分区。NSFW 区只收登录账号的投稿，不收 R18G。'],
];

const fields = {
  moderation: ['moderation', 'moderation'],
  amend: ['amendment-moderation', 'amendmentModeration'],
  zone: ['nsfw-zone', 'nsfwZone'],
  rebuild: ['public-sync', 'publicSync'],
};
const revisions = new Map();
let reads;
let ops;

export const busy = key => S.queue.some(job => job.state === 'saving' && job.ids.includes('settings:' + key));

async function loadOps() {
  ops?.abort();
  ops = new AbortController();
  const { signal } = ops;
  const s = D.settings;
  try {
    const data = await v2('ops', { limit: 20 }, { signal });
    if (!signal.aborted) { s.ops = data.items; s.opsError = ''; }
  } catch (error) {
    if (!signal.aborted) s.opsError = error.message;
  }
}

function accept(key, data) {
  const s = D.settings;
  if (key === 'rebuild') {
    const state = data.publicSync;
    if (typeof state?.tracked !== 'boolean' || (state.tracked && (typeof state.pending !== 'boolean'
        || (!state.pending && !(Number.isSafeInteger(state.publishedAt) && state.publishedAt > 0))))) {
      throw new Error('没有收到完整的同步进度');
    }
  }
  s[key] = data[fields[key][1]];
  s[key + 'Error'] = '';
  if (key === 'moderation') {
    s.relayHeld = data.relayHeld;
    if (D.overview) D.overview.moderation = { ...data.moderation };
  }
}

function load() {
  reads?.abort();
  reads = new AbortController();
  const { signal } = reads;
  D.settings ??= { moderation: D.overview?.moderation && { ...D.overview.moderation } };
  for (const key of Object.keys(fields)) {
    if (busy(key)) continue;
    readSetting(key, signal);
  }
  loadOps();
}

function readSetting(key, signal) {
  if (!signal || signal.aborted) return;
  const version = Symbol();
  revisions.set(key, version);
  D.settings[key + 'Error'] = '';
  let readSignal = signal, cleanup;
  if (key === 'rebuild') {
    // 写请求是否成功要等本次核对。超时不重放写入，也不让迟到结果盖过下一次刷新。
    D.settings.rebuild = null;
    const check = new AbortController();
    readSignal = check.signal;
    const timer = setTimeout(() => {
      if (!signal.aborted && revisions.get(key) === version) D.settings.rebuildError = '同步状态读取超时';
      check.abort();
    }, 15000);
    const cancel = () => { clearTimeout(timer); check.abort(); };
    signal.addEventListener('abort', cancel, { once: true });
    cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); };
  }
  v2(fields[key][0], {}, { signal: readSignal }).then(data => {
    if (!readSignal.aborted && revisions.get(key) === version) accept(key, data);
  }).catch(error => {
    if (!readSignal.aborted && revisions.get(key) === version) D.settings[key + 'Error'] = error.message;
  }).finally(cleanup);
}

export function change(key, mode) {
  const s = D.settings;
  if (!s[key] || busy(key)) return;
  const zone = key === 'zone';
  const prop = zone ? 'enabled' : 'mode';
  const value = zone ? mode === 'on' : mode;
  const prev = s[key][prop];
  if (prev === value) return;
  const label = zone ? (value ? '开放 NSFW 区' : '关闭 NSFW 区')
    : '切换' + (key === 'amend' ? '修改审' : '机审') + '为「' + MODERATION_MODES[mode] + '」';
  save(label, {
    ids: ['settings:' + key],
    apply: () => { revisions.set(key, Symbol()); s[key][prop] = value; },
    revert: () => { s[key][prop] = prev; },
    request: () => v2Post(fields[key][0], { [prop]: value }),
    done: data => { accept(key, data); loadOps(); },
  });
  toast('已' + label);
}

export function rerun() {
  const s = D.settings;
  if (!s.relayHeld || busy('moderation')) return;
  const prev = s.relayHeld;
  save('重新机审断线转人工的稿', {
    ids: ['settings:moderation'],
    apply: () => { revisions.set('moderation', Symbol()); s.relayHeld = 0; },
    revert: () => { s.relayHeld = prev; },
    request: () => v2Post('moderation/rerun'),
    done: data => {
      accept('moderation', data);
      toast(data.rerun.length ? '已安排 ' + data.rerun.length + ' 篇重新机审' : '没有要重新机审的稿');
      loadOps();
    },
  });
}

export function rebuild() {
  if (busy('rebuild')) return;
  save('重建公开列表', {
    ids: ['settings:rebuild'],
    replaceKey: 'settings:rebuild',
    apply: () => { revisions.set('rebuild', Symbol()); D.settings.rebuild = null; D.settings.rebuildError = ''; },
    revert: () => { readSetting('rebuild', reads?.signal); },
    request: () => v2Post('rebuild'),
    done: () => { toast('已重建公开列表'); readSetting('rebuild', reads?.signal); loadOps(); },
  });
}

export default {
  title: '设置',
  load,
  unmount() { reads?.abort(); ops?.abort(); },
};

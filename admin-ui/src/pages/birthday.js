// 生日留言：五个状态的留言、留言墙开关（调旧接口 /api/admin/birthday-messages）。

import { S, D, WISH, WISH_ACTION } from '../state.js';
import { toast } from '../ui.js';
import { birthdayApi } from '../api.js';
import { save } from '../queue.js';

export const ACTIONS = {
  pending: [['approved', '通过'], ['held', '待你定'], ['rejected', '退回']],
  held: [['approved', '通过'], ['rejected', '退回']],
  approved: [['hidden', '隐藏']],
  rejected: [['approved', '通过']],
  hidden: [['approved', '重新显示']],
};

let controller;
let revision = 0;

export async function load() {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const started = revision;
  D.birthday ??= {};
  const birthday = D.birthday;
  birthday.loading = true;
  birthday.error = '';
  const uploading = S.queue.some(job => job.state === 'saving' && job.ids.includes('birthday'));
  try {
    const data = await birthdayApi(undefined, signal);
    if (signal.aborted || uploading || started !== revision) return;
    Object.assign(birthday, { wall: data.wall, counts: data.counts, messages: data.messages, loaded: true });
    if (D.overview) D.overview.birthday = { enabled: true, counts: { ...data.counts } };
  } catch (error) {
    if (!signal.aborted) birthday.error = error.message;
  } finally {
    if (!signal.aborted) birthday.loading = false;
  }
}

function bump(from, to) {
  revision++;
  for (const counts of [D.birthday?.counts, D.overview?.birthday?.counts]) {
    if (!counts) continue;
    if (from in counts) counts[from] = Math.max(0, counts[from] - 1);
    if (to in counts) counts[to] += 1;
  }
}

export function decide(id, to) {
  const m = D.birthday.messages.find(one => one.id === id);
  if (!m || !WISH_ACTION[to]) return;
  const prev = { status: m.status, decided_by: m.decided_by, decided_at: m.decided_at };
  save(`留言改为「${WISH[to]}」`, {
    ids: ['birthday', id],
    apply: () => { bump(m.status, to); Object.assign(m, { status: to, decided_by: 'admin', decided_at: Date.now() }); },
    revert: () => { bump(m.status, prev.status); Object.assign(m, prev); },
    request: () => birthdayApi({ id, action: WISH_ACTION[to] }),
    done: () => {},
  });
  toast(`已改为「${WISH[to]}」`);
}

export function setWall(on) {
  save(on ? '打开留言墙' : '关闭留言墙', {
    ids: ['birthday', 'wall'],
    apply: () => { revision++; D.birthday.wall = on; },
    revert: () => { revision++; D.birthday.wall = !on; },
    request: () => birthdayApi({ action: 'wall', on }),
    done: data => { D.birthday.wall = data.wall; },
  });
  toast(on ? '已打开留言墙' : '已关闭留言墙');
}

export default {
  title: '生日留言',
  subtitle: () => '每年 10 月 27 日到月底开放留言',
  load,
  unmount: () => controller?.abort(),
};

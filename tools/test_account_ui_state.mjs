import assert from 'node:assert/strict';

import { lastSyncedLabel, sizeLabel, snapshotLabel, syncStatusMeta, viewState } from '../site/assets/app/account-ui-state.js';

const base = { state: 'idle', pending: 0, lastSyncedAt: 0, error: null };
const user = { id: 'u', emailMasked: 'ab***@qq.com' };

// 引擎状态 → 界面七态（原型六态加「未合并」）
{
  assert.equal(viewState({ user: null, expired: false, status: base }), 'guest');
  assert.equal(viewState({ user, expired: false, status: base }), 'synced');
  assert.equal(viewState({ user, expired: false, status: { ...base, pending: 3 } }), 'pending');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'syncing' } }), 'syncing');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'unlinked' } }), 'unlinked');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'error', error: { code: 'SERVER' } } }), 'error');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'error', error: { code: 'NETWORK' } } }), 'pending', '断网算待同步');
  assert.equal(viewState({ user, expired: false, status: { ...base, state: 'signed-out' } }), 'expired');
  assert.equal(viewState({ user: null, expired: true, status: base }), 'expired');
}

// 文案与原型 syncStatusMeta 一致
{
  const now = Date.UTC(2026, 10, 30, 4, 0, 0);
  const meta = (state, extra = {}, options = {}) => syncStatusMeta(state, { ...base, ...extra }, { now, ...options });
  assert.deepEqual(meta('guest'), { led: '', title: '未登录', sub: '收藏仅保存在当前浏览器', pillClass: 'is-guest', pillText: '仅存本机 · 登录同步' });
  assert.equal(meta('synced', { lastSyncedAt: now - 5000 }).pillText, '已同步 · 刚刚');
  assert.equal(meta('synced', { lastSyncedAt: now - 5 * 60_000 }).sub, '上次同步：5 分钟前');
  assert.equal(meta('syncing').loader, true);
  assert.equal(meta('syncing').pillText, '同步中…');
  assert.equal(meta('pending', { pending: 3 }).pillText, '3 项待同步');
  assert.equal(meta('pending', { pending: 3 }).sub, '本地已保存，几秒后上传');
  assert.equal(meta('pending', { pending: 3 }, { online: false }).sub, '本地已保存，等待联网上传');
  assert.equal(meta('pending', { pending: 0, error: { code: 'NETWORK' } }).title, '等待联网');
  assert.equal(meta('error', { error: { message: '同步服务暂时出错' } }).pillText, '同步未完成 · 重试');
  assert.equal(meta('error', { error: { message: 'x' } }).sub, 'x');
  assert.equal(meta('expired').pillText, '登录已过期 · 重新登录');
  assert.equal(meta('unlinked').pillClass, 'is-pending');
  for (const state of ['guest', 'synced', 'syncing', 'pending', 'error', 'expired', 'unlinked']) {
    const text = Object.values(meta(state, { pending: 2 })).join('');
    assert.doesNotMatch(text, /请|一键|轻松|试试/, state);
  }
}

// 时间、大小与云端历史标签
{
  const now = new Date(2026, 10, 30, 12, 0, 0).getTime();
  assert.equal(lastSyncedLabel(0, now), '刚刚');
  assert.equal(lastSyncedLabel(now - 59_000, now), '刚刚');
  assert.equal(lastSyncedLabel(now - 2 * 3_600_000, now), '今天 10:00');
  assert.equal(lastSyncedLabel(new Date(2026, 10, 28, 9, 0).getTime(), now), '11 月 28 日');
  assert.equal(sizeLabel(0), '');
  assert.equal(sizeLabel(800), '800 B');
  assert.equal(sizeLabel(28 * 1024), '28 KB');
  assert.equal(sizeLabel(3 * 1024 * 1024), '3.0 MB');
  const utc = Date.UTC(2026, 10, 30, 4, 0, 0); // 北京 2026-11-30 12:00
  assert.match(snapshotLabel({ day: '2026-11-30', createdAt: utc }, utc), /^今天 · \d\d:\d\d$/);
  assert.match(snapshotLabel({ day: '2026-11-29', createdAt: utc - 86_400_000 }, utc), /^昨天 · /);
  assert.equal(snapshotLabel({ day: '2026-11-28' }, utc), '11 月 28 日');
  assert.equal(snapshotLabel({ day: '2026-11-01' }, utc), '11 月 1 日');
}

console.log('PASS account ui state: engine to seven view states, prototype status copy, offline wording, time and size labels');

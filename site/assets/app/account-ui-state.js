import { t as uiText, uiMsg } from './ui-language.js';
/* 账号界面的纯逻辑：同步状态 → 胶囊文字、圆点样式、浮层副标题；时间与大小的显示。
   不碰 DOM，测试见 tools/test_account_ui_state.mjs。 */

export function lastSyncedLabel(ts, now = Date.now()) {
  if (!ts) return uiText('刚刚');
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return uiText('刚刚');
  if (diff < 3_600_000) return uiMsg('{0} 分钟前', Math.floor(diff / 60_000));
  const date = new Date(ts);
  const today = new Date(now);
  const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (date.toDateString() === today.toDateString()) return uiMsg('今天 {0}', hhmm);
  return uiMsg('{0} 月 {1} 日', date.getMonth() + 1, date.getDate());
}

// 用户可见的账号与同步状态。
export function viewState({ user, expired, status: current }) {
  if (expired || current.state === 'signed-out') return 'expired';
  if (!user) return 'guest';
  if (current.state === 'unlinked') return 'unlinked';
  if (current.state === 'syncing') return 'syncing';
  if (current.state === 'error') return current.error?.code === 'NETWORK' ? 'pending' : 'error';
  if (current.error?.code === 'LIMIT' || current.rejected > 0) return 'error';
  if (current.pending > 0) return 'pending';
  if (current.error?.code === 'LONG_NOTE') return 'partial';
  return 'synced';
}

export function syncStatusMeta(state, current, { online = true, now = Date.now() } = {}) {
  const label = lastSyncedLabel(current.lastSyncedAt, now);
  switch (state) {
    case 'synced':
      return { led: '', title: uiText('已同步'), sub: uiMsg('上次同步：{0}', label), pillClass: 'is-synced', pillText: uiMsg('已同步 · {0}', label) };
    case 'syncing': {
      const { progress, retryAt } = current;
      const title = retryAt ? uiText('稍后自动继续') : uiText('正在同步…');
      const sub = progress?.total ? uiMsg('已处理 {0} / {1} 项改动', progress.done, progress.total)
        : retryAt ? uiText('等待其他页面完成同步') : uiText('上传最新收藏改动');
      return { led: 'is-syncing', title, sub, pillClass: 'is-syncing', pillText: retryAt ? uiText('等待续传') : uiText('同步中…'), loader: true };
    }
    case 'pending': {
      const offline = !online || current.error?.code === 'NETWORK';
      const n = current.pending;
      return {
        led: 'is-pending', title: n ? uiMsg('{0} 项待同步', n) : uiText('等待联网'),
        sub: offline ? uiText('本地已保存，等待上传') : uiText('本地已保存，几秒后上传'),
        pillClass: 'is-pending', pillText: n ? uiMsg('{0} 项待同步', n) : uiText('等待联网'),
      };
    }
    case 'error':
      return { led: 'is-error', title: uiText('同步未完成'), sub: current.error?.message || uiText('同步服务暂时出错'), pillClass: 'is-error', pillText: uiText('同步未完成 · 重试') };
    case 'partial':
      return { led: 'is-pending', title: uiText('部分备注仅本机'), sub: current.error.message, pillClass: 'is-pending', pillText: uiText('部分备注仅本机') };
    case 'expired':
      return { led: 'is-expired', title: uiText('登录已过期'), sub: uiText('本机改动已暂存'), pillClass: 'is-expired', pillText: uiText('登录已过期') };
    case 'unlinked':
      return { led: 'is-pending', title: uiText('未合并'), sub: uiText('选择本机与云端收藏的同步方式'), pillClass: 'is-pending', pillText: uiText('未合并 · 待选择同步方式') };
    default:
      return { led: '', title: uiText('未登录'), sub: uiText('收藏仅保存在当前浏览器'), pillClass: 'is-guest', pillText: uiText('本地模式 · 未同步') };
  }
}

export function sizeLabel(bytes) {
  if (!bytes) return '';
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 云端历史按北京时间分天（同 functions/_sync.js 的 beijingDay）；时刻按本机时区显示。
export function snapshotLabel(snapshot, now = Date.now()) {
  const [, month, date] = String(snapshot.day).split('-').map(Number);
  const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  const yesterday = new Date(now + 8 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
  const at = snapshot.createdAt ? new Date(snapshot.createdAt) : null;
  const hhmm = at ? `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
  if (snapshot.day === today) return hhmm ? uiMsg('今天 · {0}', hhmm) : uiText('今天');
  if (snapshot.day === yesterday) return hhmm ? uiMsg('昨天 · {0}', hhmm) : uiText('昨天');
  return uiMsg('{0} 月 {1} 日', month, date);
}

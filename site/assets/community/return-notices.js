import { submissionAccountState } from '../app/account-slots.js';
import { subscribeContentBlocking } from '../app/content-blocking.js';
import { returnZone } from './return-relations.js';
import { visibleReturnWork } from './return-visibility.js';

// 通知从当前能看的公开作品派生。撤回、取消关联和关分区后不再显示，不额外保留文案、署名或图片。
const PREFIX = 'fadian-community-returns-read-v1:';
const memory = new Map();
const readKey = uid => PREFIX + (uid || 'local');
const CHANGED = 'community:return-read';
const MAX_READ = 2000;

function readIds(uid) {
  const key = readKey(uid);
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    const list = Array.isArray(value) ? value.slice(-MAX_READ).filter(id => typeof id === 'string') : [];
    return new Set([...list, ...(memory.get(key) || [])]);
  } catch { return memory.get(key) || new Set(); }
}

export function returnNotices(entries, uid, owned = new Set(), allowed = visibleReturnWork) {
  const read = readIds(uid);
  const own = entry => Boolean(uid && entry?.authorUid === uid) || owned.has(entry?.id);
  const list = [];
  for (const entry of entries.values()) {
    if (!entry.returnSourceIds?.length || own(entry) || !allowed(entry)) continue;
    const sources = entry.returnSourceIds.map(id => entries.get(id)).filter(source =>
      source && own(source) && returnZone(source) === returnZone(entry) && allowed(source));
    if (!sources.length) continue;
    const keys = sources.map(source => entry.id + '/' + source.id);
    const time = Math.max(entry.firstPublishedAt || entry.createdAt || 0, entry.returnUpdatedAt || 0);
    list.push({ entry, sources, keys, time, unread: keys.some(key => !read.has(key)) });
  }
  return list.sort((a, b) => b.time - a.time || String(a.entry.id).localeCompare(String(b.entry.id)));
}

export function markReturnsRead(uid, rows) {
  const read = readIds(uid);
  for (const row of rows) for (const id of row.keys) read.add(id);
  const key = readKey(uid);
  const saved = [...read].slice(-MAX_READ);
  try { localStorage.setItem(key, JSON.stringify(saved)); memory.delete(key); }
  catch { memory.set(key, new Set(saved)); }
  document.dispatchEvent(new Event(CHANGED));
}

export function subscribeInbox(update) {
  const storage = e => { if (!e.key || e.key.startsWith(PREFIX)) update(); };
  const off = subscribeContentBlocking(update);
  window.addEventListener('storage', storage);
  document.addEventListener(CHANGED, update);
  return () => {
    window.removeEventListener('storage', storage);
    document.removeEventListener(CHANGED, update);
    off();
  };
}

// 入口只使用已确认的公开账号和现有快照。匿名 / 本机凭据在「我的投稿」做过归属检查后才参与。
export function initReturnBadge(entries) {
  const update = () => {
    const uid = submissionAccountState().user?.uid;
    const catalog = uid ? new Map(entries().map(row => [row.id, row])) : null;
    const unread = Boolean(catalog && returnNotices(catalog, uid).some(item => item.unread));
    document.documentElement.classList.toggle('has-unread-returns', unread);
  };
  subscribeInbox(update);
  for (const name of ['account:changed', 'community:detail-access', 'atlas:community-view', 'community:updated']) {
    document.addEventListener(name, event => { if (!event.detail?.likesOnly) update(); });
  }
  update();
}

// 两个入口共享同一个确认步骤。只保留当前对话框的搜索，切换账号时丢弃旧结果。
import { reactive } from 'vue';
import { D, sub, cover } from '../state.js';
import { toast, accountLabel } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { save } from '../queue.js';
import { refreshAccount } from './accounts.js';

const LIMIT = 50;
const initial = () => ({
  active: false, from: '', account: null, subId: null, picked: new Map(), query: '', step: 1,
  rows: [], total: 0, error: '', searching: false,
});
export const link = reactive(initial());
let timer, request;

const brief = s => ({ id: s.id, title: s.title, reviewVersion: s.reviewVersion, submitter: s.submitter, authorUrl: s.authorUrl, createdAt: s.createdAt,
  status: s.status, cover: s.cover || cover(s), owner: s.owner || null });

export function close() {
  clearTimeout(timer);
  request?.abort();
  Object.assign(link, initial());
}

export function open(from, key) {
  close();
  if (from === 'account') {
    const a = D.account?.account;
    if (!a || a.uid !== key || a.deleting) return;
    link.account = a;
  } else {
    const item = sub(key);
    if (!item || item.owner) return;
    link.subId = key;
    link.picked.set(key, brief(item));
  }
  Object.assign(link, { active: true, from });
  find();
}

export function filter() {
  clearTimeout(timer);
  request?.abort();
  link.rows = [];
  link.searching = true;
  if (link.from === 'sub') link.account = null;
  timer = setTimeout(find, 200);
}

export async function find() {
  clearTimeout(timer);
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  const posts = link.from === 'account';
  link.searching = true;
  link.error = '';
  try {
    const data = await v2(posts ? 'link-candidates' : 'accounts', { q: link.query.trim(), ...(!posts && { confirm: 1 }) }, { signal });
    if (signal.aborted) return;
    link.rows = data.items || [];
    link.total = data.total || 0;
    if (data.enabled === false) link.error = '账号功能没有开启';
    if (!posts) link.account = null; // 相同号码可能已经换人，必须重新点选。
  } catch (e) {
    if (!signal.aborted) link.error = e.message;
  } finally {
    if (!signal.aborted) link.searching = false;
  }
}

export function pick(item, input) {
  if (!input.checked) return link.picked.delete(item.id);
  if (item.owner || link.picked.size >= LIMIT) {
    input.checked = false;
    toast('一次最多关联 ' + LIMIT + ' 篇');
    return;
  }
  link.picked.set(item.id, brief(item));
}

export function confirmLink() {
  const items = [...link.picked.values()];
  const account = link.account;
  if (!link.active || link.step !== 2 || !items.length || items.length > LIMIT || !account || account.deleting) return;
  const uid = account.uid;
  const body = { uid, confirmation: account.confirmation, ids: items.map(s => s.id),
    expectedReviewVersions: Object.fromEntries(items.map(s => [s.id, s.reviewVersion])) };
  if (!body.confirmation || items.some(item => !item.reviewVersion)) return toast('请刷新后重新选择账号和投稿');
  const label = `关联 ${items.length} 篇投稿到 ${accountLabel(account)}`;
  const counts = D.overview?.accounts;
  const before = new Map(items.map(s => [s.id, sub(s.id)?.owner || null]));
  const owner = { uid, name: account.name, named: account.named, emailMasked: account.emailMasked, via: 'admin', linkedAt: Date.now(), deleting: false };
  save(label, {
    ids: items.map(s => s.id),
    apply: () => {
      items.forEach(s => { const item = sub(s.id); if (item) item.owner = { ...owner }; });
      if (counts?.enabled) counts.linked += items.length;
    },
    revert: (error, job) => {
      items.forEach(s => { const item = sub(s.id); if (item) item.owner = before.get(s.id); });
      if (counts?.enabled) counts.linked = Math.max(0, counts.linked - items.length);
      if (error.uncertain || [404, 409].includes(error.status)) {
        job.stale = true;
        refreshAccount(uid);
      }
    },
    request: () => v2Post('link', body),
    done: data => {
      for (const s of items) {
        const item = sub(s.id);
        if (item) item.owner = data.owners?.[s.id] || null;
        const author = data.authors?.[s.id];
        if (item && author && author.reviewVersion === item.reviewVersion) Object.assign(item, author);
      }
      if (counts?.enabled) counts.linked += data.linked.length - items.length;
      const blocked = data.blocked.filter(entry => entry.reason !== 'already');
      toast(blocked.length ? `${blocked.length} 篇没有关联：${blocked[0].message}` : `已${label}`);
      refreshAccount(uid);
    },
  });
  close();
  toast('正在' + label);
}

// 改 UID：边输入边查这个号能不能给，改完把页面上引用旧号的地方一起换掉。
import { reactive } from 'vue';
import { S, D } from '../state.js';
import { toast } from '../ui.js';
import { v2, v2Post } from '../api.js';
import { markWrite, pendingSaves } from '../queue.js';
import { lookup } from './accounts.js';

const initial = () => ({ active: false, account: null, to: '', status: null, checking: false, busy: false, error: '' });
export const uidForm = reactive(initial());
let timer, request;

function stop() {
  clearTimeout(timer);
  request?.abort();
}

export function close() {
  stop();
  Object.assign(uidForm, initial());
}

export function open() {
  const account = D.account?.account;
  if (!account || account.uid == null || account.deleting) return;
  if (pendingSaves()) return toast('还有改动在保存，等保存完再改');
  close();
  Object.assign(uidForm, { active: true, account });
}

// 换了号码，上一个号的结论马上作废，按钮跟着停用，等新结论回来。
export function input() {
  stop();
  uidForm.status = null;
  uidForm.error = '';
  uidForm.checking = !!uidForm.to.trim();
  if (uidForm.checking) timer = setTimeout(check, 250);
}

export async function check() {
  stop();
  const to = uidForm.to.trim();
  if (!uidForm.active || !to) return;
  request = new AbortController();
  const { signal } = request;
  uidForm.checking = true;
  try {
    const status = await v2('uid', { uid: uidForm.account.uid, to }, { signal });
    if (!signal.aborted) uidForm.status = status;
  } catch (error) {
    if (!signal.aborted) uidForm.error = '没有查出来：' + error.message;
  } finally {
    if (!signal.aborted) uidForm.checking = false;
  }
}

export async function confirmChange() {
  const { account, status } = uidForm;
  if (uidForm.busy || !['free', 'used'].includes(status?.state)) return;
  if (pendingSaves()) { uidForm.error = '还有改动在保存，等保存完再改'; return; }
  uidForm.busy = true;
  uidForm.error = '';
  try {
    const result = await v2Post('uid', { uid: account.uid, confirmation: account.confirmation, to: status.to, reuse: status.state === 'used' });
    replaceUid(result.from, result.account);
    toast(`已改为 UID ${result.to}`);
    // 等待期间可能已经切走，只有还停在这个账号上才重读。
    if (uidForm.account === account) close();
    if (S.page === 'accounts' && S.accountUid === String(result.from)) lookup(result.to);
  } catch (error) {
    if (uidForm.account !== account) return toast('UID 没有改：' + error.message);
    uidForm.busy = false;
    await check();
    uidForm.error = '没有改：' + error.message;
  }
}

// 已经取到页面里的投稿还带着旧号：所属账号和署名一起换，免得点进去查不到账号。
function replaceUid(from, account) {
  const touched = [];
  for (const item of D.items.values()) {
    const owned = item.owner?.uid === from;
    const signed = item.authorUid === from;
    if (owned) Object.assign(item.owner, { uid: account.uid, name: account.name, named: account.named });
    if (signed) Object.assign(item, { authorUid: account.uid, submitter: account.name });
    if (owned || signed) touched.push(item.id);
  }
  if (touched.length) markWrite(touched);
}

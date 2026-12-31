// 绘集翻译：开关、花费上限、待译数，以及按词改译名。

import { D, S } from '../state.js';
import { v2, v2Post } from '../api.js';
import { toast } from '../ui.js';

const BATCH = 30;
export const usd = v => '$' + Number((Number(v || 0) / 1e6).toFixed(4));
export const runStates = { sent:'等待结果', ok:'成功', refused:'内容拦截', limit:'渠道限流', format:'回复不可用', network:'网络异常',
  timeout:'超时', server:'服务中断', config:'型号或参数不兼容', auth:'凭据或账单异常' };
export const sources = { m:'人工', d:'词库', a:'AI' };

const initial = () => ({ data:null, form:null, error:'', loading:false, busy:false,
  query:'', words:null, wordError:'', searching:false, saving:'' });
let reads, search, timer;
const isLive = s => s === D.zh && S.page === 'translations';

const toForm = data => ({ revision:data.settings.revision, enabled:data.settings.enabled, show:data.settings.show, nsfw:data.settings.nsfw,
  price:data.settings.price && data.settings.priced ? String(data.settings.price / 1e6) : '', cap:String(data.settings.dailyCap / 1e6) });
export const changed = s => !!s.data && !!s.form && JSON.stringify(s.form) !== JSON.stringify(toForm(s.data));

// 填了 token 单价的模型按一批的常见用量估，其余按每次价格
export function estimate(s) {
  const calls = Math.ceil(s.data.stats.pending / BATCH), rates = s.data.model?.rates;
  const each = rates ? 800 * rates[0] + 3000 * rates[1] : Number(s.form.price) * 1e6;
  return { calls, cost:each > 0 ? calls * each : null };
}

export async function refresh() {
  const s = D.zh;
  if (!isLive(s) || s.busy) return;
  reads?.abort();
  reads = new AbortController();
  const { signal } = reads;
  clearTimeout(timer);
  s.loading = true;
  try {
    const data = await v2('translations', {}, { signal });
    if (!isLive(s) || signal.aborted) return;
    if (!data.settings || !Array.isArray(data.runs)) throw Error('没有收到完整的翻译状态');
    const dirty = changed(s);
    s.data = data;
    if (!dirty) s.form = toForm(data);
    s.error = '';
  } catch (e) {
    if (!signal.aborted) s.error = e.message;
  } finally {
    if (!signal.aborted) {
      s.loading = false;
      if (isLive(s)) timer = setTimeout(refresh, 20000);
    }
  }
}

async function submit(path, body, done) {
  const s = D.zh;
  if (s.busy) return;
  s.busy = true;
  s.error = '';
  try {
    await v2Post(path, body);
    s.form = null;
    toast(done);
  } catch (e) {
    s.error = e.message;
    return;
  } finally {
    s.busy = false;
  }
  await refresh();
}

export function save() {
  const { form, data } = D.zh;
  const price = Math.round(Number(form.price || 0) * 1e6), dailyCap = Math.round(Number(form.cap) * 1e6);
  if (!Number.isFinite(price) || price < 0 || !(dailyCap > 0)) {
    D.zh.error = '请检查价格和每日上限，只填数字。';
    return;
  }
  return submit('translations/settings', { revision:data.settings.revision, enabled:form.enabled, show:form.show, nsfw:form.nsfw, price, dailyCap }, '已保存');
}
export const resume = () => submit('translations/resume', {}, '已恢复');

export async function find() {
  const s = D.zh;
  search?.abort();
  search = new AbortController();
  const { signal } = search;
  s.searching = true;
  s.wordError = '';
  try {
    const data = await v2('translations/words', { q:s.query }, { signal });
    if (isLive(s) && !signal.aborted) s.words = data.items.map(w => ({ ...w, draft:w.zh }));
  } catch (e) {
    if (!signal.aborted) s.wordError = e.message;
  } finally {
    if (!signal.aborted) s.searching = false;
  }
}

export async function saveWord(word, zh) {
  const s = D.zh;
  if (s.saving) return;
  s.saving = word.key;
  s.wordError = '';
  try {
    await v2Post('translations/word', { key:word.key, zh });
    if (zh) Object.assign(word, { zh, draft:zh, via:'m', edited:true });
    else word.edited = false;
    toast(zh ? '已保存译名' : '已恢复自动译名');
  } catch (e) {
    s.wordError = e.message;
  } finally {
    s.saving = '';
  }
}

function load() {
  D.zh ??= initial();
  refresh();
}
function unmount() {
  reads?.abort();
  search?.abort();
  clearTimeout(timer);
  D.zh = null;
}
export default { title:'绘集翻译', load, unmount };

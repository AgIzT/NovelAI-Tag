// 小工具：取元素、转义、时间、提示条。

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ESC[char]);

const H = 3600e3;
const D = 24 * H;
const pad = n => String(n).padStart(2, '0');

// 一小时内写几分钟前，一天内写几小时前，再早写日期和时刻（今年的不写年份）。
// 列表里的署名：账号资料同步的作者带 UID；转匿名的写「匿名」，本来就没填的写「未署名」。
export function byline(s) {
  if (s.authorUid) return `${s.submitter || '账号'} (#${s.authorUid})`;
  return s.submitter || (s.anonymous || s.anonymizedAt ? '匿名' : '未署名');
}

// 账号的称呼：起了名的写「名称（UID 10023）」，没起名的只写 UID。
export const accountLabel = a => (a?.named ? `${a.name}（UID ${a.uid ?? '?'}）` : `UID ${a?.uid ?? '?'}`);

export function when(t) {
  if (!t) return '—';
  const d = new Date(t);
  const diff = Date.now() - t;
  if (diff < H) return Math.max(1, Math.round(diff / 60e3)) + ' 分钟前';
  if (diff < D) return Math.round(diff / H) + ' 小时前';
  return (d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '-') + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export function day(t) {
  if (!t) return '—';
  const d = new Date(t);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

let toastTimer;
export function toast(text) {
  const node = $('#toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}

// 输入框重渲染后把光标放回末尾（原型里搜投稿、填退回原因都靠它保持输入不断）。
export function refocus(selector) {
  const input = $(selector);
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

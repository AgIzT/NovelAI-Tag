// 新后台入口：登录门、hash 路由、整页渲染、事件分派、深浅色、快捷键表。
// 各页是一个对象 { title, load, render, click, change, input, submit, key }，事件先过全局，再过抽屉、关联对话框，最后给当前页。

import { S, D } from './state.js';
import { $, $$, esc, toast, copyText } from './ui.js';
import { token, setToken, clearToken, handleUnauthorized, v2 } from './api.js';
import { onQueueChange, renderSave, retry, drop, pendingSaves } from './queue.js';
import { hydrateImages, clearMedia } from './media.js';
import { resetParamsCheck } from './params-check.js';
import { bus } from './bus.js';
import * as search from './search.js';
import * as drawer from './pages/drawer.js';
import * as link from './pages/link-dialog.js';
import * as merge from './pages/merge-dialog.js';
import overview from './pages/overview.js';
import review, { openSub } from './pages/review.js';
import aiResults from './pages/ai-results.js';
import feedback, { openFeedback } from './pages/feedback.js';
import accounts, { openAccount } from './pages/accounts.js';
import plaza from './pages/plaza.js';
import birthday from './pages/birthday.js';
import settings from './pages/settings.js';

const PAGES = { overview, review, ai: aiResults, feedback, birthday, accounts, plaza, settings };
const BRAND = '<div class="brand"><span class="brand-mark">典</span><span><b>法典图鉴后台</b><small>共创广场 · 反馈 · 账号</small></span></div>';

let entered = false;

/* ---- 登录门 ---- */

function gate(html) {
  entered = false;
  drawer.close();
  if ($('#dlg').open) $('#dlg').close();
  $('#shell').hidden = true;
  const node = $('#gate');
  node.hidden = false;
  node.innerHTML = `<section class="card">${BRAND}${html}</section>`;
}

function showLogin(error = '') {
  gate(`<form data-form="login">
    <input class="input" id="loginToken" type="password" autocomplete="current-password" placeholder="管理口令" aria-label="管理口令" required>
    ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
    <button class="btn primary" type="submit">进入后台</button></form>`);
  $('#loginToken').focus();
}

async function enter() {
  if (!token()) return showLogin();
  gate('<p class="muted" role="status">正在进入后台…</p>');
  try {
    D.overview = await v2('overview');
  } catch (error) {
    if (error.status === 401) return; // 已由 handleUnauthorized 换成登录框
    if (error.status === 409) {
      return gate(`<p>${esc(error.message)}。</p><p style="margin-top:14px"><a class="btn primary" href="/review.html">打开旧后台</a></p>`);
    }
    return gate(`<p class="error" role="alert">后台没有打开：${esc(error.message)}</p>
      <p style="margin-top:14px"><button class="btn" type="button" data-act="gate-retry">重新加载</button></p>`);
  }
  $('#gate').hidden = true;
  $('#shell').hidden = false;
  entered = true;
  const page = location.hash.slice(1);
  S.page = PAGES[page] ? page : 'overview';
  render();
  renderSave();
  PAGES[S.page].load?.();
}

function logout() {
  const saving = pendingSaves();
  if (saving && !confirm(`还有 ${saving} 项改动没保存完，退出后这些改动不会保存。仍然退出？`)) return;
  clearToken();
  clearMedia();
  resetParamsCheck();
  S.queue = [];
  S.selected.clear();
  Object.assign(D, { overview: null, duplicates: {}, fbCounts: null, accounts: null, account: null, birthday: null, plaza: null, settings: null });
  D.items.clear();
  D.lists.clear();
  D.ai.clear();
  D.feedback.clear();
  renderSave();
  showLogin();
}

/* ---- 路由与渲染 ---- */

function go(page) {
  if (!PAGES[page]) page = 'overview';
  if (S.page !== page) {
    drawer.close();
    S.page = page;
    window.scrollTo(0, 0);
  }
  if (location.hash !== '#' + page) history.pushState(null, '', '#' + page);
  render();
  PAGES[page].load?.();
}

const onHash = () => {
  if (!entered) return;
  const page = location.hash.slice(1);
  if ((PAGES[page] ? page : 'overview') !== S.page) go(page);
};
window.addEventListener('hashchange', onHash);
window.addEventListener('popstate', onHash);

function badge(key, n, hot) {
  const node = $(`[data-count="${key}"]`);
  node.textContent = n || '';
  node.hidden = !n;
  node.classList.toggle('hot', !!hot);
}

// 整页重画会换掉输入框；画完把焦点、光标和标了 data-keep-scroll 的滚动位置放回去。
function keepFocus(paint) {
  const active = document.activeElement;
  const selector = active && active !== document.body
    ? (active.id ? '#' + CSS.escape(active.id) : active.name ? `[name="${CSS.escape(active.name)}"]` : '') : '';
  let range = null;
  try { if (selector && typeof active.selectionStart === 'number') range = [active.selectionStart, active.selectionEnd]; } catch {}
  const scrolls = $$('[data-keep-scroll]').map(node => [node.dataset.keepScroll, node.scrollTop]);
  paint();
  for (const [name, top] of scrolls) {
    const node = $(`[data-keep-scroll="${CSS.escape(name)}"]`);
    if (node) node.scrollTop = top;
  }
  if (selector && !active.isConnected) {
    const next = $(selector);
    if (next) {
      next.focus({ preventScroll: true });
      if (range) try { next.setSelectionRange(...range); } catch {}
    }
  }
}

function render() {
  if (!entered) return;
  const page = PAGES[S.page];
  $('#pageTitle').textContent = page.title;
  $$('[data-nav]').forEach(node => node.classList.toggle('on', node.dataset.nav === S.page));
  const o = D.overview;
  badge('review', (o?.submissions?.counts?.pending || 0) + (o?.submissions?.amendments || 0), o?.submissions?.hold);
  badge('feedback', o?.feedback?.unread);
  badge('birthday', o?.birthday?.counts?.held);
  $('#pageSub').textContent = '';
  keepFocus(() => {
    page.render($('#page'));
    if (drawer.isOpen()) drawer.render();
  });
  hydrateImages(document);
}

// 总览数字：保存都落地后才拿服务器的数覆盖，免得把还在排队的改动算丢。
async function refreshOverview() {
  if (pendingSaves()) return;
  try {
    const data = await v2('overview');
    if (pendingSaves()) return;
    D.overview = data;
    render();
  } catch (error) {
    if (error.status !== 401) toast(`总览没有更新：${error.message}`);
  }
}

Object.assign(bus, { render, go, openSub, openAccount, openFeedback, refreshOverview });

/* ---- 深浅色与快捷键表 ---- */

function toggleTheme() {
  const dark = !document.body.classList.contains('dark');
  document.body.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  try {
    localStorage.setItem('fadian-dark-mode', dark ? 'dark' : 'light');
    localStorage.setItem('fadian-dark', dark ? '1' : '0');
  } catch {}
}

function showKeys() {
  const dialog = $('#dlg');
  dialog.className = '';
  dialog.innerHTML = `<div class="dlg-head"><h2>快捷键</h2><button class="btn sm ghost" data-act="dlg-close">关闭</button></div><div class="dlg-body"><div class="keys">
    <kbd>/</kbd><span>搜索</span><kbd>J</kbd><span>下一篇 / 下一条</span><kbd>K</kbd><span>上一篇 / 上一条</span>
    <kbd>A</kbd><span>通过（逐篇审核）</span><kbd>F</kbd><span>通过并精选</span><kbd>N</kbd><span>标为 NSFW / 取消</span><kbd>R</kbd><span>退回</span>
    <kbd>←</kbd><span>同一篇的上一张图</span><kbd>→</kbd><span>同一篇的下一张图</span><kbd>Ctrl A</kbd><span>全选（投稿列表）</span>
    <kbd>Esc</kbd><span>关闭详情或对话框</span><kbd>?</kbd><span>显示这张表</span></div></div>`;
  dialog.showModal();
}

const dialogOpen = () => !!document.querySelector('dialog[open]');

/* ---- 事件分派 ---- */

function globalClick(event) {
  const target = event.target;
  const goTo = target.closest('[data-go]');
  if (goTo) { go(goTo.dataset.go); return true; }
  const open = target.closest('[data-open]');
  if (open && !target.closest('input,label')) {
    event.preventDefault();
    openSub(open.dataset.open);
    return true;
  }
  const node = target.closest('[data-act]');
  const d = node?.dataset || {};
  switch (d.act) {
    case 'theme': toggleTheme(); return true;
    case 'keys': showKeys(); return true;
    case 'logout': logout(); return true;
    case 'gate-retry': enter(); return true;
    case 'save-open': S.saveOpen = !S.saveOpen; renderSave(); return true;
    case 'retry': retry(+d.id); return true;
    case 'drop': drop(+d.id); toast('已放弃这项改动'); return true;
    case 'dlg-close': node.closest('dialog')?.close(); return true;
    case 'copy': copyText(d.text || '').then(() => toast(`已复制${d.what || ''}`)); return true;
    case 'open-account': drawer.close(); openAccount(d.uid); return true;
    case 'link-sub': link.open('sub', d.id); return true;
    default: return false;
  }
}

document.addEventListener('click', event => {
  if (!event.target.closest('.search')) search.close();
  if (!event.target.closest('.savebox') && S.saveOpen) { S.saveOpen = false; renderSave(); }
  if (search.click(event) || globalClick(event)) return;
  if (!entered) return;
  if (drawer.click(event) || link.click(event) || merge.click(event)) return;
  PAGES[S.page].click?.(event);
});

$('#drawerMask').addEventListener('click', () => drawer.close());

document.addEventListener('change', event => {
  if (!entered) return;
  if (drawer.change(event) || link.change(event) || merge.change(event)) return;
  PAGES[S.page].change?.(event);
});

document.addEventListener('input', event => {
  if (!entered || event.target.id === 'globalSearch') return;
  if (drawer.input(event) || link.input(event) || merge.input(event)) return;
  PAGES[S.page].input?.(event);
});

document.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  if (form.dataset.form === 'login') {
    setToken($('#loginToken').value.trim());
    enter();
    return;
  }
  if (!entered) return;
  if (drawer.submit(event) || link.submit(event)) return;
  PAGES[S.page].submit?.(event);
});

document.addEventListener('keydown', event => {
  if (!entered) return;
  const target = event.target;
  if (event.key === 'Escape' && drawer.isOpen() && !dialogOpen()) { drawer.close(); return; }
  if (drawer.keydown(event)) return;
  if ((event.key === 'Enter' || event.key === ' ') && target.matches?.('[data-open][tabindex]')) {
    event.preventDefault();
    openSub(target.dataset.open);
    return;
  }
  const typing = target.closest('input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]');
  if (typing || event.altKey || dialogOpen()) return;
  if (event.ctrlKey || event.metaKey) {
    if (!drawer.isOpen()) PAGES[S.page].key?.(event, event.key.toLowerCase());
    return;
  }
  if (event.key === '/') { event.preventDefault(); $('#globalSearch').focus(); return; }
  if (event.key === '?') { showKeys(); return; }
  if (drawer.isOpen()) return;
  PAGES[S.page].key?.(event, event.key.toLowerCase());
});

/* ---- 启动 ---- */

handleUnauthorized(message => showLogin(message || '管理口令无效，重新填写后点「进入后台」'));
onQueueChange(render);
search.init();
enter();

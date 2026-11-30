/* 账号与收藏云同步的界面。设计照搬 output/account-frontend-proto-20261130/proto.html（维护者 2026-11-30 指定），
   偏离原型的地方见 docs/decisions/账号系统.md「后续变更」。数据只经 account-client.js 与 favorites-sync.js。
   由 app.js 在初始化后动态加载；本地版（body.local-edition）不加载。 */
import { esc } from './utils.js';
import { toast } from './feedback.js';
import { bindBackdropDismiss, bindOutsideDismiss, closeMask, configureMask, isMaskOpen, openMask, trapFocus } from './modal.js';
import { setButtonBusy, shakeInvalid } from './ui-motion.js';
import { closeMoreMenu } from './ui.js';
import {
  ACCOUNT_HINT_KEY, changeEmail, currentUser, deleteAccount, listAccountSubmissions, normalizeEmail, readAccountHint, requestCode, signIn, signOut,
} from './account-client.js';
import { favoritesSync } from './favorites-sync.js';
import { librarySnapshot } from './favorites-library-store.js';
import { createLibraryBackup, createLibraryRestorePlan, parseLibraryBackup } from './favorites-library-core.js';
import { restoreLibraryFavorites } from './favorites-backup-store.js';
import { refreshAccountSlots, setAccountSlotRenderer, submissionAccountState, updateSubmissionAccount } from './account-slots.js';
import { pendingClaimRecords } from '../community/owner-records.js';
import { sizeLabel, snapshotLabel, syncStatusMeta, viewState } from './account-ui-state.js';

const AVAILABLE_KEY = 'fadian-account-available';
const MOBILE = () => globalThis.matchMedia?.('(max-width:600px)').matches;
const ICONS = Object.freeze({
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  history: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>',
  submissions: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 10h8M8 14h5"/></svg>',
  logout: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
});

const sync = favoritesSync();
const ui = {
  started: false,
  available: false,
  user: null,
  verified: false,
  expired: false,
  lastEmail: '',
  lastUid: null,
  getCodexes: () => [],
  dialog: null,
};
let status = sync.status();
let renderQueued = false;
let submissionLogin = null;
let pendingClaims = 0;
let claimRevision = 0;

function currentState() { return viewState({ user: ui.user, expired: ui.expired, status }); }
function currentMeta() { return syncStatusMeta(currentState(), status, { online: globalThis.navigator?.onLine !== false }); }
function libraryCounts() {
  const library = librarySnapshot();
  return { items: library.items.length, folders: library.folders.length };
}
function emailMasked() { return ui.user?.emailMasked || ui.lastEmail || readAccountHint()?.emailMasked || ''; }
// 账号 UID：按注册先后编号，只显示给本人。
function uidLabel() {
  const uid = ui.user?.uid ?? ui.lastUid ?? readAccountHint()?.uid;
  return Number.isInteger(uid) ? `UID ${uid}` : '';
}

/* ---------- 弹窗外壳（一个遮罩，换内容；返回键、Esc、焦点交给 modal.js） ---------- */

let mask = null;
function dialogMask() {
  if (mask) return mask;
  mask = document.createElement('div');
  mask.id = 'accountDialog';
  mask.className = 'acct-modal-mask';
  mask.hidden = true;
  mask.innerHTML = '<div class="acct-modal-panel" role="dialog" aria-modal="true" tabindex="-1"></div>';
  document.body.append(mask);
  configureMask(mask, { onClose: () => {
    ui.dialog?.cleanup?.();
    ui.dialog = null;
    submissionLogin?.resolve(submissionLogin.user);
    submissionLogin = null;
  } });
  bindBackdropDismiss(mask, () => { if (!ui.dialog?.locked) closeDialog(); });
  mask.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!ui.dialog?.locked) ui.dialog?.onEscape ? ui.dialog.onEscape() : closeDialog();
      return;
    }
    trapFocus(event, mask);
  });
  return mask;
}

function showDialog({ name, size = '', labelledBy, html, mount, onEscape, historyMode }) {
  const root = dialogMask();
  const panel = root.firstElementChild;
  ui.dialog?.cleanup?.();
  panel.className = 'acct-modal-panel' + (size ? ' is-' + size : '');
  panel.setAttribute('aria-labelledby', labelledBy);
  panel.innerHTML = html;
  ui.dialog = { name, cleanup: null, onEscape, locked: false };
  for (const button of panel.querySelectorAll('[data-dialog-close]')) button.addEventListener('click', () => closeDialog());
  const cleanup = mount?.(panel);
  if (ui.dialog) ui.dialog.cleanup = typeof cleanup === 'function' ? cleanup : null;
  if (!root.classList.contains('show')) {
    root.classList.remove('is-stacked');
    openMask(root, document.activeElement, { historyMode: historyMode || 'push' });
  }
  requestAnimationFrame(() => {
    if (ui.dialog?.name !== name || !panel.isConnected) return;
    if (!panel.contains(document.activeElement) || document.activeElement?.classList.contains('acct-modal-close')) {
      panel.focus({ preventScroll: true });
    }
  });
  return panel;
}

function closeDialog() {
  if (mask && isMaskOpen(mask)) closeMask(mask);
}

function head(id, title, subtitle, closeLabel = '关闭') {
  return `<header class="acct-modal-head"><div><h2 id="${id}">${title}</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div>`
    + `<button class="acct-modal-close ui-press" type="button" aria-label="${closeLabel}" data-dialog-close>×</button></header>`;
}

function setLabel(button, text) {
  const label = button.querySelector('[data-label]');
  if (label) label.textContent = text;
  else button.textContent = text;
}

function busy(button, on, text) {
  if (!button) return;
  button.disabled = on;
  setButtonBusy(button, on);
  if (text) setLabel(button, text);
}

function showError(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

function openBackupPanel() {
  document.querySelector('[data-favorites-backup-open]')?.click();
}

function closeBackupPanel() {
  const panel = document.getElementById('favoritesBackupPanel');
  if (panel && !panel.hidden) document.getElementById('favoritesBackupClose')?.click();
}

function closeSettingsDrawer() {
  const drawer = document.getElementById('settings');
  if (drawer && !drawer.hidden) document.getElementById('settingsClose')?.click();
}

/* ---------- 6 位验证码分离输入格 ---------- */

function otpHtml(compact = false) {
  return `<div class="otp-grid${compact ? ' is-compact' : ''}" data-otp aria-label="6 位数字验证码">`
    + [0, 1, 2, 3, 4, 5].map(index => `<input class="otp-cell" type="text" inputmode="numeric" maxlength="6" aria-label="第 ${index + 1} 位" autocomplete="${index === 0 ? 'one-time-code' : 'off'}">`).join('')
    + '</div>';
}

export function bindOtp(grid, { onChange, onComplete } = {}) {
  const cells = [...grid.querySelectorAll('.otp-cell')];
  let suppressAutoSubmit = false;
  const code = () => cells.map(cell => cell.value).join('');
  const clearError = () => cells.forEach(cell => cell.classList.remove('is-error'));
  const update = () => {
    cells.forEach(cell => cell.classList.toggle('is-filled', Boolean(cell.value)));
    onChange?.(code());
  };
  const fill = (digits, from = 0) => {
    clearError();
    if (digits.length >= cells.length) suppressAutoSubmit = false;
    digits.split('').forEach((digit, offset) => { if (cells[from + offset]) cells[from + offset].value = digit; });
    update();
    cells[Math.min(cells.length - 1, from + digits.length)]?.focus();
    if (code().length === cells.length && !suppressAutoSubmit) onComplete?.(code());
  };
  cells.forEach((cell, index) => {
    cell.addEventListener('focus', () => cell.select());
    cell.addEventListener('input', () => {
      clearError();
      const digits = cell.value.replace(/\D/g, '');
      // 整串粘贴、输入法或系统自动填入时一次进来多位：从第一格起铺满
      if (digits.length > 1) { fill(digits.slice(0, cells.length), digits.length >= cells.length ? 0 : index); return; }
      cell.value = digits;
      update();
      if (digits && index < cells.length - 1) cells[index + 1].focus();
      if (code().length === cells.length && (!suppressAutoSubmit || index === cells.length - 1)) {
        suppressAutoSubmit = false;
        onComplete?.(code());
      }
    });
    cell.addEventListener('keydown', event => {
      if (event.key === 'Backspace' && !cell.value && index > 0) {
        event.preventDefault();
        clearError();
        cells[index - 1].value = '';
        cells[index - 1].focus();
        update();
      } else if (event.key === 'ArrowLeft' && index > 0) cells[index - 1].focus();
      else if (event.key === 'ArrowRight' && index < cells.length - 1) cells[index + 1].focus();
      else if (event.key === 'Enter' && code().length === cells.length) {
        event.preventDefault();
        suppressAutoSubmit = false;
        onComplete?.(code());
      }
    });
    cell.addEventListener('paste', event => {
      event.preventDefault();
      const text = (event.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, cells.length);
      if (text) fill(text, text.length >= cells.length ? 0 : index);
    });
  });
  return {
    code,
    clear() { suppressAutoSubmit = false; clearError(); cells.forEach(cell => { cell.value = ''; }); update(); cells[0]?.focus(); },
    focus() { cells[0]?.focus(); },
    shake() { shakeInvalid(grid); },
    markError() {
      suppressAutoSubmit = true;
      cells.forEach(cell => cell.classList.add('is-error'));
      shakeInvalid(grid);
      cells[0]?.focus();
      cells[0]?.select();
    },
    disable(on) { cells.forEach(cell => { cell.disabled = on; }); },
  };
}

// 「N 秒后重发」倒计时；返回停止函数。
function countdown(button, seconds, onReady) {
  let left = Math.max(1, Math.ceil(seconds));
  let timer = null;
  const stop = () => clearInterval(timer);
  const tick = () => {
    if (!button.isConnected) { stop(); return; }
    if (left <= 0) {
      stop();
      button.disabled = false;
      button.textContent = '重新发送';
      onReady?.();
      return;
    }
    button.disabled = true;
    button.textContent = `${left} 秒后重发`;
    left -= 1;
  };
  tick();
  timer = setInterval(tick, 1000);
  return stop;
}

/* ---------- 1. 两步登录 ---------- */

export function openLogin({ email = '', historyMode } = {}) {
  closePopover();
  renderLoginEmail(email, historyMode);
}

function openSubmissionLogin() {
  if (submissionLogin) return submissionLogin.promise;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  submissionLogin = { promise, resolve, user: null };
  openLogin();
  return promise;
}

function renderLoginEmail(prefill = '', historyMode) {
  showDialog({
    name: 'login', size: 'narrow', labelledBy: 'accountLoginTitle', historyMode,
    html: head('accountLoginTitle', '登录账号', '跨设备同步收藏与收藏夹，管理共创投稿。') + `
      <div class="acct-modal-body">
        <form data-login-form novalidate>
          <label class="acct-field-label" for="accountEmailInput">邮箱地址</label>
          <input id="accountEmailInput" class="panel-input" type="email" autocomplete="email" inputmode="email" placeholder="name@example.com" value="${esc(prefill)}">
          <p class="inline-error" role="alert" data-error hidden></p>
          <p class="inline-hint">首次验证会自动建号，不设密码。站方不保存明文邮箱，界面仅显示打码地址。<button class="text-link" type="button" data-privacy>隐私说明</button></p>
          <div class="acct-actions-top">
            <button class="panel-action is-primary acct-full" type="submit" data-send><span data-label>发送 6 位验证码</span></button>
          </div>
        </form>
      </div>`,
    mount(panel) {
      const form = panel.querySelector('[data-login-form]');
      const input = panel.querySelector('#accountEmailInput');
      const error = panel.querySelector('[data-error]');
      const send = panel.querySelector('[data-send]');
      requestAnimationFrame(() => { input.focus(); input.select(); });
      panel.querySelector('[data-privacy]').addEventListener('click', () => openPrivacy({ back: () => renderLoginEmail(input.value) }));
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const email = normalizeEmail(input.value);
        if (!email) {
          showError(error, '邮箱格式不对，检查后重填');
          shakeInvalid(input);
          input.focus();
          return;
        }
        showError(error, '');
        busy(send, true, '正在发送验证码…');
        const loginDialog = ui.dialog;
        try {
          const sent = await requestCode(email, 'login');
          if (ui.dialog !== loginDialog) return;
          renderLoginCode(email, sent.resendAfter);
        } catch (failure) {
          if (ui.dialog !== loginDialog) return;
          if (failure.code === 'RESEND_WAIT') { renderLoginCode(email, failure.retryAfter || 60); return; }
          if (!send.isConnected) return;
          busy(send, false, '发送 6 位验证码');
          showError(error, failure.message);
          shakeInvalid(input);
        }
      });
    },
  });
}

function renderLoginCode(email, resendAfter = 60) {
  showDialog({
    name: 'login', size: 'narrow', labelledBy: 'accountCodeTitle',
    html: head('accountCodeTitle', '输入 6 位验证码', `已发往 <b>${esc(email)}</b> · <button class="text-link" type="button" data-change>换个邮箱</button>`) + `
      <div class="acct-modal-body">
        ${otpHtml()}
        <p class="inline-error" role="alert" data-error hidden></p>
        <div class="acct-row">
          <span class="inline-hint">验证码在邮件标题里，10 分钟内有效。</span>
          <button class="text-link" type="button" data-resend disabled>60 秒后重发</button>
        </div>
        <div class="acct-actions-mid">
          <button class="panel-action is-primary acct-full" type="button" data-verify disabled><span data-label>验证并登录</span></button>
        </div>
      </div>`,
    mount(panel) {
      const error = panel.querySelector('[data-error]');
      const verify = panel.querySelector('[data-verify]');
      const resend = panel.querySelector('[data-resend]');
      let working = false;
      const submit = async () => {
        const code = otp.code();
        if (working || code.length < 6) return;
        working = true;
        showError(error, '');
        busy(verify, true, '验证中…');
        otp.disable(true);
        const loginDialog = ui.dialog;
        try {
          const result = await signIn(email, code);
          await afterLogin(result, ui.dialog === loginDialog);
        } catch (failure) {
          working = false;
          if (!verify.isConnected) return;
          otp.disable(false);
          busy(verify, false, '验证并登录');
          verify.disabled = true;
          showError(error, failure.message);
          otp.markError();
        }
      };
      const otp = bindOtp(panel.querySelector('[data-otp]'), {
        onChange: code => { if (!working) verify.disabled = code.length < 6; },
        onComplete: submit,
      });
      verify.addEventListener('click', submit);
      panel.querySelector('[data-change]').addEventListener('click', () => renderLoginEmail(email));
      let stop = countdown(resend, resendAfter);
      resend.addEventListener('click', async () => {
        resend.disabled = true;
        try {
          const sent = await requestCode(email, 'login');
          toast('已发送新验证码，旧码已作废');
          showError(error, '');
          otp.clear();
          stop();
          stop = countdown(resend, sent.resendAfter);
        } catch (failure) {
          showError(error, failure.message);
          stop();
          stop = countdown(resend, failure.retryAfter || 1);
        }
      });
      requestAnimationFrame(() => otp.focus());
      return () => stop();
    },
  });
}

async function afterLogin({ user }, interactive) {
  ui.user = user;
  ui.verified = true;
  ui.lastEmail = user.emailMasked;
  ui.lastUid = user.uid ?? null;
  ui.expired = false;
  setAvailable(true);
  renderAll();
  toast(`已登录 ${user.emailMasked}`);
  if (submissionLogin && interactive) {
    submissionLogin.user = user;
    closeDialog();
    interactive = false;
  }
  await connectSync({ interactive });
}

/* 接上收藏同步。已合并过就直接开同步；本机或云端有一边是空的，直接合并不打扰；两边都有才弹合并预览。 */
async function connectSync({ interactive }) {
  if (!ui.user) return;
  const userId = ui.user.id;
  if (sync.isLinked(userId)) {
    if (interactive) closeDialog();
    await sync.start({ userId });
    return;
  }
  await sync.start({ userId });
  let preview;
  try {
    preview = await sync.previewLink({ userId });
  } catch (failure) {
    if (interactive) { closeDialog(); toast(failure.message, '!'); }
    return;
  }
  if (!preview.local || !preview.cloud) {
    if (interactive) closeDialog();
    await sync.link({ userId, mode: 'merge' });
    if (sync.status().state === 'error') return;
    if (preview.cloud && !preview.local) toast(`已从云端同步 ${preview.cloud} 条收藏`);
    else if (preview.local && !preview.cloud) toast(`已将本机 ${preview.local} 条收藏同步到云端`);
    return;
  }
  if (interactive) openMerge(preview);
}

/* ---------- 2. 首次合并预览 ---------- */

function openMerge(preview, historyMode) {
  const userId = ui.user?.id;
  if (!userId) return;
  showDialog({
    name: 'merge', labelledBy: 'accountMergeTitle', historyMode,
    html: head('accountMergeTitle', '合并本机与云端收藏', `账号 <b>${esc(emailMasked())}</b> 的云端与当前浏览器都有收藏，选择同步方式。`, '稍后处理') + `
      <div class="acct-modal-body">
        <dl class="merge-stats">
          <div class="merge-stat"><dt>当前浏览器</dt><dd>${preview.local} 条</dd><small>${preview.localFolders} 个收藏夹</small></div>
          <div class="merge-stat"><dt>云端账号</dt><dd>${preview.cloud} 条</dd><small>${preview.cloudFolders} 个收藏夹</small></div>
          <div class="merge-stat is-result"><dt>合并后预计</dt><dd>${preview.merged} 条</dd><small>${preview.mergedFolders} 个夹 · 重合 ${preview.overlap} 条</small></div>
        </dl>
        <div class="radio-cards" role="radiogroup" aria-label="同步方式">
          <label class="radio-card">
            <input type="radio" name="accountMergeMode" value="merge" checked>
            <div><b>合并两端收藏（推荐）</b><small>保留本机与云端全部条目，同名收藏夹自动合并，同一词条的备注冲突时双份保留。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountMergeMode" value="cloud">
            <div><b>用云端覆盖本机</b><small>放弃当前浏览器里未同步的 ${preview.localOnly} 条收藏，适合在他人或公用电脑登录。</small></div>
          </label>
        </div>
        <div class="guard-box" data-replace-warn hidden>
          <b>确认放弃本机独有的 ${preview.localOnly} 条收藏？</b>
          <span>覆盖后本机未上传的条目会被云端列表替换。建议先导出本机 JSON 留底。</span>
        </div>
        <div data-progress hidden>
          <div class="progress-head"><span>正在分批同步收藏…</span><span data-pct>0%</span></div>
          <div class="progress-track"><div class="progress-fill" data-fill style="width:0%"></div></div>
        </div>
        <p class="inline-error" role="alert" data-error hidden></p>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-ghost" type="button" data-export>先导出本机 JSON</button>
        <button class="panel-action is-primary" type="button" data-confirm><span data-label>合并并开启同步</span></button>
      </footer>`,
    mount(panel) {
      const warn = panel.querySelector('[data-replace-warn]');
      const confirm = panel.querySelector('[data-confirm]');
      const exportButton = panel.querySelector('[data-export]');
      const progress = panel.querySelector('[data-progress]');
      const fill = panel.querySelector('[data-fill]');
      const pct = panel.querySelector('[data-pct]');
      const error = panel.querySelector('[data-error]');
      const mode = () => panel.querySelector('input[name="accountMergeMode"]:checked').value;
      for (const radio of panel.querySelectorAll('input[name="accountMergeMode"]')) {
        radio.addEventListener('change', () => {
          const replace = mode() === 'cloud';
          warn.hidden = !replace;
          confirm.className = replace ? 'panel-action is-danger' : 'panel-action is-primary';
          setLabel(confirm, replace ? '确认用云端覆盖' : '合并并开启同步');
        });
      }
      exportButton.addEventListener('click', () => { mask.classList.add('is-stacked'); openBackupPanel(); });
      let off = null;
      confirm.addEventListener('click', async () => {
        const chosen = mode();
        showError(error, '');
        confirm.disabled = true;
        exportButton.disabled = true;
        progress.hidden = false;
        ui.dialog.locked = true;
        off = sync.subscribe(next => {
          if (!next.progress?.total) return;
          const value = Math.round(next.progress.done / next.progress.total * 100);
          fill.style.width = `${value}%`;
          pct.textContent = `${value}%`;
        });
        await sync.link({ userId, mode: chosen });
        off?.();
        off = null;
        if (ui.dialog) ui.dialog.locked = false;
        const after = sync.status();
        if (after.state === 'error' || after.state === 'signed-out') {
          if (!confirm.isConnected) return;
          progress.hidden = true;
          confirm.disabled = false;
          exportButton.disabled = false;
          showError(error, after.error?.message || '同步没完成，重试一次');
          return;
        }
        fill.style.width = '100%';
        pct.textContent = '100%';
        closeDialog();
        toast(chosen === 'cloud' ? '已用云端收藏覆盖本机' : '已完成合并并开启云端同步');
      });
      return () => off?.();
    },
  });
}

/* ---------- 3/4/5. 我的账号（概览与同步 / 云端历史 / 安全与注销） ---------- */

const TABS = ['overview', 'history', 'security'];

function mountAccountTab(panel, name) {
  const index = Math.max(0, TABS.indexOf(name));
  const target = TABS[index];
  const tabs = panel.querySelector('.seg-tabs');
  if (tabs) tabs.style.setProperty('--seg-index', String(index));
  for (const button of panel.querySelectorAll('[data-tab]')) {
    const selected = button.dataset.tab === target;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  const body = panel.querySelector('[data-tab-body]');
  body.setAttribute('aria-labelledby', `accountTab-${target}`);
  ui.dialog?.cleanup?.();
  if (ui.dialog) ui.dialog.name = 'account:' + target;
  const cleanup = target === 'overview' ? mountOverview(body)
    : target === 'history' ? mountHistory(body)
      : mountSecurity(body);
  if (ui.dialog) ui.dialog.cleanup = typeof cleanup === 'function' ? cleanup : null;
}

export function openAccount(tab = 'overview', historyMode) {
  closePopover();
  if (!ui.user) { openLogin({ historyMode }); return; }
  const index = Math.max(0, TABS.indexOf(tab));
  const target = TABS[index];
  if (mask && isMaskOpen(mask) && ui.dialog?.name?.startsWith('account:')) {
    const panel = mask.firstElementChild;
    const sub = panel.querySelector('.acct-modal-head p');
    const created = ui.user.createdAt ? new Date(ui.user.createdAt) : null;
    const createdLabel = created ? ` · 建号于 ${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}` : '';
    if (sub) sub.innerHTML = `<b>${esc(emailMasked())}</b>${uidLabel() ? ' · ' + uidLabel() : ''}${createdLabel}`;
    mountAccountTab(panel, target);
    return;
  }
  const created = ui.user.createdAt ? new Date(ui.user.createdAt) : null;
  const createdLabel = created ? ` · 建号于 ${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}` : '';
  const labels = ['概览与同步', '云端历史', '安全与注销'];
  showDialog({
    name: 'account:' + target, size: 'wide', labelledBy: 'accountModalTitle', historyMode,
    html: head('accountModalTitle', '我的账号', `<b>${esc(emailMasked())}</b>${uidLabel() ? ' · ' + uidLabel() : ''}${createdLabel}`) + `
      <div class="acct-modal-body">
        <div class="seg-tabs" role="tablist" aria-label="我的账号" style="--seg-count:3;--seg-index:${index};margin-bottom:14px">
          ${TABS.map((name, i) => `<button id="accountTab-${name}" type="button" role="tab" aria-selected="${i === index}" aria-controls="accountTabPanel" tabindex="${i === index ? 0 : -1}" data-tab="${name}">${labels[i]}</button>`).join('')}
        </div>
        <div id="accountTabPanel" role="tabpanel" aria-labelledby="accountTab-${target}" data-tab-body></div>
      </div>`,
    mount(panel) {
      const tabButtons = [...panel.querySelectorAll('[data-tab]')];
      const activate = (name, focus = false) => {
        if (ui.dialog?.name !== 'account:' + name) mountAccountTab(panel, name);
        if (focus) panel.querySelector(`[data-tab="${name}"]`)?.focus({ preventScroll: true });
      };
      for (const button of tabButtons) {
        button.addEventListener('click', () => activate(button.dataset.tab));
      }
      panel.querySelector('.seg-tabs')?.addEventListener('keydown', event => {
        const current = tabButtons.indexOf(document.activeElement);
        if (current < 0) return;
        let next = -1;
        if (event.key === 'ArrowRight') next = (current + 1) % tabButtons.length;
        else if (event.key === 'ArrowLeft') next = (current - 1 + tabButtons.length) % tabButtons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabButtons.length - 1;
        if (next < 0) return;
        event.preventDefault();
        activate(tabButtons[next].dataset.tab, true);
      });
      const body = panel.querySelector('[data-tab-body]');
      if (target === 'overview') return mountOverview(body);
      if (target === 'history') return mountHistory(body);
      return mountSecurity(body);
    },
  });
}

function overviewHtml() {
  const state = currentState();
  const meta = currentMeta();
  const counts = libraryCounts();
  const action = state === 'expired'
    ? '<button class="panel-action is-primary is-sm" type="button" data-relogin>重新登录</button>'
    : state === 'unlinked'
      ? '<button class="panel-action is-primary is-sm" type="button" data-merge>选择同步方式</button>'
      : '<button class="panel-action is-primary is-sm" type="button" data-sync><span data-label>立即同步</span></button>';
  return `
    <section class="sec-card is-accent">
      <div class="sec-head">
        <div>
          <h3 class="has-led"><i class="ap-sync-led ${meta.led}"></i>${esc(meta.title)}</h3>
          <p>${esc(meta.sub)} · 共 ${counts.items} 条收藏、${counts.folders} 个收藏夹。</p>
        </div>
        ${action}
      </div>
      ${state === 'error' ? `
        <div class="guard-box">
          <b>同步中断说明</b>
          <span>未上传的操作仍保存在当前浏览器。可以重试同步，或先导出本地 JSON 备份。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-backup>导出 JSON</button></div>
        </div>` : ''}
    </section>
    <section class="sec-card">
      <div class="sec-head"><div><h3>同步范围</h3><p>跨设备自动保持一致的内容与各设备独立保存的内容。</p></div></div>
      <div class="scope-grid">
        <div class="scope-box is-on"><strong>跨设备同步</strong>法典与共创收藏、收藏夹、归属关系、词条备注、账号下共创投稿。</div>
        <div class="scope-box is-off"><strong>仅保存在本机</strong>外观与皮肤、屏蔽词、Tag 中转站、浏览记录、成人向分级解锁状态。</div>
      </div>
    </section>
    <section class="sec-card">
      <div class="sec-head">
        <div><h3>投稿、离线备份与隐私</h3><p>管理账号下的共创投稿，或随时导出 JSON 与临时取件码。</p></div>
        <div class="sec-head-actions">
          <button class="panel-action is-sm" type="button" data-overview-submissions data-my-submissions-open>我的投稿</button>
          <button class="panel-action is-sm" type="button" data-backup>备份与取件码</button>
          <button class="panel-action is-sm" type="button" data-privacy>隐私说明</button>
        </div>
      </div>
    </section>`;
}

function mountOverview(body) {
  const render = () => {
    body.innerHTML = overviewHtml();
    body.querySelector('[data-relogin]')?.addEventListener('click', () => openLogin());
    body.querySelector('[data-merge]')?.addEventListener('click', () => connectSync({ interactive: true }));
    const syncButton = body.querySelector('[data-sync]');
    syncButton?.addEventListener('click', async () => {
      busy(syncButton, true);
      await sync.syncNow();
      render();
    });
    body.querySelector('[data-overview-submissions]')?.addEventListener('click', () => {
      if (mask && isMaskOpen(mask)) closeMask(mask, { historyMode: 'none' });
    });
    for (const button of body.querySelectorAll('[data-backup]')) button.addEventListener('click', () => { mask.classList.add('is-stacked'); openBackupPanel(); });
    body.querySelector('[data-privacy]')?.addEventListener('click', () => openPrivacy({ back: () => openAccount('overview') }));
  };
  render();
  // 同步状态变化时刷新这一页（不碰别的页签，免得清掉正在填的输入）。
  return sync.subscribe(() => { if (ui.dialog?.name === 'account:overview' && body.isConnected && !body.querySelector('[aria-busy="true"]')) render(); });
}

function mountHistory(body) {
  body.innerHTML = `
    <section class="sec-card">
      <div class="sec-head"><div><h3>近 7 天云端快照</h3><p>当天首次改动前自动留存一份，超过 7 天自动清理。恢复前会先展示变更预览。</p></div></div>
      <div class="snap-list" data-list><p class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在读取云端历史…</p></div>
    </section>`;
  const list = body.querySelector('[data-list]');
  let alive = true;
  sync.listSnapshots().then(snapshots => {
    if (!alive || !list.isConnected) return;
    if (!snapshots.length) {
      list.innerHTML = '<p class="snap-empty">还没有云端历史。每天第一次同步前会自动留存一份。</p>';
      return;
    }
    list.innerHTML = snapshots.map((snapshot, index) => `
      <div class="snap-row">
        <div class="snap-meta">
          <b>${esc(snapshot.day)} <span>· ${esc(snapshotLabel(snapshot))}</span></b>
          <small>${snapshot.items} 条收藏 · ${snapshot.folders} 个收藏夹${snapshot.bytes ? ' · ' + sizeLabel(snapshot.bytes) : ''}</small>
        </div>
        <button class="panel-action is-sm" type="button" data-restore="${index}">预览恢复</button>
      </div>`).join('');
    for (const button of list.querySelectorAll('[data-restore]')) {
      button.addEventListener('click', () => openSnapshot(snapshots[Number(button.dataset.restore)]));
    }
  }).catch(failure => {
    if (alive && list.isConnected) list.innerHTML = `<p class="inline-error">${esc(failure.message)}</p>`;
  });
  return () => { alive = false; };
}

function openSnapshot(snapshot) {
  showDialog({
    name: 'snapshot', labelledBy: 'accountSnapshotTitle',
    onEscape: () => openAccount('history'),
    html: `<header class="acct-modal-head"><div><h2 id="accountSnapshotTitle">恢复 ${esc(snapshot.day)} 快照</h2>`
      + `<p>${snapshot.items} 条收藏 · ${snapshot.folders} 个收藏夹 · 恢复结果会自动同步到全部设备。</p></div>`
      + '<button class="acct-modal-close ui-press" type="button" aria-label="返回" data-back>×</button></header>' + `
      <div class="acct-modal-body">
        <div data-snap-preview><p class="snap-empty snap-loading"><span class="ui-loader" aria-hidden="true"></span>正在对比当前收藏…</p></div>
        <div class="radio-cards" role="radiogroup" aria-label="恢复方式">
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="merge" checked>
            <div><b>合并到当前收藏</b><small>保留现有收藏，只补回这份快照里有、现在缺少的条目与夹子。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="replace">
            <div><b>恢复为当天状态（覆盖）</b><small>以 ${esc(snapshot.day)} 的快照替换当前收藏，并同步到其它设备。</small></div>
          </label>
        </div>
        <div class="guard-box" data-snap-warn hidden>
          <b>确认用 ${esc(snapshot.day)} 快照覆盖当前收藏？</b>
          <span data-snap-warn-copy>恢复结果会替换当前收藏夹、归属与备注，并同步到全部设备。建议先导出本机 JSON 留底。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-snap-export>先导出 JSON</button></div>
        </div>
        <p class="inline-error" role="alert" data-error hidden></p>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-sm" type="button" data-back>返回</button>
        <button class="panel-action is-primary is-sm" type="button" data-confirm><span data-label>合并恢复</span></button>
      </footer>`,
    mount(panel) {
      for (const button of panel.querySelectorAll('[data-back]')) button.addEventListener('click', () => openAccount('history'));
      const previewSlot = panel.querySelector('[data-snap-preview]');
      const warn = panel.querySelector('[data-snap-warn]');
      const warnCopy = panel.querySelector('[data-snap-warn-copy]');
      const confirm = panel.querySelector('[data-confirm]');
      const error = panel.querySelector('[data-error]');
      const mode = () => panel.querySelector('input[name="accountSnapMode"]:checked').value;
      let alive = true;
      let cachedBackup = null;
      let diff = null;

      const renderPreview = () => {
        if (!diff || !previewSlot.isConnected) return;
        const replace = mode() === 'replace';
        const resultTitle = replace ? '覆盖后' : '合并后预计';
        const resultCount = replace ? diff.snap : diff.merged;
        const resultSub = replace
          ? (diff.localOnly > 0 ? `移除较新 ${diff.localOnly} 条` : diff.toRestore > 0 ? `补回 ${diff.toRestore} 条` : '条目数不变')
          : (diff.toRestore > 0 ? `补回 ${diff.toRestore} 条` : diff.hasMergeChanges ? '仅合并夹子或备注' : '与当前一致');
        previewSlot.innerHTML = `
          <dl class="merge-stats">
            <div class="merge-stat"><dt>当前浏览器</dt><dd>${diff.local} 条</dd><small>${diff.localFolders} 个收藏夹</small></div>
            <div class="merge-stat"><dt>${esc(snapshot.day)}</dt><dd>${diff.snap} 条</dd><small>${diff.snapFolders} 个收藏夹</small></div>
            <div class="merge-stat is-result"><dt>${resultTitle}</dt><dd>${resultCount} 条</dd><small>${resultSub}</small></div>
          </dl>`;
      };

      const syncModeUi = () => {
        const replace = mode() === 'replace';
        warn.hidden = !replace;
        if (diff && warnCopy) {
          warnCopy.textContent = diff.localOnly > 0
            ? `当前浏览器较新的 ${diff.localOnly} 条收藏会被替换，并同步到全部设备。建议先导出本机 JSON 留底。`
            : '恢复结果会替换当前收藏夹、归属与备注，并同步到全部设备。建议先导出本机 JSON 留底。';
        }
        confirm.className = replace ? 'panel-action is-danger is-sm' : 'panel-action is-primary is-sm';
        setLabel(confirm, replace ? '确认覆盖恢复' : '合并恢复');
        renderPreview();
      };

      for (const radio of panel.querySelectorAll('input[name="accountSnapMode"]')) {
        radio.addEventListener('change', syncModeUi);
      }
      panel.querySelector('[data-snap-export]')?.addEventListener('click', () => {
        mask.classList.add('is-stacked');
        openBackupPanel();
      });

      sync.readSnapshot(snapshot.day).then(library => {
        if (!alive || !previewSlot.isConnected) return;
        const codexes = ui.getCodexes() || [];
        const backup = parseLibraryBackup(JSON.stringify(createLibraryBackup({ library, codexes })), codexes);
        const currentLibrary = librarySnapshot();
        const mergePlan = createLibraryRestorePlan({ backup, currentLibrary, mode: 'merge', codexes });
        const localKeys = new Set(currentLibrary.items.map(item => item.key));
        const snapItems = backup.library?.items || [];
        const snapKeys = new Set(snapItems.map(item => item.key));
        cachedBackup = backup;
        diff = {
          local: currentLibrary.items.length,
          localFolders: currentLibrary.folders.length,
          snap: snapKeys.size,
          snapFolders: (backup.library?.folders || []).length,
          merged: mergePlan.nextLibrary.items.length,
          toRestore: [...snapKeys].filter(key => !localKeys.has(key)).length,
          localOnly: [...localKeys].filter(key => !snapKeys.has(key)).length,
          hasMergeChanges: mergePlan.hasChanges,
        };
        syncModeUi();
      }).catch(() => {
        if (alive && previewSlot.isConnected) {
          previewSlot.innerHTML = '<p class="inline-hint">暂无法提前加载变更对比，确认恢复时将重新获取快照。</p>';
        }
      });

      confirm.addEventListener('click', async () => {
        const chosen = mode();
        busy(confirm, true);
        showError(error, '');
        try {
          const codexes = ui.getCodexes() || [];
          const backup = cachedBackup || parseLibraryBackup(
            JSON.stringify(createLibraryBackup({ library: await sync.readSnapshot(snapshot.day), codexes })),
            codexes,
          );
          await restoreLibraryFavorites({ backup, mode: chosen, codexes });
          closeDialog();
          toast(`已从 ${snapshot.day} 快照恢复`);
          sync.syncNow();
        } catch (failure) {
          if (!confirm.isConnected) return;
          busy(confirm, false);
          showError(error, failure.message || '恢复没完成，重试一次');
        }
      });
      return () => { alive = false; };
    },
  });
}

function mountSecurity(body) {
  const stops = [];
  body.innerHTML = `
    <section class="sec-card">
      <div class="sec-head">
        <div><h3>更换绑定邮箱</h3><p>当前为 ${esc(emailMasked())}。更换后原邮箱不再有效，收藏与投稿关联保持不变。</p></div>
        <button class="panel-action is-sm" type="button" data-toggle-email aria-expanded="false">更换邮箱</button>
      </div>
      <div class="sec-divider" data-email-box hidden>
        <label class="acct-field-label" for="accountNewEmail">新邮箱地址</label>
        <div class="acct-inline">
          <input id="accountNewEmail" class="panel-input" type="email" autocomplete="email" placeholder="new-name@example.com">
          <button class="panel-action is-primary is-sm" type="button" data-send-email><span data-label>发送验证码</span></button>
        </div>
        <div data-email-code hidden>
          ${otpHtml(true)}
          <div class="acct-row">
            <span class="inline-hint">验证码已发往新邮箱，10 分钟内有效。</span>
            <button class="text-link" type="button" data-email-resend disabled>60 秒后重发</button>
          </div>
          <div class="acct-actions-mid"><button class="panel-action is-primary is-sm" type="button" data-confirm-email disabled><span data-label>确认更换</span></button></div>
        </div>
        <p class="inline-error" role="alert" data-email-error hidden></p>
      </div>
    </section>

    <section class="sec-card">
      <div class="sec-head">
        <div><h3>退出登录</h3><p>退出当前设备后，本机收藏保留为本地收藏，不再同步。「退出所有设备」会立即使全部已登录终端失效。</p></div>
      </div>
      <div class="acct-wrap">
        <button class="panel-action is-sm" type="button" data-logout>退出当前设备</button>
        <button class="panel-action is-sm" type="button" data-logout-all>退出所有设备</button>
      </div>
      <div data-guard-slot></div>
    </section>

    <section class="sec-card is-danger">
      <div class="sec-head">
        <div><h3>注销账号</h3><p>永久删除云端账号、全部会话、云端收藏与 7 天历史，操作不可撤销。当前浏览器里已有的本地收藏不受影响。</p></div>
        <button class="panel-action is-danger is-sm" type="button" data-toggle-delete aria-expanded="false">申请注销</button>
      </div>
      <div class="sec-divider" data-delete-box hidden>
        <div data-withdraw-wrap>
          <label class="acct-withdraw"><input type="checkbox" data-withdraw-submissions><span>同时撤回账号下的全部共创投稿<span data-withdraw-count></span></span></label>
          <p class="inline-hint">不勾选时，已公开投稿继续留在共创广场，仅解除与账号的关联。<button class="text-link" type="button" data-retry-count hidden>重新查询篇数</button></p>
        </div>
        <label class="acct-field-label" for="accountDeleteEmail">确认当前登录邮箱</label>
        <div class="acct-inline">
          <input id="accountDeleteEmail" class="panel-input" type="email" autocomplete="email" placeholder="填写这个账号登录用的邮箱">
          <button class="panel-action is-sm" type="button" data-send-delete><span data-label>发送验证码</span></button>
        </div>
        <div data-delete-code hidden>
          ${otpHtml(true)}
          <div class="acct-row">
            <span class="inline-hint">验证码已发往这个账号的邮箱，10 分钟内有效。</span>
            <button class="text-link" type="button" data-delete-resend disabled>60 秒后重发</button>
          </div>
          <div class="acct-actions-mid"><button class="panel-action is-danger is-sm" type="button" data-confirm-delete disabled><span data-label>永久注销账号</span></button></div>
        </div>
        <p class="inline-error" role="alert" data-delete-error hidden></p>
      </div>
    </section>`;

  // 更换邮箱
  const emailBox = body.querySelector('[data-email-box]');
  const newEmail = body.querySelector('#accountNewEmail');
  const sendEmail = body.querySelector('[data-send-email]');
  const emailCode = body.querySelector('[data-email-code]');
  const emailError = body.querySelector('[data-email-error]');
  const confirmEmail = body.querySelector('[data-confirm-email]');
  const emailResend = body.querySelector('[data-email-resend]');
  let targetEmail = '';
  const emailOtp = bindOtp(emailCode.querySelector('[data-otp]'), {
    onChange: code => { confirmEmail.disabled = code.length < 6; },
    onComplete: () => confirmEmail.click(),
  });
  const toggleEmail = body.querySelector('[data-toggle-email]');
  toggleEmail.addEventListener('click', () => {
    emailBox.hidden = !emailBox.hidden;
    toggleEmail.setAttribute('aria-expanded', String(!emailBox.hidden));
    toggleEmail.textContent = emailBox.hidden ? '更换邮箱' : '收起';
    if (!emailBox.hidden) newEmail.focus();
  });
  const sendChangeCode = async () => {
    const email = normalizeEmail(newEmail.value);
    if (!email) { showError(emailError, '输入有效的新邮箱地址'); shakeInvalid(newEmail); return; }
    showError(emailError, '');
    busy(sendEmail, true);
    try {
      const sent = await requestCode(email, 'change-email');
      targetEmail = email;
      emailCode.hidden = false;
      emailOtp.clear();
      stops.push(countdown(emailResend, sent.resendAfter));
    } catch (failure) {
      showError(emailError, failure.message);
    } finally {
      busy(sendEmail, false);
    }
  };
  sendEmail.addEventListener('click', sendChangeCode);
  emailResend.addEventListener('click', sendChangeCode);
  confirmEmail.addEventListener('click', async () => {
    if (confirmEmail.disabled && confirmEmail.getAttribute('aria-busy') === 'true') return;
    busy(confirmEmail, true);
    showError(emailError, '');
    try {
      const user = await changeEmail(targetEmail, emailOtp.code());
      ui.user = { ...ui.user, ...user };
      renderAll();
      toast(`已将邮箱更换为 ${user.emailMasked}`);
      openAccount('security');
    } catch (failure) {
      busy(confirmEmail, false);
      confirmEmail.disabled = true;
      showError(emailError, failure.message);
      emailOtp.markError();
    }
  });

  // 退出
  const guardSlot = body.querySelector('[data-guard-slot]');
  body.querySelector('[data-logout]').addEventListener('click', () => requestLogout({ slot: guardSlot }));
  body.querySelector('[data-logout-all]').addEventListener('click', () => {
    guardSlot.innerHTML = `
      <div class="guard-box">
        <b>确认退出全部设备？</b>
        <span>其它手机和电脑上的登录态会立即失效，需要重新用邮箱验证码登录。</span>
        <div class="guard-actions">
          <button class="panel-action is-danger is-sm" type="button" data-confirm-all><span data-label>确认全部退出</span></button>
          <button class="panel-action is-sm" type="button" data-cancel>取消</button>
        </div>
      </div>`;
    const confirm = guardSlot.querySelector('[data-confirm-all]');
    confirm.addEventListener('click', async () => {
      busy(confirm, true);
      if (!await performLogout('已退出所有设备', { all: true })) busy(confirm, false);
    });
    guardSlot.querySelector('[data-cancel]').addEventListener('click', () => { guardSlot.innerHTML = ''; });
  });

  // 注销
  const toggleDelete = body.querySelector('[data-toggle-delete]');
  const deleteBox = body.querySelector('[data-delete-box]');
  const withdrawWrap = body.querySelector('[data-withdraw-wrap]');
  const deleteEmail = body.querySelector('#accountDeleteEmail');
  const sendDelete = body.querySelector('[data-send-delete]');
  const deleteCode = body.querySelector('[data-delete-code]');
  const deleteError = body.querySelector('[data-delete-error]');
  const confirmDelete = body.querySelector('[data-confirm-delete]');
  const deleteResend = body.querySelector('[data-delete-resend]');
  const withdraw = body.querySelector('[data-withdraw-submissions]');
  const count = body.querySelector('[data-withdraw-count]');
  const retryCount = body.querySelector('[data-retry-count]');
  const accountId = ui.user.id;
  let countLoaded = false;
  const loadCount = async () => {
    countLoaded = true;
    withdrawWrap.hidden = false;
    retryCount.hidden = true;
    count.textContent = '（查询中…）';
    try {
      const rows = await listAccountSubmissions({ expectedUserId: accountId });
      const active = rows.filter(row => row.status !== 'withdrawn' && row.status !== 'deleted');
      if (active.length === 0) {
        withdraw.checked = false;
        withdrawWrap.hidden = true;
      } else {
        withdrawWrap.hidden = false;
        count.textContent = `（共 ${active.length} 篇）`;
      }
    } catch {
      withdrawWrap.hidden = false;
      count.textContent = '（篇数暂不可用）';
      retryCount.hidden = false;
    }
  };
  retryCount.addEventListener('click', loadCount);
  toggleDelete.addEventListener('click', () => {
    deleteBox.hidden = !deleteBox.hidden;
    toggleDelete.setAttribute('aria-expanded', String(!deleteBox.hidden));
    toggleDelete.textContent = deleteBox.hidden ? '申请注销' : '收起';
    if (!deleteBox.hidden) {
      if (!countLoaded) void loadCount();
      deleteEmail.focus();
    }
  });
  let deleteTarget = '';
  const deleteOtp = bindOtp(deleteCode.querySelector('[data-otp]'), {
    onChange: code => { confirmDelete.disabled = code.length < 6; },
  });
  const sendDeleteCode = async () => {
    const email = normalizeEmail(deleteEmail.value);
    if (!email) { showError(deleteError, '填写这个账号登录用的邮箱'); shakeInvalid(deleteEmail); return; }
    showError(deleteError, '');
    busy(sendDelete, true);
    try {
      const sent = await requestCode(email, 'delete');
      deleteTarget = email;
      deleteCode.hidden = false;
      deleteOtp.clear();
      stops.push(countdown(deleteResend, sent.resendAfter));
    } catch (failure) {
      showError(deleteError, failure.message);
      shakeInvalid(deleteEmail);
    } finally {
      busy(sendDelete, false);
    }
  };
  sendDelete.addEventListener('click', sendDeleteCode);
  deleteResend.addEventListener('click', sendDeleteCode);
  confirmDelete.addEventListener('click', async () => {
    busy(confirmDelete, true);
    showError(deleteError, '');
    const withdrawSubmissions = withdraw.checked;
    withdraw.disabled = true;
    try {
      await deleteAccount(deleteTarget, deleteOtp.code(), { withdrawSubmissions });
      await sync.unlink({ force: true });
      ui.user = null;
      ui.verified = false;
      ui.expired = false;
      closeDialog();
      renderAll();
      toast(withdrawSubmissions ? '已注销账号并撤回账号下全部投稿' : '已注销账号，已公开投稿保留在广场');
    } catch (failure) {
      withdraw.disabled = false;
      busy(confirmDelete, false);
      confirmDelete.disabled = true;
      showError(deleteError, failure.message);
      deleteOtp.markError();
    }
  });
  return () => stops.forEach(stop => stop());
}

/* ---------- 退出登录（带未同步守卫） ---------- */

function guardHtml(pending) {
  return `
    <div class="guard-box">
      <b>还有 ${pending} 项收藏改动未同步到云端</b>
      <span>直接退出时，这 ${pending} 项仍会留在当前浏览器，但不会上传到账号。</span>
      <div class="guard-actions">
        <button class="panel-action is-primary is-sm" type="button" data-sync-out><span data-label>先同步再退出</span></button>
        <button class="panel-action is-sm" type="button" data-just-out>直接退出</button>
      </div>
      <p class="inline-error" role="alert" data-guard-error hidden></p>
    </div>`;
}

function bindGuard(root) {
  const syncOut = root.querySelector('[data-sync-out]');
  const error = root.querySelector('[data-guard-error]');
  syncOut.addEventListener('click', async () => {
    busy(syncOut, true);
    await sync.syncNow();
    const left = await sync.pendingCount();
    if (left === 0 && sync.status().state !== 'error') {
      await performLogout('已同步并退出登录');
      return;
    }
    busy(syncOut, false);
    showError(error, sync.status().error?.message || `还有 ${left} 项没同步上去，过一会儿重试`);
  });
  root.querySelector('[data-just-out]').addEventListener('click', () => performLogout('已退出登录，未同步改动保留在本机'));
}

async function requestLogout({ slot } = {}) {
  closePopover();
  const pending = await sync.pendingCount();
  if (!pending) { await performLogout('已退出登录，本机收藏保持不变'); return; }
  if (slot?.isConnected) {
    slot.innerHTML = guardHtml(pending);
    bindGuard(slot);
    return;
  }
  showDialog({
    name: 'logout', size: 'narrow', labelledBy: 'accountLogoutTitle',
    html: head('accountLogoutTitle', '退出前确认', '') + `<div class="acct-modal-body" style="padding-top:6px" data-guard>${guardHtml(pending)}</div>`,
    mount(panel) { bindGuard(panel.querySelector('[data-guard]')); },
  });
}

async function performLogout(message, { all = false } = {}) {
  try {
    await signOut({ all });
  } catch (failure) {
    if (failure.code !== 'SIGNED_OUT') { toast(failure.message, '!'); return false; }
  }
  await sync.unlink({ force: true });
  ui.user = null;
  ui.verified = false;
  ui.expired = false;
  closePopover();
  closeDialog();
  renderAll();
  toast(message);
  return true;
}

/* ---------- 9. 隐私说明 ---------- */

function openPrivacy({ back } = {}) {
  const leave = () => (back ? back() : closeDialog());
  showDialog({
    name: 'privacy', labelledBy: 'accountPrivacyTitle', onEscape: leave,
    html: '<header class="acct-modal-head"><div><h2 id="accountPrivacyTitle">账号与隐私说明</h2><p>关于邮箱验证与云端收藏数据的存储范围。</p></div>'
      + '<button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave>×</button></header>' + `
      <div class="acct-modal-body">
        <section class="sec-card">
          <div class="sec-head"><h3>云端存了什么</h3></div>
          <ul class="privacy-list">
            <li>邮箱的不可逆加密摘要与打码显示（如 <code>ab***@qq.com</code>）。</li>
            <li>收藏条目键、收藏夹、归属关系、备注，以及最近 7 天每日一份压缩快照。</li>
            <li>你在共创广场提交或手动认领的投稿关联关系，以及登录会话摘要。</li>
          </ul>
        </section>
        <section class="sec-card">
          <div class="sec-head"><h3>不存什么</h3></div>
          <ul class="privacy-list">
            <li>不存明文邮箱、密码和原始 IP 地址。</li>
            <li>不同步浏览记录、搜索记录、屏蔽词、Tag 中转站与成人分级解锁状态。</li>
          </ul>
        </section>
        <section class="sec-card">
          <div class="sec-head"><h3>边界说明</h3></div>
          <ul class="privacy-list">
            <li>验证码由 Cloudflare 发信服务投递，发信服务日志会短暂记录收件地址。</li>
            <li>云端收藏未做端到端加密；如需完全离线保管，可不登录并改用本地 JSON 导出。</li>
            <li>因为不存明文邮箱，原邮箱丢失时站方无法核实身份，不提供人工找回。</li>
          </ul>
        </section>
      </div>
      <footer class="acct-modal-foot"><button class="panel-action is-primary is-sm" type="button" data-leave>知道了</button></footer>`,
    mount(panel) {
      for (const button of panel.querySelectorAll('[data-leave]')) button.addEventListener('click', leave);
    },
  });
}

/* ---------- 顶栏锚点与磨砂轻浮层 ---------- */

let anchor = null;
let popover = null;
let iconButton = null;
let loginPill = null;

function ensureAnchor() {
  if (anchor) return;
  const actions = document.querySelector('.topbar-actions');
  const moreWrap = actions?.querySelector('.more-wrap');
  if (!actions) return;
  anchor = document.createElement('div');
  anchor.className = 'account-anchor-wrap';
  anchor.hidden = true;
  anchor.innerHTML = `
    <button class="account-login-pill ui-press" type="button" data-login-pill>${ICONS.user}<span>登录</span></button>
    <button class="account-icon-btn ui-press" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="账号与同步" title="账号与同步" data-account-btn hidden>
      ${ICONS.user}<i class="sync-dot" aria-hidden="true"></i>
    </button>
    <div class="account-popover" role="dialog" aria-label="账号概览" hidden></div>`;
  actions.insertBefore(anchor, moreWrap || null);
  loginPill = anchor.querySelector('[data-login-pill]');
  iconButton = anchor.querySelector('[data-account-btn]');
  popover = anchor.querySelector('.account-popover');
  loginPill.addEventListener('click', () => openLogin());
  iconButton.addEventListener('click', event => {
    event.stopPropagation();
    if (popover.hidden) openPopover(); else closePopover({ focusButton: true });
  });
  bindOutsideDismiss([popover, iconButton], () => closePopover());
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !popover || popover.hidden) return;
    event.preventDefault();
    closePopover({ focusButton: true });
  });
  popover.addEventListener('click', event => {
    const target = event.target.closest('[data-pop]');
    if (!target) return;
    const action = target.dataset.pop;
    if (action === 'sync') { sync.syncNow(); return; }
    if (action === 'relogin') { closePopover(); openLogin(); return; }
    if (action === 'merge') { closePopover(); connectSync({ interactive: true }); return; }
    closePopover();
    if (action === 'account') openAccount('overview');
    else if (action === 'history') openAccount('history');
    else if (action === 'logout') requestLogout();
  });
  // 更多按钮上的异常小圆点
  const moreButton = document.getElementById('moreBtn');
  if (moreButton && !moreButton.querySelector('.more-alert-dot')) {
    const dot = document.createElement('i');
    dot.className = 'more-alert-dot';
    dot.setAttribute('aria-hidden', 'true');
    moreButton.append(dot);
  }
}

function openPopover() {
  renderPopover();
  popover.hidden = false;
  iconButton.setAttribute('aria-expanded', 'true');
  closeMoreMenu();
}

function closePopover({ focusButton = false } = {}) {
  if (!popover || popover.hidden) return;
  popover.hidden = true;
  iconButton.setAttribute('aria-expanded', 'false');
  if (focusButton) iconButton.focus({ preventScroll: true });
}

function syncButtonHtml(state) {
  if (state === 'expired') return '<button class="ap-sync-btn ui-press" type="button" data-pop="relogin">重新登录</button>';
  if (state === 'unlinked') return '<button class="ap-sync-btn ui-press" type="button" data-pop="merge">选择</button>';
  if (state === 'syncing') return '<button class="ap-sync-btn" type="button" data-pop="sync" disabled>同步中…</button>';
  return `<button class="ap-sync-btn ui-press" type="button" data-pop="sync">${state === 'error' ? '重试' : '立即同步'}</button>`;
}

function renderPopover() {
  if (!popover) return;
  const state = currentState();
  const meta = currentMeta();
  popover.innerHTML = `
    <div class="ap-head">
      <div class="ap-identity"><span class="ap-email">${esc(emailMasked())}</span><span class="ap-tag">${esc(uidLabel() || '邮箱账号')}</span></div>
      <div class="ap-sync-row">
        <div class="ap-sync-info">
          <i class="ap-sync-led ${meta.led}"></i>
          <div class="ap-sync-copy"><b>${esc(meta.title)}</b><small>${esc(meta.sub)}</small></div>
        </div>
        ${syncButtonHtml(state)}
      </div>
    </div>
    <div class="ap-list">
      <button class="ap-item ui-press" type="button" data-pop="account">${ICONS.user}<span>我的账号</span></button>
      <button class="ap-item ui-press" type="button" data-pop="history">${ICONS.history}<span>云端历史</span><em>近 7 天</em></button>
      <button class="ap-item ui-press" type="button" data-pop="submissions" data-my-submissions-open>${ICONS.submissions}<span>我的投稿</span><em data-claim-badge${pendingClaims ? '' : ' hidden'}>${pendingClaims} 篇待认领</em></button>
    </div>
    <div class="ap-foot">
      <button class="ap-item is-muted ui-press" type="button" data-pop="logout">${ICONS.logout}<span>退出登录</span></button>
    </div>`;
}

function renderAnchor() {
  if (!anchor) return;
  anchor.hidden = !ui.available;
  const signedIn = Boolean(ui.user) || ui.expired;
  loginPill.hidden = signedIn;
  iconButton.hidden = !signedIn;
  const state = currentState();
  const dot = iconButton.querySelector('.sync-dot');
  dot.className = 'sync-dot' + ({ syncing: ' is-syncing', pending: ' is-pending', unlinked: ' is-pending', error: ' is-error', expired: ' is-expired' }[state] || '');
  if (!signedIn) closePopover();
  else if (!popover.hidden) renderPopover();
  document.getElementById('moreBtn')?.classList.toggle('has-account-alert', ui.available && (state === 'error' || state === 'expired'));
}

/* ---------- 更多菜单顶部账号卡（≤900px） ---------- */

let moreGroup = null;
function ensureMoreGroup() {
  if (moreGroup) return;
  const menu = document.getElementById('moreMenu');
  if (!menu) return;
  moreGroup = document.createElement('div');
  moreGroup.className = 'more-group more-group-account';
  moreGroup.setAttribute('role', 'group');
  moreGroup.setAttribute('aria-label', '账号');
  moreGroup.hidden = true;
  menu.prepend(moreGroup);
  moreGroup.addEventListener('click', event => {
    const target = event.target.closest('[data-more]');
    if (!target) return;
    const action = target.dataset.more;
    const historyMode = MOBILE() ? 'replace' : 'push';
    closeMoreMenu();
    if (action === 'login' || action === 'relogin') openLogin({ historyMode });
    else if (action === 'account') openAccount('overview', historyMode);
    else if (action === 'merge') connectSync({ interactive: true });
    else if (action === 'sync') sync.syncNow();
    else if (action === 'logout') requestLogout();
  });
}

function renderMoreGroup() {
  if (!moreGroup) return;
  moreGroup.hidden = !ui.available;
  if (!ui.available) return;
  if (!ui.user && !ui.expired) {
    moreGroup.innerHTML = `
      <div class="more-account-card">
        <div class="more-account-card-top"><b class="is-plain">账号与云同步</b></div>
        <small>登录后同步收藏与收藏夹，跨设备管理投稿。</small>
        <div class="more-account-card-actions"><button class="panel-action is-primary is-sm" type="button" data-more="login">登录</button></div>
      </div>`;
    return;
  }
  const state = currentState();
  const meta = currentMeta();
  const syncControl = state === 'expired'
    ? '<button class="ap-sync-btn ui-press" type="button" data-more="relogin">重新登录</button>'
    : state === 'unlinked'
      ? '<button class="ap-sync-btn ui-press" type="button" data-more="merge">选择</button>'
      : state === 'syncing'
        ? '<button class="ap-sync-btn" type="button" data-more="sync" disabled>同步中…</button>'
        : `<button class="ap-sync-btn ui-press" type="button" data-more="sync">${state === 'error' ? '重试' : '同步'}</button>`;
  moreGroup.innerHTML = `
    <div class="more-account-card">
      <div class="more-account-card-top">
        <b>${esc(emailMasked())}</b>
        <span class="ap-tag">${esc(uidLabel() || '邮箱账号')}</span>
      </div>
      <div class="more-account-sync">
        <span class="more-account-card-state"><i class="ap-sync-led ${meta.led}"></i><span>${esc(meta.title)}</span></span>
        ${syncControl}
      </div>
      <div class="more-account-card-actions">
        <button class="panel-action is-sm" type="button" data-more="account">我的账号</button>
        <button class="panel-action is-sm" type="button" data-more="submissions" data-my-submissions-open>我的投稿<small data-claim-badge${pendingClaims ? '' : ' hidden'}>${pendingClaims} 篇待认领</small></button>
      </div>
      <button class="more-account-logout ui-press" type="button" data-more="logout">退出登录</button>
    </div>`;
}

/* ---------- 别的模块里的槽位 ---------- */

function pillAction(state) {
  if (state === 'guest' || state === 'expired') return () => openLogin();
  if (state === 'error') return () => sync.syncNow();
  if (state === 'unlinked') return () => connectSync({ interactive: true });
  return () => openAccount('overview');
}

function bindOnce(el, handler) {
  if (el.dataset.accountBound) return;
  el.dataset.accountBound = '1';
  el.addEventListener('click', event => { event.preventDefault(); handler(); });
}

function renderSlot(el) {
  const name = el.dataset.accountSlot;
  const show = ui.available;
  const state = currentState();
  if (name === 'sync-pill') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    el.className = `sync-pill ui-press ${meta.pillClass}`;
    const lead = meta.loader
      ? '<span class="ui-loader" aria-hidden="true"></span>'
      : state === 'guest'
        ? ICONS.user
        : '<i class="sp-dot" aria-hidden="true"></i>';
    el.innerHTML = `${lead}<span>${esc(meta.pillText)}</span>`;
    el.onclick = () => pillAction(currentState())();
  } else if (name === 'history-btn') {
    el.hidden = !(show && ui.user);
    bindOnce(el, () => openAccount('history'));
  } else if (name === 'empty-login') {
    el.hidden = !(show && !ui.user);
    bindOnce(el, () => openLogin());
  } else if (name === 'empty-note') {
    el.textContent = !show ? el.dataset.accountFallback || ''
      : ui.user ? '当前已开启云端同步，收藏后会在其它设备保持一致。'
        : '未登录时收藏保存在当前浏览器；登录账号可跨设备同步，也可用取件码或备份文件恢复。';
  } else if (name === 'backup-cloud') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    el.innerHTML = `
      <section class="sec-card is-accent">
        <div class="sec-head">
          <div>
            <h3>账号云端同步</h3>
            <p>${ui.user ? `${esc(emailMasked())} · ${esc(meta.title)}（${esc(meta.sub)}）` : '登录账号后，手机和电脑自动保持收藏一致，并保留近 7 天云端历史。'}</p>
          </div>
          ${ui.user
            ? '<button class="panel-action is-sm" type="button" data-backup-history>查看云端历史</button>'
            : '<button class="panel-action is-primary is-sm" type="button" data-backup-login>登录同步</button>'}
        </div>
      </section>`;
    el.querySelector('[data-backup-history]')?.addEventListener('click', () => { closeBackupPanel(); openAccount('history'); });
    el.querySelector('[data-backup-login]')?.addEventListener('click', () => { closeBackupPanel(); openLogin(); });
  } else if (name === 'settings-summary') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    const signedIn = Boolean(ui.user) || ui.expired;
    el.innerHTML = `
      <div class="sec-card is-accent account-settings-summary">
        <div class="sec-head">
          <div>
            <h3>${signedIn ? esc(emailMasked()) : '登录账号'}</h3>
            <p>${signedIn ? `${uidLabel() ? esc(uidLabel()) + ' · ' : ''}${esc(meta.title)} · ${esc(meta.sub)}` : '跨设备同步收藏与管理共创投稿'}</p>
          </div>
          <button class="panel-action is-sm${signedIn ? '' : ' is-primary'}" type="button" data-settings-account>${signedIn ? '管理' : '登录'}</button>
        </div>
      </div>`;
    el.querySelector('[data-settings-account]').addEventListener('click', () => {
      closeSettingsDrawer();
      if (state === 'expired' || !ui.user) openLogin(); else openAccount('overview');
    });
  } else if (name === 'settings-note') {
    el.hidden = !show;
  }
}

function renderAll() {
  renderQueued = false;
  const confirmed = ui.available && ui.verified && !ui.expired ? ui.user : null;
  if (submissionAccountState().user?.id !== confirmed?.id) pendingClaims = 0;
  updateSubmissionAccount(ui.available, confirmed, openSubmissionLogin);
  const focused = document.activeElement;
  const menuAction = focused?.dataset.more;
  const popAction = focused?.dataset.pop;
  renderAnchor();
  renderMoreGroup();
  if (menuAction) moreGroup?.querySelector(`[data-more="${CSS.escape(menuAction)}"]`)?.focus({ preventScroll: true });
  if (popAction && !popover?.hidden) popover?.querySelector(`[data-pop="${CSS.escape(popAction)}"]`)?.focus({ preventScroll: true });
  refreshAccountSlots();
}

async function refreshClaimCount() {
  const revision = ++claimRevision;
  const user = submissionAccountState().user;
  let count = 0;
  if (user && pendingClaimRecords([]).length) {
    try {
      const rows = await listAccountSubmissions({ expectedUserId: user.id });
      count = pendingClaimRecords(rows).length;
    } catch { /* 查询失败时隐藏未确认的篇数；「我的投稿」可重新查询。 */ }
  }
  if (revision !== claimRevision) return;
  pendingClaims = count;
  for (const badge of document.querySelectorAll('[data-claim-badge]')) {
    badge.hidden = !count;
    badge.textContent = `${count} 篇待认领`;
  }
}

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(renderAll);
}

/* ---------- 账号功能开没开、谁登录了 ---------- */

function setAvailable(value) {
  ui.available = value;
  try { sessionStorage.setItem(AVAILABLE_KEY, value ? '1' : '0'); } catch {}
  scheduleRender();
}

function idle() {
  return new Promise(resolve => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 4000 });
    else setTimeout(resolve, 1500);
  });
}

async function detect() {
  const hint = readAccountHint();
  if (hint) { ui.lastEmail = hint.emailMasked || ''; ui.lastUid = hint.uid ?? null; }
  let cached = null;
  try { cached = sessionStorage.getItem(AVAILABLE_KEY); } catch {}
  // 没登录过的访客：这个标签页查过就不再查；没查过等页面空闲再查一次（不查库）。
  if (!hint && cached === '0') { setAvailable(false); return; }
  if (!hint && cached === '1') { setAvailable(true); return; }
  if (!hint) await idle();
  try {
    const user = await currentUser();
    setAvailable(true);
    if (user) {
      ui.user = user;
      ui.verified = true;
      ui.expired = false;
      scheduleRender();
      await connectSync({ interactive: false });
    } else if (hint) {
      ui.expired = true;
      scheduleRender();
    }
  } catch (failure) {
    if (failure.code === 'ACCOUNT_CHANGED') return;
    if (failure.code === 'UNAVAILABLE') { setAvailable(false); return; }
    if (hint) {
      // 断网或服务出错：按本机标记先显示账号，同步引擎会报「等待联网」。
      ui.user = { id: hint.id, uid: hint.uid ?? null, emailMasked: hint.emailMasked, createdAt: 0 };
      ui.verified = false;
      setAvailable(true);
      sync.start({ userId: hint.id }).catch(() => {});
    }
  }
}

function onStorage(event) {
  if (event.key !== ACCOUNT_HINT_KEY) return;
  const hint = readAccountHint();
  if (ui.user && ui.user.id !== hint?.id) {
    sync.stop();
    ui.user = null;
    ui.verified = false;
    ui.expired = false;
    closePopover();
    closeDialog();
    renderAll();
  }
  if (hint && (!ui.verified || !ui.user || ui.user.emailMasked !== hint.emailMasked)) {
    currentUser().then(user => {
      if (!user || user.id !== hint.id || readAccountHint()?.id !== user.id) return;
      ui.user = user;
      ui.verified = true;
      ui.expired = false;
      setAvailable(true);
      connectSync({ interactive: false });
    }).catch(() => {});
  }
}

export async function setupAccountUi({ getCodexes } = {}) {
  if (ui.started || document.body.classList.contains('local-edition')) return;
  ui.started = true;
  if (typeof getCodexes === 'function') ui.getCodexes = getCodexes;
  ensureAnchor();
  ensureMoreGroup();
  setAccountSlotRenderer(renderSlot);
  sync.subscribe(next => {
    status = next;
    if (next.state === 'signed-out' && ui.user) ui.expired = true;
    scheduleRender();
  });
  window.addEventListener('storage', onStorage);
  document.addEventListener('account:changed', refreshClaimCount);
  document.addEventListener('community:receipts-changed', refreshClaimCount);
  window.addEventListener('online', () => {
    if (ui.user && !ui.verified) void detect();
    else scheduleRender();
  });
  window.addEventListener('offline', scheduleRender);
  // 「上次同步：N 分钟前」每分钟刷新一次
  setInterval(() => { if (ui.user) scheduleRender(); }, 60_000);
  await detect();
}

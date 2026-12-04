/* 账号与收藏云同步的界面。设计照搬 output/account-frontend-proto-20261130/proto.html（维护者 2026-11-30 指定），
   偏离原型的地方见 docs/decisions/账号系统.md「后续变更」。数据只经 account-client.js 与 favorites-sync.js。
   由 app.js 在初始化后动态加载；本地版（body.local-edition）不加载。 */
import { esc } from './utils.js';
import { toast } from './feedback.js';
import { bindBackdropDismiss, bindOutsideDismiss, closeMask, configureMask, isMaskOpen, openMask, topInteractionLayer, trapFocus } from './modal.js';
import { animateUi, setButtonBusy, shakeInvalid } from './ui-motion.js';
import { closeMoreMenu } from './ui.js';
import {
  ACCOUNT_HINT_KEY, AccountError, changeEmail, currentUser, deleteAccount, listAccountSubmissions, normalizeEmail, readAccountHint, requestCode, signIn, signOut, updateAccountProfile,
} from './account-client.js';
import {
  ACCOUNT_PROFILE_KEY, AVATAR_PRESETS, PROFILE_LIMITS, avatarEquals, avatarInitial, clampCropState, defaultDisplayName, displayIdentity, drawAvatarCropCanvas, effectiveDisplayName, exportCroppedAvatar, findAvatarPreset, loadAvatarImageFile, mergeUserProfile, validateAuthorUrl, validateDisplayName,
} from './account-profile.js';
import { favoritesSync } from './favorites-sync.js';
import { librarySnapshot } from './favorites-library-store.js';
import { createLibraryBackup, createLibraryRestorePlan, parseLibraryBackup } from './favorites-library-core.js';
import { restoreLibraryFavorites } from './favorites-backup-store.js';
import { refreshAccountSlots, setAccountSlotRenderer, submissionAccountState, updateSubmissionAccount } from './account-slots.js';
import { pendingClaimRecords } from '../community/owner-records.js';
import { lastSyncedLabel, sizeLabel, snapshotLabel, syncStatusMeta, viewState } from './account-ui-state.js';

function matrixTone(state) {
  if (state === 'unlinked' || state === 'partial') return 'pending';
  return ['synced', 'syncing', 'pending', 'error', 'expired', 'guest'].includes(state) ? state : 'synced';
}

function syncMatrixHtml(state) {
  const tone = matrixTone(state);
  return `<span class="sync-matrix-box is-${tone}" aria-hidden="true"><i class="sync-matrix is-${tone}"></i></span>`;
}

function microMatrixHtml(state) {
  const tone = matrixTone(state);
  return `<i class="sp-matrix is-${tone}" aria-hidden="true"></i>`;
}

function syncBadgeText(state) {
  switch (state) {
    case 'synced': return '云端一致';
    case 'syncing': return '传输中';
    case 'pending': return '待上传';
    case 'partial': return '部分同步';
    case 'unlinked': return '待合并';
    case 'error': return '已中断';
    case 'expired': return '已过期';
    default: return '仅本机';
  }
}

const AVAILABLE_KEY = 'fadian-account-available';
const MAIN_ACCOUNT_URL = 'https://novelai.quicktagcloud.com/';
const MOBILE = () => globalThis.matchMedia?.('(max-width:600px)').matches;
const ICONS = Object.freeze({
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  history: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>',
  submissions: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 10h8M8 14h5"/></svg>',
  logout: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  upload: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 20h16"/></svg>',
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
let connectRevision = 0;
let accountSessionRevision = 0;
let profileRefresh = null;

function currentState() { return viewState({ user: ui.user, expired: ui.expired, status }); }
function currentMeta() { return syncStatusMeta(currentState(), status, { online: globalThis.navigator?.onLine !== false }); }
function libraryCounts() {
  const library = librarySnapshot();
  return { items: library.items.length, folders: library.folders.length };
}
function emailMasked() { return ui.user?.emailMasked || ui.lastEmail || readAccountHint()?.emailMasked || ''; }
function captureAccountAction() {
  const id = ui.user?.id;
  const hint = readAccountHint()?.id;
  const revision = accountSessionRevision;
  if (!id || (hint && hint !== id)) return null;
  return {
    id,
    current(allowClearedHint = false) {
      const latest = readAccountHint()?.id;
      return accountSessionRevision === revision && ui.user?.id === id
        && (latest ? latest === id : allowClearedHint || !hint);
    },
  };
}
// 账号 UID：按注册先后编号，只显示给本人。
function uidLabel() {
  const uid = ui.user?.uid ?? ui.lastUid ?? readAccountHint()?.uid;
  return Number.isInteger(uid) ? `UID ${uid}` : '';
}

function activeProfile() {
  if (ui.user) return mergeUserProfile(ui.user);
  const hint = readAccountHint();
  if (hint) return profileFromHint(hint);
  return { id: '', uid: ui.lastUid ?? null, emailMasked: ui.lastEmail || '', displayName: '', avatar: null, authorUrl: '' };
}

function profileFromHint(hint) {
  const { id, uid, emailMasked, profileRevision } = hint;
  const serverProfile = profileRevision > 0
    ? { displayName: hint.displayName || '', avatar: hint.avatar ?? null, authorUrl: hint.authorUrl || '' }
    : {};
  return mergeUserProfile({ id, uid: uid ?? ui.lastUid ?? null, emailMasked: emailMasked || ui.lastEmail || '',
    profileRevision, ...serverProfile });
}

function avatarHtml(profile, { size = 'md', showDefaultIcon = true } = {}) {
  const avatar = profile?.avatar || null;
  const initial = avatarInitial(profile?.displayName, profile?.uid, profile?.emailMasked);
  if (avatar?.kind === 'image' && avatar.src) {
    return `<span class="acct-avatar is-image is-${size}" aria-hidden="true"><img src="${esc(avatar.src)}" alt=""></span>`;
  }
  if (avatar?.kind === 'preset') {
    const preset = findAvatarPreset(avatar.preset) || AVATAR_PRESETS[0];
    return `<span class="acct-avatar is-preset is-${size}" style="--av-bg:${preset.bg};--av-fg:${preset.fg}" aria-hidden="true">${esc(initial)}</span>`;
  }
  if (profile?.displayName) {
    return `<span class="acct-avatar is-monogram is-${size}" aria-hidden="true">${esc(initial)}</span>`;
  }
  if (!showDefaultIcon) return '';
  return `<span class="acct-avatar is-default is-${size}" aria-hidden="true">${ICONS.user}</span>`;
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
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  } else {
    revealContent(panel.querySelector('.acct-modal-body'));
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  }
  return panel;
}

function revealContent(element) {
  animateUi(element, [{ opacity: .45, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], { duration: 180 });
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
  // 输错后整串保留并标红。改其中一格时先不自动提交，改到最后一格、整串重新粘贴或按回车才提交。
  let holdAutoSubmit = false;
  const code = () => cells.map(cell => cell.value).join('');
  const clearError = () => cells.forEach(cell => cell.classList.remove('is-error'));
  const update = () => {
    cells.forEach(cell => cell.classList.toggle('is-filled', Boolean(cell.value)));
    onChange?.(code());
  };
  const fill = (digits, from = 0) => {
    clearError();
    if (digits.length >= cells.length) holdAutoSubmit = false;
    digits.split('').forEach((digit, offset) => { if (cells[from + offset]) cells[from + offset].value = digit; });
    update();
    cells[Math.min(cells.length - 1, from + digits.length)]?.focus();
    if (code().length === cells.length && !holdAutoSubmit) onComplete?.(code());
  };
  cells.forEach((cell, index) => {
    // 点进已填的格子时选中这一位，直接输入就替换
    cell.addEventListener('focus', () => cell.select());
    cell.addEventListener('input', () => {
      clearError();
      const digits = cell.value.replace(/\D/g, '');
      // 整串粘贴、输入法或系统自动填入时一次进来多位：从第一格起铺满
      if (digits.length > 1) { fill(digits.slice(0, cells.length), digits.length >= cells.length ? 0 : index); return; }
      cell.value = digits;
      update();
      if (digits && index < cells.length - 1) cells[index + 1].focus();
      if (code().length === cells.length && (!holdAutoSubmit || index === cells.length - 1)) {
        holdAutoSubmit = false;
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
        holdAutoSubmit = false;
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
    clear() { holdAutoSubmit = false; clearError(); cells.forEach(cell => { cell.value = ''; }); update(); cells[0]?.focus(); },
    focus() { cells[0]?.focus(); },
    shake() { shakeInvalid(grid); },
    // 验证码不对：保留已填的数字、整串标红，焦点回到第一格并选中
    markError() {
      holdAutoSubmit = true;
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

/* 人机验证：服务端第一次回「需要验证」时带回站点密钥，记在本标签页里，之后发登录码前先拿凭证。
   用「需要时才显示」：多数人看不到任何东西，可疑时登录框里出现勾选。 */
const HUMAN_KEY_STORAGE = 'fadian-human-check-key';
let humanSiteKey = (() => { try { return sessionStorage.getItem(HUMAN_KEY_STORAGE) || ''; } catch { return ''; } })();
let turnstileReady = null;

function loadTurnstile() {
  turnstileReady ||= new Promise((resolve, reject) => {
    if (globalThis.turnstile) { resolve(globalThis.turnstile); return; }
    const failed = () => { turnstileReady = null; reject(new AccountError('HUMAN_CHECK_LOAD', '人机验证没加载出来，检查网络后重试')); };
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => (globalThis.turnstile ? resolve(globalThis.turnstile) : failed());
    script.onerror = failed;
    document.head.append(script);
  });
  return turnstileReady;
}

async function humanToken(box) {
  const turnstile = await loadTurnstile();
  return new Promise((resolve, reject) => {
    box.replaceChildren();
    box.hidden = false;
    let widget = null;
    const done = () => { try { if (widget !== null) turnstile.remove(widget); } catch {} box.hidden = true; };
    widget = turnstile.render(box, {
      sitekey: humanSiteKey, action: 'account-code', appearance: 'interaction-only', language: 'zh-cn',
      callback: token => { done(); resolve(token); },
      'error-callback': () => { done(); reject(new AccountError('HUMAN_CHECK_FAILED', '人机验证没通过，重新验证一次')); },
      'expired-callback': () => turnstile.reset(widget),
    });
  });
}

// 发登录码：已知要验证就先拿凭证；服务端说要验证（或凭证没过）时记下站点密钥，重拿一次再发。
async function sendLoginCode(email, box) {
  const attempt = async () => requestCode(email, 'login', humanSiteKey ? { turnstileToken: await humanToken(box) } : {});
  try {
    return await attempt();
  } catch (failure) {
    if (!['HUMAN_CHECK_REQUIRED', 'HUMAN_CHECK_FAILED'].includes(failure.code) || !failure.siteKey) throw failure;
    humanSiteKey = failure.siteKey;
    try { sessionStorage.setItem(HUMAN_KEY_STORAGE, humanSiteKey); } catch {}
    return attempt();
  }
}

function renderLoginEmail(prefill = '', historyMode) {
  showDialog({
    name: 'login', size: 'narrow', labelledBy: 'accountLoginTitle', historyMode,
    html: head('accountLoginTitle', '登录账号', '跨设备同步收藏与管理共创投稿。') + `
      <div class="acct-modal-body">
        <form data-login-form novalidate>
          <label class="acct-field-label" for="accountEmailInput">邮箱地址</label>
          <input id="accountEmailInput" class="panel-input" type="email" autocomplete="email" inputmode="email" placeholder="name@example.com" value="${esc(prefill)}">
          <p class="inline-error" role="alert" data-error hidden></p>
          <p class="inline-hint">首次登录会自动注册。<button class="text-link" type="button" data-privacy>隐私说明</button></p>
          <div class="acct-human" data-human hidden></div>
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
      // 本标签页已知要人机验证时，趁用户填邮箱先把验证脚本加载好。
      if (humanSiteKey) loadTurnstile().catch(() => {});
      requestAnimationFrame(() => { input.focus(); input.select(); });
      panel.querySelector('[data-privacy]').addEventListener('click', () => openPrivacy({ back: () => renderLoginEmail(input.value) }));
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (send.disabled) return;
        const email = normalizeEmail(input.value);
        if (!email) {
          showError(error, '邮箱格式看起来不对，请检查后重填哦');
          shakeInvalid(input);
          input.focus();
          return;
        }
        showError(error, '');
        busy(send, true, '正在发送验证码…');
        const loginDialog = ui.dialog;
        try {
          const sent = await sendLoginCode(email, panel.querySelector('[data-human]'));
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
    html: head('accountCodeTitle', '请输入验证码', `已发往 <b>${esc(email)}</b> · <button class="text-link" type="button" data-change>换个邮箱</button>`) + `
      <div class="acct-modal-body">
        ${otpHtml()}
        <p class="inline-error" role="alert" data-error hidden></p>
        <div class="acct-row">
          <span class="inline-hint">验证码在邮件标题里，10 分钟内有效。</span>
          <button class="text-link" type="button" data-resend disabled>60 秒后重发</button>
        </div>
        <div class="acct-human" data-human hidden></div>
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
          const sent = await sendLoginCode(email, panel.querySelector('[data-human]'));
          toast('已发送新验证码');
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
  ++accountSessionRevision;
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
  const origin = ui.dialog;
  const originName = origin?.name;
  const layer = topInteractionLayer();
  const revision = ++connectRevision;
  const sameAccount = () => revision === connectRevision && ui.user?.id === userId && !ui.expired;
  const current = () => sameAccount()
    && (!interactive || (ui.dialog === origin && ui.dialog?.name === originName && topInteractionLayer() === layer));
  if (sync.isLinked(userId)) {
    if (interactive) closeDialog();
    await sync.start({ userId });
    return;
  }
  try {
    await sync.start({ userId });
    if (!current()) return;
    const preview = await sync.previewLink({ userId });
    if (!current()) return;
    if (!preview.local || !preview.cloud) {
      if (interactive) closeDialog();
      await sync.link({ userId, mode: 'merge' });
      if (!sameAccount() || sync.status().state === 'error') return;
      if (preview.cloud && !preview.local) toast(`已从云端同步 ${preview.cloud} 条收藏`);
      else if (preview.local && !preview.cloud) toast(`已将本机 ${preview.local} 条收藏同步到云端`);
      return;
    }
    if (interactive) openMerge(preview);
  } catch (failure) {
    if (interactive && current()) { closeDialog(); toast(failure.message, '!'); }
  }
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
            <div><b>合并两端收藏（推荐）</b><small>保留本机与云端全部条目，同名收藏夹自动合并。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountMergeMode" value="cloud">
            <div><b>用云端覆盖本机</b><small>放弃当前浏览器里未同步的 ${preview.localOnly} 条收藏。</small></div>
          </label>
        </div>
        <div class="guard-box" data-replace-warn hidden>
          <b>确认放弃本机独有的 ${preview.localOnly} 条收藏？</b>
          <span>覆盖后本机未上传的条目会被云端列表替换。建议先导出本机 JSON 备份。</span>
        </div>
        <div data-progress hidden>
          <div class="progress-head"><span>正在分批同步收藏…</span><span data-pct>0%</span></div>
          <div class="progress-track" role="progressbar" aria-label="同步进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-track><div class="progress-fill" data-fill style="width:0%"></div></div>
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
      const track = panel.querySelector('[data-track]');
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
        if (ui.user?.id !== userId) return;
        const dialog = ui.dialog;
        const chosen = mode();
        showError(error, '');
        confirm.disabled = true;
        exportButton.disabled = true;
        progress.hidden = false;
        dialog.locked = true;
        off = sync.subscribe(next => {
          if (!next.progress?.total) return;
          const value = Math.round(next.progress.done / next.progress.total * 100);
          fill.style.width = `${value}%`;
          pct.textContent = `${value}%`;
          track?.setAttribute('aria-valuenow', String(value));
        });
        let failure = null;
        try { await sync.link({ userId, mode: chosen }); }
        catch (error) { failure = error; }
        finally { off?.(); off = null; dialog.locked = false; }
        if (ui.dialog !== dialog || ui.user?.id !== userId) return;
        const after = sync.status();
        if (failure || after.state === 'error' || after.state === 'signed-out') {
          if (!confirm.isConnected) return;
          progress.hidden = true;
          confirm.disabled = false;
          exportButton.disabled = false;
          showError(error, failure?.message || after.error?.message || '同步没完成，重试一次');
          return;
        }
        fill.style.width = '100%';
        pct.textContent = '100%';
        track?.setAttribute('aria-valuenow', '100');
        closeDialog();
        toast(chosen === 'cloud' ? '已用云端收藏覆盖本机' : '已完成合并并开启云端同步');
      });
      return () => off?.();
    },
  });
}

/* ---------- 3/4/5. 我的账号（概览与同步 / 云端历史 / 安全与注销） ---------- */

const TABS = ['overview', 'history', 'security'];

export function openAccount(tab = 'overview', historyMode) {
  closePopover();
  if (!ui.user) { openLogin({ historyMode }); return; }
  const index = Math.max(0, TABS.indexOf(tab));
  const profile = activeProfile();
  const id = displayIdentity(profile, emailMasked());
  const created = ui.user.createdAt ? new Date(ui.user.createdAt) : null;
  const createdLabel = created ? `注册于 ${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}` : '';
  const metaParts = [id.secondary, createdLabel].filter(Boolean);
  const labels = ['概览与同步', '云端历史', '安全与注销'];
  showDialog({
    name: 'account:' + TABS[index], size: 'wide', labelledBy: 'accountModalTitle', historyMode,
    html: `<header class="acct-modal-head is-profile">
        <div class="acct-head-identity">
          <button class="acct-avatar-trigger ui-press" type="button" data-edit-profile title="修改头像与名称" aria-label="修改头像与名称">
            ${avatarHtml(profile, { size: 'lg' })}
            <span class="acct-avatar-edit-dot" aria-hidden="true">${ICONS.edit}</span>
          </button>
          <div class="acct-head-copy">
            <div class="acct-head-title-row">
              <h2 id="accountModalTitle"${id.hasCustomName || id.hasDefaultName ? '' : ' class="is-mono"'}>${esc(id.primary || '我的账号')}</h2>
              ${uidLabel() ? `<span class="ap-tag">${esc(uidLabel())}</span>` : ''}
            </div>
            ${metaParts.length ? `<p>${metaParts.map((part, i) => i === 0 && part.includes('@') ? `<b>${esc(part)}</b>` : esc(part)).join(' · ')}</p>` : ''}
          </div>
        </div>
        <div class="acct-head-controls">
          <button class="panel-action is-sm" type="button" data-edit-profile>编辑资料</button>
          <button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-dialog-close>×</button>
        </div>
      </header>` + `
      <div class="acct-modal-body">
        <div class="seg-tabs" role="tablist" aria-label="我的账号" style="--seg-count:3;--seg-index:${index};margin-bottom:14px">
          ${TABS.map((name, i) => `<button type="button" role="tab" id="account-tab-${name}" aria-controls="accountTabContent" aria-selected="${i === index}" tabindex="${i === index ? 0 : -1}" data-tab="${name}">${labels[i]}</button>`).join('')}
        </div>
        <div id="accountTabContent" role="tabpanel" data-tab-body></div>
      </div>`,
    mount(panel) {
      for (const button of panel.querySelectorAll('[data-edit-profile]')) {
        button.addEventListener('click', () => openProfile({ back: () => openAccount(TABS[index]) }));
      }
      const tabs = panel.querySelector('[role="tablist"]');
      const buttons = [...tabs.querySelectorAll('[data-tab]')];
      const content = panel.querySelector('[data-tab-body]');
      let cleanup;
      const select = (next, moveFocus) => {
        const button = buttons[next];
        if (moveFocus) button.focus({ preventScroll: true });
        if (content.getAttribute('aria-labelledby') === button.id) return;
        cleanup?.();
        tabs.style.setProperty('--seg-index', String(next));
        buttons.forEach((item, i) => {
          item.tabIndex = i === next ? 0 : -1;
          item.setAttribute('aria-selected', String(i === next));
        });
        ui.dialog.name = 'account:' + TABS[next];
        content.setAttribute('aria-labelledby', button.id);
        const body = document.createElement('div');
        content.replaceChildren(body);
        cleanup = [mountOverview, mountHistory, mountSecurity][next](body);
        if (moveFocus) revealContent(body);
      };
      buttons.forEach((button, i) => {
        button.addEventListener('click', () => select(i, true));
        button.addEventListener('keydown', event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (i + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          select(next, true);
        });
      });
      select(index, false);
      return () => cleanup?.();
    },
  });
}

function overviewHtml({ flashDone = false } = {}) {
  const state = currentState();
  const meta = currentMeta();
  const tone = matrixTone(state);
  const counts = libraryCounts();
  const action = state === 'expired'
    ? '<button class="panel-action is-primary is-sm" type="button" data-relogin>重新登录</button>'
    : state === 'unlinked'
      ? '<button class="panel-action is-primary is-sm" type="button" data-merge>选择同步方式</button>'
      : `<button class="panel-action is-primary is-sm" type="button" data-sync><span data-label>${flashDone ? '✓ 已更新' : state === 'error' ? '重试同步' : '立即同步'}</span></button>`;
  const thirdLabel = state === 'pending' && status.pending > 0 ? '待上传改动'
    : state === 'unlinked' ? '同步状态' : '上次同步';
  const thirdValue = state === 'pending' && status.pending > 0 ? `${status.pending}<small>项</small>`
    : state === 'unlinked' ? '待选择'
      : state === 'expired' ? '需重登'
        : esc(lastSyncedLabel(status.lastSyncedAt));
  const leadSub = state === 'synced' ? '各设备收藏与收藏夹保持一致' : meta.sub;
  return `
    <section class="acct-sync-console is-${tone}">
      <div class="acct-sync-console-main">
        <div class="acct-sync-console-lead">
          ${syncMatrixHtml(state)}
          <div class="acct-sync-console-text">
            <div class="acct-sync-console-title">
              <h3>${esc(meta.title)}</h3>
              <span class="acct-sync-badge">${esc(syncBadgeText(state))}</span>
            </div>
            <p>${esc(leadSub)}</p>
          </div>
        </div>
        ${action}
      </div>
      <dl class="acct-telemetry">
        <div class="acct-telemetry-cell"><dt>收藏条目</dt><dd>${counts.items}<small>条</small></dd></div>
        <div class="acct-telemetry-cell"><dt>收藏夹</dt><dd>${counts.folders}<small>个</small></dd></div>
        <div class="acct-telemetry-cell"><dt>${thirdLabel}</dt><dd>${thirdValue}</dd></div>
      </dl>
      ${state === 'error' ? `
        <div class="guard-box">
          <b>同步中断说明</b>
          <span>还没上传的收藏改动仍在当前浏览器里。可以重试同步，或先导出 JSON 备份。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-backup>导出 JSON</button></div>
        </div>` : ''}
    </section>
    <section class="acct-section">
      <div class="acct-section-head"><div><h3>同步范围</h3></div></div>
      <div class="scope-grid">
        <div class="scope-box is-on"><strong>账号云同步</strong>法典与共创收藏、账号下共创投稿。</div>
        <div class="scope-box is-off"><strong>仅本机</strong>设置、屏蔽词与浏览记录。</div>
      </div>
    </section>
    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>离线备份与隐私</h3></div>
        <div class="acct-section-actions">
          <button class="panel-action is-sm" type="button" data-backup>JSON 备份</button>
          <button class="panel-action is-sm" type="button" data-privacy>隐私说明</button>
        </div>
      </div>
    </section>`;
}

function mountOverview(body) {
  let flashTimer = null;
  const render = (options = {}) => {
    body.innerHTML = overviewHtml(options);
    body.querySelector('[data-relogin]')?.addEventListener('click', () => openLogin());
    body.querySelector('[data-merge]')?.addEventListener('click', () => connectSync({ interactive: true }));
    const syncButton = body.querySelector('[data-sync]');
    syncButton?.addEventListener('click', async () => {
      clearTimeout(flashTimer);
      busy(syncButton, true, '同步中…');
      await sync.syncNow();
      if (!body.isConnected || ui.dialog?.name !== 'account:overview') return;
      const done = currentState() === 'synced';
      render({ flashDone: done });
      if (done) {
        flashTimer = setTimeout(() => {
          if (body.isConnected && ui.dialog?.name === 'account:overview' && !body.querySelector('[aria-busy="true"]')) render();
        }, 1200);
      }
    });
    for (const button of body.querySelectorAll('[data-backup]')) button.addEventListener('click', () => { mask.classList.add('is-stacked'); openBackupPanel(); });
    body.querySelector('[data-privacy]')?.addEventListener('click', () => openPrivacy({ back: () => openAccount('overview') }));
  };
  render();
  // 同步状态变化时刷新这一页（不碰别的页签，免得清掉正在填的输入）。
  const unsub = sync.subscribe(() => { if (ui.dialog?.name === 'account:overview' && body.isConnected && !body.querySelector('[aria-busy="true"]')) render(); });
  return () => { clearTimeout(flashTimer); unsub(); };
}

function mountHistory(body) {
  body.innerHTML = `
    <section class="acct-section">
      <div class="acct-section-head"><div><h3>近 7 天云端快照</h3></div></div>
      <div class="snap-list" data-list><p class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在读取云端历史…</p></div>
    </section>`;
  const list = body.querySelector('[data-list]');
  const account = captureAccountAction();
  if (!account) return;
  let alive = true;
  sync.listSnapshots().then(snapshots => {
    if (!alive || !list.isConnected || !account.current()) return;
    if (!snapshots.length) {
      list.innerHTML = '<p class="snap-empty">还没有云端历史。</p>';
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
      button.addEventListener('click', () => openSnapshot(snapshots[Number(button.dataset.restore)], account));
    }
  }).catch(failure => {
    if (alive && list.isConnected && account.current()) list.innerHTML = `<p class="inline-error">${esc(failure.message)}</p>`;
  });
  return () => { alive = false; };
}

function openSnapshot(snapshot, account) {
  if (!account.current()) return;
  showDialog({
    name: 'snapshot', size: 'narrow', labelledBy: 'accountSnapshotTitle',
    onEscape: () => openAccount('history'),
    html: `<header class="acct-modal-head"><div><h2 id="accountSnapshotTitle">恢复 ${esc(snapshot.day)} 快照</h2>`
      + `<p>${snapshot.items} 条收藏 · ${snapshot.folders} 个收藏夹 · 恢复结果会自动同步到全部设备。</p></div>`
      + '<button class="acct-modal-close ui-press" type="button" aria-label="返回" data-back>×</button></header>' + `
      <div class="acct-modal-body">
        <div data-snap-preview><p class="snap-empty"><span class="ui-loader" aria-hidden="true"></span>正在对比当前收藏…</p></div>
        <div class="radio-cards" role="radiogroup" aria-label="恢复方式">
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="merge" checked>
            <div><b>合并到当前收藏</b><small>保留现有收藏，只补回这份快照里有、现在缺少的条目。</small></div>
          </label>
          <label class="radio-card">
            <input type="radio" name="accountSnapMode" value="replace">
            <div><b>恢复为当天状态（覆盖）</b><small>以 ${esc(snapshot.day)} 的快照替换当前收藏，并同步到云端。</small></div>
          </label>
        </div>
        <div class="guard-box" data-snap-warn hidden>
          <b data-snap-warn-title></b>
          <span>可以先导出 JSON 留底。</span>
          <div class="guard-actions"><button class="panel-action is-sm" type="button" data-snap-export>导出 JSON</button></div>
        </div>
        <p class="inline-error" role="alert" data-error hidden></p>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-sm" type="button" data-back>返回</button>
        <button class="panel-action is-primary is-sm" type="button" data-confirm><span data-label>确认恢复</span></button>
      </footer>`,
    mount(panel) {
      const dialog = ui.dialog;
      for (const button of panel.querySelectorAll('[data-back]')) button.addEventListener('click', () => openAccount('history'));
      const confirm = panel.querySelector('[data-confirm]');
      const error = panel.querySelector('[data-error]');
      const preview = panel.querySelector('[data-snap-preview]');
      const warn = panel.querySelector('[data-snap-warn]');
      const mode = () => panel.querySelector('input[name="accountSnapMode"]:checked').value;
      let alive = true;
      const stillCurrent = () => alive && ui.dialog === dialog && account.current();
      let loaded = null;
      let diff = null;
      const paintPreview = () => {
        const replace = mode() === 'replace';
        confirm.className = 'panel-action is-sm ' + (replace ? 'is-danger' : 'is-primary');
        setLabel(confirm, replace ? '覆盖恢复' : '确认恢复');
        warn.hidden = !(replace && diff?.dropped > 0);
        if (diff?.dropped) panel.querySelector('[data-snap-warn-title]').textContent = `覆盖后，当前多出的 ${diff.dropped} 条收藏会被删去`;
        if (!diff) return;
        const result = replace ? diff.snap : diff.merged;
        const change = replace
          ? [diff.dropped && `删去 ${diff.dropped} 条`, diff.restored && `补回 ${diff.restored} 条`].filter(Boolean).join(' · ') || '条目不变'
          : diff.restored ? `补回 ${diff.restored} 条` : '条目不变';
        preview.innerHTML = `
          <dl class="merge-stats snap-compare">
            <div class="merge-stat"><dt>当前</dt><dd>${diff.current} 条</dd><small>${diff.currentFolders} 个收藏夹</small></div>
            <div class="merge-stat"><dt>${esc(snapshot.day)} 快照</dt><dd>${diff.snap} 条</dd><small>${diff.snapFolders} 个收藏夹</small></div>
            <div class="merge-stat is-result"><dt>${replace ? '覆盖后' : '合并后'}</dt><dd>${result} 条</dd><small>${change}</small></div>
          </dl>`;
      };
      for (const radio of panel.querySelectorAll('input[name="accountSnapMode"]')) radio.addEventListener('change', paintPreview);
      panel.querySelector('[data-snap-export]').addEventListener('click', () => { mask.classList.add('is-stacked'); openBackupPanel(); });
      const codexes = ui.getCodexes() || [];
      sync.readSnapshot(snapshot.day).then(library => {
        if (!stillCurrent() || !preview.isConnected) return;
        const backup = parseLibraryBackup(JSON.stringify(createLibraryBackup({ library, codexes })), codexes);
        const current = librarySnapshot();
        const merged = createLibraryRestorePlan({ backup, currentLibrary: current, mode: 'merge', codexes }).nextLibrary;
        const currentKeys = new Set(current.items.map(item => item.key));
        const snapKeys = new Set((backup.library?.items || []).map(item => item.key));
        loaded = backup;
        diff = {
          current: currentKeys.size, currentFolders: current.folders.length,
          snap: snapKeys.size, snapFolders: (backup.library?.folders || []).length,
          merged: merged.items.length,
          restored: [...snapKeys].filter(key => !currentKeys.has(key)).length,
          dropped: [...currentKeys].filter(key => !snapKeys.has(key)).length,
        };
        paintPreview();
      }).catch(() => { if (stillCurrent()) preview.replaceChildren(); });
      paintPreview();
      confirm.addEventListener('click', async () => {
        if (!stillCurrent()) return;
        const chosen = mode();
        busy(confirm, true);
        showError(error, '');
        try {
          const backup = loaded || parseLibraryBackup(
            JSON.stringify(createLibraryBackup({ library: await sync.readSnapshot(snapshot.day), codexes })), codexes);
          if (!stillCurrent()) return;
          await restoreLibraryFavorites({ backup, mode: chosen, codexes, stillCurrent });
          if (!stillCurrent()) return;
          closeDialog();
          toast(`已从 ${snapshot.day} 快照恢复`);
          sync.syncNow();
        } catch (failure) {
          if (!stillCurrent() || !confirm.isConnected) return;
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
  const account = captureAccountAction();
  body.innerHTML = `
    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>更换绑定邮箱</h3><p>当前为 ${esc(emailMasked())}。</p></div>
        <button class="panel-action is-sm" type="button" data-toggle-email aria-expanded="false" aria-controls="accountEmailChange">更换邮箱</button>
      </div>
      <div class="sec-divider" id="accountEmailChange" data-email-box hidden>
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

    <section class="acct-section">
      <div class="acct-section-head">
        <div><h3>退出登录</h3><p>退出当前设备后，本机收藏不再同步。「退出所有设备」会立即使全部已登录终端下线。</p></div>
      </div>
      <div class="acct-wrap">
        <button class="panel-action is-sm" type="button" data-logout>退出本设备</button>
        <button class="panel-action is-sm" type="button" data-logout-all>退出所有设备</button>
      </div>
      <div data-guard-slot></div>
    </section>

    <section class="acct-section">
      <div class="sec-card is-danger">
        <div class="sec-head">
          <div><h3>注销账号</h3><p>永久删除云端账号、云端收藏与历史，操作不可撤销。浏览器本地收藏不受影响。</p></div>
        </div>
        <div class="acct-wrap" data-delete-on-main hidden>
          <a class="panel-action is-sm" href="${MAIN_ACCOUNT_URL}">前往正式站登录并注销</a>
        </div>
        <div data-delete-controls>
          <label class="acct-withdraw"><input type="checkbox" data-withdraw-submissions><span>同时下架全部共创投稿</span></label>
          <p class="inline-hint">不勾选时，已公开投稿将转为匿名继续留在社区绘集。</p>
          <div class="acct-wrap">
            <input id="accountDeleteEmail" class="panel-input" type="email" autocomplete="email" placeholder="填写本账号邮箱" style="flex:1;min-width:150px">
            <button class="panel-action is-sm" type="button" data-send-delete><span data-label>发送验证码</span></button>
          </div>
          <div data-delete-code hidden>
            ${otpHtml(true)}
            <div class="acct-row">
              <span class="inline-hint">验证码已发往邮箱，10 分钟内有效。</span>
              <button class="text-link" type="button" data-delete-resend disabled>60 秒后重发</button>
            </div>
            <div class="acct-actions-mid"><button class="panel-action is-danger is-sm" type="button" data-confirm-delete disabled><span data-label>永久注销账号</span></button></div>
          </div>
          <p class="inline-error" role="alert" data-delete-error hidden></p>
        </div>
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
  body.querySelector('[data-toggle-email]').addEventListener('click', event => {
    emailBox.hidden = !emailBox.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!emailBox.hidden));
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
      if (body.isConnected && ui.dialog?.name === 'account:security') openAccount('security');
    } catch (failure) {
      busy(confirmEmail, false);
      confirmEmail.disabled = true;
      showError(emailError, failure.message);
      emailOtp.markError();
    }
  });

  // 退出
  const guardSlot = body.querySelector('[data-guard-slot]');
  body.querySelector('[data-logout]').addEventListener('click', () => requestLogout({ slot: guardSlot, account }));
  body.querySelector('[data-logout-all]').addEventListener('click', () => {
    if (!account?.current()) return;
    guardSlot.innerHTML = `
      <div class="guard-box">
        <b>确认退出全部设备？</b>
        <span>其它手机和电脑上的登录态会立即失效，需重新登录。</span>
        <div class="guard-actions">
          <button class="panel-action is-danger is-sm" type="button" data-confirm-all><span data-label>确认全部退出</span></button>
          <button class="panel-action is-sm" type="button" data-cancel>取消</button>
        </div>
      </div>`;
    const confirm = guardSlot.querySelector('[data-confirm-all]');
    confirm.addEventListener('click', async () => {
      if (!account.current()) return;
      busy(confirm, true);
      if (!await performLogout('已退出所有设备', account, { all: true })) busy(confirm, false);
    });
    guardSlot.querySelector('[data-cancel]').addEventListener('click', () => { guardSlot.innerHTML = ''; });
  });

  // 注销
  const deleteOnMain = body.querySelector('[data-delete-on-main]');
  const showMainLink = () => {
    body.querySelector('[data-delete-controls]').hidden = true;
    deleteOnMain.hidden = false;
  };
  if (ui.user.deleteAccountUrl === MAIN_ACCOUNT_URL) {
    showMainLink();
    return () => stops.forEach(stop => stop());
  }
  const deleteEmail = body.querySelector('#accountDeleteEmail');
  const sendDelete = body.querySelector('[data-send-delete]');
  const deleteCode = body.querySelector('[data-delete-code]');
  const deleteError = body.querySelector('[data-delete-error]');
  const confirmDelete = body.querySelector('[data-confirm-delete]');
  const deleteResend = body.querySelector('[data-delete-resend]');
  const withdraw = body.querySelector('[data-withdraw-submissions]');
  const switchToMain = error => {
    if (error.code !== 'DELETE_ON_MAIN') return false;
    showMainLink();
    deleteOnMain.querySelector('a').focus();
    return true;
  };
  let deleteTarget = '';
  const deleteOtp = bindOtp(deleteCode.querySelector('[data-otp]'), {
    onChange: code => { confirmDelete.disabled = code.length < 6; },
  });
  const sendDeleteCode = async () => {
    if (!account?.current()) return;
    const email = normalizeEmail(deleteEmail.value);
    if (!email) { showError(deleteError, '填写本账号邮箱'); shakeInvalid(deleteEmail); return; }
    showError(deleteError, '');
    busy(sendDelete, true);
    try {
      const sent = await requestCode(email, 'delete');
      if (!account.current() || !sendDelete.isConnected) return;
      deleteTarget = email;
      deleteCode.hidden = false;
      deleteOtp.clear();
      stops.push(countdown(deleteResend, sent.resendAfter));
    } catch (failure) {
      if (!account.current() || !sendDelete.isConnected) return;
      if (switchToMain(failure)) return;
      showError(deleteError, failure.message);
      shakeInvalid(deleteEmail);
    } finally {
      busy(sendDelete, false);
    }
  };
  sendDelete.addEventListener('click', sendDeleteCode);
  deleteResend.addEventListener('click', sendDeleteCode);
  confirmDelete.addEventListener('click', async () => {
    if (!account?.current()) return;
    busy(confirmDelete, true);
    showError(deleteError, '');
    const withdrawSubmissions = withdraw.checked;
    withdraw.disabled = true;
    try {
      await deleteAccount(deleteTarget, deleteOtp.code(), { withdrawSubmissions, expectedUserId: account.id });
      if (!await finishLocalAccountAction(account)) return;
      document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { accountDeleted: true } }));
      toast(withdrawSubmissions ? '已注销账号并撤回账号全部投稿' : '已注销账号，已公开投稿已转为匿名');
    } catch (failure) {
      if (!account.current(true) || !confirmDelete.isConnected) return;
      if (switchToMain(failure)) return;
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

function guardHtml(pending, noteWarning) {
  return `
    <div class="guard-box">
      <b>${pending ? `还有 ${pending} 项收藏改动未同步到云端` : '超长备注仅保留在本机'}</b>
      ${pending ? `<span>直接退出时，这 ${pending} 项仍会留在本地。</span>` : ''}
      ${noteWarning ? `<span>${esc(noteWarning)}。退出后仍可在当前浏览器查看。</span>` : ''}
      <div class="guard-actions">
        ${pending ? '<button class="panel-action is-primary is-sm" type="button" data-sync-out><span data-label>先同步再退出</span></button>' : ''}
        <button class="panel-action is-sm" type="button" data-just-out>直接退出</button>
      </div>
      <p class="inline-error" role="alert" data-guard-error hidden></p>
    </div>`;
}

function bindGuard(root, account) {
  const syncOut = root.querySelector('[data-sync-out]');
  const error = root.querySelector('[data-guard-error]');
  syncOut?.addEventListener('click', async () => {
    if (!account.current()) return;
    busy(syncOut, true);
    await sync.syncNow();
    const left = await sync.pendingCount();
    if (!account.current() || !root.isConnected) return;
    if (left === 0 && sync.status().state !== 'error') {
      const message = sync.status().error?.code === 'LONG_NOTE' ? '已退出登录，超长备注保留在本地' : '已同步并退出登录';
      await performLogout(message, account);
      return;
    }
    busy(syncOut, false);
    showError(error, sync.status().error?.message || `还有 ${left} 项没同步上去，过一会儿重试`);
  });
  root.querySelector('[data-just-out]').addEventListener('click', () => performLogout('已退出登录，未同步改动保留在本地', account));
}

async function requestLogout({ slot, account = captureAccountAction() } = {}) {
  if (!account?.current()) return;
  const dialog = ui.dialog;
  closePopover();
  const pending = await sync.pendingCount();
  if (!account.current() || ui.dialog !== dialog || (slot && !slot.isConnected)) return;
  const noteWarning = sync.status().error?.code === 'LONG_NOTE' ? sync.status().error.message : '';
  if (!pending && !noteWarning) { await performLogout('已退出登录，本机收藏保持不变', account); return; }
  if (slot?.isConnected) {
    slot.innerHTML = guardHtml(pending, noteWarning);
    bindGuard(slot, account);
    return;
  }
  showDialog({
    name: 'logout', size: 'narrow', labelledBy: 'accountLogoutTitle',
    html: head('accountLogoutTitle', '退出前确认', '') + `<div class="acct-modal-body" style="padding-top:6px" data-guard>${guardHtml(pending, noteWarning)}</div>`,
    mount(panel) { bindGuard(panel.querySelector('[data-guard]'), account); },
  });
}

async function performLogout(message, account, { all = false } = {}) {
  if (!account.current()) return false;
  try {
    await signOut({ all, expectedUserId: account.id }, { stillCurrent: account.current });
  } catch (failure) {
    if (!account.current(true)) return false;
    if (failure.code !== 'SIGNED_OUT') { toast(failure.message, '!'); return false; }
  }
  if (!await finishLocalAccountAction(account)) return false;
  toast(message);
  return true;
}

async function finishLocalAccountAction(account) {
  const stillCurrent = () => account.current(true);
  if (!stillCurrent()) return false;
  await sync.unlink({ force: true, stillCurrent });
  if (!stillCurrent()) return false;
  ++accountSessionRevision;
  ui.user = null;
  ui.verified = false;
  ui.expired = false;
  closePopover();
  closeDialog();
  renderAll();
  return true;
}

/* ---------- 6. 自定义头像与名称 ---------- */

export function openProfile({ back, historyMode } = {}) {
  closePopover();
  if (!ui.user) { openLogin({ historyMode }); return; }
  const account = captureAccountAction();
  if (!account) return;
  const initialProfile = activeProfile();
  const initialName = initialProfile.displayName || '';
  const initialAvatar = initialProfile.avatar || null;
  const initialAuthorUrl = initialProfile.authorUrl || '';
  const fallbackName = defaultDisplayName(initialProfile.uid);
  const initialTab = initialAvatar?.kind === 'image' ? 'upload' : 'preset';
  const canImport = initialProfile.profileRevision === 0 && initialProfile.profileSource === 'local';
  const saveLabel = canImport ? '同步此设备资料' : '保存资料';
  const leave = () => (back ? back() : closeDialog());

  showDialog({
    name: 'profile', size: 'wide', labelledBy: 'accountProfileTitle', historyMode, onEscape: leave,
    html: `<header class="acct-modal-head">
        <div>
          <h2 id="accountProfileTitle">账号资料与署名</h2>
          <p>显示在账号栏与非匿名共创投稿中，修改后已公开作品自动同步。</p>
        </div>
        <button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave>×</button>
      </header>
      <div class="acct-modal-body">
        <section class="acct-preview-strip" aria-label="多场景实时预览">
          <div class="acct-preview-cell">
            <span class="acct-preview-kicker">顶栏</span>
            <div class="acct-preview-sample">
              <span class="acct-preview-topbar-chip">
                <span data-preview-avatar="sm"></span>
                <i class="sync-dot" aria-hidden="true"></i>
              </span>
            </div>
          </div>
          <div class="acct-preview-cell">
            <span class="acct-preview-kicker">账号卡片</span>
            <div class="acct-preview-sample acct-preview-card">
              <span data-preview-avatar="md"></span>
              <span class="acct-preview-card-copy">
                <b data-preview-name></b>
                <small data-preview-sub></small>
              </span>
            </div>
          </div>
          <div class="acct-preview-cell">
            <span class="acct-preview-kicker">共创署名</span>
            <div class="acct-preview-sample">
              <span class="acct-preview-byline">
                <span data-preview-avatar="xs"></span>
                <b data-preview-byline-name></b>
              </span>
            </div>
          </div>
        </section>

        <section class="acct-section">
          <div class="acct-name-head">
            <label class="acct-field-label" for="accountDisplayNameInput">显示名称</label>
            <span class="acct-name-count" data-name-count>0 / ${PROFILE_LIMITS.maxNameLength}</span>
          </div>
          <div class="acct-inline">
            <input id="accountDisplayNameInput" class="panel-input" type="text" maxlength="${PROFILE_LIMITS.maxNameLength}" autocomplete="nickname" placeholder="${esc(fallbackName ? `留空则默认显示 ${fallbackName}` : '填写显示名称')}" value="${esc(initialName)}">
            <button class="panel-action is-sm" type="button" data-clear-name${initialName ? '' : ' hidden'}>清空</button>
          </div>
          <p class="inline-error" role="alert" data-name-error hidden></p>
        </section>

        <section class="acct-section">
          <div class="acct-name-head">
            <label class="acct-field-label" for="accountAuthorUrlInput">创作者主页（可选）</label>
            <span class="acct-name-count">公开展示</span>
          </div>
          <div class="acct-inline">
            <input id="accountAuthorUrlInput" class="panel-input" type="url" maxlength="${PROFILE_LIMITS.maxAuthorUrlLength}" autocomplete="url" placeholder="https://（显示在你的共创作品与主页头）" value="${esc(initialAuthorUrl)}">
            <button class="panel-action is-sm" type="button" data-clear-url${initialAuthorUrl ? '' : ' hidden'}>清空</button>
          </div>
          <p class="inline-error" role="alert" data-url-error hidden></p>
        </section>

        <section class="acct-section">
          <div class="acct-section-head">
            <div><h3>自定义头像</h3></div>
            <button class="panel-action is-sm" type="button" data-avatar-reset${initialAvatar ? '' : ' disabled'}>恢复默认</button>
          </div>
          <div class="seg-tabs acct-avatar-tabs" role="tablist" aria-label="头像来源" style="--seg-count:2;--seg-index:${initialTab === 'upload' ? 1 : 0}">
            <button type="button" role="tab" data-av-tab="preset" aria-selected="${initialTab === 'preset'}">预设色卡</button>
            <button type="button" role="tab" data-av-tab="upload" aria-selected="${initialTab === 'upload'}">上传图片</button>
          </div>

          <div data-av-pane="preset"${initialTab === 'preset' ? '' : ' hidden'}>
            <div class="acct-preset-grid" role="radiogroup" aria-label="预设色卡头像" data-preset-grid>
              ${AVATAR_PRESETS.map(preset => `
                <button class="acct-preset-card ui-press" type="button" role="radio" data-preset="${preset.id}" aria-checked="${initialAvatar?.kind === 'preset' && initialAvatar.preset === preset.id}">
                  <span class="acct-avatar is-preset is-md" style="--av-bg:${preset.bg};--av-fg:${preset.fg}" data-preset-initial aria-hidden="true"></span>
                  <span class="acct-preset-label">${esc(preset.label)}</span>
                  <span class="acct-preset-check" aria-hidden="true">✓</span>
                </button>`).join('')}
            </div>
          </div>

          <div data-av-pane="upload"${initialTab === 'upload' ? '' : ' hidden'}>
            <input class="acct-file-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-av-file>
            <div class="acct-avatar-drop" data-av-drop tabindex="0" role="button" aria-label="选择或拖入头像图片"${initialAvatar?.kind === 'image' ? ' hidden' : ''}>
              <span class="acct-avatar-drop-ico" aria-hidden="true">${ICONS.upload}</span>
              <div class="acct-avatar-drop-copy">
                <b>选择或拖入图片</b>
                <small>PNG / JPG / WebP，最大 5 MB；自动裁为 256×256 并清除原图元数据。</small>
              </div>
            </div>
            <div class="acct-avatar-current" data-av-current${initialAvatar?.kind === 'image' ? '' : ' hidden'}>
              <span data-current-img></span>
              <div class="acct-avatar-current-copy">
                <b>当前自定义头像</b>
                <small>点击右侧更换图片，或直接把新图拖到这里。</small>
              </div>
              <button class="panel-action is-sm" type="button" data-av-pick>更换图片</button>
            </div>
            <div class="acct-crop-box" data-av-crop hidden>
              <div class="acct-crop-stage-wrap">
                <div class="acct-crop-stage" data-crop-stage>
                  <canvas class="acct-crop-canvas" data-crop-canvas aria-label="拖拽调整头像构图"></canvas>
                  <div class="acct-crop-viewfinder" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                </div>
                <div class="acct-crop-controls">
                  <div class="acct-crop-zoom-head">
                    <span>缩放</span>
                    <b data-zoom-label>100%</b>
                  </div>
                  <div class="acct-crop-zoom-row">
                    <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="-0.15" aria-label="缩小">−</button>
                    <input class="acct-zoom-range" type="range" min="${PROFILE_LIMITS.minZoom}" max="${PROFILE_LIMITS.maxZoom}" step="0.02" value="1" aria-label="裁剪缩放" data-zoom-range>
                    <button class="acct-zoom-btn ui-press" type="button" data-zoom-step="0.15" aria-label="放大">+</button>
                  </div>
                  <div class="acct-crop-actions">
                    <button class="panel-action is-sm" type="button" data-crop-reset>复位构图</button>
                    <button class="panel-action is-sm" type="button" data-av-pick>换一张</button>
                  </div>
                  <p class="inline-hint">拖拽画面调整位置，滚轮或滑块缩放。导出时自动去除原图元数据。</p>
                </div>
              </div>
            </div>
          </div>

          <p class="inline-error" role="alert" data-av-error hidden></p>
        </section>
      </div>
      <footer class="acct-modal-foot">
        <button class="panel-action is-sm" type="button" data-leave>${back ? '返回' : '取消'}</button>
        <button class="panel-action is-primary is-sm" type="button" data-save disabled><span data-label>${saveLabel}</span></button>
      </footer>`,
    mount(panel) {
      const nameInput = panel.querySelector('#accountDisplayNameInput');
      const nameCount = panel.querySelector('[data-name-count]');
      const clearName = panel.querySelector('[data-clear-name]');
      const nameError = panel.querySelector('[data-name-error]');
      const urlInput = panel.querySelector('#accountAuthorUrlInput');
      const clearUrl = panel.querySelector('[data-clear-url]');
      const urlError = panel.querySelector('[data-url-error]');
      const resetAvatarBtn = panel.querySelector('[data-avatar-reset]');
      const fileInput = panel.querySelector('[data-av-file]');
      const dropZone = panel.querySelector('[data-av-drop]');
      const currentWrap = panel.querySelector('[data-av-current]');
      const currentImgSlot = panel.querySelector('[data-current-img]');
      const cropBox = panel.querySelector('[data-av-crop]');
      const cropStage = panel.querySelector('[data-crop-stage]');
      const cropCanvas = panel.querySelector('[data-crop-canvas]');
      const zoomRange = panel.querySelector('[data-zoom-range]');
      const zoomLabel = panel.querySelector('[data-zoom-label]');
      const avError = panel.querySelector('[data-av-error]');
      const saveBtn = panel.querySelector('[data-save]');
      const avTabs = panel.querySelector('.acct-avatar-tabs');
      const avTabButtons = [...avTabs.querySelectorAll('[data-av-tab]')];
      const presetButtons = [...panel.querySelectorAll('[data-preset]')];

      let draftAvatar = initialAvatar;
      let cropImage = null;
      let cropState = { zoom: 1, offsetX: 0, offsetY: 0 };
      let previewRaf = 0;

      const draftProfile = () => {
        const check = validateDisplayName(nameInput.value);
        const urlCheck = validateAuthorUrl(urlInput.value);
        return {
          ...initialProfile,
          displayName: check.ok ? check.value : initialName,
          authorUrl: urlCheck.ok ? urlCheck.value : initialAuthorUrl,
          avatar: draftAvatar,
        };
      };

      const isDirty = () => {
        const check = validateDisplayName(nameInput.value);
        const urlCheck = validateAuthorUrl(urlInput.value);
        const nameChanged = check.ok && check.value !== initialName;
        const urlChanged = urlCheck.ok && urlCheck.value !== initialAuthorUrl;
        const avatarChanged = Boolean(cropImage) || !avatarEquals(draftAvatar, initialAvatar);
        return nameChanged || urlChanged || avatarChanged;
      };

      const syncSaveButton = () => {
        const check = validateDisplayName(nameInput.value);
        const urlCheck = validateAuthorUrl(urlInput.value);
        saveBtn.disabled = !check.ok || !urlCheck.ok || (!canImport && !isDirty());
        resetAvatarBtn.disabled = !cropImage && !draftAvatar;
      };

      const paintCropAndPreviews = () => {
        previewRaf = 0;
        if (cropImage) {
          cropState = drawAvatarCropCanvas(cropCanvas, cropImage.img, cropImage.width, cropImage.height, cropState);
          zoomRange.value = String(cropState.zoom);
          zoomLabel.textContent = `${Math.round(cropState.zoom * 100)}%`;
        }
        const profile = draftProfile();
        const id = displayIdentity(profile, emailMasked());
        const initial = avatarInitial(profile.displayName, profile.uid, profile.emailMasked);
        panel.querySelector('[data-preview-name]').textContent = id.primary || '未命名';
        panel.querySelector('[data-preview-sub]').textContent = [uidLabel(), id.secondary].filter(Boolean).join(' · ') || '邮箱账号';
        panel.querySelector('[data-preview-byline-name]').textContent = effectiveDisplayName(profile.displayName, profile.uid) || '匿名投稿';
        for (const node of panel.querySelectorAll('[data-preset-initial]')) node.textContent = initial;
        for (const slot of panel.querySelectorAll('[data-preview-avatar]')) {
          const size = slot.dataset.previewAvatar;
          if (cropImage) {
            let mini = slot.querySelector('canvas');
            if (!mini) {
              slot.innerHTML = `<span class="acct-avatar is-image is-${size}" aria-hidden="true"><canvas class="acct-preview-canvas"></canvas></span>`;
              mini = slot.querySelector('canvas');
            }
            drawAvatarCropCanvas(mini, cropImage.img, cropImage.width, cropImage.height, cropState);
          } else {
            slot.innerHTML = avatarHtml(profile, { size });
          }
        }
        if (currentImgSlot && draftAvatar?.kind === 'image' && !cropImage) {
          currentImgSlot.innerHTML = avatarHtml(profile, { size: 'lg' });
        }
        syncSaveButton();
      };

      const schedulePaint = () => {
        if (!previewRaf) previewRaf = requestAnimationFrame(paintCropAndPreviews);
      };

      const syncUploadArea = () => {
        const hasCrop = Boolean(cropImage);
        const hasSavedImg = !hasCrop && draftAvatar?.kind === 'image';
        cropBox.hidden = !hasCrop;
        currentWrap.hidden = !hasSavedImg;
        dropZone.hidden = hasCrop || hasSavedImg;
      };

      const syncPresets = () => {
        const activeId = !cropImage && draftAvatar?.kind === 'preset' ? draftAvatar.preset : '';
        presetButtons.forEach(button => button.setAttribute('aria-checked', String(button.dataset.preset === activeId)));
      };

      const switchAvTab = tab => {
        const idx = avTabButtons.findIndex(button => button.dataset.avTab === tab);
        avTabs.style.setProperty('--seg-index', String(idx));
        avTabButtons.forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.avTab === tab)));
        for (const pane of panel.querySelectorAll('[data-av-pane]')) pane.hidden = pane.dataset.avPane !== tab;
        if (tab === 'upload' && cropImage) schedulePaint();
      };

      const acceptFile = async file => {
        if (!file) return;
        showError(avError, '');
        try {
          const loaded = await loadAvatarImageFile(file);
          if (!panel.isConnected) return;
          cropImage = loaded;
          cropState = { zoom: 1, offsetX: 0, offsetY: 0 };
          switchAvTab('upload');
          syncUploadArea();
          syncPresets();
          schedulePaint();
        } catch (failure) {
          showError(avError, failure.message || '图片读取失败');
          shakeInvalid(dropZone.hidden ? cropStage : dropZone);
        }
      };

      const updateName = () => {
        const raw = nameInput.value;
        const check = validateDisplayName(raw);
        nameCount.textContent = `${[...raw.trim()].length} / ${PROFILE_LIMITS.maxNameLength}`;
        nameCount.classList.toggle('is-over', !check.ok);
        clearName.hidden = !raw;
        showError(nameError, check.ok ? '' : check.error);
        schedulePaint();
      };

      const updateUrl = () => {
        const raw = urlInput.value;
        const check = validateAuthorUrl(raw);
        clearUrl.hidden = !raw;
        showError(urlError, check.ok ? '' : check.error);
        syncSaveButton();
      };

      for (const button of panel.querySelectorAll('[data-leave]')) button.addEventListener('click', leave);
      nameInput.addEventListener('input', updateName);
      clearName.addEventListener('click', () => { nameInput.value = ''; updateName(); nameInput.focus(); });
      urlInput.addEventListener('input', updateUrl);
      clearUrl.addEventListener('click', () => { urlInput.value = ''; updateUrl(); urlInput.focus(); });

      avTabButtons.forEach(btn => btn.addEventListener('click', () => switchAvTab(btn.dataset.avTab)));
      presetButtons.forEach(btn => btn.addEventListener('click', () => {
        showError(avError, '');
        cropImage = null;
        draftAvatar = { kind: 'preset', preset: btn.dataset.preset };
        syncUploadArea();
        syncPresets();
        schedulePaint();
      }));

      resetAvatarBtn.addEventListener('click', () => {
        showError(avError, '');
        cropImage = null;
        draftAvatar = null;
        syncUploadArea();
        syncPresets();
        schedulePaint();
      });

      const triggerPick = () => { fileInput.value = ''; fileInput.click(); };
      dropZone.addEventListener('click', triggerPick);
      dropZone.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); triggerPick(); }
      });
      for (const btn of panel.querySelectorAll('[data-av-pick]')) btn.addEventListener('click', triggerPick);
      fileInput.addEventListener('change', () => { if (fileInput.files?.[0]) void acceptFile(fileInput.files[0]); });

      for (const target of [dropZone, currentWrap, cropStage]) {
        target.addEventListener('dragover', event => { event.preventDefault(); target.classList.add('is-drag'); });
        target.addEventListener('dragleave', () => target.classList.remove('is-drag'));
        target.addEventListener('drop', event => {
          event.preventDefault();
          target.classList.remove('is-drag');
          const file = event.dataTransfer?.files?.[0];
          if (file) void acceptFile(file);
        });
      }

      // 拖拽与滚轮缩放裁剪
      let drag = null;
      cropCanvas.addEventListener('pointerdown', event => {
        if (!cropImage) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, ox: cropState.offsetX, oy: cropState.offsetY };
        cropCanvas.setPointerCapture?.(event.pointerId);
        cropStage.classList.add('is-dragging');
      });
      cropCanvas.addEventListener('pointermove', event => {
        if (!drag || drag.id !== event.pointerId || !cropImage) return;
        const side = Math.max(1, cropCanvas.clientWidth || 196);
        cropState = clampCropState(cropImage.width, cropImage.height, {
          zoom: cropState.zoom,
          offsetX: drag.ox + (event.clientX - drag.x) / side,
          offsetY: drag.oy + (event.clientY - drag.y) / side,
        });
        schedulePaint();
      });
      const stopDrag = event => {
        if (!drag || (event && drag.id !== event.pointerId)) return;
        drag = null;
        cropStage.classList.remove('is-dragging');
      };
      cropCanvas.addEventListener('pointerup', stopDrag);
      cropCanvas.addEventListener('pointercancel', stopDrag);
      cropCanvas.addEventListener('wheel', event => {
        if (!cropImage) return;
        event.preventDefault();
        const delta = event.deltaY < 0 ? 0.1 : -0.1;
        cropState = clampCropState(cropImage.width, cropImage.height, { ...cropState, zoom: cropState.zoom + delta });
        schedulePaint();
      }, { passive: false });

      zoomRange.addEventListener('input', () => {
        if (!cropImage) return;
        cropState = clampCropState(cropImage.width, cropImage.height, { ...cropState, zoom: Number(zoomRange.value) });
        schedulePaint();
      });
      for (const btn of panel.querySelectorAll('[data-zoom-step]')) {
        btn.addEventListener('click', () => {
          if (!cropImage) return;
          cropState = clampCropState(cropImage.width, cropImage.height, { ...cropState, zoom: cropState.zoom + Number(btn.dataset.zoomStep) });
          schedulePaint();
        });
      }
      panel.querySelector('[data-crop-reset]').addEventListener('click', () => {
        if (!cropImage) return;
        cropState = { zoom: 1, offsetX: 0, offsetY: 0 };
        schedulePaint();
      });

      saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled || !account.current()) return;
        const nameCheck = validateDisplayName(nameInput.value);
        if (!nameCheck.ok) { showError(nameError, nameCheck.error); shakeInvalid(nameInput); nameInput.focus(); return; }
        const urlCheck = validateAuthorUrl(urlInput.value);
        if (!urlCheck.ok) { showError(urlError, urlCheck.error); shakeInvalid(urlInput); urlInput.focus(); return; }
        showError(avError, '');
        busy(saveBtn, true, '保存中…');
        try {
          let nextAvatar = draftAvatar;
          if (cropImage) {
            const exported = exportCroppedAvatar(cropImage.img, cropImage.width, cropImage.height, cropState);
            nextAvatar = { kind: 'image', src: exported.dataUrl };
          }
          const result = await updateAccountProfile(
            { displayName: nameCheck.value, avatar: nextAvatar, authorUrl: urlCheck.value },
            { expectedUserId: account.id, stillCurrent: account.current, user: ui.user, revision: initialProfile.profileRevision },
          );
          if (!account.current()) return;
          ui.user = result.user;
          renderAll();
          document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { profile: true } }));
          toast(result.savedTo === 'server' ? '已保存账号资料' : '已保存账号资料（暂存本机）');
          leave();
        } catch (failure) {
          if (!saveBtn.isConnected) return;
          busy(saveBtn, false, saveLabel);
          showError(avError, failure.message || '资料未保存，重试一次');
          if (failure.code === 'PROFILE_CHANGED') void refreshCloudProfile();
        }
      });

      syncUploadArea();
      syncPresets();
      updateUrl();
      updateName();
      return () => { if (previewRaf) cancelAnimationFrame(previewRaf); };
    },
  });
}

/* ---------- 9. 隐私说明 ---------- */

function openPrivacy({ back } = {}) {
  const leave = () => (back ? back() : closeDialog());
  showDialog({
    name: 'privacy', labelledBy: 'accountPrivacyTitle', onEscape: leave,
    html: '<header class="acct-modal-head"><div><h2 id="accountPrivacyTitle">账号与隐私说明</h2><p>关于邮箱验证与云端数据的存储范围。</p></div>'
      + '<button class="acct-modal-close ui-press" type="button" aria-label="关闭" data-leave>×</button></header>' + `
      <div class="acct-modal-body">
        <section class="acct-section">
          <div class="acct-section-head"><h3>云端存储内容</h3></div>
          <ul class="privacy-list">
            <li>邮箱的加密摘要与打码显示（如 <code>ab***@qq.com</code>）。</li>
            <li>自定义名称、头像与创作者主页（非匿名共创投稿公开展示）。</li>
            <li>收藏条目键、收藏夹、归属关系、备注，以及近 7 天压缩快照。</li>
            <li>社区绘集提交或手动认领的投稿关联关系，以及登录会话摘要。</li>
          </ul>
        </section>
        <section class="acct-section">
          <div class="acct-section-head"><h3>不存储内容</h3></div>
          <ul class="privacy-list">
            <li>明文邮箱、密码。</li>
            <li>浏览记录、搜索记录、屏蔽词、Tag 中转站与设置。</li>
          </ul>
        </section>
        <section class="acct-section">
          <div class="acct-section-head"><h3>边界说明</h3></div>
          <ul class="privacy-list">
            <li>发信服务日志会短暂记录收件地址。</li>
            <li>云端收藏未做端到端加密；如需完全离线保管，请勿登录同步并改用本地 JSON 导出。</li>
            <li>由于不存明文邮箱，原邮箱丢失时站方无法核实身份，不提供人工找回。</li>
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
    <button class="account-icon-btn ui-press" type="button" aria-haspopup="dialog" aria-controls="accountPopover" aria-expanded="false" aria-label="账号与同步" title="账号与同步" data-account-btn hidden>
      ${ICONS.user}<i class="sync-dot" aria-hidden="true"></i>
    </button>
    <div id="accountPopover" class="account-popover" role="dialog" aria-label="账号概览" hidden inert></div>`;
  actions.insertBefore(anchor, moreWrap || null);
  loginPill = anchor.querySelector('[data-login-pill]');
  iconButton = anchor.querySelector('[data-account-btn]');
  popover = anchor.querySelector('.account-popover');
  loginPill.addEventListener('click', () => openLogin());
  iconButton.addEventListener('click', event => {
    event.stopPropagation();
    if (popover.hidden) openPopover(event.detail === 0); else closePopover({ focusButton: true });
  });
  bindOutsideDismiss([popover, iconButton], () => closePopover());
  anchor.addEventListener('focusout', event => {
    if (event.relatedTarget && !anchor.contains(event.relatedTarget)) closePopover();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !popover || popover.hidden) return;
    event.preventDefault();
    closePopover({ focusButton: true });
  });
  popover.addEventListener('click', event => {
    const target = event.target.closest('[data-pop]');
    if (!target) return;
    const action = target.dataset.pop;
    if (action === 'sync') {
      if (target.disabled) return;
      target.disabled = true;
      target.textContent = '同步中…';
      sync.syncNow().then(() => {
        if (!popover || popover.hidden) return;
        const done = currentState() === 'synced';
        renderPopover({ flashDone: done });
        if (done) setTimeout(() => { if (popover && !popover.hidden) renderPopover(); }, 1200);
      });
      return;
    }
    closePopover({ focusButton: true });
    if (action === 'relogin') { openLogin(); return; }
    if (action === 'merge') { connectSync({ interactive: true }); return; }
    if (action === 'profile') openProfile();
    else if (action === 'account') openAccount('overview');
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

function openPopover(moveFocus) {
  renderPopover();
  popover.inert = false;
  popover.hidden = false;
  iconButton.setAttribute('aria-expanded', 'true');
  closeMoreMenu();
  if (moveFocus) popover.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}

function closePopover({ focusButton = false } = {}) {
  if (!popover || popover.hidden) return;
  popover.inert = true;
  popover.hidden = true;
  iconButton.setAttribute('aria-expanded', 'false');
  if (focusButton) iconButton.focus({ preventScroll: true });
}

function syncButtonHtml(state, { flashDone = false } = {}) {
  if (state === 'expired') return '<button class="ap-sync-btn ui-press" type="button" data-pop="relogin">重新登录</button>';
  if (state === 'unlinked') return '<button class="ap-sync-btn ui-press" type="button" data-pop="merge">选择</button>';
  if (state === 'syncing') return '<button class="ap-sync-btn" type="button" data-pop="sync" disabled>同步中…</button>';
  if (flashDone) return '<button class="ap-sync-btn is-done ui-press" type="button" data-pop="sync">✓ 已更新</button>';
  return `<button class="ap-sync-btn ui-press" type="button" data-pop="sync">${state === 'error' ? '重试' : '立即同步'}</button>`;
}

function renderPopover(options = {}) {
  if (!popover) return;
  const state = currentState();
  const meta = currentMeta();
  const tone = matrixTone(state);
  const profile = activeProfile();
  const id = displayIdentity(profile, emailMasked());
  popover.innerHTML = `
    <div class="ap-head">
      <div class="ap-identity">
        <button class="ap-profile-link ui-press" type="button" data-pop="profile" title="修改头像与名称">
          ${avatarHtml(profile, { size: 'md' })}
          <span class="ap-id-copy">
            <span class="${id.hasCustomName || id.hasDefaultName ? 'ap-name' : 'ap-email'}">${esc(id.primary)}</span>
            <small class="ap-id-sub">${esc([id.secondary, uidLabel() || '邮箱账号'].filter(Boolean).join(' · '))}</small>
          </span>
        </button>
        <button class="ap-edit-btn ui-press" type="button" data-pop="profile" aria-label="编辑资料" title="编辑资料">${ICONS.edit}</button>
      </div>
      <div class="ap-sync-row is-${tone}">
        <div class="ap-sync-info">
          ${syncMatrixHtml(state)}
          <div class="ap-sync-copy"><b>${esc(meta.title)}</b><small>${esc(meta.sub)}</small></div>
        </div>
        ${syncButtonHtml(state, options)}
      </div>
    </div>
    <div class="ap-list">
      <button class="ap-item ui-press" type="button" data-pop="account">${ICONS.user}<span>我的账号</span></button>
      <button class="ap-item ui-press" type="button" data-pop="history">${ICONS.history}<span>云端历史</span></button>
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
  if (signedIn) {
    const profile = activeProfile();
    const id = displayIdentity(profile, emailMasked());
    const avatarMarkup = avatarHtml(profile, { size: 'sm', showDefaultIcon: false });
    const hasVisual = Boolean(avatarMarkup);
    iconButton.classList.toggle('has-avatar', hasVisual);
    const label = id.effectiveName ? `${id.effectiveName} · 账号与同步` : '账号与同步';
    iconButton.title = label;
    iconButton.setAttribute('aria-label', label);
    const dotClass = 'sync-dot' + ({ syncing: ' is-syncing', pending: ' is-pending', unlinked: ' is-pending', error: ' is-error', expired: ' is-expired' }[state] || '');
    iconButton.innerHTML = `${hasVisual ? avatarMarkup : ICONS.user}<i class="${dotClass}" aria-hidden="true"></i>`;
  }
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
    else if (action === 'profile') openProfile({ historyMode });
    else if (action === 'account') openAccount('overview', historyMode);
    else if (action === 'merge') connectSync({ interactive: true });
    else if (action === 'sync') sync.syncNow();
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
        <small>登录后同步收藏与管理投稿。</small>
        <div class="more-account-card-actions is-single"><button class="panel-action is-primary is-sm" type="button" data-more="login">登录</button></div>
      </div>`;
    return;
  }
  const state = currentState();
  const meta = currentMeta();
  const tone = matrixTone(state);
  const profile = activeProfile();
  const id = displayIdentity(profile, emailMasked());
  const syncAct = state === 'expired'
    ? '<button class="more-account-sync-btn is-primary ui-press" type="button" data-more="relogin">重登</button>'
    : state === 'unlinked'
      ? '<button class="more-account-sync-btn is-primary ui-press" type="button" data-more="merge">合并</button>'
      : `<button class="more-account-sync-btn ui-press" type="button" data-more="sync">${state === 'error' ? '重试' : '同步'}</button>`;
  moreGroup.innerHTML = `
    <div class="more-account-card">
      <div class="more-account-card-top">
        <button class="more-account-id ui-press" type="button" data-more="profile" title="修改头像与名称">
          ${avatarHtml(profile, { size: 'sm' })}
          <span class="more-account-id-copy">
            <b${id.hasCustomName || id.hasDefaultName ? ' class="is-plain"' : ''}>${esc(id.primary)}</b>
            ${id.secondary ? `<em>${esc(id.secondary)}</em>` : ''}
          </span>
        </button>
        ${uidLabel() ? `<span class="ap-tag">${esc(uidLabel())}</span>` : ''}
      </div>
      <div class="more-account-sync is-${tone}">
        <span class="more-account-card-state">${meta.loader ? '<span class="ui-loader" aria-hidden="true"></span>' : microMatrixHtml(state)}<span>${esc(meta.title)}</span></span>
        ${syncAct}
      </div>
      <small>${esc(meta.sub)}</small>
      <div class="more-account-card-actions">
        <button class="panel-action is-sm" type="button" data-more="account">我的账号</button>
        <button class="panel-action is-sm" type="button" data-more="submissions" data-my-submissions-open>我的投稿<span data-claim-badge${pendingClaims ? '' : ' hidden'}>${pendingClaims} 篇待认领</span></button>
      </div>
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
    el.innerHTML = `${meta.loader ? '<span class="ui-loader" aria-hidden="true"></span>' : microMatrixHtml(state)}<span>${esc(meta.pillText)}</span>`;
    el.onclick = () => pillAction(currentState())();
  } else if (name === 'history-btn') {
    el.hidden = !(show && ui.user);
    bindOnce(el, () => openAccount('history'));
  } else if (name === 'empty-login') {
    el.hidden = !(show && !ui.user);
    bindOnce(el, () => openLogin());
  } else if (name === 'empty-note') {
    el.textContent = !show ? el.dataset.accountFallback || ''
      : ui.user ? '当前已开启云端同步，收藏后各设备保持一致。'
        : '未登录时收藏保存在当前浏览器；登录账号可跨设备同步。';
  } else if (name === 'backup-cloud') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    const tone = matrixTone(ui.user ? state : 'guest');
    const id = displayIdentity(activeProfile(), emailMasked());
    el.innerHTML = `
      <section class="acct-slot-bar is-${tone}">
        <div class="acct-slot-lead">
          ${syncMatrixHtml(ui.user ? state : 'guest')}
          <div class="acct-slot-copy">
            <h3>账号云端同步</h3>
            <p>${ui.user ? `${esc(id.primary)} · ${esc(meta.title)}（${esc(meta.sub)}）` : '登录账号后，各设备自动保持收藏一致。'}</p>
          </div>
        </div>
        ${ui.user
          ? '<button class="panel-action is-sm" type="button" data-backup-history>查看云端历史</button>'
          : '<button class="panel-action is-primary is-sm" type="button" data-backup-login>登录同步</button>'}
      </section>`;
    el.querySelector('[data-backup-history]')?.addEventListener('click', () => { closeBackupPanel(); openAccount('history'); });
    el.querySelector('[data-backup-login]')?.addEventListener('click', () => { closeBackupPanel(); openLogin(); });
  } else if (name === 'settings-summary') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    const signedIn = Boolean(ui.user) || ui.expired;
    const tone = matrixTone(signedIn ? state : 'guest');
    const profile = activeProfile();
    const id = displayIdentity(profile, emailMasked());
    const leadVisual = signedIn
      ? (avatarHtml(profile, { size: 'md', showDefaultIcon: false }) || syncMatrixHtml(state))
      : syncMatrixHtml('guest');
    el.innerHTML = `
      <div class="acct-slot-bar is-${tone} account-settings-summary">
        <div class="acct-slot-lead">
          ${leadVisual}
          <div class="acct-slot-copy">
            <h3${signedIn && !id.hasCustomName && !id.hasDefaultName ? ' class="is-mono"' : ''}>${signedIn ? esc(id.primary) : '登录账号'}</h3>
            <p>${signedIn ? `${uidLabel() ? esc(uidLabel()) + ' · ' : ''}${esc(meta.title)} · ${esc(meta.sub)}` : '跨设备同步收藏与管理共创投稿'}</p>
          </div>
        </div>
        <button class="panel-action is-sm${signedIn ? '' : ' is-primary'}" type="button" data-settings-account>${signedIn ? '管理' : '登录'}</button>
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
  updateSubmissionAccount(ui.available, confirmed, openSubmissionLogin, openProfile);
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
  const initialUser = ui.user;
  let cached = null;
  try { cached = sessionStorage.getItem(AVAILABLE_KEY); } catch {}
  // 可用性只控制入口；浏览器可能保留会话 Cookie 而没有保存本机账号标记。
  if (!hint && cached === '0') { setAvailable(false); return; }
  if (!hint && cached === '1') setAvailable(true);
  else if (!hint) await idle();
  if (ui.user !== initialUser) return;
  try {
    const user = await currentUser();
    if (ui.user !== initialUser) return;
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
    if (ui.user !== initialUser) return;
    if (failure.code === 'ACCOUNT_CHANGED') return;
    if (failure.code === 'UNAVAILABLE') { setAvailable(false); return; }
    if (hint) {
      // 断网或服务出错：按本机标记先显示账号，同步引擎会报「等待联网」。
      ui.user = { ...profileFromHint(hint), createdAt: 0 };
      ui.verified = false;
      setAvailable(true);
      sync.start({ userId: hint.id }).catch(() => {});
    }
  }
}

function refreshCloudProfile() {
  if (profileRefresh || !ui.verified || ui.expired || !Number.isSafeInteger(ui.user?.profileRevision)) return profileRefresh;
  const account = captureAccountAction();
  if (!account) return null;
  profileRefresh = currentUser({ passive: true }).then(user => {
    if (!account.current(true)) return;
    if (!user) {
      ui.expired = true;
      scheduleRender();
      return;
    }
    if (user.id !== account.id || !(user.profileRevision > ui.user.profileRevision)) return;
    ui.user = user;
    scheduleRender();
  }).catch(() => {}).finally(() => { profileRefresh = null; });
  return profileRefresh;
}

function onStorage(event) {
  if (event.key === ACCOUNT_PROFILE_KEY) {
    if (ui.user) {
      ui.user = mergeUserProfile(ui.user);
      renderAll();
    }
    return;
  }
  if (event.key !== ACCOUNT_HINT_KEY) return;
  const hint = readAccountHint();
  if (ui.user && ui.user.id !== hint?.id) {
    ++accountSessionRevision;
    sync.stop();
    ui.user = null;
    ui.verified = false;
    ui.expired = false;
    closePopover();
    closeDialog();
    renderAll();
  }
  if (hint && (!ui.verified || !ui.user || ui.user.emailMasked !== hint.emailMasked)) {
    currentUser({ passive: true }).then(user => {
      if (!user || user.id !== hint.id || readAccountHint()?.id !== user.id) return;
      ui.user = user;
      ui.verified = true;
      ui.expired = false;
      setAvailable(true);
      connectSync({ interactive: false });
    }).catch(() => {});
  } else if (hint?.profileRevision > ui.user?.profileRevision) void refreshCloudProfile();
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
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshCloudProfile();
  });
  document.addEventListener('account:changed', refreshClaimCount);
  document.addEventListener('community:receipts-changed', refreshClaimCount);
  window.addEventListener('online', () => {
    if (ui.user && !ui.verified) void detect();
    else { scheduleRender(); void refreshCloudProfile(); }
  });
  window.addEventListener('offline', scheduleRender);
  // 「上次同步：N 分钟前」每分钟刷新一次
  setInterval(() => { if (ui.user) scheduleRender(); }, 60_000);
  await detect();
}

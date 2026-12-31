import { t as uiText, uiMsg, loadUiGroup } from './ui-language.js';
/* 账号常驻入口、会话与收藏同步。主站初始化后加载，本地版跳过。
   登录、个人资料和账号中心首次打开时再加载 Vue，沿用主站遮罩与历史管理。 */
import { esc } from './utils.js';
import { ATLAS_ICONS } from './icons.js';
import { toast } from './feedback.js';
import { bindOutsideDismiss, closeMask, topInteractionLayer } from './modal.js';
import { topHistoryLayerId } from './browser-history.js';
import { createAccountDialog } from './account-ui-dialog.js';
import { closeMoreMenu } from './ui.js';
import {
  ACCOUNT_HINT_KEY, currentUser, listAccountSubmissions, readAccountHint, readBoundCard, signOut,
} from './account-client.js';
import {
  ACCOUNT_PROFILE_KEY, AVATAR_PRESETS, avatarInitial, displayIdentity, findAvatarPreset, mergeUserProfile,
} from './account-profile.js';
import { favoritesSync } from './favorites-sync.js';
import { FAVORITES_ACCOUNT_SCOPE_KEY } from './favorites-library-core.js';
import { hideAccountLibrary } from './favorites-library-store.js';
import { refreshAccountSlots, setAccountSlotRenderer, submissionAccountState, updateSubmissionAccount } from './account-slots.js';
import { pendingClaimRecords } from '../community/owner-records.js';
import { syncStatusMeta, viewState } from './account-ui-state.js';
import { boundCards, boundThumbs, closeBoundCard, createBoundEntry, showBoundCard } from './bound-2026.js';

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

const AVAILABLE_KEY = 'fadian-account-available';
const ICONS = Object.freeze({
  user: ATLAS_ICONS.user,
  history: ATLAS_ICONS.history,
  submissions: ATLAS_ICONS.submissions,
  logout: ATLAS_ICONS.logout,
  edit: ATLAS_ICONS.edit,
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
};
let status = sync.status();
let renderQueued = false;
let submissionLogin = null;
let pendingClaims = 0;
let claimRevision = 0;
let connectRevision = 0;
let accountSessionRevision = 0;
let detectionRevision = 0;
let profileRefresh = null;
let boundEntry = createBoundEntry();

function currentState() { return viewState({ user: ui.user, expired: ui.expired, status }); }
function currentMeta() { return syncStatusMeta(currentState(), status, { online: globalThis.navigator?.onLine !== false }); }
function emailMasked() { return ui.user?.emailMasked || ui.lastEmail || readAccountHint()?.emailMasked || ''; }
// 卡面印账号名称，没起名的用默认名，不印邮箱。
function boundName() { return displayIdentity(activeProfile()).effectiveName; }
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

// 设置或收藏备份转入账号时直接替换顶层。先触发 history.back() 再开弹窗会让两者一起消失。
function fromPanel(id, tab) {
  const panel = document.getElementById(id);
  if (panel?.getAttribute('aria-busy') === 'true') { toast(uiText('请等当前操作完成后重试')); return; }
  const replace = !dialogs.active && topHistoryLayerId() === id;
  // 账号 → 备份 → 云端历史：下面已有账号层，只需收起备份。
  if (!replace && panel && !panel.hidden) closeMask(panel, { historyMode: dialogs.active ? 'back' : 'none' });
  const historyMode = replace ? 'replace' : 'push';
  if (tab && ui.user && !ui.expired) openAccount(tab, historyMode);
  else openLogin({ historyMode });
}

const dialogs = createAccountDialog({
  sync, capture: captureAccountAction, codexes: () => ui.getCodexes() || [],
  read() {
    const state = currentState();
    return {
      user: ui.user, state, tone: matrixTone(state), meta: currentMeta(), status,
      profile: activeProfile(), email: emailMasked(), uid: uidLabel(),
    };
  },
  dismissed() {
    submissionLogin?.resolve(submissionLogin.user);
    submissionLogin = null;
  },
  login: openLogin, afterLogin, account: openAccount, profile: openProfile,
  privacy: back => dialogs.open('privacy', { back }),
  snapshot(snapshot, account) {
    if (account.current()) dialogs.open('snapshot', { snapshot, account });
  },
  updateUser(user) {
    if (user.id !== ui.user?.id) return;
    ui.user = user;
    renderAll();
  },
  refreshProfile: refreshCloudProfile,
  connect: () => connectSync({ interactive: true }),
  requestLogout, logout: performLogout, finishAccount: finishLocalAccountAction,
  // 2026 合订本：没有卡时返回 null，概览里就不出现这一栏。
  async bound() {
    const account = captureAccountAction();
    const card = account && await readBoundCard({ expectedUserId: account.id });
    if (!card || !account.current()) return null;
    const cards = boundCards(card, boundName(), ui.user?.uid);
    return { ...card, cards, thumbs: () => boundThumbs(cards),
      open: (trigger, onShow) => showBoundCard(cards, { trigger, onShow, ready: account.current }) };
  },
});

export function openLogin({ email = '', historyMode } = {}) {
  closePopover();
  dialogs.open('login', { email }, historyMode);
}

function openSubmissionLogin() {
  if (submissionLogin) return submissionLogin.promise;
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  submissionLogin = { promise, resolve, user: null };
  openLogin();
  return promise;
}

async function afterLogin({ user }, interactive) {
  const hint = readAccountHint();
  if (hint && hint.id !== user.id) {
    hideAccountLibrary();
    clearAccountView();
    toast(uiText('登录账号已变化，请重新打开账号面板'), '!');
    return;
  }
  ++detectionRevision;
  ++accountSessionRevision;
  ui.user = user;
  ui.verified = true;
  ui.lastEmail = user.emailMasked;
  ui.lastUid = user.uid ?? null;
  ui.expired = false;
  setAvailable(true);
  renderAll();
  toast(uiMsg('已登录 {0}', user.emailMasked));
  if (submissionLogin && interactive) {
    submissionLogin.user = user;
    dialogs.close();
    interactive = false;
  }
  const account = captureAccountAction();
  await connectSync({ interactive });
  if (account) void boundEntry.signedIn({ user, name: boundName, current: account.current });
}

/* 只有本账号已关联过的库可自动同步。游客、旧库、空云端和只有夹子的库均须先选择。 */
async function connectSync({ interactive, fromMore = false }) {
  if (!ui.user) return;
  const userId = ui.user.id;
  const origin = dialogs.active;
  const originName = origin?.name;
  const layer = topInteractionLayer();
  const replacingMore = fromMore && topHistoryLayerId() === 'more-menu';
  const revision = ++connectRevision;
  const sameAccount = () => revision === connectRevision && ui.user?.id === userId && !ui.expired;
  const current = () => sameAccount() && (!fromMore || (!document.getElementById('moreMenu')?.hidden
    && (!replacingMore || topHistoryLayerId() === 'more-menu')))
    && (!interactive || (dialogs.active === origin && dialogs.active?.name === originName && topInteractionLayer() === layer));
  try {
    await sync.start({ userId });
    if (!current()) return;
    const status = sync.status();
    if (status.justSavedGuest) toast(uiText('游客收藏单独保存在本机，退出登录后可查看和导出'));
    if (!interactive) return;
    if (status.state !== 'unlinked') {
      if (fromMore) closeMoreMenu({ historyMode: 'back', focusButton: true });
      else dialogs.close();
      if (status.error) toast(status.error.message, '!');
      return;
    }
    const preview = await sync.previewLink({ userId });
    if (!current()) return;
    // 预览仍在等待时，菜单可以正常后退。只有真的打开了下个窗口才替换菜单记录。
    if (fromMore) closeMoreMenu({ historyMode: 'none', focusButton: true });
    openMerge(preview, replacingMore ? 'replace' : undefined);
  } catch (failure) {
    if (interactive && current()) {
      if (!fromMore) dialogs.close();
      toast(failure.message, '!');
    }
  }
}

function openMerge(preview, historyMode) {
  const account = captureAccountAction();
  if (account) dialogs.open('merge', { preview, account }, historyMode);
}

export function openAccount(tab = 'overview', historyMode) {
  closePopover();
  if (!ui.user) { openLogin({ historyMode }); return; }
  dialogs.open('account', { tab }, historyMode);
}

async function requestLogout({ current, account = captureAccountAction() } = {}) {
  if (!account?.current()) return;
  const dialog = dialogs.active;
  closePopover();
  const pending = await sync.pendingCount();
  if (!account.current() || dialogs.active !== dialog || (current && !current())) return;
  const warning = sync.status().error;
  const noteWarning = warning?.code === 'LONG_NOTE' ? warning.message : '';
  if (!pending && !noteWarning) { await performLogout(uiText('已退出登录，账号收藏保留在本机'), account); return; }
  if (current) return { account, pending, noteWarning };
  dialogs.open('logout', { account, pending, noteWarning, standalone: true });
}

async function performLogout(message, account, { all = false } = {}) {
  if (!account.current()) return false;
  try {
    await signOut({ all, expectedUserId: account.id }, { stillCurrent: account.current });
  } catch (failure) {
    if (!account.current(true)) return false;
    if (failure.code !== 'SIGNED_OUT') { toast(failure.message, '!'); return false; }
  }
  const finished = await finishLocalAccountAction(account);
  if (!finished) return false;
  if (finished.paused) toast(uiText('已退出登录，本机收藏已暂停读写。请释放浏览器空间后刷新。'), '!');
  else toast(message);
  return true;
}

async function finishLocalAccountAction(account, { deleting = false } = {}) {
  const stillCurrent = () => account.current(true);
  if (!stillCurrent()) return false;
  let result;
  try {
    result = await sync.unlink({ force: true, stillCurrent, expectedUserId: account.id, deleting });
  } catch { result = { paused: true }; }
  if (!stillCurrent()) return false;
  clearAccountView();
  return result?.guestRecovery || result?.paused ? result : true;
}

// 本页查询 /me 也可能换号，并不会收到自己的 storage 事件。旧窗口、同步任务和回执一起失效。
function clearAccountView(expired = false) {
  ++detectionRevision;
  ++connectRevision;
  ++accountSessionRevision;
  sync.stop();
  profileRefresh = null;
  status = { state: 'unlinked', pending: 0, lastSyncedAt: 0, error: null };
  ui.user = null;
  ui.verified = false;
  ui.expired = expired;
  if (!expired) { ui.lastEmail = ''; ui.lastUid = null; }
  closePopover();
  closeBoundCard();
  dialogs.close();
  renderAll();
}

export function openProfile({ back, historyMode } = {}) {
  closePopover();
  if (!ui.user) { openLogin({ historyMode }); return; }
  const account = captureAccountAction();
  if (!account) return;
  dialogs.open('profile', { account, back }, historyMode);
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
  anchor.innerHTML = ('\n    <button class="account-login-pill ui-press" type="button" data-login-pill>' + (ICONS.user) + '<span>' + uiText('登录') + '</span></button>\n    <button class="account-icon-btn ui-press" type="button" aria-haspopup="dialog" aria-controls="accountPopover" aria-expanded="false" aria-label="' + uiText('账号与同步') + '" title="' + uiText('账号与同步') + '" data-account-btn hidden>\n      ' + (ICONS.user) + '<i class="sync-dot" aria-hidden="true"></i>\n    </button>\n    <div id="accountPopover" class="account-popover" role="dialog" aria-label="' + uiText('账号概览') + '" hidden inert></div>');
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
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !popover || popover.hidden) return;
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
      target.textContent = uiText('同步中…');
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

// 这两个菜单会先于 Vue 出现。只更新可变内容，触发同步时不替换键盘焦点所在的按钮。
const lastMarkup = new WeakMap();
function paint(element, html) {
  if (lastMarkup.get(element) === html) return false;
  element.innerHTML = html;
  lastMarkup.set(element, html);
  return true;
}

function syncAction(state) {
  return state === 'expired' ? 'relogin' : state === 'unlinked' ? 'merge' : 'sync';
}

function renderPopover({ flashDone = false } = {}) {
  if (!popover) return;
  if (!popover.firstElementChild) popover.innerHTML = ('\n    <div class="ap-head">\n      <div class="ap-identity">\n        <button class="ap-profile-link ui-press" type="button" data-pop="profile" title="' + uiText('修改头像与名称') + '"></button>\n        <button class="ap-edit-btn ui-press" type="button" data-pop="profile" aria-label="' + uiText('编辑资料') + '" title="' + uiText('编辑资料') + '">' + (ICONS.edit) + '</button>\n      </div>\n      <div class="ap-sync-row">\n        <div class="ap-sync-info"></div>\n        <button class="ap-sync-btn ui-press" type="button"></button>\n      </div>\n    </div>\n    <div class="ap-list">\n      <button class="ap-item ui-press" type="button" data-pop="account">' + (ICONS.user) + '<span>' + uiText('我的账号') + '</span></button>\n      <button class="ap-item ui-press" type="button" data-pop="history">' + (ICONS.history) + '<span>' + uiText('云端历史') + '</span></button>\n      <button class="ap-item ui-press" type="button" data-pop="submissions" data-my-submissions-open>' + (ICONS.submissions) + '<span>' + uiText('我的投稿') + '</span><em data-claim-badge' + (pendingClaims ? '' : ' hidden') + '>' + uiMsg('{0} 篇待认领', pendingClaims) + '</em></button>\n    </div>\n    <div class="ap-foot">\n      <button class="ap-item is-muted ui-press" type="button" data-pop="logout">' + (ICONS.logout) + '<span>' + uiText('退出登录') + '</span></button>\n    </div>');

  const state = currentState();
  const meta = currentMeta();
  const profile = activeProfile();
  const id = displayIdentity(profile, emailMasked());
  paint(popover.querySelector('.ap-profile-link'), `
    ${avatarHtml(profile, { size: 'md' })}
    <span class="ap-id-copy">
      <span class="${id.hasCustomName || id.hasDefaultName ? 'ap-name' : 'ap-email'}">${esc(id.primary)}</span>
      <small class="ap-id-sub">${esc([id.secondary, uidLabel() || uiText('邮箱账号')].filter(Boolean).join(' · '))}</small>
    </span>`);
  popover.querySelector('.ap-sync-row').className = 'ap-sync-row is-' + matrixTone(state);
  paint(popover.querySelector('.ap-sync-info'), syncMatrixHtml(state) +
    `<div class="ap-sync-copy"><b>${esc(meta.title)}</b><small>${esc(meta.sub)}</small></div>`);
  const button = popover.querySelector('.ap-sync-btn');
  const done = flashDone && state === 'synced';
  button.dataset.pop = syncAction(state);
  button.disabled = state === 'syncing';
  button.classList.toggle('is-done', done);
  button.textContent = done ? uiText('✓ 已更新') : ({
    expired: uiText('重新登录'), unlinked: uiText('选择'), syncing: uiText('同步中…'), error: uiText('重试'),
  }[state] || uiText('立即同步'));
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
    const label = id.effectiveName ? uiMsg('{0} · 账号与同步', id.effectiveName) : uiText('账号与同步');
    iconButton.title = label;
    iconButton.setAttribute('aria-label', label);
    const dotClass = 'sync-dot' + ({ syncing: ' is-syncing', pending: ' is-pending', unlinked: ' is-pending', error: ' is-error', expired: ' is-expired' }[state] || '');
    paint(iconButton, `${hasVisual ? avatarMarkup : ICONS.user}<i class="${dotClass}" aria-hidden="true"></i>`);
  }
  if (!signedIn) {
    closePopover();
    popover.replaceChildren();
    paint(iconButton, ICONS.user + '<i class="sync-dot" aria-hidden="true"></i>');
    iconButton.title = uiText('账号与同步');
    iconButton.setAttribute('aria-label', iconButton.title);
    iconButton.classList.remove('has-avatar');
  } else if (!popover.hidden) renderPopover();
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
  moreGroup.setAttribute('aria-label', uiText('账号'));
  moreGroup.hidden = true;
  menu.prepend(moreGroup);
  moreGroup.addEventListener('click', event => {
    const target = event.target.closest('[data-more]');
    if (!target) return;
    const action = target.dataset.more;
    if (action === 'merge') { void connectSync({ interactive: true, fromMore: true }); return; }
    const historyMode = topHistoryLayerId() === 'more-menu' ? 'replace' : 'push';
    closeMoreMenu({ historyMode: action === 'sync' ? 'back' : 'none', focusButton: true });
    document.getElementById('moreBtn')?.focus({ preventScroll: true });
    if (action === 'login' || action === 'relogin') openLogin({ historyMode });
    else if (action === 'profile') openProfile({ historyMode });
    else if (action === 'account') openAccount('overview', historyMode);
    else if (action === 'sync') sync.syncNow();
  });
}

function renderMoreGroup() {
  if (!moreGroup) return;
  moreGroup.hidden = !ui.available;
  if (!ui.available) return;
  if (!ui.user && !ui.expired) {
    if (moreGroup.querySelector('[data-more="login"]')) return;
    moreGroup.innerHTML = ('\n      <div class="more-account-card">\n        <div class="more-account-card-top"><b class="is-plain">' + uiText('账号与云同步') + '</b></div>\n        <small>' + uiText('登录后同步收藏与管理投稿。') + '</small>\n        <div class="more-account-card-actions is-single"><button class="panel-action is-primary is-sm" type="button" data-more="login">' + uiText('登录') + '</button></div>\n      </div>');
    return;
  }
  const state = currentState();
  const meta = currentMeta();
  if (!moreGroup.querySelector('.more-account-id')) moreGroup.innerHTML = ('\n    <div class="more-account-card">\n      <div class="more-account-card-top">\n        <button class="more-account-id ui-press" type="button" data-more="profile" title="' + uiText('修改头像与名称') + '"></button>\n        <span class="ap-tag"></span>\n      </div>\n      <div class="more-account-sync">\n        <span class="more-account-card-state"></span>\n        <button class="more-account-sync-btn ui-press" type="button"></button>\n      </div>\n      <small></small>\n      <div class="more-account-card-actions">\n        <button class="panel-action is-sm" type="button" data-more="account">' + uiText('我的账号') + '</button>\n        <button class="panel-action is-sm" type="button" data-more="submissions" data-my-submissions-open>' + uiText('我的投稿') + '<span data-claim-badge' + (pendingClaims ? '' : ' hidden') + '>' + uiMsg('{0} 篇待认领', pendingClaims) + '</span></button>\n      </div>\n    </div>');
  const profile = activeProfile();
  const id = displayIdentity(profile, emailMasked());
  paint(moreGroup.querySelector('.more-account-id'), `
    ${avatarHtml(profile, { size: 'sm' })}
    <span class="more-account-id-copy">
      <b${id.hasCustomName || id.hasDefaultName ? ' class="is-plain"' : ''}>${esc(id.primary)}</b>
      ${id.secondary ? `<em>${esc(id.secondary)}</em>` : ''}
    </span>`);
  const uid = moreGroup.querySelector('.ap-tag');
  uid.textContent = uidLabel();
  uid.hidden = !uid.textContent;
  moreGroup.querySelector('.more-account-sync').className = 'more-account-sync is-' + matrixTone(state);
  paint(moreGroup.querySelector('.more-account-card-state'),
    (meta.loader ? '<span class="ui-loader" aria-hidden="true"></span>' : microMatrixHtml(state)) + '<span>' + esc(meta.title) + '</span>');
  const button = moreGroup.querySelector('.more-account-sync-btn');
  button.dataset.more = syncAction(state);
  button.classList.toggle('is-primary', button.dataset.more !== 'sync');
  button.textContent = ({ expired: uiText('重登'), unlinked: uiText('合并'), error: uiText('重试') })[state] || uiText('同步');
  moreGroup.querySelector('.more-account-card > small').textContent = meta.sub;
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
    el.dataset.compactLabel = state === 'guest' ? uiText('未同步') : meta.title;
    el.setAttribute('aria-label', meta.pillText);
    el.title = meta.pillText;
    el.innerHTML = `${meta.loader ? '<span class="ui-loader" aria-hidden="true"></span>' : microMatrixHtml(state)}<span>${esc(meta.pillText)}</span>`;
    el.onclick = () => pillAction(currentState())();
  } else if (name === 'history-btn') {
    el.hidden = !(show && ui.user);
    bindOnce(el, () => openAccount('history'));
  } else if (name === 'empty-login') {
    el.hidden = !(show && !ui.user);
    bindOnce(el, () => openLogin());
  } else if (name === 'empty-note') {
    // 登录后由收藏页顶部的同步按钮显示实际状态。
    el.hidden = Boolean(show && ui.user);
    el.textContent = !show ? el.dataset.accountFallback || ''
      : ui.user ? '' : uiText('未登录时收藏保存在当前浏览器。登录后可跨设备同步收藏。');
  } else if (name === 'backup-cloud') {
    el.hidden = !show;
    if (!show) return;
    const meta = currentMeta();
    const tone = matrixTone(ui.user ? state : 'guest');
    const id = displayIdentity(activeProfile(), emailMasked());
    if (!paint(el, ('\n      <section class="acct-slot-bar is-' + (tone) + '">\n        <div class="acct-slot-lead">\n          ' + (syncMatrixHtml(ui.user ? state : 'guest')) + '\n          <div class="acct-slot-copy">\n            <h3>' + uiText('账号云端同步') + '</h3>\n            <p>' + (ui.user ? `${esc(id.primary)} · ${esc(meta.title)}（${esc(meta.sub)}）` : uiText('登录后可跨设备同步收藏。')) + '</p>\n            ' + (ui.user && status.guestSaved ? ('<p>' + uiText('这里只备份当前账号。游客收藏单独保存在本机，退出登录后可查看和导出。') + '</p>') : '') + '\n          </div>\n        </div>\n        ' + (ui.user
          ? ('<button class="panel-action is-sm" type="button" data-backup-history>' + uiText('查看云端历史') + '</button>')
          : ('<button class="panel-action is-primary is-sm" type="button" data-backup-login>' + uiText('登录同步') + '</button>')) + '\n      </section>'))) return;
    el.querySelector('[data-backup-history]')?.addEventListener('click', () => fromPanel('favoritesBackupPanel', 'history'));
    el.querySelector('[data-backup-login]')?.addEventListener('click', () => fromPanel('favoritesBackupPanel'));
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
    if (!paint(el, `
      <div class="acct-slot-bar is-${tone} account-settings-summary">
        <div class="acct-slot-lead">
          ${leadVisual}
          <div class="acct-slot-copy">
            <h3${signedIn && !id.hasCustomName && !id.hasDefaultName ? ' class="is-mono"' : ''}>${signedIn ? esc(id.primary) : uiText('登录账号')}</h3>
            <p>${signedIn ? `${uidLabel() ? esc(uidLabel()) + ' · ' : ''}${esc(meta.title)} · ${esc(meta.sub)}` : uiText('跨设备同步收藏与管理共创投稿')}</p>
          </div>
        </div>
        <button class="panel-action is-sm${signedIn ? '' : ' is-primary'}" type="button" data-settings-account>${signedIn ? uiText('管理') : uiText('登录')}</button>
      </div>`)) return;
    el.querySelector('[data-settings-account]').addEventListener('click', () => fromPanel('settings', 'overview'));
  } else if (name === 'settings-note') {
    el.hidden = !show;
  }
}

function renderAll() {
  renderQueued = false;
  const confirmed = ui.available && ui.verified && !ui.expired ? ui.user : null;
  if (submissionAccountState().user?.id !== confirmed?.id) pendingClaims = 0;
  updateSubmissionAccount(ui.available, confirmed, openSubmissionLogin, openProfile);
  renderAnchor();
  renderMoreGroup();
  dialogs.active?.view?.refresh();
  refreshAccountSlots();
}

async function refreshClaimCount() {
  const revision = ++claimRevision;
  const user = submissionAccountState().user;
  let count = 0;
  if (user && pendingClaimRecords([]).length) {
    try {
      const rows = await listAccountSubmissions({ expectedUserId: user.id, keysOnly: true });
      count = pendingClaimRecords(rows).length;
    } catch { /* 查询失败时隐藏未确认的篇数；「我的投稿」可重新查询。 */ }
  }
  if (revision !== claimRevision) return;
  pendingClaims = count;
  for (const badge of document.querySelectorAll('[data-claim-badge]')) {
    badge.hidden = !count;
    badge.textContent = uiMsg('{0} 篇待认领', count);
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

async function restoreUser(user) {
  void loadUiGroup('account');
  if (ui.user && ui.user.id !== user.id) clearAccountView();
  ui.user = user;
  ui.verified = true;
  ui.expired = false;
  ui.lastEmail = user.emailMasked || '';
  ui.lastUid = user.uid ?? null;
  setAvailable(true);
  const account = captureAccountAction();
  if (account) void boundEntry.offer({ user, name: boundName, current: account.current });
  await connectSync({ interactive: false });
}

async function restoreGuest(expired) {
  if (readAccountHint()) return;
  boundEntry.skip();
  if (ui.user) clearAccountView(expired);
  else ui.expired = expired;
  try { await sync.enterGuest(); }
  catch (error) { if (!readAccountHint()) toast(error.message, '!'); }
  scheduleRender();
}

async function detect({ passive = false } = {}) {
  const revision = ++detectionRevision;
  const hint = readAccountHint();
  if (hint) {
    // 恢复会话时就可能显示云同步错误。无需等账号面板打开，也不阻塞同步。
    void loadUiGroup('account');
    ui.lastEmail = hint.emailMasked || '';
    ui.lastUid = hint.uid ?? null;
  }
  const initialUser = ui.user;
  let cached = null;
  try { cached = sessionStorage.getItem(AVAILABLE_KEY); } catch {}
  // 可用性只控制入口；浏览器可能保留会话 Cookie 而没有保存本机账号标记。
  if (!hint && cached === '0') { setAvailable(false); await restoreGuest(false); return; }
  if (!hint && cached === '1') setAvailable(true);
  else if (!hint) await idle();
  if (revision !== detectionRevision || ui.user !== initialUser) return;
  try {
    const user = await currentUser({ passive });
    if (revision !== detectionRevision || ui.user !== initialUser) return;
    setAvailable(true);
    if (user) await restoreUser(user);
    else await restoreGuest(Boolean(hint));
  } catch (failure) {
    if (revision !== detectionRevision || ui.user !== initialUser) return;
    boundEntry.skip();
    if (failure.code === 'ACCOUNT_CHANGED') return;
    if (failure.code === 'UNAVAILABLE') { setAvailable(false); return; }
    if (hint && readAccountHint()?.id === hint.id) {
      // 离线提示只能沿用已打开的本机库，不能解封其它账号的暂存库。联网后重新核验。
      setAvailable(true);
      if (!sync.isLinked(hint.id)) return;
      ui.user = { ...profileFromHint(hint), createdAt: 0 };
      ui.verified = false;
      sync.start({ userId: hint.id, resumeOnly: true }).catch(() => {});
    }
  }
}

function refreshCloudProfile() {
  if (profileRefresh || !ui.verified || ui.expired) return profileRefresh;
  const account = captureAccountAction();
  if (!account) return null;
  const revision = accountSessionRevision;
  const request = currentUser({ passive: true }).then(user => {
    if (revision !== accountSessionRevision || ui.user?.id !== account.id) return;
    if (!user) return restoreGuest(true);
    if (user.id !== account.id) {
      const hint = readAccountHint();
      if (!hint || hint.id === user.id) return restoreUser(user);
      hideAccountLibrary();
      clearAccountView();
      return;
    }
    if (!account.current() || !(user.profileRevision > ui.user.profileRevision)) return;
    ui.user = user;
    scheduleRender();
  }).catch(() => {}).finally(() => { if (profileRefresh === request) profileRefresh = null; });
  profileRefresh = request;
  return request;
}

function onStorage(event) {
  if (event.key === ACCOUNT_PROFILE_KEY) {
    if (ui.user) {
      ui.user = mergeUserProfile(ui.user);
      renderAll();
    }
    return;
  }
  if (event.key === FAVORITES_ACCOUNT_SCOPE_KEY) {
    // 另一页确认首次关联时，本页已经打开的旧预览立即作废。
    if (ui.user && ui.verified && !ui.expired && status.state === 'unlinked'
        && readAccountHint()?.id === ui.user.id && sync.isLinked(ui.user.id)) {
      if (['merge', 'snapshot'].includes(dialogs.active?.name)) dialogs.close();
      void connectSync({ interactive: false });
    }
    return;
  }
  if (event.key !== null && event.key !== ACCOUNT_HINT_KEY) return;
  const hint = readAccountHint();
  if ((ui.user && ui.user.id !== hint?.id) || (event.newValue === null && (ui.user || ui.expired))) clearAccountView();
  if (hint && (!ui.verified || !ui.user || ui.user.emailMasked !== hint.emailMasked)) {
    void detect({ passive: true });
  } else if (hint?.profileRevision > ui.user?.profileRevision) void refreshCloudProfile();
}

export async function setupAccountUi({ getCodexes, entry } = {}) {
  if (ui.started || document.body.classList.contains('local-edition')) return;
  ui.started = true;
  if (typeof getCodexes === 'function') ui.getCodexes = getCodexes;
  boundEntry = createBoundEntry(entry);
  ensureAnchor();
  ensureMoreGroup();
  setAccountSlotRenderer(renderSlot);
  sync.subscribe(next => {
    if (next.state === 'signed-out' && ui.user) clearAccountView(true);
    status = next;
    scheduleRender();
  });
  window.addEventListener('storage', onStorage);
  const resume = () => {
    const hint = readAccountHint();
    if (ui.user && status.error?.code === 'HINT_REQUIRED') {
      void detect({ passive: true });
      return;
    }
    if (ui.user && ui.user.id !== hint?.id) clearAccountView();
    if (!ui.verified && hint) void detect({ passive: true });
    else { scheduleRender(); void refreshCloudProfile(); }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resume(); });
  window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
  document.addEventListener('account:changed', refreshClaimCount);
  document.addEventListener('community:receipts-changed', refreshClaimCount);
  window.addEventListener('online', resume);
  window.addEventListener('offline', scheduleRender);
  // 「上次同步：N 分钟前」每分钟刷新一次
  setInterval(() => { if (ui.user) scheduleRender(); }, 60_000);
  await detect();
}

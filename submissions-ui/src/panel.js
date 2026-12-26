import { computed, nextTick, reactive, shallowReactive, shallowRef, watch } from 'vue';
import { listAccountSubmissions, readAccountHint } from '@site/app/account-client.js';
import { loginForSubmissions, submissionAccountState } from '@site/app/account-slots.js';
import { forgetOwnedRecord, readOwnedRecords } from '@site/app/local-ownership.js';
import { animateUi } from '@site/app/ui-motion.js';
import { COMMUNITY_SUBMISSIONS_KEY } from '@site/community/dialog-shared.js';
import {
  forgetOwnerRecord, ownerAction, ownerRecords, pendingClaimRecords, saveOwnerRecord,
} from '@site/community/owner-records.js';
import { filterItems, legacyLinks, makeItem, mergeRecords, statusCounts } from './model.js';
import { createActions } from './actions.js';

const filters = () => ({ filter: '', zone: '', query: '', sort: 'newest' });
// 账号确认、本机凭据查询迟迟没有结果时，最多等这么久就先显示已有的内容。
const ACCOUNT_WAIT_MS = 6000;
const STATUS_WAIT_MS = 4000;
const emptyCatalog = () => ({ entries: new Map(), likesEnabled: true, zoneOpen: false, nsfwVisible: false });

export function createPanel(root, bridge) {
  // 已有站点模块仍是凭据、会话和公开记录的唯一来源。只在打开或收到通知时取快照。
  const p = reactive({
    ...filters(), active: false, account: shallowRef({}), catalog: shallowRef(emptyCatalog()),
    legacy: shallowRef([]), receipts: shallowRef(new Map()), cloud: shallowRef(null), cloudError: '',
    statuses: shallowReactive(new Map()), busy: new Map(), refreshing: false, claiming: false, report: [],
    message: '', tone: '', drawerId: '', previewIndex: 0, preview: shallowRef(null), opening: '',
    editor: null, confirm: '', flashes: new Map(), appeals: new Map(),
    // 有账号的等第一轮读完再一次显示，免得先闪出一批本机凭据；没登录的直接显示本机记录。
    // resolving：这台浏览器登录过，账号还没确认。settled：本次打开的第一轮已读完。
    resolving: false, settled: false,
    loading: computed(() => p.resolving || Boolean(p.account.user && !p.settled)),
    rows: computed(() => p.loading ? [] : mergeRecords(p.legacy, p.receipts, p.cloud)),
    items: computed(() => p.rows.filter(row => row.ownerToken || row.accountOwned)
      .map(row => makeItem(row, p.statuses, p.catalog, Boolean(p.account.user)))),
    current: computed(() => p.drawerId ? p.items.find(it => it.row.id === p.drawerId) : null),
    counts: computed(() => statusCounts(p.items, Boolean(p.account.user))),
    visible: computed(() => filterItems(p.items, p)),
    oldLinks: computed(() => legacyLinks(p.rows, p.filter, p.catalog.entries)),
    hasFilter: computed(() => Boolean(p.filter || p.zone || p.query.trim())),
    pending: computed(() => {
      if (p.loading || !p.cloud || !p.account.user) return [];
      return pendingClaimRecords(p.cloud, p.receipts);
    }),
  });

  let session = 0, revision = 0, previewRead = 0, accountTimer;
  let opener;
  const currentSession = () => session;
  const active = token => p.active && token === session && p.account.user?.id === submissionAccountState().user?.id;
  const notify = (text = '', tone = '') => { p.message = text; p.tone = tone; };
  const focus = async (selector, fallback = '[data-owner-filter][aria-pressed="true"]') => {
    const id = session;
    await nextTick();
    if (!active(id) || root.inert) return;
    (root.querySelector(selector) || root.querySelector(fallback))?.focus({ preventScroll: true });
  };

  function syncCatalog() {
    p.catalog = bridge.catalog();
    if (!p.catalog.zoneOpen) p.zone = '';
    if (!p.catalog.likesEnabled) p.sort = 'newest';
  }
  function readLocal() {
    p.legacy = readOwnedRecords(COMMUNITY_SUBMISSIONS_KEY);
    p.receipts = ownerRecords();
  }
  function clearDrawer() {
    previewRead++;
    p.drawerId = '';
    p.preview = null;
    p.previewIndex = 0;
    p.editor = null;
    p.confirm = '';
  }
  function closeDrawer() {
    if (p.busy.has(p.drawerId)) return;
    const id = p.drawerId;
    clearDrawer();
    const target = opener;
    void nextTick(() => {
      if (!p.active || p.drawerId) return;
      if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true });
      else if (id) void focus('[data-ms-drawer="' + CSS.escape(id) + '"]');
    });
  }
  function select(item, trigger) {
    const id = item.row.id;
    if (p.drawerId !== id) {
      clearDrawer();
      opener = trigger;
      p.drawerId = id;
      p.previewIndex = item.publicEntry?.coverIndex || 0;
    }
  }
  function openDrawer(item, trigger) {
    select(item, trigger);
    void focus('[data-ms-drawer-close]');
    void loadPreview();
  }

  // 仅取当前抽屉待审核稿的预览。离开、切号或进入编辑时，旧的预读不能覆盖新数据。
  async function loadPreview() {
    const item = p.current;
    if (item?.status !== 'pending' || item.hidden || p.editor) return;
    const id = ++previewRead;
    try {
      const data = await ownerAction(item.row, 'draft');
      if (id === previewRead && p.current?.status === data.status && !p.editor) p.preview = data;
    } catch { /* 预读失败不影响查看基本状态和管理操作。 */ }
  }

  function drop(id) {
    forgetOwnerRecord(id);
    forgetOwnedRecord(COMMUNITY_SUBMISSIONS_KEY, id);
    p.statuses.delete(id);
    if (p.cloud) p.cloud = p.cloud.filter(row => row.id !== id);
    readLocal();
    if (p.drawerId === id) { clearDrawer(); void focus('[data-owner-filter][aria-pressed="true"]'); }
  }

  function invalidateRead() {
    revision++;
    p.refreshing = false;
  }

  async function refreshStatus(announce = false) {
    if (!p.active || p.resolving || p.refreshing || p.claiming || p.busy.size) return;
    const version = ++revision, token = session, userId = p.account.user?.id;
    const valid = () => version === revision && active(token);
    p.refreshing = true;
    if (announce) notify();
    p.cloudError = '';
    readLocal();
    let statusTimer;
    try {
      if (userId) {
        try {
          const rows = await listAccountSubmissions({ expectedUserId: userId });
          if (!valid()) return;
          p.cloud = rows;
        } catch (error) {
          if (!valid()) return;
          p.cloudError = error.message;
        }
      }
      statusTimer = setTimeout(() => { if (valid()) p.settled = true; }, STATUS_WAIT_MS);
      const linked = new Set((p.cloud || []).map(row => row.id));
      const queue = [...p.receipts.values()].filter(row => !linked.has(row.id));
      const gone = [];
      let failed = false;
      async function next() {
        while (valid() && queue.length) {
          const row = queue.shift();
          try {
            const status = await ownerAction(row, 'status');
            // 校验必须在清理凭据之前，过期的 GONE 或 dismissed 也不能修改本机。
            if (!valid()) return;
            if (status.dismissed) { drop(row.id); continue; }
            if (status.status === 'withdrawn' && row.thumbnail) saveOwnerRecord({ ...row, thumbnail: '' });
            p.statuses.set(row.id, status);
          } catch (error) {
            if (!valid()) return;
            if (error.code === 'GONE') {
              drop(row.id);
              gone.push(row.title || '未命名投稿');
            } else {
              failed = true;
              if (!p.statuses.has(row.id)) p.statuses.set(row.id, { error: '状态暂不可用' });
            }
          }
        }
      }
      await Promise.all([next(), next(), next()]);
      if (!valid()) return;
      if (gone.length) notify(gone.map(title => '《' + title + '》').join('') + '已被永久删除，已从列表移除');
      else if (announce && failed) notify('部分投稿状态暂不可用，请稍后重试', 'warn');
      else if (announce && !p.cloudError && !p.message) notify('已刷新投稿状态', 'ok');
    } finally {
      clearTimeout(statusTimer);
      if (valid()) { p.refreshing = false; p.settled = true; }
    }
  }

  function refresh(catalogOnly = false) {
    if (!p.active) return;
    syncCatalog();
    if (!catalogOnly && (p.account.user || p.receipts.size)) void refreshStatus();
  }

  function reset() {
    session++;
    clearTimeout(accountTimer);
    p.resolving = p.settled = false;
    invalidateRead();
    clearDrawer();
    opener = null;
    p.cloud = null;
    p.report = [];
    p.cloudError = p.opening = '';
    p.claiming = false;
    p.statuses.clear();
    p.flashes.clear();
    p.appeals.clear();
    notify();
  }

  function accountChanged() {
    const account = submissionAccountState();
    const changed = p.resolving || account.user?.id !== p.account.user?.id;
    if (changed) reset();
    p.account = account;
    if (changed) void refreshStatus();
  }

  function open() {
    reset();
    Object.assign(p, filters());
    p.active = true;
    p.account = submissionAccountState();
    syncCatalog();
    if (!p.account.available && readAccountHint()) {
      p.resolving = true;
      accountTimer = setTimeout(accountChanged, ACCOUNT_WAIT_MS);
    } else void refreshStatus();
  }
  function close() {
    p.active = false;
    reset();
    p.catalog = emptyCatalog();
    p.account = {};
    p.receipts = new Map();
    p.legacy = [];
  }
  function setFilter(value) {
    if (p.filter === value) return;
    p.filter = value;
    animateUi(root.querySelector('.my-submissions-list'), [{ opacity: .65 }, { opacity: 1 }]);
  }
  async function showEntry(id) {
    if (p.opening) return;
    const token = session;
    p.opening = id;
    try { await bridge.showEntry(id); }
    finally { if (active(token)) p.opening = ''; }
  }

  async function login() {
    const token = session;
    try { await loginForSubmissions(); }
    catch (error) { if (active(token)) notify(error.message, 'error'); }
  }

  watch(() => p.current, (item, previous) => {
    if (!p.drawerId) return;
    if (!item) { clearDrawer(); return; }
    if (previous?.row.id === item.row.id && previous.status !== item.status) {
      p.preview = null;
      previewRead++;
      if (item.status === 'pending') void loadPreview();
    }
  });

  const actions = createActions({
    root, p, active, currentSession, focus, notify, select, invalidateRead, drop, openEdit: bridge.openEdit,
    readLocal, refreshStatus, loadPreview, cancelPreview: () => { previewRead++; },
  });
  function back() {
    if (!p.drawerId) return false;
    if (p.editor || p.confirm) actions.cancel();
    else closeDrawer();
    return true;
  }
  return {
    p, bridge, open, close, refresh, syncCatalog, accountChanged, back, login, ...actions,
    refreshStatus, setFilter, clearFilters: () => Object.assign(p, filters()), openDrawer, closeDrawer, showEntry,
  };
}

import { t as uiText } from '@site/app/ui-language.js';
import { computed, nextTick, reactive, ref, shallowReactive, shallowRef, watch } from 'vue';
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
    resolving: false, settled: false, slow: false, cloudPending: false,
    loading: computed(() => p.resolving || Boolean(p.account.user && !p.settled)),
    rows: computed(() => p.loading ? [] : mergeRecords(p.legacy, p.receipts, p.cloud)),
    items: computed(() => p.rows.filter(row => row.ownerToken || row.accountOwned)
      .map(row => makeItem(row, p.statuses, p.catalog, Boolean(p.account.user && p.cloud && !p.cloudError)))),
    current: computed(() => p.drawerId ? p.items.find(it => it.row.id === p.drawerId) : null),
    counts: computed(() => statusCounts(p.items, Boolean(p.account.user))),
    visible: computed(() => filterItems(p.items, p)),
    oldLinks: computed(() => legacyLinks(p.rows, p.filter, p.catalog.entries)),
    hasFilter: computed(() => Boolean(p.filter || p.zone || p.query.trim())),
    pending: computed(() => {
      if (p.loading || p.cloudPending || p.cloudError || !p.cloud || !p.account.user) return [];
      return pendingClaimRecords(p.cloud, p.receipts);
    }),
  });

  let session = 0, revision = 0, previewRead = 0, accountTimer, statusTimer, readController, firstDeadline;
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
  }

  // 仅取当前抽屉待审核稿的预览。离开、切号或进入编辑时，旧的预读不能覆盖新数据。
  // 同一篇待审稿保存后状态可能不变，保存回执和外部版本变化共用一个失效入口。
  const previewEpoch = ref(0);
  const previewKey = computed(() => {
    const item = p.current;
    return item?.status === 'pending' && !item.hidden
      ? JSON.stringify([item.row.id, item.mine?.previewVersion, previewEpoch.value]) : '';
  });
  async function loadPreview() {
    const item = p.current;
    const key = previewKey.value;
    if (!key || p.editor) return;
    const id = ++previewRead, token = session;
    try {
      const data = await ownerAction(item.row, 'draft');
      if (active(token) && id === previewRead && key === previewKey.value && !p.editor &&
          (!data.id || data.id === item.row.id) && data.status === 'pending' && (!data.nsfw || p.catalog.nsfwVisible)) {
        p.preview = data;
      }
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
    clearTimeout(statusTimer);
    readController?.abort();
    readController = null;
    p.refreshing = p.slow = p.cloudPending = false;
  }

  async function refreshStatus(announce = false) {
    if (announce && p.slow) invalidateRead();
    if (!p.active || p.resolving || p.refreshing || p.claiming || p.busy.size) return;
    const version = ++revision, token = session, userId = p.account.user?.id;
    const valid = () => version === revision && active(token);
    readController = new AbortController();
    const { signal } = readController;
    p.refreshing = true;
    p.cloudPending = Boolean(userId);
    if (announce) notify();
    p.cloudError = '';
    readLocal();
    const gone = [];
    let linked = new Set((p.cloud || []).map(row => row.id));
    let localTask, failed = false;
    function readReceipts() {
      if (localTask) return localTask;
      const queue = [...p.receipts.values()].filter(row => !linked.has(row.id));
      async function next() {
        while (valid() && queue.length) {
          const row = queue.shift();
          if (linked.has(row.id)) continue;
          try {
            const status = await ownerAction(row, 'status', {}, { signal });
            // 校验必须在清理凭据之前，过期的 GONE 或 dismissed 也不能修改本机。
            if (!valid()) return;
            if (linked.has(row.id)) continue;
            if (status.dismissed) { drop(row.id); continue; }
            if (status.status === 'withdrawn' && row.thumbnail) saveOwnerRecord({ ...row, thumbnail: '' });
            p.statuses.set(row.id, status);
          } catch (error) {
            if (!valid()) return;
            if (linked.has(row.id)) continue;
            if (error.code === 'GONE') {
              drop(row.id);
              gone.push(row.title || uiText('未命名投稿'));
            } else {
              failed = true;
              if (!p.statuses.has(row.id)) p.statuses.set(row.id, { error: uiText('状态暂不可用') });
            }
          }
        }
      }
      localTask = Promise.all([next(), next(), next()]);
      return localTask;
    }
    // 账号首尾页和本机回执共用同一个等待期限。超时先显示本机稿，云端到达后仍按 ID 合并。
    const wait = p.settled ? STATUS_WAIT_MS : Math.max(0, Math.min(STATUS_WAIT_MS, firstDeadline - Date.now()));
    statusTimer = setTimeout(() => {
      if (!valid()) return;
      p.settled = p.slow = true;
      void readReceipts();
    }, wait);
    try {
      if (userId) {
        try {
          const rows = await listAccountSubmissions({ expectedUserId: userId, signal });
          if (!valid()) return;
          linked = new Set(rows.map(row => row.id));
          p.cloud = rows;
        } catch (error) {
          if (!valid()) return;
          p.cloudError = error.message;
        }
        p.cloudPending = false;
      }
      await readReceipts();
      if (!valid()) return;
      if (gone.length) notify(gone.map(title => '《' + title + '》').join('') + uiText('已被永久删除，已从列表移除'));
      else if (announce && failed) notify(uiText('部分投稿状态暂不可用，请稍后重试'), 'warn');
      else if (announce && !p.cloudError && !p.message) notify(uiText('已刷新投稿状态'), 'ok');
    } finally {
      if (valid()) {
        clearTimeout(statusTimer);
        readController = null;
        p.refreshing = p.slow = false;
        p.settled = true;
      }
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
    if (changed && !p.resolving) firstDeadline = Date.now() + ACCOUNT_WAIT_MS;
    if (changed) reset();
    p.account = account;
    if (changed) void refreshStatus();
  }

  function open() {
    reset();
    firstDeadline = Date.now() + ACCOUNT_WAIT_MS;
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

  watch(() => p.current, item => {
    if (p.drawerId && !item) clearDrawer();
  });
  watch(previewKey, key => {
    previewRead++;
    p.preview = null;
    if (key) void loadPreview();
  });

  const actions = createActions({
    root, p, active, currentSession, focus, notify, select, invalidateRead, drop, syncCatalog, openEdit: bridge.openEdit,
    readLocal, refreshStatus, loadPreview, cancelPreview: () => { previewRead++; },
    invalidatePreview: () => { previewEpoch.value++; },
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

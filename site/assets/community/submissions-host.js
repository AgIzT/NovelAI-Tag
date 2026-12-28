// 主站负责历史、遮罩、分级与词条路由，Vue 只管理挂载点内部的 DOM 和交互。
import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, openMask, trapFocus } from '../app/modal.js';
import { isEntryNsfw, isR18gEntry } from '../app/access.js';
import { COMMUNITY_REFRESH_MS, communitySource } from '../app/community-codex.js';
import { state } from '../app/state.js';

let mask, view, timer;
let session = 0;
const visible = () => mask?.classList.contains('show');

export function initMySubmissions({ mount, getEntries, openEntry, openSubmit, openEdit }) {
  if (mask?.isConnected) return;
  const root = document.createElement('div');
  root.id = 'mySubmissionsPanel';
  root.className = 'community-mask community-action-mask';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'mySubmissionsTitle');

  function catalog() {
    const features = communitySource.peek()?.communityFeatures;
    const zoneOpen = features?.nsfwZone === true;
    const nsfwVisible = zoneOpen && state.allowNsfw;
    return {
      entries: new Map(getEntries().map(entry => [String(entry.id), entry])),
      likesEnabled: features?.likes !== false, zoneOpen, nsfwVisible,
      canPreview: entry => !isR18gEntry(entry) && (nsfwVisible || (!isEntryNsfw(entry) && !entry.nsfw
        && !(entry.path || []).some(part => /nsfw|r18/i.test(part)))),
    };
  }

  view = mount(root, {
    catalog, openEdit,
    openSubmit: openSubmit && (trigger => {
      const current = session;
      return openSubmit(trigger, () => current === session && visible());
    }),
    close: () => closeMask(root),
    bindDrawer: (scrim, dismiss) => bindBackdropDismiss(scrim, dismiss),
    async showEntry(id) {
      const entry = getEntries().find(item => String(item.id) === id);
      if (!entry || !visible()) return;
      const current = session;
      // 路由在分级未放行时返回 false，保留弹窗。成功后它已经消费了这一层历史。
      const opened = await openEntry(entry, { consumeLayer: true });
      if (current === session && opened !== false) closeMask(root, { historyMode: 'none' });
    },
  });
  mask = root;
  document.body.appendChild(root);
  bindBackdropDismiss(root, () => closeMask(root));
  configureMask(root, {
    onOpen() {
      session++;
      view.open();
      clearInterval(timer);
      timer = setInterval(refreshOpenMySubmissions, COMMUNITY_REFRESH_MS);
    },
    onClose() {
      session++;
      clearInterval(timer);
      view.close();
    },
  });
  document.addEventListener('account:changed', () => { if (visible()) view.accountChanged(); });
  document.addEventListener('community:detail-access', () => { if (visible()) view.syncCatalog(); });
  root.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || isGlobalShortcutBlocked(event, root)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!view.back()) closeMask(root);
    } else trapFocus(event, root);
  });
}

export function openMySubmissions(trigger = document.activeElement, options = {}) {
  openMask(mask, trigger, options);
}

export function refreshOpenMySubmissions({ catalogOnly = false } = {}) {
  if (visible() && !document.hidden) view.refresh(catalogOnly);
}

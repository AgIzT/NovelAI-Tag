import { t as uiText } from './ui-language.js';
import { toast } from './feedback.js';
import { closeMask } from './modal.js';
import { getHistoryNavigationVersion, topHistoryLayerId } from './browser-history.js';
import { setButtonBusy } from './ui-motion.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel } from './vue-panel.js';
import { createLikeButton, patchLikeControls } from '../community/likes.js';

let actions = { getEntries: () => [], openEntry: () => false, refreshEntries: null };
let dialogsPromise = null;
let submissionsPromise = null;
let initialized = false;
let opening = false;

function communityId(entry) {
  return String(entry?.communityId || '');
}

function resolveEntry(id, fallback) {
  return actions.getEntries().find(entry => communityId(entry) === id) || fallback;
}

// 收藏和全站搜索持有词条副本；互动以投稿 ID 归一，完成后同步当前源条目。
export function createCommunityLikeButton(entry, className = '') {
  if (!communityId(entry)) return null;
  return createLikeButton(resolveEntry(communityId(entry), entry), className, {
    isEnabled: item => item?.communityFeatures?.likes === true,
    resolveEntry,
    onChange: (item, pending, confirmed = false) => {
      actions.trackLikeUpdate?.(item, pending, confirmed);
      entry.liked = item.liked;
      entry.likeCount = item.likeCount;
      for (const candidate of actions.getEntries()) {
        if (communityId(candidate) !== communityId(item)) continue;
        candidate.liked = item.liked;
        candidate.likeCount = item.likeCount;
      }
      document.dispatchEvent(new CustomEvent('community:like-changed', { detail: item }));
    },
  });
}

function renderLightboxLike(entry) {
  const toolbar = document.querySelector('.lightbox-actions');
  if (!toolbar) return;
  let host = toolbar.querySelector('[data-community-like-host]');
  if (!host) {
    host = document.createElement('span');
    host.dataset.communityLikeHost = '';
    toolbar.appendChild(host);
  }
  const button = createCommunityLikeButton(entry);
  host.replaceChildren(...(button ? [button] : []));
  host.hidden = !button;
}

export async function ensureDialogs() {
  const styles = import('../community/dialog-shared.js').then(dialogs => dialogs.loadDialogStyles());
  if (!dialogsPromise) {
    dialogsPromise = loadVuePanel(() => import('../community/submit.js'), 'compose').then(async submit => {
      // 旧标签页可能仍拿到依赖 HTML 模板的旧版 submit.js。
      if (!submit.mountSubmitDialog) await (await import('../community/submit-dialog.js')).mountSubmitDialog();
      submit.initSubmitDialog({
        onSubmitted: () => submissionsPromise?.then(panel => panel.refreshOpenMySubmissions()).catch(() => {}),
      });
      return { submit };
    }).catch(error => {
      dialogsPromise = null;
      throw error;
    });
  }
  return Promise.all([dialogsPromise, styles]).then(([panel]) => panel);
}

// 先加载目标，再替换当前历史层。下载失败或用户在等待时返回，均不抢走当前页面。
async function composeFromSubmissions(button, current = () => true) {
  if (opening) return;
  const panel = document.getElementById('mySubmissionsPanel');
  const navigation = getHistoryNavigationVersion();
  const active = () => current() && navigation === getHistoryNavigationVersion() && panel?.classList.contains('show');
  opening = true;
  setButtonBusy(button, true);
  try {
    const { submit } = await ensureDialogs();
    if (!active()) return;
    const trigger = document.querySelector('#communityCodexActions:not([hidden]) [data-open-submit]')
      || document.getElementById('communityHubEntry') || button;
    closeMask(panel, { historyMode: 'none' });
    submit.openSubmitDialog(trigger, { historyMode: 'replace' });
  } catch (error) {
    if (!active()) return;
    console.warn('投稿表单加载失败', error);
    await toastLoadFailure(error, uiText('暂时无法打开，稍后重试'));
  } finally {
    opening = false;
    setButtonBusy(button, false);
  }
}

function ensureSubmissions() {
  const styles = import('../community/dialog-shared.js').then(dialogs => dialogs.loadDialogStyles());
  if (!submissionsPromise) {
    submissionsPromise = Promise.all([
      import('../community/submissions-host.js'),
      loadVuePanel(() => import('../community/generated/my-submissions.js'), 'mine'),
    ]).then(([submissions, ui]) => {
      submissions.initMySubmissions({
        mount: ui.mountSubmissions,
        getEntries: () => actions.getEntries(),
        openSubmit: composeFromSubmissions,
        async openEdit(trigger, edit) {
          const { submit } = await ensureDialogs();
          if (!edit.active()) return;
          if (!submit.openOwnerEditor) throw new Error(uiText('投稿面板已更新，请刷新页面后重试'));
          submit.openOwnerEditor(trigger, edit);
        },
        openEntry: async (entry, options) => {
          try {
            return await actions.openEntry(entry, options);
          } catch (error) {
            console.warn('共创投稿详情打开失败', error);
            toast(uiText('暂时无法打开这条投稿，稍后重试'), '!');
            return false;
          }
        },
      });
      return submissions;
    }).catch(error => {
      submissionsPromise = null;
      throw error;
    });
  }
  return Promise.all([submissionsPromise, styles]).then(([panel]) => panel);
}

async function openAction(button, kind) {
  if (opening) return;
  opening = true;
  setButtonBusy(button, true);
  const fromMore = button.dataset.more === 'submissions';
  const navigation = getHistoryNavigationVersion();
  const accountTrigger = fromMore ? document.getElementById('moreBtn')
    : button.dataset.pop === 'submissions' ? document.querySelector('[data-account-btn]') : null;
  try {
    if (kind === 'submit') {
      const { submit } = await ensureDialogs();
      if (navigation !== getHistoryNavigationVersion()) return;
      submit.openSubmitDialog(button);
      return;
    }
    // 每次检查公开状态时请求现行列表，避免把已下架的投稿继续标为已发布。
    const previous = document.getElementById('submitMask');
    const replacing = previous?.classList.contains('show');
    const [submissions] = await Promise.all([ensureSubmissions(), actions.refreshEntries?.()]);
    if (navigation !== getHistoryNavigationVersion()) return;
    if (replacing) {
      if (!previous.classList.contains('show')) return;
      const { submit } = await dialogsPromise;
      submit.closeSubmitDialog({ historyMode: 'none' });
    }
    const trigger = replacing
      ? document.querySelector('#communityCodexActions:not([hidden]) [data-open-submit]') || document.getElementById('communityHubEntry') || button : accountTrigger || button;
    const replaceMenu = fromMore && topHistoryLayerId() === 'more-menu';
    submissions.openMySubmissions(trigger, { historyMode: replacing || replaceMenu ? 'replace' : 'push' });
  } catch (error) {
    if (navigation !== getHistoryNavigationVersion()) return;
    console.warn('共创法典入口加载失败', error);
    await toastLoadFailure(error, uiText('暂时无法打开，稍后重试'));
  } finally {
    opening = false;
    setButtonBusy(button, false);
  }
}

export function initCommunityActions(options = {}) {
  actions = { ...actions, ...options };
  if (initialized) return;
  initialized = true;
  // 尚无人关联作品时，不为返图通知增加首页请求。
  let inboxLoading = false;
  const initInbox = () => {
    if (inboxLoading || !actions.getEntries().some(entry => entry.returnSourceIds?.length)) return;
    inboxLoading = true;
    import('../community/return-notices.js').then(mod => {
      mod.initReturnBadge(() => actions.getEntries());
      document.removeEventListener('atlas:community-view', initInbox);
      document.removeEventListener('community:updated', initInbox);
    }).catch(() => { inboxLoading = false; });
  };
  document.addEventListener('atlas:community-view', initInbox);
  document.addEventListener('community:updated', initInbox);
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-open-submit], [data-my-submissions-open]');
    if (!button || button.disabled) return;
    event.preventDefault();
    void openAction(button, button.hasAttribute('data-open-submit') ? 'submit' : 'submissions');
  });
  document.addEventListener('lightbox:rendered', event => renderLightboxLike(event.detail?.entry));
  document.addEventListener('community:updated', event => {
    if (event?.detail?.likesOnly) {
      for (const entry of event.detail.updatedEntries || []) patchLikeControls(entry);
      submissionsPromise?.then(panel => panel.refreshOpenMySubmissions({ catalogOnly: true })).catch(() => {});
      return;
    }
    // 刷新已打开面板的私有回执。未打开面板时不加载模块或查询回执。
    submissionsPromise?.then(panel => panel.refreshOpenMySubmissions()).catch(() => {});
  });
}

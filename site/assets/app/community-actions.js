import { toast } from './feedback.js';
import { isMaskOpen } from './modal.js';
import { topHistoryLayerId } from './browser-history.js';
import { setButtonBusy } from './ui-motion.js';
import { createLikeButton, patchLikeControls } from '../community/likes.js';

let actions = { getEntries: () => [], openEntry: () => false, refreshEntries: null };
let dialogsPromise = null;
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
    onChange: (item, pending) => {
      actions.trackLikeUpdate?.(item, pending);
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
  if (!dialogsPromise) {
    dialogsPromise = Promise.all([
      import('../community/submit-dialog.js'),
      import('../community/submit.js'),
      import('../community/my-submissions.js'),
    ]).then(async ([fragment, submit, submissions]) => {
      await fragment.mountSubmitDialog();
      submit.initSubmitDialog({
        onSubmitted: () => submissions.renderMySubmissions(),
      });
      submissions.initMySubmissions({
        getEntries: () => actions.getEntries(),
        openSubmit: trigger => {
          const triggerEl = document.querySelector('#communityCodexActions:not([hidden]) [data-open-submit]')
            || document.getElementById('communityHubEntry') || trigger;
          submit.openSubmitDialog(triggerEl, { historyMode: 'replace' });
        },
        openEntry: async (entry, options) => {
          try {
            return await actions.openEntry(entry, options);
          } catch (error) {
            console.warn('共创投稿详情打开失败', error);
            toast('暂时无法打开这条投稿，稍后重试', '!');
            return false;
          }
        },
      });
      return { submit, submissions };
    }).catch(error => {
      dialogsPromise = null;
      throw error;
    });
  }
  return dialogsPromise;
}

async function openAction(button, kind) {
  if (opening) return;
  opening = true;
  setButtonBusy(button, true);
  const fromMore = button.dataset.more === 'submissions';
  const accountTrigger = fromMore ? document.getElementById('moreBtn')
    : button.dataset.pop === 'submissions' ? document.querySelector('[data-account-btn]') : null;
  try {
    const { submit, submissions } = await ensureDialogs();
    if (kind === 'submit') {
      submit.openSubmitDialog(button);
      return;
    }
    // 每次检查公开状态时请求现行列表，避免把已下架的投稿继续标为已发布。
    await actions.refreshEntries?.();
    const replacing = isMaskOpen(document.getElementById('submitMask'));
    if (replacing) submit.closeSubmitDialog({ historyMode: 'none' });
    const trigger = replacing
      ? document.querySelector('#communityCodexActions:not([hidden]) [data-open-submit]') || document.getElementById('communityHubEntry') || button : accountTrigger || button;
    const replaceMenu = fromMore && topHistoryLayerId() === 'more-menu';
    submissions.openMySubmissions(trigger, { historyMode: replacing || replaceMenu ? 'replace' : 'push' });
  } catch (error) {
    console.warn('共创法典入口加载失败', error);
    toast('暂时无法打开，稍后重试', '!');
  } finally {
    opening = false;
    setButtonBusy(button, false);
  }
}

export function initCommunityActions(options = {}) {
  actions = { ...actions, ...options };
  if (initialized) return;
  initialized = true;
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
      return;
    }
    // 刷新已打开面板的私有回执。未打开面板时不加载模块或查询回执。
    dialogsPromise?.then(({ submissions }) => submissions.refreshOpenMySubmissions()).catch(() => {});
  });
}

import { t as uiText, uiMsg } from '../app/ui-language.js';
import { toast } from '../app/feedback.js';
import { setRollingNumber } from '../app/ui-motion.js';
import { atlasIcon, pulseIcon } from '../app/icons.js';

const LIKE_INFO_STORAGE_KEY = 'community-like-info-seen-v1';
const pendingEntries = new Set();
const cardLikeCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 0 });
let likeInfoShownThisSession = false;

function entryKey(entry) {
  return String(entry?.communityId || entry?.id || '');
}

function likesEnabled(entry, options = {}) {
  return typeof options.isEnabled === 'function'
    ? options.isEnabled(entry) : entry?.communityFeatures?.likes === true;
}

function publishLikeState(entry, options, confirmed = false) {
  options.onChange?.(entry, pendingEntries.has(entryKey(entry)), confirmed);
  patchLikeControls(entry);
}

function normalizeLikeCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

function patchLikeButton(button, entry) {
  const liked = Boolean(entry.liked);
  const count = normalizeLikeCount(entry.likeCount);
  const pending = pendingEntries.has(entryKey(entry));

  button.setAttribute('aria-pressed', String(liked));
  button.setAttribute('aria-label', uiMsg('{0}，当前 {1} 个喜欢', liked ? uiText('取消喜欢') : uiText('喜欢'), count));
  button.setAttribute('aria-busy', String(pending));
  // 保持键盘焦点；同稿的所有入口共用 pendingEntries 防止重复提交。
  button.setAttribute('aria-disabled', String(pending));
  const countNode = button.querySelector('[data-like-count]');
  const card = button.classList?.contains('hub-card-like');
  if (!countNode) return;
  const label = card && count >= 10000 ? cardLikeCount.format(count) : String(count);
  if (card && count >= 1000 && count < 10000) countNode.dataset.tiny = cardLikeCount.format(count);
  else if (card) delete countNode.dataset.tiny;
  if (countNode.textContent === label) return;
  if (card && count >= 10000) countNode.textContent = label;
  else setRollingNumber(countNode, count, countNode.textContent || null);
}

export function patchLikeControls(entry) {
  const key = entryKey(entry);
  if (!key) return;
  document.querySelectorAll('[data-like-entry]').forEach(button => {
    if (button.dataset.likeEntry === key) patchLikeButton(button, entry);
  });
}

export function createLikeButton(entry, className = '', options = {}) {
  const key = entryKey(entry);
  if (!likesEnabled(entry, options) || !key) return null;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = ['community-like-btn', 'is-pink', 'ui-press', className].filter(Boolean).join(' ');
  button.dataset.likeEntry = key;
  const content = `${atlasIcon('heart')}<span data-like-count></span>`;
  button.innerHTML = button.classList.contains('hub-card-like') ? `<span class="hub-like-content">${content}</span>` : content;
  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    const current = options.resolveEntry?.(key, entry) || entry;
    if (pendingEntries.has(key) || !likesEnabled(current, options)) return;
    pulseIcon(button, 'is-beating', 580);
    void toggleCommunityLike(current, options);
  });
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  });
  patchLikeButton(button, entry);
  return button;
}

function showFirstLikeInfo() {
  if (likeInfoShownThisSession) return;

  let alreadyShown = false;
  try {
    alreadyShown = localStorage.getItem(LIKE_INFO_STORAGE_KEY) === '1';
  } catch {
    // 无法使用 localStorage 时仍只在本次页面会话提示一次。
  }
  if (alreadyShown) return;

  likeInfoShownThisSession = true;
  try {
    localStorage.setItem(LIKE_INFO_STORAGE_KEY, '1');
  } catch {
    // 提示标记不是点赞状态，存储失败不影响互动。
  }
  toast(uiText('喜欢会计入作品的喜欢数。'), '');
}

export async function toggleCommunityLike(entry, options = {}) {
  const key = entryKey(entry);
  if (!likesEnabled(entry, options) || !key || pendingEntries.has(key)) return;

  const previous = {
    liked: Boolean(entry.liked),
    likeCount: normalizeLikeCount(entry.likeCount),
  };
  const nextLiked = !previous.liked;

  entry.liked = nextLiked;
  entry.likeCount = Math.max(0, previous.likeCount + (nextLiked ? 1 : -1));
  pendingEntries.add(key);
  publishLikeState(entry, options);

  let confirmed = false;
  let response;
  try {
    response = await fetch(`/api/community-likes/${encodeURIComponent(key)}`, {
      method: nextLiked ? 'PUT' : 'DELETE',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true) throw new Error(`HTTP ${response.status}`);
    if (result.id != null && String(result.id) !== key) throw new Error(uiText('点赞响应作品不匹配'));

    entry.liked = Boolean(result.liked);
    entry.likeCount = normalizeLikeCount(result.likeCount);
    confirmed = true;
    if (nextLiked && entry.liked) showFirstLikeInfo();
  } catch (error) {
    entry.liked = previous.liked;
    entry.likeCount = previous.likeCount;
    if (response?.status === 429) {
      toast(uiText('点赞频率太高啦，请稍后再试'), '');
    } else {
      console.warn('共创法典喜欢操作失败', error);
      toast(uiText('喜欢操作未完成，稍后重试'), '!');
    }
  } finally {
    pendingEntries.delete(key);
    publishLikeState(entry, options, confirmed);
  }
}

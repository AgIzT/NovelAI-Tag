import { state } from './state.js';
import { $ } from './utils.js';
import { toast } from './feedback.js';
import { toastLoadFailure } from './page-version.js';
import { bindBackdropDismiss, openMask, closeMask, trapFocus, focusFirstIn, configureMask } from './modal.js';
import { shakeInvalid } from './ui-motion.js';
import { isContentBlockingStylesReady, loadContentBlockingStyles, revealWhenStylesReady } from './lazy-styles.js';
import {
  getBlockingPreferences, getBlockingStatus, getBlockedWords, subscribeContentBlocking, receiveBlockingStorage, contentBlockReason,
  hideContentEntry, restoreContentEntry, addBlockedWords,
} from './content-blocking.js';

const actions = { refresh: () => {} };
let request;
let manager;
let resultHiddenCount = 0;

export function setBlockingUiActions(value) { Object.assign(actions, value); }

// 分级设置独立于屏蔽清单。同步更新隐藏页、朗读名，并收掉仍带旧名称的退场行。
export function refreshBlockingAccess() {
  manager?.refresh({ motion: false });
}

function prepareManager() {
  if (!request) {
    request = Promise.all([
      import('../community/generated/vue-runtime.js'),
      import('../community/generated/blocking.js'),
    ]).then(([, module]) => module);
    request.catch(() => { request = null; });
  }
  return request;
}

// 按真实词宽折行占位，避免慢网下居中弹窗变高、输入框从手指下移走。不创建按钮或隐藏记录。
function previewWords() {
  const preview = $('#blockingPreview');
  $('#blockingPending').classList.toggle('is-paused', !getBlockingStatus().enabled);
  preview.replaceChildren(...getBlockedWords().map(word => {
    const chip = document.createElement('span');
    chip.textContent = word;
    return chip;
  }));
  preview.hidden = false;
}

async function showManager(mask) {
  if (manager) {
    manager.refresh({ motion: false });
    return;
  }
  const pending = $('#blockingPending');
  const retry = $('#blockingRetry');
  const focusedRetry = document.activeElement === retry;
  $('#blockingLoading').hidden = false;
  $('#blockingLoadError').hidden = retry.hidden = true;
  previewWords();
  if (focusedRetry) $('#blockingWordInput').focus({ preventScroll: true });
  try {
    const module = await prepareManager();
    // 弹窗已由原生历史层打开，脚本到达只补内容。后退后不挂载、不复开。
    if (!mask.classList.contains('show') || manager) return;
    manager = module.mountBlocking(mask, showSaveError);
    pending.hidden = true;
    $('#blockingPreview').hidden = true;
    $('#blockingPreview').replaceChildren();
  } catch (error) {
    if (!mask.classList.contains('show')) return;
    $('#blockingLoading').hidden = true;
    $('#blockingLoadError').hidden = retry.hidden = false;
    toastLoadFailure(error, '屏蔽清单加载失败，请重试');
  }
}

function showSaveError(result) {
  if (!result.error) return false;
  toast(result.error, '!');
  return true;
}

export async function hideCard(entry) {
  const result = await hideContentEntry(entry);
  if (showSaveError(result)) return;
  const done = result.artist ? `已隐藏画师：${result.artist}` : '已隐藏卡片';
  toast(getBlockingStatus().enabled ? done : '已加入屏蔽清单，屏蔽已暂停', '✓', {
    label: '撤销', onClick: async () => {
      if (!showSaveError(await restoreContentEntry(result.key))) toast('已撤销隐藏');
    },
  });
}

export function openBlockingManager(trigger = document.activeElement, open = openMask) {
  const mask = $('#contentBlocking');
  revealWhenStylesReady(mask, isContentBlockingStylesReady, loadContentBlockingStyles);
  prepareManager();
  open(mask, trigger);
}

export function updateBlockingSummary(hiddenCount = resultHiddenCount) {
  resultHiddenCount = hiddenCount;
  const { enabled, hasRules } = getBlockingStatus();
  const button = $('#blockingResultBtn');
  if (button) {
    // 常驻入口在「更多」；结果栏只在有屏蔽时显示，收藏页还要当前结果真被屏蔽才显示
    button.hidden = !hiddenCount && (!hasRules || Boolean(state.favoritesView));
    button.textContent = hasRules && !enabled ? '屏蔽已暂停' : (hiddenCount ? `已屏蔽 ${hiddenCount} 项` : '屏蔽管理');
    button.classList.toggle('is-on', hasRules && enabled);
  }
  const summary = $('#blockingSettingsSummary');
  if (summary) {
    const prefs = getBlockingPreferences();
    summary.textContent = hasRules
      ? `${prefs.words.length} 个词 · ${prefs.entries.length} 张卡片${enabled ? '' : ' · 已暂停'}`
      : '屏蔽词与单独隐藏的卡片';
  }
  const empty = $('#empty');
  if (empty && !state.list.length && hiddenCount && !state.searchPlan?.hasActiveSearch) {
    empty.hidden = false;
    empty.innerHTML = '<div class="empty-mark" aria-hidden="true">—</div><h2>当前结果已全部屏蔽</h2>'
      + `<p>${hiddenCount} 项命中了屏蔽清单。</p><div class="empty-actions"><button type="button">管理屏蔽</button></div>`;
    empty.querySelector('button').onclick = event => openBlockingManager(event.currentTarget);
  }
}

export function promptBlockedEntry(entry, reveal) {
  const reason = contentBlockReason(entry);
  if (!reason) { reveal(); return; }
  const mask = $('#blockingReveal');
  if (!mask) return;
  revealWhenStylesReady(mask, isContentBlockingStylesReady, loadContentBlockingStyles);
  $('#blockingRevealReason').textContent = reason.type === 'word'
    ? `命中屏蔽词「${reason.word}」。`
    : reason.type === 'artist' ? '这位画师已在屏蔽清单中。' : '这张卡片已在屏蔽清单中。';
  const sourceId = entry._srcCodexId || state.codex?.id;
  $('#blockingRevealOnce').onclick = () => {
    if (sourceId !== (entry._srcCodexId || state.codex?.id)) { closeMask(mask); return; }
    closeMask(mask, { historyMode: 'none' });
    reveal();
  };
  openMask(mask);
}

export function setupContentBlocking() {
  const mask = $('#contentBlocking');
  if (!mask) return;
  configureMask(mask, {
    onOpen: showManager,
    onClose: () => manager?.settle(),
  });
  $('#blockingRetry').onclick = () => showManager(mask);
  // 只在用户按下入口后加载 Vue，未打开时列表不建 DOM。
  document.addEventListener('pointerdown', event => {
    if (!request && event.target.closest?.('#blockingResultBtn, #blockingMenuBtn, #blockingRevealManage')) {
      void loadContentBlockingStyles();
      prepareManager();
    }
  }, { passive: true });
  /* 设置面板里那行入口已撤（常驻入口在「更多」菜单，ui.js 接线），这里留空守卫免得少一个节点就整条接线断掉 */
  const blockingSettingsBtn = $('#blockingSettingsBtn');
  if (blockingSettingsBtn) blockingSettingsBtn.onclick = event => openBlockingManager(event.currentTarget);
  const blockingResultBtn = $('#blockingResultBtn');
  const warmBlockingStyles = () => { void loadContentBlockingStyles(); };
  blockingResultBtn?.addEventListener('pointerenter', warmBlockingStyles, { once: true, passive: true });
  blockingResultBtn?.addEventListener('focusin', warmBlockingStyles, { once: true });
  blockingResultBtn.onclick = event => openBlockingManager(event.currentTarget);
  for (const [id, closeId] of [['contentBlocking', 'blockingClose'], ['blockingReveal', 'blockingRevealClose']]) {
    const panel = $(`#${id}`);
    $(`#${closeId}`).onclick = () => closeMask(panel);
    bindBackdropDismiss(panel, () => closeMask(panel));
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMask(panel); }
      else trapFocus(event, panel);
    });
  }
  $('#blockingRevealCancel').onclick = () => closeMask($('#blockingReveal'));
  // 拖选到遮罩外后焦点可能落回 body；仍由最上层窗口接住 Esc。
  document.addEventListener('keydown', event => {
    const top = ['contentBlocking', 'blockingReveal'].map(id => $(`#${id}`)).find(panel => panel.classList.contains('show'));
    if (!top) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMask(top);
    } else if (event.key === 'Tab' && !top.contains(document.activeElement)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      focusFirstIn(top);
    }
  }, true);
  $('#blockingRevealManage').onclick = event => openBlockingManager(event.currentTarget);
  // 输入框和添加操作从打开起可用。Vue 只挂进旁边的容器，输入、校验和焦点不等待下载。
  $('#blockingWordInput').oninput = event => {
    $('#blockingWordError').hidden = true;
    event.target.setAttribute('aria-invalid', 'false');
  };
  let addingWords = false;
  $('#blockingWordForm').onsubmit = async event => {
    event.preventDefault();
    if (addingWords) return;
    addingWords = true;
    const input = $('#blockingWordInput');
    const submitted = input.value;
    const button = $('#blockingWordForm').querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    let result;
    try { result = await addBlockedWords(submitted); }
    finally {
      addingWords = false;
      if (button) button.disabled = false;
    }
    const error = $('#blockingWordError');
    error.textContent = result.error || '';
    error.hidden = !result.error;
    input.setAttribute('aria-invalid', String(Boolean(result.error)));
    if (!result.error && input.value === submitted) input.value = '';
    if (mask.classList.contains('show')) input.focus();
    if (result.error) shakeInvalid(input);
  };
  subscribeContentBlocking(() => {
    actions.refresh();
    if (mask.classList.contains('show')) {
      if (manager) manager.refresh();
      else previewWords();
    }
    updateBlockingSummary();
  });
  window.addEventListener('storage', receiveBlockingStorage);
  document.addEventListener('codex:loaded', () => {
    if (mask.classList.contains('show')) refreshBlockingAccess();
  });
  updateBlockingSummary();
}

import { state } from './state.js';
import { displayedSearchScope } from './search-state.js';
import { isCodexLocked, isEntryAccessBlocked } from './access.js';
import { findCodexMeta } from './data.js';
import { $, clamp } from './utils.js';
import { toast } from './feedback.js';
import { openMask, closeMask, trapFocus, bindBackdropDismiss, configureMask, isGlobalShortcutBlocked } from './modal.js';
import { cancelUiMotion } from './ui-motion.js';
import { entryImages, imageItemUrl, thumbUrl, hasEntryImage } from './media.js';
import { entryImageCanUseOriginal } from './original-capability.js';
import { toastLoadFailure } from './page-version.js';
import { labelUi, languageNotice, isKorean, t as uiText } from './ui-language.js';
import { loadVuePanel } from './vue-panel.js';
import { readOwnedRecords, rememberOwnedRecord } from './local-ownership.js';
import { writeClipboardText } from './clipboard.js';
import { showClipboardFallback } from './clipboard-fallback.js';
import { forgetHistoryLayer } from './browser-history.js';

export function feedbackTimeoutSignal(timeout = 20_000, signalApi = globalThis.AbortSignal) {
  return signalApi?.timeout?.(timeout);
}

const REPORT_TYPES = {
  site_bug: '站点 Bug / 使用问题',
  card_content: '卡片内容错误',
  image_error: '图片加载 / 配图问题',
  copy_error: '复制结果问题',
  suggestion: '建议 / 想法',
};

const MAX_SNIPPET = 420;
const OWNED_FEEDBACK_KEY = 'fadian-feedback-owned-v1';
const REPORT_TRIGGERS = '#globalReportBtn, #reportLightbox, .report-card-btn, #announcementsFeedbackLink, #announcementsFeedbackSubmit';

let currentReport = null;
let reportSeq = 0;
let request;
let view;
let progress = { phase: 'idle', items: [] };

let reportWords;
let wordsPending;
function translator(words) {
  return (key, args) => {
    const label = words?.[key] || key;
    return args ? label.replace(/\{(\w+)\}/g, (full, slot) => args[slot] ?? full) : label;
  };
}
let tr = translator();
function applyReportWords() {
  if (!isKorean()) return;
  const ready = globalThis.__atlasUi.report;
  if (ready) {
    if (ready !== reportWords) {
      reportWords = ready;
      tr = translator(ready);
      labelUi($('#feedbackPanel'), '[data-report-ui]', ready);
    }
    return;
  }
  if (wordsPending) return;
  wordsPending = globalThis.__atlasUi.load('report').then(words => {
    wordsPending = null;
    if (!isVisible(currentReport) || !refreshReportAccess()) return;
    if (!words) return languageNotice();
    applyReportWords();
    $('#feedbackContextPreview').textContent = contextPreview(currentReport.context);
    updateReport();
  });
}

function prepareReport() {
  if (!request) {
    request = loadVuePanel(() => import('../community/generated/report.js'));
    // 按下后取消手势时不打扰用户。下次正式打开可重新请求。
    request.catch(() => { request = null; });
  }
  return request;
}

function showReportState(phase) {
  $('#feedbackPending').hidden = phase !== 'pending';
  $('#feedbackLoadError').hidden = phase !== 'error';
  $('#feedbackContent').hidden = phase !== 'ready';
}

function isVisible(report) {
  return report && report === currentReport && $('#feedbackPanel')?.classList.contains('show');
}

function updateReport() {
  if (view && isVisible(currentReport)) view.update(currentReport.session, progress, tr);
}

// 只有原生遮罩能打开面板和写历史。慢网返回后即使脚本到达，也不能重开或抢焦点。
async function showReport() {
  const report = currentReport;
  if (!isVisible(report) || !refreshReportAccess()) return;
  applyReportWords();
  // 重试入口下一行就要被隐藏。先同步把焦点交给常驻按钮，不让迟到的回调抢走输入框焦点。
  if (document.activeElement === $('#feedbackLoadRetry') && !isGlobalShortcutBlocked(null, $('#feedbackPanel'))) {
    $('#feedbackClose').focus({ preventScroll: true });
  }
  if (!view) {
    showReportState('pending');
    try {
      const module = await prepareReport();
      if (!isVisible(report) || !refreshReportAccess()) return;
      view ??= module.mountReport($('#feedbackContent'));
    } catch (error) {
      if (!isVisible(report)) return;
      showReportState('error');
      toastLoadFailure(error, uiText('反馈面板加载失败，请重试'));
      return;
    }
  }
  updateReport();
  showReportState('ready');
}

function cancelFeedbackTabMotion() {
  cancelUiMotion($('#feedbackSubmitView'));
  cancelUiMotion($('#feedbackProgressView'));
}

export function setupReport() {
  const mask = $('#feedbackPanel');
  if (!mask || document.body.classList.contains('local-edition')) return;
  configureMask(mask, {
    canRestore: () => Boolean(currentReport?.session) && refreshReportAccess(),
    onOpen: showReport, onClose: cancelFeedbackTabMotion,
  });
  // 脚本尚未就绪时，回车也不能触发表单原生导航。
  $('#feedbackForm')?.addEventListener('submit', event => event.preventDefault());
  $('#feedbackClose')?.addEventListener('click', () => closeMask(mask));
  $('#feedbackLoadRetry')?.addEventListener('click', showReport);
  bindBackdropDismiss(mask, () => closeMask(mask));
  mask.addEventListener('keydown', ev => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeMask(mask);
      return;
    }
    trapFocus(ev, mask);
  });
  document.addEventListener('pointerdown', event => {
    if (event.target.closest?.(REPORT_TRIGGERS)) {
      applyReportWords();
      if (!request) prepareReport();
    }
  }, { passive: true });
}

export function openReportDialog({ source = 'global', entry = null, imageIndex = 0, defaultType = '', imageError = false, tab = 'submit', trigger = document.activeElement, historyMode = 'push' } = {}) {
  const mask = $('#feedbackPanel');
  if (!mask || document.body.classList.contains('local-edition')) return;
  const codex = findCodexMeta(entry?._srcCodexId || state.codex?.id) || state.codex;
  const report = { entry, codex };
  currentReport = report;
  if (!refreshReportAccess()) return;
  cancelFeedbackTabMotion();
  applyReportWords();
  const context = buildFeedbackContext({ source, entry, imageIndex, imageError });
  report.context = context;
  const form = $('#feedbackForm');
  const submitView = $('#feedbackSubmitView');
  // 输入控件在下载时就可填写。只在明确新开时重置，加载重试和浏览器前进不动草稿。
  form.reset();
  $('#feedbackType').value = Object.keys(REPORT_TYPES).includes(defaultType) ? defaultType : defaultTypeFor({ source, imageError });
  $('#feedbackContextPreview').textContent = contextPreview(context);
  submitView.hidden = tab === 'progress';
  report.session = {
    id: ++reportSeq,
    tab: tab === 'progress' ? 'progress' : 'submit',
    form,
    submitView,
    close: () => closeMask(mask),
    submit: fields => submitFeedback(report, fields),
    copy: (text, trigger) => copyFallbackText(report, text, trigger),
    refresh: () => loadPublicFeedback(true),
    owned: () => readOwnedRecords(OWNED_FEEDBACK_KEY),
  };
  openMask(mask, trigger instanceof HTMLElement ? trigger : document.activeElement, { historyMode });
  // 与脚本并行预取计数。列表只在用户查看进度时才创建。
  loadPublicFeedback();
}

export function refreshReportAccess() {
  if (!currentReport || (!isCodexLocked(currentReport.codex) && !isEntryAccessBlocked(currentReport.entry))) return true;
  currentReport = null;
  cancelFeedbackTabMotion();
  const mask = $('#feedbackPanel');
  if (mask) {
    closeMask(mask, { historyMode: 'none' });
    mask.classList.remove('show');
    mask.hidden = true;
    mask.inert = true;
    forgetHistoryLayer(mask.id);
  }
  // 同步清除未挂载的原生草稿、上下文和 Vue 管理的提交状态及回退文本。
  $('#feedbackForm')?.reset();
  $('#feedbackContextPreview').textContent = '';
  view?.clear();
  return false;
}

export function buildFeedbackContext({ source = 'global', entry = null, imageIndex = 0, imageError = false } = {}) {
  const params = new URLSearchParams(location.search);
  const hash = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
  const virtualView = state.favoritesView || state.siteSearchView;
  const codex = virtualView ? (state.browseCodex || state.codex || {}) : (state.codex || {});
  const images = entry ? entryImages(entry) : [];
  const index = clamp(Number(imageIndex) || 0, 0, Math.max(0, images.length - 1));
  const image = images[index] || null;
  return {
    source,
    page: {
      url: location.href,
      pathname: location.pathname,
      query: location.search,
      hash: location.hash,
    },
    route: {
      codex: params.get('c') || params.get('codex') || codex.id || '',
      path: params.getAll('path'),
      pathCode: params.get('p') || '',
      q: params.get('q') || state.query || '',
      searchFilters: params.getAll('f').length ? params.getAll('f') : [...(state.searchFilterValues || [])],
      entry: params.get('entry') || hash.get('entry') || state.lightbox?.entry?.id || '',
      updateFilter: String(state.updateFilter || ''),
      onlyFav: Boolean(state.favoritesView),
      favoritesView: Boolean(state.favoritesView),
      siteSearchView: Boolean(state.siteSearchView),
      searchScope: displayedSearchScope() || '',
    },
    codex: {
      id: codex.id || '',
      title: codex.title || '',
      version: codex.version || '',
      author: codex.author || '',
      dataStatus: codex.dataStatus || '',
      sourceDataUrl: codex.sourceDataUrl || '',
      dataUrl: codex.dataUrl || '',
    },
    entry: entry ? {
      id: entry.id || '',
      title: entry.title || '',
      /* 收藏墙里的词条回报真实来源，维护者按 sourceCodexId 定位原书 */
      sourceCodexId: entry._srcCodexId || '',
      path: Array.isArray(entry._srcPath || entry.path) ? (entry._srcPath || entry.path) : [],
      hasImage: hasEntryImage(entry),
      imageCount: images.length,
      selectedImageIndex: image ? index : -1,
      thumbnailUrl: image ? imageItemUrl('image', entry, image) : (hasEntryImage(entry) ? thumbUrl(entry) : ''),
      originalUrl: image && entryImageCanUseOriginal(entry, image)
        ? imageItemUrl('original', entry, image)
        : '',
      imageError: Boolean(imageError),
      tagsSnippet: snippet(entry.tags),
      negativeSnippet: snippet(entry.negative),
      noteSnippet: snippet(entry.note),
    } : null,
    environment: {
      userAgent: navigator.userAgent,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      devicePixelRatio: window.devicePixelRatio || 1,
      language: navigator.language || '',
      timestamp: new Date().toISOString(),
    },
  };
}

function contextPreview(context) {
  const entry = context.entry;
  const codex = entry?.sourceCodexId
    ? (findCodexMeta(entry.sourceCodexId) || { id: entry.sourceCodexId })
    : context.codex;
  const bits = [
    `${tr('页面')}：${context.page.url}`,
    `${tr('法典')}：${codex.title || codex.id || tr('未加载')}`,
  ];
  if (entry) {
    bits.push(`${tr('词条')}：${entry.title || entry.id}`);
    if (entry.path?.length) bits.push(`${tr('路径')}：${entry.path.join(' > ')}`);
    if (entry.originalUrl) bits.push(`${tr('原图')}：${entry.originalUrl}`);
  }
  return bits.join('\n');
}

async function submitFeedback(report, { type, description, contact, honeypot }) {
  if (!isVisible(report) || report.busy || !refreshReportAccess()) return;
  const payload = { type, description, contact, context: report.context, honeypot };
  report.busy = true;
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: feedbackTimeoutSignal(),
    });
    const data = await res.json().catch(() => ({}));
    // 服务端已经收下的反馈即使碰到撤权、关掉重开，也只记 ID 和时间，不回写新面板。
    if (res.ok && data.ok && data.id) {
      rememberOwnedRecord(OWNED_FEEDBACK_KEY, { id: data.id, createdAt: Date.now() });
    }
    if (report !== currentReport || !refreshReportAccess()) return;
    if (!res.ok || !data.ok) throw new Error(data.error || `提交失败（${res.status}）`);
    if (isVisible(report)) toast(uiText('反馈已提交'));
    return { ok: true };
  } catch (error) {
    if (report !== currentReport || !refreshReportAccess()) return;
    console.warn(error);
    return { ok: false, fallback: buildFallbackText(payload), diagnostic: buildFallbackText(payload, true) };
  } finally {
    report.busy = false;
  }
}

async function copyFallbackText(report, text, trigger) {
  const canWrite = () => isVisible(report) && refreshReportAccess();
  if (!text || !canWrite()) return;
  const result = await writeClipboardText(text, { canWrite });
  if (!canWrite() || result.blocked) return;
  if (result.ok) {
    toast(uiText('已复制反馈文本'));
    return;
  }
  const manualFallbackShown = showClipboardFallback(text, { trigger });
  toast(
    manualFallbackShown
      ? uiText('自动复制未成功，已打开手动复制面板')
      : uiText('自动复制未成功，长按或手动选中文本复制'),
    '!',
  );
}

async function loadPublicFeedback(force = false) {
  if (progress.phase === 'loading' || (!force && progress.phase === 'ready')) return;
  progress = { ...progress, phase: 'loading' };
  updateReport();
  try {
    const response = await fetch('/api/feedback-public', {
      cache: 'no-store',
      signal: feedbackTimeoutSignal(),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false || !Array.isArray(data.items)) {
      throw new Error(data.error || `加载失败（${response.status}）`);
    }
    progress = { phase: 'ready', items: data.items };
  } catch (error) {
    console.warn(error);
    progress = { ...progress, phase: 'error' };
  }
  updateReport();
}

function defaultTypeFor({ source, imageError }) {
  if (imageError) return 'image_error';
  if (source === 'card' || source === 'lightbox') return 'card_content';
  return 'site_bug';
}

function buildFallbackText(payload, diagnostic = false) {
  return [
    '【法典图鉴反馈】',
    `类型：${REPORT_TYPES[payload.type] || payload.type}`,
    `类型ID：${payload.type}`,
    `描述：${payload.description}`,
    ...(diagnostic ? [
      `联系方式：${payload.contact || '未填写'}`,
      '',
      '【自动打包上下文】',
      JSON.stringify(payload.context, null, 2),
    ] : []),
  ].join('\n');
}

function snippet(value) {
  const text = String(value || '').trim();
  return text.length > MAX_SNIPPET ? `${text.slice(0, MAX_SNIPPET)}…` : text;
}

export function reportTypeLabel(type) {
  return REPORT_TYPES[type] || type;
}

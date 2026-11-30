import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, isMaskOpen, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { DEFAULT_COMMUNITY_CATEGORY, LIMITS, SUBMIT_CATEGORIES, SUBMIT_DISABLED, SUBMIT_DISABLED_MESSAGE } from './constants.js';
import { readImageParams } from './png-metadata.js';
import { rememberOwnedRecord } from '../app/local-ownership.js';
import { COMMUNITY_SUBMISSIONS_KEY } from './my-submissions.js';
import { claimOutcomeLabel, claimOwnerRecords, saveOwnerRecord } from './owner-records.js';
import { loginForSubmissions, submissionAccountState } from '../app/account-slots.js';
import { homepage, imageDraft, sensitiveHint, submissionBody, titleFor } from './compose-core.js';
import { categoryReason, characterEditor, sourceLabel } from './compose-display.js';
import { $, $$, escHtml, safeStorageGet, safeStorageSet } from './utils.js';

const AUTHOR_PREF = 'fadian-community-author-v1';
let submitMask;
let submitForm;
let files = [];
let activeIndex = 0;
let mode = 'set';
let context = {};
let shared = { title: '', category: DEFAULT_COMMUNITY_CATEGORY, nsfw: false };
let groupKey = '';
let frozenGroup = null;
let busy = false;
let parsing = 0;
let generation = 0;
let addQueue = Promise.resolve();
let onSubmitted = null;
let unlinkedReceipts = [];
let bindingReceipts = false;
let pendingContextOptions = null;

function readAuthor() {
  try { return JSON.parse(safeStorageGet(AUTHOR_PREF)) || {}; } catch { return {}; }
}

export function initSubmitDialog(options = {}) {
  submitMask = $('#submitMask');
  submitForm = $('#submitForm');
  onSubmitted = options.onSubmitted || onSubmitted;
  if (!submitForm || submitForm.dataset.composerBound) return;
  submitForm.dataset.composerBound = '1';
  configureMask(submitMask, {onClose: () => { generation++; }});
  bindBackdropDismiss(submitMask, () => closeSubmitDialog());
  submitMask.addEventListener('keydown', event => {
    if (isGlobalShortcutBlocked(event, submitMask)) return;
    if (event.key === 'Escape') { event.preventDefault(); closeSubmitDialog(); }
    else trapFocus(event, submitMask);
  });
  $('[data-close-submit]', submitMask).onclick = () => closeSubmitDialog();
  $('[data-draft-replace]', submitMask).onclick = () => {
    const next = pendingContextOptions;
    pendingContextOptions = null;
    $('#subDraftGuard').hidden = true;
    if (!next || busy) return;
    reset();
    applyContextOptions(next);
    paint();
    if (next.files?.length) void addFiles(next.files);
  };
  $('[data-draft-keep]', submitMask).onclick = () => {
    pendingContextOptions = null;
    $('#subDraftGuard').hidden = true;
  };
  $('#subSetCover', submitMask).onclick = () => {
    if (busy || frozenGroup || files.some(image => image.frozen || image.submitted) || mode !== 'set' || activeIndex <= 0 || activeIndex >= files.length) return;
    const [picked] = files.splice(activeIndex, 1);
    files.unshift(picked);
    activeIndex = 0;
    paint();
    toast('已设为套图封面');
  };
  $('#subCardRemove', submitMask).onclick = () => {
    if (busy || frozenGroup || files.some(image => image.frozen || image.submitted) || !files.length) return;
    URL.revokeObjectURL(files[activeIndex].url);
    files.splice(activeIndex, 1);
    activeIndex = Math.min(activeIndex, Math.max(0, files.length - 1));
    if (!files.length) reset();
    else paint();
  };
  $('#subConsent', submitMask).addEventListener('change', paintConsentHint);
  $('[data-submit-another]', submitMask).onclick = () => { showForm(); $('#subDrop').focus(); };
  $('[data-submit-login]', submitMask).onclick = () => { void loginForSubmissions().catch(error => showError(error.message)); };
  $('[data-bind-submission]', submitMask).onclick = bindSubmitted;
  document.addEventListener('account:changed', paintAccount);
  $('#subDrop').onclick = () => { if (!busy) $('#subFile').click(); };
  $('#subFile').onchange = event => { addFiles(event.target.files); event.target.value = ''; };
  $('#subDrop').ondragover = event => { event.preventDefault(); event.currentTarget.classList.add('is-over'); };
  $('#subDrop').ondragleave = event => event.currentTarget.classList.remove('is-over');
  $('#subDrop').ondrop = event => {
    event.preventDefault(); event.stopPropagation(); event.currentTarget.classList.remove('is-over');
    addFiles(event.dataTransfer.files);
  };
  $('#subCategoryList').innerHTML = SUBMIT_CATEGORIES.map(category => '<button type="button" class="sub-cat" data-cat="' + escHtml(category) + '">' + escHtml(category) + '</button>').join('');
  $('#subCategoryList').onclick = event => {
    const button = event.target.closest('[data-cat]');
    if (!button || locked()) return;
    fieldsForEntry().category = button.dataset.cat; paint();
  };
  $('#subModes').onclick = event => {
    const button = event.target.closest('[data-mode]');
    if (!button || busy || frozenGroup || files.some(item => item.submitted || item.frozen)) return;
    mode = button.dataset.mode; paint();
  };
  function selectOrRemove(event) {
    const remove = event.target.closest('[data-remove]'), pick = event.target.closest('[data-pick]');
    if (remove && !busy) {
      const index = Number(remove.dataset.remove);
      if (frozenGroup || files.some(image => image.frozen || image.submitted)) return;
      URL.revokeObjectURL(files[index].url); files.splice(index, 1);
      activeIndex = Math.min(activeIndex, Math.max(0, files.length - 1));
      if (files.length === 1 && mode === 'batch') {
        mode = 'set';
        const {title, category, nsfw} = files[0];
        shared = {title, category, nsfw};
        groupKey = files[0].requestKey;
      }
      if (!files.length) reset();
    } else if (pick) activeIndex = Number(pick.dataset.pick);
    paint();
  }
  $('#subPreviews').onclick = selectOrRemove;
  $('#subBatch').onclick = event => {
    if (event.target.closest('[data-remove]')) selectOrRemove(event);
    const btn = event.target.closest('[data-batch-use]');
    if (!btn || busy) return;
    const item = files[Number(btn.closest('[data-batch-index]').dataset.batchIndex)];
    if (!item || item.frozen || item.submitted) return;
    const params = btn.dataset.batchUse === 'image' ? item.detected : context;
    item.prompt = params.prompt || ''; item.negative = params.negative || '';
    item.characterPrompts = structuredClone(params.characterPrompts || []);
    paintBatch();
  };
  $('#subBatch').oninput = event => {
    if (busy) return;
    const target = event.target;
    if (target.id === 'subBatchNsfw') {
      for (const item of files) if (!item.submitted && !item.frozen) item.nsfw = target.checked;
      paint(); return;
    }
    const row = target.closest('[data-batch-index]');
    if (!row) return;
    const item = files[Number(row.dataset.batchIndex)];
    if (item.submitted || item.frozen) return;
    const field = target.dataset.batchField;
    if (field === 'nsfw') item.nsfw = target.checked;
    else if (['prompt','negative','title','category'].includes(field)) item[field] = target.value;
    else if (target.dataset.charField) item.characterPrompts[Number(target.dataset.charIndex)][target.dataset.charField] = target.value;
    const hint = row.querySelector('.compose-batch-hint');
    hint.textContent = categoryReason(item, item.category);
    syncBatchNsfw();
  };
  $('#subBatch').onchange = event => {
    if (event.target.matches('select')) $('#subBatch').oninput(event);
  };
  $('#subContext button').onclick = () => { if (!busy && !frozenGroup) { context = {}; $('#subTags').value = ''; paint(); } };
  $('#subParamChoice').onclick = event => {
    const button = event.target.closest('[data-use]');
    if (!button || locked()) return;
    const item = files[activeIndex], params = button.dataset.use === 'image' ? item.detected : context;
    if (!params) return;
    item.prompt = params.prompt || ''; item.negative = params.negative || '';
    item.characterPrompts = structuredClone(params.characterPrompts || []); paint();
  };
  $('#subCharacters').oninput = event => {
    const field = event.target;
    if (!field.dataset.charField || locked()) return;
    files[activeIndex].characterPrompts[Number(field.dataset.charIndex)][field.dataset.charField] = field.value;
  };
  submitForm.addEventListener('input', event => {
    const target = event.target, item = files[activeIndex];
    if (!item || locked() || target.closest('#subBatch')) return;
    if (target.id === 'subTitle') fieldsForEntry().title = target.value;
    if (target.id === 'subPrompt') item.prompt = target.value;
    if (target.id === 'subNegative') item.negative = target.value;
    if (target.id === 'subNsfw') fieldsForEntry().nsfw = target.checked;
    paintPreview();
  });
  submitForm.addEventListener('submit', submitCommunity);
  reset();
}

function applyContextOptions(options) {
  context = { ...options }; delete context.files; delete context.trigger;
  $('#subTags').value = options.topic || '';
}

function paintConsentHint() {
  const hint = $('#subConsentHint');
  if (!hint) return;
  const has = files.length > 0;
  hint.hidden = !has || $('#subConsent').checked || Boolean($('#subErr').textContent);
}

export function openSubmitDialog(trigger = document.activeElement, options = {}) {
  if (SUBMIT_DISABLED) { toast(SUBMIT_DISABLED_MESSAGE, '!'); return; }
  if (!submitMask) return;
  if (!isMaskOpen(submitMask)) generation++;
  pendingContextOptions = null;
  if ($('#subDraftGuard')) $('#subDraftGuard').hidden = true;
  const withContext = options.refEntry || options.topic || options.prompt || options.negative || options.characterPrompts?.length;
  let needsGuard = false;
  if (withContext && !busy && !frozenGroup && !files.some(item => item.frozen || item.submitted)) {
    if (files.length && (context.refEntry?.entryId !== options.refEntry?.entryId || context.refEntry?.codexId !== options.refEntry?.codexId ||
      context.topic !== options.topic || context.prompt !== options.prompt)) {
      pendingContextOptions = options;
      needsGuard = true;
    } else {
      applyContextOptions(options);
    }
  } else if (!withContext && !files.length && !busy && !isMaskOpen(submitMask) && Object.keys(context).length) {
    context = {}; $('#subTags').value = '';
  }
  showForm();
  if (needsGuard && $('#subDraftGuard')) $('#subDraftGuard').hidden = false;
  openMask(submitMask, trigger, options.historyMode ? {historyMode: options.historyMode} : {});
  if (!needsGuard && options.files?.length) void addFiles(options.files);
}

export function closeSubmitDialog(options = {}) {
  if (!submitMask || !isMaskOpen(submitMask)) return;
  generation++;
  closeMask(submitMask, options);
}

function showForm() {
  unlinkedReceipts = [];
  submitForm.classList?.remove('is-success');
  if ($('#subSuccess')) $('#subSuccess').hidden = true;
  if ($('#submitTitle')) $('#submitTitle').textContent = '投稿到共创广场';
  if ($('#subWork')) paint();
}

function paintAccount() {
  const strip = $('#subAccount');
  if (!strip) return;
  const { available, user } = submissionAccountState();
  strip.hidden = !available;
  strip.querySelector('span').textContent = user
    ? '投稿将关联到 ' + user.emailMasked + '，换设备也可改说明或撤回。'
    : '当前为免登录投稿，管理凭据仅存在本机浏览器。';
  const login = strip.querySelector('[data-submit-login]');
  login.hidden = Boolean(user);
  login.disabled = busy;
  const bind = $('[data-bind-submission]', submitMask);
  bind.hidden = !available || !unlinkedReceipts.length;
  bind.disabled = bindingReceipts;
  bind.textContent = user ? '将本次投稿加入账号' : unlinkedReceipts.length > 1 ? '登录并绑定本次投稿' : '登录并绑定此投稿';
}

async function bindSubmitted() {
  if (bindingReceipts || !unlinkedReceipts.length) return;
  const current = generation, receipts = unlinkedReceipts.slice();
  bindingReceipts = true; paintAccount();
  try {
    const user = submissionAccountState().user || await loginForSubmissions();
    if (!user || current !== generation) return;
    const results = await claimOwnerRecords(receipts, user.id);
    if (current !== generation || submissionAccountState().user?.id !== user.id) return;
    const titles = new Map(receipts.map(row => [row.id, row.title]));
    $('#subSuccessNote').textContent = results.map(row => '《' + titles.get(row.id) + '》' + claimOutcomeLabel(row.status)).join('；') + '。';
    unlinkedReceipts = [];
  } catch (error) {
    if (current === generation) $('#subSuccessNote').textContent = error.message;
  } finally { bindingReceipts = false; paintAccount(); }
}

function showError(message = '') {
  const box = $('#subErr');
  if (box) box.textContent = message;
  paintConsentHint();
}
function fieldsForEntry() { return mode === 'batch' ? files[activeIndex] : shared; }
function locked() { const item = files[activeIndex]; return busy || Boolean(frozenGroup || item?.submitted || item?.frozen); }

function reset() {
  for (const item of files) URL.revokeObjectURL(item.url);
  files = []; activeIndex = 0; mode = 'set'; groupKey = ''; frozenGroup = null;
  shared = {title:'', category:DEFAULT_COMMUNITY_CATEGORY, nsfw:false}; context = {};
  submitForm.reset();
  const author = readAuthor();
  $('#subName').value = author.name || ''; $('#subAuthorUrl').value = author.url || '';
  $('#subMore').open = false;
  showError(); paint();
}

export function addFiles(list) {
  if (busy || frozenGroup || files.some(item => item.submitted || item.frozen)) return Promise.resolve();
  const batch = Array.from(list || []), current = generation;
  parsing++; paintBusy();
  const job = addQueue.then(async () => {
    for (const file of batch) {
      if (generation !== current) break;
      if (files.length >= LIMITS.imageCount) { showError('图片最多 ' + LIMITS.imageCount + ' 张'); break; }
      if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '') && !/\.(png|jpe?g|webp)$/i.test(file.name || '')) {
        showError('请选择 PNG、JPEG 或 WebP 图片'); continue;
      }
      try {
        const meta = await readImageParams(file);
        if (generation !== current) break;
        const compressed = await compressImage(file);
        if (generation !== current) break;
        const item = { ...imageDraft(file, meta, context), ...compressed, file, url:URL.createObjectURL(compressed.blob) };
        if (!files.length) {
          shared = {title:item.title, category:item.category, nsfw:item.nsfw};
          $('#subMore').open = !item.prompt || Boolean(context.prompt && context.prompt !== item.prompt);
        }
        if (item.nsfw) shared.nsfw = true;
        files.push(item); showError(); paint();
      } catch (error) { if (generation === current) showError(error.message || '图片处理失败'); }
    }
  });
  addQueue = job.catch(() => {});
  return job.finally(() => { parsing--; paintBusy(); });
}

async function compressImage(file) {
  const max = 1100;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`无法读取图片：${file.name || ''}，改选 JPEG、PNG 或 WebP 文件`);
  }

  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  const scale = Math.min(1, max / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('图片压缩失败，改选其他图片');
  if (blob.size > LIMITS.imageBytes) throw new Error(`图片压缩后仍超过 ${Math.round(LIMITS.imageBytes / 1024 / 1024)} MB，移除这张图或换用尺寸较小的图片`);
  // The author's private receipt keeps a tiny local JPEG. It never needs a pending object's URL.
  let receiptThumbnail = '';
  if (canvas.toDataURL) {
    try {
      const tiny = document.createElement('canvas');
      const ratio = Math.min(1, 120 / Math.max(width, height));
      tiny.width = Math.max(1, Math.round(width * ratio));
      tiny.height = Math.max(1, Math.round(height * ratio));
      tiny.getContext('2d').drawImage(canvas, 0, 0, tiny.width, tiny.height);
      const jpeg = tiny.toDataURL('image/jpeg', .66);
      if (jpeg.length <= 24000) receiptThumbnail = jpeg;
    } catch { /* Optional thumbnail. The management receipt takes priority. */ }
  }
  return { blob, width: sourceWidth, height: sourceHeight, receiptThumbnail };
}

function paintBusy() {
  const button = $('#subGo');
  if (!button) return;
  button.disabled = busy || parsing > 0;
  const remaining = files.filter(item => !item.submitted).length;
  button.textContent = busy ? '正在送审…' : parsing ? '正在读取图片…'
    : mode === 'batch' && files.length > 1 ? '提交剩余 ' + remaining + ' 条' : '提交审核';
}

function paintPreview() {
  const item = files[activeIndex];
  if (!item) return;
  $('#subPreviewTitle').textContent = fieldsForEntry().title || titleFor(item);
  $('#subCategoryHint').textContent = categoryReason(item, fieldsForEntry().category);
  $('#subPreviewCredit').textContent = [fieldsForEntry().category, $('#subName').value.trim() || '匿名', item.model,
    files.length > 1 ? (mode === 'set' && activeIndex === 0 ? '封面 · 1 / ' + files.length : '图 ' + (activeIndex + 1) + ' / ' + files.length) : ''].filter(Boolean).join(' · ');
}

function syncBatchNsfw() {
  const adjustable = files.filter(item => !item.submitted && !item.frozen);
  const all = $('#subBatchNsfw');
  all.checked = adjustable.length > 0 && adjustable.every(item => item.nsfw);
  all.indeterminate = !all.checked && adjustable.some(item => item.nsfw);
  all.disabled = busy || !adjustable.length;
}

function paintBatch() {
  const batch = $('#subBatch');
  batch.hidden = mode !== 'batch' || files.length < 2;
  if (batch.hidden) return;
  syncBatchNsfw();
  $('#subBatchRows').innerHTML = files.map((item, index) => {
    const disabled = (item.submitted || item.frozen || busy) ? ' disabled' : '';
    const num = index + 1;
    const canRemove = !busy && !files.some(image => image.submitted || image.frozen);
    const remove = canRemove ? '<button type="button" class="sub-remove" data-remove="' + index + '" aria-label="移除第 ' + num + ' 张图">×</button>' : '';
    const sourceChoices = item.detected && (context.prompt || context.negative || context.characterPrompts?.length)
      ? '<div class="compose-param-choice"><button type="button" data-batch-use="source"' + disabled + '>带入来源词</button>' +
        '<button type="button" data-batch-use="image"' + disabled + '>恢复原图词</button></div>' : '';
    return '<section class="compose-batch-row" data-batch-index="' + index + '"><div class="compose-batch-image"><img src="' + item.url + '" alt="图 ' + num + '">' + remove + '</div>' +
      '<div class="compose-batch-fields"><input aria-label="图 ' + num + ' 标题" data-batch-field="title" maxlength="60" value="' + escHtml(item.title) + '"' + disabled + '>' +
      '<div class="compose-batch-meta"><select aria-label="图 ' + num + ' 分类" data-batch-field="category"' + disabled + '>' + SUBMIT_CATEGORIES.map(cat =>
        '<option' + (item.category === cat ? ' selected' : '') + '>' + escHtml(cat) + '</option>').join('') + '</select>' +
      '<label><input type="checkbox" data-batch-field="nsfw"' + (item.nsfw ? ' checked' : '') + disabled + '>成人向</label></div>' +
      '<textarea class="mono" rows="2" aria-label="图 ' + num + ' 正向提示词" placeholder="填写正向提示词" data-batch-field="prompt" maxlength="2000"' + disabled + '>' + escHtml(item.prompt) + '</textarea>' +
      '<div class="compose-batch-signals"><span class="compose-signal' + (item.detected ? '' : ' is-manual') + '">' + escHtml(sourceLabel(item.detected)) +
      '</span> <small class="compose-batch-hint">' + escHtml(categoryReason(item, item.category)) + '</small></div>' +
      '<details class="compose-batch-more"><summary>负面与角色词' + (item.characterPrompts.length ? ' · ' + item.characterPrompts.length + ' 组角色' : '') +
      '</summary><textarea rows="2" aria-label="图 ' + num + ' 负面提示词" data-batch-field="negative" maxlength="2000"' + disabled + '>' + escHtml(item.negative) +
      '</textarea>' + characterEditor(item.characterPrompts, disabled) + sourceChoices + '</details>' +
      (item.submitted || item.error ? '<small role="status">' + escHtml(item.submitted ? '已送审' : item.error) + '</small>' : '') + '</div></section>';
  }).join('');
}

function paint() {
  paintAccount();
  const item = files[activeIndex], has = Boolean(item);
  $('#subWork').hidden = !has; $('#subGo').hidden = !has;
  submitForm.classList.toggle('has-files', has);
  submitForm.classList.toggle('is-single-file', files.length === 1);
  const ctx = $('#subContext');
  ctx.hidden = !Object.keys(context).length;
  ctx.querySelector('span').textContent = context.refEntry ? '灵感来自《' + (context.refEntry.title || '法典词条') + '》'
    : context.topic ? '参与话题 · ' + context.topic : '已带入来源提示词';
  paintBusy();
  paintConsentHint();
  if (!has) { $('#subDrop').disabled = busy; return; }
  const entry = fieldsForEntry();
  $('.compose-main', submitMask).hidden = mode === 'batch';
  $('#subModeCount').textContent = files.length + ' 张作品';
  $('#subModes').hidden = files.length < 2;
  const seg = $('.compose-segments', submitMask);
  if (seg) seg.style.setProperty('--seg-index', mode === 'batch' ? '1' : '0');
  paintBatch();
  $$('[data-mode]', submitMask).forEach(button => {
    const selected = button.dataset.mode === mode;
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-checked', String(selected));
    button.disabled = busy || Boolean(frozenGroup) || files.some(image => image.submitted || image.frozen);
  });
  $('#subTitle').value = entry.title; $('#subNsfw').checked = entry.nsfw; $('#subCategory').value = entry.category;
  $('#subPrompt').value = item.prompt; $('#subNegative').value = item.negative;
  $$('[data-cat]', submitMask).forEach(button => {
    const active = button.dataset.cat === entry.category;
    button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); button.disabled = locked();
  });
  $('#subPromptSrc').textContent = sourceLabel(item.detected);
  $('#subPromptSrc').classList.toggle('is-manual', !item.detected);
  $('#subPreviewImage').src = item.url; paintPreview();
  $('#subHint').textContent = sensitiveHint(item.prompt, item.characterPrompts) ? '提示词含敏感词，请核对' : '';
  $('#subCharacters').innerHTML = characterEditor(item.characterPrompts, locked() ? ' disabled' : '');
  $('#subCharacters').hidden = !item.characterPrompts.length;
  $('#subParamChoice').hidden = !(item.detected && (context.prompt || context.negative || context.characterPrompts?.length));
  $$('#subTitle,#subPrompt,#subNegative,#subNsfw,#subCharacters textarea,[data-use]', submitMask).forEach(el => el.disabled = locked());
  const sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen);
  $$('#subName,#subAuthorUrl,#subComment,#subTags,#subConsent,#subAllowCodex,#subContext button', submitMask).forEach(el => el.disabled = sealed);
  $('#subDrop').disabled = busy || sealed || files.some(image => image.submitted);
  const canRemove = !busy && !files.some(f => f.submitted || f.frozen) && !frozenGroup;
  $('.compose-card', submitMask)?.classList.toggle('sub-preview', files.length === 1);
  const cardRemove = $('#subCardRemove');
  if (cardRemove) cardRemove.hidden = files.length !== 1 || !canRemove;
  const setCover = $('#subSetCover');
  if (setCover) setCover.hidden = !(mode === 'set' && files.length > 1 && activeIndex > 0 && canRemove);
  $('#subPreviews').hidden = files.length <= 1;
  $('#subPreviews').innerHTML = files.length > 1 ? files.map((image, i) => '<div class="sub-preview' + (i === activeIndex ? ' is-current' : '') + '">' +
    '<button type="button" class="sub-select" data-pick="' + i + '" aria-label="编辑第 ' + (i+1) + ' 张"><img src="' + image.url + '" alt=""><span>' + (image.submitted ? '已送审' : mode === 'set' && i === 0 ? '封面' : '图 ' + (i+1)) + '</span></button>' +
    (canRemove ? '<button class="sub-remove" type="button" aria-label="移除第 ' + (i+1) + ' 张" data-remove="' + i + '">×</button>' : '') + '</div>').join('') : '';
  const bytes = files.reduce((sum, image) => sum + image.blob.size, 0);
  let total = bytes;
  const summaries = files.map((image, i) => {
    const withOriginal = image.file.size <= LIMITS.origBytes && (mode === 'batch' ? image.blob.size : total) + image.file.size <= LIMITS.totalBytes;
    if (mode === 'set' && withOriginal) total += image.file.size;
    const note = image.submitted ? '已送审' : image.error || (!withOriginal ? '仅上传预览图（原图超出体积限制）' : '');
    return note ? '图 ' + (i+1) + ' · ' + note : '';
  });
  $('#subProgress').textContent = summaries.filter(Boolean).join('\n');
}

function validate() {
  if (!files.length) return '请先添加图片';
  if (!$('#subConsent').checked) {
    $('#subConsent').scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    $('#subConsent').focus();
    return '确认作品授权后提交';
  }
  if ($('#subAuthorUrl').value.trim() && !homepage($('#subAuthorUrl').value)) return '请填写完整的 HTTP 或 HTTPS 创作者主页';
  const invalid = files.findIndex(item => !item.submitted && (!item.prompt.trim() || item.prompt.length > LIMITS.prompt || item.negative.length > LIMITS.negative));
  if (invalid !== -1) {
    activeIndex = invalid; paint();
    const invalidField = files[invalid].negative.length > LIMITS.negative ? 'negative' : 'prompt';
    if (mode === 'batch') {
      const row = $('[data-batch-index="' + invalid + '"]', submitMask);
      if (invalidField === 'negative') row.querySelector('details').open = true;
      row.querySelector('[data-batch-field="' + invalidField + '"]').focus();
    } else {
      if (invalidField === 'negative') $('#subMore').open = true;
      $(invalidField === 'negative' ? '#subNegative' : '#subPrompt').focus();
    }
    return '请核对图 ' + (invalid + 1) + ' 的正负提示词，正向必填且每项最多 ' + LIMITS.prompt + ' 字';
  }
  return '';
}

async function submitCommunity(event) {
  event.preventDefault();
  if (busy || parsing || SUBMIT_DISABLED) return;
  const error = validate();
  if (error) { showError(error); return; }
  const current = generation;
  const split = mode === 'batch';
  const account = submissionAccountState();
  const jobs = split ? files.filter(item => !item.submitted).map(item => [item]) : [files.slice()];
  const common = {
    submitter: $('#subName').value.trim(), authorUrl: $('#subAuthorUrl').value.trim(), comment: $('#subComment').value.trim(),
    tags: $('#subTags').value.trim(), consent: $('#subConsent').checked, allowCodex:$('#subAllowCodex').checked, refEntry: context.refEntry,
  };
  groupKey ||= crypto.randomUUID();
  busy = true; showError(); paint();
  let localOnly = false;
  try {
    for (const group of jobs) {
      const first = group[0], entry = split ? first : shared;
      const requestKey = split ? first.requestKey : groupKey;
      const details = {...common, title:entry.title || titleFor(first), category:entry.category, nsfw:entry.nsfw, requestKey};
      const body = (split ? first.frozen : frozenGroup) || submissionBody(group, details);
      if (account.available && !body.has('expectedUserId')) body.set('expectedUserId', account.user?.id || '');
      if (split) first.frozen = body; else frozenGroup = body;
      let result;
      try {
        const response = await fetch('/api/submit', {method:'POST', headers:{'Idempotency-Key':requestKey}, body});
        result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok || !result.id) {
          if (response.status >= 400 && response.status < 500) {
            if (split) first.frozen = null; else frozenGroup = null;
          }
          throw new Error(result.error || '送审失败，点提交可重试');
        }
      } catch (err) {
        first.error = err.message || '网络中断，请重试'; throw err;
      }
      for (const item of group) { item.submitted = true; item.frozen = null; item.error = ''; }
      const record = {id:result.id, title:details.title, createdAt:Date.now()};
      rememberOwnedRecord(COMMUNITY_SUBMISSIONS_KEY, record);
      if (result.ownerToken) {
        const receipt = {...record, ownerToken:result.ownerToken, thumbnail: details.nsfw || first.nsfw ? '' : first.receiptThumbnail};
        first.unlinkedReceipt = result.accountLinked ? null : receipt;
        localOnly = !saveOwnerRecord(receipt) || localOnly;
      }
      onSubmitted?.(record);
      paint();
    }
    safeStorageSet(AUTHOR_PREF, JSON.stringify({name:common.submitter, url:homepage(common.authorUrl)}));
    frozenGroup = null;
    if (current === generation) {
      unlinkedReceipts = files.map(item => item.unlinkedReceipt).filter(Boolean);
      reset();
      submitForm.classList.add('is-success'); $('#subSuccess').hidden = false;
      $('#submitTitle').textContent = '投稿已提交';
      $('#subSuccessNote').textContent = localOnly && unlinkedReceipts.length ? '已送审。本浏览器未能保存撤回凭据，本页关闭前仍可管理。'
        : submissionAccountState().user && !unlinkedReceipts.length ? '已关联账号，可在「我的投稿」查看审核结果。' : '可在「我的投稿」查看审核结果。';
      $('[data-my-submissions-open]', $('#subSuccess'))?.focus();
    } else {
      for (const item of files.filter(item => item.submitted)) URL.revokeObjectURL(item.url);
      files = files.filter(item => !item.submitted); activeIndex = 0; groupKey = '';
    }
    toast('投稿已提交，审核通过后会公开');
  } catch (err) { if (current === generation) showError(err.message || '网络错误，点提交可重试'); }
  finally { busy = false; paint(); }
}

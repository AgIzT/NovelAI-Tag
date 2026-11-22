import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, isMaskOpen, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { DEFAULT_COMMUNITY_CATEGORY, LIMITS, SUBMIT_CATEGORIES, SUBMIT_DISABLED, SUBMIT_DISABLED_MESSAGE } from './constants.js';
import { readImageParams } from './png-metadata.js';
import { rememberOwnedRecord } from '../app/local-ownership.js';
import { COMMUNITY_SUBMISSIONS_KEY } from './my-submissions.js';
import { saveOwnerRecord } from './owner-records.js';
import { homepage, imageDraft, sensitiveHint, submissionBody, titleFor } from './compose-core.js';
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

function readAuthor() {
  try { return JSON.parse(safeStorageGet(AUTHOR_PREF)) || {}; } catch { return {}; }
}

export function initSubmitDialog(options = {}) {
  submitMask = $('#submitMask');
  submitForm = $('#submitForm');
  onSubmitted = options.onSubmitted || onSubmitted;
  if (!submitForm || submitForm.dataset.composerBound) return;
  submitForm.dataset.composerBound = '1';
  if (options.bindTriggers !== false) $$('[data-open-submit]').forEach(button => button.addEventListener('click', () => openSubmitDialog(button)));
  configureMask(submitMask, {onClose: () => { generation++; }});
  bindBackdropDismiss(submitMask, () => closeSubmitDialog());
  submitMask.addEventListener('keydown', event => {
    if (isGlobalShortcutBlocked(event, submitMask)) return;
    if (event.key === 'Escape') { event.preventDefault(); closeSubmitDialog(); }
    else trapFocus(event, submitMask);
  });
  $('[data-close-submit]', submitMask).onclick = () => closeSubmitDialog();
  $('[data-submit-another]', submitMask).onclick = () => { showForm(); $('#subDrop').focus(); };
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
  $('#subPreviews').onclick = event => {
    const remove = event.target.closest('[data-remove]'), pick = event.target.closest('[data-pick]');
    if (remove && !busy) {
      const index = Number(remove.dataset.remove);
      if (frozenGroup || files[index].frozen || files[index].submitted) return;
      URL.revokeObjectURL(files[index].url); files.splice(index, 1);
      activeIndex = Math.min(activeIndex, Math.max(0, files.length - 1));
      if (!files.length) reset();
    } else if (pick) activeIndex = Number(pick.dataset.pick);
    paint();
  };
  $('#subBatch').onchange = event => {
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
    if (target.dataset.batchField === 'category') item.category = target.value;
    else if (target.dataset.batchField === 'nsfw') item.nsfw = target.checked;
    else if (target.dataset.batchField === 'title') item.title = target.value;
    const rowIndex = Number(row.dataset.batchIndex);
    if (activeIndex === rowIndex) {
      $('#subTitle').value = item.title; $('#subNsfw').checked = item.nsfw; $('#subCategory').value = item.category;
      $$('[data-cat]', submitMask).forEach(button => {
        const active = button.dataset.cat === item.category;
        button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
      });
      paintPreview();
    }
    syncBatchNsfw();
  };
  $('#subBatch').onclick = event => {
    const btn = event.target.closest('[data-batch-edit]');
    if (!btn) return;
    activeIndex = Number(btn.dataset.batchEdit); paint(); $('#subMore').open = true; $('#subPrompt').focus();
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
    if (!item || locked()) return;
    if (target.id === 'subTitle') fieldsForEntry().title = target.value;
    if (target.id === 'subPrompt') item.prompt = target.value;
    if (target.id === 'subNegative') item.negative = target.value;
    if (target.id === 'subNsfw') fieldsForEntry().nsfw = target.checked;
    if (mode === 'batch' && (target.id === 'subTitle' || target.id === 'subNsfw')) paintBatch();
    paintPreview();
  });
  submitForm.addEventListener('submit', submitCommunity);
  reset();
}

export function openSubmitDialog(trigger = document.activeElement, options = {}) {
  if (SUBMIT_DISABLED) { toast(SUBMIT_DISABLED_MESSAGE, '!'); return; }
  if (!submitMask) return;
  if (!isMaskOpen(submitMask)) generation++;
  const withContext = options.refEntry || options.topic || options.tags?.length || options.prompt || options.negative || options.characterPrompts?.length;
  if (withContext && !busy && !frozenGroup && !files.some(item => item.frozen || item.submitted)) {
    if (files.length && (context.refEntry?.entryId !== options.refEntry?.entryId || context.refEntry?.codexId !== options.refEntry?.codexId ||
      context.topic !== options.topic || context.prompt !== options.prompt || JSON.stringify(context.tags || []) !== JSON.stringify(options.tags || []))) {
      if (!window.confirm('现在有尚未送审的图片。清空这份草稿并使用新的投稿来源？')) return;
      reset();
    }
    context = { ...options }; delete context.files; delete context.trigger;
    $('#subTags').value = [...new Set([...(options.tags || []), options.topic].filter(Boolean))].join(', ');
  } else if (!withContext && !files.length && !busy && !isMaskOpen(submitMask) && Object.keys(context).length) {
    context = {}; $('#subTags').value = '';
  }
  showForm();
  openMask(submitMask, trigger, options.historyMode ? {historyMode: options.historyMode} : {});
  if (options.files?.length) void addFiles(options.files);
}

export function closeSubmitDialog(options = {}) {
  if (!submitMask || !isMaskOpen(submitMask)) return;
  generation++;
  closeMask(submitMask, options);
}

function showForm() {
  submitForm.classList?.remove('is-success');
  if ($('#subSuccess')) $('#subSuccess').hidden = true;
  if ($('#submitTitle')) $('#submitTitle').textContent = '投稿到共创广场';
  if ($('#subWork')) paint();
}

function showError(message = '') { const box = $('#subErr'); if (box) box.textContent = message; }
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
  return { blob, width: sourceWidth, height: sourceHeight };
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
  $('#subPreviewCredit').textContent = [$('#subName').value.trim() || '匿名', item.model, files.length > 1 ? '图 ' + (activeIndex + 1) + ' / ' + files.length : ''].filter(Boolean).join(' · ');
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
    return '<div class="compose-batch-row" data-batch-index="' + index + '"><img src="' + item.url + '" alt="">' +
      '<input aria-label="图 ' + num + ' 标题" data-batch-field="title" maxlength="60" value="' + escHtml(item.title) + '"' + disabled + '>' +
      '<select aria-label="图 ' + num + ' 分类" data-batch-field="category"' + disabled + '>' + SUBMIT_CATEGORIES.map(cat => '<option' +
      (item.category === cat ? ' selected' : '') + '>' + escHtml(cat) + '</option>').join('') + '</select>' +
      '<label><input type="checkbox" data-batch-field="nsfw"' + (item.nsfw ? ' checked' : '') + disabled + '>成人向</label>' +
      '<button type="button" data-batch-edit="' + index + '">' + (item.submitted ? '已送审' : '核对词') + '</button></div>';
  }).join('');
}

function paint() {
  const item = files[activeIndex], has = Boolean(item);
  $('#subWork').hidden = !has; $('#subGo').hidden = !has;
  submitForm.classList.toggle('has-files', has);
  const ctx = $('#subContext');
  ctx.hidden = !Object.keys(context).length;
  ctx.querySelector('span').textContent = context.refEntry ? '灵感来自《' + (context.refEntry.title || '法典词条') + '》'
    : context.topic ? '参与话题 · ' + context.topic : context.tags?.length ? '补充搜索 · ' + context.tags.join('，') : '已带入来源提示词';
  paintBusy();
  if (!has) { $('#subDrop').disabled = busy; return; }
  const entry = fieldsForEntry();
  $('#subModes').hidden = files.length < 2;
  paintBatch();
  $$('[data-mode]', submitMask).forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    button.disabled = busy || Boolean(frozenGroup) || files.some(image => image.submitted || image.frozen);
  });
  $('#subTitle').value = entry.title; $('#subNsfw').checked = entry.nsfw; $('#subCategory').value = entry.category;
  $('#subPrompt').value = item.prompt; $('#subNegative').value = item.negative;
  $$('[data-cat]', submitMask).forEach(button => {
    const active = button.dataset.cat === entry.category;
    button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); button.disabled = locked();
  });
  $('#subPromptSrc').textContent = item.detected ? '已从' + (item.detected.source || '原图') + '读取' : '手动填写';
  $('#subPreviewImage').src = item.url; paintPreview();
  $('#subHint').textContent = sensitiveHint(item.prompt, item.characterPrompts) ? '提示词含敏感词，请核对' : '';
  $('#subCharacters').innerHTML = item.characterPrompts.map((char, i) =>
    '<div class="compose-char"><strong>' + escHtml(char.label || '角色 ' + (i+1)) + '</strong>' +
    ['prompt','negative'].map(key => '<label>' + (key === 'prompt' ? '角色正向' : '角色负面') + '<textarea data-char-index="' + i + '" data-char-field="' + key + '" maxlength="2000">' + escHtml(char[key]) + '</textarea></label>').join('') + '</div>').join('');
  $('#subParamChoice').hidden = !(item.detected && (context.prompt || context.negative || context.characterPrompts?.length));
  $$('#subTitle,#subPrompt,#subNegative,#subNsfw,#subCharacters textarea,[data-use]', submitMask).forEach(el => el.disabled = locked());
  const sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen);
  $$('#subName,#subAuthorUrl,#subComment,#subTags,#subConsent,#subAllowCodex,#subContext button', submitMask).forEach(el => el.disabled = sealed);
  $('#subDrop').disabled = busy || sealed || files.some(image => image.submitted);
  $('#subPreviews').innerHTML = files.map((image, i) => '<div class="sub-preview' + (i === activeIndex ? ' is-current' : '') + '">' +
    '<button type="button" class="sub-select" data-pick="' + i + '" aria-label="编辑第 ' + (i+1) + ' 张"><img src="' + image.url + '" alt=""><span>' + (image.submitted ? '已送审' : '图 ' + (i+1)) + '</span></button>' +
    (!busy && !image.submitted && !image.frozen && !frozenGroup ? '<button class="sub-remove" type="button" aria-label="移除第 ' + (i+1) + ' 张" data-remove="' + i + '">×</button>' : '') + '</div>').join('');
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
  if (!$('#subConsent').checked) return '请确认作品授权后提交';
  if ($('#subAuthorUrl').value.trim() && !homepage($('#subAuthorUrl').value)) return '请填写完整的 HTTP 或 HTTPS 创作者主页';
  const invalid = files.findIndex(item => !item.submitted && (!item.prompt.trim() || item.prompt.length > LIMITS.prompt || item.negative.length > LIMITS.negative));
  if (invalid !== -1) {
    activeIndex = invalid; paint(); $('#subMore').open = true; $('#subPrompt').focus();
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
      if (result.ownerToken) localOnly = !saveOwnerRecord({...record, ownerToken:result.ownerToken}) || localOnly;
      onSubmitted?.(record);
      paint();
    }
    safeStorageSet(AUTHOR_PREF, JSON.stringify({name:common.submitter, url:homepage(common.authorUrl)}));
    frozenGroup = null;
    if (current === generation) {
      reset();
      submitForm.classList.add('is-success'); $('#subSuccess').hidden = false;
      $('#submitTitle').textContent = '投稿已提交';
      $('#subSuccessNote').textContent = localOnly ? '已送审。本浏览器未能保存撤回凭据，本页关闭前仍可管理。' : '可在「我的投稿」查看审核结果。';
      $('[data-my-submissions-open]', $('#subSuccess'))?.focus();
    } else {
      for (const item of files.filter(item => item.submitted)) URL.revokeObjectURL(item.url);
      files = files.filter(item => !item.submitted); activeIndex = 0; groupKey = '';
    }
    toast('投稿已提交，审核通过后会公开');
  } catch (err) { if (current === generation) showError(err.message || '网络错误，点提交可重试'); }
  finally { busy = false; paint(); }
}

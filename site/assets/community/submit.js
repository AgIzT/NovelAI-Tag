import { bindBackdropDismiss, closeMask, configureMask, isGlobalShortcutBlocked, isMaskOpen, openMask, trapFocus } from '../app/modal.js';
import { toast } from '../app/feedback.js';
import { animateUi, setButtonBusy, shakeInvalid } from '../app/ui-motion.js';
import { COMMUNITY_PRESET_TAGS, DEFAULT_COMMUNITY_CATEGORY, LIMITS, NSFW_ZONE_LOGIN_REQUIRED, SUBMIT_CATEGORIES,
  SUBMIT_DISABLED, SUBMIT_DISABLED_MESSAGE } from './constants.js';
import { state } from '../app/state.js';
import { communitySource } from '../app/community-codex.js';
import { readImageParams } from './png-metadata.js';
import { rememberOwnedRecord } from '../app/local-ownership.js';
import { COMMUNITY_SUBMISSIONS_KEY } from './dialog-shared.js';
import { claimOutcomeLabel, claimOwnerRecords, saveOwnerRecord } from './owner-records.js';
import { editProfileForSubmissions, loginForSubmissions, submissionAccountState } from '../app/account-slots.js';
import { effectiveDisplayName } from '../app/account-profile.js';
import { canPickModel, encodeSubmissionPreview, imageDraft, parseSubmissionTags, pickModel, sensitiveHint, titleFor, toggleSubmissionTag } from './compose-core.js';
import { DAILY_SUBMISSIONS, SUBMISSION_LIMITS } from './submission-limits.js';
import { describeUpload, oversizeMessage, uploadedBody, uploadImages } from './upload-client.js';
import { bylineAvatarHtml, categoryReason, characterEditor, modelOptions, pickImageLabel, sourceLabel } from './compose-display.js';
import { $, $$, escHtml } from './utils.js';

let submitMask;
let submitForm;
let files = [];
let activeIndex = 0;
let mode = 'set';
let context = {};
let shared = { title: '', category: DEFAULT_COMMUNITY_CATEGORY, nsfw: false };
let groupKey = '';
let pendingContextOptions = null;
let frozenGroup = null;
let busy = false;
let busyNote = '';
let todays = []; // 这份投稿每投成一篇，后台报的当天篇数
let parsing = 0;
let generation = 0;
let addQueue = Promise.resolve();
let onSubmitted = null;
let unlinkedReceipts = [];
let bindingReceipts = false;
// 投到哪个区：一次投稿（含套图、逐张投稿）整组共用。NSFW 区开关关着时恒为常规区。
let zone = 'sfw';
let zoneRequest = 0;
let zoneRulesOpen = false;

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
    $('#subDrop').focus();
  };
  $('[data-draft-keep]', submitMask).onclick = () => {
    pendingContextOptions = null;
    $('#subDraftGuard').hidden = true;
  };
  $('#subSetCover', submitMask).onclick = () => {
    if (busy || frozenGroup || mode !== 'set' || files.some(image => image.frozen || image.submitted)
      || activeIndex <= 0 || activeIndex >= files.length) return;
    // 套图的封面就是第一张：把这张挪到最前
    const [picked] = files.splice(activeIndex, 1);
    files.unshift(picked);
    activeIndex = 0;
    paint();
    toast('已设为封面');
  };
  $('[data-submit-another]', submitMask).onclick = () => { showForm(); $('#subDrop').focus(); };
  $('[data-submit-login]', submitMask).onclick = () => { void loginForSubmissions().catch(error => showError(error.message)); };
  const editProfileBtn = $('[data-submit-edit-profile]', submitMask);
  if (editProfileBtn) editProfileBtn.onclick = () => { editProfileForSubmissions(); };
  const anonymousBox = $('#subAnonymous', submitMask);
  if (anonymousBox) anonymousBox.onchange = () => { paintAccount(); paintPreview(); };
  $('[data-bind-submission]', submitMask).onclick = bindSubmitted;
  $('#subZone', submitMask).onclick = event => {
    const option = event.target.closest('[data-zone]');
    if (option) { void pickZone(option.dataset.zone, option); return; }
    if (event.target.closest('[data-zone-more]')) { zoneRulesOpen = !zoneRulesOpen; paintZone(); }
  };
  document.addEventListener('account:changed', () => { paintAccount(); paintPreview(); });
  document.addEventListener('community:detail-access', () => paintZone());
  $('#subDrop').onclick = () => { if (!busy) $('#subFile').click(); };
  $('#subFile').onchange = event => { addFiles(event.target.files); event.target.value = ''; };
  $('#subCategoryList').innerHTML = SUBMIT_CATEGORIES.map(category => '<button type="button" class="sub-cat ui-press" data-cat="' + escHtml(category) + '">' + escHtml(category) + '</button>').join('');
  $('#subCategoryList').onclick = event => {
    const button = event.target.closest('[data-cat]');
    if (!button || locked()) return;
    fieldsForEntry().category = button.dataset.cat; paint();
  };
  const presetList = $('#subPresetTags');
  if (presetList) {
    presetList.innerHTML = COMMUNITY_PRESET_TAGS.map(tag =>
      '<button type="button" class="sub-cat sub-preset-tag ui-press" data-preset-tag="' + escHtml(tag) + '" aria-pressed="false">' + escHtml(tag) + '</button>'
    ).join('');
    presetList.onclick = event => {
      const button = event.target.closest('[data-preset-tag]');
      if (!button || busy || Boolean(frozenGroup) || files.some(image => image.frozen)) return;
      const input = $('#subTags');
      if (!input) return;
      const next = toggleSubmissionTag(input.value, button.dataset.presetTag, LIMITS.tags);
      if (next.limitReached) {
        showError('话题标签最多 ' + LIMITS.tags + ' 个，删减已有标签后再选');
        return;
      }
      input.value = next.value;
      showError();
      paintPresetTags();
    };
  }
  $('#subModes').onclick = event => {
    const button = event.target.closest('[data-mode]');
    if (!button || busy || frozenGroup || files.some(item => item.submitted || item.frozen)) return;
    mode = button.dataset.mode; paint();
  };
  function selectOrRemove(event) {
    const remove = event.target.closest('[data-remove]'), pick = event.target.closest('[data-pick]');
    if (!remove && !pick) return;
    let focusSelector;
    if (remove) {
      const index = Number(remove.dataset.remove);
      if (!canRemoveImage(files[index])) return;
      const [removed] = files.splice(index, 1);
      URL.revokeObjectURL(removed.url);
      if (removed.error) showError();
      activeIndex = Math.max(0, Math.min(activeIndex - (index < activeIndex ? 1 : 0), files.length - 1));
      if (files.length && files.every(image => image.submitted)) {
        finishSubmission();
        return;
      }
      if (files.length === 1 && mode === 'batch' && !files[0].frozen) {
        mode = 'set';
        const {title, category, nsfw} = files[0];
        shared = {title, category, nsfw};
        groupKey = files[0].requestKey;
      }
      if (!files.length) reset();
      focusSelector = !files.length ? '#subDrop' : mode === 'batch'
        ? '[data-batch-index="' + Math.min(index, files.length - 1) + '"] [data-batch-field="title"]'
        : '[data-pick="' + activeIndex + '"]';
    } else {
      activeIndex = Number(pick.dataset.pick);
      focusSelector = '[data-pick="' + activeIndex + '"]';
    }
    paint();
    $(focusSelector, submitMask)?.focus();
  }
  $('#subPreviews').onclick = selectOrRemove;
  $('#subBatch').onclick = event => {
    if (toggleCharNegative(event)) return;
    if (event.target.closest('[data-remove]')) selectOrRemove(event);
    const btn = event.target.closest('[data-batch-use]');
    if (!btn || busy) return;
    const row = btn.closest('[data-batch-index]');
    const item = files[Number(row.dataset.batchIndex)];
    if (!item || item.frozen || item.submitted) return;
    const params = btn.dataset.batchUse === 'image' ? item.detected : context;
    item.prompt = params.prompt || ''; item.negative = params.negative || '';
    item.characterPrompts = structuredClone(params.characterPrompts || []);
    row.querySelector('[data-batch-field="prompt"]').value = item.prompt;
    row.querySelector('[data-batch-field="negative"]').value = item.negative;
    row.querySelector('[data-batch-characters]').innerHTML = characterEditor(item.characterPrompts);
    row.querySelector('.compose-batch-more > summary').textContent = batchDetailLabel(item);
    row.querySelector('.compose-batch-hint').textContent = categoryReason(item, item.category);
  };
  $('#subBatch').oninput = event => {
    if (busy) return;
    const target = event.target;
    const row = target.closest('[data-batch-index]');
    if (!row) return;
    const item = files[Number(row.dataset.batchIndex)];
    if (item.submitted || item.frozen) return;
    const field = target.dataset.batchField;
    if (['prompt','negative','title','category'].includes(field)) item[field] = target.value;
    else if (field === 'model') pickModel(item, target.value);
    else if (target.dataset.charField) {
      item.characterPrompts[Number(target.dataset.charIndex)][target.dataset.charField] = target.value;
      if (target.dataset.charField === 'negative') syncCharNegToggleLabel(target);
    }
    const hint = row.querySelector('.compose-batch-hint');
    hint.textContent = categoryReason(item, item.category);
  };
  $('#subBatch').onchange = event => {
    if (event.target.matches('select')) $('#subBatch').oninput(event);
  };
  $('#subContext button').onclick = () => {
    if (busy || frozenGroup) return;
    context = {}; $('#subTags').value = ''; paint(); $('#subDrop').focus();
  };
  $('#subParamChoice').onclick = event => {
    const button = event.target.closest('[data-use]');
    if (!button || locked()) return;
    const item = files[activeIndex], params = button.dataset.use === 'image' ? item.detected : context;
    if (!params) return;
    item.prompt = params.prompt || ''; item.negative = params.negative || '';
    item.characterPrompts = structuredClone(params.characterPrompts || []); paint();
  };
  $('#subCharacters').onclick = toggleCharNegative;
  $('#subCharacters').oninput = event => {
    const field = event.target;
    if (!field.dataset.charField || locked()) return;
    files[activeIndex].characterPrompts[Number(field.dataset.charIndex)][field.dataset.charField] = field.value;
    if (field.dataset.charField === 'negative') syncCharNegToggleLabel(field);
  };
  const consentBox = $('#subConsent', submitMask);
  if (consentBox) {
    consentBox.onchange = () => {
      const wrap = $('#subConsentWrap', submitMask);
      if (wrap) {
        wrap.classList.toggle('is-checked', consentBox.checked);
        wrap.classList.remove('is-invalid');
      }
      if (consentBox.hasAttribute('aria-invalid')) {
        consentBox.removeAttribute('aria-invalid');
        consentBox.removeAttribute('aria-errormessage');
        showError();
      }
    };
  }
  submitForm.addEventListener('input', event => {
    const target = event.target, item = files[activeIndex];
    if (target.hasAttribute('aria-invalid')) {
      target.removeAttribute('aria-invalid'); target.removeAttribute('aria-errormessage'); showError();
    }
    if (target.id === 'subTags') paintPresetTags();
    if (!item || locked() || target.closest('#subBatch')) return;
    if (target.id === 'subTitle') fieldsForEntry().title = target.value;
    if (target.id === 'subPrompt') item.prompt = target.value;
    if (target.id === 'subNegative') item.negative = target.value;
    if (target.id === 'subModel') pickModel(item, target.value);
    paintPreview();
  });
  submitForm.addEventListener('submit', submitCommunity);
  reset();
}

function toggleCharNegative(event) {
  const toggle = event.target.closest?.('[data-char-neg-toggle]');
  if (!toggle) return false;
  const box = toggle.closest('.compose-char')?.querySelector('[data-char-field="negative"]');
  if (!box) return false;
  const nextOpen = box.hidden;
  box.hidden = !nextOpen;
  toggle.setAttribute('aria-expanded', String(nextOpen));
  if (nextOpen && !box.disabled) box.focus();
  return true;
}

function syncCharNegToggleLabel(textarea) {
  const toggle = textarea.closest?.('.compose-char')?.querySelector('[data-char-neg-toggle]');
  if (toggle) toggle.textContent = textarea.value.trim() ? '负面 · 已填' : '＋ 负面';
}

function applyContextOptions(options) {
  context = { ...options }; delete context.files; delete context.trigger;
  $('#subTags').value = options.topic || '';
}

export function openSubmitDialog(trigger = document.activeElement, options = {}) {
  if (SUBMIT_DISABLED) { toast(SUBMIT_DISABLED_MESSAGE, '!'); return; }
  if (!submitMask) return;
  if (!isMaskOpen(submitMask)) generation++;
  pendingContextOptions = null;
  $('#subDraftGuard').hidden = true;
  const withContext = options.refEntry || options.topic || options.prompt || options.negative || options.characterPrompts?.length;
  let needsGuard = false;
  if (withContext && !busy && !frozenGroup && !files.some(item => item.frozen || item.submitted)) {
    if (files.length && (context.refEntry?.entryId !== options.refEntry?.entryId || context.refEntry?.codexId !== options.refEntry?.codexId ||
      context.topic !== options.topic || context.prompt !== options.prompt)) {
      // 草稿里已有图：先照旧打开，在弹窗顶部问要不要换成新来源（原来用浏览器自带的 confirm）
      pendingContextOptions = options;
      needsGuard = true;
    } else applyContextOptions(options);
  } else if (!withContext && !files.length && !busy && !isMaskOpen(submitMask) && Object.keys(context).length) {
    context = {}; $('#subTags').value = '';
  }
  // 新开一份投稿时默认投当前所在的区；草稿里已有图就保留原来的选择。
  if (!isMaskOpen(submitMask) && !files.length && !busy) { zone = defaultZone(); zoneRulesOpen = false; }
  if (!communitySource.peek()) {
    const probe = typeof communitySource.readMeta === 'function' ? communitySource.readMeta() : communitySource.load();
    void probe.then(() => paintZone(), () => {});
  }
  showForm();
  $('#subDraftGuard').hidden = !needsGuard;
  openMask(submitMask, trigger, options.historyMode ? {historyMode: options.historyMode} : {});
  if (needsGuard) requestAnimationFrame(() => $('[data-draft-keep]', submitMask)?.focus());
  else if (options.files?.length) void addFiles(options.files);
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
  if ($('#submitTitle')) $('#submitTitle').textContent = '投稿到社区绘集';
  if ($('#subWork')) paint();
}

function paintAccount() {
  const { available, user } = submissionAccountState();
  const sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen);
  const strip = $('#subAccount');
  if (strip) {
    // 已登录时顶部署名卡已展示账号身份，无需再显示游客登录提示条。
    strip.hidden = !available || Boolean(user);
    strip.querySelector('span').textContent = '管理凭据仅存本机，登录后可跨设备管理。';
    const loginBtn = strip.querySelector('[data-submit-login]');
    if (loginBtn) {
      loginBtn.textContent = '登录以署名投稿';
      loginBtn.disabled = busy;
    }
  }
  const byline = $('#subByline');
  if (byline) {
    const anonCheck = $('#subAnonymous');
    if (!user && anonCheck) anonCheck.checked = false;
    const anonymous = !user || Boolean(anonCheck?.checked);
    const resolvedName = user ? (effectiveDisplayName(user.displayName, user.uid) || '已登录账号') : '';
    const avatarBox = $('#subBylineAvatar');
    if (avatarBox) avatarBox.innerHTML = bylineAvatarHtml(user, anonymous);
    const nameEl = $('#subBylineName');
    if (nameEl) nameEl.textContent = anonymous ? '匿名投稿' : resolvedName;
    const noteEl = $('#subBylineNote');
    if (noteEl) {
      noteEl.textContent = !user
        ? (available ? '游客匿名公开 · 登录后可署名' : '当前以匿名方式公开展示')
        : anonymous
          ? '对外匿名 · 可在「我的投稿」管理'
          : user.authorUrl
            ? '账号署名公开并附创作者主页'
            : '以当前账号署名与头像公开';
    }
    const editBtn = $('[data-submit-edit-profile]', submitMask);
    if (editBtn) {
      editBtn.hidden = !user;
      editBtn.disabled = sealed;
    }
    const anonWrap = $('#subAnonymousWrap');
    if (anonWrap) anonWrap.hidden = !user;
    if (anonCheck) anonCheck.disabled = sealed;
  }
  const limit = $('#subBatchLimit');
  if (limit) {
    const remaining = files.filter(image => !image.submitted).length;
    const perDay = user ? DAILY_SUBMISSIONS.account : DAILY_SUBMISSIONS.guest;
    limit.hidden = mode !== 'batch' || remaining <= perDay;
    const canGroup = !files.some(image => image.submitted || image.frozen);
    const options = [canGroup && '合为套图', user ? '移除几张' : available && '登录后逐张投稿'].filter(Boolean);
    limit.textContent = `${user ? '每个账号' : '未登录'}每天最多投 ${perDay} 篇${options.length ? '，可' + options.join('或') : ''}。`;
  }
  paintZone();
  const bind = $('[data-bind-submission]', submitMask);
  if (bind) {
    bind.hidden = !available || !unlinkedReceipts.length;
    bind.disabled = bindingReceipts;
    bind.textContent = user ? '将本次投稿加入账号' : unlinkedReceipts.length > 1 ? '登录并绑定本次投稿' : '登录并绑定此投稿';
    const note = $('#subClaimNote');
    if (note) note.hidden = bind.hidden;
  }
}

async function bindSubmitted() {
  if (bindingReceipts || !unlinkedReceipts.length) return;
  const current = generation, receipts = unlinkedReceipts.slice();
  let linkedAny = false;
  bindingReceipts = true; paintAccount();
  try {
    const user = submissionAccountState().user || await loginForSubmissions();
    if (!user || current !== generation) return;
    const results = await claimOwnerRecords(receipts, user.id, batch => {
      if (batch.some(row => row.status === 'linked')) linkedAny = true;
    });
    if (current !== generation || submissionAccountState().user?.id !== user.id) return;
    const titles = new Map(receipts.map(row => [row.id, row.title]));
    $('#subSuccessNote').textContent = results.map(row => '《' + titles.get(row.id) + '》' + claimOutcomeLabel(row.status)).join('；') + '。';
    unlinkedReceipts = [];
  } catch (error) {
    if (current === generation) $('#subSuccessNote').textContent = error.message;
  } finally {
    if (linkedAny) document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { claimed: true } }));
    bindingReceipts = false;
    paintAccount();
  }
}

function zoneOpen() {
  return typeof communitySource.peekNsfwZone === 'function'
    ? communitySource.peekNsfwZone()
    : communitySource.peek()?.communityFeatures?.nsfwZone === true;
}

function defaultZone() {
  const inNsfwZone = document.body.classList.contains('community-view') && state.communityZone === 'nsfw';
  return inNsfwZone && zoneOpen() && state.allowNsfw && submissionAccountState().user ? 'nsfw' : 'sfw';
}

// 选 NSFW 区要先登录、再完成成人内容确认；缺哪步就接着打开哪步，都完成后选中。
async function pickZone(next, trigger) {
  if (busy || frozenGroup || files.some(image => image.frozen || image.submitted) || !zoneOpen()) return;
  const request = ++zoneRequest;
  if (next !== 'nsfw') { zone = 'sfw'; paintZone(); return; }
  let user = submissionAccountState().user;
  try {
    // 登录框关上时就带回账号；页面上的账号状态稍后才更新，这里不等它。
    user ||= await loginForSubmissions();
  } catch (error) { showError(error.message); return; }
  if (request !== zoneRequest || !user) return;
  document.dispatchEvent(new CustomEvent('atlas:request-nsfw', { detail: { trigger, onGranted: () => {
    if (request !== zoneRequest || !isMaskOpen(submitMask)) return;
    zone = 'nsfw';
    showError();
    paintZone();
  } } }));
}

function paintZone() {
  const box = $('#subZone');
  if (!box) return;
  const open = zoneOpen();
  if (!open) zone = 'sfw';
  box.hidden = !open;
  const note = $('.compose-nsfw-note', submitMask);
  if (note) note.hidden = open;
  const tip = $('#subZoneTip');
  const rules = $('#subZoneRules');
  if (!open) { tip.hidden = rules.hidden = true; return; }
  const { user } = submissionAccountState();
  const nsfw = zone === 'nsfw';
  const sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen || image.submitted);
  const seg = $('.compose-zone-seg', box);
  seg.style.setProperty('--seg-index', nsfw ? '1' : '0');
  seg.classList.toggle('is-nsfw', nsfw);
  for (const option of $$('[data-zone]', box)) {
    option.setAttribute('aria-checked', String(option.dataset.zone === zone));
    option.disabled = sealed;
  }
  // 顶栏下只在游客停在常规区时提示一行要先登录；规则收在「细则」里。
  tip.textContent = !nsfw && !user ? '投「NSFW 区」要先登录' : '';
  tip.hidden = !tip.textContent;
  $('[data-zone-more]', box).setAttribute('aria-expanded', String(zoneRulesOpen));
  rules.hidden = !zoneRulesOpen;
  rules.innerHTML = nsfw
    ? '<li>一组作品只投一个区：只要有一张属于 NSFW，整组投这里。</li>' +
      '<li>不收 R18G（血腥、猎奇、重口），审核判为 R18G 会退回。</li>'
    : '<li>轻度性感（擦边）的作品投这里。</li>' +
      (user ? '<li>审核判为 NSFW 的稿件会改投到「NSFW 区」，「我的投稿」里会标出。</li>'
        : '<li>游客稿件被判为 NSFW 会退回。</li>');
}

function showError(message = '') { const box = $('#subErr'); if (box) box.textContent = message; }
function fieldsForEntry() { return mode === 'batch' ? files[activeIndex] : shared; }
function locked() { const item = files[activeIndex]; return busy || Boolean(frozenGroup || item?.submitted || item?.frozen); }
function canRemoveImage(item) { return Boolean(item && !busy && !frozenGroup && !item.submitted && !item.frozen); }

function reset() {
  for (const item of files) URL.revokeObjectURL(item.url);
  files = []; activeIndex = 0; mode = 'set'; groupKey = ''; frozenGroup = null; todays = [];
  shared = {title:'', category:DEFAULT_COMMUNITY_CATEGORY, nsfw:false}; context = {};
  submitForm.reset();
  for (const field of $$('[aria-invalid]', submitForm)) {
    field.removeAttribute('aria-invalid'); field.removeAttribute('aria-errormessage');
  }
  const anonCheck = $('#subAnonymous');
  if (anonCheck) anonCheck.checked = false;
  $('#subMore').open = false;
  showError(); paint();
}

export function addFiles(list) {
  if (busy || frozenGroup || files.some(item => item.submitted || item.frozen)) return Promise.resolve();
  const batch = Array.from(list || []), current = generation, problems = [];
  // 一次选多张时，前面没收下的原因不能被后面成功的盖掉。
  const refuse = message => { problems.push(message); showError(problems.join('；')); };
  parsing++; paintBusy();
  const job = addQueue.then(async () => {
    for (const file of batch) {
      if (generation !== current) break;
      if (files.length >= SUBMISSION_LIMITS.imageCount) { refuse('图片最多 ' + SUBMISSION_LIMITS.imageCount + ' 张'); break; }
      if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '') && !/\.(png|jpe?g|webp)$/i.test(file.name || '')) {
        refuse('请选择 PNG、JPEG 或 WebP 图片'); continue;
      }
      const oversize = oversizeMessage(file);
      if (oversize) { refuse(oversize); continue; }
      try {
        const meta = await readImageParams(file);
        if (generation !== current) break;
        const compressed = await compressImage(file);
        if (generation !== current) break;
        const upload = await describeUpload(file, compressed.blob);
        if (generation !== current) break;
        const item = { ...imageDraft(file, meta, context), ...compressed, file, upload, url:URL.createObjectURL(compressed.blob) };
        if (!files.length) {
          shared = {title:item.title, category:item.category, nsfw:item.nsfw};
          $('#subMore').open = !item.prompt || Boolean(context.prompt && context.prompt !== item.prompt);
        }
        if (item.nsfw) shared.nsfw = true;
        files.push(item); showError(problems.join('；')); paint();
      } catch (error) { if (generation === current) refuse(error.message || '图片处理失败'); }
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

  const blob = await encodeSubmissionPreview(canvas);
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
  const dropLabel = $('#subDrop strong');
  if (dropLabel) {
    const compact = files.length > 0;
    const pickText = parsing ? (compact ? '读取中…' : '正在读取图片…')
      : compact ? (files.length >= SUBMISSION_LIMITS.imageCount ? `已满 ${SUBMISSION_LIMITS.imageCount} 张` : (mode === 'batch' ? '继续添加图片' : '加图'))
        : pickImageLabel();
    if (dropLabel.textContent !== pickText) dropLabel.textContent = pickText;
  }
  button.disabled = busy || parsing > 0;
  const remaining = files.filter(item => !item.submitted).length;
  button.lastElementChild.textContent = busy ? busyNote || '正在提交…' : parsing ? '正在读取图片…'
    : mode === 'batch' && files.length > 1 ? '提交剩余 ' + remaining + ' 条' : '提交投稿';
  setButtonBusy(button, button.disabled);
}

function paintPresetTags(sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen)) {
  const list = $('#subPresetTags');
  if (!list) return;
  const tags = parseSubmissionTags($('#subTags')?.value || '');
  $$('[data-preset-tag]', list).forEach(button => {
    const active = tags.includes(button.dataset.presetTag);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.disabled = sealed;
  });
  const hint = $('#subPresetTagsHint');
  if (hint) {
    const prefix = mode === 'batch' && files.length > 1 ? '本批共用 · ' : '';
    hint.textContent = tags.length ? `${prefix}已选 ${tags.length} / ${LIMITS.tags}` : `${prefix}可选，最多 ${LIMITS.tags} 个`;
  }
}

function paintPreview() {
  const item = files[activeIndex];
  if (!item) return;
  const { user } = submissionAccountState();
  const anonymous = !user || Boolean($('#subAnonymous')?.checked);
  const credit = anonymous ? '匿名' : (effectiveDisplayName(user.displayName, user.uid) || '匿名');
  $('#subPreviewTitle').textContent = fieldsForEntry().title || titleFor(item);
  $('#subCategoryHint').textContent = categoryReason(item, fieldsForEntry().category);
  $('#subPreviewCredit').textContent = [fieldsForEntry().category, credit, item.model, files.length > 1 ? (mode === 'set' && activeIndex === 0 ? '封面 · 1 / ' : '图 ' + (activeIndex + 1) + ' / ') + files.length : ''].filter(Boolean).join(' · ');
}

function batchDetailLabel(item) {
  return '负面与角色词' + (item.characterPrompts.length ? ' · ' + item.characterPrompts.length + ' 组角色' : '');
}

function paintBatch() {
  const batch = $('#subBatch');
  batch.hidden = mode !== 'batch';
  if (batch.hidden) return;
  $('#subBatchRows').innerHTML = files.map((item, index) => {
    const disabled = (item.submitted || item.frozen || busy) ? ' disabled' : '';
    const num = index + 1;
    const remove = canRemoveImage(item) ? '<button type="button" class="sub-remove ui-press" data-remove="' + index + '" aria-label="移除第 ' + num + ' 张图">×</button>' : '';
    const sourceChoices = item.detected && (context.prompt || context.negative || context.characterPrompts?.length)
      ? '<div class="compose-param-choice"><button class="ui-press" type="button" data-batch-use="source"' + disabled + '>带入来源词</button>' +
        '<button class="ui-press" type="button" data-batch-use="image"' + disabled + '>恢复原图词</button></div>' : '';
    return '<section class="compose-batch-row" data-batch-index="' + index + '"><div class="compose-batch-image"><img src="' + item.url + '" alt="图 ' + num + '">' + remove + '</div>' +
      '<div class="compose-batch-fields"><input aria-label="图 ' + num + ' 标题" data-batch-field="title" maxlength="60" value="' + escHtml(item.title) + '"' + disabled + '>' +
      '<div class="compose-batch-meta"><select aria-label="图 ' + num + ' 分类" data-batch-field="category"' + disabled + '>' + SUBMIT_CATEGORIES.map(cat =>
        '<option' + (item.category === cat ? ' selected' : '') + '>' + escHtml(cat) + '</option>').join('') + '</select>' +
      (canPickModel(item) ? '<select aria-label="图 ' + num + ' 所用模型" data-batch-field="model"' + disabled + '>' + modelOptions(item.model, '所用模型（可选）') + '</select>' : '') + '</div>' +
      '<textarea class="mono" rows="2" aria-label="图 ' + num + ' 正向提示词" placeholder="填写正向提示词" data-batch-field="prompt" maxlength="' + LIMITS.prompt + '"' + disabled + '>' + escHtml(item.prompt) + '</textarea>' +
      '<div class="compose-batch-signals"><span class="compose-signal' + (item.detected ? '' : ' is-manual') + '">' + escHtml(sourceLabel(item.detected)) +
      '</span> <small class="compose-batch-hint">' + escHtml(categoryReason(item, item.category)) + '</small></div>' +
      '<details class="compose-batch-more"><summary>' + batchDetailLabel(item) +
      '</summary><textarea rows="2" aria-label="图 ' + num + ' 负面提示词" data-batch-field="negative" maxlength="' + LIMITS.negative + '"' + disabled + '>' + escHtml(item.negative) +
      '</textarea><div data-batch-characters>' + characterEditor(item.characterPrompts, disabled) + '</div>' + sourceChoices + '</details>' +
      (item.submitted || item.error ? '<small role="status">' + escHtml(item.submitted ? '已提交' : item.error) + '</small>' : '') + '</div></section>';
  }).join('');
}

function paint() {
  const drop = $('#subDrop');
  const keepDropFocus = drop && document.activeElement === drop;
  paintAccount();
  const item = files[activeIndex], has = Boolean(item);
  const sealed = busy || Boolean(frozenGroup) || files.some(image => image.frozen);
  $('#subWork').hidden = !has; $('#subGo').hidden = !has;
  const consentWrap = $('#subConsentWrap');
  if (consentWrap) {
    consentWrap.hidden = !has;
    consentWrap.classList.toggle('is-checked', Boolean($('#subConsent')?.checked));
    if (!has) consentWrap.classList.remove('is-invalid');
  }
  submitForm.classList?.toggle('has-files', has);
  submitForm.classList?.toggle('is-batch', has && mode === 'batch');
  const emptyWrap = $('#subEmptyWrap');
  const dropSlot = $('#subDropSlot');
  if (drop && emptyWrap && dropSlot) {
    const targetParent = has ? dropSlot : emptyWrap;
    if (drop.parentElement !== targetParent) targetParent.append(drop);
    emptyWrap.hidden = has;
  }
  const ctx = $('#subContext');
  ctx.hidden = !Object.keys(context).length;
  ctx.querySelector('span').textContent = context.refEntry ? '灵感来自《' + (context.refEntry.title || '法典词条') + '》'
    : context.topic ? '参与话题 · ' + context.topic : '已带入来源提示词';
  paintBusy();
  if (drop) {
    drop.disabled = has ? sealed || files.some(image => image.submitted) || files.length >= SUBMISSION_LIMITS.imageCount : busy;
    // 移动选图按钮或达到张数上限都会丢焦点，先把焦点带回投稿弹窗。
    if (keepDropFocus && isMaskOpen(submitMask) && !isGlobalShortcutBlocked(null, submitMask)) {
      const target = drop.disabled ? $('[data-close-submit]', submitMask) : drop;
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    }
  }
  if (!has) return;
  const entry = fieldsForEntry();
  $('.compose-main', submitMask).hidden = mode === 'batch';
  $('#subMore').hidden = mode === 'batch';
  $('#subModeCount').textContent = files.length + ' 张作品';
  $('#subModes').hidden = files.length < 2;
  paintBatch();
  $$('[data-mode]', submitMask).forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    button.disabled = busy || Boolean(frozenGroup) || files.some(image => image.submitted || image.frozen);
  });
  $('#subTitle').value = entry.title; $('#subCategory').value = entry.category;
  $('#subPrompt').value = item.prompt; $('#subNegative').value = item.negative;
  $$('[data-cat]', submitMask).forEach(button => {
    const active = button.dataset.cat === entry.category;
    button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); button.disabled = locked();
  });
  paintPresetTags(sealed);
  $('#subPromptSrc').textContent = sourceLabel(item.detected);
  $('#subPromptSrc').classList.toggle('is-manual', !item.detected);
  $('#subModelField').hidden = !canPickModel(item);
  $('#subModel').value = canPickModel(item) ? item.model : '';
  const preview = $('#subPreviewImage');
  if (preview.getAttribute('src') !== item.url) {
    if (preview.hasAttribute('src') && mode === 'set') {
      animateUi(preview, [{opacity:.55}, {opacity:1}], {duration:160});
    }
    preview.src = item.url;
  }
  paintPreview();
  $('#subHint').textContent = sensitiveHint(item.prompt, item.characterPrompts) ? '提示词看起来好像有NSFW,提示核对分区' : '';
  $('#subCharacters').innerHTML = characterEditor(item.characterPrompts, locked() ? ' disabled' : '');
  $('#subCharacters').hidden = !item.characterPrompts.length;
  $('#subParamChoice').hidden = !(item.detected && (context.prompt || context.negative || context.characterPrompts?.length));
  $$('#subTitle,#subPrompt,#subNegative,#subModel,#subCharacters textarea,[data-use]', submitMask).forEach(el => el.disabled = locked());
  $$('#subAnonymous,#subComment,#subTags,#subConsent,#subContext button,[data-submit-edit-profile]', submitMask).forEach(el => el.disabled = sealed);
  $('#subSetCover').hidden = !(mode === 'set' && files.length > 1 && activeIndex > 0 && !busy && !frozenGroup
    && !files.some(image => image.submitted || image.frozen));
  $('#subPreviews').innerHTML = files.map((image, i) => '<div class="sub-preview' + (i === activeIndex ? ' is-current' : '') + '">' +
    '<button type="button" class="sub-select ui-press" data-pick="' + i + '" aria-pressed="' + (i === activeIndex) + '" aria-label="编辑第 ' + (i+1) + ' 张"><img src="' + image.url + '" alt=""><span>' + (image.submitted ? '已提交' : mode === 'set' && files.length > 1 && i === 0 ? '封面' : '图 ' + (i+1)) + '</span></button>' +
    (canRemoveImage(image) ? '<button class="sub-remove ui-press" type="button" aria-label="移除第 ' + (i+1) + ' 张" data-remove="' + i + '">×</button>' : '') + '</div>').join('');
  const summaries = files.map((image, i) => {
    const note = image.submitted ? '已提交' : image.error || '';
    return note ? '图 ' + (i+1) + ' · ' + note : '';
  });
  $('#subProgress').textContent = summaries.filter(Boolean).join('\n');
}

function focusInvalid(field) {
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-errormessage', 'subErr');
  field.focus(); shakeInvalid(field);
}

function validate() {
  if (!files.length) return '请先添加图片';
  if (zone === 'nsfw' && zoneOpen()) {
    if (!submissionAccountState().user) return NSFW_ZONE_LOGIN_REQUIRED;
    if (!state.allowNsfw) return '先完成成人内容确认，再投到 NSFW 区';
  }
  if (!$('#subConsent').checked) {
    const wrap = $('#subConsentWrap');
    if (wrap) { wrap.classList.add('is-invalid'); shakeInvalid(wrap); }
    focusInvalid($('#subConsent'));
    return '请确认作品为本人生成或已获授权同意公开展示';
  }
  const invalid = files.findIndex(item => !item.submitted && (!item.prompt.trim() || item.prompt.length > LIMITS.prompt || item.negative.length > LIMITS.negative));
  if (invalid !== -1) {
    activeIndex = invalid; paint();
    const invalidField = files[invalid].negative.length > LIMITS.negative ? 'negative' : 'prompt';
    if (mode === 'batch') {
      const row = $('[data-batch-index="' + invalid + '"]', submitMask);
      if (invalidField === 'negative') row.querySelector('details').open = true;
      focusInvalid(row.querySelector('[data-batch-field="' + invalidField + '"]'));
    } else {
      if (invalidField === 'negative') $('#subMore').open = true;
      focusInvalid($(invalidField === 'negative' ? '#subNegative' : '#subPrompt'));
    }
    return '请核对图 ' + (invalid + 1) + ' 的正负提示词，正向必填且每项最多 ' + LIMITS.prompt + ' 字';
  }
  return '';
}

// 账号当天投到第几篇时提醒一次每日上限；逐张投稿跨过那一篇也提醒，数字按最后一篇算。
function dailyReminder() {
  const last = todays.at(-1);
  if (!last || last.limit !== DAILY_SUBMISSIONS.account || !todays.some(today => today.count === DAILY_SUBMISSIONS.remindAt)) return '';
  return `今天已经投了 ${last.count} 篇，谢谢分享！为了防止刷稿，目前每个账号每天最多投 ${last.limit} 篇，撤回的也算在内。` +
    (last.remaining ? `今天还可以投 ${last.remaining} 篇。` : '明天 0 点后可以继续投。');
}

function finishSubmission() {
  const reminder = dailyReminder();
  const localOnly = files.some(item => item.unsavedReceipt);
  unlinkedReceipts = files.map(item => item.unlinkedReceipt).filter(Boolean);
  reset();
  submitForm.classList.add('is-success'); $('#subSuccess').hidden = false;
  $('#submitTitle').textContent = '投稿已提交';
  $('#subSuccessNote').textContent = localOnly && unlinkedReceipts.length ? '已提交。本浏览器未能保存撤回凭据，本页关闭前仍可管理。'
    : '可在「我的投稿」查看结果。';
  const todayNote = $('#subTodayNote');
  if (todayNote) { todayNote.textContent = reminder; todayNote.hidden = !reminder; }
  $('[data-my-submissions-open]', $('#subSuccess'))?.focus();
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
    anonymous: Boolean(account.user && $('#subAnonymous')?.checked),
    comment: $('#subComment').value.trim(),
    tags: $('#subTags').value.trim(), consent: $('#subConsent').checked, refEntry: context.refEntry,
  };
  groupKey ||= crypto.randomUUID();
  const expectedUserId = account.available ? account.user?.id || '' : undefined;
  const progress = note => { busyNote = note; paintBusy(); };
  for (const item of files) item.error = '';
  busy = true; showError(); paint();
  try {
    for (const [jobIndex, group] of jobs.entries()) {
      const first = group[0], entry = split ? first : shared;
      const requestKey = split ? first.requestKey : groupKey;
      const details = {...common, title:entry.title || titleFor(first), category:entry.category, nsfw:zone === 'nsfw' && zoneOpen(), requestKey};
      const frozenBody = split ? first.frozen : frozenGroup;
      // 结果不明的那次原样重发，不用再传图。
      if (!frozenBody) {
        let sending = false;
        try {
          await uploadImages(group, { requestKey, expectedUserId,
            check: today => {
              const left = jobs.length - jobIndex;
              if (today.remaining >= left) return;
              const canGroup = !files.some(image => image.submitted || image.frozen);
              throw new Error(`今天还可以投 ${today.remaining} 篇，这里有 ${left} 张。移除几张${canGroup ? '，或改成「合为套图」' : '再提交'}`);
            },
            onProgress: (done, total) => { sending = true; progress(split
              ? (jobs.length > 1 ? `正在提交 ${jobIndex + 1} / ${jobs.length}` : '') : total > 1 ? `正在上传 ${done} / ${total}` : '正在上传…'); },
          });
        // 还没开始传就停下，是篇数或账号的问题，不算在某一张上。
        } catch (err) { if (split && sending) first.error = err.message; throw err; }
        if (!split) progress('');
      }
      const body = frozenBody || uploadedBody(group, details);
      if (account.available && !body.has('expectedUserId')) body.set('expectedUserId', expectedUserId);
      if (split) first.frozen = body; else frozenGroup = body;
      let result;
      try {
        const response = await fetch('/api/submit', {method:'POST', headers:{'Idempotency-Key':requestKey}, body});
        result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok || !result.id) {
          // 已收到但还在处理的请求，以及先前结果不明的请求，需要原样重试。
          const rejected = typeof result.error === 'string' && response.status >= 400 && response.status < 500
            && response.status !== 408 && (response.status !== 409 || result.code === 'ACCOUNT_CHANGED');
          // 图没传全：后台确认过这篇还没投成，解开后重新提交会接着传。
          if ((!frozenBody && rejected) || result.code === 'UPLOAD_INCOMPLETE') {
            if (split) first.frozen = null; else frozenGroup = null;
          }
          throw new Error(result.error || '提交没成功，点「提交投稿」重试');
        }
      } catch (err) {
        first.error = err.message || '网络中断，请重试'; throw err;
      }
      for (const item of group) { item.submitted = true; item.frozen = null; item.error = ''; }
      if (result.today) todays.push(result.today);
      const record = {id:result.id, title:details.title, createdAt:Date.now()};
      rememberOwnedRecord(COMMUNITY_SUBMISSIONS_KEY, record);
      if (result.ownerToken) {
        const receipt = {...record, ownerToken:result.ownerToken, thumbnail: details.nsfw || first.nsfw ? '' : first.receiptThumbnail};
        first.unlinkedReceipt = result.accountLinked ? null : receipt;
        first.unsavedReceipt = !saveOwnerRecord(receipt);
      }
      onSubmitted?.(record);
      paint();
    }
    frozenGroup = null;
    if (current === generation) {
      finishSubmission();
    } else {
      for (const item of files.filter(item => item.submitted)) URL.revokeObjectURL(item.url);
      files = files.filter(item => !item.submitted); activeIndex = 0; groupKey = ''; todays = [];
    }
    toast('已提交投稿');
  } catch (err) { if (current === generation) showError(err.message || '网络错误，点提交可重试'); }
  finally { busy = false; busyNote = ''; paint(); }
}

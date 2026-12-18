// 社区绘集与管理端低风险回归：node tools/test_community_frontend_low_risk.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const asDataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const stripImports = source => source.replace(/^import[\s\S]*?;\r?\n/gm, '');
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
// submit.js 从 compose-display.js 引署名头像；测试里直接用真实实现。
const bylineHelperSource = await readFile(new URL('../site/assets/community/compose-display.js', import.meta.url), 'utf8').then(raw => {
  const src = raw.replace(/\r\n/g, '\n');
  const start = src.indexOf('export function bylineAvatarHtml');
  return src.match(/^const DEFAULT_AVATAR_ICON = .*$/m)[0] + '\n' + src.slice(start, src.indexOf('\n}\n', start) + 3).replace('export ', '');
});

// 当前终态和历史机审结果分别统计。人工翻案或重复上架保留历史记录。
{
  const { matchesModerationFilter } = await import('../site/assets/admin/state.js');
  const { moderationLabel } = await import('../site/assets/admin/moderation.js');
  const review = (decision, status, decidedAt = 17) => ({
    status,
    publishedAt: status === 'approved' ? decidedAt : 0,
    rejectedAt: status === 'rejected' ? decidedAt : 0,
    moderation: { decision, applied: decision, checkedAt: 17 },
  });
  const approved = review('approve', 'approved');
  const rejected = review('reject', 'rejected');
  for (const item of [approved, rejected]) {
    assert.equal(matchesModerationFilter(item, 'auto', item.status), true);
    assert.equal(matchesModerationFilter(item, 'manual', item.status), false);
    assert.match(moderationLabel(item).text, /^机审自动/);
  }
  for (const item of [review('reject', 'approved'), review('approve', 'rejected'), review('approve', 'approved', 18)]) {
    assert.equal(matchesModerationFilter(item, 'auto', item.status), false);
    assert.equal(matchesModerationFilter(item, 'manual', item.status), true);
    assert.match(moderationLabel(item).text, /^机审曾自动/);
  }
  const legacy = { status: 'approved', moderation: { decision: 'approve', applied: 'approve' } };
  assert.equal(matchesModerationFilter(legacy, 'auto', legacy.status), true);
}

// localStorage 属性本身抛 SecurityError 时，作者偏好和本机投稿回执仍可用。
{
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('blocked', 'SecurityError'); },
  });
  try {
    const utils = await import(new URL('../site/assets/community/utils.js?blocked-storage', import.meta.url));
    assert.equal(utils.safeStorageGet('missing'), null);
    assert.equal(utils.safeStorageSet('key', 'value'), false);

    const { ownerRecords, saveOwnerRecord } = await import('../site/assets/community/owner-records.js?blocked-storage');
    const receipt = { id: 'owned-test', ownerToken: 'fixture', title: '未持久化的回执' };
    assert.equal(saveOwnerRecord(receipt), false);
    assert.deepEqual(ownerRecords().get(receipt.id), receipt, '存储受限时仍可在同一会话管理投稿');
  } finally {
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor);
    else delete globalThis.localStorage;
  }
}

function submitModuleSource(testKey, { withFiles = false } = {}) {
  return readFile(new URL('../site/assets/community/submit.js', import.meta.url), 'utf8').then(raw => {
    let source = stripImports(raw)
      .replace(/let submitMask;\r?\nlet submitForm;/, `
let submitMask = globalThis.${testKey}.mask;
let submitForm = globalThis.${testKey}.form;`);
    if (withFiles) {
      source = source.replace('let files = [];', `let files = [globalThis.${testKey}.fileItem];`);
    }
    // These fixtures exercise races with a panel that has been reopened. Rendering is covered in Chrome.
    source = source.replace('function paint() {', 'function paint() { return;')
      .replace('function paintBusy() {', 'function paintBusy() { return;');
    source += '\nexport { submitCommunity };\n';
    return `
const closeMask = mask => { mask.open = false; };
const isMaskOpen = mask => Boolean(mask?.open);
const openMask = mask => { mask.open = true; };
const trapFocus = () => {};
const toast = (...args) => globalThis.${testKey}.toasts.push(args);
const DEFAULT_COMMUNITY_CATEGORY = '随手分享';
const LIMITS = { imageBytes: 1e9, prompt: 8000, negative: 8000 };
const SUBMISSION_LIMITS = { imageCount: 25 };
const DAILY_SUBMISSIONS = { account: 8, guest: 2, remindAt: 5 };
const describeUpload = async () => ({});
const oversizeMessage = () => '';
const uploadImages = async () => {};
const SUBMIT_CATEGORIES = ['随手分享'];
const SUBMIT_DISABLED = false;
const SUBMIT_DISABLED_MESSAGE = '';
// 分区：这些用例都停在常规区，NSFW 区未开放，不触发加载。
const NSFW_ZONE_LOGIN_REQUIRED = 'NSFW 区只收登录账号的投稿，登录后再投';
const state = { communityZone: 'sfw', allowNsfw: false };
const communitySource = {
  peek: () => globalThis.${testKey}.communityPeek === undefined ? { communityFeatures: {} } : globalThis.${testKey}.communityPeek,
  peekNsfwZone: () => globalThis.${testKey}.nsfwZone === true,
  readMeta: async () => { globalThis.${testKey}.metaCalls = (globalThis.${testKey}.metaCalls || 0) + 1; return { nsfwZone: globalThis.${testKey}.nsfwZone === true }; },
  load: async () => { globalThis.${testKey}.loadCalls = (globalThis.${testKey}.loadCalls || 0) + 1; return null; },
};
const readImageParams = (...args) => globalThis.${testKey}.readImageParams(...args);
const safeStorageGet = key => globalThis.${testKey}.storage?.[key] ?? null;
const safeStorageSet = () => true;
const saveOwnerRecord = () => true;
const submissionAccountState = () => globalThis.${testKey}.account || ({ available:false, user:null });
const editProfileForSubmissions = () => true;
const loginForSubmissions = async () => null;
const AVATAR_PRESETS = [{ id: 'aurora', bg: 'linear-gradient(#fff,#000)', fg: '#111' }];
const findAvatarPreset = id => AVATAR_PRESETS.find(p => p.id === id) || null;
const avatarInitial = (name, uid) => (name ? [...name][0] : uid ? '用' : 'A');
${bylineHelperSource}
const effectiveDisplayName = (name, uid) => (name || (uid ? '用户 #' + uid : ''));
const titleFor = item => item.title;
const uploadedBody = () => new FormData();
const $ = selector => globalThis.${testKey}.elements.get(selector) || null;
const $$ = () => [];
const escHtml = value => String(value ?? '');
const rememberOwnedRecord = () => {};
const COMMUNITY_SUBMISSIONS_KEY = 'test-community-submissions';
${source}`;
  });
}

// 旧上传完成时，不得清空或关闭已重新打开的新会话。
{
  let resolveFetch;
  let resets = 0;
  const mask = { open: false };
  const form = { reset: () => { resets += 1; } };
  const prompt = { value: 'old prompt' };
  const title = { value: 'old title' };
  const submit = { disabled: false, textContent: '' };
  const elements = new Map([
    ['#subDraftGuard', { hidden: true }],
    ['#subPrompt', prompt], ['#subTitle', title], ['#subNegative', { value: '' }],
    ['#subComment', { value: '' }], ['#subCategory', { value: '随手分享' }],
    ['#subTags', { value: '' }], ['#subAnonymous', { checked: false }], ['#subNsfw', { checked: false }],
    ['#subGo', submit], ['#subErr', { textContent: '' }], ['#subPromptSrc', { className: '', textContent: '' }],
    ['#subConsent', {checked:true}],
    ['#subMore', { open: false }], ['#subPreviews', { set innerHTML(_value) {}, appendChild() {} }],
  ]);
  const fileItem = {
    blob: new Blob(['compressed'], { type: 'image/jpeg' }),
    noOriginal: true,
    width: 10,
    height: 10,
    params: null,
    title:'old title', prompt:'old prompt', negative:'', characterPrompts:[], submitted:false,
  };
  globalThis.__communitySubmitUploadRace = {
    mask, form, elements, fileItem, toasts: [], readImageParams: async () => null,
  };
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: () => new Promise(resolve => { resolveFetch = resolve; }),
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { activeElement: null },
  });
  try {
    const submitModule = await import(asDataModule(await submitModuleSource('__communitySubmitUploadRace', { withFiles: true })));
    submitModule.openSubmitDialog();
    const pending = submitModule.submitCommunity({ preventDefault() {} });
    submitModule.closeSubmitDialog();
    prompt.value = 'new prompt';
    title.value = 'new title';
    submitModule.openSubmitDialog();
    await nextTurn();
    resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, id: 'old-post' }) });
    await pending;
    assert.equal(resets, 0, '旧请求成功回调不得 reset 新会话');
    assert.equal(mask.open, true, '旧请求成功回调不得关闭新会话');
    assert.equal(prompt.value, 'new prompt');
    assert.equal(title.value, 'new title');
    assert.equal(globalThis.__communitySubmitUploadRace.toasts.at(-1)?.[0], '已提交投稿');
  } finally {
    if (fetchDescriptor) Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    else delete globalThis.fetch;
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
    delete globalThis.__communitySubmitUploadRace;
  }
}

// 重新打开后，旧会话尚在解析的图片不得追加到新表单。
{
  let releaseMetadata;
  let metadataStarted = false;
  let objectUrls = 0;
  const mask = { open: false };
  const previews = { children: [], set innerHTML(_value) { this.children = []; }, appendChild(node) { this.children.push(node); } };
  const elements = new Map([
    ['#subDraftGuard', { hidden: true }],
    ['#subPreviews', previews], ['#subErr', { textContent: '' }],
    ['#subPromptSrc', { className: '', textContent: '' }], ['#subPrompt', { value: '' }],
    ['#subNegative', { value: '' }],
  ]);
  globalThis.__communitySubmitCompressionRace = {
    mask,
    form: { reset() {} },
    elements,
    toasts: [],
    readImageParams: async () => {
      metadataStarted = true;
      await new Promise(resolve => { releaseMetadata = resolve; });
      return null;
    },
  };
  const moduleSource = await submitModuleSource('__communitySubmitCompressionRace');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const urlDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'URL');
  // 打开空白投稿时按页面所在的区选默认分区，要读 body 的类名。
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null, body: { classList: { contains: () => false } } } });
  Object.defineProperty(globalThis, 'URL', {
    configurable: true,
    value: {
      createObjectURL: () => { objectUrls += 1; return 'blob:stale'; },
      revokeObjectURL() {},
    },
  });
  try {
    const submitModule = await import(asDataModule(moduleSource));
    submitModule.openSubmitDialog();
    const pending = submitModule.addFiles([{ name: 'stale.png', type: 'image/png', size: 1 }]);
    await Promise.resolve();
    assert.equal(metadataStarted, true);
    submitModule.closeSubmitDialog();
    submitModule.openSubmitDialog();
    releaseMetadata();
    await pending;
    assert.equal(objectUrls, 0, '旧压缩会话不得生成预览 URL');
    assert.equal(previews.children.length, 0, '旧压缩会话不得污染新表单');
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
    if (urlDescriptor) Object.defineProperty(globalThis, 'URL', urlDescriptor);
    else delete globalThis.URL;
    delete globalThis.__communitySubmitCompressionRace;
  }
}

// asset 401 与后续 mutate 401 都传到登录路径，且未重新登录前不空转。
{
  const sessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const session = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: key => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, String(value)),
      removeItem: key => session.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async () => ({ status: 401, ok: false, json: async () => ({ error: '口令已失效' }) }),
  });
  try {
    const api = await import(new URL('../site/assets/admin/api.js?asset-401', import.meta.url));
    api.setToken('expired');
    const error = await api.fetchCommunityAsset('community/img/a/original.png').then(
      () => null,
      value => value,
    );
    assert.equal(error?.unauthorized, true);
    assert.equal(error?.message, '口令已失效');
    assert.equal(api.token(), '', 'asset 401 必须立即清理失效 token');
  } finally {
    if (sessionDescriptor) Object.defineProperty(globalThis, 'sessionStorage', sessionDescriptor);
    else delete globalThis.sessionStorage;
    if (fetchDescriptor) Object.defineProperty(globalThis, 'fetch', fetchDescriptor);
    else delete globalThis.fetch;
  }

  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  delete globalThis.document;
  let failureStage = 'asset';
  let assetCalls = 0;
  let mutateCalls = 0;
  const unauthorized = () => Object.assign(new Error('口令已失效'), { unauthorized: true });
  globalThis.__adminEditor401Test = {
    fetchCommunityAsset: async () => {
      assetCalls += 1;
      if (failureStage === 'asset') throw unauthorized();
      return new Blob(['image']);
    },
    mutateCommunity: async () => {
      mutateCalls += 1;
      throw unauthorized();
    },
    readImageParams: async () => ({ source: 'NovelAI', via: 'text' }),
  };
  let editorSource = stripImports(await readFile(new URL('../site/assets/admin/editor.js', import.meta.url), 'utf8'));
  editorSource = `
import { isCatalogItem } from ${JSON.stringify(new URL('../site/assets/admin/state.js', import.meta.url).href)};
const fetchCommunityAsset = (...args) => globalThis.__adminEditor401Test.fetchCommunityAsset(...args);
const mutateCommunity = (...args) => globalThis.__adminEditor401Test.mutateCommunity(...args);
const readImageParams = (...args) => globalThis.__adminEditor401Test.readImageParams(...args);
${editorSource}`;
  try {
    const editor = await import(asDataModule(editorSource));
    const handled = [];
    editor.setParamsRecheckErrorHandler(error => handled.push(error));
    const item = id => ({
      id,
      images: [{ index: 0, params: { source: 'NovelAI', via: 'stealth', verified: false }, origKey: `community/img/${id}/0.png` }],
    });

    editor.verifyPendingParams({ ...item('historic'), catalogSource: 'production-public' });
    await nextTurn();
    assert.equal(assetCalls, 0, '仅用于预览精选的公开作品不得触发后台复检与回写');
    editor.verifyPendingParams({ id: 'tampered', images: [{ index: 0, origKey: 'community/img/tampered/0.png',
      params: { source: 'NovelAI', via: 'text', verified: false, tampered: true } }] });
    await nextTurn();
    assert.equal(assetCalls, 0, '机审核出原图被改过的图不复检，免得标回已验证');
    const assetItem = item('asset401');
    editor.verifyPendingParams(assetItem);
    await nextTurn();
    assert.equal(handled.length, 1);
    editor.verifyPendingParams(assetItem);
    await nextTurn();
    assert.equal(assetCalls, 1, '未重新登录前不得反复请求已注定 401 的 asset');

    editor.resetParamsRecheckMemo();
    failureStage = 'mutate';
    const mutateItem = item('mutate401');
    editor.verifyPendingParams(mutateItem);
    await nextTurn();
    assert.equal(handled.length, 2, '参数复检后的 mutate 401 也必须进入登录处理');
    assert.equal(mutateCalls, 1);
    editor.verifyPendingParams(mutateItem);
    await nextTurn();
    assert.equal(mutateCalls, 1);

    const actionsSource = await readFile(new URL('../site/assets/admin/actions.js', import.meta.url), 'utf8');
    const apiSource = await readFile(new URL('../site/assets/admin/api.js', import.meta.url), 'utf8');
    assert.match(actionsSource, /setParamsRecheckErrorHandler\(handleError\)/);
    assert.match(actionsSource, /resetParamsRecheckMemo\(\)/);
    assert.doesNotMatch(apiSource, /export function decideFeedback/);
    assert.doesNotMatch(actionsSource, /action === ['"](?:resolve|ignore)['"]/);
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else delete globalThis.document;
    delete globalThis.__adminEditor401Test;
  }
}

// 方案 A：投稿弹窗不再提供自由署名输入框；登录显示账号实时署名（含默认名 用户 #UID）与匿名勾选，游客固定匿名并引导登录。
{
  const control = () => ({ hidden: false, disabled: false, textContent: '', innerHTML: '', checked: false });
  const strip = { hidden: false, parts: { span: control(), '[data-submit-login]': control() }, querySelector(selector) { return this.parts[selector]; } };
  const bylineName = control();
  const bylineNote = control();
  const bylineAvatar = control();
  const editProfileBtn = control();
  const anonWrap = control();
  const anonCheck = control();
  const elements = new Map([
    ['#subAccount', strip], ['#subByline', control()], ['#subBylineName', bylineName], ['#subBylineNote', bylineNote],
    ['#subBylineAvatar', bylineAvatar], ['[data-submit-edit-profile]', editProfileBtn], ['#subAnonymousWrap', anonWrap],
    ['#subAnonymous', anonCheck], ['#subMore', { open: false }], ['#subErr', { textContent: '' }], ['[data-bind-submission]', control()],
  ]);
  const key = '__communitySubmitAccountName';
  const fixture = globalThis[key] = {
    mask: { open: false }, form: { reset() {} }, elements, toasts: [], storage: {},
    account: { available: true, user: { id: 'u', uid: 1042, displayName: '' } },
  };
  const source = (await submitModuleSource(key)) + '\nexport { paintAccount, reset };\n';
  try {
    const { paintAccount, reset } = await import(asDataModule(source));
    reset();
    paintAccount();
    assert.equal(strip.hidden, true);
    assert.equal(bylineName.textContent, '用户 #1042', '未设昵称的账号默认显示 用户 #UID');
    assert.equal(editProfileBtn.hidden, false);
    assert.equal(anonWrap.hidden, false);

    fixture.account = { available: true, user: { id: 'u', uid: 1042, displayName: '星尘', authorUrl: 'https://example.com' } };
    paintAccount();
    assert.equal(bylineName.textContent, '星尘', '改名后实时更新投稿署名卡');
    assert.match(bylineNote.textContent, /创作者主页/);

    anonCheck.checked = true;
    paintAccount();
    assert.equal(bylineName.textContent, '匿名投稿', '勾选本次匿名投稿后预览切回匿名');

    fixture.account = { available: true, user: null };
    paintAccount();
    assert.equal(strip.hidden, false);
    assert.equal(bylineName.textContent, '匿名投稿', '游客仅支持匿名投稿');
    assert.equal(editProfileBtn.hidden, true);
    assert.equal(anonWrap.hidden, true);
    assert.equal(anonCheck.checked, false);
  } finally {
    delete globalThis[key];
  }
}

// 未先加载社区绘集时，打开投稿弹窗仅调轻量 readMeta 检查 NSFW 区开关，不触发全量社区列表拉取。
{
  const key = '__communitySubmitMetaProbe';
  const elements = new Map([
    ['#subDraftGuard', { hidden: true }],
    ['#subTags', { value: '' }],
    ['#subSuccess', { hidden: true }],
    ['#submitTitle', { textContent: '' }],
  ]);
  const fixture = globalThis[key] = {
    mask: { open: false }, form: { classList: { remove() {} } }, elements, toasts: [], storage: {},
    communityPeek: null, nsfwZone: true, metaCalls: 0, loadCalls: 0,
  };
  const docDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { activeElement: null, body: { classList: { contains: () => false } } },
  });
  const source = (await submitModuleSource(key)) + '\nexport { zoneOpen };\n';
  try {
    const mod = await import(asDataModule(source));
    mod.openSubmitDialog();
    await nextTurn();
    assert.equal(fixture.metaCalls, 1, '投稿弹窗应优先调用轻量 readMeta');
    assert.equal(fixture.loadCalls, 0, '投稿弹窗不得为了读 NSFW 开关拉取全量列表');
    assert.equal(mod.zoneOpen(), true);
  } finally {
    if (docDesc) Object.defineProperty(globalThis, 'document', docDesc);
    else delete globalThis.document;
    delete globalThis[key];
  }
}

console.log('community/admin frontend low-risk regressions: PASS');

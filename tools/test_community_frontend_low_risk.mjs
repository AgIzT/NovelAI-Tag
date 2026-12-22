// 社区绘集与管理端低风险回归：node tools/test_community_frontend_low_risk.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createImageQueue } from '../site/assets/community/compose-files.js';
import { sendDraft } from '../site/assets/community/compose-send.js';
import { effectiveDisplayName } from '../site/assets/app/account-profile.js';
import { byline, emptyDraft, refreshZone, syncIdentity } from '../submissions-ui/src/composer/draft.js';

const asDataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const stripImports = source => source.replace(/^import[\s\S]*?;\r?\n/gm, '');
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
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

// 关闭期间上传成功要存回执，不能重置或关闭重开的弹层。
{
  const p = { ...emptyDraft('整图分享'), parsing:0, generation:1, consent:true };
  const image = { title:'old title', prompt:'old prompt', negative:'', characterPrompts:[], model:'',
    width:10, height:10, upload:{}, url:URL.createObjectURL(new Blob(['preview'])) };
  p.files.push(image);
  const calls = [], receipts = [];
  let release, resets = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const fetch = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    calls.push(path);
    if (path === '/api/submit-upload') return Response.json({ok:true,missing:[]});
    assert.equal(options.body.get('prompt'), 'old prompt');
    await gate;
    return Response.json({ok:true, id:'old-post'});
  };
  try {
    const pending = sendDraft(p, {account:{}, onSubmitted: row => receipts.push(row.id), finish:() => { resets++; }});
    await nextTurn();
    p.generation++;
    p.comment = 'new prompt';
    p.shared.title = 'new title';
    release();
    assert.equal(await pending, true);
    assert.deepEqual(calls, ['/api/submit-upload', '/api/submit']);
    assert.deepEqual(receipts, ['old-post']);
    assert.equal(resets, 0);
    assert.equal(p.shared.title, 'new title');
    assert.equal(p.comment, 'new prompt');
    assert.equal(p.files.length, 0);
    assert.equal(p.busy, false);
  } finally { release(); globalThis.fetch = fetch; }
}

// 关闭后过期的图片处理结果不能生成预览地址或进入新草稿。
{
  let release, started = false, urls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const p = { ...emptyDraft('整图分享'), parsing:0, generation:1 };
  const addFiles = createImageQueue(p, async () => { started = true; await gate; return {blob:new Blob()}; });
  const create = URL.createObjectURL;
  URL.createObjectURL = () => { urls++; return 'blob:stale'; };
  try {
    const pending = addFiles([{name:'stale.png',type:'image/png',size:1}]);
    await Promise.resolve();
    assert.equal(started, true);
    p.generation++;
    release();
    await pending;
    assert.equal(urls, 0);
    assert.equal(p.files.length, 0);
    assert.equal(p.parsing, 0);
  } finally { release(); URL.createObjectURL = create; }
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

// 账号改名、匿名、退出和默认头像，和实际挂载的 Byline.vue 用同一份计算。
{
  const p = emptyDraft('整图分享');
  const user = { id:'u', uid:1042, displayName:'' };
  const author = () => byline(p, effectiveDisplayName);
  syncIdentity(p, {available:true,user});
  assert.equal(author().name, '用户 #1042');
  assert.equal(author().signedIn, true);
  assert.equal(author().login, false);
  syncIdentity(p, {available:true,user:{...user,displayName:'星尘',authorUrl:'https://example.org'}});
  assert.equal(author().name, '星尘');
  assert.match(author().note, /创作者主页/);
  p.anonymous = true;
  assert.equal(author().name, '匿名投稿');
  assert.deepEqual(author().avatar, {});
  syncIdentity(p, {available:true,user:null});
  assert.equal(author().login, true);
  assert.equal(author().name, '匿名投稿');
  assert.equal(author().signedIn, false);
  assert.equal(p.anonymous, false);
}

// 从普通法典打开投稿页只查轻量开关，不拉全量社区列表。
{
  let metaCalls = 0, loadCalls = 0, zone = false;
  const source = {
    peek: () => null,
    readMeta: async () => { metaCalls++; },
    load: async () => { loadCalls++; },
    peekNsfwZone: () => metaCalls > 0,
  };
  await refreshZone(source, () => { zone = source.peekNsfwZone(); });
  assert.equal(metaCalls, 1);
  assert.equal(loadCalls, 0);
  assert.equal(zone, true);
  await refreshZone({...source,peek:() => ({})}, () => {});
  assert.equal(metaCalls, 1, '已有列表时不重复查询');
}

console.log('community/admin frontend low-risk regressions: PASS');

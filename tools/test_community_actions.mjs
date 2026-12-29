import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mergeRecords, makeItem, statusCounts, filterItems, legacyLinks, STAGE_NOTES } from '../submissions-ui/src/model.js';
import { assessEdit, draftFrom, editPayload } from '../submissions-ui/src/edit.js';
import { listAccountSubmissions } from '../site/assets/app/account-client.js';
import { sendDraft } from '../site/assets/community/compose-send.js';

const labelURL = new URL('../site/assets/app/ui-language.js', import.meta.url).href;
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from("import {t as uiText, uiMsg} from " + JSON.stringify(labelURL) + ";\n" + source).toString('base64')}`;
const stripImports = source => source.replace(/^import .*?;\r?\n/gm, '');
const buttons = [];
const notices = [];
const likeEvents = [];
let requests = 0;
let requestBody = null;
let finishRequest;

class Button {
  constructor() {
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.count = { textContent: '', dataset: {} };
    this.classList = { contains: name => this.className.split(' ').includes(name) };
    this.disabled = false;
  }
  setAttribute(key, value) { this.attributes.set(key, value); }
  querySelector(selector) { return selector === '[data-like-count]' ? this.count : null; }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
}

const originalDocument = globalThis.document;
const originalStorage = globalThis.localStorage;
const originalFetch = globalThis.fetch;
globalThis.document = Object.assign(new EventTarget(), {
  createElement() { const button = new Button(); buttons.push(button); return button; },
  querySelectorAll() { return buttons; },
});
globalThis.document.addEventListener('community:like-changed', ({ detail }) => {
  likeEvents.push([detail.id, detail.liked, detail.likeCount]);
});
globalThis.localStorage = { getItem: () => '1' };
globalThis.__communityActionsTest = { notices };

try {
  const likesSource = stripImports(await readFile(new URL('../site/assets/community/likes.js', import.meta.url), 'utf8'));
  const likes = await import(moduleUrl(`
const console = { warn() {} };
const toast = (...args) => globalThis.__communityActionsTest.notices.push(args);
const atlasIcon = () => '';
const pulseIcon = () => {};
const setRollingNumber = (node, next) => { node.textContent = String(next); };
${likesSource}`));
  globalThis.__communityActionsTest.createLikeButton = likes.createLikeButton;
  globalThis.__communityActionsTest.patchLikeControls = likes.patchLikeControls;
  const actionsSource = stripImports(await readFile(new URL('../site/assets/app/community-actions.js', import.meta.url), 'utf8'));
  const actions = await import(moduleUrl(`
const toast = () => {};
const isMaskOpen = () => false;
const createLikeButton = globalThis.__communityActionsTest.createLikeButton;
const patchLikeControls = globalThis.__communityActionsTest.patchLikeControls;
${actionsSource}`));

  let entries = [{ id: 'public-a', communityId: 'public-a', communityFeatures: { likes: true }, liked: false, likeCount: 2 }];
  actions.initCommunityActions({ getEntries: () => entries });
  const clone = { ...entries[0], liked: true, likeCount: 88 };
  const button = actions.createCommunityLikeButton(clone);
  assert.equal(button.count.textContent, '2', '虚拟词条副本必须读取当前投稿的喜欢状态');
  assert.equal(button.attributes.get('aria-pressed'), 'false');
  assert.equal(actions.createCommunityLikeButton({ id: 'ordinary-entry' }), null);
  assert.equal(actions.createCommunityLikeButton({ communityId: 'disabled', communityFeatures: { likes: false } }), null);

  const card = actions.createCommunityLikeButton(clone, 'hub-card-like');
  assert.match(card.innerHTML, /class="hub-like-content"/);
  assert.doesNotMatch(button.innerHTML, /hub-like-content/, '灯箱不加卡片的悬停底色');
  const updateCount = likeCount => globalThis.__communityActionsTest.patchLikeControls({ ...entries[0], likeCount });
  updateCount(0);
  assert.equal(card.count.textContent, '0', '卡片零赞仍显示数字');
  assert.equal(button.count.textContent, '0', '灯箱保留数字');
  assert.match(card.attributes.get('aria-label'), /当前 0 个喜欢/);
  updateCount(1580);
  assert.equal(card.count.textContent, '1580');
  assert.equal(card.count.dataset.tiny, '2K');
  updateCount(15800);
  assert.equal(card.count.textContent, '16K');
  assert.equal(card.count.dataset.tiny, undefined);
  assert.equal(button.count.textContent, '15800');
  updateCount(2);
  assert.equal(card.count.textContent, '2');
  assert.equal(card.count.dataset.tiny, undefined);

  globalThis.fetch = async (url, init) => {
    requests += 1;
    requestBody = { url, init };
    return new Promise(resolve => { finishRequest = resolve; });
  };
  const click = () => button.listeners.get('click')({ preventDefault() {}, stopPropagation() {} });
  click();
  click();
  assert.equal(requests, 1, '同一投稿请求未完成时不能重复发送');
  assert.equal(requestBody.url, '/api/community-likes/public-a');
  assert.equal(requestBody.init.method, 'PUT');
  assert.equal(requestBody.init.credentials, 'same-origin');
  assert.equal(button.attributes.get('aria-disabled'), 'true');
  assert.equal(button.disabled, false, '等待回应时保留按钮的键盘焦点');
  assert.equal(button.count.textContent, '3');
  assert.equal(card.count.textContent, '3');
  assert.equal(clone.liked, true);

  // 刷新列表换掉词条对象后，在途喜欢响应仍必须同步到新对象。
  entries = [{ ...entries[0], liked: false, likeCount: 2 }];
  finishRequest({ ok: true, status: 200, json: async () => ({ ok: true, id: 'public-a', liked: true, likeCount: 7 }) });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(entries[0].likeCount, 7);
  assert.equal(entries[0].liked, true);
  assert.equal(button.count.textContent, '7');
  assert.equal(notices.length, 0, '首次点赞成功只更新爱心和计数');
  assert.equal(button.attributes.get('aria-disabled'), 'false');

  click();
  assert.equal(requestBody.init.method, 'DELETE', '旧按钮再次点击必须按当前源条目取消喜欢');
  assert.equal(entries[0].likeCount, 6);
  finishRequest({ ok: false, status: 503, json: async () => ({ error: 'busy' }) });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(entries[0].likeCount, 7, '失败必须回滚计数');
  assert.equal(card.count.textContent, '7');
  assert.equal(clone.liked, true, '失败必须回滚词条副本');
  assert.equal(button.attributes.get('aria-pressed'), 'true');
  assert.equal(button.attributes.get('aria-disabled'), 'false');
  assert.equal(notices.at(-1)?.[0], '喜欢操作未完成，稍后重试');
  assert.deepEqual(likeEvents, [
    ['public-a', true, 3], ['public-a', true, 7],
    ['public-a', false, 6], ['public-a', true, 7],
  ]);

  click();
  finishRequest(new Response('Too Many Requests', { status: 429 }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(notices.at(-1)?.[0], '点赞频率太高啦，请稍后再试');
  assert.equal(entries[0].liked, true, '取消点赞被限流后恢复已赞状态');
  assert.equal(card.count.textContent, '7');
  assert.equal(button.attributes.get('aria-disabled'), 'false');

  // 后台同步仅更新喜欢数时，经 community:updated(likesOnly) 就地同步已渲染按钮。
  document.dispatchEvent(new CustomEvent('community:updated', {
    detail: { likesOnly: true, updatedEntries: [{ id: 'public-a', communityId: 'public-a', liked: false, likeCount: 12 }] },
  }));
  assert.equal(button.count.textContent, '12', 'likesOnly 同步应就地更新已挂载按钮的计数');
  assert.equal(button.attributes.get('aria-pressed'), 'false', 'likesOnly 同步应就地更新已挂载按钮的选中态');

  entries[0].communityFeatures = { likes: false };
  click();
  assert.equal(requests, 3, '后台关闭喜欢后，已渲染按钮也不能再发请求');

  // 与浏览器共用同一份数据模型。Node 不依赖 npm 或 DOM 模拟框架。
  const legacy = [{ id: 'public-a', title: '我的作品' }, { id: 'local', title: '旧标题' }];
  const receipts = new Map([['local', { id: 'local', ownerToken: 'test', title: '本机标题', createdAt: 3 }]]);
  const cloud = [
    { id: 'local', title: '云端标题', status: 'approved', createdAt: 3, amendment: { state: 'pending', fields: ['title'] } },
    { id: 'denied', title: '待复审', status: 'rejected', aiRejected: true, createdAt: 2 },
    { id: 'merged', title: '已合并', status: 'merged', createdAt: 1 },
  ];
  const rows = mergeRecords(legacy, receipts, cloud);
  assert.equal(rows.length, 4);
  const local = rows.find(row => row.id === 'local');
  assert.equal(local.ownerToken, 'test');
  assert.equal(local.title, '云端标题');
  const catalog = { entries: new Map([['local', { nsfw: true, image: 'https://example.invalid/x' }]]),
    zoneOpen: true, canPreview: () => false, nsfwVisible: false, likesEnabled: true };
  const items = rows.filter(row => row.accountOwned).map(row => makeItem(row, new Map(), catalog, true));
  assert.deepEqual(statusCounts(items, true), { all: 3, approved: 1, pending: 1, attention: 1, rejected: 1, archived: 1 });
  for (const [status, stage, label] of [
    ['withdrawn', '', '已撤回'], ['hidden', '', '已下架'], ['approved', 'manual', '已公开'],
    ['pending', 'manual', '等待人工审核'], ['pending', 'appeal', '人工复审中'],
  ]) {
    const row = { id: 'check', status, stage, accountOwned: true };
    assert.equal(makeItem(row, new Map(), catalog, true).label, label);
    assert.equal(STAGE_NOTES[status + ':' + stage], undefined, '保留状态角标，不再重复显示说明');
  }
  assert.equal(items[0].thumb, '', '被分级隐藏的作品不能加载缩略图');
  assert.equal(items[0].publicEntry, null);
  assert.equal(items[2].canManage, false, '合并来源禁止管理操作');
  const cover = (row, opened = catalog) => makeItem({ accountOwned: true, createdAt: 1, thumbnail: 'https://example.invalid/own.webp', ...row },
    new Map(), opened, true).thumb;
  assert.equal(cover({ id: 'merged', status: 'merged' }), 'https://example.invalid/own.webp', '已合并的稿显示自己的封面');
  assert.equal(cover({ id: 'merged', status: 'merged', nsfw: true }), '', '关着成人开关时 NSFW 封面不显示');
  assert.equal(cover({ id: 'gone', status: 'withdrawn' }), '', '撤回的稿不显示封面');
  const jpeg = 'data:image/jpeg;base64,AAAA';
  assert.equal(makeItem({ id: 'guest', ownerToken: 't', createdAt: 1, thumbnail: jpeg }, new Map([['guest', { status: 'merged' }]]), catalog, false).thumb,
    jpeg, '没登录时用本机留的缩略图');
  const opts = { catalog, query: '云端', filter: 'pending', account: { user: {} } };
  assert.deepEqual(filterItems(items, opts).map(it => it.row.id), ['local']);
  assert.equal(filterItems(items, { ...opts, zone: 'nsfw' }).length, 0);

  const data = {
    scope: 'amend', canByline: false, limits: { tags: 2 }, images: ['a', 'b'],
    fields: { title: '旧的修改', comment: '原说明', category: '画风', tags: ['秋'], anonymous: true, coverIndex: 0 },
    published: { title: '原稿', comment: '原说明', tags: ['秋'] }, prompt: 'cloud',
  };
  const start = draftFrom(data);
  const editor = { data, start, draft: { ...start } };
  assert.equal(assessEdit(editor).valid, false);
  Object.assign(editor.draft, { category: '人物', anonymous: false, coverIndex: 1, prompt: 'test', tags: '秋，秋' });
  let info = assessEdit(editor);
  assert.deepEqual(editPayload(editor, info.changes), { category: '人物', coverIndex: 1 },
    '公开稿提示词、无权限署名与去重后不变的标签不能送出');
  assert.equal(info.note.review, false);
  editor.draft.title = '原稿';
  info = assessEdit(editor, { state: 'pending' });
  assert.equal(info.success, '已撤销修改');
  assert.match(info.note.text, /撤销待更新的修改/);
  editor.draft.title = '新标题';
  assert.equal(assessEdit(editor).note.review, true);
  assert.equal(assessEdit(editor).success, '修改已提交，更新前仍展示原版');
  data.scope = 'full';
  editor.draft.prompt = '  ';
  assert.equal(assessEdit(editor).valid, false);
  editor.draft.prompt = '  cloud, sky  ';
  editor.draft.tags = '秋，雾, 光';
  assert.match(assessEdit(editor).errors.tags, /最多 2 个/);
  editor.draft.tags = '秋，雾, 秋';
  info = assessEdit(editor);
  assert.equal(info.valid, true);
  assert.deepEqual(editPayload(editor, info.changes), {
    title: '新标题', category: '人物', coverIndex: 1, tags: ['秋', '雾'], prompt: '  cloud, sky  ',
  });

  // 用真实发送和回执模块走逐张投稿，只在本地内存应答请求。每张成功就保存，批末再查一次归属。
  const draft = count => ({
    mode: 'batch', comment: '', tags: '', context: {}, consent: true, todays: [], generation: 0,
    files: Array.from({ length: count }, (_, index) => ({
      title: '作品 ' + index, prompt: 'test', negative: '', requestKey: crypto.randomUUID(), upload: {},
    })),
  });
  const account = { user: { id: 'alice' } };
  const saved = new Map();
  globalThis.localStorage = { setItem: (key, value) => saved.set(key, value), getItem: key => saved.get(key) };
  let written = 0, receiptEvents = 0, rejectAt = -1;
  globalThis.document.addEventListener('community:receipts-changed', () => receiptEvents++);
  globalThis.fetch = async (url, { body }) => {
    if (url === '/api/submit-upload') return Response.json({ ok: true, missing: [] });
    assert.equal(url, '/api/submit');
    assert.equal(body.get('expectedUserId'), 'alice');
    if (written === rejectAt) return Response.json({ error: '模拟拒绝' }, { status: 400 });
    return Response.json({ ok: true, id: 'post-' + ++written, ownerToken: 'token', accountLinked: true });
  };
  const deliver = p => sendDraft(p, { account, nsfw: false, finish() {},
    onSubmitted: row => assert.ok(saved.has('fadian-community-owner-v1:' + row.id), '每篇先落盘') });
  for (const count of [2, 4, 8]) {
    const first = written;
    receiptEvents = 0;
    assert.equal(await deliver(draft(count)), true);
    assert.equal(written - first, count);
    assert.equal(receiptEvents, 1, '每批只触发一次角标刷新');
  }
  const partial = draft(4);
  receiptEvents = 0;
  rejectAt = written + 2;
  assert.equal(await deliver(partial), false);
  assert.equal(receiptEvents, 1, '中途失败也要告知成功项');
  assert.equal(partial.files.filter(item => item.submitted).length, 2);
  rejectAt = -1;
  assert.equal(await deliver(partial), true);
  assert.equal(receiptEvents, 2);
  assert.equal(written, 18, '重试只发送剩余篇目');
  const calls = [];
  const keys = await listAccountSubmissions({ expectedUserId: 'alice', keysOnly: true, fetch: async url => {
    calls.push(url);
    return Response.json({ ok: true, userId: 'alice', submissions: [{ id: 'item-' + calls.length }],
      nextCursor: calls.length === 1 ? 'x+1' : null });
  } });
  assert.deepEqual(keys, [{ id: 'item-1' }, { id: 'item-2' }]);
  assert.deepEqual(calls, ['/api/account/submissions?keys=1', '/api/account/submissions?keys=1&cursor=x%2B1']);
  let resumeKeys, startedKeys, keyReads = 0;
  const paused = new Promise(resolve => { startedKeys = resolve; });
  const hold = new Promise(resolve => { resumeKeys = resolve; });
  const loadKeys = () => listAccountSubmissions({ expectedUserId: 'alice', keysOnly: true, fetch: async () => {
    const request = ++keyReads;
    if (request === 1) { startedKeys(); await hold; }
    return Response.json({ ok: true, userId: 'alice', submissions: [{ id: 'read-' + request }] });
  } });
  const activeKeys = loadKeys();
  await paused;
  const waitingKeys = [loadKeys(), loadKeys(), loadKeys()];
  const otherKeys = await listAccountSubmissions({ expectedUserId: 'bob', keysOnly: true, fetch: async () =>
    Response.json({ ok: true, userId: 'bob', submissions: [{ id: 'other' }] }) });
  assert.deepEqual(otherKeys, [{ id: 'other' }], '同一浏览器换号不得继承原账号请求');
  assert.equal(keyReads, 1, '角标请求进行中不应并行重读');
  resumeKeys();
  for (const rows of await Promise.all([activeKeys, ...waitingKeys])) assert.deepEqual(rows, [{ id: 'read-2' }]);
  assert.equal(keyReads, 2, '在途发生变化，只补读一次');

  const restricted = draft(3);
  Object.assign(restricted, { zone: 'nsfw', zoneOpen: true });
  const uploads = [];
  globalThis.fetch = async (url, options) => {
    uploads.push(url);
    if (url === '/api/submit-upload') {
      restricted.zoneOpen = false;
      return Response.json({ ok: true, missing: ['0.preview'] });
    }
    return Response.json({ ok: true, id: 'unexpected' });
  };
  assert.equal(await sendDraft(restricted, { account, nsfw: true, finish() {} }), false);
  assert.deepEqual(uploads, ['/api/submit-upload'], '上传途中分区关闭，不继续上传或发送正稿');
  assert.equal(restricted.files.length, 3);
  assert.equal(restricted.frozenGroup, undefined);
  assert.equal(restricted.files.some(item => item.frozen || item.submitted), false);

  const accessSource = stripImports(await readFile(new URL('../submissions-ui/src/composer/access.js', import.meta.url), 'utf8'));
  const { createAccess } = await import(moduleUrl(`
const communitySource = { peekNsfwZone: () => false, peek: () => null };
const state = { allowNsfw: true };
${accessSource}`));
  const stale = { ...draft(2), zone: 'nsfw', zoneOpen: true, account };
  const access = createAccess(stale, { visible: () => true });
  access.syncZone();
  assert.equal(stale.zone, 'nsfw', '原分区关闭时不能偷偷切换为常规区');
  assert.equal(stale.consent, false);
  await access.pickZone('sfw');
  assert.equal(stale.zone, 'sfw', '须主动切换分区');
  assert.equal(stale.consent, false, '主动改投后仍需重新确认授权');

  const panel = new Button();
  panel.classList = { contains: name => name === 'show' };
  const opened = [], closed = [], routed = [];
  globalThis.document = {
    activeElement: null, createElement: () => panel, addEventListener() {},
    body: { appendChild: node => { node.isConnected = true; } },
  };
  Object.assign(globalThis.__communityActionsTest, { opened, closed });
  const submissionsSource = stripImports(await readFile(new URL('../site/assets/community/submissions-host.js', import.meta.url), 'utf8'));
  const submissions = await import(moduleUrl(`
const bindBackdropDismiss = () => {};
const configureMask = () => {};
const isEntryNsfw = () => false;
const isR18gEntry = () => false;
const communitySource = { peek: () => null };
const state = { allowNsfw: false };
const openMask = (...args) => globalThis.__communityActionsTest.opened.push(args);
const closeMask = (...args) => globalThis.__communityActionsTest.closed.push(args);
${submissionsSource}`));
  let allowOpen = false, bridge;
  const options = {
    getEntries: () => entries,
    openEntry: (entry, options) => { routed.push({ entry, options }); return allowOpen; },
    mount: (root, actions) => { assert.equal(root, panel); bridge = actions; return {}; },
  };
  submissions.initMySubmissions(options);
  assert.equal(panel.className, 'community-mask community-action-mask');
  const links = () => legacyLinks(rows, '', bridge.catalog().entries);
  assert.deepEqual(links(), [{ id: 'public-a', title: '我的作品', readable: true }]);
  submissions.openMySubmissions(null, { historyMode: 'replace' });
  assert.deepEqual(opened.at(-1)?.[2], { historyMode: 'replace' }, '投稿成功后查看我的投稿应替换当前历史层');
  await bridge.showEntry('public-a');
  assert.equal(closed.length, 0, '主站分级拒绝打开时不能关闭我的投稿面板');
  assert.equal(routed.at(-1)?.options.consumeLayer, true);
  allowOpen = true;
  await bridge.showEntry('public-a');
  assert.deepEqual(closed.at(-1)?.[1], { historyMode: 'none' }, '详情路由消费历史层后不能再触发 Back');
  entries = [];
  assert.equal(links()[0].readable, false);
  await bridge.showEntry('public-a');
  assert.equal(routed.length, 2, '已下架的词条不能打开');
} finally {
  globalThis.document = originalDocument;
  globalThis.localStorage = originalStorage;
  globalThis.fetch = originalFetch;
  delete globalThis.__communityActionsTest;
}

console.log('community actions: PASS');

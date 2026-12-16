// 社区绘集与管理端前端中危修复回归：node tools/test_community_frontend.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const asDataModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const stripImports = source => source.replace(/^import[\s\S]*?;\r?\n/gm, '');

// 线上先区分真实空广场和损坏的成功响应，恢复后应重新读实时列表。
{
  const { createCommunitySource } = await import('../site/assets/app/community-codex.js');
  let payload = { entries: [] };
  const source = createCommunitySource({ fetcher: async () => ({ ok: true, json: async () => payload }) });
  assert.deepEqual((await source.load()).entries, []);
  payload = {};
  await assert.rejects(source.load({ force: true }), /数据格式无效/);
  assert.equal(source.peek(), null);
  payload = { entries: [{ id: 'recovered', title: '恢复后过审的稿件' }] };
  assert.equal((await source.load()).entries[0].id, 'recovered');
}

// addFiles 的所有入口共用 Promise 队列：第二批要等第一批完成，并且不能越过张数上限；超过单张上限的图当场说明、不收。
{
  const nativeURL = globalThis.URL;
  const submitSource = await readFile(new URL('../site/assets/community/submit.js', import.meta.url), 'utf8');
  const started = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const previews = {
    children: [],
    set innerHTML(_value) { this.children = []; },
    appendChild(node) { this.children.push(node); },
  };
  const errorBox = { textContent: '' };
  const promptSource = { className: '', textContent: '' };
  const elements = new Map([
    ['#subPreviews', previews],
    ['#subMore', {open: false}],
    ['#subErr', errorBox],
    ['#subPromptSrc', promptSource],
    ['#subPrompt', { value: '' }],
    ['#subNegative', { value: '' }],
  ]);
  globalThis.__communitySubmitTest = {
    readImageParams: async file => {
      started.push(file.name);
      if (file.name === '1.png') await firstGate;
      return null;
    },
    $: selector => elements.get(selector) || null,
  };
  globalThis.URL = {
    createObjectURL: blob => `blob:${blob.name}`,
    revokeObjectURL: () => {},
  };
  globalThis.createImageBitmap = async file => ({ width: 20, height: 10, name: file.name, close: () => {} });
  globalThis.document = {
    activeElement: null,
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext() {
            return { fillStyle: '', fillRect: () => {}, drawImage: bitmap => { this.bitmap = bitmap; } };
          },
          toBlob(callback) { callback({ size: 1, name: this.bitmap?.name || '' }); },
        };
      }
      const listeners = {};
      const button = { addEventListener: (type, listener) => { listeners[type] = listener; } };
      return {
        className: '',
        innerHTML: '',
        querySelector: selector => selector === 'button' ? button : null,
      };
    },
  };
  let source = stripImports(submitSource);
  // This fixture isolates serialized file processing. The browser suite covers card rendering.
  source = source.replace('function paint() {', 'function paint() { $("#subPreviews").children = files.slice(); return;');
  source = `
import {encodeSubmissionPreview, imageDraft} from '${new nativeURL('../site/assets/community/compose-core.js', import.meta.url).href}';
const closeMask = () => {};
const isMaskOpen = () => false;
const openMask = () => {};
const trapFocus = () => {};
const toast = () => {};
const DEFAULT_COMMUNITY_CATEGORY = '随手分享';
const LIMITS = { imageBytes: 1e9, prompt: 1000, negative: 1000 };
const SUBMISSION_LIMITS = { imageCount: 6 };
const describeUpload = async () => ({});
const oversizeMessage = file => file.size > 50 ? file.name + ' 太大' : '';
const SUBMIT_CATEGORIES = ['随手分享'];
const SUBMIT_DISABLED = false;
const SUBMIT_DISABLED_MESSAGE = '';
const readImageParams = globalThis.__communitySubmitTest.readImageParams;
const $ = globalThis.__communitySubmitTest.$;
const $$ = () => [];
const escHtml = value => String(value == null ? '' : value);
${source}
`;
  const { addFiles } = await import(asDataModule(source));
  const makeFile = index => ({ name: `${index}.png`, type: 'image/png', size: 1 });
  const firstBatch = addFiles([1, 2, { ...makeFile('big'), size: 51 }, 3, 4, 5, 6].map(one => typeof one === 'number' ? makeFile(one) : one));
  const secondBatch = addFiles([makeFile(7)]);
  await Promise.resolve();
  assert.deepEqual(started, ['1.png'], '第二个入口不能在第一批处理中插队');
  releaseFirst();
  await Promise.all([firstBatch, secondBatch]);
  assert.deepEqual(started, ['1.png', '2.png', '3.png', '4.png', '5.png', '6.png']);
  assert.equal(previews.children.length, 6);
  assert.equal(errorBox.textContent, '图片最多 6 张');
  await addFiles([{ ...makeFile('big'), size: 51 }]);
  assert.equal(errorBox.textContent, '图片最多 6 张', '已满时先说已满');
  globalThis.URL = nativeURL;
  delete globalThis.__communitySubmitTest;
}

// 管理口令仅保留在当前浏览器会话；加载和退出都清掉旧版 localStorage 残留。
{
  const sessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const session = new Map();
  const local = new Map([['strings-admin-token', 'legacy-secret']]);
  const localMethods = [];
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: key => session.get(key) ?? null,
      setItem: (key, value) => session.set(key, String(value)),
      removeItem: key => session.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => { localMethods.push('getItem'); return local.get(key) ?? null; },
      setItem: (key, value) => { localMethods.push('setItem'); local.set(key, String(value)); },
      removeItem: key => { localMethods.push('removeItem'); local.delete(key); },
    },
  });
  try {
    const adminApi = await import(new URL('../site/assets/admin/api.js?legacy-token-cleanup', import.meta.url));
    assert.equal(local.has('strings-admin-token'), false, '模块初始化必须删除旧版永久口令');
    adminApi.setToken('session-secret');
    assert.equal(adminApi.token(), 'session-secret', '同一会话刷新后应能继续读取口令');

    local.set('strings-admin-token', 'legacy-secret-again');
    adminApi.clearToken();
    assert.equal(adminApi.token(), '');
    assert.equal(local.has('strings-admin-token'), false, '退出必须兜底删除再次出现的旧版永久口令');
    assert.deepEqual([...new Set(localMethods)], ['removeItem'], '管理口令流程只能删除、不得读写 localStorage');

    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: () => { throw new Error('session storage denied'); },
        setItem: () => { throw new Error('session storage denied'); },
        removeItem: () => { throw new Error('session storage denied'); },
      },
    });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => { throw new Error('local storage denied'); },
    });
    const deniedApi = await import(new URL('../site/assets/admin/api.js?storage-denied', import.meta.url));
    assert.equal(deniedApi.token(), '', '存储受限时应按未登录处理');
    assert.doesNotThrow(() => deniedApi.setToken('ignored'));
    assert.doesNotThrow(() => deniedApi.clearToken());
  } finally {
    if (sessionDescriptor) Object.defineProperty(globalThis, 'sessionStorage', sessionDescriptor);
    else delete globalThis.sessionStorage;
    if (localDescriptor) Object.defineProperty(globalThis, 'localStorage', localDescriptor);
    else delete globalThis.localStorage;
  }
}

console.log('community/admin frontend regressions: PASS');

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

// 广场默认「最新公开」轻量同作者打散：连续最多 2 篇、随后至少隔 3 篇其他作品插回，匿名不归同一作者，筛选/搜索/切排序一律保持原序。
{
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const classList = { toggle() {}, contains: () => false, add() {}, remove() {} };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      baseURI: 'https://example.com/',
      activeElement: null,
      body: { classList },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: new URL('https://example.com/?c=community'),
  });
  try {
    const { state } = await import('../site/assets/app/state.js');
    const {
      interleaveLatestByAuthor,
      filterCommunityEntries,
      applyCommunityRouteState,
    } = await import('../site/assets/app/community-hub.js');

    const item = (id, authorUid, firstPublishedAt, extra = {}) => ({
      id,
      title: id,
      authorUid,
      author: authorUid ? `作者${authorUid}` : (extra.author || ''),
      firstPublishedAt,
      createdAt: firstPublishedAt,
      likeCount: extra.likeCount ?? 0,
      path: [extra.category || '整图分享'],
      communityTags: extra.tags || [],
      images: [{ file: `/r2/${id}.jpg`, params: extra.verified ? { verified: true } : null }],
      nsfw: false,
      ...extra,
    });

    // 1) 单作者 6 连发 + 6 篇其他作者（故意打乱 id 字典序以验证按 firstPublishedAt 倒序）：前 2 篇留在最前，其余隔 3 篇逐篇插回，零丢稿。
    const burst = [
      item('z-a1', 1001, 200), item('y-a2', 1001, 199), item('x-a3', 1001, 198),
      item('w-a4', 1001, 197), item('v-a5', 1001, 196), item('u-a6', 1001, 195),
      item('b1', 1002, 194), item('c1', 1003, 193), item('d1', 1004, 192),
      item('e1', 1005, 191), item('f1', 1006, 190), item('g1', 1007, 189),
    ];
    const spread = interleaveLatestByAuthor(burst);
    assert.deepEqual(
      spread.map(entry => entry.id),
      ['z-a1', 'y-a2', 'b1', 'c1', 'd1', 'x-a3', 'e1', 'f1', 'g1', 'w-a4', 'v-a5', 'u-a6'],
    );
    assert.deepEqual(spread.map(e => e.id).sort(), burst.map(e => e.id).sort(), '打散不得丢稿或重复');

    // 2) 双作者同时连发：互相错开且各自内部时间序严格保留。
    const dualBurst = [
      item('a1', 1001, 300), item('a2', 1001, 299), item('a3', 1001, 298), item('a4', 1001, 297),
      item('b1', 1002, 296), item('b2', 1002, 295), item('b3', 1002, 294), item('b4', 1002, 293),
      item('c1', 1003, 292), item('d1', 1004, 291), item('e1', 1005, 290), item('f1', 1006, 289),
    ];
    const dualOut = interleaveLatestByAuthor(dualBurst).map(e => e.id);
    // a3(5) 后隔 d1(6)、b3(7)、e1(8) 满 3 篇，a4 落 9；b3(7) 后隔 e1(8)、a4(9)、f1(10) 满 3 篇，b4 落 11。
    assert.deepEqual(dualOut, ['a1', 'a2', 'b1', 'b2', 'c1', 'a3', 'd1', 'b3', 'e1', 'a4', 'f1', 'b4']);

    // 3) 无署名匿名投稿（authorUid=null, author=''）互不当作同作者，不被打散。
    const anonRun = [
      item('n1', null, 105), item('n2', null, 104), item('n3', null, 103), item('n4', null, 102),
      item('b1', 1002, 101),
    ];
    assert.deepEqual(interleaveLatestByAuthor(anonRun).map(e => e.id), ['n1', 'n2', 'n3', 'n4', 'b1']);

    // 4) 全是同一作者时自然按原时间序兜底，不抛错也不乱序。
    const soloOnly = [item('s1', 1001, 50), item('s2', 1001, 49), item('s3', 1001, 48), item('s4', 1001, 47)];
    assert.deepEqual(interleaveLatestByAuthor(soloOnly).map(e => e.id), ['s1', 's2', 's3', 's4']);

    // 5) filterCommunityEntries 门控：默认最新流打散；开启搜索、分类、作者、排序均恢复严格原序。
    const savedCodex = state.codex;
    const savedPath = state.activePath;
    state.codex = { id: 'community', entries: burst, communityFeatures: {} };
    state.activePath = [];
    try {
      applyCommunityRouteState({ hubSort: 'latest' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        ['z-a1', 'y-a2', 'b1', 'c1', 'd1', 'x-a3', 'e1', 'f1', 'g1', 'w-a4', 'v-a5', 'u-a6'],
        '默认未筛选最新流应启用轻量打散',
      );
      assert.deepEqual(
        filterCommunityEntries(burst, 'community', { hasActiveSearch: true }).map(e => e.id),
        burst.map(e => e.id),
        '激活搜索时应保留严格时间序',
      );
      applyCommunityRouteState({ hubSort: 'latest', hubCategory: '整图分享' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        burst.map(e => e.id),
        '筛选分类时应保留严格时间序',
      );
      applyCommunityRouteState({ hubSort: 'latest', hubAuthor: 'uid:1001' });
      assert.deepEqual(
        filterCommunityEntries(burst, 'community').map(e => e.id),
        ['z-a1', 'y-a2', 'x-a3', 'w-a4', 'v-a5', 'u-a6'],
        '点进作者主页时应保留该作者严格时间序',
      );
      applyCommunityRouteState({ hubSort: 'likes' });
      const liked = burst.map((e, i) => ({ ...e, likeCount: 100 - i }));
      assert.deepEqual(
        filterCommunityEntries(liked, 'community').map(e => e.id),
        liked.map(e => e.id),
        '按最多喜欢排序时不得打散',
      );
      // 6) 模型筛选：一篇里任一张对得上就算；model=local 是全部本地模型。
      const mixed = [
        item('m1', 1001, 9, { model: 'NAI v5' }),
        item('m2', 1002, 8, { model: 'Anima', images: [{ model: 'Anima' }, { model: 'Krea2' }] }),
        item('m3', 1003, 7, { model: '本地模型' }), item('m4', 1004, 6),
      ];
      const byModel = value => {
        applyCommunityRouteState({ hubModel: value });
        return filterCommunityEntries(mixed, 'community').map(e => e.id);
      };
      assert.deepEqual(byModel('NAI v5'), ['m1']);
      assert.deepEqual(byModel('Krea2'), ['m2']);
      assert.deepEqual(byModel('本地模型'), ['m3']);
      assert.deepEqual(byModel('local'), ['m2', 'm3']);
      applyCommunityRouteState({ hubSort: 'latest' });
    } finally {
      state.codex = savedCodex;
      state.activePath = savedPath;
    }
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else delete globalThis.document;
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
    if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc);
    else delete globalThis.location;
  }
}

console.log('community/admin frontend regressions: PASS');

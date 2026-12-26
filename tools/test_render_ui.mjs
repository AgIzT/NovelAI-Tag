// 渲染与主 UI 回归：node tools/test_render_ui.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// 首屏脚本合并成几个文件后，模块在不在首屏看打包清单。
const { modules: bundledModules } = JSON.parse(await readFile(new URL('../site/assets/dist.json', import.meta.url), 'utf8'));

// 开场使用独立的同源字库。四个标题字变更时同步检查字库、回退字体和许可。
{
  const assets = new URL('../site/assets/', import.meta.url);
  const css = await readFile(new URL('styles.css', assets), 'utf8');
  const html = await readFile(new URL('../index.html', assets), 'utf8');
  const face = css.match(/@font-face\s*\{[^}]*font-family:\s*"Atlas Intro"[^}]*\}/)?.[0];
  const file = face?.match(/url\("(fonts\/[^"]+\.woff2)"\)/)?.[1];
  assert.ok(file, '默认开场字库必须随站点发布');
  const bytes = await readFile(new URL(file, assets));
  assert.equal(bytes.toString('ascii', 0, 4), 'wOF2');
  assert.equal(bytes.readUInt32BE(8), bytes.length);
  const title = [...html.matchAll(/class="intro-folio-word">([^<]+)</g)].map(m => m[1]).join('');
  const ranges = [...face.matchAll(/U\+([\da-f]+)/gi)].map(m => parseInt(m[1], 16));
  assert.deepEqual(ranges.sort(), [...new Set([...title].map(c => c.codePointAt(0)))].sort());
  assert.match(css, /"Atlas Intro",\s*var\(--font-display\)/);
  assert.match(await readFile(new URL('fonts/OFL.txt', assets), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
}

class FakeHTMLElement {
  constructor(tagName = 'DIV') {
    this.tagName = tagName;
    this.isContentEditable = false;
  }
}

function fakeClassList(initial = []) {
  const values = new Set(initial);
  return {
    add: (...names) => names.forEach(name => values.add(name)),
    remove: (...names) => names.forEach(name => values.delete(name)),
    contains: name => values.has(name),
    toggle(name, force) {
      const enabled = force === undefined ? !values.has(name) : Boolean(force);
      if (enabled) values.add(name);
      else values.delete(name);
      return enabled;
    },
  };
}

function fakeStyle(onSet = () => {}) {
  const values = new Map();
  return {
    get width() { return values.get('width') || ''; },
    set width(value) { values.set('width', value); onSet('width', value); },
    get height() { return values.get('height') || ''; },
    set height(value) { values.set('height', value); onSet('height', value); },
    get transform() { return values.get('transform') || ''; },
    set transform(value) { values.set('transform', value); onSet('transform', value); },
    setProperty(name, value) { values.set(name, value); onSet(name, value); },
    getPropertyValue(name) { return values.get(name) || ''; },
    removeProperty(name) { values.delete(name); },
  };
}

const dom = new Map();
const windowListeners = new Map();
const documentListeners = new Map();
globalThis.HTMLElement = FakeHTMLElement;
// 属性变化与真实关闭清理由浏览器回归验证；此处只检查事件接线。
globalThis.MutationObserver = class { observe() {} };
globalThis.window = {
  addEventListener(type, listener) { windowListeners.set(type, listener); },
  matchMedia: () => ({ matches: true }),
  setTimeout,
  clearTimeout,
  innerHeight: 800,
  scrollY: 0,
  performance,
};
globalThis.document = {
  baseURI: 'http://localhost/',
  activeElement: null,
  documentElement: { clientHeight: 800, scrollHeight: 2000, classList: fakeClassList() },
  body: { classList: fakeClassList() },
  addEventListener(type, listener, options) {
    const listeners = documentListeners.get(type) || [];
    listeners.push({ listener, once: Boolean(options?.once) });
    documentListeners.set(type, listeners);
  },
  dispatchEvent(event) {
    const listeners = documentListeners.get(event.type) || [];
    documentListeners.set(event.type, listeners.filter(record => !record.once));
    listeners.forEach(record => record.listener(event));
    return true;
  },
  querySelector: selector => dom.get(selector) || null,
  querySelectorAll: () => [],
};
globalThis.location = {
  href: 'http://localhost/',
  origin: 'http://localhost',
  hostname: 'localhost',
  protocol: 'http:',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.getComputedStyle = element => ({
  display: element?.display || 'block',
  get height() { return element?.layoutHeight ? `${element.layoutHeight()}px` : 'auto'; },
});

const { state } = await import('../site/assets/app/state.js');
const {
  applyCardHeightChanges,
  calibrateCardHeights,
  cleanupCard,
} = await import('../site/assets/app/masonry.js');
const {
  canUseNativeShare,
  flyIn,
  getLightboxStepTarget,
  isLightboxKeydownBlocked,
  lightboxImageAspect,
  lightboxImagePositive,
  lightboxImagePrompts,
  lightboxNavigationContext,
  lightboxOriginalAction,
  lightboxOriginalCopy,
  lightboxOriginalDragHint,
  lightboxSoloLayout,
  lightboxWideLayout,
  preloadImage,
  preloadLightboxNeighbors,
  resolvedUrl,
  shareUrlForEntry,
  setLightboxScrollLocked,
} = await import('../site/assets/app/lightbox.js');
const { assetUrl, entryImages, imageItemHasOriginal, imageItemUrl, localAssetUrl } = await import('../site/assets/app/media.js');
const {
  entryImageCanUseOriginal,
  entrySourceAllowsOriginal,
} = await import('../site/assets/app/original-capability.js');
const {
  codexUpdateFilters,
  entryMatchesUpdateFilter,
  normalizeCodex,
  normalizeImageList,
  resolveUpdateFilter,
  updateFilterDefinitions,
} = await import('../site/assets/app/data.js');
const {
  accessHiddenCount,
  codexBannerCoverEntry,
  invalidateAccessViewMemo,
  isN5LaunchCodex,
  lockedCodexCount,
  normalizeAboutGroup,
  railRevealDelta,
  renderCodexChips,
  renderCodexSub,
  resolveAboutTips,
  syncCodexPickerCounts,
  visibleEntryCount,
  visibleTree,
} = await import('../site/assets/app/codex-ui.js');
const { createSearchHistoryIntentTracker } = await import('../site/assets/app/ui.js');
const { buildFeedbackContext, feedbackTimeoutSignal, setupReport } = await import('../site/assets/app/report.js');
const { safeHttpUrl } = await import('../site/assets/app/utils.js');
const {
  atlasUrlForRoute,
  documentTitleForRoute,
  hasActiveSearchRoute,
  openEntryDeepLink,
  readUrlState,
  resolveAtlasHistoryMode,
  setRouterActions,
  syncUrlState,
} = await import('../site/assets/app/router.js');
const { loadAnnouncements } = await import('../site/assets/app/announcements.js');

// contain 缩略图的留白不属于图片：飞入从可见图片矩形开始，桌面 cover 保持元素外框。
{
  const previous = { createElement: document.createElement, appendChild: document.body.appendChild,
    getComputedStyle, requestAnimationFrame, setTimeout: window.setTimeout };
  const target = { left: 500, top: 10, width: 400, height: 800 };
  let clone;
  let frame;
  dom.set('#lightbox', { classList: fakeClassList() });
  dom.set('#lightboxImg', { getBoundingClientRect: () => target });
  document.createElement = () => ({ style: {}, addEventListener() {} });
  document.body.appendChild = node => { clone = node; };
  globalThis.getComputedStyle = image => ({ objectFit: image.fit });
  globalThis.requestAnimationFrame = callback => { frame = callback; };
  window.setTimeout = () => 0;
  try {
    const cases = [
      { fit: 'contain', box: [300, 200], image: [200, 400], expected: [110, 20, 100, 200],
        transform: 'translate(-390px, 10px) scale(0.25, 0.25)' },
      { fit: 'contain', box: [200, 300], image: [400, 200], expected: [10, 120, 200, 100] },
      { fit: 'contain', box: [200, 200], image: [400, 400], expected: [10, 20, 200, 200] },
      { fit: 'cover', box: [300, 200], image: [200, 400], expected: [10, 20, 300, 200] },
    ];
    for (const sample of cases) {
      flyIn({ fit: sample.fit, src: 'thumb.webp', naturalWidth: sample.image[0], naturalHeight: sample.image[1],
        getBoundingClientRect: () => ({ left: 10, top: 20, width: sample.box[0], height: sample.box[1] }) });
      const rect = () => ['left', 'top', 'width', 'height'].map(key => parseFloat(clone.style[key]));
      const targetRect = [500, 10, 400, 800];
      assert.deepEqual(rect(), sample.transform ? targetRect : sample.expected);
      assert.equal(clone.style.transform, sample.transform);
      frame();
      assert.deepEqual(rect(), targetRect);
      assert.equal(clone.style.transform, sample.transform ? 'none' : undefined);
    }
  } finally {
    document.createElement = previous.createElement;
    document.body.appendChild = previous.appendChild;
    globalThis.getComputedStyle = previous.getComputedStyle;
    globalThis.requestAnimationFrame = previous.requestAnimationFrame;
    window.setTimeout = previous.setTimeout;
    dom.delete('#lightbox');
    dom.delete('#lightboxImg');
  }
}

// 真实入口脚本必须固定文档基址；history 改成分享路径后，图片、原图签收和后续路由仍使用站点目录。
{
  const shell = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  const startup = shell.match(/<script\b[^>]*\bid="app-base"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(startup, '入口应在相对资源加载前固定 app base');
  assert.ok(startup.index < shell.indexOf('href="assets/favicon.svg"'));
  const previous = { document, location, codex: state.codex, media: state.media };
  const entry = { image: 'thumb.webp', original: 'original.png', assetRev: 'r1' };
  const makePage = (href, injectedBase = '') => {
    const pageLocation = new URL(href);
    const bases = injectedBase ? [{ tagName: 'BASE', href: injectedBase }] : [];
    const pageDocument = {
      get baseURI() { return bases.length ? new URL(bases[0].href, pageLocation.href).href : pageLocation.href; },
      querySelector(selector) {
        assert.equal(selector, 'base[href]');
        return bases[0] || null;
      },
      createElement(tagName) {
        assert.equal(tagName, 'base');
        return { tagName: 'BASE', href: '' };
      },
      head: { appendChild(element) { bases.push(element); return element; } },
    };
    const history = {
      pushState(_state, _title, url) { pageLocation.href = new URL(url, pageLocation.href).href; },
    };
    runInNewContext(startup[1], { document: pageDocument, location: pageLocation, URL });
    return { document: pageDocument, location: pageLocation, history, bases };
  };
  try {
    state.codex = { id: 'book' };
    state.media = {
      baseUrl: 'https://assets.test', imagePrefix: 'images', originalPrefix: 'originals', localFallback: true,
    };
    const cases = [
      { href: 'http://localhost/', expected: 'http://localhost/' },
      { href: 'http://localhost/index.html?c=book', expected: 'http://localhost/' },
      { href: 'http://localhost/share/book/book-0001', injected: '/', expected: 'http://localhost/' },
      { href: 'http://localhost/NovelAI-Tag/', expected: 'http://localhost/NovelAI-Tag/' },
      { href: 'http://localhost/NovelAI-Tag/index.html', expected: 'http://localhost/NovelAI-Tag/' },
      { href: 'file:///D:/preview/site/index.html', expected: 'file:///D:/preview/site/' },
    ];
    for (const testCase of cases) {
      const page = makePage(testCase.href, testCase.injected);
      globalThis.document = page.document;
      globalThis.location = page.location;
      assert.equal(document.baseURI, testCase.expected);
      assert.equal(page.bases.length, 1, '已有的分享 base 不应重复注入');
      if (testCase.injected) assert.equal(page.bases[0].href, testCase.injected);
      const expectedOriginal = new URL('originals/book/original.png?v=r1', testCase.expected).href;
      const expectedThumb = new URL('images/book/thumb.webp?v=r1', testCase.expected).href;
      const expectedPath = new URL(testCase.expected).pathname;
      for (const entryId of ['book-0001', 'book-0002', '']) {
        const route = atlasUrlForRoute({ codex: 'book', entry: entryId });
        const target = new URL(route, location.href);
        assert.equal(target.pathname, entryId && expectedPath === '/' ? '/share/book/' + entryId : expectedPath);
        page.history.pushState(null, '', route);
        assert.equal(document.baseURI, testCase.expected, '打开、切图、关闭灯箱均不能让媒体基址随路由漂移');
        assert.equal(new URL(assetUrl('image', entry), document.baseURI).href, expectedThumb);
        assert.equal(new URL(assetUrl('original', entry), document.baseURI).href, expectedOriginal);
        assert.equal(new URL(localAssetUrl('original', entry), document.baseURI).href, expectedOriginal);
        assert.equal(resolvedUrl(imageItemUrl('original', entry, { path: entry.image, original: entry.original })), expectedOriginal);
        assert.equal(resolvedUrl(expectedOriginal), expectedOriginal, '原图 currentSrc 应与原图地址签收为同一个 URL');
      }
      runInNewContext(startup[1], { document, location, URL });
      assert.equal(page.bases.length, 1, '初始化重复运行时保持原来的 base');
      assert.equal(document.baseURI, testCase.expected);
    }

    const remote = makePage('https://novelai.quicktagcloud.com/share/book/book-0001', '/');
    globalThis.document = remote.document;
    globalThis.location = remote.location;
    assert.equal(assetUrl('original', entry), 'https://assets.test/originals/book/original.png?v=r1');
    assert.equal(resolvedUrl(assetUrl('original', entry)), 'https://assets.test/originals/book/original.png?v=r1');

    const local = makePage('http://localhost/share/book/book-0001', '/');
    globalThis.document = local.document;
    globalThis.location = local.location;
    state.media.localFallback = false;
    assert.equal(assetUrl('original', entry), 'https://assets.test/originals/book/original.png?v=r1');
    state.media.localFallback = true;
    state.codex = { id: 'external', assetPathMode: 'relative', assetBaseUrl: 'https://external.test/media' };
    assert.equal(assetUrl('original', entry), 'https://external.test/media/original.png?v=r1');
    assert.equal(resolvedUrl(assetUrl('original', entry)), 'https://external.test/media/original.png?v=r1');
    assert.equal(localAssetUrl('original', entry), '', '外部法典仍不暴露本地 fallback');
    assert.equal(assetUrl('original', { original: 'https://third.test/original.png' }), 'https://third.test/original.png');
    assert.equal(resolvedUrl('https://third.test/original.png'), 'https://third.test/original.png');
    assert.equal(resolvedUrl(''), '');
  } finally {
    globalThis.document = previous.document;
    globalThis.location = previous.location;
    state.codex = previous.codex;
    state.media = previous.media;
  }
}

// 冷全站搜索尚在异步汇总时切回当前法典，范围切换会抢先写下本 session 的首条记录；
// 之后继续输入只能 replace。较早的全站请求即使稍后才退出，也不得让 pending 复活。
{
  const tracker = createSearchHistoryIntentTracker();
  let releaseColdSearch;
  const coldSearchGate = new Promise(resolve => { releaseColdSearch = resolve; });
  const sessionId = 'search-delayed-scope';
  const records = [{ id: 'before-search', sessionId: null, route: { q: '' }, layers: [] }];
  let currentEntry = records[0];
  const commit = (intent, route) => {
    const mode = resolveAtlasHistoryMode(intent.historyMode, route, {
      transition: 'search',
      sessionId,
      currentEntry,
    });
    const nextEntry = {
      id: mode === 'push' ? `entry-${records.length}` : currentEntry.id,
      sessionId,
      route,
      layers: [],
    };
    if (mode === 'push') records.push(nextEntry);
    else records[records.length - 1] = nextEntry;
    currentEntry = nextEntry;
    tracker.settle({ ...intent, sessionMatches: true });
  };

  const coldIntent = tracker.begin({ previous: false, next: true });
  const coldSearch = (async () => {
    await coldSearchGate;
    tracker.settle({ ...coldIntent, sessionMatches: true });
  })();

  const scopeIntent = tracker.begin({ previous: true, next: true });
  commit(scopeIntent, { q: '猫', scope: 'codex' });

  const typingIntent = tracker.begin({ previous: true, next: true });
  commit(typingIntent, { q: '猫耳', scope: 'codex' });

  releaseColdSearch();
  await coldSearch;
  assert.equal(records.length, 2, '同一搜索 session 只能新增一条历史记录');
  assert.equal(records.filter(entry => entry.sessionId === sessionId).length, 1);
  assert.deepEqual(currentEntry.route, { q: '猫耳', scope: 'codex' });
  assert.equal(tracker.pending, false);
}

// 法典选择器与详情横幅共用 cover 元数据；首条词条只作为无封面时的兜底。
{
  const firstEntry = { id: 'first', image: 'first.jpg', assetRev: 'first-rev' };
  assert.deepEqual(
    codexBannerCoverEntry({
      cover: 'chosen.jpg',
      coverRev: 'chosen-rev',
      coverCodexId: 'shared-assets',
      entries: [firstEntry],
    }),
    { image: 'chosen.jpg', assetRev: 'chosen-rev', assetCodexId: 'shared-assets' },
  );
  assert.equal(codexBannerCoverEntry({ entries: [firstEntry] }), firstEntry);
  assert.equal(codexBannerCoverEntry({ entries: [] }), null);
}

// 同一批多卡校准：按列累计 delta，每个受影响节点只更新一次，容器高度只同步一次。
{
  let masonryHeightWrites = 0;
  const masonryStyle = fakeStyle(name => { if (name === 'height') masonryHeightWrites += 1; });
  dom.set('#masonry', { style: masonryStyle });

  const placements = [
    { index: 0, col: 0, top: 0, height: 100, width: 200, left: 0, imageHeight: 0, tagsHeight: 30 },
    { index: 1, col: 1, top: 0, height: 90, width: 200, left: 210, imageHeight: 0, tagsHeight: 30 },
    { index: 2, col: 0, top: 110, height: 100, width: 200, left: 0, imageHeight: 0, tagsHeight: 30 },
    { index: 3, col: 1, top: 100, height: 90, width: 200, left: 210, imageHeight: 0, tagsHeight: 30 },
    { index: 4, col: 0, top: 220, height: 100, width: 200, left: 0, imageHeight: 0, tagsHeight: 30 },
  ];
  const positionWrites = new Map();
  const nodes = new Map(placements.map(placement => {
    const tags = { style: fakeStyle() };
    const wrap = { style: fakeStyle() };
    const node = {
      style: fakeStyle(name => {
        if (name === '--card-y') positionWrites.set(placement.index, (positionWrites.get(placement.index) || 0) + 1);
      }),
      querySelector: selector => selector === '.card-tags' ? tags : (selector === '.card-img-wrap' ? wrap : null),
    };
    return [placement.index, node];
  }));
  state.placements = placements;
  state.nodes = nodes;

  assert.equal(applyCardHeightChanges([
    { placement: placements[0], nextHeight: 120 },
    { placement: placements[2], nextHeight: 95 },
  ]), true);
  assert.deepEqual(placements.map(({ top, height }) => [top, height]), [
    [0, 120],
    [0, 90],
    [130, 95],
    [100, 90],
    [235, 100],
  ]);
  assert.deepEqual([...positionWrites], [[0, 1], [2, 1], [4, 1]]);
  assert.equal(masonryHeightWrites, 1);
  assert.equal(masonryStyle.height, '335px');
}

// 校准严格分成“全批 auto 写入 → 全批读取 → 全批最终写入”；钳制标签后高度与旧算法一致。
{
  const events = [];
  // 悬停卡带着倾斜与缩放，外包框比布局大；测高只能读布局高度
  const transformedBox = () => { throw new Error('测高不得读 getBoundingClientRect（会算进悬停倾斜）'); };
  const makeMeasuredCard = ({ index, naturalTagsHeight, bodyHeight, imageHeight, oldHeight }) => {
    const placement = {
      index,
      col: index,
      top: 0,
      height: oldHeight,
      width: 200,
      left: index * 210,
      imageHeight,
      tagsHeight: 30,
    };
    const tags = {
      style: fakeStyle((name, value) => { if (name === 'height') events.push(`write:${index}:tags:${value}`); }),
      classList: { toggle: () => events.push(`write:${index}:class`) },
      get scrollHeight() { events.push(`read:${index}:scroll`); return naturalTagsHeight; },
      layoutHeight() { events.push(`read:${index}:tags-box`); return naturalTagsHeight; },
      getBoundingClientRect: transformedBox,
    };
    const wrap = {
      hidden: imageHeight === 0,
      display: 'block',
      style: fakeStyle(),
      layoutHeight() { events.push(`read:${index}:image`); return imageHeight; },
      getBoundingClientRect: transformedBox,
    };
    const body = {
      layoutHeight() { events.push(`read:${index}:body`); return bodyHeight; },
      getBoundingClientRect: transformedBox,
    };
    const node = {
      style: fakeStyle((name, value) => { if (name === 'height') events.push(`write:${index}:card:${value}`); }),
      querySelector(selector) {
        if (selector === '.card-tags') return tags;
        if (selector === '.card-img-wrap') return wrap;
        if (selector === '.card-body') return body;
        return null;
      },
    };
    return { node, placement };
  };

  const first = makeMeasuredCard({ index: 0, naturalTagsHeight: 120, bodyHeight: 170, imageHeight: 50, oldHeight: 180 });
  const second = makeMeasuredCard({ index: 1, naturalTagsHeight: 40, bodyHeight: 80, imageHeight: 0, oldHeight: 80 });
  state.placements = [first.placement, second.placement];
  state.nodes = new Map([[0, first.node], [1, second.node]]);
  dom.set('#masonry', { style: fakeStyle() });

  assert.equal(calibrateCardHeights([first, second]), true);
  assert.equal(first.placement.tagsHeight, 86);
  assert.equal(first.placement.height, 186, 'body 高度应扣掉 auto 标签盒并加回 86px 钳制高度');
  assert.equal(second.placement.height, 80);
  const firstRead = events.findIndex(event => event.startsWith('read:'));
  const lastRead = events.findLastIndex(event => event.startsWith('read:'));
  const autoWrites = events
    .map((event, index) => [event, index])
    .filter(([event]) => event.endsWith(':tags:auto'))
    .map(([, index]) => index);
  const finalWrites = events
    .map((event, index) => [event, index])
    .filter(([event]) => event.startsWith('write:') && !event.endsWith(':tags:auto'))
    .map(([, index]) => index);
  assert.equal(autoWrites.length, 2);
  assert.ok(Math.max(...autoWrites) < firstRead, '所有 auto 写入必须先于首个布局读取');
  assert.ok(Math.min(...finalWrites) > lastRead, '所有最终 DOM 写入必须晚于最后一个布局读取');
}

// 虚拟卡回收：未完成下载摘 handler 并移除 src；已完成图只摘 handler，不浪费缓存。
{
  const makeCleanupNode = loading => {
    let removed = false;
    const img = {
      onload: () => {},
      onerror: () => {},
      removeAttribute(name) { if (name === 'src') removed = true; },
    };
    const wrap = { classList: fakeClassList(loading ? ['is-loading'] : []) };
    return {
      node: { _imageTimer: 0, querySelector: selector => selector === '.card-img' ? img : wrap },
      img,
      removed: () => removed,
    };
  };
  const loading = makeCleanupNode(true);
  cleanupCard(loading.node);
  assert.equal(loading.img.onload, null);
  assert.equal(loading.img.onerror, null);
  assert.equal(loading.removed(), true);

  const loaded = makeCleanupNode(false);
  cleanupCard(loaded.node);
  assert.equal(loaded.removed(), false);
  assert.equal(loaded.img.onload, null);
  assert.equal(loaded.img.onerror, null);
}

// 灯箱键盘守卫覆盖输入控件、contentEditable、已 preventDefault 事件与真实模态候选。
{
  const previousQueryAll = document.querySelectorAll;
  const feedbackPanel = {
    hidden: true,
    parentElement: null,
    closest(selector) { return selector.includes('[hidden]') ? (this.hidden ? this : null) : this; },
    getClientRects() { return this.hidden ? [] : [{}]; },
    contains(element) { return element === this; },
  };
  document.querySelectorAll = selector => selector.includes('[aria-modal="true"]') ? [feedbackPanel] : [];
  const plain = new FakeHTMLElement('DIV');
  assert.equal(isLightboxKeydownBlocked({ target: plain, defaultPrevented: false }), false);
  assert.equal(isLightboxKeydownBlocked({ target: new FakeHTMLElement('TEXTAREA'), defaultPrevented: false }), true);
  const editable = new FakeHTMLElement('DIV');
  editable.isContentEditable = true;
  assert.equal(isLightboxKeydownBlocked({ target: editable, defaultPrevented: false }), true);
  assert.equal(isLightboxKeydownBlocked({ target: plain, defaultPrevented: true }), true);
  feedbackPanel.hidden = false;
  assert.equal(isLightboxKeydownBlocked({ target: plain, defaultPrevented: false }), true);
  document.querySelectorAll = previousQueryAll;
}

// 收藏结果仅在当前候选真实命中屏蔽时提供上下文入口，设置说明始终保留。
{
  const { updateBlockingSummary } = await import('../site/assets/app/content-blocking-ui.js');
  const previous = { favoritesView: state.favoritesView, list: state.list, searchPlan: state.searchPlan };
  const resultButton = { hidden: false, classList: fakeClassList() };
  const settingsSummary = { textContent: '' };
  const empty = { textContent: '这个收藏夹还没有内容' };
  dom.set('#blockingResultBtn', resultButton);
  dom.set('#blockingSettingsSummary', settingsSummary);
  dom.set('#empty', empty);
  state.favoritesView = true;
  state.list = [];
  state.searchPlan = { hasActiveSearch: false };
  updateBlockingSummary(0);
  assert.equal(resultButton.hidden, true);
  assert.equal(empty.textContent, '这个收藏夹还没有内容');
  assert.ok(settingsSummary.textContent);
  state.list = [{}];
  updateBlockingSummary(2);
  assert.equal(resultButton.hidden, false);
  assert.equal(resultButton.textContent, '已屏蔽 2 项');
  state.favoritesView = false;
  // 没有任何屏蔽时结果栏不留入口，常驻入口在「更多」
  updateBlockingSummary(0);
  assert.equal(resultButton.hidden, true);
  Object.assign(state, previous);
  dom.delete('#blockingResultBtn'); dom.delete('#blockingSettingsSummary'); dom.delete('#empty');
}

// 桌面邻图同时预热缩略图和原图，触屏只预热缩略图；缓存失败可重试，且超过 300 项会淘汰最旧 URL。
{
  const images = [];
  globalThis.Image = class {
    constructor() { images.push(this); }
    set src(value) { this._src = value; }
    get src() { return this._src || ''; }
  };

  preloadImage('https://preload.test/retry.png');
  preloadImage('https://preload.test/retry.png');
  assert.equal(images.length, 1, '缓存命中不应重复建请求');
  const fail = images[0].onerror;
  fail();
  preloadImage('https://preload.test/retry.png');
  assert.equal(images.length, 2, '失败 URL 下次应重新预载');

  for (let i = 0; i <= 300; i++) preloadImage(`https://preload.test/lru-${i}.png`);
  const beforeOldestRetry = images.length;
  preloadImage('https://preload.test/lru-0.png');
  assert.equal(images.length, beforeOldestRetry + 1, '超过上限后最旧 URL 应已被淘汰');

  state.codexes = [];
  state.codex = {
    id: 'book', hasOriginal: true,
    assetPathMode: 'relative', assetBaseUrl: 'https://assets.test',
  };
  state.list = [];
  state.lightbox = {
    entry: { id: 'entry', assetRev: 'r1' },
    index: 0,
    images: [
      { path: 'thumb-0.jpg', original: 'original-0.png' },
      { path: 'thumb-1.jpg', original: 'original-1.png' },
      { path: 'thumb-2.jpg', original: 'original-2.png' },
    ],
  };
  const touchMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  const beforeNeighbors = images.length;
  preloadLightboxNeighbors();
  assert.equal(images.length, beforeNeighbors + 4, '桌面前后邻图应各保留缩略图+原图预热');
  window.matchMedia = touchMatchMedia;

  state.lightbox = {
    entry: { id: 'touch-entry', assetRev: 'r3' },
    index: 0,
    images: [
      { path: 'touch-thumb-0.jpg', original: 'touch-original-0.png' },
      { path: 'touch-thumb-1.jpg', original: 'touch-original-1.png' },
      { path: 'touch-thumb-2.jpg', original: 'touch-original-2.png' },
    ],
  };
  const beforeTouchNeighbors = images.length;
  preloadLightboxNeighbors();
  assert.equal(images.length, beforeTouchNeighbors + 2, '触屏邻图只预热缩略图，原图等翻到那张再加载');
  assert.ok(images.slice(beforeTouchNeighbors).every(image => image.src.includes('touch-thumb-')));

  state.codex = {
    id: 'thumb-book', hasOriginal: false,
    assetPathMode: 'relative', assetBaseUrl: 'https://assets.test',
  };
  state.lightbox = {
    entry: { id: 'thumb-entry', assetRev: 'r2' },
    index: 0,
    images: [
      { path: 'only-thumb-0.jpg', original: 'blocked-original-0.png' },
      { path: 'only-thumb-1.jpg', original: 'blocked-original-1.png' },
      { path: 'only-thumb-2.jpg', original: 'blocked-original-2.png' },
    ],
  };
  const beforeNoOriginalNeighbors = images.length;
  preloadLightboxNeighbors();
  assert.equal(
    images.length,
    beforeNoOriginalNeighbors + 2,
    '无原图法典的邻图只能预热缩略图，不能后台请求 original',
  );
}

// 灯箱把当前过滤列表展平成循环画廊：图内优先，边界跨词条，跳过无图/受限项；
// 不在列表的深链只保留原有多图循环，不擅自跨词条。
{
  state.codex = { id: 'book', assetPathMode: 'relative', assetBaseUrl: 'https://assets.test' };
  state.allowNsfw = false;
  state.allowR18g = false;
  const first = {
    id: 'first', path: ['A'],
    images: [{ path: 'first-1.jpg' }, { path: 'first-2.jpg' }],
  };
  const noImage = { id: 'empty', path: ['A'] };
  const blocked = { id: 'blocked', path: ['A'], rating: 'r18', image: 'blocked.jpg' };
  const last = { id: 'last', path: ['A'], image: 'last.jpg' };
  state.list = [first, noImage, blocked, last];

  const firstBox = { entry: first, images: entryImages(first), index: 0 };
  assert.equal(getLightboxStepTarget(1, firstBox).index, 1, '同词条应先切下一张');
  assert.equal(getLightboxStepTarget(-1, firstBox).entry, last, '首图向前应跨列表首尾循环');
  const firstEnd = { ...firstBox, index: 1 };
  const nextEntry = getLightboxStepTarget(1, firstEnd);
  assert.equal(nextEntry.entry, last);
  assert.equal(nextEntry.crossEntry, true);
  const lastBox = { entry: last, images: entryImages(last), index: 0 };
  assert.equal(getLightboxStepTarget(1, lastBox).entry, first, '末条向后应回到过滤列表首条');
  assert.equal(getLightboxStepTarget(-1, lastBox).index, 1, '上一条多图时应落到其末图');
  const sharedNavigation = lightboxNavigationContext(last);
  assert.deepEqual(
    { ...sharedNavigation, entries: undefined },
    { entries: undefined, index: 1, position: 2, total: 2 },
  );
  let accessReads = 0;
  const counted = state.list.map(entry => ({
    ...entry,
    get rating() {
      accessReads += 1;
      return entry.rating;
    },
  }));
  const countedEntry = counted.at(-1);
  const countedBox = { entry: countedEntry, images: entryImages(countedEntry), index: 0 };
  const countedNavigation = lightboxNavigationContext(countedEntry, counted);
  const readsAfterContext = accessReads;
  getLightboxStepTarget(-1, countedBox, counted, countedNavigation);
  getLightboxStepTarget(1, countedBox, counted, countedNavigation);
  assert.equal(
    accessReads,
    readsAfterContext,
    '同一轮 render 的前后目标必须复用 nav context，不再重复扫描访问状态',
  );
  const originalList = state.list;
  state.list = counted;
  const visible = lightboxNavigationContext(countedEntry);
  const readsAtOpen = accessReads;
  const previousItem = getLightboxStepTarget(-1, countedBox);
  assert.equal(previousItem.entry, counted[0]);
  assert.equal(lightboxNavigationContext(previousItem.entry).position, 1);
  assert.equal(accessReads, readsAtOpen, '连续翻页不应为每个候选重复读分级');
  state.allowNsfw = true;
  assert.equal(lightboxNavigationContext(countedEntry).total, visible.total + 1);
  state.allowNsfw = false;
  assert.equal(lightboxNavigationContext(countedEntry).total, visible.total, '收回权限后不能复用旧可见集');
  state.list = originalList;

  const deep = { id: 'deep', images: [{ path: 'deep-1.jpg' }, { path: 'deep-2.jpg' }] };
  const deepBox = { entry: deep, images: entryImages(deep), index: 1 };
  const deepNext = getLightboxStepTarget(1, deepBox);
  assert.equal(deepNext.entry, deep);
  assert.equal(deepNext.index, 0);
  assert.equal(deepNext.crossEntry, false);
  assert.equal(getLightboxStepTarget(1, { entry: { id: 'single', image: 'one.jpg' }, images: [{ path: 'one.jpg' }], index: 0 }), null);
}

// 中转站、最近浏览等可在不换当前列表时拿到新的社区合图关系。
{
  const { syncCommunityAliases } = await import('../site/assets/app/data.js');
  const { loadContentBlocking, isContentBlocked } = await import('../site/assets/app/content-blocking.js');
  const previous = { list: state.list, codex: state.codex, codexes: state.codexes };
  const oldGet = localStorage.getItem;
  try {
    state.codex = { id: 'community' };
    state.codexes = [state.codex];
    const [a,b,c] = state.list = ['aa111111','bb222222','cc333333'].map(id => ({
      id, communityId: id, title: id, image: id + '.webp', path: ['g'],
    }));
    localStorage.getItem = key => key === 'fadian-content-blocking-v1'
      ? JSON.stringify({ version: 1, words: [], entries: [{ key: 'community:dd444444' }] }) : oldGet(key);
    assert.equal(loadContentBlocking().ok, true);
    const next = () => getLightboxStepTarget(1, { entry: a, images: entryImages(a), index: 0 }).entry;
    assert.equal(next(), b);
    syncCommunityAliases({ dd444444: b.id });
    assert.equal(isContentBlocked(b), true);
    assert.equal(next(), c, '被屏蔽的旧图合并到下一条后直接跳过');
    syncCommunityAliases({ dd444444: c.id });
    assert.deepEqual(lightboxNavigationContext(a).entries, [a,b]);
    syncCommunityAliases(null);
    assert.deepEqual(lightboxNavigationContext(a).entries, [a,b,c]);
  } finally {
    Object.assign(state, previous);
    localStorage.getItem = oldGet;
    loadContentBlocking();
  }
}

// 套图非封面图的 rawTag 与封面不同才换正向；封面、只差换行空白、没有 rawTag 的都显示顶层 tags。
{
  const set = {
    id: 'set', tags: 'artist, 1girl, sitting',
    images: [
      { path: 'set-1.jpg', rawTag: 'artist, 1girl, sitting' },
      { path: 'set-2.jpg', rawTag: 'artist, 1girl, standing' },
      { path: 'set-3.jpg', rawTag: 'artist,\n1girl,  sitting' },
      { path: 'set-4.jpg' },
    ],
  };
  const images = entryImages(set);
  assert.deepEqual(lightboxImagePositive(set, images, 0), { text: set.tags, perImage: false });
  assert.deepEqual(lightboxImagePositive(set, images, 1), { text: 'artist, 1girl, standing', perImage: true });
  assert.deepEqual(lightboxImagePositive(set, images, 2), { text: set.tags, perImage: false }, '只差空白排版不算逐图');
  assert.deepEqual(lightboxImagePositive(set, images, 3), { text: set.tags, perImage: false });
  const edited = { ...set, tags: 'artist, 1girl, sitting, smile' };
  assert.equal(lightboxImagePositive(edited, entryImages(edited), 0).text, edited.tags, '封面始终显示编辑后的顶层 tags');
  assert.equal(lightboxImagePositive(edited, entryImages(edited), 2).text, edited.tags, '与封面 rawTag 相同的图跟随顶层 tags');
  const coverless = { id: 'bare', tags: 'artist', images: [{ path: 'a.jpg' }, { path: 'b.jpg', rawTag: 'artist, night' }] };
  assert.deepEqual(lightboxImagePositive(coverless, entryImages(coverless), 1), { text: 'artist, night', perImage: true });
}

// 逐图负面 / 角色词：图上有就用图上的（空串 / 空数组也算），缺省取顶层；
// 未经回填核对（无 perImagePrompts）时，逐图正向配的顶层负面与角色词要标出处。
{
  const cover = [{ label: 'char1', prompt: 'girl, sitting' }];
  const own = [{ label: 'char1', prompt: 'girl, standing', negative: 'hat' }];
  const raw = {
    id: 'set', tags: 'artist, room', negative: 'lowres', characterPrompts: cover, perImagePrompts: true,
    images: [
      { path: 's1.jpg', rawTag: 'artist, room' },
      { path: 's2.jpg', rawTag: 'artist, room', characterPrompts: own },
      { path: 's3.jpg', rawTag: 'artist, beach', negative: '', characterPrompts: [] },
      { path: 's4.jpg', rawTag: 'artist, beach' },
    ],
  };
  const images = normalizeImageList(raw);
  assert.equal('characterPrompts' in images[0], false, '归一化不给缺省的图凭空补字段');
  assert.deepEqual(images[1].characterPrompts, own);
  const coverView = lightboxImagePrompts(raw, images, 0);
  assert.equal(coverView.characterPrompts, raw.characterPrompts);
  assert.equal(coverView.ownCharacters || coverView.ownNegative || coverView.ownTags, false);
  const second = lightboxImagePrompts(raw, images, 1);
  assert.equal(second.tags, raw.tags, '正向同封面时仍显示顶层 tags');
  assert.deepEqual(second.characterPrompts, own);
  assert.equal(second.negative, 'lowres');
  assert.deepEqual([second.ownTags, second.ownNegative, second.ownCharacters], [false, false, true]);
  const third = lightboxImagePrompts(raw, images, 2);
  assert.deepEqual([third.tags, third.negative, third.characterPrompts], ['artist, beach', '', []]);
  assert.deepEqual([third.negativeFromCover, third.charactersFromCover], [false, false]);
  const fourth = lightboxImagePrompts(raw, images, 3);
  assert.deepEqual([fourth.negative, fourth.characterPrompts], ['lowres', cover]);
  assert.deepEqual([fourth.negativeFromCover, fourth.charactersFromCover], [false, false], '已核对：缺省即与封面相同');
  const unchecked = { ...raw, perImagePrompts: undefined };
  const legacy = lightboxImagePrompts(unchecked, images, 3);
  assert.deepEqual([legacy.negativeFromCover, legacy.charactersFromCover], [true, true]);
  assert.deepEqual([lightboxImagePrompts(unchecked, images, 1).negativeFromCover], [false], '正向同封面时不标出处');
}

// 电脑宽屏：图片按高度撑满，剩下的宽度给信息栏；有负面或角色词且够 540 时分两列、最宽 1000，单列最宽 480 并整组居中，横图守住原栏宽。
{
  const portrait = 753 / 1100;
  const lightboxStyles = await readFile(new URL('../site/assets/styles.css', import.meta.url), 'utf8');
  assert.equal(/:has\(\s*(?:>\s*)?\.edit-panel\s*\)/.test(lightboxStyles), false,
    '公共灯箱样式不得依赖本地编辑面板的后代查询，避免正常内容更新扩大样式重算');
  assert.deepEqual(lightboxWideLayout({ width: 1905, height: 1080, aspect: portrait, rich: true }),
    { edge: 19, info: 1000, right: 1037, tight: false, columns: 2 });
  assert.deepEqual(lightboxWideLayout({ width: 1905, height: 1080, aspect: portrait }),
    { edge: 279, info: 480, right: 777, tight: false, columns: 1 }, '内容少的词条收窄后整组居中');
  assert.deepEqual(lightboxWideLayout({ width: 1221, height: 800, aspect: portrait, rich: true }),
    { edge: 33, info: 480, right: 531, tight: false, columns: 1 }, '不够分两列时单列同样最宽 480');
  assert.deepEqual(lightboxWideLayout({ width: 1905, height: 1080, aspect: 1100 / 753, rich: true }),
    { edge: 18, info: 340, right: 376, tight: true, columns: 1 }, '横图图片优先，栏宽守住原版 340px');
  assert.deepEqual(lightboxWideLayout({ width: 1440, height: 900, aspect: 16 / 9, rich: true }),
    { edge: 18, info: 340, right: 376, tight: true, columns: 1 }, '1440 宽屏 16:9 横图保持 340px 原栏宽');
  assert.equal(lightboxWideLayout({ width: 1905, height: 1080, aspect: 629 / 1100, rich: true, thumbs: true }).edge, 103, '套图扣掉缩略条高度和与图片的间距');
  assert.deepEqual(lightboxWideLayout({ width: 1351, height: 768, aspect: portrait, rich: true }).columns, 2, '1366 宽也能分两列');
  assert.deepEqual(lightboxSoloLayout({ width: 1425, rich: true }),
    { edge: 213, info: 1000, right: 1231, tight: false, columns: 2 }, '无图词条居中，有负面时两列最宽 1000');
  assert.deepEqual(lightboxSoloLayout({ width: 1425 }),
    { edge: 473, info: 480, right: 971, tight: false, columns: 1 }, '无图词条只有正向时单列最宽 480');
  assert.deepEqual(lightboxSoloLayout({ width: 680, rich: true }),
    { edge: 100, info: 480, right: 598, tight: false, columns: 1 }, '两侧让出翻页键后不够 540 就单列');
  const mixed = { image: 'a.jpg', imageWidth: 753, imageHeight: 1100 };
  assert.equal(lightboxImageAspect(mixed, { path: 'a.jpg' }), portrait, '套图按当前这张排版：封面用词条宽高');
  assert.equal(lightboxImageAspect(mixed, { path: 'a-02.jpg', width: 1216, height: 832 }), 1216 / 832, '逐图宽高优先');
  assert.equal(lightboxImageAspect(mixed, { path: 'a-02.jpg' }, 1100 / 753), 1100 / 753, '非封面图用加载时记下的比例');
  assert.equal(lightboxImageAspect(mixed, { path: 'a-02.jpg' }), 0, '非封面图比例未知时不拿封面竖图冒充');
  assert.equal(lightboxImageAspect(mixed, undefined), portrait, '单图词条没有逐图项时用词条宽高');
  assert.equal(lightboxImageAspect({}, {}), 0);
}

// 长提示词折起：限高 + 底部渐隐、框里不滚动；手机抽屉折得更矮，让「展开全部」露在吸底动作行上方。
{
  const styles = await readFile(new URL('../site/assets/styles.css', import.meta.url), 'utf8');
  assert.match(styles, /\.lightbox-info\{--prompt-fold:240px\}/);
  assert.match(styles, /\.lightbox-section pre\.prompt-folded\{[^}]*max-height:var\(--prompt-fold\);overflow:hidden;/);
  assert.doesNotMatch(styles, /pre\.prompt-folded\{[^}]*overflow-y:auto/, '折起的框不得自己滚动');
  assert.match(styles, /@media \(max-width:600px\)[\s\S]*?\.lightbox-info\{--prompt-fold:120px\}/);
}

// 物理 original 与缩略 fallback 分开；提示是否承诺可读参数还要看来源 hasOriginal。
{
  assert.equal(imageItemHasOriginal(entryImages({ image: 'thumb.jpg' })[0]), false);
  assert.equal(imageItemHasOriginal(entryImages({ image: 'thumb.jpg', original: 'source.png' })[0]), true);
  const normalizedFallback = normalizeImageList({
    image: 'same.jpg',
    images: [{ path: 'same.jpg' }],
  })[0];
  assert.equal(imageItemHasOriginal(normalizedFallback), false, '归一化补出的同路径 fallback 不能冒充原图');
  const noOriginalFlag = normalizeImageList({
    image: 'thumb.webp', images: [{ path: 'thumb.webp', original: 'source.png', _hasOriginal: null }],
  })[0];
  assert.equal(noOriginalFlag._hasOriginal, false, '单图快捷路径沿用多图逻辑，显式空标记不能恢复原图能力');
  const sameNamePhysicalOriginal = normalizeImageList({
    image: 'same.jpg',
    original: 'same.jpg',
    images: [{ path: 'same.jpg', original: 'same.jpg' }],
  })[0];
  assert.equal(imageItemHasOriginal(sameNamePhysicalOriginal), true, 'images/ 与 originals/ 分目录时同名仍是物理原图');
  const multiWithOriginalRoot = {
    image: 'first.jpg', original: 'first.png',
    images: [{ path: 'second.jpg', original: 'second.jpg' }],
  };
  assert.equal(imageItemHasOriginal(entryImages(multiWithOriginalRoot)[0], multiWithOriginalRoot), true);
  const physicalOriginal = { path: 'thumb.jpg', original: 'source.png', _hasOriginal: true };
  state.codexes = [
    { id: 'with-original', hasOriginal: true },
    { id: 'without-original', hasOriginal: false },
  ];
  state.codex = { id: 'virtual-view', hasOriginal: true };
  const noParameterJpeg = {
    _srcCodexId: 'with-original',
    image: 'preview.jpg', original: 'submitted.jpg',
    images: [{ path: 'preview.jpg', original: 'submitted.jpg', _hasOriginal: false }],
  };
  const unavailableOriginal = normalizeImageList(noParameterJpeg)[0];
  assert.equal(unavailableOriginal.original, 'submitted.jpg', '来源备份路径应保留');
  assert.equal(entryImageCanUseOriginal(noParameterJpeg, unavailableOriginal), false,
    '整本有原图时，单张明确无原图的 JPG 也不能被顶层 original 放行');
  assert.equal(lightboxOriginalAction(entryImageCanUseOriginal(noParameterJpeg, unavailableOriginal)).disabled, true);
  assert.equal(normalizeImageList({ ...noParameterJpeg, images: [unavailableOriginal] })[0]._hasOriginal, false,
    '再次归一化应保留逐图禁用标记');
  assert.equal(
    entrySourceAllowsOriginal({ _srcCodexId: 'without-original' }),
    false,
    '虚拟视图必须服从词条真实来源，不能被聚合法典的 true 放行',
  );
  assert.equal(
    entryImageCanUseOriginal({ _srcCodexId: 'without-original' }, physicalOriginal),
    false,
    '法典显式无原图时，遗留 original 字段不得越权',
  );
  assert.equal(
    entryImageCanUseOriginal({ _srcCodexId: 'with-original' }, physicalOriginal),
    true,
    '含原图法典的显式物理原图仍可用',
  );
  assert.equal(
    entryImageCanUseOriginal({ _srcCodexId: 'with-original' }, { path: 'thumb.jpg' }),
    false,
    '含原图法典仍需逐张确认物理 original',
  );
  // 整本无原图的书可声明个别一级目录保留原图：只放行这些目录，逐图仍要有物理原图。
  state.codexes = [...state.codexes, { id: 'section-original', hasOriginal: false, originalSections: ['秋季课堂'] }];
  assert.equal(entryImageCanUseOriginal({ _srcCodexId: 'section-original', path: ['秋季课堂', '仙舟联盟'] }, physicalOriginal),
    true, '声明的一级目录放行');
  assert.equal(entryImageCanUseOriginal({ _srcCodexId: 'section-original', path: '秋季课堂/仙舟联盟' }, physicalOriginal),
    true, '字符串路径同样按一级目录判断');
  assert.equal(entryImageCanUseOriginal({ _srcCodexId: 'section-original', path: ['背景', '纯色'] }, physicalOriginal),
    false, '未声明的目录仍服从整本无原图');
  assert.equal(entryImageCanUseOriginal({ _srcCodexId: 'section-original', path: ['秋季课堂'] }, { path: 'thumb.jpg' }),
    false, '声明的目录里没有物理原图的图仍拒绝');
  assert.equal(entryImageCanUseOriginal({
    _srcCodexId: 'section-original', path: ['渡鸦的构图鉴', '秋季课堂'], _srcPath: ['秋季课堂', '仙舟联盟'],
  }, physicalOriginal), true, '收藏墙 / 全站搜索按真实目录 _srcPath 判断');
  assert.equal(entryImageCanUseOriginal({
    _srcCodexId: 'section-original', path: ['秋季课堂'], _srcPath: ['背景'],
  }, physicalOriginal), false, '虚拟视图改写后的 path 不能冒充声明目录');
  assert.equal(entrySourceAllowsOriginal({ _srcCodexId: 'without-original', path: ['秋季课堂'] }), false,
    '没声明的书不受别的书目录名影响');
  assert.deepEqual(normalizeCodex({ id: 'section-original', hasOriginal: false, originalSections: ['秋季课堂'] }, {
    id: 'section-original', entries: [],
  }).originalSections, ['秋季课堂'], '书目声明随归一化保留');
  assert.equal(lightboxOriginalCopy('ready', true).tip, '可拖入 NovelAI 读取生成参数');
  assert.match(lightboxOriginalCopy('ready', false).tip, /不提供可读取的生成参数/);
  assert.equal(lightboxOriginalCopy('ready', true, 'NoobXL V').tip, '原图保留 NoobXL V 生成参数');
  assert.equal(lightboxOriginalCopy('ready', true, 'NAI v4.5', false, 'inpaint').tip, '经重绘/图生图，保留 NAI v4.5 生成参数（无法单图复刻）');
  assert.equal(lightboxOriginalCopy('ready', true, '', false, 'inpaint').tip, '经重绘/图生图，可拖入 NovelAI 读取参数（无法单图复刻）');
  assert.equal(lightboxOriginalCopy('ready', true, 'NAI v4.5', false, 'upscale').tip, '经放大处理，保留 NAI v4.5 生成参数');
  assert.equal(lightboxOriginalCopy('ready', true, '', false, 'upscale').tip, '经放大处理，可拖入 NovelAI 读取生成参数');
  assert.equal(lightboxOriginalCopy('ready', true, 'Anima', false, '', 'ComfyUI').tip, '原图保留 Anima 生成参数，可拖入 ComfyUI');
  assert.equal(lightboxOriginalCopy('ready', true, '', false, '', 'ComfyUI').tip, '可拖入 ComfyUI 读取生成参数');
  assert.equal(lightboxOriginalCopy('loading', true, 'NoobXL V').tip, '原图加载中');
  assert.equal(lightboxOriginalCopy('loading', true).tip, '原图加载中，加载完可拖入 NovelAI');
  {
    // 触屏没法拖图：同一组提示改说「保存后导入」。
    const previousMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = query => ({ matches: query === '(pointer:coarse)' });
    try {
      assert.equal(lightboxOriginalCopy('ready', true).tip, '保存后可导入 NovelAI 读取生成参数');
      assert.equal(lightboxOriginalCopy('ready', true, '', false, 'upscale').tip, '经放大处理，保存后可导入 NovelAI 读取生成参数');
      assert.equal(lightboxOriginalCopy('loading', true).tip, '原图加载中，加载完可保存后导入 NovelAI');
    } finally {
      globalThis.matchMedia = previousMatchMedia;
    }
  }
  assert.match(lightboxOriginalCopy('ready', false, 'NoobXL V').tip, /不提供可读取的生成参数/);
  assert.match(lightboxOriginalCopy('failed', true).label, /失败/);
  assert.match(lightboxOriginalCopy('thumbnail', false).label, /仅缩略图/);
  assert.equal(lightboxOriginalCopy('unavailable', false).label, '无原图');
  // 能读参数的原图没到手时拦下拖动：加载中等一等，失败指向「查看原图」；其余放行。
  assert.equal(lightboxOriginalDragHint('loading', true), '原图加载中，加载完再拖');
  assert.match(lightboxOriginalDragHint('failed', true), /「查看原图」/);
  assert.equal(lightboxOriginalDragHint('ready', true), '');
  assert.equal(lightboxOriginalDragHint('thumbnail', true), '');
  assert.equal(lightboxOriginalDragHint('loading', false), '', '不提供可读参数的来源不拦拖动');
  assert.deepEqual(
    lightboxOriginalAction(false, false),
    { disabled: true, label: '无原图', title: '本法典不提供原图' },
  );
  assert.deepEqual(
    lightboxOriginalAction(true, true),
    { disabled: false, label: '查看原图', title: '在新标签页查看原图' },
  );

  // 本地新建书未写发布级 hasOriginal；正常化后的 false 不能遮住实际上传的原文件。
  // 无原图 fallback、显式 false、外部源和线上缺省能力继续拒绝。
  const uploadedEntry = { id: 'uploaded-0001', image: 'thumb.jpg', original: 'source.png' };
  const uploadedImage = entryImages(uploadedEntry)[0];
  state.codexes = [
    ...state.codexes,
    { id: 'uploaded' },
    { id: 'external-upload', dataUrl: 'https://example.com/book.json' },
    { id: 'external-assets', assetBaseUrl: 'https://example.com/images/' },
  ];
  state.codex = normalizeCodex(state.codexes.find(c => c.id === 'uploaded'), {
    id: 'uploaded', entries: [uploadedEntry],
  });
  assert.equal(state.codex.hasOriginal, false);
  assert.equal(entryImageCanUseOriginal(uploadedEntry, uploadedImage), false, '线上缺省不开放原图');
  document.body.classList.add('local-edition');
  try {
    assert.equal(entryImageCanUseOriginal(uploadedEntry, uploadedImage), true, '本地正常上传可查看原文件');
    assert.equal(entryImageCanUseOriginal(uploadedEntry, normalizedFallback), false);
    assert.equal(entryImageCanUseOriginal({ _srcCodexId: 'uploaded' }, uploadedImage), true, '收藏/搜索仍按真实来源查看原图');
    for (const sourceId of ['without-original', 'external-upload', 'external-assets', 'missing']) {
      assert.equal(entryImageCanUseOriginal({ _srcCodexId: sourceId }, uploadedImage), false, sourceId);
    }
    assert.equal(lightboxOriginalAction(entryImageCanUseOriginal(uploadedEntry, uploadedImage)).disabled, false);
    assert.equal(lightboxOriginalCopy('ready', false).tip, '原图可查看或保存');
    assert.equal(lightboxOriginalCopy('ready', true, 'NoobXL V').tip, '原图可查看或保存', '本地文件不凭整册标记承诺生成参数');
    assert.equal(lightboxOriginalCopy('loading', true).tip, '原图加载中');
    assert.doesNotMatch(renderCodexChips({ hasOriginal: false }), /无原图|no-orig/);
    assert.doesNotMatch(renderCodexChips({ hasOriginal: true }), /含原图|has-orig/);
    assert.doesNotMatch(renderCodexSub({ author: 'a', version: '2026.8.26', newFilterLabel: '8.26更新', dataUrl: 'https://x/a.json' }),
      /ci-upd|外部源/, '本地离线版不显示线上更新与来源');
  } finally {
    document.body.classList.remove('local-edition');
  }
  assert.equal(entryImageCanUseOriginal(uploadedEntry, uploadedImage), false, '恢复线上模式仍严格限制');
  assert.match(renderCodexChips({ hasOriginal: false }), /无原图/);
}

// 原生分享只在触屏设备启用；桌面即使暴露 navigator.share 也维持复制路径。
{
  const share = async () => {};
  assert.equal(canUseNativeShare({ maxTouchPoints: 0, share }, () => ({ matches: false })), false);
  assert.equal(canUseNativeShare({ maxTouchPoints: 1, share }, () => ({ matches: false })), false);
  assert.equal(canUseNativeShare({ maxTouchPoints: 0, share }, () => ({ matches: true })), true);
  assert.equal(canUseNativeShare({ maxTouchPoints: 1, share }, null), true);
  assert.equal(canUseNativeShare({ maxTouchPoints: 1 }, () => ({ matches: true })), false);
}

// 锁滚同时覆盖根元素和 body，并可幂等解锁。
{
  setLightboxScrollLocked(true);
  assert.equal(document.documentElement.classList.contains('lightbox-open'), true);
  assert.equal(document.body.classList.contains('lightbox-open'), true);
  setLightboxScrollLocked(false);
  assert.equal(document.documentElement.classList.contains('lightbox-open'), false);
  assert.equal(document.body.classList.contains('lightbox-open'), false);
}

// 访问树与隐藏数共享 memo；同长度编辑只要 entries 换引用就必须失效。
{
  const entries = [
    { id: 'safe', path: ['A'], rating: 'safe' },
    { id: 'adult', path: ['NSFW'], rating: 'r18' },
    { id: 'gore', path: ['R18G'], rating: 'r18g' },
  ];
  state.codex = { id: 'memo', entryCount: 3, entries, emptyCategories: [] };
  state.codexes = [{ id: 'safe' }, { id: 'adult', nsfw: true }, { id: 'adult-2', nsfw: true }];
  state.allowNsfw = false;
  state.allowR18g = false;
  assert.equal(lockedCodexCount(), 2);
  const tree = visibleTree();
  assert.equal(visibleTree(), tree, '相同 entries 引用和访问开关应复用树对象');
  assert.equal(accessHiddenCount(), 2);
  assert.equal(visibleEntryCount(), 1);

  state.codex.entries = [
    { id: 'mixed-safe', path: ['Mixed', 'Safe'], rating: 'safe' },
    { id: 'mixed-adult', path: ['Mixed', 'Adult'], rating: 'r18' },
  ];
  invalidateAccessViewMemo();
  const mixedTree = visibleTree();
  assert.equal(mixedTree[0].locked, false, '含安全条目的混合父目录不能被 NSFW 子目录连坐锁定');
  assert.equal(mixedTree[0].children.find(node => node.name === 'Safe').locked, false);
  assert.equal(mixedTree[0].children.find(node => node.name === 'Adult').locked, true);

  state.codex.entries = entries.map(entry => entry.id === 'safe' ? { ...entry, path: ['Edited'] } : { ...entry });
  const editedTree = visibleTree();
  assert.notEqual(editedTree, tree, '同长度的新 entries 数组必须让 memo 失效');
  assert.equal(editedTree[0].name, 'Edited');

  state.allowR18g = true;
  const r18gTree = visibleTree();
  assert.notEqual(r18gTree, editedTree, '访问开关变化必须让 memo 失效');
  assert.ok(r18gTree.some(node => node.name === 'R18G'));
  state.allowNsfw = true;
  assert.equal(accessHiddenCount(), 0);
  assert.equal(lockedCodexCount(), 0);

  // 编辑器仅改 rating 时会原地合并词条；显式失效入口覆盖这种引用不变的写路径。
  state.allowNsfw = false;
  assert.equal(accessHiddenCount(), 2);
  state.codex.entries[0].rating = 'r18';
  invalidateAccessViewMemo();
  assert.equal(accessHiddenCount(), 3);
}

// 反馈上下文只能在显式确认存在原图时打包 originalUrl，不能把缩略 fallback 误报成原图。
{
  state.favoritesView = false;
  state.siteSearchView = false;
  state.codex = {
    id: 'report',
    title: 'Report',
    hasOriginal: true,
    assetPathMode: 'relative',
    assetBaseUrl: '/assets',
  };
  const entry = {
    id: 'thumb-only',
    title: 'Thumb only',
    image: 'thumb.jpg',
    images: [{ path: 'thumb.jpg', original: 'thumb.jpg', _hasOriginal: false }],
  };
  assert.equal(buildFeedbackContext({ entry }).entry.originalUrl, '');
  entry.images[0] = { ...entry.images[0], _hasOriginal: true };
  assert.match(buildFeedbackContext({ entry }).entry.originalUrl, /thumb\.jpg/);
  state.codex.hasOriginal = false;
  assert.equal(
    buildFeedbackContext({ entry }).entry.originalUrl,
    '',
    '无原图法典不能在反馈上下文中泄露遗留 original 字段',
  );
}

// 快速密度循环不改变默认值；分类 rail 只为被裁切的 active 胶囊计算横向位移。
{
  assert.equal(railRevealDelta({ left: 0, right: 100 }, { left: 12, right: 88 }), 0);
  assert.equal(railRevealDelta({ left: 0, right: 100 }, { left: -14, right: 42 }), -14);
  assert.equal(railRevealDelta({ left: 0, right: 100 }, { left: 72, right: 118 }), 18);
}

// 更新批次由索引声明、词条登记，日期倒序；latest 兼容旧 isNew，多个按钮共享一个互斥状态。
{
  const meta = {
    id: 'updates', version: '2026.8.14', newFilterLabel: '本次8.14更新',
    updateFilters: [
      { id: '2026.7.15', label: '7.15更新' },
      { id: '2026.8.14', label: '8.14更新', latest: true },
    ],
  };
  const codex = {
    id: 'updates',
    entries: [
      { id: 'old', updateBatches: ['2026.7.15'] },
      { id: 'new', updateBatches: ['2026.8.14'], isNew: true },
    ],
  };
  state.codexes = [meta];
  const filters = codexUpdateFilters(codex);
  assert.deepEqual(filters.map(({ id, label, latest, count }) => ({ id, label, latest, count })), [
    { id: '2026.8.14', label: '8.14更新', latest: true, count: 1 },
    { id: '2026.7.15', label: '7.15更新', latest: false, count: 1 },
  ]);
  assert.equal(resolveUpdateFilter(codex, 'latest'), '2026.8.14');
  assert.equal(resolveUpdateFilter(codex, 'missing'), '');
  assert.equal(entryMatchesUpdateFilter(codex.entries[0], filters[1]), true);
  assert.equal(entryMatchesUpdateFilter(codex.entries[0], filters[0]), false);
  assert.ok(filters[0].time > filters[1].time);
  assert.deepEqual(updateFilterDefinitions({ version: '2026.8.14', newFilterLabel: '本次8.14更新' })
    .map(({ id, label, latest }) => ({ id, label, latest })), [
    { id: '2026.8.14', label: '8.14更新', latest: true },
  ]);
}

// 法典书卡状态签：原图能力必显，NSFW 第二；外部源与更新日期写进副标题；旧 R18 文案不得回流。
{
  assert.equal(isN5LaunchCodex({ id: 'artist_nai5_personal' }), true);
  assert.equal(isN5LaunchCodex({ id: 'nai5_community_pack' }), true);
  assert.equal(isN5LaunchCodex({ id: 'artist_nai45_personal' }), false);

  const full = renderCodexChips({
    hasOriginal: true,
    nsfw: true,
    dataUrl: 'https://example.com/codex.json',
    version: '2026.8.26',
    newFilterLabel: '本次8.26更新',
  });
  const originalAt = full.indexOf('含原图');
  const nsfwAt = full.indexOf('NSFW');
  assert.ok(originalAt >= 0 && originalAt < nsfwAt, '含原图必须是第一枚状态签');
  assert.doesNotMatch(full, /外部源|更新/, '外部源与更新日期在副标题里，不再做签（窄书卡上会被裁成半个字）');
  assert.match(full, /orig has-orig/);
  assert.doesNotMatch(full, />R18</);

  const fullSub = renderCodexSub({
    author: '梦神', dataUrl: 'https://example.com/codex.json', version: '2026.8.26', newFilterLabel: '本次8.26更新',
  });
  assert.match(fullSub, /<span class="ci-by">梦神<\/span><span class="ci-when"> · <em class="ci-upd">[^<]*8\.26更新<\/em> · 外部源<\/span>/,
    '作者单独可截，更新日期代替同日版本号并排在外部源前');
  assert.match(renderCodexSub({ author: '梦神', version: '外部源', dataUrl: 'https://example.com/a.json' }),
    /class="ci-when"> · 外部源<\/span>/, '版本号就是「外部源」时只说一遍');
  assert.match(renderCodexSub({ author: '戒红所', version: '2026.11.30' }), /class="ci-when"> · 2026\.11\.30<\/span>/);
  assert.doesNotMatch(renderCodexSub({ author: '戒红所', version: '2026.11.30' }), /ci-upd/);
  assert.match(renderCodexSub({ author: '<b>' }), /&lt;b&gt;/);

  const withoutOriginal = renderCodexChips({ hasOriginal: false, version: '2026.8.26' });
  assert.match(withoutOriginal, /orig no-orig[^>]*>无原图</);
  assert.doesNotMatch(withoutOriginal, /NSFW/);

  const modelCodex = normalizeCodex({ id: 'kisegaeningyou', entries: [] }, {
    id: 'kisegaeningyou', type: 'composition', hasOriginal: true, exampleModel: ' NoobXL V ',
  });
  assert.equal(modelCodex.exampleModel, 'NoobXL V');
  assert.equal(modelCodex.type, 'composition');
  assert.equal(modelCodex.hasOriginal, true, '模型例图标记不撤销原图能力');
  const modelChips = renderCodexChips(modelCodex);
  assert.match(modelChips, /model-example[^>]*>NoobXL V模型例图</);
  assert.doesNotMatch(modelChips, /含原图|无原图/);
  assert.match(renderCodexChips({ exampleModel: '<img onerror=alert(1)>' }), /&lt;img/);
  assert.doesNotMatch(renderCodexChips({ exampleModel: '<img onerror=alert(1)>' }), /<img/);

  const chipStyles = await readFile(new URL('../site/assets/styles.css', import.meta.url), 'utf8');
  // 2026-08-27 起状态签中性化：四档靠形态区分，红/绿/琥珀写死色值不允许回潮。
  assert.match(chipStyles, /\.ci-chip\{[^}]*border:1px solid var\(--line\);background:transparent;color:var\(--muted\)/);
  assert.match(chipStyles, /\.ci-chip\.nsfw,\.ci-chip\.lock\{border-color:var\(--text\);color:var\(--text\)\}/);
  assert.doesNotMatch(chipStyles, /\.ci-chip\.(?:orig\.has-orig|nsfw)\{color:#/, '状态签不得再写死配色');
  // ⚠ 含原图必须实底、无原图必须描边——两枚同色是 2026-08-27 修过一次的回归。
  assert.match(chipStyles, /\.ci-chip\.has-orig\{border-color:transparent;background:rgba\(29,29,31,\.07\);color:var\(--text\)\}/);
  assert.match(chipStyles, /body\.dark \.ci-chip\.has-orig\{background:rgba\(255,255,255,\.1\)\}/);
  assert.match(chipStyles, /\.ci-upd\{[^}]*color:var\(--accent\)\}/, '更新日期在副标题里走强调色，别和作者名一样沉底');
  assert.match(chipStyles, /\.ci-sub-split \.ci-when\{flex:none/, '副标题只截作者名，日期段不截');
  assert.match(chipStyles, /\.data-pill\.has-orig\{color:var\(--text\);background:rgba\(29,29,31,\.07\)/, '横幅原图签要跟书卡同一套');
  assert.doesNotMatch(chipStyles, /\.data-pill\.has-orig\{color:#356b64/, '横幅原图签不得回到绿底');
  assert.doesNotMatch(chipStyles, /\.ci-chip\.orig\{display:none\}/, '窄屏也必须保留原图状态签');

  // V5 书卡靠纯黑药丸标识，不再用底色渐变；已截止（2026-09-17）的限时上线宣传版面已退役。
  assert.match(chipStyles, /\.ci-n5-chip\{[^}]*background:#1d1d1f;color:#fff/);
  assert.doesNotMatch(chipStyles, /\.codex-item\.n5-highlight/, 'V5 书卡不再用底色渐变突出');
  assert.doesNotMatch(chipStyles, /\.n5-launch-panel|\.n5-launch-notice/, '已过期的 V5 上线活动版面已从首屏样式退役');
  const menuRule = chipStyles.slice(chipStyles.indexOf('.codex-menu{'), chipStyles.indexOf('}', chipStyles.indexOf('.codex-menu{')));
  // 2026-11-21 材质规范：选择器面板和顶栏、菜单同一种磨砂（V5 上线时的实心面板是那一次的选择）
  assert.match(menuRule, /background:var\(--mat-frost-bg\)/, '选择器面板用统一的磨砂材质');
  assert.match(menuRule, /backdrop-filter:var\(--mat-frost-filter\)/, '选择器面板用统一的磨砂模糊');

  const codexUiSource = await readFile(new URL('../site/assets/app/codex-ui.js', import.meta.url), 'utf8');
  assert.match(codexUiSource, /class="ci-n5-chip">V5</);
  assert.doesNotMatch(codexUiSource, /\.n5-launch-panel|\.n5-launch-notice/, '已过期的 V5 上线活动 DOM 构建已退役');
  assert.doesNotMatch(codexUiSource, /NOVELAI 5/, '对外文案统一叫 V5');

  const settingsSource = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.match(settingsSource, /显示 NSFW 内容/);
  assert.doesNotMatch(settingsSource, /允许 NSFW 法典展示/);
}

// 编辑器把当前书计数同步回选择器索引；零值也不能被旧计数吞掉。
{
  state.codexes = [{ id: 'counts', entryCount: 9, imagedCount: 8 }];
  assert.equal(syncCodexPickerCounts({ id: 'counts', entryCount: 0, imagedCount: 0 }), true);
  assert.deepEqual(state.codexes[0], { id: 'counts', entryCount: 0, imagedCount: 0 });
  assert.equal(syncCodexPickerCounts({ id: 'missing', entryCount: 1, imagedCount: 1 }), false);
}

/* 地址栏写的是短链：目录发短码、词条发 /share/。旧的 codex= / path= 链接只读不写。
   衡量标准就是"用户直接复制地址栏"那条串——中文逐字 percent-encode 会撑到两百字符。 */
{
  const originalSearch = location.search;
  const originalPathname = location.pathname;
  const originalBaseURI = document.baseURI;

  const url = atlasUrlForRoute({ codex: 'book', path: ['r18g/重口', '二级'] });
  const generated = new URL(url, location.href);
  assert.deepEqual(generated.searchParams.getAll('path'), [], '不再往 URL 里塞中文目录名');
  assert.equal(generated.searchParams.get('c'), 'book');
  assert.match(generated.searchParams.get('p'), /^[0-9a-z]+$/, '短码只用 ASCII');
  assert.ok(generated.href.length < 60, `短链不该超过 60 字符，实际 ${generated.href.length}`);
  location.search = generated.search;
  assert.equal(readUrlState().codex, 'book');
  assert.equal(readUrlState().pathCode, generated.searchParams.get('p'));

  // 词条深链走 /share/<法典>/<词条>：这条路由带 OG 卡
  const entryUrl = atlasUrlForRoute({ codex: 'book', entry: 'book-0001', path: ['分类'] });
  assert.equal(entryUrl, '/share/book/book-0001');
  location.pathname = '/share/book/book-0001';
  location.search = '';
  assert.equal(readUrlState().codex, 'book');
  assert.equal(readUrlState().entry, 'book-0001');
  location.pathname = originalPathname;

  // 静态子路径没有 /share Function；必须退回可刷新、可直接分享的查询参数路由。
  document.baseURI = 'http://localhost/NovelAI-Tag/';
  const subpathEntryUrl = atlasUrlForRoute({ codex: 'book', entry: 'book-0001', path: ['分类'] });
  const subpathEntry = new URL(subpathEntryUrl, location.href);
  assert.equal(subpathEntry.pathname, '/NovelAI-Tag/');
  assert.equal(subpathEntry.searchParams.get('c'), 'book');
  assert.equal(subpathEntry.searchParams.get('entry'), 'book-0001');
  assert.match(subpathEntry.searchParams.get('p'), /^[0-9a-z]+$/);
  location.pathname = subpathEntry.pathname;
  location.search = subpathEntry.search;
  assert.equal(readUrlState().codex, 'book');
  assert.equal(readUrlState().entry, 'book-0001');
  document.baseURI = originalBaseURI;
  location.pathname = originalPathname;

  // 收藏 / 全站搜索是私人视图，换成 /share/ 会把上下文丢给收链接的人
  const favUrl = atlasUrlForRoute({ codex: 'book', favorites: true, entry: 'book-0001' });
  assert.equal(new URL(favUrl, location.href).pathname, '/');
  assert.equal(new URL(favUrl, location.href).searchParams.get('entry'), 'book-0001');

  const searchUrl = atlasUrlForRoute({ codex: 'book', siteSearch: true, q: 'x', path: ['一级/分类'] });
  assert.deepEqual(new URL(searchUrl, location.href).searchParams.getAll('path'), []);
  assert.ok(new URL(searchUrl, location.href).searchParams.get('p'));

  // q、重复 f 与目录短码可以在当前法典或全站范围内同时表达；过滤器为空时仍是显式错误态。
  const codexSearchUrl = new URL(atlasUrlForRoute({
    codex: 'book',
    scope: 'codex',
    q: '猫',
    searchFilters: ['title:猫', '-default:男性'],
    path: ['角色', '女性'],
  }), location.href);
  assert.equal(codexSearchUrl.searchParams.get('q'), '猫');
  assert.deepEqual(codexSearchUrl.searchParams.getAll('f'), ['title:猫', '-default:男性']);
  assert.equal(codexSearchUrl.searchParams.get('scope'), 'codex');
  assert.ok(codexSearchUrl.searchParams.get('p'), '当前法典搜索也保留目录交集');

  const filterOnlyUrl = new URL(atlasUrlForRoute({
    codex: 'book',
    siteSearch: true,
    searchFilters: ['has:image', 'fav:true'],
    path: ['角色'],
  }), location.href);
  assert.equal(filterOnlyUrl.searchParams.has('q'), false);
  assert.deepEqual(filterOnlyUrl.searchParams.getAll('f'), ['has:image', 'fav:true']);
  assert.equal(filterOnlyUrl.searchParams.get('scope'), 'site');
  assert.ok(filterOnlyUrl.searchParams.get('p'), 'filter-only 全站搜索也保留目录交集');
  assert.equal(hasActiveSearchRoute({ q: '', searchFilters: ['has:image'] }), true);
  assert.equal(hasActiveSearchRoute({ q: '', searchFilters: [''] }), true, 'f= 是待修正的搜索错误态');
  assert.equal(hasActiveSearchRoute({ q: '', searchFilters: [] }), false);

  const preSearchEntry = { id: 'before-search', sessionId: null, route: { q: '', searchFilters: [] }, layers: [] };
  const nextSearchRoute = { q: '猫', searchFilters: [] };
  assert.equal(resolveAtlasHistoryMode('replace', nextSearchRoute, {
    transition: 'search', sessionId: 'search-cold-build', currentEntry: preSearchEntry,
  }), 'push', '异步首次全站搜索即使只剩 replace 请求，也必须保留搜索前父记录');
  assert.equal(resolveAtlasHistoryMode('replace', nextSearchRoute, {
    transition: 'search', sessionId: 'search-cold-build', currentEntry: { ...preSearchEntry, layers: [{ id: 'mobile-search' }] },
  }), 'replace', '移动 layered search 自己建双层，路由不得额外 push');
  assert.equal(resolveAtlasHistoryMode('replace', nextSearchRoute, {
    transition: 'search', sessionId: 'search-cold-build', currentEntry: { ...preSearchEntry, route: nextSearchRoute },
  }), 'replace', '已经进入搜索后继续输入只 replace');

  location.search = '?c=book&q=artist%3Afoo&f=fav%3Afalse&f=&fav=1';
  const repeatedFilters = readUrlState();
  assert.equal(repeatedFilters.q, 'artist:foo', '未知 q 前缀必须留给普通文本搜索');
  assert.deepEqual(repeatedFilters.searchFilters, ['fav:false', ''], '重复 f 连同非法空值原样读取');
  assert.equal(repeatedFilters.favorites, true, 'fav=1 与 f=fav:false 各自表达视图和筛选');

  const updateUrl = atlasUrlForRoute({ codex: 'book', updateFilter: '2026.7.15' });
  assert.equal(new URL(updateUrl, location.href).searchParams.get('update'), '2026.7.15');
  location.search = '?new=1';
  assert.equal(readUrlState().updateFilter, 'latest');

  // 老链接三种形态继续能开
  location.search = '?path=parent%2Fchild';
  assert.deepEqual(readUrlState().path, ['parent', 'child'], '旧 slash 形态');
  location.search = '?path=r18g%2F%E9%87%8D%E5%8F%A3&path=';
  assert.deepEqual(readUrlState().path, ['r18g/重口'], '旧分段形态的空值标记');
  location.search = '?codex=book&entry=book-0001';
  assert.equal(readUrlState().codex, 'book', '旧 codex= 参数');
  assert.equal(readUrlState().entry, 'book-0001');

  location.search = originalSearch;
}

// 灯箱切词条、关闭以及 history restore 期间都要刷新标题；不能沿用 Function 注入的首条标题。
{
  const previous = {
    codex: state.codex,
    browseCodex: state.browseCodex,
    lightbox: state.lightbox,
    favoritesView: state.favoritesView,
    siteSearchView: state.siteSearchView,
    suppressUrlSync: state.suppressUrlSync,
    title: document.title,
    bodyDataset: document.body.dataset,
  };
  const first = { id: 'book-0001', title: '第一条' };
  const second = { id: 'book-0002', title: '第二条' };
  state.codex = { id: 'book', title: '测试法典', entries: [first, second] };
  state.lightbox = { entry: first, images: [], index: 0 };
  state.favoritesView = false;
  state.siteSearchView = false;
  state.suppressUrlSync = true;
  document.title = '服务端注入的旧标题';
  document.body.dataset = { localTitle: '法典图鉴本地版 v1.5.0' };

  syncUrlState({ entry: first.id, historyMode: 'none', saveBrowse: false });
  assert.equal(document.title, '第一条 · 测试法典 | 法典图鉴');
  syncUrlState({ entry: second.id, historyMode: 'none', saveBrowse: false });
  assert.equal(document.title, '第二条 · 测试法典 | 法典图鉴');
  syncUrlState({ entry: '', historyMode: 'none', saveBrowse: false });
  assert.equal(document.title, '法典图鉴 · NovelAI 提示词');

  // 收藏/全站搜索是合成法典，详情标题必须沿用词条的真实来源书名。
  const virtualEntry = {
    id: 'community_ai_misc-0001',
    title: '来源词条',
    _srcCodexId: 'community_ai_misc',
    _srcCodexTitle: '社区 AI 杂图',
  };
  const virtualCodex = { id: 'favorites', title: '全部收藏', entries: [virtualEntry] };
  assert.equal(
    documentTitleForRoute({ codex: 'nai45_community_pack', favorites: true, entry: virtualEntry.id }, virtualCodex),
    '来源词条 · 社区 AI 杂图 | 法典图鉴',
  );

  // 本地发行版由构建器注入完整版本标题；初始加载、灯箱切换与关闭都必须保留它。
  document.body.classList.add('local-edition');
  for (const entry of [first.id, second.id, '']) {
    syncUrlState({ entry, historyMode: 'none', saveBrowse: false });
    assert.equal(document.title, '法典图鉴本地版 v1.5.0');
  }
  document.body.dataset.localTitle = '法典图鉴本地版 v9.8.7';
  assert.equal(documentTitleForRoute({}), '法典图鉴本地版 v9.8.7', '路由标题不得硬编码发行版本');
  delete document.body.dataset.localTitle;
  assert.equal(documentTitleForRoute({}), '法典图鉴 · NovelAI 提示词', '缺少构建标题时不得写入空标题');
  document.body.classList.remove('local-edition');
  document.body.dataset = previous.bodyDataset;

  Object.assign(state, {
    codex: previous.codex,
    browseCodex: previous.browseCodex,
    lightbox: previous.lightbox,
    favoritesView: previous.favoritesView,
    siteSearchView: previous.siteSearchView,
    suppressUrlSync: previous.suppressUrlSync,
  });
  document.title = previous.title;
}

// 显式分享按钮与地址栏共用同一生成器：根部署发 /share，子路径部署发查询参数链接。
{
  const previousCodexes = state.codexes;
  const previousCodex = state.codex;
  const previousBrowseCodex = state.browseCodex;
  const previousFavoritesView = state.favoritesView;
  const previousSiteSearchView = state.siteSearchView;
  const originalBaseURI = document.baseURI;
  state.codexes = [{ id: 'book', aliases: [] }];
  state.codex = { id: 'book', entries: [] };
  state.browseCodex = state.codex;
  state.favoritesView = false;
  state.siteSearchView = false;

  document.baseURI = 'http://localhost/';
  assert.equal(shareUrlForEntry({ id: 'book-0001' }), 'http://localhost/share/book/book-0001');
  document.baseURI = 'http://localhost/NovelAI-Tag/';
  const subpathShare = new URL(shareUrlForEntry({ id: 'book-0001' }));
  assert.equal(subpathShare.pathname, '/NovelAI-Tag/');
  assert.equal(subpathShare.searchParams.get('c'), 'book');
  assert.equal(subpathShare.searchParams.get('entry'), 'book-0001');

  // 合并册规范化书级 alias，但真实来源词条 ID（旧前缀）不能被改写。
  state.codexes = [{ id: 'nai45_community_pack', aliases: ['community_ai_misc'] }];
  state.codex = { id: 'nai45_community_pack', entries: [] };
  state.browseCodex = state.codex;
  document.baseURI = 'http://localhost/';
  assert.equal(
    shareUrlForEntry({ _srcCodexId: 'community_ai_misc', id: 'community_ai_misc-0001' }),
    'http://localhost/share/nai45_community_pack/community_ai_misc-0001',
  );

  state.codexes = previousCodexes;
  state.codex = previousCodex;
  state.browseCodex = previousBrowseCodex;
  state.favoritesView = previousFavoritesView;
  state.siteSearchView = previousSiteSearchView;
  document.baseURI = originalBaseURI;
}

// 外链仅允许绝对 HTTP(S)，反馈超时在旧浏览器没有 timeout() 时自然降级。
{
  assert.equal(safeHttpUrl(' https://example.test/a '), 'https://example.test/a');
  assert.equal(safeHttpUrl('http://example.test'), 'http://example.test');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('/relative'), '');
  assert.deepEqual(feedbackTimeoutSignal(321, { timeout: value => ({ value }) }), { value: 321 });
  assert.equal(feedbackTimeoutSignal(321, {}), undefined);
}

// 公告的瞬时失败不能冻结为空结果；下一次打开会重新发起请求。
{
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  let calls = 0;
  console.warn = () => {};
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary offline');
    return {
      ok: true,
      status: 200,
      json: async () => [{ id: 'retry-ok', title: '恢复', body: '公告已恢复', date: '2026-07-27' }],
    };
  };
  try {
    assert.deepEqual(await loadAnnouncements(), []);
    assert.equal((await loadAnnouncements())[0].id, 'retry-ok');
    assert.equal(calls, 2);
    assert.equal((await loadAnnouncements())[0].id, 'retry-ok');
    assert.equal(calls, 2, '成功结果仍应缓存');
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
}

// 反馈弹层 Escape 必须在本层截断，防止同一击继续冒泡关闭灯箱。
{
  const handlers = new Map();
  const mask = {
    id: '',
    hidden: false,
    offsetWidth: 1,
    classList: fakeClassList(['show']),
    addEventListener(type, handler) { handlers.set(type, handler); },
    querySelectorAll: () => [],
  };
  dom.clear();
  dom.set('#feedbackPanel', mask);
  setupReport();
  let prevented = false;
  let stopped = false;
  handlers.get('keydown')({
    key: 'Escape',
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(mask.hidden, true);
}

// 私有 DOM 流程的关键接线以静态契约锁住，避免后续重构悄悄退回旧路径。
{
  const paths = [
    '../site/assets/app/data.js',
    '../site/assets/app/masonry.js',
    '../site/assets/app/lightbox.js',
    '../site/assets/app/codex-ui.js',
    '../site/assets/app/modal.js',
    '../site/assets/app/ui.js',
    '../site/assets/app/search-ui.js',
    '../site/assets/app/history.js',
    '../site/assets/app/onboarding.js',
    '../site/assets/app/announcements.js',
    '../site/assets/app/report.js',
    '../site/assets/app/edit.js',
    '../site/assets/app.js',
    '../site/index.html',
    '../site/assets/styles.css',
    '../site/assets/edit.css',
    '../site/assets/tokens.css',
    './build_local_edition.py',
  ];
  const [
    dataSource,
    masonrySource,
    lightboxSource,
    codexUiSource,
    modalSource,
    uiSource,
    searchUiSource,
    historySource,
    onboardingSource,
    announcementsSource,
    reportSource,
    editSource,
    appSource,
    indexSource,
    stylesSource,
    editCssSource,
    tokensSource,
    localEditionBuilderSource,
  ] = await Promise.all(paths.map(path => readFile(new URL(path, import.meta.url), 'utf8')));

  assert.doesNotMatch(dataSource, /export async function load(?:CodexIndex|Media|About)\b/);
  assert.match(masonrySource, /import \{ updateReadingSpy \} from '\.\/codex-ui\.js';/);
  assert.match(lightboxSource, /const reuseThumbs = lbThumbEntry === e[\s\S]*if \(!reuseThumbs\) \{\s*thumbs\.innerHTML = '';/);
  assert.match(lightboxSource, /&& lbThumbState === lb/);
  assert.match(lightboxSource, /const safeCreditUrl = safeHttpUrl\(creditUrl\)/);
  assert.match(lightboxSource, /historyMode: 'replace', transition: 'detail'/);
  assert.match(lightboxSource, /error\?\.name === 'AbortError'/);
  assert.match(indexSource, /id="favoriteLightbox"[^>]*aria-pressed="false"/);
  assert.match(indexSource, /id="lightboxOriginalStatus"[^>]*aria-live="polite"/);
  assert.match(indexSource, /id="sdPositivePreview"[^>]*aria-pressed="false"[^>]*hidden/);
  assert.match(indexSource, /id="sdNegativePreview"[^>]*aria-pressed="false"[^>]*hidden/);
  assert.match(lightboxSource, /renderPromptBlock\(pre, naiToSd\(source\)\)/);
  assert.match(appSource, /state\.allowNsfw = readPreference\(NSFW_STORAGE_KEY\) === '1';[\s\S]*if \(state\.allowNsfw\) writePreference\(ADULT_CONFIRMATION_STORAGE_KEY, '1'/);
  assert.match(uiSource, /key: ADULT_CONFIRMATION_STORAGE_KEY, value: '1'/);
  assert.match(indexSource, /class="search-match-chip" hidden/);
  assert.match(masonrySource, /hiddenSearchMatch\(e, highlightTerms\)/);
  assert.match(indexSource, /class="zoom-btn(?: [^"]+)?"[^>]*type="button"[^>]*aria-label="放大查看"/);
  const lightboxRootLock = stylesSource.match(/html\.lightbox-open\s*\{([^}]+)\}/)?.[1] || '';
  const lightboxBodyLock = stylesSource.match(/body\.lightbox-open\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(lightboxRootLock, /overflow\s*:\s*hidden\s*(?:;|$)/, '灯箱由文档根锁定背景滚动');
  assert.match(lightboxBodyLock, /overflow\s*:\s*clip\s*(?:;|$)/, 'body 不得成为新的滚动容器，否则 sticky 顶栏和目录在深处打开灯箱时离屏');
  for (const rule of [lightboxRootLock, lightboxBodyLock]) {
    assert.match(rule, /overscroll-behavior\s*:\s*none\s*(?:;|$)/, '灯箱背景不传播滚动');
  }
  assert.match(stylesSource, /@media \(hover:none\), \(pointer:coarse\)\{[\s\S]*\.zoom-btn\{[\s\S]*width:44px;height:44px/);
  assert.match(codexUiSource, /function positionOpenBannerPop\(\) \{\s*if \(!bannerAboutOpen\) return;/);
  assert.match(codexUiSource, /const validLinks = safeExternalLinks\(links\)/);
  assert.match(codexUiSource, /const links = safeExternalLinks\(Array\.isArray\(c\.links\)/);
  assert.match(codexUiSource, /const url = safeHttpUrl\(l\.url\)/);
  assert.match(modalSource, /export function registerMaskHistory\(mask\)/);
  assert.match(uiSource, /querySelectorAll\('\.settings-mask\[id\], \.favorites-backup-mask\[id\]'\)[\s\S]*forEach\(registerMaskHistory\)/);
  assert.match(onboardingSource, /function finishOnboarding\(\) \{\s*try \{\s*localStorage\.setItem/);
  assert.match(onboardingSource, /export function openOnboarding\(\{ trigger = document\.activeElement, historyMode = 'push' \} = \{\}\)/);
  assert.equal((onboardingSource.match(/cls: 'obs-[1-4]'/g) || []).length, 4);
  assert.match(indexSource, /id="onboardingStep"[^>]*>1 \/ 4</);
  assert.equal((indexSource.match(/class="onboarding-dot(?: active)?"/g) || []).length, 4);
  assert.match(indexSource, /id="onboardingBtn"/);
  assert.match(uiSource, /onboardingBtn\.onclick = \(\) => \{[\s\S]*openOnboarding\(\{/);
  assert.match(indexSource, /id="communityHubEntry"/);
  const [updatesSource, relayComposeSource, hubSource, hubStyle] = await Promise.all([
    '../site/assets/app/updates.js', '../site/assets/app/tag-relay-compose.js',
    '../site/assets/app/community-hub.js', '../site/assets/community-hub.css',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.match(indexSource, /id="communityModeRail"[\s\S]*?id="communityHubEntry"[^>]*>社区绘集<\/button>/);
  assert.doesNotMatch(hubSource + hubStyle, /dayCount|view=activity|hub-live-dot/);
  assert.match(appSource, /法典与共创里暂时没有「\$\{query\}」/);
  assert.doesNotMatch(appSource + uiSource + hubSource, /community[-:]browse|查看全部共创/);
  assert.doesNotMatch(announcementsSource + updatesSource, /hasUnreadCommunityActivity|communityUpdateRow|data-community-activity|\/api\/community/);
  assert.doesNotMatch(codexUiSource, /hub-picker|实时投稿|makeSubmitDoor|data-open-submit/);
  assert.match(codexUiSource, /createManagementDoor\?\.\(\)/);
  assert.match(editSource, /function createManagementDoor\(\) \{\s*if \(!enabled\) return null/);
  assert.doesNotMatch(indexSource + hubStyle, /communityTopSubmit|communityRelaySubmit|hub-activity|hub-picker|hub-submit\b/);
  assert.doesNotMatch(relayComposeSource, /community:compose|communityRelaySubmit|晒出?成品/);
  assert.doesNotMatch(appSource + uiSource, /community-submit-search/);
  assert.doesNotMatch(codexUiSource, /a\.href = '\/strings\.html';/);
  assert.doesNotMatch(codexUiSource, /这里是大家的画风串/);
  assert.match(localEditionBuilderSource, /html = _remove_online_elements\(html\)/);
  assert.match(localEditionBuilderSource, /body\.local-edition #onboardingBtn,/);
  // 社区绘集按分区显示，不再提示「另有 N 条受限内容」
  assert.match(codexUiSource, /const hiddenCount = \(!state\.siteSearchView && !state\.favoritesView && state\.codex\?\.id !== 'community'\) \? accessHiddenCount\(\) : 0;/);
  assert.match(codexUiSource, /\$\{hiddenCount\}/);
  assert.match(codexUiSource, /\$\{lockedBooks\}/);
  assert.match(codexUiSource, /查看未解锁范围[\s\S]*access-hint/);
  assert.match(reportSource, /image && entryImageCanUseOriginal\(entry, image\)/);
  assert.match(lightboxSource, /return entryImageCanUseOriginal\(entry, item\);/);
  assert.ok(bundledModules.includes('app/original-capability.js'));
  assert.match(indexSource, /id="searchFilterBtn"[\s\S]*aria-haspopup="dialog"[\s\S]*aria-controls="searchFilterPanel"/);
  assert.match(indexSource, /id="searchFilterPanel"[^>]*role="dialog"[^>]*aria-modal="false"[^>]*hidden/);
  assert.match(indexSource, /id="searchSyntaxHint"[\s\S]*path:[\s\S]*has:image[\s\S]*fav:true/);
  const scopeButtonHandler = uiSource.match(/searchScopeBtn\.onclick = \(\) => \{[\s\S]*?\n    \};/)?.[0] || '';
  assert.match(scopeButtonHandler, /void applySearchConditions\(\)/, '范围切换必须复用统一搜索历史入口');
  assert.doesNotMatch(scopeButtonHandler, /uiActions\.applySearch/, '范围切换不得绕过 searchHistory pending 状态');
  assert.match(uiSource, /action\?\.id === 'scope-site'[\s\S]*await applySearchConditions\(\)/, '零结果范围动作也必须复用统一搜索历史入口');
  assert.match(appSource, /syncUrlState\(\{\s*historyMode: historyModeFor\(options\),\s*transition: options\.transition \|\| 'route',\s*sessionId: options\.sessionId,/, '冷全站首次提交必须保留搜索 session');
  assert.match(stylesSource, /\.search-filter-panel\{[\s\S]*position:absolute[\s\S]*overflow:auto/);
  const searchPanelStyle = stylesSource.match(/\.search-filter-panel\{[^}]+\}/)?.[0] || '';
  assert.match(searchPanelStyle, /transform:translateX\(-50%\)/, '筛选横向居中由定位 transform 独占');
  assert.doesNotMatch(searchPanelStyle, /animation:settingsIn/, '筛选动效不得覆盖横向定位');
  assert.match(indexSource, /class="result-bar-head">\s*<span id="resultInfo"><\/span>\s*<button id="searchClearAllBtn"/, '清除全部固定在结果首行，不独占空条件行');
  assert.match(stylesSource, /@media \(max-width:600px\)\{[\s\S]*\.search-filter-panel\{[\s\S]*100dvh/);
  assert.match(uiSource, /searchInput\.addEventListener\('compositionstart'/);
  assert.match(uiSource, /searchInput\.addEventListener\('compositionend'/);
  assert.match(uiSource, /if \(searchComposing \|\| e\.isComposing\)/);
  assert.match(uiSource, /const mobileSearchInertState = new Map\(\)/);
  assert.match(uiSource, /document\.querySelectorAll\('\.topbar > :not\(\.search-wrap\)'\)[\s\S]*node\.inert = true/);
  assert.match(uiSource, /close: \(\) => \{[\s\S]*applySearchMode\(false, \{ restoreButton: mobileQuery\.matches \}\)/);
  assert.match(uiSource, /const searchWasOpen = document\.body\.classList\.contains\('search-mode'\);[\s\S]*if \(searchWasOpen\) closeHistoryLayer\('mobile-search'\)/);
  assert.match(uiSource, /classList\.contains\('search-filters-open'\)[\s\S]*setTopbarHidden\(false\)/);
  assert.match(searchUiSource, /builderInput\?\.addEventListener\('compositionstart'/);
  assert.match(searchUiSource, /event\.keyCode === 229/);
  assert.match(searchUiSource, /function focusFilterAfterRemoval\(index\)/);
  assert.match(searchUiSource, /el\('searchFilterBtn'\)\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(searchUiSource, /pendingFilterFocusIndex = index/);
  assert.match(searchUiSource, /pendingFilterFocusIndex !== null[\s\S]*focusFilterAfterRemoval\(focusIndex\)/);
  const narrowSearchStyles = stylesSource.match(/@media \(max-width:420px\)\{([\s\S]*?)\n\}/)?.[1] || '';
  const narrowSearchInput = narrowSearchStyles.match(/#search\{([^}]+)\}/)?.[1] || '';
  const narrowSearchScope = narrowSearchStyles.match(/\.search-scope\{([^}]+)\}/)?.[1] || '';
  const narrowScopeLeft = Number(narrowSearchScope.match(/\bleft:(\d+)px/)?.[1]);
  const narrowScopeWidth = Number(narrowSearchScope.match(/(?:^|;)width:(\d+)px/)?.[1]);
  const narrowSearchPadding = Number(narrowSearchInput.match(/padding-left:(\d+)px/)?.[1]);
  assert.ok(narrowScopeWidth >= 44, '极窄屏范围按钮必须保留可用点击宽度');
  assert.ok(narrowSearchPadding >= narrowScopeLeft + narrowScopeWidth + 8, '极窄屏输入文字必须与范围按钮保留间距');
  assert.match(narrowSearchInput, /padding-right:92px/, '极窄屏输入文字必须为清空与筛选按钮留位');
  assert.match(stylesSource, /\.search-filter-feedback\{[^}]*color:var\(--danger-text\)/);
  assert.match(tokensSource, /--danger:#d74b66; --danger-text:#c33f59;/);
  assert.match(tokensSource, /body\.dark\{[\s\S]*--danger-text:#ff9e97;/);
  assert.match(stylesSource, /@media \(prefers-reduced-motion: reduce\)\{[\s\S]*\.search-filter-panel/);
  assert.match(indexSource, /id="sidebar"[\s\S]*id="sidebarBackdrop"[\s\S]*id="main"/);
  assert.match(stylesSource, /\.sidebar:not\(\.closed\)\+\.sidebar-backdrop\{[\s\S]*z-index:24[\s\S]*touch-action:none/);
  assert.match(stylesSource, /\.tree\{overscroll-behavior:contain\}/);
  assert.match(uiSource, /sidebarBackdrop\?\.addEventListener\('click', \(\) => closeMobileSidebar\(\)\)/);
  assert.match(uiSource, /const closeMobileSidebar = [\s\S]*?writePreference\('fadian-sidebar', 'closed'\)[\s\S]*?closeHistoryLayer\('mobile-sidebar'\)/);
  assert.match(codexUiSource, /if \(isMobile\) codexUiActions\.closeMobileSidebar\(\{ consumeLayer: routeChanged \}\)/);
  assert.doesNotMatch(indexSource, /densityQuickBtn/);
  const railActiveSource = codexUiSource.match(/export function updateRailActive\([^)]*\) \{[\s\S]*?\n\}/)?.[0] || '';
  assert.match(railActiveSource, /if \(!activeChip \|\| !reveal\) return;/, '补齐搜索来源时不能把用户横滑到一半的分类轨拉回起点');
  assert.match(railActiveSource, /rail\.scrollTo\(\{[\s\S]*left,[\s\S]*top: rail\.scrollTop/);
  assert.doesNotMatch(railActiveSource, /window\.scroll|scrollIntoView/);
  assert.match(indexSource, /id="updateFilterControls"[^>]*hidden/);
  assert.doesNotMatch(indexSource, /onlyImaged/);
  assert.match(codexUiSource, /className = `bar-btn update-filter-btn\$\{filter\.latest \? ' is-latest' : ''\}`/);
  assert.match(codexUiSource, /if \(filter\.latest\) \{[\s\S]*mark\.textContent = 'NEW'/);
  assert.match(uiSource, /closest\?\.\('\[data-update-filter\]'\)/);
  assert.match(appSource, /entryMatchesUpdateFilter\(entry, updateFilter\)/);
  assert.doesNotMatch(`${appSource}\n${codexUiSource}\n${historySource}\n${uiSource}`, /state\.onlyImaged|setOnlyImaged/);
  assert.match(announcementsSource, /function markVisibleAnnouncementsRead\(\) \{[\s\S]*try \{\s*localStorage\.setItem/);
  assert.equal((announcementsSource.match(/loaded = true/g) || []).length, 1);
  assert.equal((reportSource.match(/signal: feedbackTimeoutSignal\(\)/g) || []).length, 2);
  assert.match(reportSource, /const result = await writeClipboardText\(text, \{ canWrite \}\)/);
  assert.match(reportSource, /showClipboardFallback\(text, \{ trigger \}\)/);
  assert.doesNotMatch(reportSource, /document\.execCommand\('copy'\)/);
  assert.equal((editSource.match(/syncCodexPickerCounts\(\);/g) || []).length, 2);
  const toastZ = Number(stylesSource.match(/\.toast\s*\{[^}]*z-index:(\d+)/)?.[1]);
  const editMenuZ = Number(editCssSource.match(/\.edit-menu\s*\{[^}]*z-index:(\d+)/)?.[1]);
  assert.ok(toastZ > editMenuZ, `toast 层级必须高于编辑菜单（${toastZ} <= ${editMenuZ}）`);
}

// 一键复制 = 主正向 + 角色正向；普通模式保留标记，SD 模式去掉标记。
// 卡片预览与一键复制共用同一个文本源。见 tools/migrate_suozhang_char_prompts.py。
{
  const { combinedPrompt, combinedPromptLabel, entryPromptText } = await import('../site/assets/app/copy.js');
  const normal = {
    title: 'a',
    tags: '1girl,indoor,',
    characterPrompts: [{ label: 'char1', prompt: 'girl,blush,' }, { label: 'char2', prompt: 'boy,' }],
  };
  assert.equal(entryPromptText(normal, { sdMode: false }), '1girl,indoor,\n\nchar1:\ngirl,blush,\n\nchar2:\nboy,');
  assert.equal(entryPromptText(normal, { sdMode: true }), '1girl,indoor,\ngirl,blush,\nboy,');
  assert.equal(combinedPromptLabel(normal), '正向+角色词');
  assert.equal(combinedPrompt(normal), '1girl,indoor,\n\nchar1:\ngirl,blush,\n\nchar2:\nboy,');

  // ⚠ 角色级负面（character N uc 拆出来的 11 个框）绝不能混进正面串
  const withCharNegative = {
    title: 'e',
    tags: 'scene,',
    characterPrompts: [{ label: 'char1', prompt: 'girl,', negative: 'calm face,ugly,deformed,' }],
  };
  assert.equal(entryPromptText(withCharNegative, { sdMode: false }), 'scene,\n\nchar1:\ngirl,');
  assert.equal(entryPromptText(withCharNegative, { sdMode: true }), 'scene,\ngirl,');
  for (const sdMode of [false, true]) {
    assert.doesNotMatch(entryPromptText(withCharNegative, { sdMode }), /ugly|deformed/);
  }
  assert.equal(combinedPromptLabel(withCharNegative), '正向+角色词+负面');

  // 只有角色词时仍能复制；普通模式带标记，SD 模式只给正文。
  const charOnly = { title: 'b', tags: '', characterPrompts: [{ label: 'char1', prompt: 'school uniform,' }] };
  assert.equal(entryPromptText(charOnly, { sdMode: false }), 'char1:\nschool uniform,');
  assert.equal(entryPromptText(charOnly, { sdMode: true }), 'school uniform,');
  assert.equal(entryPromptText({ tags: 'scene', characterPrompts: [
    { label: 'char1', prompt: '' }, { prompt: 'portrait' },
  ] }, { sdMode: false }), 'scene\n\nchar2:\nportrait');

  const plain = { title: 'c', tags: '1girl,' };
  assert.equal(entryPromptText(plain), '1girl,');
  assert.equal(entryPromptText(plain, { sdMode: true }), '1girl,');
  const previousSdMode = state.sdMode;
  state.sdMode = false;
  assert.equal(entryPromptText(normal), entryPromptText(normal, { sdMode: false }));
  state.sdMode = true;
  assert.equal(entryPromptText(normal), entryPromptText(normal, { sdMode: true }));
  state.sdMode = previousSdMode;
  assert.equal(combinedPromptLabel(plain), '正向');
  assert.equal(combinedPromptLabel({ ...normal, negative: 'bad anatomy' }), '正向+角色词+负面');
  assert.equal(entryPromptText({ title: 'd', tags: '' }), '');
  assert.equal(entryPromptText({ title: 'd', tags: '', characterPrompts: [{ label: 'char1', prompt: '' }] }), '');

  // 高度预估、卡片渲染、一键复制必须共用同一个文本源，否则预览和剪贴板对不上、布局也会算错。
  const masonrySource = await readFile(new URL('../site/assets/app/masonry.js', import.meta.url), 'utf8');
  assert.match(masonrySource, /estimateTagLines\(entryPromptText\(e\), contentWidth, cfg\)/);
  assert.match(masonrySource, /renderHighlightedText\(node\.querySelector\('\.card-tags'\), entryPromptText\(e\), currentPromptHighlightTerms\(\)\)/);
  const indexSource = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.match(indexSource, /<span class="badge-char" hidden[ >]/);
  assert.match(indexSource, /<span class="badge-char-chip" hidden[ >]/);
  assert.match(masonrySource, /charBadge\.hidden = !\(hasImage && \(charPrompts\.length \|\| hasImageRoles\)\)/);
  assert.match(masonrySource, /hasImageRoles = e\.communityId && e\.images\?\.some\(image => image\.characterPrompts\?\.length\)/);
  assert.match(masonrySource, /charChip\.hidden = hasImage \|\| !charPrompts\.length/);
  const stylesSource = await readFile(new URL('../site/assets/styles.css', import.meta.url), 'utf8');
  for (const selector of ['.badge-char{', '.badge-char-chip{', 'body.dark .badge-char{', 'body.dark .badge-char-chip{']) {
    assert.ok(stylesSource.includes(selector), `styles.css 缺少 ${selector}`);
  }
  // 带动作的 toast 会承载中转站撤销；长标题也不得把胶囊撑出视口或撑成 58px 高的大框。
  assert.match(stylesSource, /\.toast\{[\s\S]*max-width:min\(360px,calc\(100vw - 24px\)\)/);
  assert.match(stylesSource, /\.toast\.has-action\{[\s\S]*min-height:44px[\s\S]*padding:4px 6px 4px 14px/);
  assert.match(stylesSource, /\.toast\.has-action \.toast-message\{[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/);
  // 设置抽屉（右侧磨砂）：外观分区依次排深浅色 / 界面风格 / 字体 / 密度 / 背景动效（默认勾上），浏览分区首位是点击卡片放大（手机隐藏）。
  assert.match(indexSource, /id="settings" class="settings-mask settings-drawer-mask"[\s\S]*?id="darkModeControl"[\s\S]*?id="themeControl"[\s\S]*?id="fontControl"[\s\S]*?id="densityControl"[\s\S]*?id="pageGlowToggle" checked[\s\S]*?class="set-row card-zoom-set-row"[\s\S]*?id="cardZoomToggle"[\s\S]*?id="nsfwToggle"[\s\S]*?id="r18gToggle"/);
  assert.match(stylesSource, /\.settings-drawer\{[\s\S]*?var\(--mat-frost-bg\)[\s\S]*?var\(--mat-frost-filter\)/);
  assert.match(stylesSource, /@media \(max-width:600px\)\{[\s\S]*?\.card-zoom-set-row\{display:none\}/);
  // 「背景动效」关掉时先存偏好再停动态层。
  const uiGlowSource = await readFile(new URL('../site/assets/app/ui.js', import.meta.url), 'utf8');
  assert.match(uiGlowSource, /const applyPageGlow = on => \{\s*if \(!writePreference\(PAGE_GLOW_STORAGE_KEY, on \? '1' : '0'\)\)[\s\S]*?setPageGlowEnabled\(on\);/);
  assert.match(uiGlowSource, /const applySkin = [\s\S]*?syncPageGlow\(\);\s*return t;/);
  assert.ok(bundledModules.includes('app/page-glow.js'));
  // 卡片悬停立体：倾斜只进位置模板末尾的空后备槽（静止卡 transform 不变）；大图飞入先摆正再量；入口与预载齐全。
  assert.match(masonrySource, /node\.style\.transform = 'translate3d\(var\(--card-x\), calc\(var\(--card-y\) \+ var\(--entry-offset, 0px\)\), 0\) var\(--card-tilt,\)'/);
  const lightboxDepthSource = await readFile(new URL('../site/assets/app/lightbox.js', import.meta.url), 'utf8');
  assert.match(lightboxDepthSource, /export function flyIn\(sourceEl\) \{[\s\S]*?flattenCardDepth\(sourceEl\);\s*const from = sourceImageRect\(sourceEl\);/);
  const appDepthSource = await readFile(new URL('../site/assets/app.js', import.meta.url), 'utf8');
  assert.match(appDepthSource, /setupPageGlow\(\{[^}]*\}\);[\s\S]{0,120}setupCardDepth\(\);/);
  assert.ok(bundledModules.includes('app/card-depth.js'));
  assert.match(stylesSource, /\.masonry>\.card\.depth-live:not\(\.card-retiring\)\{\s*--card-tilt:perspective\(900px\) rotateX\(var\(--depth-rx,0deg\)\) rotateY\(var\(--depth-ry,0deg\)\) scale\(var\(--depth-s,1\)\);/);
  assert.ok(stylesSource.indexOf('.masonry.depth-hold>.card:hover{') < stylesSource.indexOf('.masonry>.card.depth-live:not(.card-retiring){'),
    '放手期间的压制规则必须排在 .depth-live 之前，同权重靠源序让活动卡赢');
  assert.match(masonrySource, /function cardOpensImage\(e\) \{\s*return hasEntryImage\(e\) && \(state\.cardZoom \|\| isPackEntry\(e\)\);/);
  assert.match(masonrySource, /node\.onclick = ev => \{[^}]*?if \(cardClickOpensDetail\(/);
  assert.match(masonrySource, /node\.ondblclick = ev => \{[\s\S]{0,220}?cardCanDoubleClickOpen\(node, cur, ev\)[\s\S]{0,160}?openDetail\(\);/);
  assert.match(masonrySource, /export const CARD_DOUBLE_CLICK_MS = 220;/);
  assert.match(masonrySource, /export const CARD_DBLCLICK_HINT_KEY = 'fadian-card-dblclick-hint-v1';/);
  assert.match(stylesSource, /\.card-dblclick-hint\{[\s\S]*?var\(--mat-frost-bg\)/);
  const uiZoomSource = await readFile(new URL('../site/assets/app/ui.js', import.meta.url), 'utf8');
  assert.match(uiZoomSource, /cardZoomToggle\.onchange = e => applyCardZoom\(e\.target\.checked\)/);

  // ---- 界面基件（ui-kit.css）防漂移 ----
  const uiKitSource = await readFile(new URL('../site/assets/ui-kit.css', import.meta.url), 'utf8');
  const stringsSource = await readFile(new URL('../site/strings.html', import.meta.url), 'utf8');
  // 共创投稿已挂在主站；旧页只负责链接兼容，不再承载浏览系统。
  const { sourceIndex } = await import('./site-shell.mjs');
  assert.match(indexSource, /<link rel="stylesheet" href="assets\/dist\/first-screen-[0-9a-f]+\.css">/);
  assert.match(sourceIndex(indexSource), /<link rel="stylesheet" href="assets\/ui-kit\.css">/);
  assert.match(stringsSource, /legacy-route\.js/);
  assert.doesNotMatch(stringsSource, /assets\/community\.js|id="communityGrid"/);
  assert.match(uiKitSource, /\.bar-btn\{[\s\S]*border-radius:999px[\s\S]*font:700 12px/);
  assert.match(uiKitSource, /\.panel-action,\.nsfw-actions button\{[\s\S]*border-radius:999px[\s\S]*font:800 13px/);
  // 底色必须单独给 .panel-action：写进上面那条共用规则会盖掉 .nsfw-primary 的语义红。
  assert.match(uiKitSource, /^\.panel-action\{background:var\(--card\);color:var\(--text\)\}$/m);
  assert.doesNotMatch(
    uiKitSource.match(/\.panel-action,\.nsfw-actions button\{[^}]+\}/)?.[0] || '',
    /background:|(?<!border-)color:/,
    '共用几何规则里不许写底色',
  );
  assert.match(uiKitSource, /\.seg-tabs\{[\s\S]*--seg-count:2;--seg-index:0/);
  // 三处页签共用同一套凹槽与滑块，不再各写一套。
  for (const tabs of ['announcements-tabs', 'feedback-tabs', 'blocking-tabs']) {
    assert.match(indexSource, new RegExp(`class="seg-tabs ${tabs}"`), `${tabs} 必须走 .seg-tabs`);
  }
  assert.doesNotMatch(stylesSource, /\.(announcements|feedback)-tabs::before\{/, '页签滑块只在 ui-kit.css 里定义一次');
  // 改版前遗留的旧品牌绿；accent 派生色只走 --accent-glow 或 color-mix。
  assert.doesNotMatch(stylesSource, /rgba\(21,\s*160,\s*106/, 'styles.css 不得再出现旧品牌绿');
  // 危险红是语义色，只留给 NSFW / R18G / 覆盖收藏这类真危险动作。
  assert.doesNotMatch(indexSource, /id="(feedbackSubmit|onboardingNext)"[^>]*class="nsfw-primary/, '非危险主按钮不得借用 .nsfw-primary');
}

// 中转站侧栏契约：真实文本编辑器取代旧图墙，素材与正文仍同屏。
// 不再约束已退役的图块 DOM / Inspector；来源身份、编辑撤销、输出去重和草稿保护仍需覆盖。
{
  const [relaySource, composeSource, editorSource, railSource, actionSource, copyFxSource, relayCss, stylesSource, indexSource] = await Promise.all([
    '../site/assets/app/tag-relay.js', '../site/assets/app/tag-relay-compose.js',
    '../site/assets/app/tag-relay-editor.js', '../site/assets/app/tag-relay-rail.js',
    '../site/assets/app/tag-relay-action.js', '../site/assets/app/copy-fx.js',
    '../site/assets/tag-relay.css', '../site/assets/styles.css', '../site/index.html',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.doesNotMatch(composeSource + editorSource, /window\.(?:prompt|confirm)\s*\(/);
  assert.doesNotMatch(indexSource, /data-rail-tab/);
  // 素材保持有类型的完整快照；只有主操作区可拖，移除按钮不借祖先拖拽。
  const sourcesVue = await readFile(new URL('../submissions-ui/src/relay/Sources.vue', import.meta.url), 'utf8');
  assert.match(sourcesVue, /class="tag-relay-chip-main"[^>]*:draggable="!chip.locked"/);
  assert.doesNotMatch(sourcesVue, /class="tag-relay-chip"[^>]*draggable/);
  assert.match(relaySource, /setData\(RELAY_SOURCE_MIME, JSON\.stringify\(entry\)\)/);
  const addSourceStart = composeSource.indexOf('export async function addSourceToPlan');
  const addSourceEnd = composeSource.indexOf('function livePlan', addSourceStart);
  assert.ok(addSourceStart >= 0 && addSourceEnd > addSourceStart);
  const addSourceBody = composeSource.slice(addSourceStart, addSourceEnd);
  const inserted = [], sourceMessages = [], warmed = [];
  let flushed = 0;
  const entryResult = { name: '测试素材', channel: 'positive' };
  const bridge = {
    ready: Promise.resolve(), editor: { insertSource: (entry, options) => { inserted.push({ entry, options }); return entryResult; } },
    snapshotLocked: entry => Boolean(entry.locked), toast: message => sourceMessages.push(message),
    warmTranslations: id => warmed.push(id), flushCompose: async () => { flushed += 1; },
  };
  runInNewContext(addSourceBody.replace('export async function', 'async function') + '; globalThis.addSource = addSourceToPlan;', bridge);
  assert.equal(await bridge.addSource(null), null);
  assert.equal(await bridge.addSource({ locked: true }), null);
  assert.equal(await bridge.addSource({ channel: 'character-negative' }), null);
  assert.equal(inserted.length, 0, '不可见素材与角色负向不能进入全局编辑区');
  const source = { id: 'entry', codexId: 'book', title: '素材', prompt: 'blue sky', negative: 'lowres' };
  const placement = { negativeOnly: true, at: 7, focus: false };
  assert.equal(await bridge.addSource(source, placement), entryResult);
  assert.equal(inserted[0].entry, source, '不能以 key 回查丢掉收藏/选段快照');
  assert.equal(inserted[0].options, placement, '负向、字符落点与焦点偏好必须传到编辑器');
  assert.deepEqual(warmed, [], '加入素材不直接预加载译名；实际需求由编辑器变化回调判断');
  assert.equal(flushed, 1);
  assert.match(editorSource, /target\.folds\.set\(name, \{ \.\.\.normalizeRelayEntry\(entry\)/);
  assert.match(editorSource, /Array\.isArray\(entry\.parts\)[\s\S]*structuredClone\(entry\.parts\)/);
  // 文本允许独立重复词组；去重只影响输出，不能吞掉原文或破坏浏览器撤销。
  const { compilePlanChannel } = await import('../site/assets/app/tag-relay-v4.js');
  const textPlan = { dedupe: true, positive: { text: '\u200b#甲\u200b, \u200b#乙\u200b', folds: {
    甲: { body: 'blue sky, forest' }, 乙: { body: 'blue sky, cloud' },
  } } };
  const originalText = textPlan.positive.text;
  assert.equal(compilePlanChannel(textPlan, 'positive', { joinMode: 'comma' }).text, 'blue sky, forest, cloud');
  assert.equal(compilePlanChannel(textPlan, 'positive', { joinMode: 'comma', dedupe: false }).text, 'blue sky, forest, blue sky, cloud');
  assert.equal(textPlan.positive.text, originalText);
  assert.match(editorSource, /document\.execCommand\('insertText', false, text\)/);
  assert.match(editorSource, /if \(!inserted \|\| input\.value !== next\)/);
  assert.match(editorSource, /v\.surface\.addEventListener\('drop',[\s\S]*offsetAtPoint\(event\.clientX, event\.clientY\)[\s\S]*onSourceDrop\?\.\(source, \{ at, focus: true \}\)/);
  assert.match(editorSource, /!isLocked\(source\)/);
  assert.doesNotMatch(composeSource, /movePlanItem|dragBlockId|RELAY_PLAN_CONTEXT_MIME/);
  // 单条/选区操作位于编辑器自己的操作条；不在分区头复制一套旧块工具。
  const zoneHeadStart = indexSource.indexOf('<div class="tag-relay-zone-head">');
  const zoneHeadBlock = indexSource.slice(zoneHeadStart, indexSource.indexOf('</div>', zoneHeadStart));
  assert.ok(zoneHeadStart > 0); assert.doesNotMatch(zoneHeadBlock, /data-block-tool/);
  assert.doesNotMatch(indexSource, /relayBlockBar|relayBlockTools|relayBlockMenu|relayInspector/);
  assert.match(editorSource, /element\('div', 'relay-token-panel'\)/);
  assert.match(editorSource, /button\('删除',[\s\S]*remove\(/);
  assert.match(editorSource, /button\('×1',[\s\S]*'清除权重'/);
  assert.match(editorSource, /button\(name, foldSelection\)/);
  assert.match(editorSource, /reorderToken/);
  assert.match(composeSource, /fadian-relay-format/);
  assert.match(composeSource, /fadian-relay-join/);
  const planMenuVue = await readFile(new URL('../submissions-ui/src/relay/PlanMenu.vue', import.meta.url), 'utf8');
  assert.match(planMenuVue, /id="relayMenuEnableAll"/);
  assert.match(planMenuVue, /id="relayMenuClearChannel"/);
  assert.match(relayCss, /\.relay-editor-input\.is-single-token::selection\{background:transparent/);
  assert.ok(
    relayCss.indexOf(':is(.relay-token,.relay-token-name).is-fold{--h:var(--accent)}')
      < relayCss.indexOf(':is(.relay-token,.relay-token-name,.relay-token-mult).is-up{--h:var(--relay-up)}'),
    '词组块默认色必须排在加权/减权色之前，确保加减权词组按方向着色',
  );
  const [outputVue, segmentVue] = await Promise.all(['Output', 'Segment'].map(name =>
    readFile(new URL(`../submissions-ui/src/relay/${name}.vue`, import.meta.url), 'utf8')));
  assert.match(outputVue, /id="relayOutputToggle"[\s\S]*<path d="m4 6 4 4 4-4"\/>/);
  assert.match(composeSource, /createRelayEditor\(\{[\s\S]*onSourceDrop: addSourceToPlan/);
  // footer 是 compose 的兄弟，两个分段都由输出面板绑定。
  assert.match(outputVue, /kind="format"[\s\S]*@select="commands.format"/);
  assert.match(outputVue, /kind="join"[\s\S]*@select="commands.join"/);
  assert.match(segmentVue, /role="radio"[\s\S]*:aria-checked=[\s\S]*@keydown=/);
  assert.equal((outputVue.match(/class="tag-relay-output-option-group"/g) || []).length, 2);
  assert.equal(((indexSource + sourcesVue).match(/class="tag-relay-band"/g) || []).length, 2);
  assert.doesNotMatch(indexSource + relaySource, /tagRelayComposeCount|tagRelayRailCount/);
  assert.match(sourcesVue, /id="relayInboxCount"/);
  assert.match(sourcesVue, /id="relaySourceMenu"[\s\S]*id="tagRelayClear"/);
  const planMenuStart = indexSource.indexOf('id="relayPlanMenu"');
  const planMenuBlock = indexSource.slice(planMenuStart, indexSource.indexOf('</div>', planMenuStart));
  assert.ok(planMenuStart > 0); assert.doesNotMatch(planMenuBlock + planMenuVue, /tagRelayClear/);
  assert.match(indexSource, /class="tag-relay-output"[\s\S]*id="relayOutputMore"[\s\S]*id="relayCopyHistory"[\s\S]*<\/footer>/);
  assert.match(outputVue, /id="relayHistoryToggle"[\s\S]*aria-controls="relayCopyHistory"/);
  assert.match(relayCss, /\.tag-relay-rail \.tag-relay-history\{[^}]*bottom:calc\(100% - 8px\)/);
  // 文本编辑面接收剩余高度；素材收起按实测两行，短视口允许整栏滚动。
  assert.match(relayCss, /\.tag-relay-plan-lane\.relay-editor\{[^}]*display:flex;flex-direction:column/);
  assert.match(relayCss, /\.relay-editor-surface>\.relay-editor-mirror,\.relay-editor-surface>\.relay-editor-input\{[\s\S]*font:400 13px\/2\.6/);
  assert.match(relayCss, /is-peek[\s\S]*--relay-shelf-peek-height/);
  // 键盘高度单独兜底：整栏能滚动，素材收起时编辑面仍保留最小高度。
  assert.match(relayCss, /@media\s*\(max-height:480px\)\s*\{\s*\.tag-relay-rail\{[^}]*overflow-y:auto/);
  assert.match(relayCss, /@media\s*\(max-height:480px\)\s*\{(?:(?!@media)[\s\S])*?\.relay-editor-surface\{[^}]*min-height:56px/);
  assert.match(relayCss, /\.tag-relay-rail \.tag-relay-zone-source\{[^}]*min-height:88px/);
  assert.match(relayCss, /\.tag-relay-primary:disabled,\.tag-relay-secondary:disabled/);
  assert.match(sourcesVue, /tag-relay-chip-negative/);
  assert.doesNotMatch(indexSource + composeSource, /relayLaneDrop/);
  assert.doesNotMatch(relaySource + relayCss, /is-relay-remove-target|松手移出方案/);
  assert.match(railSource, /matchMedia\('\(max-width:1240px\)'\)/);
  assert.match(relayCss, /@media \(max-width:1240px\)/);
  assert.match(actionSource, /export function requestRelayAction/);
  assert.match(indexSource, /id="relayInlineAction"/);
  assert.ok(bundledModules.includes('app/tag-relay-action.js'));
  // 浮动入口保持全局圆钮材质；收入反馈仍落向“最近复制”。
  assert.ok(indexSource.indexOf('id="tagRelayBtn"') < indexSource.indexOf('id="randomBtn"'));
  assert.match(relayCss, /\.tag-relay-float-btn\{transform:translateY\(-52px\)\}/);
  assert.doesNotMatch(relayCss, /has-backtop/);
  assert.match(relayCss, /@media \(max-width:600px\)\{[\s\S]*\.float-actions \.tag-relay-float-btn\{transform:translateY\(-46px\)\}/);
  assert.doesNotMatch(relayCss, /\.tag-relay-float-btn\{[^}]*\b(?:color|background|border-color):/);
  assert.match(railSource, /return rail\.querySelector\('#relaySourceTabInbox'\)[\s\S]*#tagRelayPaneWarehouse/);
  assert.match(copyFxSource, /const TOSS_MS = 500;[\s\S]*opacity: \.94/);
  assert.match(stylesSource, /\.copy-seed-chip\.is-relay-toss\{[^}]*z-index:95/);
  assert.doesNotMatch(stylesSource, /copyRelayBeacon/);
  const [selectSource, uiKitSource, favoritesSource] = await Promise.all([
    '../site/assets/app/select-menu.js', '../site/assets/ui-kit.css', '../site/assets/app/favorites-view.js',
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
  assert.match(indexSource, /id="relayPlanSelect" hidden tabindex="-1" aria-hidden="true"/);
  assert.match(indexSource, /id="relayPlanPicker" class="tag-relay-plan-picker"/);
  for (const source of [composeSource, favoritesSource]) {
    assert.match(source, /import \{ createSelectMenu \} from '\.\/select-menu\.js'/);
    assert.match(source, /createSelectMenu\(\{/);
  }
  assert.match(composeSource, /picker\.button\.id = 'relayPlanPickerBtn'/);
  assert.match(composeSource, /picker\.list\.id = 'relayPlanList'/);
  assert.match(selectSource, /setAttribute\('aria-haspopup', 'listbox'\)/);
  assert.match(selectSource, /setAttribute\('role', 'listbox'\)/);
  assert.match(selectSource, /ArrowDown[\s\S]*ArrowUp[\s\S]*Home[\s\S]*End/);
  assert.match(sourcesVue, /class="tag-relay-source-slider" aria-hidden="true"/);
  // 手机开栏聚焦关闭钮，不自动聚焦编辑器唤起软键盘。
  assert.match(railSource, /if \(overlayQuery\.matches\) \{\s*\(rail\.querySelector\('#tagRelayRailClose'\) \|\| rail\)\.focus\?\.\(\)/);
  assert.match(railSource, /const hasOpenInnerLayer = \(\) => \[[\s\S]*#relayCopyHistory[\s\S]*cancelRelayAction\(\);[\s\S]*if \(hasOpenInnerLayer\(\)\) return/);
  assert.doesNotMatch(relayCss, /\.tag-relay-plan-(?:list|pick)(?:\{|\[|:|>)/);
  assert.match(uiKitSource, /\.ui-select-list\{[\s\S]*display var\(--dur-short\) allow-discrete/);
  assert.match(uiKitSource, /\.ui-select-list\[hidden\]\{display:none/);
  assert.match(uiKitSource, /@starting-style\{\.ui-select-list:not\(\[hidden\]\)/);
  assert.match(uiKitSource, /@media\(prefers-reduced-motion:reduce\)[\s\S]*ui-select-list[\s\S]*transition:none!important/);
  assert.match(uiKitSource, /\.panel-input,\.feedback-field input[\s\S]*border-radius:12px/);
  assert.doesNotMatch(stylesSource, /\.feedback-field input,\.feedback-field select,\.feedback-field textarea,[\s\S]{0,60}width:100%;border/);
  assert.match(relayCss, /@supports selector\(:has\(\*\)\)[\s\S]*tag-relay-source-slider[\s\S]*transition:translate var\(--dur-short\)/);
  assert.match(relayCss, /tag-relay-plan-menu[\s\S]*tag-relay-output-boxes[\s\S]*display var\(--dur-short\) allow-discrete/);
  assert.match(relayCss, /tag-relay-plan-menu\[hidden\]\{\s*display:none/);
  assert.match(relayCss, /tag-relay-output-boxes\[hidden\],[^\{]+\{\s*display:none/);
  assert.match(relayCss, /\.tag-relay-rail \.tag-relay-history\[hidden\]\{\s*display:none/);
  assert.match(relayCss, /@starting-style\{[\s\S]*tag-relay-plan-menu:not\(\[hidden\]\)[\s\S]*tag-relay-history:not\(\[hidden\]\)/);
  assert.match(relayCss, /@media \(prefers-reduced-motion:reduce\)[\s\S]*tag-relay-source-slider[\s\S]*transition:none!important/);
  // 跨页冲突/删除时保留该方案的脏草稿，并提供另存和显式放弃入口。
  const syncStart = composeSource.indexOf('function syncStoredState(');
  const syncBody = composeSource.slice(syncStart, composeSource.indexOf('function renderManager', syncStart));
  assert.match(syncBody, /if \(draft\.dirty\) \{ draft\.issue = stored \? 'conflict' : 'missing-plan'; renderSaveState\(\); \}/);
  assert.match(composeSource, /const drafts = new Map\(\)/);
  assert.match(composeSource, /action\('另存副本',[^\n]*saveDraftAsCopy\(draft\)/);
  const copyStart = composeSource.indexOf('async function saveDraftAsCopy(');
  const copyBody = composeSource.slice(copyStart, composeSource.indexOf('function renderSaveState(', copyStart));
  assert.match(copyBody, /structuredClone\(draft\.plan\)/, '另存动作必须保存独立快照');
  const generationGuard = copyBody.match(/if \(generation !== draft\.generation\) \{([\s\S]*?)\}\s*clearTimeout\(draft\.timer\);\s*drafts\.delete\(snapshot\.id\)/);
  assert.ok(generationGuard, '删除原草稿前必须先处理等待期间的新 generation');
  assert.match(generationGuard[1], /return false;\s*$/, 'generation 不同的整个分支必须在删除前退出');
  assert.doesNotMatch(generationGuard[1], /drafts\.delete\(/, '新 generation 分支不能删除原草稿');
  assert.match(composeSource, /action\('载入已保存版本',[\s\S]*requestRelayAction\([\s\S]*drafts\.delete\(activeId\)/);
}

// filter-only 搜索仍是完整搜索上下文；详情深链不得因为 q 为空就擅自附加词条目录。
{
  const previous = {
    codex: state.codex,
    list: state.list,
    placements: state.placements,
    nodes: state.nodes,
    lightbox: state.lightbox,
    activePath: state.activePath,
    query: state.query,
    searchFilterValues: state.searchFilterValues,
    suppressUrlSync: state.suppressUrlSync,
    favoritesView: state.favoritesView,
    siteSearchView: state.siteSearchView,
  };
  const entry = { id: 'book-0001', title: '筛选深链', path: ['角色', '女性'], image: 'entry.jpg' };
  let filterApplications = 0;
  state.codex = { id: 'book', aliases: [], entries: [entry] };
  state.list = [entry];
  state.placements = [];
  state.nodes = new Map();
  state.lightbox = { entry: null, images: [], index: 0 };
  state.activePath = [];
  state.query = '';
  state.searchFilterValues = ['has:image'];
  state.suppressUrlSync = true;
  state.favoritesView = false;
  state.siteSearchView = false;
  setRouterActions({
    openLightbox: () => {},
    renderTree: () => {},
    applyFilter: () => { filterApplications += 1; },
    updateVirtualCards: () => {},
  });
  assert.equal(openEntryDeepLink(entry.id), entry.id);
  assert.deepEqual(state.activePath, [], 'filter-only 深链必须保留未选目录的搜索列表');
  assert.equal(filterApplications, 0);

  state.searchFilterValues = [];
  assert.equal(openEntryDeepLink(entry.id), entry.id);
  assert.deepEqual(state.activePath, entry.path, '无搜索深链仍按原行为定位词条目录');
  assert.equal(filterApplications, 1);

  // 手机能打开的无图详情，刷新与前进使用的路由入口也必须能恢复。
  const textEntry = { id: 'book-text', title: '无图词条', path: ['文字'], tags: 'test prompt' };
  state.codex.entries.push(textEntry);
  state.list.push(textEntry);
  let opened = null;
  setRouterActions({ openLightbox: (...args) => { opened = args; } });
  assert.equal(openEntryDeepLink(textEntry.id), textEntry.id);
  assert.equal(opened[0], textEntry);
  assert.equal(opened[2], null);
  assert.equal(opened[3].allowEmpty, true, '路由恢复不能省略无图详情选项');
  assert.equal(opened[3].historyMode, 'none', '恢复详情不能重复压入历史');

  Object.assign(state, previous);
  setRouterActions({
    openLightbox: () => {},
    renderTree: () => {},
    applyFilter: () => {},
    updateVirtualCards: () => {},
  });
}

// 合并册旧分享链接：alias 前缀可正向归一；旧 canonical 前缀只有唯一来源时反解，
// 多来源同号必须拒绝，且成功结果返回真实 entry id 供 history 规范化。
{
  const previous = {
    codex: state.codex,
    list: state.list,
    placements: state.placements,
    nodes: state.nodes,
    lightbox: state.lightbox,
    activePath: state.activePath,
    query: state.query,
    suppressUrlSync: state.suppressUrlSync,
    favoritesView: state.favoritesView,
    siteSearchView: state.siteSearchView,
  };
  const opened = [];
  const uniqueEntry = {
    id: 'community_ai_misc-0001',
    title: '旧链接唯一来源',
    path: [],
    image: 'community.jpg',
  };
  state.codex = {
    id: 'nai45_community_pack',
    aliases: ['community_ai_misc'],
    entries: [uniqueEntry],
  };
  state.list = [];
  state.placements = [];
  state.nodes = new Map();
  state.lightbox = { entry: null, images: [], index: 0 };
  state.activePath = [];
  state.query = '';
  state.suppressUrlSync = true;
  state.favoritesView = false;
  state.siteSearchView = false;
  setRouterActions({
    openLightbox: entry => {
      opened.push(entry);
      state.lightbox = { entry, images: [{ path: entry.image }], index: 0 };
    },
    renderTree: () => {},
    applyFilter: () => {},
    updateVirtualCards: () => {},
  });
  assert.equal(openEntryDeepLink('nai45_community_pack-0001'), 'community_ai_misc-0001');
  assert.equal(opened.at(-1), uniqueEntry);

  state.codex.aliases = ['mengshen_pack', 'community_ai_misc'];
  state.codex.entries = [
    uniqueEntry,
    { ...uniqueEntry, id: 'mengshen_pack-0001', title: '另一个来源' },
  ];
  opened.length = 0;
  assert.equal(openEntryDeepLink('nai45_community_pack-0001'), false, '歧义旧链接不得猜来源');
  assert.equal(opened.length, 0);

  state.codex = {
    id: 'nai45_community_pack',
    aliases: ['community_ai_misc'],
    entries: [{ id: 'nai45_community_pack-0001', title: '规范来源', path: [], image: 'canonical.jpg' }],
  };
  assert.equal(openEntryDeepLink('community_ai_misc-0001'), 'nai45_community_pack-0001');

  state.codex = previous.codex;
  state.list = previous.list;
  state.placements = previous.placements;
  state.nodes = previous.nodes;
  state.lightbox = previous.lightbox;
  state.activePath = previous.activePath;
  state.query = previous.query;
  state.suppressUrlSync = previous.suppressUrlSync;
  state.favoritesView = previous.favoritesView;
  state.siteSearchView = previous.siteSearchView;
  setRouterActions({
    openLightbox: () => {},
    renderTree: () => {},
    applyFilter: () => {},
    updateVirtualCards: () => {},
  });
}

// A hidden/interrupted transition rejects ready independently of finished.
// Replay the actual helper and observe Node's unhandled-rejection boundary.
{
  const source = await readFile(new URL('../site/assets/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('async function runCodexViewTransition(');
  const end = source.indexOf('\nexport async function init()', start);
  assert.ok(start >= 0 && end > start, 'codex transition helper must be present');
  const unhandled = [];
  const capture = reason => unhandled.push(reason);
  process.on('unhandledRejection', capture);
  try {
    for (const failRender of [false, true]) {
      const classes = new Set();
      const aborted = new Error('Transition was aborted: Document hidden');
      const renderError = new Error('synthetic render failure');
      let renders = 0;
      const context = {
        codexLoadSeq: 1,
        prefersReducedMotion: () => false,
        setTimeout: callback => queueMicrotask(callback),
        document: {
          documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
          startViewTransition(render) {
            const updateCallbackDone = Promise.resolve().then(render);
            return {
              ready: Promise.reject(aborted),
              finished: updateCallbackDone.then(() => { throw aborted; }),
              updateCallbackDone,
            };
          },
        },
      };
      runInNewContext(source.slice(start, end) + ';globalThis.run = runCodexViewTransition;', context);
      const result = context.run(1, () => {
        renders += 1;
        if (failRender) throw renderError;
      }, { wasSwitching: true, transition: 'route' });
      if (failRender) await assert.rejects(result, error => error === renderError);
      else await result;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(renders, 1, 'skipped animation still renders exactly once');
      assert.equal(classes.has('vt-codex'), false, 'aborted transition clears its CSS state');
    }
  } finally {
    process.off('unhandledRejection', capture);
  }
  assert.deepEqual(unhandled, [], 'transition ready rejection must not escape to the page');
}

{
  // 今日画师只从花枝鱼来源轮换，其它来源（含 wwuumm）不进名单
  const { FEATURED_CODEX_ID, pinFeatured, todayFeatured } = await import('../site/assets/app/featured.js');
  const portrait = { rating: 'safe', image: 'sample.jpg', tags: 'artist:example', imageWidth: 600, imageHeight: 900 };
  const eligible = { ...portrait, id: 'artist_nai5_personal_huazhiyu_0001', path: ['单画师词典', '花枝鱼', 'NAI5单画师测试图'] };
  for (const chapter of ['wwuumm', 'wwuumm(无原图)', 'MayRain', 'AgIzT', '雨燕(无原图)', 'nax.moe(无原图)']) {
    const excluded = { ...portrait, id: `artist_nai5_personal_x_0001_${chapter}`, path: ['单画师词典', chapter, '购物'] };
    assert.equal(todayFeatured({ id: FEATURED_CODEX_ID, entries: [excluded] }), null, chapter);
    const entries = [excluded, eligible];
    assert.deepEqual(pinFeatured(entries, { id: FEATURED_CODEX_ID, entries }), [eligible, excluded], chapter);
  }
}

{
  // 更新面板对未解锁的书不出封面图：牌背加锁，连图片请求也不发
  const { updateRowCover } = await import('../site/assets/app/updates.js');
  const allowNsfw = state.allowNsfw;
  const lockedBook = { id: 'locked-book', nsfw: true, cover: 'locked-cover.jpg' };
  state.allowNsfw = false;
  const lockedCover = updateRowCover(lockedBook);
  assert.match(lockedCover, /class="update-row-cover is-locked"/);
  assert.doesNotMatch(lockedCover, /<img|locked-cover/);
  assert.match(updateRowCover({ id: 'open-book', cover: 'open-cover.jpg' }), /<img class="update-row-cover"[^>]*open-cover/);
  assert.match(updateRowCover(null), /update-row-cover is-empty/);
  state.allowNsfw = true;
  assert.match(updateRowCover(lockedBook), /<img class="update-row-cover"[^>]*locked-cover/, '解锁后恢复真实封面');
  state.allowNsfw = allowNsfw;
}

{
  // QQ 交流群配置归一：禁用、缺群号与链接或非 http(s) 链接不展示；有任意一项即按实际能力开放。
  assert.equal(normalizeAboutGroup(null), null);
  assert.equal(normalizeAboutGroup({ active: false, name: '旧群', number: '123', url: 'https://qm.qq.com/x' }), null);
  assert.equal(normalizeAboutGroup({ active: true, name: '空群', number: '  ', url: 'javascript:alert(1)' }), null);
  assert.deepEqual(
    normalizeAboutGroup({
      active: true,
      name: 'Retry://魔法目录咏唱室',
      number: ' 961248550 ',
      url: 'https://qm.qq.com/cgi-bin/qm/qr?group_code=961248550',
      desc: '讨论提示词。',
    }),
    {
      name: 'Retry://魔法目录咏唱室',
      number: '961248550',
      desc: '讨论提示词。',
      url: 'https://qm.qq.com/cgi-bin/qm/qr?group_code=961248550',
    },
  );
  assert.deepEqual(
    normalizeAboutGroup({ number: '961248550', url: 'javascript:alert(1)' }),
    { name: 'QQ 交流群', number: '961248550', desc: '', url: '' },
  );
  const shell = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
  assert.match(shell, /id="groupMenuBtn"[^>]*\bhidden\b/);
  assert.match(shell, /id="aboutGroupSection"[^>]*\bhidden\b/);
  assert.match(shell, /id="groupPanel"[^>]*class="settings-mask"[^>]*\bhidden\b/);

  // 触屏贴士分流：桌面保留原鼠标/拖图贴士；手机与平板按实际点击行为给触屏说明，且旧 release 未带 touchTips 时自动兜底。
  const sampleAbout = {
    tips: [
      '电脑上单击卡片复制提示词，双击卡片直接放大看详情；在「设置」里也可改成单击放大。',
      '有原图的词条，打开详情点「查看原图」后把大图拖进 NovelAI，多数能直接读出生成参数。',
      '复制过的词条会自动存入右下角「Tag 中转站」，方便多条拼装、调权重和去重。',
      '收藏保存在当前浏览器；换设备或清缓存前，可在收藏页用「取件码」或导出 JSON 备份迁移。',
    ],
    touchTips: [
      '点按卡片直接打开详情，可一键复制整条提示词，也能点选单个标签按需挑词复制。',
      '有原图的词条可在详情里保存原图；在「更多 → 读图查参数」里选图就能直接解析生成参数。',
      '复制过的词条会自动存入右下角「Tag 中转站」，方便多条拼装、调权重和去重。',
      '收藏保存在当前浏览器；换设备或清缓存前，可在收藏页登录云同步或用「取件码」迁移。',
    ],
  };
  assert.deepEqual(resolveAboutTips(sampleAbout, { phone: false, coarse: false }), sampleAbout.tips);
  assert.deepEqual(resolveAboutTips(sampleAbout, { phone: true, coarse: true }), sampleAbout.touchTips);
  assert.deepEqual(
    resolveAboutTips({ tips: sampleAbout.tips }, { phone: true, coarse: true }),
    sampleAbout.touchTips,
    'R2 数据未更新 touchTips 前仍要在触屏端回退到触屏贴士',
  );
  const tabletTips = resolveAboutTips(sampleAbout, { phone: false, coarse: true, cardZoom: false });
  assert.match(tabletTips[0], /点按卡片复制提示词.*放大镜/);
  assert.doesNotMatch(tabletTips.join('\n'), /双击卡片|拖进 NovelAI/);
  assert.deepEqual(resolveAboutTips(sampleAbout, { localEdition: true, phone: true, coarse: true }), sampleAbout.tips);
}

console.log('render UI regressions: PASS');

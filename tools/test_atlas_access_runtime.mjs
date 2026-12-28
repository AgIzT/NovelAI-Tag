import * as uiLanguage from '../site/assets/app/ui-language.js';
import { bookNavigationFixture } from './atlas-module-fixture.mjs';
import { createSearchState } from '../site/assets/app/search-state.js';
import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cancelSiteSearchObservation } from '../site/assets/app/site-analytics.js';

// 加载实际模块，以轻量 DOM/网络替身控制「已发起、尚未完成」的异步边界。
const read = path => readFile(new URL(`../site/assets/${path}`, import.meta.url), 'utf8');
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
async function loadModule(path, dependencies, extra = '') {
  const names = new Set();
  const source = (await read(path)).replace(/^import\s*\{([\s\S]*?)\}\s*from\s*'[^']+';/gm, (_match, list) => {
    list.split(',').map(name => name.trim()).filter(Boolean).forEach(name => names.add(name.split(/\s+as\s+/).at(-1)));
    return '';
  });
  assert.doesNotMatch(source, /^import /m, `未覆盖 ${path} 的依赖形式`);
  globalThis.__atlasAccessRuntime = { ...uiLanguage, uiText: uiLanguage.t, ...dependencies };
  return import(moduleUrl(`const {${[...names].join(',')}} = globalThis.__atlasAccessRuntime;\n${source}\n${extra}`));
}

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
class ElementStub {
  constructor() {
    this.hidden = false;
    this.disabled = false;
    this.textContent = '旧内容';
    this.value = '';
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.handlers = new Map();
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      remove: (...names) => names.forEach(name => this.classes.delete(name)),
      contains: name => this.classes.has(name),
      toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
    };
    this.style = { setProperty() {} };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  set title(value) { this.setAttribute('title', value); }
  get title() { return this.attributes.get('title') || ''; }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'src') this.src = '';
    if (name.startsWith('data-')) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase())];
  }
  replaceChildren(...children) { this.children = children; this.textContent = ''; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  addEventListener(name, fn) { this.handlers.set(name, fn); }
  reset() { this.value = ''; }
  focus() {}
  scrollTo() {}
  after() {}
}
const elements = new Map();
const $ = selector => {
  if (!elements.has(selector)) elements.set(selector, new ElementStub());
  return elements.get(selector);
};
const pres = [new ElementStub(), new ElementStub()];
const imageRequests = [];
class ImageStub extends ElementStub {
  set src(url) { this.url = url; if (url) imageRequests.push(url); }
  get src() { return this.url; }
}
globalThis.HTMLElement = ElementStub;
globalThis.Image = ImageStub;
let detailAccessEvents = 0;
globalThis.document = {
  activeElement: null,
  documentElement: new ElementStub(),
  body: new ElementStub(),
  dispatchEvent(event) { if (event.type === 'community:detail-access') detailAccessEvents++; },
  querySelectorAll: selector => selector === '#lightboxInfo pre' ? pres : [],
};
globalThis.window = { scrollY: 0, innerWidth: 1280, innerHeight: 800, setTimeout, clearTimeout, scrollTo() {} };
globalThis.location = { href: 'http://localhost/', pathname: '/', search: '', hash: '' };
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'test', language: 'zh' }, configurable: true });
const safeBook = { id: 'safe', nsfw: false, entries: [] };
const adultBook = { id: 'adult', nsfw: true, entries: [] };
const state = { codex: safeBook, codexes: [safeBook, adultBook], allowNsfw: true, allowR18g: true,
  activePath: [], query: '', searchFilterValues: [], lightbox: { entry: null, images: [], index: 0 } };
const isCodexLocked = codex => Boolean(codex?.nsfw && !state.allowNsfw);
const isEntryAccessBlocked = entry => Boolean(
  (entry?.rating === 'r18' && !state.allowNsfw)
  || (entry?.rating === 'r18g' && (!state.allowNsfw || !state.allowR18g))
  || (entry?._srcCodexId === 'adult' && !state.allowNsfw));
const findCodexMeta = id => state.codexes.find(book => book.id === id);

// 灯箱撤权须清掉所有内容和入口；仅关闭 R18G 时仍可查看 R18。
const lightbox = await loadModule('app/lightbox.js', {
  state, $, findCodexMeta, isEntryAccessBlocked,
  entrySourceCodexId: entry => entry?._srcCodexId || state.codex?.id,
  isContentBlocked: () => false, blockingRevision: () => 0, isTouchPrimaryInput: () => true,
  entryImages: entry => entry.images || [], hasEntryImage: entry => Boolean(entry.images?.length),
  imageItemUrl: (_kind, _entry, item) => item.path,
  resetArtistStrip: () => $('#artistPeekImg').removeAttribute('src'),
  clearTagZhDetails() {}, syncUrlState() {}, flushDeferredFavoritesViewRefresh() {},
  // 替身元素没有 animate()，真实 animateUi 此时返回 null、cancelUiMotion 无事可做。
  animateUi: () => null, cancelUiMotion() {},
  resetArtistProfile() {},
  // 夹具词条没有附属，按需的附属界面不会取。
  linkUi: () => null, entryGroup: () => null, isCardBlocked: () => false, memberTitle: entry => entry.title, namedEntry: entry => entry,
  // 夹具词条不属于画风书，真实实现走普通目录路径这一支。
  lightboxPathText: entry => (entry?.path || []).join(' › '),
}, 'export const lightboxTest = { setOriginalPreload: image => { lbOriginalPreload = image; } };');
const restricted = { id: 'restricted', title: 'R18 词条', path: [], rating: 'r18', images: [{ path: '/restricted.jpg' }] };
const safe = { id: 'safe-entry', title: '安全词条', path: [], images: [{ path: '/safe.jpg' }] };
state.list = [safe, restricted];
state.lightbox = { entry: safe, images: safe.images, index: 0 };
state.allowNsfw = false;
lightbox.preloadLightboxNeighbors({ entries: [safe, restricted], index: 0 });
assert.deepEqual(imageRequests, [], '撤权后不得预取相邻受限词条');
state.allowNsfw = true;
lightbox.preloadImage('/pending-original.jpg');
const mainImage = $('#lightboxImg');
mainImage.src = '/restricted.jpg';
$('#lightboxThumbs').children = [new ImageStub(), new ImageStub()];
$('#artistStrip').children = [new ImageStub()];
$('#artistPeekImg').src = '/restricted-artist.jpg';
$('#copyPositive').onclick = () => '旧提示词';
$('#lightboxCredit').setAttribute('href', 'https://example.test/private');
state.lightbox = { entry: restricted, images: restricted.images, index: 0 };
state.allowNsfw = false;
assert.equal(lightbox.refreshLightboxAccess(undefined, { scrub: true }), false);
assert.equal(detailAccessEvents, 1, '受限灯箱被关闭时也必须通知上层投稿编辑器撤下预览');
assert.equal($('#lightbox').hidden, true);
assert.equal(state.lightbox.entry, null);
assert.equal(mainImage.src, '');
assert.equal($('#lightboxTitle').textContent, '');
assert.ok(pres.every(pre => pre.textContent === ''), '隐藏 DOM 不留提示词');
assert.equal($('#lightboxThumbs').children.length, 0);
assert.equal($('#artistStrip').children.length, 0);
assert.equal($('#artistPeekImg').src, '');
assert.equal($('#copyPositive').onclick, null);
assert.equal($('#lightboxCredit').attributes.has('href'), false);
const count = imageRequests.length;
lightbox.preloadImage('/pending-original.jpg');
assert.equal(imageRequests.length, count + 1, '撤权清空缓存，后续合法重试仍能预取');
state.allowNsfw = true;
state.allowR18g = false;
state.lightbox = { entry: restricted, images: restricted.images, index: 0 };
assert.equal(lightbox.refreshLightboxAccess(undefined, { scrub: true }), true);
assert.equal(detailAccessEvents, 2, '仍可见的灯箱同样只派发一次撤权通知');
assert.equal(state.lightbox.entry, restricted, '仅收回重口权限不能清掉仍获准的 R18 灯箱');
// 仍获准的灯箱：清场不能掐断它正在下载的原图，否则状态停在「加载中」。
const keptOriginal = new ImageStub();
keptOriginal.src = '/restricted-original.jpg';
keptOriginal.onload = () => {};
lightbox.lightboxTest.setOriginalPreload(keptOriginal);
assert.equal(lightbox.refreshLightboxAccess(undefined, { scrub: true }), true);
assert.equal(keptOriginal.src, '/restricted-original.jpg');
assert.equal(typeof keptOriginal.onload, 'function');
state.allowNsfw = false;
assert.equal(lightbox.refreshLightboxAccess(undefined, { scrub: true }), false);
assert.equal(keptOriginal.src, '', '失权词条的原图下载要撤');
assert.equal(keptOriginal.onload, null);
state.allowNsfw = true;

// 保留的安全/R18 灯箱也要更新邻条名称和计数，不能残留已失权词条的 title/aria 标签。
const heavy = { id: 'heavy', title: 'R18G 邻条', path: [], rating: 'r18g', images: [{ path: '/heavy.jpg' }] };
for (const [entry, neighbor, revoke] of [
  [safe, restricted, () => { state.allowNsfw = false; }],
  [restricted, heavy, () => { state.allowR18g = false; }],
]) {
  state.allowNsfw = true;
  state.allowR18g = true;
  state.list = [entry, neighbor];
  state.lightbox = { entry, images: entry.images, index: 0 };
  $('#lightbox').hidden = false;
  lightbox.refreshLightboxNavigation();
  assert.equal($('#lightboxNext').title, `下一条：${neighbor.title}`);
  assert.match($('#lightboxMeta').textContent, /第 1 \/ 2 条/);
  const original = new ImageStub();
  original.src = '/kept-safe-original.jpg';
  original.onload = () => {};
  lightbox.lightboxTest.setOriginalPreload(original);
  const beforeRequests = imageRequests.length;
  revoke();
  assert.equal(lightbox.refreshLightboxAccess(undefined, { scrub: true }), true);
  state.list = [entry];  // refreshAccessView 同步过滤后的列表。
  lightbox.refreshLightboxNavigation();
  for (const id of ['lightboxPrev', 'lightboxNext']) {
    const button = $(`#${id}`);
    assert.equal(button.hidden, true);
    assert.equal(button.title, '');
    assert.equal(button.attributes.has('aria-label'), false);
    assert.equal(button.dataset.navLabel, undefined);
  }
  assert.doesNotMatch($('#lightboxMeta').textContent, /第 \d+ \/ \d+ 条/, '只剩这一条时不显示条数，也不残留旧计数');
  assert.equal(state.lightbox.entry, entry);
  assert.equal(original.src, '/kept-safe-original.jpg');
  assert.equal(typeof original.onload, 'function');
  assert.equal(imageRequests.length, beforeRequests, '刷新导航不得重新请求当前图片或原图');
  state.allowNsfw = true;
  state.allowR18g = true;
  state.list = [entry, neighbor];
  lightbox.refreshLightboxNavigation();
  assert.equal($('#lightboxNext').hidden, false);
  assert.equal($('#lightboxNext').title, `下一条：${neighbor.title}`);
  lightbox.closeLightbox({ historyMode: 'none', immediate: true });
}

// R18G 本来就关着时再写一次关（别的标签页开 NSFW 后补读）不算撤权，不清场。
const uiSource = await read('app/ui.js');
assert.match(uiSource, /const wasAllowed = state\.allowR18g;/);
assert.match(uiSource, /refreshContentAccess\(\{ revoked: wasAllowed && !state\.allowR18g \}\)/);

// 首书只预排书头。让出主线程时仍未接管输入、历史和列表，回来要重新检查这次请求。
for (const action of ['draft', 'switch', 'revoke', 'noIntro', 'whole']) {
  const first = { id: 'first', _head: action === 'whole' ? null : {} };
  const next = { id: 'next' };
  const local = { codex: null };
  const pause = deferred();
  const seen = [];
  let locked = false, draft = '';
  const nav = await bookNavigationFixture({
    state: local, window: { scrollY: 0 }, viewNavigation: createViewNavigation(),
    findCodexMeta: id => id === first.id ? first : next,
    fetchCodexToShow: async meta => meta, isCodexLocked: book => locked && book === first,
    cancelSiteSearchObservation() {}, invalidateOrganizeRequest() {}, stopFavoritesLoad() {},
    cancelInteractiveSearch() {}, cancelCodexSwitch() {}, setLoading() {}, showSkeleton() {}, hideSkeleton() {},
    replaceSkeleton() {}, beginSiteViewTiming() {}, tryDeferredCommunityDetail() {},
    runCodexViewTransition: (_seq, render) => render(),
    commitCodexView: (_seq, _options, render) => render(),
    prepareIntroHeader(book, signal) {
      assert.equal(book, first);
      seen.push('prepare');
      const discard = () => seen.push('discard');
      signal.addEventListener('abort', discard, { once: true });
      return () => { signal.removeEventListener('abort', discard); seen.push('claim'); };
    },
    yieldToInput: () => pause.promise,
    renderCodexView(book, _seq, { options }) {
      options.takeIntroHeader?.(book);
      local.codex = book;
      seen.push(book.id);
    },
  });
  const pending = nav.loadCodex(first.id, {
    intro: action !== 'noIntro',
    activate: () => { seen.push('input:' + draft); },
  });
  await Promise.resolve();
  if (action === 'whole' || action === 'noIntro') {
    await pending;
    assert.deepEqual(seen, ['input:', 'first']);
    continue;
  }
  assert.deepEqual(seen, ['prepare']);
  assert.equal(local.codex, null);
  draft = 'changed';
  if (action === 'switch') await nav.loadCodex(next.id);
  if (action === 'revoke') locked = true;
  pause.resolve();
  await pending;
  if (action === 'draft') assert.deepEqual(seen, ['prepare', 'input:changed', 'claim', 'first']);
  if (action === 'switch') assert.deepEqual(seen, ['prepare', 'discard', 'next']);
  if (action === 'revoke') assert.deepEqual(seen, ['prepare', 'discard']);
}

// 换书请求在撤权前启动、之后返回，无论减少动效或接力过渡都不能落地。
for (const animated of [false, true]) {
  const response = deferred();
  const events = [];
  state.codex = safeBook;
  state.allowNsfw = true;
  state.favoritesView = false;
  state.siteSearchView = false;
  const dependencies = {
    state, window, viewNavigation: createViewNavigation(), isCodexLocked, findCodexMeta,
    cancelSiteSearchObservation,
    FAVORITES_CODEX_ID: 'favorites', SITE_SEARCH_CODEX_ID: 'search', COMMUNITY_CODEX_ID: 'community',
    firstUnlockedCodex: () => safeBook, showNsfwLockedHint() {},
    invalidateOrganizeRequest() {}, invalidateAccessViewMemo() {}, cancelInteractiveSearch() {}, canAnimateSwitch: () => animated,
    tryDeferredCommunityDetail() {}, refreshOpenOrganize: options => events.push(['organize', options]),
    showBookPending: () => () => {}, stopFavoritesLoad() {},
    $, fetchCodexToShow: (_meta, signal) => {
      signal.addEventListener('abort', () => events.push(['abort-read']));
      return response.promise;
    }, showSkeleton: seq => events.push(['skeleton', seq]),
    suppressBrowseStateSave() {}, renderArtistProfile() {},
    commitCodexView: (_seq, _options, render) => render(), renderBannerIdentity() {}, showCodexIdentity() {},
    hideSkeleton() {}, replaceSkeleton: (_seq, render) => { events.push(['replace-skeleton']); render(); },
    cancelCodexSwitch: () => events.push(['cancel-switch']), setLoading() {}, clearMasonry() {},
    renderCodexView: codex => { state.codex = codex; events.push(['render', codex.id]); },
    codexViewArgs: () => ({}), runCodexViewTransition: (_seq, render) => render(),
    beginCodexSwitch: () => ({ land: render => render(), abort: () => events.push(['abort']) }),
    snapshotCodexIdentity() {}, closeLightbox() {}, beginSiteViewTiming: () => undefined,
    renderTree: () => events.push(['tree']), renderCodexHeader: () => events.push(['header']),
    applyFilter: () => events.push(['filter']),
    syncUrlState: options => events.push(['url', options]),
    syncViewIdentity: () => events.push(['identity']),
    replaceBrowseBook: book => { state.browseCodex = book; },
    setReturnPath: () => { state.searchReturnPath = []; },
    setBrowsePath: () => { state.activePath = []; },
    accessibleEntries: () => [],
    openFavoritesView: () => { events.push(['favorites']); return new Promise(() => {}); },
    openSiteSearchView: () => { events.push(['search']); return new Promise(() => {}); },
  };
  const runtime = await bookNavigationFixture(dependencies);
  const loading = runtime.loadCodex('adult');
  state.allowNsfw = false;
  runtime.refreshAccessView({ revoked: true });
  assert.ok(events.some(([name, detail]) => name === 'organize' && detail.revoked), '撤权时同步刷新整理层');
  assert.ok(events.some(([name]) => name === 'abort-read'), '撤权必须停止仍在读取的目标书');
  assert.ok(events.some(([name]) => name === 'replace-skeleton'));
  assert.ok(events.some(([name]) => name === 'filter'), '撤权当帧恢复安全列表');
  response.resolve(adultBook);
  await loading;
  assert.equal(state.codex, safeBook);
  assert.equal(events.some(([name]) => name === 'render'), false, `animated=${animated} 不得落地过期成人书`);
  state.siteSearchView = true;
  state.browseCodex = adultBook;
  state.searchReturnPath = ['Old'];
  state.activePath = ['Private'];
  state.codex = { id: 'site-search', entries: [{ id: 'one', path: ['Private'], _srcCodexId: 'adult' }] };
  events.length = 0;
  runtime.refreshAccessView({ revoked: true });
  assert.ok(events.findIndex(([name]) => name === 'filter') < events.findIndex(([name]) => name === 'search'));
  assert.equal(state.browseCodex, null, '即使新来源一直未返回也不能保留受限底书');
  assert.deepEqual(state.activePath, []);
  assert.deepEqual(state.searchReturnPath, []);
  assert.ok(events.some(([name, options]) => name === 'url' && options.historyMode === 'replace' && !options.saveBrowse));
  state.siteSearchView = false;
  state.favoritesView = true;
  events.length = 0;
  runtime.refreshAccessView({ revoked: true });
  assert.ok(events.findIndex(([name]) => name === 'filter') < events.findIndex(([name]) => name === 'favorites'));
  assert.equal(events.some(([name]) => name === 'header'), false, '保留收藏专用头');
}

// 反馈撤权要清上下文；在途失败不能复活回退文本或继续降级复制。
const clipboard = await import('../site/assets/app/clipboard.js');
const messages = [];
const ownedFeedback = [];
let feedbackResponse = null;
let requests = 0;
let opened;
let rendered;
const moduleReady = deferred();
const fields = { type: 'card_content', description: '这是一条足够长度的测试反馈', contact: '', honeypot: '' };
globalThis.fetch = url => {
  if (url === '/api/feedback') { requests++; return feedbackResponse.promise; }
  return Promise.resolve({ ok: true, json: async () => ({ ok: true, items: [] }) });
};
document.addEventListener = () => {};
const report = await loadModule('app/report.js', {
  displayedSearchScope: createSearchState(state).displayedSearchScope,
  state, $, isCodexLocked, isEntryAccessBlocked, findCodexMeta,
  clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
  toast: text => messages.push(text), cancelUiMotion() {},
  configureMask: (_mask, options) => { opened = options.onOpen; },
  bindBackdropDismiss() {},
  openMask(mask) { mask.hidden = mask.inert = false; mask.classList.add('show'); opened(); },
  closeMask() {},
  entryImages: entry => entry.images || [], imageItemUrl: (_kind, _entry, item) => item.path,
  hasEntryImage: entry => Boolean(entry.images?.length), entryImageCanUseOriginal: () => false,
  readOwnedRecords: () => [],
  rememberOwnedRecord: (_key, record) => ownedFeedback.push(record),
  writeClipboardText: clipboard.writeClipboardText,
  showClipboardFallback: () => { throw new Error('失权后不得打开复制回退'); }, forgetHistoryLayer() {},
}, `export const accessTest = {
  load: promise => { request = promise; },
  busy: () => Boolean(currentReport?.busy),
};`);
report.accessTest.load(moduleReady.promise);
report.setupReport();
state.favoritesView = false;
state.codex = safeBook;
state.allowNsfw = true;
report.openReportDialog({ source: 'lightbox', entry: restricted });
assert.match($('#feedbackContextPreview').textContent, /R18 词条/);
state.allowNsfw = false;
assert.equal(report.refreshReportAccess(), false);
moduleReady.resolve({ mountReport: () => ({
  update(session) { rendered = session; },
  clear() { rendered = null; },
}) });
await moduleReady.promise;
assert.equal(rendered, undefined, '下载期间撤权，模块到达时不得挂载旧上下文');
assert.equal($('#feedbackContextPreview').textContent, '');

state.allowNsfw = true;
report.openReportDialog({ source: 'lightbox', entry: restricted });
await moduleReady.promise;
feedbackResponse = deferred();
const submission = rendered.submit(fields);
assert.equal(report.accessTest.busy(), true);
await rendered.submit(fields);
assert.equal(requests, 1, '提交中不重复发送');
state.allowNsfw = false;
assert.equal(report.refreshReportAccess(), false);
assert.equal($('#feedbackPanel').hidden, true);
assert.equal($('#feedbackPanel').inert, true);
assert.equal($('#feedbackContextPreview').textContent, '');
assert.equal(rendered, null, '同步卸载回退文本、提示和提交按钮');
feedbackResponse.resolve({ ok: false, status: 503, json: async () => ({ error: 'late failure' }) });
assert.equal(await submission, undefined, '失效提交不能返回回退文本');
report.openReportDialog({ source: 'global' });
assert.equal($('#feedbackPanel').hidden, false);
assert.equal(report.accessTest.busy(), false, '重新打开后可以提交');
state.allowNsfw = true;
report.openReportDialog({ source: 'lightbox', entry: restricted });
const clipboardResponse = deferred();
navigator.clipboard = { writeText: () => clipboardResponse.promise };
let execCopies = 0;
document.execCommand = () => { execCopies += 1; return true; };
document.createElement = () => new ElementStub();
const copying = rendered.copy('仅获准时才能复制的上下文', $('#feedbackCopyFallback'));
state.allowNsfw = false;
report.refreshReportAccess();
clipboardResponse.reject(new Error('late clipboard failure'));
await copying;
assert.equal(execCopies, 0, 'Clipboard API 等待期间撤权，不得执行 execCommand 降级');
// 服务端已收下的反馈：提交途中关掉重开面板，仍要记到本设备，但旧结果不回写新面板。
state.allowNsfw = true;
report.openReportDialog({ source: 'global' });
feedbackResponse = deferred();
const previousReport = rendered;
const accepted = rendered.submit(fields);
report.openReportDialog({ source: 'global' });
await previousReport.submit(fields);
assert.equal(requests, 2, '旧会话不能使用新表单的上下文发请求');
feedbackResponse.resolve({ ok: true, status: 200, json: async () => ({ ok: true, id: 'fb-late' }) });
assert.equal(await accepted, undefined);
assert.deepEqual(Object.keys(ownedFeedback[0]).sort(), ['createdAt', 'id']);
assert.deepEqual(ownedFeedback.map(record => record.id), ['fb-late']);
assert.equal(messages.length, 0, '失效的提交和复制不得显示成功');

delete globalThis.__atlasAccessRuntime;
console.log('atlas access runtime: all tests passed');

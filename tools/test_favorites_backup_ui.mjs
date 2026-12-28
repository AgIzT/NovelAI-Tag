import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import { SqliteD1, readMigrations } from './sqlite-d1-test-harness.mjs';
import { onRequestPost as pickupCreatePost } from '../functions/api/favorites-pickup/index.js';
import { onRequestPost as pickupRedeemPost } from '../functions/api/favorites-pickup/redeem.js';
import * as pickupModule from '../site/assets/app/favorites-pickup.js';
import * as transferModule from '../site/assets/app/favorites-transfer.js';
import * as siteAnalytics from '../site/assets/app/site-analytics.js';
const modules = await loadFavoritesTestModules();
const { core, library, store, backupStore } = modules;
const codexes = [{ id: 'alpha' }];
const backupUrl = new URL('../site/assets/app/favorites-backup.js', import.meta.url);
const source = (await readFile(backupUrl, 'utf8')).replaceAll('import.meta.url', JSON.stringify(backupUrl.href));
const controllerUrl = new URL('../site/assets/app/favorites-backup-controller.js', import.meta.url);
const controllerSource = (await readFile(controllerUrl, 'utf8')).replaceAll('import.meta.url', JSON.stringify(controllerUrl.href));
const entrySource = await readFile(new URL('../site/assets/community/generated/backup.js', import.meta.url), 'utf8');
const runtime = new URL('../site/assets/community/generated/vue-runtime.js', import.meta.url).href;
const html = await readFile(new URL('../site/index.html', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const documents = [];
const originalWarn = console.warn;
const warnings = [];
console.warn = (...args) => warnings.push(args);
class Element {
  constructor(tag = 'div') {
    this.tagName = tag; this.dataset = {}; this.children = []; this.handlers = new Map(); this.attrs = new Map();
    this.textContent = ''; this.value = ''; this.hidden = false; this.disabled = false; this.checked = false; this.files = [];
    this.classList = { contains: () => false }; this.style = {}; this.nodeType = 1;
  }
  addEventListener(type, fn) { const list = this.handlers.get(type) || []; list.push(fn); this.handlers.set(type, list); }
  removeEventListener(type, fn) { this.handlers.set(type, (this.handlers.get(type) || []).filter(item => item !== fn)); }
  async fire(type) {
    const panel = document.nodes.get('favoritesBackupPanel');
    for (const fn of this.handlers.get(type) || []) {
      await fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
    }
    // 真实 Vue 事件把 Promise 交给错误处理，等面板的忙状态结束。
    for (let i = 0; i < 120 && panel.getAttribute('aria-busy') === 'true'; i++) await tick();
  }
  get id() { return this.attrs.get('id'); }
  set id(id) { this.attrs.set('id', id); if (id) document.nodes.set(id, this); }
  setAttribute(key, value) {
    this.attrs.set(key, String(value));
    if (key === 'id') this.id = value;
    if (key.startsWith('data-')) this.dataset[key.slice(5)] = String(value);
  }
  removeAttribute(key) { this.attrs.delete(key); }
  toggleAttribute(key, enabled) { if (enabled) this.setAttribute(key, ''); else this.removeAttribute(key); }
  insertBefore(node, before) {
    const i = this.children.indexOf(before);
    this.children.splice(i < 0 ? this.children.length : i, 0, node);
    node.parentNode = this;
    if (node.tagName === 'input' && ['merge', 'replace'].includes(node.value)) document.modes.push(node);
  }
  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    node.parentNode = null;
  }
  get nextSibling() {
    const siblings = this.parentNode?.children || [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  getAttribute(key) { return this.attrs.get(key); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  focus() { document.activeElement = this; }
  scrollIntoView() { this.scrolledIntoView = true; }
  remove() {}
  click() { if (this.tagName === 'a') document.downloads.push({ href: this.href, name: this.download }); }
}
function dom() {
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const trigger = new Element('button');
  const modes = [];
  const panel = nodes.get('favoritesBackupPanel');
  const dialog = new Element(); dialog.children = [new Element(), nodes.get('favoritesReplaceConfirm')];
  panel.querySelectorAll = () => modes;
  const feedback = new Element();
  panel.querySelector = selector => selector.startsWith('#') ? nodes.get(selector.slice(1)) :
    selector === '.favorites-backup-footer' ? feedback : dialog;
  for (const id of ['favoritesBackupPanel', 'favoritesReplaceConfirm']) nodes.get(id).hidden = true;
  const documentApi = {
    nodes, trigger, modes, downloads: [], body: new Element('body'), activeElement: trigger,
    createTextNode: () => new Element(), createComment: () => new Element(),
    getElementById: id => nodes.get(id), querySelectorAll: () => [trigger], createElement: tag => new Element(tag),
  };
  documents.push(documentApi);
  return documentApi;
}
let sequence = 0;
async function setup(initialLibrary, localEdition = false, overrides = {}) {
  const values = new Map([['community-favorites-v1', '["community-before"]']]);
  if (initialLibrary !== undefined) values.set(library.FAVORITES_LIBRARY_STORAGE_KEY, typeof initialLibrary === 'string' ? initialLibrary : JSON.stringify(initialLibrary));
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  globalThis.localStorage = storage;
  globalThis.document = dom();
  globalThis.window = Object.assign(new Element(), { setTimeout, location: { origin: 'https://test.example' }, dispatchEvent() {} });
  const currentDoc = document;
  const blobs = new Map();
  URL.createObjectURL = blob => { const id = 'blob:' + blobs.size; blobs.set(id, blob); return id; };
  URL.revokeObjectURL = () => {};
  globalThis.CustomEvent = class { constructor(type, { detail }) { this.type = type; this.detail = detail; } };
  const libraryStore = store.createLibraryStore({ getStorage: () => storage, getLocks: () => null, eventTarget: null, getCodexes: () => codexes });
  const adapter = backupStore.createFavoritesBackupStore(libraryStore);
  globalThis.__backupUiModules = {
    './vue-panel.js': await import('../site/assets/app/vue-panel.js'),
    './page-version.js': { toastLoadFailure() {} },
    './site-analytics.js': siteAnalytics,
    './lazy-styles.js': { isFavoritesBackupStylesReady: () => true, loadFavoritesBackupStyles: async () => true },
    './feedback.js': { toast() {} },
    './favorites-backup-core.js': core,
    './favorites-library-core.js': library,
    './favorites-backup-store.js': { ...backupStore, readLibraryFavorites: options => adapter.readCurrent({ ...options, storage }), restoreLibraryFavorites: options => adapter.restore({ ...options, storage }) },
    './modal.js': {
      configureMask: (panel, options) => Object.assign(panel, options),
      openMask: panel => { panel.hidden = false; panel.onOpen(); },
      closeMask: panel => { panel.hidden = true; panel.onClose?.(); }, trapFocus() {}, bindBackdropDismiss() {},
    },
    './browser-history.js': {
      closeHistoryLayer: () => false, forgetHistoryLayer() {}, discardHistoryLayer() {}, openHistoryLayer() {}, registerHistoryLayer() {},
      isRestoringHistory: () => false, topHistoryLayerId: () => '', goBackFrom: () => false,
    },
    './favorites-origin-migration.js': { setupFavoritesOriginMigration() {} },
    '../data-source.js': { fetchDataJson: async () => codexes },
    './ui-language.js': await import('../site/assets/app/ui-language.js'),
    './favorites-transfer.js': transferModule,
    './favorites-pickup.js': pickupModule,
    './clipboard.js': { writeClipboardText: async () => ({ ok: true }) },
    './clipboard-fallback.js': { showClipboardFallback: () => false },
    './ui-motion.js': { shakeInvalid() {} },
    ...overrides,
  };
  const rewrite = code => code.replace(/import\s*\{([\s\S]*?)\}\s*from\s*'([^']+)';/g,
    (_, imports, path) => 'const {' + imports.replace(/\s+as\s+/g, ': ') + '} = globalThis.__backupUiModules[' + JSON.stringify(path) + '];');
  const inline = code => 'data:text/javascript;base64,' + Buffer.from(code + '\n//' + sequence++).toString('base64');
  // 使用真实的预编译组件与共享 Vue，只有浏览器外壳和存储替换为内存夹具。
  const entry = entrySource.replace('"../../app/ui-language.js"', JSON.stringify(new URL('../site/assets/app/ui-language.js',import.meta.url).href)).replace('"./vue-runtime.js"', JSON.stringify(runtime))
    .replace('"../../app/favorites-backup-controller.js"', JSON.stringify(inline(rewrite(controllerSource))));
  const rewritten = rewrite(source)
    .replace("import('../community/generated/backup.js')", 'import(' + JSON.stringify(inline(entry)) + ')');
  assert.doesNotMatch(rewritten, /^import /m);
  const ui = await import(inline(rewritten));
  ui.setupFavoritesBackup({ getCodexes: async () => codexes, localEdition });
  await tick();
  await currentDoc.trigger.fire('click');
  const waitIdle = async () => { for (let n = 0; n < 100 && currentDoc.nodes.get('favoritesBackupPanel').getAttribute('aria-busy') === 'true'; n++) await tick(); };
  return { storage, doc: currentDoc, libraryStore, blobs, waitIdle, async importText(text) { currentDoc.nodes.get('favoritesImportText').value = text; await currentDoc.nodes.get('favoritesImportTextBtn').fire('click'); } };
}
const make = keys => library.migrateV1Favorites(keys, { codexes });

// 返回覆盖确认，改用合并后再前进，不能恢复一个没有确认窗口的历史层。
{
  const discarded = [];
  let layer;
  const ctx = await setup(make(['alpha:a']), false, {
    './browser-history.js': {
      closeHistoryLayer: () => false, forgetHistoryLayer() {}, openHistoryLayer() {},
      registerHistoryLayer(id, handlers) { if (id === 'favorites-replace-confirm') layer = handlers; },
      discardHistoryLayer(id) { discarded.push(id); },
      isRestoringHistory: () => false, topHistoryLayerId: () => '', goBackFrom: () => false,
    },
  });
  await ctx.importText(backupStore.serializeLibraryFavorites({ library: make(['alpha:b']), codexes }));
  const choose = async i => {
    ctx.doc.modes[0].checked = i === 0;
    ctx.doc.modes[1].checked = i === 1;
    await ctx.doc.modes[i].fire('change');
  };
  await choose(1);
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  assert.ok(layer.isOpen());
  layer.close();
  layer.open();
  assert.ok(layer.isOpen(), '有效的确认仍可正常前进');
  layer.close();
  await choose(0);
  layer.open();
  assert.equal(layer.isOpen(), false);
  assert.deepEqual(discarded, ['favorites-replace-confirm']);
  assert.ok(!library.libraryKeys(ctx.libraryStore.librarySnapshot()).includes('alpha:b'));
}

// 只读计数命中也要拿锁。锁排队中原文、书目别名、迁移记账变化时不得复用。
{
  const key = library.FAVORITES_LIBRARY_STORAGE_KEY;
  const marker = store.COMMUNITY_MIGRATION_STORAGE_KEY;
  const index = [{ id: 'alpha' }];
  const doc = make(Array.from({ length: 600 }, (_, i) => 'alpha:k' + i));
  Object.assign(doc, { migratedFrom: 'v1', communityMigrated: true, presetsSeeded: 1 });
  const raw = JSON.stringify(doc);
  const values = new Map([[key, raw], [marker, '1']]);
  let reads = 0, inside = false, beforeLock = null, denied = false;
  const storage = {
    getItem(k) {
      if (k === key && inside) reads++;
      if (denied && k === key) throw new Error('Storage denied');
      return values.get(k) ?? null;
    },
    setItem(k, v) { values.set(k, v); },
    removeItem(k) { values.delete(k); },
  };
  const locks = { async request(id, options, callback) {
    beforeLock?.();
    beforeLock = null;
    inside = true;
    try { return await callback(); } finally { inside = false; }
  } };
  const live = store.createLibraryStore({ getStorage: () => storage, getLocks: () => locks,
    eventTarget: null, getCodexes: () => index });
  const adapter = backupStore.createFavoritesBackupStore(live);
  const counts = () => adapter.readCurrent({ codexes: index, countsOnly: true });
  const first = (await adapter.readCurrent({ codexes: index })).library;
  const before = reads;
  assert.equal((await counts()).library, first);
  assert.equal(reads, before + 1);
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.items[0]));
  // JSON 的对象键顺序和空白不改变已核对的内容，数组顺序和备注需要完整比对。
  const reordered = { items: doc.items, ...doc };
  values.set(key, JSON.stringify(reordered, null, 1));
  assert.equal((await counts()).library, first);
  values.set(key, raw);
  const full = (await adapter.readCurrent({ codexes: index })).library;
  assert.notEqual(full, first, 'export and preview must re-read and normalize');
  assert.equal(values.get(key), raw);
  beforeLock = () => values.set(key, raw.replace('alpha:k0', 'alpha:m0'));
  const changed = await counts();
  assert.equal(changed.atlasKeys[0], 'alpha:m0');
  assert.notEqual(changed.library, full);
  const edited = JSON.parse(values.get(key));
  edited.items[2].note = 'changed in another tab';
  values.set(key, JSON.stringify(edited));
  assert.equal((await counts()).library.items[2].note, edited.items[2].note);
  index[0].entryAliases = { m0: 'k1' };
  assert.equal((await counts()).atlasKeys.length, 599);
  values.delete(marker);
  await counts();
  assert.equal(values.get(marker), '1');
  const latest = (await counts()).library;
  assert.equal((await counts()).library, latest);
  denied = true;
  await assert.rejects(counts(), e => e.details?.reason === 'storage');
  denied = false;
  values.set(key, '{damaged');
  await assert.rejects(counts(), e => e.code === 'CORRUPT');
  assert.equal(values.get(key), '{damaged');
  values.delete(key);
  assert.equal((await counts()).atlasKeys.length, 0);
}

// 取件码走真实前端模块与真实 Functions 处理器，D1 用 node:sqlite 模拟。
const PICKUP_ORIGIN = 'https://test.example';
const pickupMigration = await readMigrations('0001_community_likes.sql', '0002_engagement_tombstones.sql', '0003_favorites_pickup.sql');
const pickupEnv = { FAVORITES_PICKUP_ENABLED: 'true', RATE_LIMIT_SALT: 'ui-salt', COMMUNITY_DB: new SqliteD1(pickupMigration) };
const pickupRequests = [];
globalThis.fetch = async (url, init = {}) => {
  pickupRequests.push(url);
  const request = new Request(PICKUP_ORIGIN + url, {
    method: init.method,
    headers: { ...init.headers, origin: PICKUP_ORIGIN, 'cf-connecting-ip': '192.0.2.10' },
    body: init.body,
  });
  const handler = url === '/api/favorites-pickup/redeem' ? pickupRedeemPost : pickupCreatePost;
  return handler({ env: pickupEnv, request });
};
const serialize = value => backupStore.serializeLibraryFavorites({ library: value, codexes, communityIds: ['community-before'] });

async function installPreviewWorker({ delayFirst = false, fail = false } = {}) {
  const workerScript = await readFile(new URL('../site/assets/app/favorites-preview-worker.js', import.meta.url), 'utf8');
  const start = new Function('self', 'parseLibraryBackup', 'previewLibraryRestore',
    workerScript.replace(/^import .*$/m, ''));
  const worker = { opened: 0, closed: 0 };
  globalThis.Worker = class {
    constructor(url, opts) {
      assert.equal(opts.type, 'module');
      assert.ok(url.href.endsWith('/favorites-preview-worker.js'));
      const channel = { postMessage: data => this.onmessage({ data: structuredClone(data) }) };
      start(channel, library.parseLibraryBackup, library.previewLibraryRestore);
      this.run = channel.onmessage;
    }
    postMessage(payload) {
      worker.opened++;
      if (fail) { this.onerror({ preventDefault() {} }); return; }
      const message = { data: structuredClone(payload) };
      if (delayFirst && worker.opened === 1) worker.resume = () => this.run(message);
      else queueMicrotask(() => this.run(message));
    }
    terminate() { worker.closed++; }
  };
  return worker;
}

// 在后台预览持有旧快照时，另一标签页删掉一条；返回的摘要和按钮都必须反映新状态。
{
  const current = { ...make(Array.from({ length: 500 }, (_, i) => 'alpha:item-' + i)),
    communityMigrated: true, presetsSeeded: 1 };
  const ctx = await setup(current);
  const worker = await installPreviewWorker({ delayFirst: true });
  try {
    const importing = ctx.importText(backupStore.serializeLibraryFavorites({ library: current, codexes }));
    await tick();
    assert.equal(typeof worker.resume, 'function');
    const key = library.FAVORITES_LIBRARY_STORAGE_KEY;
    ctx.storage.setItem(key, JSON.stringify({ ...current, items: current.items.slice(1) }));
    for (const fn of window.handlers.get('storage')) fn({ key, storageArea: ctx.storage });
    await tick();
    assert.equal(ctx.doc.nodes.get('favoritesCurrentAtlas').textContent, '499');
    worker.resume();
    await importing;
    await ctx.waitIdle();
    const restore = ctx.doc.nodes.get('favoritesRestoreBtn');
    assert.equal(restore.disabled, false, '另一页删掉的条目需要允许合并恢复');
    assert.equal(worker.opened, worker.closed);
    await restore.fire('click');
    await ctx.waitIdle();
    assert.deepEqual(library.libraryKeys(ctx.libraryStore.librarySnapshot()).sort(), library.libraryKeys(current).sort());
  } finally { delete globalThis.Worker; }
}

// 同一份超过 2 MiB 的 V2 文件走真实按钮、Worker 预览或离线版降级路径。
// 合并超本机容量时不能替用户切到覆盖，取消后保留原库，确认后仍保留离线版的社区项。
for (const localEdition of [false, true]) {
  const source = { ...make(Array.from({ length: 100 }, (_, i) => 'alpha:large-' + i)),
    communityMigrated: true, presetsSeeded: 1 };
  const folder = library.createFolder(source, '大库');
  library.setFolderMembership(source, ['alpha:large-0'], folder.id, true);
  const limit = library.FAVORITES_LIBRARY_LIMITS.maxBytes;
  source.items[0].note = '字'.repeat(Math.floor((limit - Buffer.byteLength(JSON.stringify(source)) - 800) / 3));
  const sender = await setup(source, localEdition);
  const send = id => sender.doc.nodes.get(id).fire('click');
  const requests = pickupRequests.length;
  for (const button of localEdition ? ['favoritesExportTextBtn'] : ['favoritesExportTextBtn', 'favoritesPickupCreateBtn']) {
    await send(button);
    assert.match(sender.doc.nodes.get('favoritesBackupError').textContent, /2 MB.*导出 JSON/);
    assert.equal(pickupRequests.length, requests, '超限内容不上传');
  }
  await send('favoritesExportBtn');
  const blob = sender.blobs.get(sender.doc.downloads[0].href);
  assert.ok(blob.size > limit && blob.size <= core.FAVORITES_BACKUP_LIMITS.maxFileBytes);
  const target = make(['alpha:before']);
  target.items[0].note = '旧'.repeat(800);
  const ctx = await setup(target, localEdition);
  const node = id => ctx.doc.nodes.get(id);
  const stored = () => ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY);
  const before = stored();
  await ctx.importText(await blob.text());
  assert.match(node('favoritesBackupError').textContent, /2 MB.*JSON/);
  const file = node('favoritesImportFile');
  let reads = 0;
  file.files = [{ size: core.FAVORITES_BACKUP_LIMITS.maxFileBytes + 1, text: () => { reads++; } }];
  await file.fire('change');
  assert.equal(reads, 0, '选中文件时先核对字节数');
  assert.match(node('favoritesBackupError').textContent, /3 MB/);
  const worker = await installPreviewWorker({ fail: localEdition });
  try {
    file.files = [new File([blob], 'large.json')];
    await file.fire('change');
    assert.equal(worker.opened, 1);
    assert.equal(worker.closed, 1);
    assert.match(node('favoritesBackupError').textContent, /合并.*本机收藏.*2 MB/);
    assert.ok(node('favoritesRestoreBtn').disabled);
    assert.equal(stored(), before);
    ctx.doc.modes[0].checked = false;
    ctx.doc.modes[1].checked = true;
    await ctx.doc.modes[1].fire('change');
    assert.equal(node('favoritesRestoreBtn').disabled, false);
    await node('favoritesRestoreBtn').fire('click');
    assert.equal(ctx.doc.activeElement, node('favoritesReplaceBack'));
    await node('favoritesReplaceBack').fire('click');
    assert.equal(stored(), before);
    await node('favoritesRestoreBtn').fire('click');
    await node('favoritesReplaceConfirmBtn').fire('click');
    const doc = JSON.parse(stored());
    assert.equal(doc.libraryId, JSON.parse(before).libraryId);
    assert.equal(doc.items.length, localEdition ? 101 : 100);
    assert.equal(doc.items.some(item => item.key === 'community:community-before'), localEdition);
    assert.ok(doc.items.find(item => item.key === 'alpha:large-0')?.note === source.items[0].note);
    assert.deepEqual(doc.memberships, source.memberships);
  } finally { delete globalThis.Worker; }
}

// Android 返回经对话框生命周期关闭；晚到的文件不能回写已关闭或重新打开的面板。
{
  const ctx = await setup(make(['alpha:a']));
  const panel = ctx.doc.nodes.get('favoritesBackupPanel');
  const file = ctx.doc.nodes.get('favoritesImportFile');
  let done;
  file.files = [{ name: 'slow.json', size: 420, text: () => new Promise(resolve => { done = resolve; }) }];
  const pending = file.fire('change');
  assert.equal(panel.getAttribute('aria-busy'), 'true');
  panel.onClose();
  assert.equal(panel.getAttribute('aria-busy'), 'false');
  await ctx.doc.trigger.fire('click');
  done(serialize(make(['alpha:b'])));
  await pending;
  assert.equal(ctx.doc.nodes.get('favoritesImportPreview').hidden, true);
}

// 空夹也可导出；真正的点击处理器生成 V2 文件。
{
  const empty = make([]); library.createFolder(empty, '空夹');
  const ctx = await setup(empty);
  assert.equal(ctx.doc.nodes.get('favoritesExportBtn').disabled, false);
  await ctx.doc.nodes.get('favoritesExportBtn').fire('click');
  const exported = JSON.parse(await ctx.blobs.get(ctx.doc.downloads[0].href).text());
  assert.equal(exported.version, 2);
  assert.equal(exported.folders[0].name, '空夹');
}

// 条目没新增，单纯归类变化也能从真实面板确认恢复。
{
  const current = make(['alpha:a']);
  const incoming = structuredClone(current); const folder = library.createFolder(incoming, '画风');
  library.setFolderMembership(incoming, ['alpha:a'], folder.id, true);
  const ctx = await setup(current);
  await ctx.importText(serialize(incoming));
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, false);
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click'); await ctx.waitIdle();
  assert.equal(ctx.libraryStore.librarySnapshot().memberships.length, 1);
  await ctx.importText(serialize(incoming));
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, true, '重复恢复应显示一致');
}

// 损坏库可下载原字节，原始数据未导出前不能覆盖；正常确认后恢复 V2。
{
  const broken = '{not-json';
  const ctx = await setup(broken);
  assert.equal(ctx.doc.nodes.get('favoritesCurrentAtlas').textContent, '无法读取');
  assert.equal(ctx.doc.nodes.get('favoritesExportBtn').textContent, '导出当前原始数据');
  await ctx.importText(serialize(make(['alpha:recovered'])));
  assert.equal(ctx.doc.modes[0].disabled, true);
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, true);
  await ctx.doc.nodes.get('favoritesExportBtn').fire('click');
  const exported = JSON.parse(await ctx.blobs.get(ctx.doc.downloads[0].href).text());
  assert.equal(exported.libraryRaw, broken);
  assert.equal(exported.communityRaw, '["community-before"]');
  assert.throws(() => library.parseLibraryBackup(JSON.stringify(exported)), error => error.code === 'INVALID_FORMAT');
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, false);
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  assert.equal(ctx.doc.nodes.get('favoritesReplaceConfirm').hidden, false);
  assert.equal(ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY), broken);
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.deepEqual(library.libraryKeys(ctx.libraryStore.librarySnapshot()), ['alpha:recovered', 'community:community-before']);
}
// 合并超收藏夹上限时，覆盖计划仍能独立检查和使用。
{
  const current = make(['alpha:a']);
  for (let n = 0; n < 100; n++) library.createFolder(current, '夹' + n);
  const incoming = make(['alpha:a']); library.createFolder(incoming, '另一个夹');
  const ctx = await setup(current);
  await ctx.importText(serialize(incoming));
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, true);
  assert.match(ctx.doc.nodes.get('favoritesBackupError').textContent, /100/);
  ctx.doc.modes[0].checked = false; ctx.doc.modes[1].checked = true;
  await ctx.doc.modes[1].fire('change');
  assert.equal(ctx.doc.nodes.get('favoritesRestoreBtn').disabled, false);
}

// 确认窗口打开后另一页修复数据，旧救援确认不得覆盖这份新数据。
{
  const ctx = await setup('{broken');
  await ctx.importText(serialize(make(['alpha:backup'])));
  await ctx.doc.nodes.get('favoritesExportBtn').fire('click');
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  const repaired = JSON.stringify({ ...make(['alpha:newer']), migratedFrom: 'v1', communityMigrated: true, presetsSeeded: 1 });
  ctx.storage.setItem(library.FAVORITES_LIBRARY_STORAGE_KEY, repaired);
  // 真正的 storage 事件会触发重新读取，并把页面从损坏态改为正常态。
  for (const handler of window.handlers.get('storage') || []) handler({ storageArea: ctx.storage, key: library.FAVORITES_LIBRARY_STORAGE_KEY });
  await tick();
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.equal(ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY), repaired);
  assert.match(ctx.doc.nodes.get('favoritesBackupError').textContent, /已改变/);
}
// 本地版的普通备份与原始数据导出都不带共创收藏，恢复也保留同源共创原值。
{
  const ctx = await setup(make(['alpha:a']), true);
  await ctx.doc.nodes.get('favoritesExportBtn').fire('click');
  const exported = JSON.parse(await ctx.blobs.get(ctx.doc.downloads[0].href).text());
  assert.deepEqual(exported.favorites.community, []);
  assert.ok(exported.favorites.atlas.every(item => item.codexId !== 'community'));
  const broken = await setup('{local-broken', true);
  await broken.doc.nodes.get('favoritesExportBtn').fire('click');
  const recovery = JSON.parse(await broken.blobs.get(broken.doc.downloads[0].href).text());
  assert.equal(recovery.communityRaw, null);
}
// 离线版空备份保留社区项，但仍须明确提示会清空全部本地收藏，成功后本地数为 0。
{
  const ctx = await setup(make(['alpha:a']), true);
  await ctx.importText(serialize(make([])));
  ctx.doc.modes[0].checked = false; ctx.doc.modes[1].checked = true;
  await ctx.doc.modes[1].fire('change');
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  assert.match(ctx.doc.nodes.get('favoritesReplaceMessage').textContent, /清空全部本地法典收藏/);
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.match(ctx.doc.nodes.get('favoritesBackupStatus').textContent, /本地法典收藏 0 条/);
  assert.deepEqual(library.libraryKeys(ctx.libraryStore.librarySnapshot()), ['community:community-before']);
}
// 取件码往返：A 设备生成，B 设备取件后走同一套预览与合并；同码不能再取。
{
  const sender = await setup(make(['alpha:a', 'alpha:b']));
  assert.equal(sender.doc.nodes.get('favoritesPickupCreateBtn').disabled, false);
  assert.equal(sender.doc.nodes.get('favoritesPickupResult').hidden, true);
  await sender.doc.nodes.get('favoritesPickupCreateBtn').fire('click'); await sender.waitIdle();
  const code = sender.doc.nodes.get('favoritesPickupCode').textContent;
  assert.match(code, /^[23456789A-HJ-NP-Z]{4}-[23456789A-HJ-NP-Z]{4}$/);
  assert.equal(sender.doc.nodes.get('favoritesPickupResult').hidden, false);
  assert.match(sender.doc.nodes.get('favoritesPickupExpiry').textContent, /^\d{2}:\d{2} 前有效$/);
  assert.equal(sender.doc.nodes.get('favoritesBackupStatus').textContent, '取件码已生成：收藏 3 条，收藏夹 5 个。');
  const stored = pickupEnv.COMMUNITY_DB.rows('SELECT payload FROM favorites_pickups');
  assert.equal(stored.length, 1);
  assert.ok(stored[0].payload.startsWith('NAITAG1.'), '上传的是压缩后的迁移文本');

  const receiver = await setup(make(['alpha:c']));
  receiver.doc.nodes.get('favoritesPickupInput').value = code.toLowerCase().replace('-', ' ');
  await receiver.doc.nodes.get('favoritesPickupRedeemBtn').fire('click'); await receiver.waitIdle();
  assert.equal(receiver.doc.nodes.get('favoritesBackupError').textContent, '');
  assert.equal(receiver.doc.nodes.get('favoritesImportPreview').hidden, false);
  assert.equal(receiver.doc.nodes.get('favoritesImportPreview').scrolledIntoView, true, '取件码在顶部，预览要被带进视野');
  assert.equal(receiver.doc.nodes.get('favoritesPickupInput').value, '');
  assert.equal(receiver.doc.nodes.get('favoritesRestoreBtn').disabled, false);
  await receiver.doc.nodes.get('favoritesRestoreBtn').fire('click'); await receiver.waitIdle();
  assert.deepEqual(library.libraryKeys(receiver.libraryStore.librarySnapshot()).sort(), ['alpha:a', 'alpha:b', 'alpha:c', 'community:community-before']);
  assert.equal(pickupEnv.COMMUNITY_DB.rows('SELECT id FROM favorites_pickups').length, 0, '取件后服务端即删除');

  const late = await setup(make([]));
  late.doc.nodes.get('favoritesPickupInput').value = code;
  await late.doc.nodes.get('favoritesPickupRedeemBtn').fire('click'); await late.waitIdle();
  assert.match(late.doc.nodes.get('favoritesBackupError').textContent, /已被取用，在原设备重新生成/);
  assert.equal(late.doc.nodes.get('favoritesImportPreview').hidden, true);
}

// 同源换号后，旧取件码、粘贴内容和恢复确认均不可留给下一个账号。
{
  const ctx = await setup(make(['alpha:owner-a']), false, {
    './favorites-pickup.js': { ...pickupModule, createPickup: async () => ({ code: 'TEST-ABCD', expiresAt: Date.now() + 50000 }) },
  });
  const node = id => ctx.doc.nodes.get(id);
  await node('favoritesPickupCreateBtn').fire('click');
  await ctx.importText(serialize(make(['alpha:old-private'])));
  node('favoritesPickupInput').value = 'TEST-ABCD';
  assert.equal(node('favoritesPickupResult').hidden, false);
  assert.equal(node('favoritesImportPreview').hidden, false);
  const key = 'fadian-account-hint';
  ctx.storage.setItem(key, JSON.stringify({ id: 'user-b' }));
  for (const fn of window.handlers.get('storage')) fn({ key, storageArea: ctx.storage });
  await tick();
  assert.equal(node('favoritesPickupResult').hidden, true, '换号时仍可见旧取件码');
  assert.equal(node('favoritesPickupInput').value, '');
  assert.equal(node('favoritesImportPreview').hidden, true);
  assert.equal(node('favoritesImportText').value, '');
  assert.equal(node('favoritesBackupPanel').hidden, true);
  await node('favoritesRestoreBtn').fire('click');
  assert.ok(!library.libraryKeys(ctx.libraryStore.librarySnapshot()).includes('alpha:old-private'));
}

// 同步关联已经换代，storage 事件尚未到达，旧窗口也不能在写锁内合并到另一个账号。
{
  const ctx = await setup(make(['alpha:before']));
  await ctx.importText(serialize(make(['alpha:prior-backup'])));
  const btn = ctx.doc.nodes.get('favoritesRestoreBtn');
  const running = btn.fire('click');
  ctx.storage.setItem(library.FAVORITES_ACCOUNT_SCOPE_KEY, JSON.stringify({ owner: 'new', nonce: 'new' }));
  await running;
  assert.ok(!library.libraryKeys(ctx.libraryStore.librarySnapshot()).includes('alpha:prior-backup'));
}

// 生成取件码的旧请求晚于账号切换返回，不能重新覆盖新窗口。
{
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const ctx = await setup(make(['alpha:before']), false, {
    './favorites-pickup.js': { ...pickupModule, createPickup: async () => {
      started.resolve();
      await release.promise;
      return { code: 'LATE-ABCD', expiresAt: Date.now() + 50000 };
    } },
  });
  const key = 'fadian-account-hint';
  const pending = ctx.doc.nodes.get('favoritesPickupCreateBtn').fire('click');
  await started.promise;
  ctx.storage.setItem(key, JSON.stringify({ id: 'user-b' }));
  for (const fn of window.handlers.get('storage')) fn({ key, storageArea: ctx.storage });
  await ctx.doc.trigger.fire('click');
  release.resolve();
  await pending;
  await tick();
  assert.equal(ctx.doc.nodes.get('favoritesPickupResult').hidden, true);
  assert.ok(!ctx.doc.nodes.get('favoritesPickupCode').textContent.includes('LATE'));
  assert.equal(ctx.doc.nodes.get('favoritesBackupPanel').hidden, false);
}

// 注销超限时还留在原槽位的游客库，导出按钮必须下载完整可读的 V2 备份。
{
  const ctx = await setup(make(['alpha:kept']));
  const guest = make(['alpha:guest']);
  guest.items[0].note = '来自原游客库';
  const folder = library.createFolder(guest, '游客专用夹');
  library.setFolderMembership(guest, ['alpha:guest'], folder.id, true);
  ctx.storage.setItem(library.guestLibraryKey(0), JSON.stringify({ owner: '', library: guest, mirror: null }));
  ctx.storage.setItem(library.GUEST_RECOVERIES_KEY, JSON.stringify([{ index: 0, libraryId: guest.libraryId,
    items: 1, folders: 1, at: new Date().toISOString() }]));
  for (const fn of window.handlers.get('storage')) fn({ key: library.FAVORITES_LIBRARY_STORAGE_KEY, storageArea: ctx.storage });
  await tick();
  const button = ctx.doc.nodes.get('favoritesGuestExport0');
  assert.ok(button, '缺少原游客库导出入口');
  await button.fire('click');
  const raw = await ctx.blobs.get(ctx.doc.downloads[0].href).text();
  const exported = library.parseLibraryBackup(raw, codexes).library;
  assert.equal(exported.items[0].note, '来自原游客库');
  assert.equal(exported.memberships[0].folderId, folder.id);
  assert.ok(!library.libraryKeys(ctx.libraryStore.librarySnapshot()).includes('alpha:guest'));
}

// 可否生成与「复制迁移文本」同一判定；码格式不对在本地拦下，不发请求；服务不可用给出兜底提示。
{
  const empty = await setup(make([]));
  assert.equal(empty.doc.nodes.get('favoritesPickupCreateBtn').dataset.empty, empty.doc.nodes.get('favoritesExportTextBtn').dataset.empty);
  const before = pickupRequests.length;
  empty.doc.nodes.get('favoritesPickupInput').value = 'abc';
  await empty.doc.nodes.get('favoritesPickupRedeemBtn').fire('click'); await empty.waitIdle();
  assert.match(empty.doc.nodes.get('favoritesBackupError').textContent, /8 位/);
  assert.equal(pickupRequests.length, before);

  pickupEnv.FAVORITES_PICKUP_ENABLED = 'false';
  try {
    const off = await setup(make(['alpha:a']));
    await off.doc.nodes.get('favoritesPickupCreateBtn').fire('click'); await off.waitIdle();
    assert.match(off.doc.nodes.get('favoritesBackupError').textContent, /取件码服务不可用，改用「复制迁移文本」或「导出 JSON」/);
    assert.equal(off.doc.nodes.get('favoritesPickupResult').hidden, true);
  } finally {
    pickupEnv.FAVORITES_PICKUP_ENABLED = 'true';
  }
}

// 文件和取件码都走相同覆盖确认；过期确认只更新预案，第二次点击才提交。
for (const inputKind of ['file', 'pickup']) {
  let code;
  if (inputKind === 'pickup') {
    const sender = await setup(make(['alpha:keep']));
    await sender.doc.nodes.get('favoritesPickupCreateBtn').fire('click'); await sender.waitIdle();
    code = sender.doc.nodes.get('favoritesPickupCode').textContent;
  }
  const ctx = await setup(make(['alpha:keep', 'alpha:old']));
  if (inputKind === 'file') {
    const text = serialize(make(['alpha:keep']));
    ctx.doc.nodes.get('favoritesImportFile').files = [{ name: '覆盖测试.json', size: Buffer.byteLength(text), text: async () => text }];
    await ctx.doc.nodes.get('favoritesImportFile').fire('change'); await ctx.waitIdle();
  } else {
    ctx.doc.nodes.get('favoritesPickupInput').value = code;
    await ctx.doc.nodes.get('favoritesPickupRedeemBtn').fire('click'); await ctx.waitIdle();
  }
  ctx.doc.modes[0].checked = false; ctx.doc.modes[1].checked = true;
  await ctx.doc.modes[1].fire('change');
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  assert.match(ctx.doc.nodes.get('favoritesReplaceMessage').textContent, /1 条收藏/);
  const other = store.createLibraryStore({ getStorage: () => ctx.storage, getLocks: () => null,
    eventTarget: null, getCodexes: () => codexes });
  assert.equal((await other.commitLibrary(draft => library.addLibraryItem(draft, 'alpha:new'), { silent: true })).ok, true);
  const before = ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY);
  const memoryBefore = ctx.libraryStore.librarySnapshot();
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.equal(ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY), before);
  assert.deepEqual(ctx.libraryStore.librarySnapshot(), memoryBefore);
  assert.equal(ctx.doc.nodes.get('favoritesReplaceConfirm').hidden, false);
  assert.match(ctx.doc.nodes.get('favoritesReplaceMessage').textContent, /2 条收藏/);
  assert.match(ctx.doc.nodes.get('favoritesBackupError').textContent, /覆盖范围已更新.*再确认一次/);
  assert.doesNotMatch(ctx.doc.nodes.get('favoritesBackupStatus').textContent, /覆盖完成/);
  assert.equal(ctx.doc.nodes.get('favoritesReplaceConfirmBtn').disabled, false);
  // 排队的跨页读取可以晚于拒写完成；自动刷新不得抹掉需要重新确认的提示。
  for (const handler of window.handlers.get('storage') || []) {
    handler({ storageArea: ctx.storage, key: library.FAVORITES_LIBRARY_STORAGE_KEY });
  }
  await tick(); await tick();
  assert.match(ctx.doc.nodes.get('favoritesBackupError').textContent, /覆盖范围已更新.*再确认一次/);
  assert.equal(ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY), before);
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.deepEqual(library.libraryKeys(ctx.libraryStore.librarySnapshot()), ['alpha:keep', 'community:community-before']);
  assert.equal(ctx.doc.nodes.get('favoritesReplaceConfirm').hidden, true);
  assert.match(ctx.doc.nodes.get('favoritesBackupStatus').textContent, /覆盖完成/);
}

// 损坏库原文发生变化时，仍保留已导出的精确原文门，不会变成普通覆盖。
{
  const ctx = await setup('{broken-stable');
  await ctx.importText(backupStore.serializeLibraryFavorites({ library: make(['alpha:recovered']), codexes }));
  await ctx.doc.nodes.get('favoritesExportBtn').fire('click');
  await ctx.doc.nodes.get('favoritesRestoreBtn').fire('click');
  ctx.storage.setItem(core.COMMUNITY_FAVORITES_STORAGE_KEY, '["community-later"]');
  ctx.storage.setItem(library.FAVORITES_LIBRARY_STORAGE_KEY, '{broken-changed');
  await ctx.doc.nodes.get('favoritesReplaceConfirmBtn').fire('click'); await ctx.waitIdle();
  assert.equal(ctx.storage.getItem(library.FAVORITES_LIBRARY_STORAGE_KEY), '{broken-changed');
  assert.equal(ctx.storage.getItem(core.COMMUNITY_FAVORITES_STORAGE_KEY), '["community-later"]');
  assert.match(ctx.doc.nodes.get('favoritesBackupError').textContent, /已改变/);
}

// 复制授权迟到或被拒时，已返回的用户不应被手动复制弹层拉回。
{
  let decline;
  const response = new Promise(resolve => { decline = resolve; });
  let invoked;
  const requested = new Promise(resolve => { invoked = resolve; });
  let fallback = 0;
  const ctx = await setup(make(['alpha:a']), false, {
    './clipboard.js': { writeClipboardText: async (_, options) => {
      invoked(options.canWrite);
      return response;
    } },
    './clipboard-fallback.js': { showClipboardFallback: () => { fallback++; return true; } },
  });
  const copying = ctx.doc.nodes.get('favoritesExportTextBtn').fire('click');
  const canWrite = await requested;
  assert.ok(canWrite());
  const panel = ctx.doc.nodes.get('favoritesBackupPanel');
  panel.hidden = true;
  panel.onClose();
  assert.ok(!canWrite());
  decline({ ok: false });
  await copying;
  assert.equal(fallback, 0);
}

// 一次性取件码请求开始后系统返回，迟到的响应不能打开窗口，也不能被下一次打开丢掉。
{
  const source = await setup(make(['alpha:new-item']));
  await source.doc.nodes.get('favoritesPickupCreateBtn').fire('click');
  const code = source.doc.nodes.get('favoritesPickupCode').textContent;
  const target = await setup(make(['alpha:old']));
  const panel = target.doc.nodes.get('favoritesBackupPanel');
  target.doc.nodes.get('favoritesPickupInput').value = code;
  const originalFetch = globalThis.fetch;
  let finish, attempts = 0;
  const gate = new Promise(resolve => { finish = resolve; });
  globalThis.fetch = async (...args) => { attempts++; await gate; return originalFetch(...args); };
  try {
    const button = target.doc.nodes.get('favoritesPickupRedeemBtn');
    const request = button.fire('click');
    const duplicate = button.fire('click');
    assert.equal(panel.getAttribute('aria-busy'), 'true');
    panel.hidden = true;
    panel.onClose();
    finish();
    await Promise.all([request, duplicate]);
    assert.equal(attempts, 1);
    assert.equal(panel.hidden, true);
    await target.doc.trigger.fire('click');
    assert.equal(target.doc.nodes.get('favoritesImportPreview').hidden, false);
    assert.equal(target.doc.nodes.get('favoritesRestoreBtn').disabled, false);
    assert.ok(!target.libraryStore.librarySnapshot().items.some(item => item.key === 'alpha:new-item'));
  } finally {
    finish();
    globalThis.fetch = originalFetch;
  }
}

// 本地版没有后端，不创建取件码控件。
{
  const local = await setup(make(['alpha:a']), true);
  assert.equal(local.doc.nodes.has('favoritesPickupSection'), false, '本地版不挂载取件码区');
}

console.warn = originalWarn;
console.log('favorites backup UI: all tests passed');

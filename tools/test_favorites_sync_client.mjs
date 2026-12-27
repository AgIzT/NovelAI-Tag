import assert from 'node:assert/strict';

import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import {
  advance, freezeClock, handlerFetch, makeAccountEnv, restoreClock, signInAs,
} from './account-test-harness.mjs';
import { onRequestPost as pushPost } from '../functions/api/sync/push.js';
import { onRequestPost as pullPost } from '../functions/api/sync/pull.js';
import { onRequestGet as listGet } from '../functions/api/sync/snapshots/index.js';
import { onRequestGet as dayGet } from '../functions/api/sync/snapshots/[day].js';
import { onRequestGet as meGet } from '../functions/api/account/me.js';
import { readLiveLibrary } from '../functions/_sync.js';
import * as frontAccount from '../site/assets/app/account-client.js';
import * as serverAccount from '../functions/_account.js';
import {
  CLOUD_MIRROR_KEY, PUSH_CHUNK, applyPage, createFavoritesSync, diffLibrary, emptyMirror, noteHash, readMirror,
} from '../site/assets/app/favorites-sync.js';

freezeClock(Date.UTC(2026, 10, 30, 4, 0, 0));
const { library: core, store, backupStore } = await loadFavoritesTestModules();
const codexes = [{ id: 'alpha' }, { id: 'beta' }];
const NOTE_SEPARATOR = '\n\n---\n\n';

class MemoryStorage {
  constructor() { this.values = new Map(); this.failKey = ''; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) {
    if (key === this.failKey) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    this.values.set(key, String(value));
  }
  removeItem(key) { this.values.delete(key); }
}

const ROUTES = [
  { match: path => path === '/api/sync/push', handler: pushPost },
  { match: path => path === '/api/sync/pull', handler: pullPost },
  { match: path => path === '/api/sync/snapshots', handler: listGet },
  { match: path => /^\/api\/sync\/snapshots\/[^/]+$/.test(path), handler: dayGet, params: path => ({ day: path.split('/').pop() }) },
  { match: path => path === '/api/account/me', handler: meGet },
];

// 一台设备：自己的本机存储、收藏库和同步引擎；offline 为 true 时请求失败。
async function device(env, account) {
  const storage = new MemoryStorage();
  const library = store.createLibraryStore({ getStorage: () => storage, getLocks: () => null, eventTarget: null, getCodexes: () => codexes, notify() {} });
  await library.ensureLibrary({ silent: true });
  const self = { storage, library, cookie: account.cookie, userId: account.userId, offline: false, requests: 0 };
  const realFetch = handlerFetch(env, ROUTES, () => self.cookie);
  self.sync = createFavoritesSync({
    store: library, getStorage: () => storage, getLocks: () => null, eventTarget: null, debounceMs: 5,
    fetch: async (...args) => { self.requests += 1; if (self.offline) throw new TypeError('offline'); return realFetch(...args); },
  });
  self.edit = mutator => library.commitLibrary(mutator, { silent: true });
  self.snapshot = () => library.librarySnapshot();
  self.keys = () => self.snapshot().items.map(item => item.key).sort();
  self.folderNames = () => [...self.snapshot().folders].sort((a, b) => a.order - b.order).map(folder => folder.name);
  self.pairs = () => self.snapshot().memberships.map(m => `${m.itemKey}@${self.snapshot().folders.find(f => f.id === m.folderId)?.name}`).sort();
  self.note = key => self.snapshot().items.find(item => item.key === key)?.note;
  return self;
}

const add = (dev, key, note = '') => dev.edit(draft => core.addLibraryItem(draft, key, { codexes, note }));
const remove = (dev, key) => dev.edit(draft => core.removeLibraryItems(draft, [key]));
const folderId = (dev, name) => dev.snapshot().folders.find(folder => folder.name === name)?.id;
const newFolder = (dev, name) => dev.edit(draft => core.createFolder(draft, name));
const file = (dev, key, name) => dev.edit(draft => core.setFolderMembership(draft, [key], folderId(dev, name), true));
const unfile = (dev, key, name) => dev.edit(draft => core.setFolderMembership(draft, [key], folderId(dev, name), false));
const setNote = (dev, key, note) => dev.edit(draft => { draft.items.find(item => item.key === key).note = note; });
const presetNames = ['角色', '画风', '动作', '场景', '素材参考'];
const confirmMerge = async (sync, userId) =>
  sync.link({ userId, mode: 'merge', preview: await sync.previewLink({ userId }) });

// 前端输入整理与服务端逐字一致。
{
  for (const sample of ['  A@B.com ', 'bad', 'x@y.z', '', null, 'a b@c.com', 'Tester@Example.COM']) {
    assert.equal(frontAccount.normalizeEmail(sample), serverAccount.normalizeEmail(sample), String(sample));
  }
  for (const sample of ['123456', ' 123 456 ', '12345', 'abcdef', null]) {
    assert.equal(frontAccount.normalizeCode(sample), serverAccount.normalizeCode(sample), String(sample));
  }
}

// 账号前端：登录写本机标记，401 清掉；错误带服务端的 code。
{
  const storage = new MemoryStorage();
  const fail = status => async () => new Response(JSON.stringify({ ok: false, code: status === 401 ? 'SIGNED_OUT' : 'RATE_LIMITED', error: 'x' }), { status, headers: { 'retry-after': '30' } });
  const okUser = async () => new Response(JSON.stringify({ ok: true, created: true, user: { id: 'u1', emailMasked: 'a***@b.com', createdAt: 1 } }));
  await frontAccount.signIn('a@b.com', '123456', { fetch: okUser, storage });
  assert.equal(frontAccount.readAccountHint(storage).id, 'u1');
  assert.equal(await frontAccount.currentUser({ fetch: fail(401), storage }), null);
  assert.equal(frontAccount.readAccountHint(storage), null);
  await assert.rejects(frontAccount.requestCode('a@b.com', 'login', { fetch: fail(429), storage }), error => error.code === 'RATE_LIMITED' && error.retryAfter === 30);
  await assert.rejects(frontAccount.requestCode('bad', 'login', { fetch: okUser }), error => error.code === 'BAD_EMAIL');
  await assert.rejects(frontAccount.currentUser({ fetch: async () => { throw new TypeError('x'); } }), error => error.code === 'NETWORK');
  await assert.rejects(frontAccount.currentUser({ fetch: async () => new Response('<html>', { status: 404 }) }), error => error.code === 'UNAVAILABLE');
}

// Cookie 已换号，写入新登录提示失败，不保留旧账号提示，也不据此加载暂存库。
for (const silent of [false, true]) {
  const storage = new MemoryStorage();
  storage.setItem(frontAccount.ACCOUNT_HINT_KEY, JSON.stringify({ id: 'previous' }));
  storage.failKey = frontAccount.ACCOUNT_HINT_KEY;
  if (silent) storage.setItem = () => {};
  const fetch = async () => Response.json({ ok: true, user: { id: 'next' } });
  const current = await frontAccount.currentUser({ storage, fetch, getLocks: () => null });
  assert.equal(current.id, 'next');
  assert.notEqual(frontAccount.readAccountHint(storage)?.id, 'previous', '写入提示失败后旧账号仍然可见');
}

// 第一次合并：两台设备各有收藏，按并集合并；预制收藏夹不重复。
const env = makeAccountEnv();
const account = await signInAs(env, 'sync-client@example.com');
const pc = await device(env, account);
const phone = await device(env, { ...account, cookie: (await signInAs(env, 'sync-client@example.com')).cookie });
{
  await add(pc, 'alpha:1', '电脑备注');
  await add(pc, 'alpha:2');
  await file(pc, 'alpha:1', '画风');
  await newFolder(pc, '本周');
  await file(pc, 'alpha:2', '本周');
  await add(phone, 'beta:1');
  await add(phone, 'alpha:2');
  await newFolder(phone, '本周');
  await file(phone, 'beta:1', '本周');

  assert.equal(pc.sync.status().state, 'idle');
  await pc.sync.start({ userId: pc.userId });
  assert.equal(pc.sync.status().state, 'unlinked', '没合并过的设备不上传');
  assert.equal(pc.requests, 0);
  assert.deepEqual(await pc.sync.previewLink({ userId: pc.userId }), { local: 2, cloud: 0, merged: 2, overlap: 0, localOnly: 2, localFolders: 6, cloudFolders: 0, mergedFolders: 6, changedNotes: 0 });
  assert.equal(pc.sync.isLinked(pc.userId), false);
  await assert.rejects(pc.sync.link({ userId: pc.userId }), error => error.code === 'REPLACE_PLAN_CHANGED',
    '空云端也必须先确认本机要上传的收藏');
  await confirmMerge(pc.sync, pc.userId);
  assert.equal(pc.sync.status().state, 'idle');
  assert.equal(pc.sync.status().pending, 0);

  assert.deepEqual(await phone.sync.previewLink({ userId: phone.userId }), { local: 2, cloud: 2, merged: 3, overlap: 1, localOnly: 1, localFolders: 6, cloudFolders: 6, mergedFolders: 6, changedNotes: 0 });
  assert.equal(pc.sync.isLinked(pc.userId), true);
  await confirmMerge(phone.sync, phone.userId);
  await pc.sync.syncNow();
  for (const dev of [pc, phone]) {
    assert.deepEqual(dev.keys(), ['alpha:1', 'alpha:2', 'beta:1']);
    assert.deepEqual(dev.folderNames(), [...presetNames, '本周'], '同名的「本周」合成一个');
    assert.deepEqual(dev.pairs(), ['alpha:1@画风', 'alpha:2@本周', 'beta:1@本周']);
    assert.equal(dev.note('alpha:1'), '电脑备注');
    assert.equal(dev.sync.status().pending, 0);
  }
  const cloud = await readLiveLibrary(env.USER_DB, account.userId);
  assert.equal(cloud.items.length, 3);
  assert.equal(cloud.folders.length, 6);
  assert.equal(cloud.memberships.length, 3);
}

// 镜像不存备注原文。
{
  const raw = pc.storage.getItem(CLOUD_MIRROR_KEY);
  assert.ok(raw && !raw.includes('电脑备注'));
  assert.equal(readMirror(pc.storage).userId, account.userId);
}

// 离线各自增删，联网后：并集、删掉的不回来、归类跟着走。
{
  phone.offline = true;
  await add(pc, 'alpha:3');
  await remove(pc, 'alpha:2');
  await phone.sync.syncNow();
  assert.equal(phone.sync.status().error.code, 'NETWORK');
  await add(phone, 'beta:2');
  await file(phone, 'alpha:2', '画风');
  await remove(phone, 'beta:1');
  await pc.sync.syncNow();
  phone.offline = false;
  await phone.sync.syncNow();
  await pc.sync.syncNow();
  for (const dev of [pc, phone]) {
    assert.deepEqual(dev.keys(), ['alpha:1', 'alpha:3', 'beta:2'], '电脑删的 alpha:2 没有被手机的归类救回来');
    assert.deepEqual(dev.pairs(), ['alpha:1@画风']);
    assert.equal(dev.sync.status().pending, 0);
  }
}

// 备注：两边同时改，两段都留；一边改另一边没动，直接覆盖。
{
  await setNote(pc, 'alpha:3', '电脑写的');
  await setNote(phone, 'alpha:3', '手机写的');
  await pc.sync.syncNow();
  await phone.sync.syncNow();
  await pc.sync.syncNow();
  for (const dev of [pc, phone]) assert.equal(dev.note('alpha:3'), '电脑写的' + NOTE_SEPARATOR + '手机写的');
  await setNote(phone, 'alpha:3', '整理过的备注');
  await phone.sync.syncNow();
  await pc.sync.syncNow();
  assert.equal(pc.note('alpha:3'), '整理过的备注');
  assert.equal(pc.sync.status().pending, 0);
  assert.equal(phone.sync.status().pending, 0);
}

// 收藏夹：重命名、离线各建同名夹、删夹（收藏留着）。
{
  const styleId = folderId(pc, '画风');
  await pc.edit(draft => core.renameFolder(draft, styleId, '画风参考'));
  phone.offline = true;
  await newFolder(phone, '待画');
  await file(phone, 'beta:2', '待画');
  await pc.sync.syncNow();
  await newFolder(pc, '待画');
  await file(pc, 'alpha:3', '待画');
  await pc.sync.syncNow();
  phone.offline = false;
  await phone.sync.syncNow();
  await pc.sync.syncNow();
  for (const dev of [pc, phone]) {
    assert.ok(dev.folderNames().includes('画风参考'));
    assert.equal(dev.folderNames().filter(name => name === '待画').length, 1, '离线各建的同名夹合成一个');
    assert.deepEqual(dev.pairs().filter(pair => pair.endsWith('@待画')), ['alpha:3@待画', 'beta:2@待画']);
  }
  await pc.edit(draft => core.deleteFolder(draft, folderId(pc, '待画')));
  await pc.sync.syncNow();
  await phone.sync.syncNow();
  for (const dev of [pc, phone]) {
    assert.ok(!dev.folderNames().includes('待画'));
    assert.deepEqual(dev.keys(), ['alpha:1', 'alpha:3', 'beta:2'], '删夹不删收藏');
  }
  assert.deepEqual(pc.folderNames(), phone.folderNames(), '两边顺序一致');
}

// 上传途中断网：镜像没更新，下次同步把剩下的补上。
{
  const realFetch = handlerFetch(env, ROUTES, () => pc.cookie);
  let pushes = 0;
  const flaky = createFavoritesSync({
    store: pc.library, getStorage: () => pc.storage, getLocks: () => null, eventTarget: null,
    fetch: async (url, init) => {
      if (String(url).endsWith('/push') && (pushes += 1) === 1) {
        await realFetch(url, init);
        throw new TypeError('connection reset after the server applied it');
      }
      return realFetch(url, init);
    },
  });
  await add(pc, 'beta:3', '断网前');
  await flaky.start({ userId: pc.userId });
  assert.equal(flaky.status().error?.code, 'NETWORK', '服务端已写入，但回复丢了');
  await flaky.syncNow();
  assert.equal(flaky.status().state, 'idle');
  assert.equal(flaky.status().pending, 0);
  await phone.sync.syncNow();
  assert.equal(phone.note('beta:3'), '断网前');
  assert.equal((await readLiveLibrary(env.USER_DB, account.userId)).items.filter(item => item.key === 'beta:3').length, 1, '没有重复');
}

// 「只用云端」必须核对写锁内的实际损失，不能只比较预览时的数量。
{
  const isolated = makeAccountEnv();
  const owner = await signInAs(isolated, 'review@example.com');
  const { userId } = owner;
  const remote = await device(isolated, owner);
  await add(remote, 'alpha:same', '云端');
  await confirmMerge(remote.sync, userId);
  const local = await device(isolated, owner);
  await add(local, 'alpha:same', '本机');
  const replace = preview => local.sync.link({ userId, mode: 'cloud', preview });
  let preview = await local.sync.previewLink({ userId });
  assert.equal(preview.changedNotes, 1);
  async function stale(label) {
    const prior = local.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY);
    await assert.rejects(replace(preview), error => {
      assert.equal(error.code, 'REPLACE_PLAN_CHANGED', label);
      assert.ok(error.preview, label);
      preview = error.preview;
      return true;
    });
    assert.equal(local.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY), prior, label);
    assert.equal(local.storage.getItem(CLOUD_MIRROR_KEY), null, label);
  }
  await setNote(local, 'alpha:same', '第二次输入');
  await stale('重合项只改备注');
  await add(local, 'beta:first');
  await stale('新增条目');
  assert.equal(preview.localOnly, 1);
  await remove(local, 'beta:first');
  await add(local, 'beta:other');
  await stale('数量相同，条目不同');
  await file(local, 'beta:other', '角色');
  await stale('只改归属');
  await local.edit(draft => { draft.folders[0].name = '本机改名'; });
  await stale('只改夹名');
  await setNote(remote, 'alpha:same', '云端新备注');
  await remote.sync.syncNow();
  await stale('云端内容变化');
  // 不触发 storage 事件，模拟另一页恰在确认后抢先写入。
  const peer = store.createLibraryStore({ getStorage: () => local.storage, getLocks: () => null,
    eventTarget: null, getCodexes: () => codexes, notify() {} });
  assert.ok((await peer.commitLibrary(draft => core.addLibraryItem(draft, 'alpha:peer', { codexes }))).ok);
  await stale('拿到写锁后才看到另一页新增');
  assert.equal(preview.localOnly, 2);
  await assert.rejects(replace(undefined), error => error.code === 'REPLACE_PLAN_CHANGED');
  await replace(preview);
  assert.deepEqual(local.keys(), ['alpha:same']);
  assert.equal(local.note('alpha:same'), '云端新备注');
}

// 换账号：镜像按账号区分；另一个账号要重新合并，不串收藏。
{
  const other = await signInAs(env, 'another@example.com');
  const shared = await device(env, other);
  await add(shared, 'beta:9');
  await confirmMerge(shared.sync, other.userId);
  const oldAccountPreview = await shared.sync.previewLink({ userId: other.userId });
  shared.cookie = pc.cookie;
  await shared.sync.start({ userId: pc.userId });
  assert.equal(shared.sync.status().state, 'unlinked', '镜像属于另一个账号');
  shared.sync.stop();
  assert.ok(!(await readLiveLibrary(env.USER_DB, account.userId)).items.some(item => item.key === 'beta:9'));

  // 「只用云端」：本机收藏换成云端那份。
  await assert.rejects(shared.sync.link({ userId: pc.userId, mode: 'cloud', preview: oldAccountPreview }),
    error => error.code === 'ACCOUNT_CHANGED');
  assert.deepEqual(shared.keys(), [], '换号后上一个账号的收藏不能出现在新账号的预览');
  assert.equal((await shared.sync.previewLink({ userId: pc.userId })).local, 0);
  await shared.sync.link({ userId: pc.userId, mode: 'cloud', preview: await shared.sync.previewLink({ userId: pc.userId }) });
  assert.deepEqual(shared.keys(), pc.keys());
  assert.deepEqual(shared.folderNames(), pc.folderNames());
  assert.equal(shared.note('alpha:3'), '整理过的备注');
  assert.ok(!(await readLiveLibrary(env.USER_DB, account.userId)).items.some(item => item.key === 'beta:9'));

  // 退出：有没上传的改动时先报告，force 才清。
  shared.offline = true;
  await add(shared, 'beta:10');
  const blocked = await shared.sync.unlink();
  assert.deepEqual(blocked, { ok: false, pending: 1 });
  assert.ok(shared.storage.getItem(CLOUD_MIRROR_KEY));
  assert.deepEqual(await shared.sync.unlink({ force: true }), { ok: true, pending: 1 });
  assert.equal(shared.storage.getItem(CLOUD_MIRROR_KEY), null);
  assert.deepEqual(shared.keys(), [], '账号内容保留在本机，退出切回游客');
  await add(shared, 'beta:guest', '退出后新增');
  shared.cookie = other.cookie;
  await shared.sync.start({ userId: other.userId });
  assert.deepEqual(shared.keys(), ['beta:9'], '原账号找回之前的本机库');
  assert.equal(shared.sync.status().guestSaved, true, '重新登录后应说明游客收藏仍单独保存');
  await shared.sync.start({ userId: other.userId });
  assert.equal(shared.sync.status().guestSaved, true, '刷新后备份提示仍应说明游客库未并入账号');
  assert.equal(shared.sync.status().justSavedGuest, false, '刷新不反复提示切库');
  shared.cookie = pc.cookie;
  shared.offline = false;
  await shared.sync.start({ userId: pc.userId });
  assert.ok(shared.keys().includes('beta:10'), '原账号重新登录后恢复退出前未上传的收藏');
  assert.ok(!shared.keys().includes('beta:guest'), '游客收藏不能自动带入原账号');
  assert.equal(shared.sync.status().guestSaved, true, '直接换号后仍记得游客库');
  assert.equal(shared.sync.status().pending, 0);
  assert.ok((await readLiveLibrary(env.USER_DB, account.userId)).items.some(item => item.key === 'beta:10'));
  await shared.sync.unlink();
  assert.deepEqual(shared.keys(), ['beta:guest']);
}

// 没有条目、只有夹也要确认。确认期间另一页又改动，旧的同意不能授权上传新增内容。
{
  const db = makeAccountEnv();
  const a = await signInAs(db, 'first@example.com');
  const b = await signInAs(db, 'second@example.com');
  const dev = await device(db, a);
  await newFolder(dev, '前一个人的夹');
  await dev.sync.start({ userId: a.userId });
  const stale = await dev.sync.previewLink({ userId: a.userId });
  await newFolder(dev, '刚创建的夹');
  await assert.rejects(dev.sync.link({ userId: a.userId, preview: stale }), e => e.code === 'REPLACE_PLAN_CHANGED');
  assert.equal((await readLiveLibrary(db.USER_DB, a.userId)).folders.length, 0);
  await confirmMerge(dev.sync, a.userId);
  await dev.sync.unlink();
  dev.cookie = b.cookie;
  await dev.sync.start({ userId: b.userId });
  assert.equal(dev.sync.status().state, 'unlinked');
  assert.ok(!dev.folderNames().includes('前一个人的夹'));
  assert.equal((await readLiveLibrary(db.USER_DB, b.userId)).folders.length, 0);
  await assert.rejects(dev.sync.link({ userId: b.userId }), e => e.code === 'REPLACE_PLAN_CHANGED');
  await confirmMerge(dev.sync, b.userId);
  assert.ok(!(await readLiveLibrary(db.USER_DB, b.userId)).folders.some(f => f.name === '前一个人的夹'));
  dev.sync.stop();
}

// 换号前后共用存储。额度不足时保护原始字节，禁止把展示用空库当作删除意图。
{
  const db = makeAccountEnv();
  const a = await signInAs(db, 'account-a@example.com');
  const b = await signInAs(db, 'account-b@example.com');
  const dev = await device(db, a);
  const hint = id => dev.storage.setItem(frontAccount.ACCOUNT_HINT_KEY, JSON.stringify({ id }));
  hint(a.userId);
  await add(dev, 'alpha:private', '仅甲可见');
  await confirmMerge(dev.sync, a.userId);
  const old = dev.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY);
  const oldMirror = dev.storage.getItem(CLOUD_MIRROR_KEY);
  const peer = () => store.createLibraryStore({
    getStorage: () => dev.storage, getLocks: () => null, eventTarget: null, getCodexes: () => codexes,
    getAccountId: storage => frontAccount.readAccountHint(storage)?.id, notify() {},
  });
  const stale = peer();
  await stale.ensureLibrary();
  hint(b.userId);
  const reopened = peer();
  await reopened.ensureLibrary({ silent: true });
  assert.equal(reopened.librarySnapshot().items.length, 0, '账号界面载入前不可展示旧账号的库');
  dev.storage.failKey = core.FAVORITES_LIBRARY_STORAGE_KEY;
  dev.cookie = b.cookie;
  const before = dev.requests;
  await dev.sync.start({ userId: b.userId });
  assert.equal(dev.sync.status().error?.code, 'QUOTA');
  assert.equal(dev.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY), old);
  assert.equal(dev.storage.getItem(CLOUD_MIRROR_KEY), oldMirror);
  assert.deepEqual(dev.keys(), []);
  assert.equal((await dev.edit(draft => { draft.items = []; })).ok, false);
  assert.equal((await stale.commitLibrary(draft => { draft.items = []; }, { silent: true })).ok, false);
  await dev.sync.syncNow();
  assert.equal(dev.sync.status().error?.code, 'QUOTA');
  assert.equal(dev.requests, before, '切库失败未发同步请求');
  dev.storage.failKey = '';
  await dev.sync.syncNow();
  assert.equal(dev.sync.status().state, 'unlinked');
  assert.equal(dev.storage.getItem(CLOUD_MIRROR_KEY), null);
  assert.equal((await stale.commitLibrary(draft => { draft.items = []; }, { silent: true })).ok, false);
  hint(a.userId);
  dev.cookie = a.cookie;
  await dev.sync.start({ userId: a.userId });
  assert.equal(dev.note('alpha:private'), '仅甲可见');
  await dev.sync.unlink({ force: true, deleting: true });
  assert.equal(dev.note('alpha:private'), '仅甲可见', '注销不删除本机收藏');
  assert.ok(![...dev.storage.values].some(([k,v]) => k.startsWith(CLOUD_MIRROR_KEY) && (k + v).includes(a.userId)));
}

// 暂存库不能仅凭离线提示打开；等待写锁时账号变化不能短暂显示旧库或跨库写入。
{
  const db = makeAccountEnv();
  const a = await signInAs(db, 'shared-device@example.com');
  const dev = await device(db, a);
  await add(dev, 'alpha:owned', '原账号');
  await confirmMerge(dev.sync, a.userId);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const old = store.createLibraryStore({
    getStorage: () => dev.storage, getCodexes: () => codexes, eventTarget: null, notify() {},
    getLocks: () => ({ request: async (_, options, fn) => {
      entered.resolve();
      await release.promise;
      return fn();
    } }),
  });
  old.librarySnapshot();
  let called = false;
  const pending = old.commitLibrary(draft => { called = true; draft.items[0].note = '迟到的修改'; });
  await entered.promise;
  await dev.sync.unlink();
  await add(dev, 'alpha:guest', '游客');
  release.resolve();
  assert.equal((await pending).reason, 'stale');
  assert.equal(called, false);
  dev.storage.setItem(frontAccount.ACCOUNT_HINT_KEY, JSON.stringify({ id: a.userId }));
  await dev.sync.start({ userId: a.userId, resumeOnly: true });
  assert.deepEqual(dev.keys(), ['alpha:guest']);
  await dev.sync.syncNow();
  assert.deepEqual(dev.keys(), ['alpha:guest'], '离线重试也不能绕过登录核实');
  await dev.sync.start({ userId: a.userId });
  assert.deepEqual(dev.keys(), ['alpha:owned']);
  assert.equal(dev.note('alpha:owned'), '原账号');
  dev.storage.removeItem(frontAccount.ACCOUNT_HINT_KEY);
  await dev.sync.enterGuest();
  assert.deepEqual(dev.keys(), ['alpha:guest']);
  assert.equal(dev.note('alpha:guest'), '游客');
  assert.equal(dev.storage.getItem(CLOUD_MIRROR_KEY), null);
}

// 本机数据损坏时，仍需允许原有的备份救援通道工作，不能把当前游客当成另一个账号隔离。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'recovery@example.com');
  const dev = await device(db, owner);
  dev.storage.setItem(core.FAVORITES_LIBRARY_STORAGE_KEY, '{broken');
  await dev.sync.start({ userId: owner.userId });
  assert.equal(dev.sync.status().error?.code, 'LIBRARY');
  assert.equal((await dev.library.ensureLibrary({ silent: true })).reason, 'corrupt');
  assert.equal(dev.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY), '{broken');
  assert.equal(dev.requests, 0);
}

// 切换账号后，已在途的响应不能再改本机收藏、镜像或同步状态。
{
  const first = await signInAs(env, 'switch-before-response@example.com');
  const next = await signInAs(env, 'switch-after-response@example.com');
  const desktop = await device(env, first);
  const remote = await device(env, first);
  await confirmMerge(desktop.sync, first.userId);
  await add(remote, 'alpha:old-account');
  await confirmMerge(remote.sync, first.userId);

  let cookie = first.cookie;
  const server = handlerFetch(env, ROUTES, () => cookie);
  const received = Promise.withResolvers();
  const release = Promise.withResolvers();
  const shared = createFavoritesSync({
    store: desktop.library, getStorage: () => desktop.storage, getLocks: () => null, eventTarget: null,
    fetch: async (url, init) => {
      const response = await server(url, init);
      received.resolve();
      await release.promise;
      return response;
    },
  });
  const oldStart = shared.start({ userId: first.userId });
  await received.promise;
  cookie = next.cookie;
  try {
    await shared.start({ userId: next.userId });
  } finally {
    release.resolve();
  }
  await oldStart;
  assert.equal(shared.status().userId, next.userId);
  assert.equal(shared.status().state, 'unlinked');
  assert.equal(desktop.keys().includes('alpha:old-account'), false);
  assert.equal(readMirror(desktop.storage), null, '旧响应不得重装前一个账号的镜像');
  shared.stop();
}

// 登录成功但本机账号标记丢失，不能启动同步或读取旧账号内容。
{
  const db = makeAccountEnv();
  const a = await signInAs(db, 'missing-hint-a@example.com'), b = await signInAs(db, 'missing-hint-b@example.com');
  const dev = await device(db, a);
  await add(dev, 'alpha:private', '用户甲');
  await confirmMerge(dev.sync, a.userId);
  const sync = createFavoritesSync({
    store: dev.library, getStorage: () => dev.storage, getLocks: () => null, eventTarget: null, requireHint: true,
    fetch: async () => { throw Error('不应发请求'); },
  });
  await sync.start({ userId: b.userId });
  assert.equal(sync.status().error?.code, 'HINT_REQUIRED');
  assert.deepEqual(dev.keys(), []);
  assert.equal(readMirror(dev.storage).userId, a.userId);
  assert.equal((await dev.edit(draft => { draft.items = []; })).ok, false);
  assert.equal(JSON.parse(dev.storage.getItem(core.FAVORITES_LIBRARY_STORAGE_KEY)).items[0].note, '用户甲');
}

// 账号确认合并游客收藏。云端删过同 ID 预制夹，要保留游客新归属，且不复活已删 ID。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'deleted-preset@example.com');
  const first = await device(db, owner);
  await confirmMerge(first.sync, owner.userId);
  const deleted = folderId(first, '角色'), unused = folderId(first, '场景');
  await first.edit(draft => { core.deleteFolder(draft, deleted); core.deleteFolder(draft, unused); });
  await first.sync.syncNow();
  const second = await device(db, owner);
  await add(second, 'alpha:new', '保留归属');
  await file(second, 'alpha:new', '角色');
  const preview = await second.sync.previewLink({ userId: owner.userId });
  await second.sync.link({ userId: owner.userId, preview });
  assert.deepEqual(second.pairs(), ['alpha:new@角色']);
  assert.equal(second.folderNames().includes('场景'), false, '已删的空白预制夹不补回');
  const id = folderId(second, '角色');
  assert.ok(id && id !== deleted);
  const cloud = await readLiveLibrary(db.USER_DB, owner.userId);
  assert.equal(preview.mergedFolders, cloud.folders.length);
  assert.deepEqual(cloud.memberships.map(row => row.folderId), [id]);
  await first.sync.syncNow();
  assert.deepEqual(first.pairs(), second.pairs());
  assert.equal(second.sync.status().pending, 0);
}

// 注销不能让超过合库上限的任意一份本机收藏被困在已注销的账号 ID 下。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'deleted-full@example.com');
  const dev = await device(db, owner);
  await add(dev, 'alpha:owned', '保留账号本机内容');
  await dev.edit(doc => { while (doc.folders.length < 100) core.createFolder(doc, '夹' + doc.folders.length); });
  await confirmMerge(dev.sync, owner.userId);
  await dev.sync.unlink({ force: true });
  await newFolder(dev, '原游客夹');
  await add(dev, 'alpha:guest', '保留游客本机内容');
  await file(dev, 'alpha:guest', '原游客夹');
  await dev.sync.start({ userId: owner.userId });
  const done = await dev.sync.unlink({ force: true, deleting: true });
  assert.ok(done.ok && done.guestRecovery);
  assert.deepEqual(dev.keys(), ['alpha:owned']);
  assert.equal(dev.folderNames().length, 100);
  assert.equal(dev.storage.getItem(CLOUD_MIRROR_KEY), null);
  assert.ok(![...dev.storage.values].some(([k,v]) => k.startsWith(CLOUD_MIRROR_KEY) && (k + v).includes(owner.userId)));
  const [backup] = backupStore.listGuestRecoveries(dev.storage);
  const raw = backupStore.exportGuestRecovery(backup, { storage: dev.storage, codexes });
  const restored = core.parseLibraryBackup(raw, codexes).library;
  assert.equal(restored.items[0].note, '保留游客本机内容');
  assert.equal(restored.memberships[0].folderId, restored.folders.find(f => f.name === '原游客夹').id);
  const next = await signInAs(db, 'other-full@example.com');
  dev.cookie = next.cookie;
  await dev.sync.start({ userId: next.userId });
  await confirmMerge(dev.sync, next.userId);
  assert.deepEqual(backupStore.listGuestRecoveries(dev.storage), []);
  assert.throws(() => backupStore.exportGuestRecovery(backup, { storage: dev.storage, codexes }));
  await dev.sync.unlink({ force: true });
  assert.equal(backupStore.exportGuestRecovery(backup, { storage: dev.storage, codexes }), raw);
}

// 即使本机只有新建的空夹，重新登录时也保留游客库提示，不把空夹带入旧账号。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'empty-guest@example.com');
  const dev = await device(db, owner);
  await confirmMerge(dev.sync, owner.userId);
  await dev.sync.unlink();
  await newFolder(dev, '游客空夹');
  await dev.sync.start({ userId: owner.userId });
  assert.equal(dev.sync.status().guestSaved, true);
  assert.ok(!dev.folderNames().includes('游客空夹'));
  await dev.sync.unlink();
  assert.ok(dev.folderNames().includes('游客空夹'));
}

// 双端并发建到上限。冲突要能解释，删除另一个空夹后重试不丢待传归属。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'folder-race@example.com');
  const a = await device(db, owner), b = await device(db, owner);
  await a.edit(doc => { while (doc.folders.length < 99) core.createFolder(doc, '夹' + doc.folders.length); });
  await confirmMerge(a.sync, owner.userId);
  await confirmMerge(b.sync, owner.userId);
  await newFolder(a, '另一台设备');
  await a.sync.syncNow();
  await newFolder(b, '本机最后一个夹');
  await add(b, 'alpha:new');
  await file(b, 'alpha:new', '本机最后一个夹');
  const raw = b.storage.getItem(CLOUD_MIRROR_KEY);
  for (let retry = 0; retry < 2; retry++) {
    await b.sync.syncNow();
    assert.equal(b.sync.status().error?.code, 'FOLDER_LIMIT');
    assert.match(b.sync.status().error.message, /100.*重试/);
    assert.deepEqual(b.pairs(), ['alpha:new@本机最后一个夹']);
    assert.equal(await b.sync.pendingCount(), 3);
    assert.equal(b.storage.getItem(CLOUD_MIRROR_KEY), raw);
  }
  await b.edit(doc => core.deleteFolder(doc, folderId(b, '画风')));
  await b.sync.syncNow();
  await a.sync.syncNow();
  assert.equal(b.sync.status().error, null);
  assert.equal(b.sync.status().pending, 0);
  assert.deepEqual(a.pairs(), ['alpha:new@本机最后一个夹']);
  assert.equal(a.folderNames().length, 100);
}

// 同步 401 要同时清登录提示、隔离本机库。重新核实原账号后才恢复。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'expired-active@example.com');
  const dev = await device(db, owner);
  const hint = () => dev.storage.setItem(frontAccount.ACCOUNT_HINT_KEY, JSON.stringify({ id: owner.userId }));
  hint();
  await add(dev, 'alpha:private', '失效后不显示');
  await dev.sync.start({ userId: owner.userId });
  await confirmMerge(dev.sync, owner.userId);
  dev.cookie = '';
  await dev.sync.syncNow();
  assert.equal(dev.sync.status().state, 'signed-out');
  assert.equal(frontAccount.readAccountHint(dev.storage), null);
  assert.deepEqual(dev.keys(), []);
  const reopened = store.createLibraryStore({ getStorage: () => dev.storage, getLocks: () => null,
    eventTarget: null, getCodexes: () => codexes, getAccountId: storage => frontAccount.readAccountHint(storage)?.id });
  await reopened.ensureLibrary();
  assert.equal(reopened.librarySnapshot().items.length, 0);
  hint();
  dev.cookie = owner.cookie;
  await dev.sync.start({ userId: owner.userId });
  assert.equal(dev.note('alpha:private'), '失效后不显示');
  dev.sync.stop();
}

// 自动触发：本机改动后几毫秒内同步；登录失效时停下。
{
  await pc.sync.start({ userId: pc.userId });
  await add(pc, 'alpha:20');
  assert.equal(pc.sync.status().pending, 1, '改动一落盘就显示待同步条数');
  await new Promise(resolve => setTimeout(resolve, 50));
  await pc.sync.syncNow();
  assert.ok((await readLiveLibrary(env.USER_DB, account.userId)).items.some(item => item.key === 'alpha:20'));
  const states = [];
  const stopWatching = pc.sync.subscribe(status => states.push(status.state));
  pc.cookie = '';
  await pc.sync.syncNow();
  assert.equal(pc.sync.status().state, 'signed-out');
  assert.ok(states.includes('signed-out'));
  pc.cookie = account.cookie;
  states.length = 0;
  await pc.sync.start({ userId: pc.userId });
  assert.ok(!states.includes('signed-out'), '重新开始后不再广播旧的登录失效');
  assert.equal(pc.sync.status().state, 'idle');
  stopWatching();
  pc.sync.stop();
}

// 切回页面：30 秒内刚同步过、没有待传改动就不发请求；过了 30 秒才再拉一次。
{
  const listeners = {};
  const fakeDocument = { visibilityState: 'visible', addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: () => {} };
  const realFetch = handlerFetch(env, ROUTES, () => phone.cookie);
  let calls = 0;
  const watcher = createFavoritesSync({
    store: phone.library, getStorage: () => phone.storage, getLocks: () => null, eventTarget: fakeDocument, debounceMs: 5,
    fetch: async (...args) => { calls += 1; return realFetch(...args); },
  });
  // 先在电脑上改一条，手机这次启动会拉到并写进本机收藏：这次写入不能再引发一轮同步。
  await add(pc, 'alpha:30');
  await pc.sync.syncNow();
  const incoming = [];
  const unwatch = phone.library.subscribeLibrary((_, detail) => incoming.push(detail));
  await watcher.start({ userId: phone.userId });
  unwatch();
  assert.ok(phone.keys().includes('alpha:30'));
  assert.ok(incoming.length && incoming.every(meta => meta.source === 'cloud'), '同步回写须与本机点星区分');
  assert.equal(incoming.at(-1).more, false);
  const rightAfter = calls;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls, rightAfter, '写入拉到的云端变化不再引发一轮同步');
  const afterStart = calls;
  assert.ok(afterStart > 0);
  listeners.visibilitychange();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls, afterStart, '刚同步过，切回页面不发请求');
  advance(31 * 1000);
  listeners.visibilitychange();
  await new Promise(resolve => setTimeout(resolve, 30));
  await watcher.syncNow();
  assert.ok(calls > afterStart, '过了 30 秒再拉一次');
  watcher.stop();
}

// 云端历史：前一天的状态能取回，形状可直接交给收藏库恢复。
{
  advance(24 * 60 * 60 * 1000);
  await remove(phone, 'alpha:1');
  await phone.sync.syncNow();
  const list = await phone.sync.listSnapshots();
  assert.equal(list.length, 1);
  const restored = await phone.sync.readSnapshot(list[0].day);
  assert.ok(restored.items.some(item => item.key === 'alpha:1'));
  const normalized = core.normalizeLibrary(restored, { codexes });
  assert.ok(normalized.items.some(item => item.key === 'alpha:1'));
  await assert.rejects(phone.sync.readSnapshot('../../x'), error => error.code === 'NOT_FOUND');
}

// 共创星标按同一套收藏身份上传、跨设备合并，并随云端历史一起恢复。
{
  const user = await signInAs(env, 'stars@example.com');
  const desktop = await device(env, user);
  const mobile = await device(env, user);
  const first = 'community:0';
  const second = 'community:c0de0000-0000-4000-8000-000000000002';
  await add(desktop, first, '保留旧投稿的星标');
  await file(desktop, first, '画风');
  await add(mobile, second);
  await confirmMerge(desktop.sync, user.userId);
  assert.deepEqual((await readLiveLibrary(env.USER_DB, user.userId)).items.map(item => item.key), [first]);
  await confirmMerge(mobile.sync, user.userId);
  await desktop.sync.syncNow();
  for (const dev of [desktop, mobile]) {
    assert.deepEqual(dev.keys(), [first, second]);
    assert.deepEqual(dev.pairs(), [first + '@画风']);
    assert.equal(dev.note(first), '保留旧投稿的星标');
  }

  advance(24 * 60 * 60 * 1000);
  await remove(desktop, first);
  await add(desktop, 'community:3');
  await desktop.sync.syncNow();
  const [day] = await desktop.sync.listSnapshots();
  const library = await desktop.sync.readSnapshot(day.day);
  const backup = core.parseLibraryBackup(JSON.stringify(core.createLibraryBackup({ library, codexes })), codexes);
  await backupStore.createFavoritesBackupStore(desktop.library).restore({ backup, mode: 'replace', codexes });
  await desktop.sync.syncNow();
  await mobile.sync.syncNow();
  for (const dev of [desktop, mobile]) {
    assert.deepEqual(dev.keys(), [first, second]);
    assert.deepEqual(dev.pairs(), [first + '@画风']);
  }
}

// 纯函数：应用一页变化时，归属随收藏的删除失效；重新收藏不带回旧归属；本机没同步的改动不被覆盖。
{
  const library = { items: [{ key: 'a:1', note: '本机改过' }], folders: [{ id: 'f', name: 'F', order: 0 }], memberships: [{ itemKey: 'a:1', folderId: 'f' }] };
  const mirror = emptyMirror('u');
  mirror.items['a:1'] = { h: noteHash('旧'), r: 1, a: null };
  mirror.folders.f = { n: 'F', o: 0, c: null };
  mirror.members['a:1\nf'] = 3;
  applyPage(library, mirror, { generation: 1, cursor: 9, presetsSeeded: 0, items: [{ key: 'a:1', note: '云端改的', noteRev: 2, deleted: false, clearedSeq: 5, seq: 9 }] });
  assert.equal(library.items[0].note, '云端改的' + NOTE_SEPARATOR + '本机改过', '两边都改过：两段都留');
  assert.equal(library.memberships.length, 0, 'seq 3 的归属早于 clearedSeq 5，失效');
  assert.equal(mirror.cursor, 9);
  const ops = diffLibrary(library, mirror);
  assert.deepEqual(ops.map(op => [op.type, op.baseRev, op.text]), [['note.set', 2, '云端改的' + NOTE_SEPARATOR + '本机改过']]);
  // 本机没改过的备注直接换成云端的。
  const untouched = { items: [{ key: 'a:1', note: '旧' }], folders: [], memberships: [] };
  const second = emptyMirror('u');
  second.items['a:1'] = { h: noteHash('旧'), r: 1, a: null };
  applyPage(untouched, second, { generation: 1, cursor: 2, items: [{ key: 'a:1', note: '新', noteRev: 2, deleted: false, clearedSeq: 0, seq: 2 }] });
  assert.equal(untouched.items[0].note, '新');
  assert.deepEqual(diffLibrary(untouched, second), []);
}

// 新设备收到归属时，收藏和夹可能因后续编辑排在它之后。
{
  const user = await signInAs(env, 'folder-order@example.com');
  const first = await device(env, user);
  const second = await device(env, user);
  await add(first, 'alpha:1');
  await file(first, 'alpha:1', '画风');
  await confirmMerge(first.sync, user.userId);
  await setNote(first, 'alpha:1', '后来加的备注');
  await first.sync.syncNow();
  await second.sync.link({ userId: user.userId, mode: 'cloud', preview: await second.sync.previewLink({ userId: user.userId }) });
  assert.deepEqual(second.pairs(), ['alpha:1@画风']);
  assert.equal((await readLiveLibrary(env.USER_DB, user.userId)).memberships.length, 1);

  const library = { items: [], folders: [], memberships: [] };
  const start = emptyMirror(user.userId);
  applyPage(library, start, { generation: 1, cursor: 2, more: true,
    folders: [{ id: 'f', name: 'F', order: 0, seq: 1, clearedSeq: 0 }],
    memberships: [{ key: 'a:1', folderId: 'f', seq: 2 }] });
  const resumed = JSON.parse(JSON.stringify(start));
  assert.equal(library.memberships.length, 0);
  assert.equal(Object.hasOwn(resumed.members, 'a:1\nf'), false);
  applyPage(library, resumed, { generation: 1, cursor: 3, more: false,
    items: [{ key: 'a:1', note: '', noteRev: 1, seq: 3, clearedSeq: 0 }] });
  assert.equal(library.memberships.length, 1);
  assert.deepEqual(diffLibrary(library, resumed), []);
}

// 批量删除、重新收藏、归属先后变化同时出现。删除不能击穿后一次添加，也不能清掉未上传的归属。
{
  const doc = { items: [], folders: [], memberships: [] };
  const mirror = emptyMirror('test');
  const item = (i, seq) => ({ key: 'alpha:' + i, seq, note: '', noteRev: 1, clearedSeq: 0 });
  const member = (i, folderId, seq) => ({ key: 'alpha:' + i, folderId, seq });
  applyPage(doc, mirror, { generation: 1, cursor: 6,
    items: [item(1, 1), item(2, 2)], folders: [{ id: 'f', name: 'F', order: 0, seq: 3 }, { id: 'g', name: 'G', order: 1, seq: 4 }],
    memberships: [member(1, 'f', 5), member(2, 'f', 6)] });
  doc.memberships.push({ itemKey: 'alpha:2', folderId: 'g' });
  applyPage(doc, mirror, { generation: 1, cursor: 12,
    items: [{ ...item(1, 7), deleted: true }, item(1, 8), { ...item(2, 9), clearedSeq: 8 }],
    memberships: [member(1, 'f', 10), { ...member(1, 'f', 11), deleted: true }, member(1, 'f', 12)] });
  assert.deepEqual(doc.items.map(e => e.key), ['alpha:2', 'alpha:1']);
  assert.deepEqual(doc.memberships.map(m => [m.itemKey, m.folderId]), [['alpha:2', 'g'], ['alpha:1', 'f']]);
  assert.deepEqual(diffLibrary(doc, mirror).map(o => [o.type, o.key, o.folderId]), [['member.put', 'alpha:2', 'g']]);
}

// 一个超限备注留在本机，较大的合法备注按实际 JSON 字节分批。
{
  const user = await signInAs(env, 'note-budget@example.com');
  const desktop = await device(env, user);
  const oversized = '长'.repeat(20_001);
  const valid = '短'.repeat(18_000);
  await desktop.edit(draft => {
    core.addLibraryItem(draft, 'alpha:oversized', { codexes, note: oversized });
    for (let i = 0; i < 25; i++) core.addLibraryItem(draft, 'alpha:large-' + i, { codexes, note: valid });
    core.addLibraryItem(draft, 'alpha:ordinary', { codexes });
  });
  await confirmMerge(desktop.sync, user.userId);
  const cloud = await readLiveLibrary(env.USER_DB, user.userId);
  assert.equal(cloud.items.length, 27);
  assert.equal(cloud.items.find(item => item.key === 'alpha:large-24')?.note, valid);
  assert.equal(cloud.items.find(item => item.key === 'alpha:oversized')?.note, '');
  assert.equal(desktop.note('alpha:oversized'), oversized);
  assert.equal(desktop.sync.status().error?.code, 'LONG_NOTE');
}

// 满夹时先释放名额，替换同名夹不改名，成员跨多个上传批次。中途丢回执后两端仍须一致。
for (const count of [5, 99, 100]) {
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'capacity@example.com');
  const dev = await device(db, owner);
  const total = count === 100 ? PUSH_CHUNK + 4 : 1;
  const keys = Array.from({ length: total }, (_, i) => 'alpha:folder-' + i);
  await dev.edit(draft => {
    while (draft.folders.length < count) core.createFolder(draft, '夹' + draft.folders.length);
    for (const key of keys) core.addLibraryItem(draft, key, { codexes });
  });
  await confirmMerge(dev.sync, owner.userId);
  const old = folderId(dev, '画风');
  await dev.edit(draft => {
    core.deleteFolder(draft, old);
    const next = core.createFolder(draft, '画风');
    core.setFolderMembership(draft, keys, next.id, true);
  });
  const id = folderId(dev, '画风');
  assert.notEqual(id, old);
  const server = handlerFetch(db, ROUTES, () => owner.cookie);
  let pushes = 0;
  const sync = createFavoritesSync({
    store: dev.library, getStorage: () => dev.storage, getLocks: () => null, eventTarget: null,
    fetch: async (url, init) => {
      const response = await server(url, init);
      if (url.endsWith('/push') && ++pushes === 1 && count === 100) throw Error('第一批已写但回执丢失');
      return response;
    },
  });
  await sync.start({ userId: owner.userId });
  if (count === 100) {
    assert.equal(sync.status().error?.code, 'NETWORK');
    await sync.syncNow();
    assert.ok(pushes >= 2);
  }
  const cloud = await readLiveLibrary(db.USER_DB, owner.userId);
  for (const doc of [cloud, dev.snapshot()]) {
    assert.equal(doc.folders.length, count);
    assert.equal(doc.folders.find(f => f.id === id)?.name, '画风');
    assert.deepEqual(doc.memberships.filter(m => m.folderId === id).map(m => m.itemKey).sort(), keys.slice().sort());
  }
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().error, null);
  sync.stop();
}

// 并发占满名额时本机归属不能随 ignored 回执消失。重试重新计算本轮拒收集合。
{
  const db = makeAccountEnv();
  const owner = await signInAs(db, 'capacity-retry@example.com');
  const dev = await device(db, owner);
  await add(dev, 'alpha:1');
  await confirmMerge(dev.sync, owner.userId);
  await newFolder(dev, '暂时超限');
  await file(dev, 'alpha:1', '暂时超限');
  const server = handlerFetch(db, ROUTES, () => owner.cookie);
  let full = true, missingParent = false;
  const sync = createFavoritesSync({
    store: dev.library, getStorage: () => dev.storage, getLocks: () => null, eventTarget: null,
    fetch: async (url, init) => {
      if (full && url.endsWith('/push')) {
        const { ops } = JSON.parse(init.body);
        return Response.json({ ok: true, userId: owner.userId, results: ops.map(({ opId, type }) =>
          ({ opId, status: type === 'folder.put' ? 'limit' : 'ignored' })) });
      }
      if (missingParent && url.endsWith('/push')) {
        const { ops } = JSON.parse(init.body);
        return Response.json({ ok: true, userId: owner.userId, results: ops.map(({ opId }) => ({ opId, status: 'ignored' })) });
      }
      return server(url, init);
    },
  });
  await sync.start({ userId: owner.userId });
  assert.deepEqual(dev.pairs(), ['alpha:1@暂时超限']);
  assert.equal(sync.status().error?.code, 'LIMIT');
  assert.equal(sync.status().pending, 2);
  assert.equal(await sync.pendingCount(), 2);
  assert.equal((await sync.unlink()).ok, false);
  full = false;
  await sync.syncNow();
  assert.equal(sync.status().pending, 0);
  assert.equal(sync.status().error, null);
  assert.equal((await readLiveLibrary(db.USER_DB, owner.userId)).memberships.length, 1);
  await file(dev, 'alpha:1', '角色');
  missingParent = true;
  await sync.syncNow();
  assert.equal(sync.status().pending, 1);
  assert.equal(sync.status().state, 'error', '连续忽略归属后应提示重试');
  assert.ok(dev.pairs().includes('alpha:1@角色'));
  missingParent = false;
  await sync.syncNow();
  assert.equal((await readLiveLibrary(db.USER_DB, owner.userId)).memberships.length, 2);
  assert.equal(sync.status().pending, 0);
  sync.stop();
}

// 大批量：首次合并 2000 条分批上传，再全部拉回已关联设备。首联写入失败见 test_favorites_link_capacity。
{
  const bulkEnv = makeAccountEnv();
  const bulkAccount = await signInAs(bulkEnv, 'bulk@example.com');
  const a = await device(bulkEnv, bulkAccount);
  const b = await device(bulkEnv, { ...bulkAccount, cookie: (await signInAs(bulkEnv, 'bulk@example.com')).cookie });
  await confirmMerge(b.sync, bulkAccount.userId);
  const beforePull = readMirror(b.storage).cursor;
  await a.edit(draft => {
    for (let i = 0; i < 2000; i += 1) core.addLibraryItem(draft, `alpha:bulk-${i}`, { codexes });
    // 两整页收藏，最后一页还有归属，确保只有最后一次更新交给界面收尾。
    core.setFolderMembership(draft, ['alpha:bulk-1999'], draft.folders[0].id, true);
  });
  const progress = [];
  const stopProgress = a.sync.subscribe(status => { if (status.progress) progress.push(status.progress); });
  await confirmMerge(a.sync, bulkAccount.userId);
  stopProgress();
  assert.equal(a.sync.status().pending, 0);
  assert.equal(a.sync.status().progress, null);
  assert.ok(progress.length >= 2 && progress.at(-1).done === progress.at(-1).total, '分批上传报告进度');
  assert.ok(a.requests >= Math.ceil(2000 / PUSH_CHUNK));
  const pages = [];
  const stopWatching = b.library.subscribeLibrary((doc, meta) => pages.push([doc.items.length, meta.source, meta.more]));
  b.storage.failKey = core.FAVORITES_LIBRARY_STORAGE_KEY;
  await b.sync.syncNow();
  assert.equal(b.sync.status().error?.code, 'QUOTA');
  assert.equal(readMirror(b.storage).cursor, beforePull, '写入失败不能确认云端页');
  assert.deepEqual(pages, [], '失败不得触发界面更新');
  b.storage.failKey = '';
  await b.sync.syncNow();
  assert.equal(b.snapshot().items.length, 2000);
  assert.deepEqual(b.pairs(), ['alpha:bulk-1999@角色']);
  assert.deepEqual(pages[0].slice(1), ['cloud', true]);
  assert.deepEqual(pages.at(-1), [2000, 'cloud', false]);
  const settled = b.snapshot();
  await b.sync.syncNow();
  assert.equal(b.snapshot(), settled, '空拉取不替换收藏文档');
  assert.equal(b.sync.status().pending, 0);
  stopWatching();
}

restoreClock();
console.log('PASS favorites sync client: input parity, first merge, offline add/remove union, delete wins, note merge, folder rename and same-name merge, interrupted upload, account switch, cloud replace, unlink guard, auto trigger, signed-out stop, cloud history, bulk batches');

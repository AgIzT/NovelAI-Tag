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
  assert.deepEqual(await pc.sync.previewLink({ userId: pc.userId }), { local: 2, cloud: 0, merged: 2, overlap: 0, localOnly: 2, localFolders: 6, cloudFolders: 0, mergedFolders: 6 });
  assert.equal(pc.sync.isLinked(pc.userId), false);
  await pc.sync.link({ userId: pc.userId, mode: 'merge' });
  assert.equal(pc.sync.status().state, 'idle');
  assert.equal(pc.sync.status().pending, 0);

  assert.deepEqual(await phone.sync.previewLink({ userId: phone.userId }), { local: 2, cloud: 2, merged: 3, overlap: 1, localOnly: 1, localFolders: 6, cloudFolders: 6, mergedFolders: 6 });
  assert.equal(pc.sync.isLinked(pc.userId), true);
  await phone.sync.link({ userId: phone.userId, mode: 'merge' });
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
  await flaky.link({ userId: pc.userId, mode: 'merge' });
  assert.equal(flaky.status().error?.code, 'NETWORK', '服务端已写入，但回复丢了');
  await flaky.syncNow();
  assert.equal(flaky.status().state, 'idle');
  assert.equal(flaky.status().pending, 0);
  await phone.sync.syncNow();
  assert.equal(phone.note('beta:3'), '断网前');
  assert.equal((await readLiveLibrary(env.USER_DB, account.userId)).items.filter(item => item.key === 'beta:3').length, 1, '没有重复');
}

// 换账号：镜像按账号区分；另一个账号要重新合并，不串收藏。
{
  const other = await signInAs(env, 'another@example.com');
  const shared = await device(env, other);
  await add(shared, 'beta:9');
  await shared.sync.link({ userId: other.userId, mode: 'merge' });
  shared.cookie = pc.cookie;
  await shared.sync.start({ userId: pc.userId });
  assert.equal(shared.sync.status().state, 'unlinked', '镜像属于另一个账号');
  shared.sync.stop();
  assert.ok(!(await readLiveLibrary(env.USER_DB, account.userId)).items.some(item => item.key === 'beta:9'));

  // 「只用云端」：本机收藏换成云端那份。
  await shared.sync.link({ userId: pc.userId, mode: 'cloud' });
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
  assert.ok(shared.keys().includes('beta:10'), '退出后本机收藏原样留下');
}

// 切换账号后，已在途的响应不能再改本机收藏、镜像或同步状态。
{
  const first = await signInAs(env, 'switch-before-response@example.com');
  const next = await signInAs(env, 'switch-after-response@example.com');
  const desktop = await device(env, first);
  const remote = await device(env, first);
  await desktop.sync.link({ userId: first.userId });
  await add(remote, 'alpha:old-account');
  await remote.sync.link({ userId: first.userId });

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
  assert.equal(readMirror(desktop.storage).userId, first.userId);
  shared.stop();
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
  await desktop.sync.link({ userId: user.userId, mode: 'merge' });
  assert.deepEqual((await readLiveLibrary(env.USER_DB, user.userId)).items.map(item => item.key), [first]);
  await mobile.sync.link({ userId: user.userId, mode: 'merge' });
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
  await first.sync.link({ userId: user.userId });
  await setNote(first, 'alpha:1', '后来加的备注');
  await first.sync.syncNow();
  await second.sync.link({ userId: user.userId, mode: 'cloud' });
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
  await desktop.sync.link({ userId: user.userId });
  const cloud = await readLiveLibrary(env.USER_DB, user.userId);
  assert.equal(cloud.items.length, 27);
  assert.equal(cloud.items.find(item => item.key === 'alpha:large-24')?.note, valid);
  assert.equal(cloud.items.find(item => item.key === 'alpha:oversized')?.note, '');
  assert.equal(desktop.note('alpha:oversized'), oversized);
  assert.equal(desktop.sync.status().error?.code, 'LONG_NOTE');
}

// 大批量：首次合并 2000 条分批上传，再全部拉回另一台设备。
{
  const bulkEnv = makeAccountEnv();
  const bulkAccount = await signInAs(bulkEnv, 'bulk@example.com');
  const a = await device(bulkEnv, bulkAccount);
  const b = await device(bulkEnv, { ...bulkAccount, cookie: (await signInAs(bulkEnv, 'bulk@example.com')).cookie });
  await a.edit(draft => { for (let i = 0; i < 2000; i += 1) core.addLibraryItem(draft, `alpha:bulk-${i}`, { codexes }); });
  const progress = [];
  const stopProgress = a.sync.subscribe(status => { if (status.progress) progress.push(status.progress); });
  await a.sync.link({ userId: bulkAccount.userId, mode: 'merge' });
  stopProgress();
  assert.equal(a.sync.status().pending, 0);
  assert.equal(a.sync.status().progress, null);
  assert.ok(progress.length >= 2 && progress.at(-1).done === progress.at(-1).total, '分批上传报告进度');
  assert.ok(a.requests >= Math.ceil(2000 / PUSH_CHUNK));
  const pages = [];
  const stopWatching = b.library.subscribeLibrary((doc, meta) => pages.push([doc.items.length, meta.source, meta.more]));
  b.storage.failKey = core.FAVORITES_LIBRARY_STORAGE_KEY;
  await b.sync.link({ userId: bulkAccount.userId, mode: 'merge' });
  assert.equal(b.sync.status().error?.code, 'QUOTA');
  assert.equal(readMirror(b.storage).cursor, 0, '写入失败不能确认云端页');
  assert.deepEqual(pages, [], '失败不得触发界面更新');
  b.storage.failKey = '';
  await b.sync.syncNow();
  assert.equal(b.snapshot().items.length, 2000);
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

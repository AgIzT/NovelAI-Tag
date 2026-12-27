// 首次关联前必须能容纳整份结果。用真实收藏写锁、处理器和内存 D1/R2，绝不接触用户收藏。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import { handlerFetch, makeAccountEnv, signInAs } from './account-test-harness.mjs';
import { onRequestPost as push } from '../functions/api/sync/push.js';
import { onRequestPost as pull } from '../functions/api/sync/pull.js';
import { readLiveLibrary } from '../functions/_sync.js';
import { ACCOUNT_HINT_KEY } from '../site/assets/app/account-client.js';
import { applyPage, createFavoritesSync, diffLibrary, emptyMirror, noteHash, readMirror } from '../site/assets/app/favorites-sync.js';
import { syncStatusMeta, viewState } from '../site/assets/app/account-ui-state.js';

const { library, store, backupStore } = await loadFavoritesTestModules();
const { maxBytes, maxItems } = library.FAVORITES_LIBRARY_LIMITS;
const key = library.FAVORITES_LIBRARY_STORAGE_KEY;
const scopeKey = library.FAVORITES_ACCOUNT_SCOPE_KEY;

async function fixture(t) {
  const env = makeAccountEnv();
  const { userId, cookie } = await signInAs(env, 'link@example.com');
  const fetch = handlerFetch(env, [
    { match: path => path === '/api/sync/push', handler: push },
    { match: path => path === '/api/sync/pull', handler: pull },
  ], () => cookie);
  const device = async (data = new Map(), options = {}) => {
    data.set(ACCOUNT_HINT_KEY, JSON.stringify({ id: userId }));
    const storage = { data, getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k),
      setItem(k, value) {
        if (k === this.fail) throw Object.assign(Error('storage full'), { name: 'QuotaExceededError' });
        data.set(k, String(value));
      } };
    const open = () => store.createLibraryStore({ getStorage: () => storage, getLocks: () => storage.locks,
      getCodexes: () => options.codexes || [], getAccountId: s => JSON.parse(s.getItem(ACCOUNT_HINT_KEY) || 'null')?.id,
      eventTarget: null, notify() {} });
    const local = open();
    if (!options.recover) assert.ok((await local.ensureLibrary({ silent: true })).ok);
    const sent = [];
    const sync = createFavoritesSync({ store: local, getStorage: () => storage, requireHint: true,
      getLocks: () => null, eventTarget: null, networkTarget: null, debounceMs: 60_000,
      fetch: (url, init) => {
        if (url.endsWith('/push')) sent.push(...JSON.parse(init.body).ops);
        if (options.intercept) return options.intercept(url, init, fetch);
        return fetch(url, init);
      } });
    t.after(() => sync.stop());
    const edit = async mutate => assert.ok((await local.commitLibrary(mutate, { silent: true })).ok);
    const preview = () => sync.previewLink({ userId });
    const link = async (review, mode = 'merge') => sync.link({ userId, mode, preview: review || await preview() });
    await sync.start({ userId });
    return { local, storage, sent, sync, edit, preview, link, open };
  };
  return { userId, device, fetch, cloud: () => readLiveLibrary(env.USER_DB, userId) };
}

function assertUnlinked(dev, before) {
  assert.equal(dev.sync.isLinked(), false);
  assert.equal(dev.sync.status().state, 'unlinked');
  assert.equal(readMirror(dev.storage), null);
  assert.equal(dev.storage.getItem(scopeKey), null);
  assert.equal(dev.storage.getItem(key), before);
  assert.deepEqual(dev.sent, []);
}

function fill(draft, spare = 0) {
  library.addLibraryItem(draft, 'alpha:local');
  draft.items[0].note = 'x'.repeat(maxBytes - Buffer.byteLength(JSON.stringify(draft)) - spare);
}

test('首次关联任一写入后重开，游客读不到账号收藏，原账号可安全续用', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device(), b = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:private', { note: 'cloud-only' }); });
  await a.link();
  await b.edit(doc => { library.addLibraryItem(doc, 'alpha:guest', { note: 'guest-only' }); });
  const snapshots = [];
  const write = b.storage.setItem.bind(b.storage);
  b.storage.setItem = (k, value) => {
    write(k, value);
    if (k !== store.LIBRARY_LOCK_KEY) snapshots.push([k, new Map(b.storage.data)]);
  };
  await b.link();
  b.sync.stop();
  assert.ok(snapshots.some(([k]) => k === key));
  for (const [cut, data] of snapshots) {
    data.delete(store.LIBRARY_LOCK_KEY);
    data.delete(ACCOUNT_HINT_KEY);
    const local = store.createLibraryStore({ getStorage: () => ({ getItem: k => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }),
      getLocks: () => null, eventTarget: null, getAccountId: () => '', notify() {} });
    const visible = () => local.librarySnapshot().items.some(item => item.note === 'cloud-only');
    assert.ok(!visible(), '游客首屏 ' + cut);
    await local.ensureLibrary({ silent: true });
    assert.ok(!visible(), '游客初始化 ' + cut);
    for (const id of ['', 'other-user']) {
      const saved = new Map(data);
      if (id) saved.set(ACCOUNT_HINT_KEY, JSON.stringify({ id }));
      const target = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) };
      const outsider = store.createLibraryStore({ getStorage: () => target, getLocks: () => null, eventTarget: null,
        getAccountId: () => id, notify() {} });
      const sync = createFavoritesSync({ store: outsider, getStorage: () => target, getLocks: () => null,
        eventTarget: null, networkTarget: null, requireHint: true, fetch: () => assert.fail('不应发起同步') });
      if (id) await sync.start({ userId: id }); else await sync.enterGuest();
      assert.ok(!outsider.librarySnapshot().items.some(item => item.note === 'cloud-only'), id + ' / ' + cut);
      assert.equal(target.getItem(scopeKey), null, '未完成切库应能自动恢复 ' + cut);
      assert.ok((await outsider.ensureLibrary({ silent: true })).ok, '游客可以继续使用 ' + cut);
      sync.stop();
    }
    const reopened = await device(data, { recover: true });
    assert.ok(['idle', 'unlinked'].includes(reopened.sync.status().state), cut);
    assert.ok(reopened.local.librarySnapshot().items.some(item => item.note === 'guest-only'), cut);
    assert.ok((await cloud()).items.some(item => item.note === 'cloud-only'), '中断不能用旧库误删云端 ' + cut);
    reopened.sync.stop();
  }
});

test('关联后续写入和补偿连续失败，退出后游客不能看到云端私有备注', async t => {
  const { device, userId, cloud } = await fixture(t);
  const a = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:private', { note: 'cloud-only' }); });
  await a.link();
  for (const stop of [library.FAVORITES_CLOUD_MIRROR_KEY, store.LIBRARY_SIGNAL_KEY]) {
    const b = await device();
    await b.edit(doc => { library.addLibraryItem(doc, 'alpha:guest'); });
    const set = b.storage.setItem.bind(b.storage);
    let failed = false;
    b.storage.setItem = (k, v) => {
      if (k === stop) failed = true;
      if (failed) throw Object.assign(Error('storage unavailable'), { name: 'SecurityError' });
      set(k, v);
    };
    await assert.rejects(b.link());
    b.storage.setItem = set;
    b.storage.removeItem(ACCOUNT_HINT_KEY);
    await b.sync.unlink({ force: true, expectedUserId: userId });
    for (const local of [b.local, b.open()]) {
      await local.ensureLibrary({ silent: true });
      assert.ok(!local.librarySnapshot().items.some(x => x.key === 'alpha:private'), stop);
    }
    assert.ok((await cloud()).items.some(item => item.note === 'cloud-only'));
  }
});

test('另一页尚未收到存储事件，普通手动同步也要先读取与镜像对应的最新库', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device();
  await a.link();
  const b = await device(a.storage.data);
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:new', { note: 'A' }); });
  await a.sync.syncNow();
  assert.equal((await cloud()).items.length, 1);
  assert.equal(b.local.librarySnapshot().items.length, 0);
  await b.sync.syncNow();
  assert.equal(b.sent.length, 0);
  assert.equal(b.local.librarySnapshot().items[0].note, 'A');
  assert.equal((await cloud()).items[0].note, 'A');
  await a.edit(doc => { library.removeLibraryItems(doc, ['alpha:new']); });
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(b.sent.length, 0);
  assert.equal(b.local.librarySnapshot().items.length, 0);
  assert.equal((await cloud()).items.length, 0);
});

test('首联时同一 ID 的预制夹在本机改过名，按名称保留归属并核对夹数上限', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device(), b = await device();
  await a.link();
  await b.edit(doc => {
    library.renameFolder(doc, doc.folders[0].id, '本机自定');
    library.addLibraryItem(doc, 'alpha:member');
    library.setFolderMembership(doc, ['alpha:member'], doc.folders[0].id, true);
  });
  const review = await b.preview();
  assert.equal(review.mergedFolders, 6);
  assert.equal((await b.link(review)).state, 'idle');
  const saved = await cloud();
  assert.equal(saved.folders.find(row => row.id === saved.memberships[0].folderId).name, '本机自定');
  const c = await device();
  await c.edit(doc => {
    library.renameFolder(doc, doc.folders[0].id, '本机自定');
    library.addLibraryItem(doc, 'alpha:same');
    library.setFolderMembership(doc, ['alpha:same'], doc.folders[0].id, true);
    while (doc.folders.length < library.FAVORITES_LIBRARY_LIMITS.maxFolders) library.createFolder(doc, '本机夹' + doc.folders.length);
  });
  const full = await c.preview();
  assert.equal(full.mergedFolders, 101, '同名夹只保留一份');
  assert.equal(full.mergeError.code, 'FOLDER_LIMIT');
  await assert.rejects(c.link(full), { code: 'FOLDER_LIMIT' });
  await c.edit(doc => { library.deleteFolder(doc, doc.folders.at(-1).id); });
  assert.equal((await c.link()).state, 'idle');
  const merged = await cloud();
  const targetId = saved.folders.find(row => row.name === '本机自定').id;
  assert.deepEqual(merged.memberships.map(row => row.folderId), [targetId, targetId]);
});

test('首联预览用别名归一后的实际身份，等锁期间别名变化使确认失效', async t => {
  const { device, cloud } = await fixture(t);
  const book = { id: 'community' };
  const a = await device(), b = await device(undefined, { codexes: [book] });
  await a.edit(doc => { library.addLibraryItem(doc, 'community:old', { note: '旧稿' }); });
  await a.link();
  await b.edit(doc => { library.addLibraryItem(doc, 'community:new', { note: '新稿' }); });
  const first = await b.preview();
  assert.equal(first.merged, 2);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  b.storage.locks = { async request(name, options, run) {
    entered.resolve();
    await release.promise;
    return run({ name });
  } };
  const pending = b.link(first);
  await entered.promise;
  book.entryAliases = { old: 'new' };
  b.local.refreshLibraryCodexes();
  release.resolve();
  await assert.rejects(pending, error => error.code === 'REPLACE_PLAN_CHANGED' && error.preview.merged === 1);
  b.storage.locks = null;
  assert.deepEqual(b.sent, []);
  const current = await b.preview();
  assert.deepEqual([current.cloud, current.merged, current.overlap, current.localOnly, current.changedNotes], [1, 1, 1, 0, 1]);
  assert.equal((await b.link(current)).state, 'idle');
  const rows = (await cloud()).items;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'community:new');
  assert.match(rows[0].note, /旧稿/);
  assert.match(rows[0].note, /新稿/);
  assert.ok(b.sent.findIndex(op => op.type === 'item.put') < b.sent.findIndex(op => op.type === 'item.del'));
});

test('合并别名后的超长备注在本机留全文，在新键上传前保留原云端备注和归属', async t => {
  const { device, cloud, userId } = await fixture(t);
  const book = { id: 'community', entryAliases: { old: 'new' } };
  const a = await device(), b = await device(undefined, { codexes: [book] });
  const left = '甲'.repeat(10000), right = '乙'.repeat(10000);
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:old', { note: left });
    library.setFolderMembership(doc, ['community:old'], doc.folders[0].id, true);
  });
  await a.link();
  await b.edit(doc => { library.addLibraryItem(doc, 'community:new', { note: right }); });
  const review = await b.preview();
  assert.equal(review.longNotes, 1);
  assert.equal((await b.link(review)).error?.code, 'LONG_NOTE');
  for (const aliases of [undefined, { old: 'new' }]) {
    book.entryAliases = aliases;
    await b.sync.start({ userId });
    assert.equal(b.sync.status().error?.code, 'LONG_NOTE');
    const saved = await cloud();
    assert.equal(saved.items.length, 1);
    assert.equal(saved.items[0].note, left);
    assert.equal(saved.memberships[0].itemKey, 'community:old');
    assert.equal(b.local.librarySnapshot().items[0].note.length, 20007);
  }
  await b.edit(doc => { doc.items[0].note = '已手动整理'; });
  await b.sync.syncNow();
  const saved = await cloud();
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].note, '已手动整理');
  assert.equal(saved.memberships[0].itemKey, 'community:new');
});

async function linkedAlias(t, both = false) {
  const { device, cloud, userId } = await fixture(t);
  const a = await device(), options = { codexes: [{ id: 'community', entryAliases: { old: 'new' } }] };
  const b = await device(undefined, options);
  const original = '旧'.repeat(10000);
  const other = '新'.repeat(10000);
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:old', { note: original });
    library.setFolderMembership(doc, ['community:old'], doc.folders[0].id, true);
    if (both) {
      library.addLibraryItem(doc, 'community:new', { note: other });
      library.setFolderMembership(doc, ['community:new'], doc.folders[1].id, true);
    }
  });
  await a.link();
  if (!both) await b.edit(doc => {
    library.addLibraryItem(doc, 'community:new', { note: other });
    library.setFolderMembership(doc, ['community:new'], doc.folders[1].id, true);
  });
  assert.equal((await b.link()).error?.code, 'LONG_NOTE');
  const ids = b.local.librarySnapshot().folders.map(x => x.id);
  return { a, b, ids, cloud, original, options, userId };
}

const folderIds = doc => doc.memberships.map(row => row.folderId).sort();

test('唯一云端旧键被取消后，异名本机项和归属一同消失，不能用空备注复活', async t => {
  const { a, b, cloud } = await linkedAlias(t);
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:old']); });
  await a.sync.syncNow();
  assert.equal((await cloud()).items.length, 0);
  b.sent.length = 0;
  await b.sync.syncNow();
  const saved = await cloud();
  assert.deepEqual([saved.items.length, saved.memberships.length], [0, 0]);
  assert.deepEqual([b.local.librarySnapshot().items.length, b.local.librarySnapshot().memberships.length], [0, 0]);
  assert.equal(b.sent.length, 0);
  assert.equal(b.sync.status().state, 'idle');
});

test('等待整理超长备注时，两端可用不同键互改归属，重连也不回滚旧归属', async t => {
  const { a, b, cloud, ids, userId, original, options } = await linkedAlias(t);
  let saved = await cloud();
  assert.deepEqual(folderIds(saved), ids.slice(0, 2).sort());
  assert.equal(saved.items[0].note, original);
  assert.ok(saved.memberships.every(row => row.itemKey === 'community:old'));
  await a.edit(doc => {
    library.setFolderMembership(doc, ['community:old'], ids[0], false);
    library.setFolderMembership(doc, ['community:old'], ids[2], true);
  });
  await a.sync.syncNow();
  options.codexes[0].entryAliases = undefined;
  await b.sync.start({ userId });
  assert.deepEqual(folderIds(b.local.librarySnapshot()), [ids[1], ids[2]].sort());
  assert.equal(b.sync.status().error?.code, 'LONG_NOTE');
  await b.edit(doc => {
    library.setFolderMembership(doc, ['community:new'], ids[1], false);
    library.setFolderMembership(doc, ['community:new'], ids[3], true);
  });
  await b.sync.syncNow();
  saved = await cloud();
  assert.deepEqual(folderIds(saved), [ids[2], ids[3]].sort());
  assert.equal(saved.items[0].note, original);
  await a.sync.syncNow();
  assert.deepEqual(folderIds(a.local.librarySnapshot()), [ids[2], ids[3]].sort());
  options.codexes[0].entryAliases = { old: 'new' };
  await b.edit(doc => { doc.items[0].note = '整理完毕'; });
  await b.sync.syncNow();
  saved = await cloud();
  assert.deepEqual(saved.items.map(row => [row.key, row.note]), [['community:new', '整理完毕']]);
  assert.deepEqual(folderIds(saved), [ids[2], ids[3]].sort());
  assert.ok(saved.memberships.every(row => row.itemKey === 'community:new'));
  assert.equal(b.sync.status().state, 'idle');
});

test('云端新键已存在时，另一端清理旧键不会连带清空新键', async t => {
  const { a, b, cloud, ids } = await linkedAlias(t, true);
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:old']); });
  await a.sync.syncNow();
  await b.sync.syncNow();
  const saved = await cloud();
  assert.deepEqual(saved.items.map(row => row.key), ['community:new']);
  assert.ok(saved.memberships.some(row => row.itemKey === 'community:new' && row.folderId === ids[1]));
  assert.equal(b.local.librarySnapshot().items[0].key, 'community:new');
});

test('切换书目后首次拉取先识别刚生效的别名，旧键已取消时不再上传新键', async t => {
  const { device, cloud } = await fixture(t);
  const book = { id: 'community' };
  const a = await device(), b = await device(undefined, { codexes: [book] });
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:old', { note: '跨版本' });
    library.setFolderMembership(doc, ['community:old'], doc.folders[0].id, true);
  });
  await a.link();
  await b.link();
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:old']); });
  await a.sync.syncNow();
  book.entryAliases = { old: 'new' };
  b.local.refreshLibraryCodexes();
  await b.edit(doc => { doc.items[0].note = '本机刚做的整理'; });
  assert.deepEqual(b.local.librarySnapshot().items.map(row => row.key), ['community:new']);
  b.sent.length = 0;
  await b.sync.syncNow();
  assert.equal((await cloud()).items.length, 0);
  assert.equal(b.local.librarySnapshot().items.length, 0);
  assert.deepEqual(b.sent, []);
});

test('多条云端旧键合到同一项，只在最后一条被取消时删除本机项', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device();
  const b = await device(undefined, { codexes: [{ id: 'community', entryAliases: { left: 'new', right: 'new' } }] });
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:left', { note: '甲'.repeat(10000) });
    library.addLibraryItem(doc, 'community:right', { note: '乙'.repeat(10000) });
    library.setFolderMembership(doc, ['community:left', 'community:right'], doc.folders[0].id, true);
  });
  await a.link();
  assert.equal((await b.link(null, 'cloud')).error?.code, 'LONG_NOTE');
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:left']); });
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(b.local.librarySnapshot().items.length, 1);
  assert.equal(b.local.librarySnapshot().memberships.length, 1);
  assert.equal((await cloud()).items[0].key, 'community:right');
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:right']); });
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(b.local.librarySnapshot().items.length, 0);
  assert.equal((await cloud()).items.length, 0);
});

test('拉取回包或获取写锁期间更新书目，旧编号取消不能变成新收藏', async t => {
  for (const mode of ['response', 'lock', 'in-place', 'prepared']) await t.test(mode, async t => {
    const { device, cloud } = await fixture(t);
    const book = { id: 'community' }, options = { codexes: [book] };
    const a = await device(), b = await device(undefined, options);
    await a.edit(doc => {
      library.addLibraryItem(doc, 'community:old', { note: '保留或取消' });
      library.setFolderMembership(doc, ['community:old'], doc.folders[0].id, true);
    });
    await a.link();
    await b.link();
    if (mode === 'prepared') await b.edit(doc => {
      for (let i = 0; i < 1000; i++) doc.items.push({ key: 'other:' + i, note: '', addedAt: null });
    });
    await a.edit(doc => { library.removeLibraryItems(doc, ['community:old']); });
    await a.sync.syncNow();
    const ready = Promise.withResolvers(), proceed = Promise.withResolvers();
    let pauseInLock = false;
    b.storage.locks = { async request(name, opts, run) {
      if (pauseInLock) { pauseInLock = false; ready.resolve(); await proceed.promise; }
      return run({ name });
    } };
    options.intercept = async (url, init, send) => {
      const result = await send(url, init);
      if (url.endsWith('/pull')) {
        options.intercept = null;
        if (mode === 'response') { ready.resolve(); await proceed.promise; }
        else pauseInLock = true;
      }
      return result;
    };
    b.sent.length = 0;
    const pending = b.sync.syncNow();
    await ready.promise;
    if (mode === 'in-place') book.entryAliases = { old: 'new' };
    else options.codexes = [{ id: 'community', entryAliases: { old: 'new' } }];
    b.local.refreshLibraryCodexes();
    proceed.resolve();
    await pending;
    assert.ok(!b.sent.some(op => op.key?.startsWith('community:')));
    assert.ok(!(await cloud()).items.some(item => item.key.startsWith('community:')));
    assert.ok(!b.local.librarySnapshot().items.some(item => item.key.startsWith('community:')));
  });
});

test('空增量回包期间书目合并编号，不得在计算差异时清除尚未合并的云端备注', async t => {
  const { device, cloud } = await fixture(t);
  const book = { id: 'community' }, options = { codexes: [book] };
  const b = await device(undefined, options);
  await b.edit(doc => {
    library.addLibraryItem(doc, 'community:old', { note: '甲'.repeat(10000) });
    library.addLibraryItem(doc, 'community:new', { note: '乙'.repeat(10000) });
  });
  await b.link();
  const original = (await cloud()).items.map(row => [row.key, row.note]);
  assert.equal(original.length, 2);
  b.sent.length = 0;
  options.intercept = async (url, init, send) => {
    const result = await send(url, init);
    if (url.endsWith('/pull')) {
      options.intercept = null;
      assert.deepEqual((await result.clone().json()).items, []);
      book.entryAliases = { old: 'new' };
      b.local.refreshLibraryCodexes();
    }
    return result;
  };
  await b.sync.syncNow();
  assert.deepEqual(b.sent.filter(op => op.type === 'item.del'), []);
  assert.deepEqual((await cloud()).items.map(row => [row.key, row.note]), original);
  assert.equal(b.local.librarySnapshot().items[0].note.length, 20007);
  assert.equal(b.sync.status().error?.code, 'LONG_NOTE');
});

test('多旧键的同一归属按并集拉取，移除一份不能删掉或复制另一份', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device();
  const b = await device(undefined, { codexes: [{ id: 'community', entryAliases: { left: 'new', right: 'new' } }] });
  const pair = ['community:left', 'community:right'];
  await a.edit(doc => {
    library.addLibraryItem(doc, pair[0], { note: '甲'.repeat(10000) });
    library.addLibraryItem(doc, pair[1], { note: '乙'.repeat(10000) });
    library.setFolderMembership(doc, pair, doc.folders[0].id, true);
  });
  await a.link();
  await b.link(null, 'cloud');
  for (const key of pair) {
    await a.edit(doc => { library.setFolderMembership(doc, [key], doc.folders[0].id, false); });
    await a.sync.syncNow();
    const expected = (await cloud()).memberships;
    assert.equal(expected.length, key === pair[0] ? 1 : 0);
    b.sent.length = 0;
    await b.sync.syncNow();
    assert.deepEqual(b.sent, []);
    assert.deepEqual((await cloud()).memberships, expected);
    assert.equal(b.local.librarySnapshot().memberships.length, expected.length);
  }
});

test('云端新旧键各有备注，撤销新键不能连带删除另一份未迁移的旧备注', async t => {
  const { a, b, cloud, original } = await linkedAlias(t, true);
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:new']); });
  await a.sync.syncNow();
  assert.deepEqual((await cloud()).items.map(row => row.key), ['community:old']);
  b.sent.length = 0;
  await b.sync.syncNow();
  assert.deepEqual((await cloud()).items.map(row => row.key), ['community:old']);
  assert.equal((await cloud()).items[0].note, original);
  assert.equal(b.local.librarySnapshot().items[0].note.length, 20007);
  assert.ok(!b.sent.some(op => op.type === 'item.del'));
});

test('云端移除一项时，只清除该旧编号独占的归属，其他编号保持原样', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device();
  const b = await device(undefined, { codexes: [{ id: 'community', entryAliases: { left: 'new', right: 'new' } }] });
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:left', { note: '甲'.repeat(10000) });
    library.addLibraryItem(doc, 'community:right', { note: '乙'.repeat(10000) });
    library.setFolderMembership(doc, ['community:left'], doc.folders[0].id, true);
    library.setFolderMembership(doc, ['community:right'], doc.folders[1].id, true);
  });
  await a.link();
  const kept = a.local.librarySnapshot().folders[1].id;
  await b.link(null, 'cloud');
  await a.edit(doc => { library.removeLibraryItems(doc, ['community:left']); });
  await a.sync.syncNow();
  assert.deepEqual(folderIds(await cloud()), [kept]);
  b.sent.length = 0;
  await b.sync.syncNow();
  assert.deepEqual(folderIds(await cloud()), [kept]);
  assert.deepEqual(folderIds(b.local.librarySnapshot()), [kept]);
  assert.deepEqual(b.sent, []);
});

test('一次上传拆成多批时，中途切换书目须重算未发批次', async t => {
  const { device, cloud } = await fixture(t);
  const options = { codexes: [{ id: 'community' }] };
  const b = await device(undefined, options);
  await b.link();
  await b.edit(doc => {
    for (let i = 0; i < 210; i++) doc.items.push({ key: 'community:x' + i, addedAt: null, note: '' });
    doc.items.push({ key: 'community:old', addedAt: null, note: '迁移' });
  });
  let changed = false;
  options.intercept = async (url, init, send) => {
    const result = await send(url, init);
    if (!changed && url.endsWith('/push')) {
      changed = true;
      options.codexes[0].entryAliases = { old: 'new' };
      b.local.refreshLibraryCodexes();
    }
    return result;
  };
  b.sent.length = 0;
  await b.sync.syncNow();
  assert.ok(changed);
  assert.equal(b.sync.status().state, 'idle');
  assert.ok(!b.sent.some(op => op.key === 'community:old'));
  assert.equal((await cloud()).items.length, 211);
  assert.equal((await cloud()).items.find(row => row.key === 'community:new')?.note, '迁移');
});

test('同一收藏的三个编号合并后，任意撤销顺序都保留其余编号的归属并集', () => {
  const keys = ['x:a', 'x:b', 'x:c'], canonical = keys[2];
  const folders = [{ id: 'fa', name: 'A', order: 0 }, { id: 'fb', name: 'B', order: 1 }];
  const has = (mask, i) => Boolean(mask & (1 << i));
  const longNote = 'X'.repeat(20003);
  // 每个编号一位，两个夹各用三位。期望值直接从云端最终集合算，不沿用客户端的镜像算法。
  function check(initial, members, removed, toggled, reverse) {
    const mirror = emptyMirror('synthetic');
    const local = { folders: structuredClone(folders), items: [{ key: canonical, note: longNote }], memberships: [] };
    const surviving = initial & ~removed;
    const events = [], expected = [];
    keys.forEach((key, i) => {
      if (has(initial, i)) mirror.items[key] = { h: noteHash(key), r: 1, ...(key !== canonical && { alias: canonical }) };
    });
    folders.forEach(({ id, name, order }) => {
      mirror.folders[id] = { n: name, o: order };
      const offset = 3 * order;
      if ((members >> offset) & initial) local.memberships.push({ itemKey: canonical, folderId: id });
      if (((members ^ toggled) >> offset) & surviving) expected.push(id);
      keys.forEach((key, i) => {
        const present = has(members, offset + i);
        if (present) mirror.members[key + '\n' + id] = 2;
        if (has(surviving, i) && has(toggled, offset + i)) events.push({ key, folderId: id, deleted: present });
      });
    });
    keys.forEach((key, i) => { if (has(removed, i)) events.push({ key, deleted: true }); });
    if (reverse) events.reverse();
    const page = { items: [], memberships: [], cursor: 120, generation: 1 };
    events.forEach((row, i) => (row.folderId ? page.memberships : page.items).push({ ...row, seq: i + 10 }));
    applyPage(local, mirror, page);
    const detail = JSON.stringify({ initial, members, removed, toggled, reverse });
    assert.equal(local.items.length, surviving ? 1 : 0, detail);
    assert.deepEqual(folderIds(local), expected, detail);
    const ops = diffLibrary(local, mirror);
    // 仅当新键已存在时才可补齐其尚缺的归属，不能把被动拉取转成另一旧键的写操作。
    assert.ok(ops.every(op => has(surviving, 2) && op.type === 'member.put' && op.key === canonical), detail);
  }
  for (let initial = 1; initial < 8; initial++) {
    const available = initial | (initial << 3);
    for (let members = 0; members < 64; members++) {
      if (members & ~available) continue;
      for (let removed = 0; removed < 8; removed++) {
        if (removed & ~initial) continue;
        for (const toggled of [0, 1, 2, 4, 8, 16, 32, 7, 56, 63, 21, 42]) {
          if (toggled & ~available) continue;
          for (const reverse of [false, true]) check(initial, members, removed, toggled, reverse);
        }
      }
    }
  }
});

test('只用云端迁移别名，新键写成后丢失回执不会先删原件，重试不重复备注', async t => {
  const { device, cloud } = await fixture(t);
  const a = await device();
  await a.edit(doc => {
    library.addLibraryItem(doc, 'community:old', { note: '唯一原件' });
    library.setFolderMembership(doc, ['community:old'], doc.folders[0].id, true);
  });
  await a.link();
  let lost = false;
  const b = await device(undefined, { codexes: [{ id: 'community', entryAliases: { old: 'new' } }],
    async intercept(url, options, send) {
      const response = await send(url, options);
      if (!lost && url.endsWith('/push')) { lost = true; throw Error('response lost'); }
      return response;
    } });
  assert.equal((await b.link(null, 'cloud')).state, 'error');
  assert.ok(lost);
  assert.deepEqual((await cloud()).items.map(item => item.key).sort(), ['community:new', 'community:old']);
  assert.ok(!b.sent.some(op => op.type === 'item.del'));
  await b.sync.syncNow();
  assert.equal(b.sync.status().error, null);
  const saved = await cloud();
  assert.deepEqual(saved.items.map(item => item.key), ['community:new']);
  assert.equal(saved.items[0].note, '唯一原件');
  assert.equal(saved.memberships.length, 1);
  assert.equal(saved.memberships[0].itemKey, 'community:new');
});

test('锁外更换整份书目时，即使只有本机收藏命中别名，也要重新确认同步范围', async t => {
  const { device } = await fixture(t);
  const options = { codexes: [{ id: 'community' }] };
  const b = await device(undefined, options);
  await b.edit(doc => { library.addLibraryItem(doc, 'community:old', { note: '未确认' }); });
  const review = await b.preview();
  b.storage.locks = { async request(name, opts, run) {
    options.codexes = [{ id: 'community', entryAliases: { old: 'new' } }];
    return run({ name });
  } };
  await assert.rejects(b.link(review), { code: 'REPLACE_PLAN_CHANGED' });
  assert.equal(b.sent.length, 0);
  assert.equal(JSON.parse(b.storage.getItem(key)).items[0].key, 'community:old');
});

test('双方单独可用但合并超限，拒绝关联并保留原库，确认后仍可只用云端', async t => {
  const { device } = await fixture(t);
  const a = await device(), b = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:remote'); });
  await a.link();
  await b.edit(doc => fill(doc));
  const before = b.storage.getItem(key);
  const preview = await b.preview();
  assert.equal(preview.mergeError?.code, 'LIBRARY_TOO_LARGE');
  assert.equal(preview.cloudError, undefined);
  await assert.rejects(b.link(preview), { code: 'LIBRARY_TOO_LARGE' });
  assertUnlinked(b, before);
  const restored = await b.link(preview, 'cloud');
  assert.equal(restored.state, 'idle');
  assert.deepEqual(b.local.librarySnapshot().items.map(item => item.key), ['alpha:remote']);
});

test('浏览器配额不足时整次关联回滚，不能留下云端游标、归属或未确认更新', async t => {
  const { device } = await fixture(t);
  const a = await device(), b = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:remote'); });
  await a.link();
  await b.edit(doc => { library.addLibraryItem(doc, 'alpha:local'); });
  const before = b.storage.getItem(key);
  const updates = [];
  b.local.subscribeLibrary(doc => updates.push(doc.items.length));
  const preview = await b.preview();
  for (const fail of [key, library.FAVORITES_CLOUD_MIRROR_KEY, scopeKey]) {
    b.storage.fail = fail;
    await assert.rejects(b.link(preview), { code: 'QUOTA' });
    assertUnlinked(b, before);
    assert.deepEqual(updates, []);
    assert.equal(b.local.librarySnapshot().items.length, 1);
  }
  b.storage.fail = '';
  assert.equal((await b.link(preview)).state, 'idle');
  assert.equal(b.local.librarySnapshot().items.length, 2);
  assert.equal(updates[0], 2);
});

test('条数上限与字节预算各自核对，另一种方式仍可使用', async t => {
  const { device } = await fixture(t);
  const a = await device(), b = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:remote'); });
  await a.link();
  await b.edit(doc => {
    doc.items = Array.from({ length: maxItems }, (_, i) => ({ key: 'a:' + i, addedAt: null, note: '' }));
  });
  const before = b.storage.getItem(key);
  const preview = await b.preview();
  assert.equal(preview.merged, maxItems + 1);
  assert.equal(preview.mergeError?.code, 'TOO_MANY_ITEMS');
  assert.equal(preview.cloudError, undefined);
  await assert.rejects(b.link(preview), { code: 'TOO_MANY_ITEMS' });
  assertUnlinked(b, before);
});

test('多端累积的大备注让云端本身超过本机预算，两种方式均不能覆盖当前库', async t => {
  const { device, userId, fetch } = await fixture(t);
  // 单次请求、每条备注与云端条数均合法，完整云端超过 2 MiB。
  for (let batch = 0; batch < 5; batch++) {
    const ops = Array.from({ length: 7 }, (_, i) => ({
      opId: crypto.randomUUID(), type: 'item.put', key: `alpha:cloud-${batch}-${i}`, note: '字'.repeat(20_000),
    }));
    const response = await fetch('/api/sync/push', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-expected-user-id': userId },
      body: JSON.stringify({ generation: 1, ops }) });
    assert.equal(response.status, 200);
  }
  const b = await device();
  await b.edit(doc => { library.addLibraryItem(doc, 'alpha:keep', { note: '只在本机' }); });
  const before = b.storage.getItem(key);
  const preview = await b.preview();
  assert.equal(preview.cloud, 35);
  assert.equal(preview.mergeError?.code, 'LIBRARY_TOO_LARGE');
  assert.equal(preview.cloudError?.code, 'LIBRARY_TOO_LARGE');
  for (const mode of ['merge', 'cloud']) {
    await assert.rejects(b.link(preview, mode), { code: 'LIBRARY_TOO_LARGE' });
    assertUnlinked(b, before);
  }
});

test('等待写锁期间换号或追加备注，旧确认不得越过账号与容量复核', async t => {
  const { device } = await fixture(t);
  const a = await device();
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:remote'); });
  await a.link();
  for (const action of ['switch', 'edit']) {
    const b = await device();
    const preview = await b.preview();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    b.storage.locks = { async request(name, options, run) {
      entered.resolve();
      await release.promise;
      return run({ name });
    } };
    const linking = b.link(preview);
    await entered.promise;
    b.storage.locks = null;
    if (action === 'switch') b.storage.setItem(ACCOUNT_HINT_KEY, JSON.stringify({ id: 'another-account' }));
    else assert.ok((await b.open().commitLibrary(doc => fill(doc), { silent: true })).ok);
    const before = b.storage.getItem(key);
    release.resolve();
    await assert.rejects(linking, error => action === 'switch' ? error.code === 'ACCOUNT_CHANGED'
      : error.code === 'REPLACE_PLAN_CHANGED' && error.preview.mergeError?.code === 'LIBRARY_TOO_LARGE');
    assertUnlinked(b, before);
  }
});

test('只有最后一页的收藏夹归属超额时，前一页不能先写进本机', async t => {
  const { device } = await fixture(t);
  const a = await device(), b = await device();
  await a.edit(doc => {
    doc.items = Array.from({ length: 1001 }, (_, i) => ({ key: 'alpha:' + i, addedAt: null, note: '' }));
    library.setFolderMembership(doc, library.libraryKeys(doc), doc.folders[0].id, true);
  });
  await a.link();
  await b.edit(doc => fill(doc, 75_000));
  const before = b.storage.getItem(key);
  const preview = await b.preview();
  assert.equal(preview.mergeError?.code, 'LIBRARY_TOO_LARGE');
  await assert.rejects(b.link(preview), { code: 'LIBRARY_TOO_LARGE' });
  assertUnlinked(b, before);
  await b.edit(doc => { doc.items[0].note = '本机'; });
  assert.equal((await b.link()).state, 'idle');
  const merged = b.local.librarySnapshot();
  assert.equal(merged.items.length, 1002);
  assert.equal(merged.memberships.length, 1001);
  assert.equal(merged.items.find(item => item.key === 'alpha:local').note, '本机');
});

test('合并后的超长备注预先提醒，手动与重连都显示部分同步，备份保留全文和归属', async t => {
  const { device, cloud, userId } = await fixture(t);
  const a = await device(), b = await device();
  const left = '甲'.repeat(10_000), right = '乙'.repeat(10_000);
  await a.edit(doc => { library.addLibraryItem(doc, 'alpha:same', { note: left }); });
  await a.link();
  await b.edit(doc => {
    library.addLibraryItem(doc, 'alpha:same', { note: right });
    library.setFolderMembership(doc, ['alpha:same'], doc.folders[1].id, true);
  });
  const preview = await b.preview();
  assert.equal(preview.longNotes, 1);
  const linked = await b.link(preview);
  assert.equal(linked.error?.code, 'LONG_NOTE');
  assert.equal(viewState({ user: { id: userId }, status: linked }), 'partial');
  const live = await cloud();
  assert.equal(live.items[0].note, left);
  assert.equal(live.memberships.length, 1);
  await b.sync.start({ userId });
  assert.equal(b.sync.status().error?.code, 'LONG_NOTE');
  const automatic = b.sync.status();
  const meta = syncStatusMeta(viewState({ user: { id: userId }, status: automatic }), automatic);
  assert.match(meta.pillText, /仅本机/);
  assert.match(meta.sub, /超长备注/);
  const full = b.local.librarySnapshot();
  assert.equal(full.items[0].note, left + '\n\n---\n\n' + right);
  const saved = library.parseLibraryBackup(backupStore.serializeLibraryFavorites({ library: full }));
  assert.equal(saved.library.items[0].note, full.items[0].note);
  assert.deepEqual(saved.library.memberships, full.memberships);
});

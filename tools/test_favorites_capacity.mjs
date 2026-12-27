// 大库边界。浏览器存储、时钟及网络事件是夹具，请求直接进入真实 Pages 处理器与内存 D1/R2。
import assert from 'node:assert/strict';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import { advance, freezeClock, handlerFetch, makeAccountEnv, restoreClock, signInAs } from './account-test-harness.mjs';
import { onRequestPost as push } from '../functions/api/sync/push.js';
import { onRequestPost as pull } from '../functions/api/sync/pull.js';
import { readLiveLibrary } from '../functions/_sync.js';
import { ACCOUNT_HINT_KEY } from '../site/assets/app/account-client.js';
import { syncStatusMeta } from '../site/assets/app/account-ui-state.js';
import { CLOUD_MIRROR_KEY, createFavoritesSync, readMirror } from '../site/assets/app/favorites-sync.js';
import { FAVORITES_TRANSFER_MAX_BYTES } from '../site/assets/app/favorites-transfer.js';

const { core, library, store, backupStore } = await loadFavoritesTestModules();
const { maxBytes, maxItems } = library.FAVORITES_LIBRARY_LIMITS;
const { maxFileBytes } = core.FAVORITES_BACKUP_LIMITS;
const now = '2026-12-27T00:00:00.000Z';
const key = library.FAVORITES_LIBRARY_STORAGE_KEY;
assert.equal(maxFileBytes, 3 * 1024 * 1024);
assert.equal(maxBytes, 2 * 1024 * 1024);
assert.equal(FAVORITES_TRANSFER_MAX_BYTES, maxBytes);
assert.equal(maxItems, 30_000);

function memory() {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null,
    setItem(k, v) { if (this.ignore !== k) data.set(k, String(v)); },
    removeItem: k => data.delete(k),
  };
}

function open(storage, getLocks = () => null) {
  return store.createLibraryStore({ getStorage: () => storage, getLocks, eventTarget: null, notify() {} });
}

async function populate(local, count, filed) {
  assert.ok((await local.ensureLibrary({ silent: true })).ok);
  const saved = await local.commitLibrary(draft => {
    draft.folders = filed ? [draft.folders[1]] : [];
    const full = count === maxItems;
    draft.items = Array.from({ length: count }, (_, i) => ({
      key: 'alpha:' + String(i).padStart(full ? 5 : 38, '0'), addedAt: full ? null : now, note: '',
    }));
    if (filed) {
      draft.memberships = draft.items.map(({ key: itemKey }) => ({ itemKey, folderId: draft.folders[0].id, addedAt: now }));
    }
    draft.items[0].noteParts = ['第一份原文\n尾部空白 ', '正文本身\n\n---\n\n也有分隔符'];
    draft.items[0].note = draft.items[0].noteParts.join('\n\n---\n\n');
    draft.items.at(-1).note = '最后一条';
    if (full) draft.items[1].note = 'x'.repeat(maxBytes - Buffer.byteLength(JSON.stringify(draft)));
  }, { silent: true });
  assert.ok(saved.ok, '样本必须能由实际本机写入口保存');
}

for (const count of [9000, 18000, maxItems]) {
  const storage = memory();
  const source = open(storage);
  await populate(source, count, count === 9000);
  const before = storage.getItem(key);
  const bytes = Buffer.byteLength(before);
  assert.ok(bytes <= maxBytes);
  if (count === maxItems) assert.equal(bytes, maxBytes);
  const doc = source.librarySnapshot();
  const text = backupStore.serializeLibraryFavorites({ library: doc, exportedAt: now });
  const size = Buffer.byteLength(text);
  assert.ok(size > maxBytes && size <= maxFileBytes && size - bytes <= count * 16 + 1024);
  assert.throws(() => backupStore.serializeLibraryFavorites({ library: doc, maxBytes: FAVORITES_TRANSFER_MAX_BYTES }),
    { code: 'FILE_TOO_LARGE' });
  const backup = library.parseLibraryBackup(text);
  const targetStorage = memory();
  const target = open(targetStorage);
  const adapter = backupStore.createFavoritesBackupStore(target);
  const current = (await adapter.readCurrent()).library;
  const preview = library.previewLibraryRestore({ backup, currentLibrary: current });
  assert.equal(preview.plans.replace.stats.all.total, count);
  if (count === maxItems) assert.equal(preview.errors.merge.code, 'LIBRARY_TOO_LARGE', '预置夹仍须计入本机预算');
  await adapter.restore({ backup, mode: 'replace', expectedReplaceReview: preview.plans.replace.replaceReview });
  const restored = JSON.parse(targetStorage.getItem(key));
  assert.equal(restored.libraryId, current.libraryId);
  for (const field of ['items', 'folders', 'memberships']) {
    assert.ok(JSON.stringify(restored[field]) === JSON.stringify(doc[field]), '完整恢复 ' + field);
  }
  assert.ok(storage.getItem(key) === before);
  console.log('JSON', { count, bytes, size });
}

// V1 没有逐项时间。首次转换不应因系统补出的时间戳卡死，已在 V2 中的真实元数据要保留。
{
  const keys = Array.from({ length: maxItems }, (_, i) => 'alpha:' + String(i).padStart(5, '0'));
  const legacy = memory();
  legacy.setItem(core.ATLAS_FAVORITES_STORAGE_KEY, JSON.stringify(keys));
  const source = open(legacy);
  assert.ok((await source.ensureLibrary({ silent: true })).ok, '原有 3 万条旧收藏能完成首次迁移');
  const migrated = source.librarySnapshot();
  assert.deepEqual(library.libraryKeys(migrated), keys);
  assert.ok(migrated.presetsSeeded && migrated.communityMigrated && migrated.migratedFrom === 'v1');
  assert.ok(Buffer.byteLength(legacy.getItem(key)) <= maxBytes);
  const exported = backupStore.serializeLibraryFavorites({ library: migrated });
  assert.deepEqual(library.libraryKeys(library.parseLibraryBackup(exported).library), keys);

  const v1 = JSON.stringify(core.createFavoritesBackup({ atlasKeys: keys, exportedAt: now }));
  const backup = library.parseLibraryBackup(v1);
  const other = memory();
  other.setItem(key, JSON.stringify(library.normalizeLibrary({
    libraryId: 'previous', migratedFrom: 'v1', presetsSeeded: 1, communityMigrated: true,
    items: [{ key: keys[0], importedAt: now, note: '保留既有备注' }],
  })));
  const target = open(other), adapter = backupStore.createFavoritesBackupStore(target);
  for (const mode of ['replace', 'merge']) {
    const currentLibrary = (await adapter.readCurrent()).library;
    const preview = library.previewLibraryRestore({ backup, currentLibrary });
    assert.ok(preview.plans[mode], mode);
    await adapter.restore({ backup, mode, expectedReplaceReview: preview.plans.replace.replaceReview });
    const restored = target.librarySnapshot();
    assert.deepEqual(library.libraryKeys(restored), keys);
    assert.equal(restored.items[0].importedAt, now);
    assert.equal(restored.items[0].note, '保留既有备注');
  }
}

// 不支持 randomUUID 的浏览器生成 32 位身份。新设备的 UUID 多四个连字符，
// 恢复时既要保留新设备身份，也要原样保留用户内容和迁移标志。
for (const addedAt of [null, now]) {
  const storage = memory(), destination = memory();
  storage.setItem(key, JSON.stringify(library.normalizeLibrary({
    libraryId: '0'.repeat(32), migratedFrom: 'v1', presetsSeeded: 1, communityMigrated: true,
    items: [{ key: 'alpha:test', addedAt, note: '' }],
  })));
  const source = open(storage);
  await source.ensureLibrary({ silent: true });
  const saved = await source.commitLibrary(draft => {
    draft.items[0].note = 'x'.repeat(maxBytes - Buffer.byteLength(JSON.stringify(draft)));
  }, { silent: true });
  assert.ok(saved.ok);
  const raw = storage.getItem(key);
  assert.equal(Buffer.byteLength(raw), maxBytes);
  const doc = source.librarySnapshot();
  const backup = library.parseLibraryBackup(backupStore.serializeLibraryFavorites({ library: doc }));
  const target = open(destination);
  const adapter = backupStore.createFavoritesBackupStore(target);
  const currentLibrary = (await adapter.readCurrent()).library;
  assert.equal(currentLibrary.libraryId.length, 36);
  const preview = library.previewLibraryRestore({ backup, currentLibrary });
  assert.ok(preview.plans.replace, '32 位备用身份的满库可以覆盖恢复到 UUID 设备');
  await adapter.restore({ backup, mode: 'replace', expectedReplaceReview: preview.plans.replace.replaceReview });
  const restored = target.librarySnapshot();
  const stored = destination.getItem(key);
  assert.ok(Buffer.byteLength(stored) <= maxBytes);
  assert.deepEqual(library.parseStoredLibraryDocument(stored), restored);
  assert.equal(restored.libraryId, currentLibrary.libraryId);
  assert.equal(restored.items[0].note, doc.items[0].note);
  assert.equal(restored.items[0].addedAt, addedAt);
  assert.ok(restored.communityMigrated && restored.presetsSeeded && restored.migratedFrom === 'v1');
  const reopened = open(destination);
  await reopened.ensureLibrary({ silent: true });
  assert.deepEqual(reopened.librarySnapshot(), restored);
  assert.ok(!(await reopened.commitLibrary(draft => { draft.items[0].note += 'x'; }, { silent: true })).ok);
  assert.ok(destination.getItem(key) === stored);
  assert.ok(storage.getItem(key) === raw);
}

// 只有引擎自己的定时器受控，不跳过真实存储事务或浏览器模块的异步让步。
class Timers {
  next = null;
  clearTimeout(timer) { if (this.next === timer) this.next = null; }
  setTimeout(run, delay) {
    assert.equal(this.next, null, '同一引擎只应安排一次续传');
    return (this.next = { run, at: Date.now() + delay });
  }
  async fire() {
    const timer = this.next;
    assert.ok(timer, '缺少自动续传');
    this.next = null;
    advance(Math.max(0, timer.at - Date.now()));
    await timer.run();
  }
}

async function device(count = 3, options = {}) {
  const env = makeAccountEnv();
  const account = await signInAs(env, 'bulk@example.com');
  const { userId } = account;
  const storage = memory();
  storage.setItem(ACCOUNT_HINT_KEY, JSON.stringify({ id: userId }));
  const local = open(storage, () => options.writeLock);
  await populate(local, count, true);
  const timers = new Timers();
  const network = Object.assign(new EventTarget(), { navigator: { onLine: true } });
  const events = new EventTarget();
  const server = handlerFetch(env, [
    { match: path => path === '/api/sync/push', handler: push },
    { match: path => path === '/api/sync/pull', handler: pull },
  ], () => account.cookie);
  const locks = { async request(name, { ifAvailable }, run) {
    assert.ok(ifAvailable && !this.held);
    if (options.locked) return run(null);
    this.held = true;
    try { return await run({ name }); } finally { this.held = false; }
  } };
  const requests = [], accepted = [], waits = [], progress = [];
  const sync = createFavoritesSync({
    store: local, getStorage: () => storage, requireHint: true, getLocks: () => locks,
    eventTarget: events, networkTarget: network, timers,
    fetch: async (url, init) => {
      requests.push(url);
      if (url.endsWith('/pull')) {
        if (options.malformed && accepted.length) return Response.json({ ok: true, userId, more: false });
        if (options.stale && accepted.length) return Response.json({ ok: true, userId,
          generation: 1, cursor: 0, items: [], memberships: [], folders: [], more: false });
        return server(url, init);
      }
      if (options.throttle) return Response.json({ ok: false, code: 'RATE_LIMITED' },
        { status: 429, headers: { 'retry-after': options.throttle } });
      const response = await server(url, init);
      if (response.status === 429) waits.push(Number(response.headers.get('retry-after')) * 1000);
      if (response.ok) {
        const ops = JSON.parse(init.body).ops;
        assert.ok(ops.length <= 200);
        accepted.push(...ops.map(op => [op.type, op.key, op.id, op.folderId].join('|')));
        if (options.dropMirror) storage.ignore = CLOUD_MIRROR_KEY;
      }
      return response;
    },
  });
  sync.subscribe(state => { if (state.progress) progress.push(state.progress); });
  await sync.start({ userId });
  const preview = await sync.previewLink({ userId });
  await sync.link({ userId, preview });
  return { sync, local, storage, timers, network, events, requests, accepted, waits, progress, locks, env, userId };
}

freezeClock(Date.parse(now));
try {
  for (const count of [5999, 6000, 9000]) {
    const dev = await device(count);
    const { sync, storage, waits, timers, events, requests, accepted, progress, locks, env, userId } = dev;
    const total = 2 * count + 2; // 每条收藏和归属各一项，另有一个夹和预置夹记账。
    if (count === 5999) assert.deepEqual(waits, []);
    else {
      const status = sync.status();
      assert.equal(status.state, 'syncing');
      assert.equal(status.lastSyncedAt, 0);
      assert.deepEqual(status.progress, { done: 12000, total });
      assert.equal(status.pending, total - 12000);
      assert.equal(await sync.pendingCount(), status.pending);
      assert.match(syncStatusMeta('syncing', status).title, /自动继续/);
      assert.equal(readMirror(storage).awaitingSeq, 12000);
      assert.equal(locks.held, false, '等待限流时不占用同步锁');
      assert.deepEqual(waits, [timers.next.at - Date.now()]);
      const before = requests.length;
      advance(waits[0] - 1);
      events.dispatchEvent(new Event('visibilitychange'));
      await sync.syncNow();
      assert.equal(requests.length, before);
      assert.equal(timers.next.at, status.retryAt);
      await timers.fire();
      assert.ok(requests[before].endsWith('/pull'), '恢复时先读云端，不能重放旧批次');
    }
    assert.equal(sync.status().state, 'idle');
    assert.equal(sync.status().pending, 0);
    assert.equal(timers.next, null);
    assert.ok(progress.every((p, i) => p.total === total && (!i || p.done >= progress[i - 1].done)));
    assert.equal(progress.at(-1).done, total);
    assert.equal(accepted.length, total);
    assert.equal(new Set(accepted).size, total, '确认过的改动没有重复上传');
    const mirror = readMirror(storage);
    assert.equal(mirror.cursor, total);
    assert.equal(mirror.awaitingSeq, undefined);
    const cloud = await readLiveLibrary(env.USER_DB, userId);
    assert.equal(cloud.items.length, count);
    assert.equal(cloud.memberships.length, count);
    assert.equal(cloud.folders.length, 1);
    assert.equal(cloud.items.find(row => row.key === dev.local.librarySnapshot().items[0].key).note,
      dev.local.librarySnapshot().items[0].note);
    console.log('sync', { count, total, waits, confirmed: mirror.cursor });
    sync.stop();
  }

  // 等待时断网、跨页修改本机库、同步锁被占用。重新联网后只上传拿到锁时仍然有效的改动。
  {
    const options = { throttle: '42' };
    const { sync, storage, timers, network, requests, accepted } = await device(3, options);
    const before = requests.length;
    const due = timers.next.at;
    network.navigator.onLine = false;
    network.dispatchEvent(new Event('offline'));
    assert.equal(timers.next, null);
    assert.equal(sync.status().error.code, 'NETWORK');
    await sync.syncNow();
    assert.equal(requests.length, before);
    const peer = open(storage);
    assert.ok((await peer.commitLibrary(draft => library.removeLibraryItems(draft, [draft.items[1].key]))).ok);
    options.throttle = '';
    options.locked = true;
    network.navigator.onLine = true;
    network.dispatchEvent(new Event('online'));
    assert.equal(timers.next.at, due);
    await timers.fire();
    assert.equal(requests.length, before);
    options.locked = false;
    await timers.fire();
    assert.equal(accepted.length, 6);
    assert.equal(sync.status().state, 'idle');
    sync.stop();
  }

  for (const action of ['stop', 'logout', 'switch', 'write-lock']) {
    const options = { throttle: '2' };
    const { sync, timers, storage, requests, userId, env } = await device(3, options);
    const before = requests.length;
    const stale = timers.next.run;
    if (action === 'stop') sync.stop();
    if (action === 'logout') {
      assert.equal((await sync.unlink()).ok, false);
      assert.ok((await sync.unlink({ force: true })).ok);
      assert.equal(readMirror(storage), null);
    }
    if (action === 'switch') {
      const next = await signInAs(env, 'other@example.com');
      storage.setItem(ACCOUNT_HINT_KEY, JSON.stringify({ id: next.userId }));
      await sync.start({ userId: next.userId });
      assert.equal(sync.status().state, 'unlinked');
    }
    if (action === 'write-lock') {
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      options.writeLock = { async request(name, config, run) {
        entered.resolve();
        await release.promise;
        return run();
      } };
      const waking = timers.fire();
      await entered.promise;
      storage.setItem(ACCOUNT_HINT_KEY, JSON.stringify({ id: 'changed' }));
      release.resolve();
      await waking;
      assert.equal(sync.status().error.code, 'ACCOUNT_CHANGED');
      assert.equal(readMirror(storage).userId, userId);
    }
    assert.equal(timers.next, null);
    await stale();
    assert.equal(requests.length, before, action + ' 之后旧定时器不得再发请求');
    sync.stop();
  }

  for (const throttle of ['1', '0', 'invalid', '3600']) {
    const { sync, timers, requests } = await device(3, { throttle });
    for (let i = 0; i < 6 && timers.next; i++) await timers.fire();
    assert.equal(timers.next, null);
    assert.equal(requests.filter(url => url.endsWith('/push')).length, throttle === '1' ? 6 : 1);
    assert.equal(sync.status().error.code, 'RATE_LIMITED');
    assert.equal(await sync.pendingCount(), 8);
    sync.stop();
  }

  {
    const options = { throttle: '1' };
    const { sync, timers, requests, accepted } = await device(3, options);
    options.throttle = '';
    options.locked = true;
    const before = requests.length;
    for (let i = 0; i < 24 && timers.next; i++) await timers.fire();
    assert.equal(timers.next, null, '长期无法取得同步锁也要停止自动重试');
    assert.equal(requests.length, before);
    assert.equal(sync.status().error.code, 'LOCKED');
    options.locked = false;
    await sync.syncNow();
    assert.equal(accepted.length, 8);
    sync.stop();
  }

  for (const fault of ['stale', 'malformed', 'dropMirror']) {
    const options = { [fault]: true };
    const { sync, storage, accepted } = await device(3, options);
    assert.equal(sync.status().error?.code, fault === 'dropMirror' ? 'LIBRARY' : 'INCOMPLETE');
    assert.equal(sync.status().lastSyncedAt, 0);
    options[fault] = false;
    storage.ignore = '';
    await sync.syncNow();
    assert.equal(sync.status().state, 'idle');
    assert.equal(readMirror(storage).cursor, 8);
    assert.equal(accepted.length, 8);
    sync.stop();
  }
} finally { restoreClock(); }

console.log('PASS favorites capacity: JSON round trips, rate limits, resumable sync and cancellation');

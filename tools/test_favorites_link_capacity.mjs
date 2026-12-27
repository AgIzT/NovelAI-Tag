// 首次关联前必须能容纳整份结果。用真实收藏写锁、处理器和内存 D1/R2，绝不接触用户收藏。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import { handlerFetch, makeAccountEnv, signInAs } from './account-test-harness.mjs';
import { onRequestPost as push } from '../functions/api/sync/push.js';
import { onRequestPost as pull } from '../functions/api/sync/pull.js';
import { readLiveLibrary } from '../functions/_sync.js';
import { ACCOUNT_HINT_KEY } from '../site/assets/app/account-client.js';
import { createFavoritesSync, readMirror } from '../site/assets/app/favorites-sync.js';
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
  const device = async () => {
    const data = new Map([[ACCOUNT_HINT_KEY, JSON.stringify({ id: userId })]]);
    const storage = { getItem: k => data.get(k) ?? null, removeItem: k => data.delete(k),
      setItem(k, value) {
        if (k === this.fail) throw Object.assign(Error('storage full'), { name: 'QuotaExceededError' });
        data.set(k, String(value));
      } };
    const open = () => store.createLibraryStore({ getStorage: () => storage, getLocks: () => storage.locks,
      eventTarget: null, notify() {} });
    const local = open();
    assert.ok((await local.ensureLibrary({ silent: true })).ok);
    const sent = [];
    const sync = createFavoritesSync({ store: local, getStorage: () => storage, requireHint: true,
      getLocks: () => null, eventTarget: null, networkTarget: null, debounceMs: 60_000,
      fetch: (url, init) => {
        if (url.endsWith('/push')) sent.push(...JSON.parse(init.body).ops);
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

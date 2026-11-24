// The main gallery migrates the original community-favorites-v1 provider once, then writes V2.
import assert from 'node:assert/strict';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';
import { adaptCommunityCodex } from '../site/assets/app/community-codex.js';
import { replaceCommunityEntries } from '../site/assets/app/community-refresh.js';

const { core, library, store, backupStore } = await loadFavoritesTestModules();
const key = core.COMMUNITY_FAVORITES_STORAGE_KEY;
const v2 = library.FAVORITES_LIBRARY_STORAGE_KEY;
const marker = store.COMMUNITY_MIGRATION_STORAGE_KEY;
const codexes = [{ id: 'community' }, { id: 'atlas' }];
const raw = '[ 123, "123", 0, "0", 456, "original", 456 ]';
const expected = ['community:0', 'community:123', 'community:456', 'community:original'];
class Storage {
  constructor(value = raw) { this.values = new Map([[key, value]]); }
  getItem(name) { return this.values.get(name) ?? null; }
  setItem(name, value) { this.values.set(name, String(value)); }
  removeItem(name) { this.values.delete(name); }
}
const open = disk => store.createLibraryStore({
  getStorage: () => disk, getLocks: () => null, eventTarget: null, getCodexes: () => codexes, notify() {},
});

// Both automatic same-origin migration and the former-domain reader recognize the old scalar IDs.
const disk = new Storage();
assert.deepEqual(core.readLegacyCommunityFavorites(disk), expected);
assert.deepEqual(core.readStoredFavorites(disk, codexes).communityIds, ['0', '123', '456', 'original']);
const first = open(disk);
assert.equal((await first.ensureLibrary()).ok, true);
assert.deepEqual(library.libraryKeys(first.librarySnapshot()), expected);
const oldPosts = [0, '0', 123, '123', false, true, {}, ['456'], null, NaN].map((id, index) => ({ id, title: '旧稿 ' + index }));
const publicBook = adaptCommunityCodex({ entries: oldPosts });
assert.deepEqual(publicBook.entries.map(({ id, title }) => [id, title]), [['0', '旧稿 0'], ['123', '旧稿 2']]);
const favoriteKeys = new Set(library.libraryKeys(first.librarySnapshot()));
const favoriteView = replaceCommunityEntries({ view: 'favorites', entries: [] }, publicBook, {
  isFavorite: entry => favoriteKeys.has(entry._srcCodexId + ':' + entry.id),
});
assert.deepEqual(favoriteView.entries.map(entry => entry.communityId), ['0', '123']);
assert.equal(disk.getItem(key), raw);
assert.equal(disk.getItem(marker), '1');
const exported = JSON.parse(backupStore.serializeLibraryFavorites({ library:first.librarySnapshot(), codexes }));
assert.deepEqual(exported.favorites.atlas.map(item => item.entryId), ['0', '123', '456', 'original']);
assert.equal((await first.commitLibrary(draft => library.removeLibraryItems(draft, ['community:123']))).ok, true);
const restarted = open(disk);
assert.equal((await restarted.ensureLibrary()).ok, true);
assert.deepEqual(library.libraryKeys(restarted.librarySnapshot()), expected.filter(item => item !== 'community:123'));
assert.equal(disk.getItem(key), raw);

// The user must be able to recover invalid bytes; an unparsable allocation is never a new empty provider.
for (const value of ['{broken', '{"version":2,"ids":["old"]}', '[123,null]', '[123,{}]', '[123,[]]', '[123,true]', '[1e400]']) {
  const invalid = new Storage(value);
  assert.equal((await open(invalid).ensureLibrary({silent:true})).reason, 'corrupt');
  assert.equal(invalid.getItem(key), value);
  assert.equal(invalid.getItem(v2), null);
  assert.equal(invalid.getItem(marker), null);
  assert.equal(backupStore.readFavoritesRecovery({ storage:invalid }).recovery.communityRaw, value);
}

// Failed V2 writes never normalize the old provider in place; the next visit can retry.
for (const failingKey of [v2, marker, v2 + ':signal']) {
  for (const silent of [false, true]) {
    const blocked = new Storage();
    const write = blocked.setItem.bind(blocked);
    blocked.setItem = (name, value) => {
      if (name !== failingKey) return write(name, value);
      if (!silent) throw new DOMException('quota', 'QuotaExceededError');
    };
    const page = open(blocked);
    assert.equal((await page.ensureLibrary({silent:true})).ok, false);
    assert.equal(blocked.getItem(key), raw);
    assert.equal(blocked.getItem(v2), null);
    assert.equal(blocked.getItem(marker), null);
    blocked.setItem = write;
    assert.equal((await page.ensureLibrary()).ok, true);
    assert.deepEqual(library.libraryKeys(page.librarySnapshot()), expected);
  }
}
console.log('community favorites: legacy scalar IDs, raw recovery, migration retry and V2 round trip passed');

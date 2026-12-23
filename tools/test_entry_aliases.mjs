import assert from 'node:assert/strict';

// 使用真实收藏墙、星标、路由及分享响应；浏览器替身只提供这些入口需要的 DOM/存储。
const values = new Map();
globalThis.localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: key => values.delete(key),
};
globalThis.window = { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false }) };
globalThis.document = {
  baseURI: 'http://localhost/', querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, documentElement: { classList: { contains: () => false } },
};
globalThis.location = new URL('http://localhost/');
const core = await import('../site/assets/app/favorites-backup-core.js');
const { state } = await import('../site/assets/app/state.js');
const { openEntryDeepLink, setRouterActions } = await import('../site/assets/app/router.js');
const { isFav, toggleFav } = await import('../site/assets/app/favorites.js');
const libraryStore = await import('../site/assets/app/favorites-library-store.js');
const { FAVORITES_LIBRARY_STORAGE_KEY, libraryKeys, normalizeLibrary, createLibraryBackup, parseLibraryBackup, createLibraryRestorePlan } = await import('../site/assets/app/favorites-library-core.js');
const { buildFavoritesCodex } = await import('../site/assets/app/fav-codex.js');
const { renderShareResponse } = await import('../functions/_share.js');

const codexId = 'nai5_community_pack';
const prefix = 'nai5_community_pack_mengshen_korean_';
const ids = Array.from({ length: 6 }, (_, i) => prefix + String(888 + i).padStart(4, '0'));
const entryAliases = Object.fromEntries(ids.slice(1).map(id => [id, ids[0]]));
const meta = { id: codexId, title: 'N5', type: 'pack', entryAliases };
const codexes = [meta, { id: 'other' }];
const favorite = { codexId, entryId: ids[0] };
const keys = ids.map(id => `${codexId}:${id}`);
for (const id of ids) {
  assert.deepEqual(core.canonicalizeAtlasFavorite({ codexId, entryId: id }, codexes), favorite);
  assert.equal(core.atlasFavoriteKey({ codexId, entryId: id }, codexes), keys[0]);
}
assert.deepEqual(core.atlasFavoriteStorageKeys(favorite, codexes), keys);
for (const key of core.atlasFavoriteStorageKeys(favorite, codexes)) {
  assert.deepEqual(core.canonicalizeAtlasStorageKey(key, codexes), favorite, key);
}
for (const id of [prefix + '0887', prefix + '0894']) {
  assert.deepEqual(core.canonicalizeAtlasFavorite({ codexId, entryId: id }, codexes), { codexId, entryId: id });
}
assert.deepEqual(core.canonicalizeAtlasFavorite({ codexId: 'other', entryId: ids[1] }, codexes), {
  codexId: 'other', entryId: ids[1],
});
for (const aliases of [null, [], { old: '' }, { old: 7 }, { old: ' target' }, { old: 'old' },
  { old: 'next', next: 'final' }, { old: 'next', next: 'old' }]) {
  assert.equal(core.resolveAtlasEntryId('old', aliases), 'old');
}
assert.equal(core.resolveAtlasEntryId('toString', {}), 'toString');
const backup = core.createFavoritesBackup({ atlasKeys: keys, communityIds: [], codexes });
assert.deepEqual(backup.favorites.atlas, [favorite]);
const legacyBackup = { ...backup, favorites: { atlas: ids.map(entryId => ({ codexId, entryId })), community: [] } };
assert.deepEqual(core.parseFavoritesBackup(JSON.stringify(legacyBackup), codexes).favorites.atlas, [favorite]);

// 各历史身份带有不同备注和元数据时，去重身份仍保留全部原文及多夹归属。
{
  const noteTexts = ids.map((id, index) => `历史身份 ${id}\n个人备注 ${index}`);
  const merged = normalizeLibrary({
    libraryId: 'entry-alias-note-conflicts', updatedAt: '2026-10-11T00:00:00Z',
    folders: [{ id: 'first', name: '第一夹' }, { id: 'second', name: '第二夹' }],
    items: keys.map((key, index) => ({ key, note: noteTexts[index], addedAt: new Date(Date.UTC(2026, 8, index + 1)).toISOString() })),
    memberships: keys.map((itemKey, index) => ({ itemKey, folderId: index % 2 ? 'second' : 'first' })),
  }, { codexes });
  assert.deepEqual(libraryKeys(merged), [keys[0]]);
  assert.deepEqual(merged.items[0].noteParts, noteTexts);
  assert.equal(merged.memberships.length, 2);
  assert.ok(merged.memberships.every(member => member.itemKey === keys[0]));
  const parsedNotes = parseLibraryBackup(JSON.stringify(createLibraryBackup({ library: merged, codexes })), codexes);
  assert.deepEqual(parsedNotes.library, merged, 'entryAliases 合并备注的 V2 往返');
  const repeatNotes = createLibraryRestorePlan({ backup: parsedNotes, currentLibrary: merged, codexes });
  assert.equal(repeatNotes.hasChanges, false, '六个历史身份重复导入不膨胀备注');
}

const entry = {
  id: ids[0], title: 'DC 001', rating: 'r18', path: ['author', 'NSFW'],
  image: 'cover.webp', images: ids.map((id, i) => ({ path: `image-${i}.webp`, original: `${id}.png` })),
};
state.codex = { ...meta, entries: [entry] };
state.codexes = codexes;
state.codexCache = new Map([[codexId, Promise.resolve(state.codex)]]);
values.set(core.ATLAS_FAVORITES_STORAGE_KEY, JSON.stringify(keys));
libraryStore.setLibraryStoreActions({ getCodexes: () => state.codexes });
libraryStore.subscribeLibrary(snapshot => { state.favs = new Set(libraryKeys(snapshot)); });
assert.equal((await libraryStore.ensureLibrary()).ok, true);
assert.deepEqual([...state.favs], [keys[0]], '六个历史键迁移为同一个规范身份');
assert.deepEqual(JSON.parse(values.get(FAVORITES_LIBRARY_STORAGE_KEY)).items.map(item => item.key), [keys[0]]);
state.list = [];
state.placements = [];
state.nodes = new Map();
state.lightbox = { entry: null, images: [], index: 0 };
state.activePath = [];
state.query = '';
state.suppressUrlSync = true;
state.favoritesView = false;
state.siteSearchView = false;
state.allowNsfw = true;
state.allowR18g = false;
let wall = await buildFavoritesCodex();
assert.equal(wall.entries.length, 1, '六个历史收藏只呈现一张套图卡');
assert.equal(wall.entries[0].images.length, 6);
assert.equal(wall.dataNotice, '');
assert.equal(isFav(entry), true);
assert.equal((await toggleFav(entry)).ok, true);
assert.deepEqual([...state.favs], [], '取消收藏清除规范键与全部历史键');
assert.deepEqual(JSON.parse(values.get(FAVORITES_LIBRARY_STORAGE_KEY)).items, []);
assert.deepEqual(JSON.parse(values.get(core.ATLAS_FAVORITES_STORAGE_KEY)), []);
for (const key of keys.slice(1)) {
  const restored = await libraryStore.commitLibrary(draft => {
    draft.items = [{ key, addedAt: null, note: '' }];
    draft.memberships = [];
  });
  assert.equal(restored.ok, true, key);
  assert.deepEqual([...state.favs], [keys[0]], key);
  assert.equal(isFav(entry), true, key);
  wall = await buildFavoritesCodex();
  assert.equal(wall.entries.length, 1, key);
}

const opened = [];
setRouterActions({
  openLightbox: (target, imageIndex) => opened.push({ target, imageIndex }),
  renderTree() {}, applyFilter() {}, updateVirtualCards() {},
});
for (const id of ids) {
  assert.equal(openEntryDeepLink(id), ids[0], id);
  assert.equal(opened.at(-1).target, entry);
}
const previouslyOpened = opened.length;
state.allowNsfw = false;
for (const id of ids.slice(1)) assert.equal(openEntryDeepLink(id), false, '旧深链仍遵守 NSFW 门控');
assert.equal(opened.length, previouslyOpened);
state.allowNsfw = true;
assert.equal(openEntryDeepLink(prefix + '0894'), false, '不猜不存在的邻接 ID');
const realEntry = { ...entry, id: ids[1] };
state.codex.entries.push(realEntry);
assert.equal(openEntryDeepLink(ids[1]), ids[1], '存在真实 ID 时不让 alias 覆盖');
state.codex.entries.pop();
state.codex.entryAliases = { [ids[1]]: 'missing' };
assert.equal(openEntryDeepLink(ids[1]), false, '目标必须现存');
state.codex.entryAliases = entryAliases;

const release = 'r-0123456789abcdefabcd';
const canonicalCard = { id: ids[0], title: 'DC 001', shareable: false };
const shard = {
  id: codexId, title: 'private book', shareable: true,
  entries: Object.fromEntries(ids.map(id => [id, canonicalCard])),
};
const dataset = {
  'data/current.json': { release },
  [`data/releases/${release}/share-index.json`]: { codexes: { [codexId]: { id: codexId, shareable: true } }, aliases: {} },
  [`data/releases/${release}/share/${codexId}.json`]: shard,
};
for (const id of ids.slice(1)) {
  const response = await renderShareResponse({
    request: new Request(`https://novelai.quicktagcloud.com/share/${codexId}/${id}`),
    env: {
      ATLAS_DATA_HOSTS: 'novelai.quicktagcloud.com', ATLAS_DATA_PREFIX: 'data',
      ATLAS_DATA_BUCKET: { get: async key => Object.hasOwn(dataset, key) ? { json: async () => dataset[key] } : null },
      ASSETS: { fetch: async () => new Response('<html><head><title>App</title></head><body></body></html>') },
    },
  });
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.ok(html.includes(`<link rel="canonical" href="https://novelai.quicktagcloud.com/share/${codexId}/${ids[0]}">`));
  assert.ok(html.includes('<title>DC 001 | 法典图鉴</title>'));
  assert.doesNotMatch(html, /private book|cover\.webp|image-\d|author|property="og:image"/);
}
// 旧社区作品第一次读取时才获知合图映射。首批收藏必须按新键投影，不能等下次重建。
{
  const { COMMUNITY_META, communitySource } = await import('../site/assets/app/community-codex.js');
  const { onCommunityAliasesChange } = await import('../site/assets/app/data.js');
  const raw = { entries: [{ id: 'bb222222', title: '合图', images: [{ file: 'https://stub.invalid/b.webp' }] }],
    entryAliases: { dd444444: 'bb222222', ee555555: 'bb222222' } };
  let reads = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => {
    if (new URL(url).searchParams.get('view') === 'public') { reads++; return raw; }
    return { available: true, hasActor: false, ids: [] };
  } });
  try {
    state.codexes = [{ ...COMMUNITY_META }];
    state.favs = new Set(['community:dd444444', 'community:ee555555']);
    onCommunityAliasesChange(() => { state.favs = new Set(['community:bb222222']); });
    const first = await buildFavoritesCodex();
    assert.deepEqual(first.entries.map(item => item.id), ['bb222222']);
    assert.equal(first.dataNotice, '');
    assert.equal(reads, 1, '本地归并不重复读取社区');
    raw.entryAliases = {};
    raw.entries.push({ id: 'dd444444', title: '拆分', images: [{ file: 'https://stub.invalid/d.webp' }] });
    await communitySource.load({ force: true });
    onCommunityAliasesChange(() => { state.favs = new Set(['community:dd444444']); });
    const restored = await buildFavoritesCodex();
    assert.deepEqual(restored.entries.map(item => item.id), ['dd444444'], '拆图后使用库恢复出的原始键');
    assert.equal(reads, 2);
  } finally { globalThis.fetch = oldFetch; }
}
console.log('entry aliases: six legacy favorites merge, wall/unfavorite, five deep links and gated share canonicals passed');

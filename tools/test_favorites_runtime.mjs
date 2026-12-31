import assert from 'node:assert/strict';
import { atlasModule } from './atlas-module-fixture.mjs';
import { loadFavoritesTestModules } from './favorites-library-test-loader.mjs';

const state = {
  codex: { id: 'alpha' },
  codexes: [{ id: 'alpha', aliases: ['old_alpha'] }],
  favs: new Set(['alpha:alpha-1']),
  favoritesView: false,
};
const lookupSources = [];
const lookupArguments = [];
const emittedChanges = [];
const messages = [];
const bytes = new Map([['fadian-favs', JSON.stringify([...state.favs])]]);
let rejectWrite = false;
const storage = {
  getItem: key => bytes.get(key) ?? null,
  setItem(key, value) {
    if (rejectWrite && key === 'fadian-favs-v2') throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    bytes.set(key, String(value));
  },
  removeItem: key => bytes.delete(key),
};
const { library, store: stores } = await loadFavoritesTestModules();
let writing;
const store = stores.createLibraryStore({ getStorage: () => storage, getCodexes: () => state.codexes,
  getLocks: () => ({ request: async (_name, _options, fn) => {
    if (writing) {
      writing.enter.resolve();
      await writing.release.promise;
    }
    return fn({});
  } }), notify: (...args) => messages.push(args) });
await store.ensureLibrary();
const animations = [];
const stars = [];
const toast = (...args) => messages.push(args);
const access = await atlasModule('access', { state, toast, NSFW_LOCKED_MESSAGE: '', R18G_LOCKED_MESSAGE: '' });
const favorites = await atlasModule('favorites', {
  cardSource: item => [item._srcCodexId || state.codex?.id, item.id],
  recordCard: (ref, star) => { assert.equal(star, true); stars.push(ref); },
  ...access, state, toast, ...library, ...store, undoFailureMessage: stores.undoFailureMessage,
  emitFavoritesChanged: (scopes, reason) => emittedChanges.push({ scopes, reason }),
  findCodexMeta: id => state.codexes.find(c => c.id === id || c.aliases?.includes(id)),
  playFavoriteBurst: element => animations.push({ kind: 'burst', element }),
  playFavoriteRelease: element => animations.push({ kind: 'release', element }),
  createCodexLookup(codexes) {
    lookupSources.push(codexes);
    return { source: codexes };
  },
  atlasFavoriteKey: favorite => favorite.codexId + ':' + favorite.entryId,
  atlasFavoriteStorageKeys(favorite, lookup) {
    lookupArguments.push(lookup);
    return [favorite.codexId + ':' + favorite.entryId];
  },
  isContentBlocked: () => false, communitySource: { peek: () => null },
});
const entry = { id: 'alpha-1' };

assert.deepEqual(favorites.favKeys(entry), ['alpha:alpha-1']);
assert.equal(favorites.isFav(entry), true);
assert.deepEqual(favorites.favKeys(entry), ['alpha:alpha-1']);
assert.equal(lookupSources.length, 1, '同一 state.codexes 引用应只建一次索引');
assert.ok(lookupArguments.every(lookup => lookup.source === state.codexes));

const reloadedCodexes = [{ id: 'alpha', aliases: ['old_alpha'] }];
state.codexes = reloadedCodexes;
assert.deepEqual(favorites.favKeys(entry), ['alpha:alpha-1']);
assert.equal(lookupSources.length, 2, '编辑器 reload 换入新数组后应重建索引');
assert.equal(lookupSources[1], reloadedCodexes);
assert.equal(lookupArguments.at(-1).source, reloadedCodexes);

// 收藏墙灯箱延迟刷新：取消后当前词条仍可立即重新收藏；星标同步到底层卡片，
// 真正的合成列表重建只在灯箱关闭时显式 flush。
{
  const makeButton = () => {
    const classes = new Set();
    const attrs = new Map();
    return {
      textContent: '',
      title: '',
      classList: {
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name); },
    };
  };
  const lightboxButton = makeButton();
  const cardButton = makeButton();
  const otherButton = makeButton();
  const other = { id: 'alpha-2' };
  state.placements = [{ entry }, { entry: other }];
  state.nodes = new Map([[0, { querySelector: () => cardButton }], [1, { querySelector: () => otherButton }]]);
  favorites.setFavoriteButtonState(otherButton, true);
  favorites.refreshMountedFavoriteButtons();
  assert.equal(cardButton.textContent, '★');
  assert.equal(cardButton.getAttribute('aria-label'), '取消收藏');
  assert.equal(otherButton.textContent, '☆');
  assert.equal(otherButton.getAttribute('aria-pressed'), 'false');
  assert.equal(animations.length, 0, '云端回显不重播点星动效');
  state.list = [entry];
  state.nodes = new Map([[0, { querySelector: selector => selector === '.fav-btn' ? cardButton : null }]]);
  state.favoritesView = true;
  state.lightbox = { entry };
  let refreshes = 0;
  favorites.setFavoritesActions({ refreshFavoritesView: () => { refreshes += 1; } });
  globalThis.localStorage = { setItem() {} };

  await favorites.toggleFav(entry, lightboxButton, { deferViewRefresh: true });
  assert.deepEqual(emittedChanges.pop(), { scopes: ['atlas'], reason: 'toggle' });
  assert.equal(favorites.isFav(entry), false);
  assert.equal(stars.length, 0, '回显和取消不计新增');
  assert.equal(refreshes, 0);
  assert.equal(lightboxButton.getAttribute('aria-pressed'), 'false');
  assert.equal(cardButton.getAttribute('aria-pressed'), 'false');
  assert.equal(cardButton.textContent, '☆');
  assert.deepEqual(animations.map(a => a.kind), ['release'], '取消收藏只轻缩，不播点亮迸发');
  assert.equal(animations[0].element, lightboxButton, '只有被点的那颗星回应，其它卡片同步不动');
  assert.equal(favorites.flushDeferredFavoritesViewRefresh(), true);
  assert.equal(refreshes, 1);
  assert.equal(favorites.flushDeferredFavoritesViewRefresh(), false, '重复关闭不应重复刷新');

  await favorites.toggleFav(entry, lightboxButton, { deferViewRefresh: true });
  assert.equal(favorites.isFav(entry), true, '刷新前仍应能把当前词条重新收藏');
  assert.deepEqual(stars, [['alpha', 'alpha-1']]);
  assert.equal(lightboxButton.getAttribute('aria-pressed'), 'true');
  assert.equal(cardButton.textContent, '★');
  assert.deepEqual(animations.map(a => a.kind), ['release', 'burst'], '亲手点亮只播一次迸发');
  assert.equal(animations[1].element, lightboxButton, '迸发只给被点的那颗星，其它卡片同步不动');
  favorites.flushDeferredFavoritesViewRefresh();
  assert.equal(refreshes, 2);

  favorites.setFavoritesActions({ restoreRemoved(draft, removed) { draft.items.push(...removed.items); } });
  state.lightbox = { entry };
  await favorites.toggleFav(entry, lightboxButton, { deferViewRefresh: true });
  const undo = messages.at(-1)[2].onClick;
  state.lightbox = { entry: other };
  favorites.setFavoriteButtonState(lightboxButton, false);
  assert.equal(await undo(), true);
  assert.equal(stars.length, 1, '撤销取消不计新增');
  assert.equal(favorites.isFav(entry), true);
  assert.equal(favorites.isFav(other), false);
  assert.equal(cardButton.getAttribute('aria-pressed'), 'true');
  assert.equal(lightboxButton.getAttribute('aria-pressed'), 'false', '撤销甲时灯箱已经翻到乙');
  assert.equal(lightboxButton.getAttribute('aria-label'), '收藏');
  assert.equal(lightboxButton.textContent, '☆');
  state.lightbox = { entry: null };
  state.favoritesView = false;
  let filtered = 0;
  favorites.setFavoritesActions({ applyFilter: () => { filtered++; } });
  await favorites.toggleFav(entry);
  assert.equal(filtered, 0, '无收藏筛选时只改星标');
  state.searchPlan = { fav: false };
  await favorites.toggleFav(entry);
  assert.equal(filtered, 1, '只看未收藏也要重算列表');
  state.searchPlan.fav = true;
  state.lightbox.entry = entry;
  await favorites.toggleFav(entry, null, { deferViewRefresh: true });
  assert.equal(filtered, 1);
  state.lightbox.entry = null;
  assert.equal(favorites.flushDeferredFavoritesViewRefresh(), true);
  assert.equal(filtered, 2, '从详情返回后只刷新一次收藏筛选');
  assert.equal(favorites.flushDeferredFavoritesViewRefresh(), false);
}

// 等待写锁时切到另一本有同名 ID 的书，不能误改新按钮或记错快照来源。撤权也不能回显标题。
{
  const first = { id: 'alpha', title: 'Book A' }, second = { id: 'beta', title: 'Book B' };
  Object.assign(state, { codexes: [first, second], codex: first, searchPlan: {}, list: [], nodes: new Map(), placements: [] });
  const delayed = async (entry, change) => {
    writing = { enter: Promise.withResolvers(), release: Promise.withResolvers() };
    const saving = favorites.toggleFav(entry);
    await writing.enter.promise;
    change();
    writing.release.resolve();
    const result = await saving;
    writing = null;
    assert.ok(result.ok);
    return messages.at(-1);
  };
  const item = { id: 'common', title: 'A item' };
  const button = { set textContent(_) { assert.fail('另一册同 ID 的按钮不应收到更新'); } };
  const placeB = () => {
    state.codex = second;
    state.list = [{ id: 'common', title: 'B item' }];
    state.placements = [{ entry: state.list[0] }];
    state.nodes = new Map([[0, { querySelector: () => button }]]);
  };
  const added = await delayed(item, placeB);
  assert.equal(store.librarySnapshot().items.find(x => x.key === 'alpha:common').snap.srcTitle, 'Book A');
  assert.equal(added[2].label, '整理');
  state.nodes.clear();
  await favorites.toggleFav(state.list[0]);
  state.codex = first;
  const removed = await delayed(item, placeB);
  assert.equal(removed[2].label, '撤销');
  assert.equal(await removed[2].onClick(), true);
  assert.equal(state.favs.has('alpha:common'), true);
  assert.equal(state.favs.has('beta:common'), true);
  for (const byBook of [false, true]) {
    Object.assign(state, { codex: first, allowNsfw: true, allowR18g: false });
    first.nsfw = byBook;
    const gated = { id: 'gated-' + byBook, title: 'Restricted title', rating: byBook ? 'safe' : 'nsfw' };
    messages.length = 0;
    await delayed(gated, () => { state.allowNsfw = false; state.codex = second; });
    assert.doesNotMatch(JSON.stringify(messages), /Restricted title/);
  }
  first.nsfw = false;
  state.codex = first;
  state.nodes.clear();
}

// 落盘失败时不换内存、不发成功事件、不改星标、不弹成功提示。
rejectWrite = true;
const before = [...state.favs];
const eventCount = emittedChanges.length;
const starCount = stars.length;
messages.length = 0;
let buttonTouched = false;
const animationCount = animations.length;
const outcome = await favorites.toggleFav({ id: 'alpha-2', title: '第二条' }, {
  set textContent(_) { buttonTouched = true; },
});
assert.equal(outcome.ok, false);
assert.equal(outcome.reason, 'quota');
assert.equal(stars.length, starCount);
assert.deepEqual([...state.favs], before);
assert.equal(emittedChanges.length, eventCount);
assert.equal(buttonTouched, false);
assert.equal(animations.length, animationCount, '落盘失败不播点亮动效');
assert.equal(messages.some(([message]) => message.startsWith('已收藏')), false);
assert.match(messages.at(-1)[0], /^收藏未保存：浏览器存储已满。/);
assert.equal((await favorites.saveFavs()).ok, false);

console.log('favorites runtime: all tests passed');

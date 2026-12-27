import assert from 'node:assert/strict';
import { calculateViewResults } from '../site/assets/app/view-results.js';
import { parseSearchQuery } from '../site/assets/app/search.js';
import { state } from '../site/assets/app/state.js';
import {
  accessibleEntries, accessHiddenCount, invalidateAccessViewMemo, prepareAccessView,
  visibleEntryCount, visibleTree,
} from '../site/assets/app/access-view.js';

const ids = entries => entries.map(entry => entry.id);
function group(id, title, size) {
  return { codexId: id, entries: Array.from({ length: size }, (_, i) => ({
    id: id + '-' + i, path: [title, 'Group'], _srcCodexId: id, _srcPath: ['Group'],
  })) };
}
function showGroups(groups) {
  const entries = groups.flatMap(g => g.entries);
  const codex = { id: 'site-search', view: 'site-search', entries, _sourceDirectoryTrees: groups, entryCount: entries.length };
  Object.assign(state, { codex, siteSearchView: true, favoritesView: false });
  return codex;
}
function view() {
  return { ids: ids(accessibleEntries()), tree: visibleTree(), hidden: accessHiddenCount(), visible: visibleEntryCount() };
}

// 分批准备与同步读取使用相同的访问判定。被整书上锁的来源在后台重建前也不能残留目录。
state.codexes = [{ id: 'a' }, { id: 'b', aliases: ['old-b'], nsfw: true }];
for (const sameTitle of [false, true]) {
  const a = group('a', 'A', 650), b = group('old-b', sameTitle ? 'A' : 'B', 550);
  const book = showGroups([a, b]);
  state.allowNsfw = true;
  state.allowR18g = false;
  a.entries[0].rating = 'r18g';
  const live = await prepareAccessView(book);
  assert.equal(live, accessibleEntries());
  assert.equal(live.length, 1199);
  assert.equal(visibleTree().length, sameTitle ? 1 : 2);
  const initial = view();
  invalidateAccessViewMemo();
  assert.deepEqual(view(), initial);
  state.allowNsfw = false;
  const revoked = view();
  assert.equal(revoked.ids.length, 649);
  assert.equal(revoked.hidden, 551);
  assert.equal(revoked.visible, 649);
  assert.equal(revoked.tree.length, 1);
  assert.equal(revoked.tree[0].name, 'A');
  assert.equal(revoked.tree[0].count, 649);
  invalidateAccessViewMemo();
  await prepareAccessView(book);
  assert.deepEqual(view(), revoked);
}

{
  const groupA = group('a', 'A', 1050);
  const book = showGroups([groupA]);
  const load = prepareAccessView(book);
  invalidateAccessViewMemo();
  assert.equal(await load, undefined, '过期预计算不能在失效后重新安装');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(prepareAccessView(book, controller.signal), error => error.name === 'AbortError');
  await prepareAccessView(book);
  groupA.entries.push({ id: 'new', _srcCodexId: 'a', path: ['A', 'Group'] });
  const next = showGroups([groupA]);
  assert.equal((await prepareAccessView(next)).length, 1051, '增补来源后不能复用旧长度的目录');
  groupA.entries[0].path = ['Edited'];
  invalidateAccessViewMemo();
  assert.equal(visibleTree()[0].name, 'Edited');
}

// 结果计算使用显式输入；当前页面仍指向上一组数据。冻结条目来捕获隐式排序和条件回写。
const data = Object.freeze([
  { id: 'a-1', path: ['A'], _srcCodexId: 'a', title: 'cat first', tags: 'cat' },
  { id: 'b-1', path: ['B'], _srcCodexId: 'b', title: 'cat', tags: 'cat', isNew: true },
  { id: 'b-2', path: ['B'], _srcCodexId: 'b', title: 'cat last', tags: 'cat' },
  { id: 'b-3', path: ['B'], _srcCodexId: 'b', title: 'dog', tags: 'dog' },
].map(entry => Object.freeze({ ...entry, path: Object.freeze(entry.path) })));
const plan = Object.freeze(parseSearchQuery('cat'));
const base = Object.freeze({
  codex: { id: 'demo', entries: data }, entries: data, plan, mode: 'codex',
  activePath: Object.freeze(['A']), blocked: entry => entry.id === 'b-2',
});
const previousList = state.list;
const result = calculateViewResults(base);
assert.deepEqual(ids(result.list), ['b-1', 'a-1'], '本书搜索先查整本，再按相关性排序');
assert.deepEqual(ids(result.candidates), ['a-1', 'b-1', 'b-2']);
assert.equal(result.blockedCount, 1);
assert.deepEqual(calculateViewResults(base), result);
assert.equal(state.list, previousList, '计算不发布任何列表');
assert.deepEqual(ids(data), ['a-1', 'b-1', 'b-2', 'b-3']);
assert.deepEqual(ids(calculateViewResults({ ...base, mode: 'site' }).list), ['a-1']);
assert.deepEqual(ids(calculateViewResults({ ...base, updateFilter: { id: 'new', latest: true } }).list), ['b-1']);
assert.deepEqual(calculateViewResults({ ...base, unavailableDirectory: true }).list, []);
const prepared = { ranked: true, list: Object.freeze(data.slice(0, 3)) };
assert.deepEqual(ids(calculateViewResults({ ...base, activePath: [], mode: 'site', prepared }).list),
  ['a-1', 'b-1'], '全站已排序的候选不应二次重排');
const folder = calculateViewResults({
  ...base, mode: 'favorites', blocked: entry => entry.id === 'a-1',
  collection: { scope: list => list.filter(entry => entry._srcCodexId === 'b'), order: list => list.slice().reverse() },
});
assert.deepEqual(ids(folder.list), ['b-2', 'b-1']);
assert.equal(folder.blockedCount, 0, '夹外的隐藏项不影响夹内空态');
assert.deepEqual(ids(folder.candidates), ['b-1', 'b-2']);
const seen = [];
const hub = calculateViewResults({
  ...base, collection: {
    scope: list => { seen.push(ids(list)); return list; },
    order: (list, searching) => { seen.push(ids(list), searching); return list; },
  },
});
assert.deepEqual(seen, [['a-1', 'b-1', 'b-2'], ['b-1', 'a-1'], true]);
assert.equal(hub.blockedCount, 1);
assert.deepEqual(ids(calculateViewResults({ ...base, plan: parseSearchQuery('') }).list), ['a-1']);
console.log('view results: PASS');

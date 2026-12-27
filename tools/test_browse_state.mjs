import assert from 'node:assert/strict';
import { createViewNavigation } from '../site/assets/app/view-navigation.js';
import { createBrowseState, requestedUpdateFilter } from '../site/assets/app/browse-state.js';
import { state } from '../site/assets/app/state.js';

const book = {
  id: 'fixture',
  tree: [{ name: 'Group', children: [] }, { name: 'R18G', children: [] }, { name: 'NSFW', children: [] }],
  updateFilters: [{ id: 'old', label: '往期' }, { id: 'new', label: '本期', latest: true }],
  entries: [{ id: 'a', isNew: true }, { id: 'b', updateBatches: ['old'] }],
};
const model = { codex: book, browseCodex: book, activePath: [], updateFilter: '', searchReturnPath: [] };
const browse = createBrowseState(model);
assert.equal('onlyFav' in state, false, '控件可提前勾选，已生效的视图只读 favoritesView');
assert.equal(browse.directoryAction([], false), '');
assert.equal(browse.directoryAction([], true), 'clear-search');
assert.equal(browse.directoryAction(['Group'], true), 'clear-search');
const route = ['Group'];
browse.restoreBrowsePath(route);
route.pop();
assert.deepEqual(model.activePath, ['Group']);
model.siteSearchView = true;
assert.equal(browse.directoryAction(['Group'], true), '');
assert.equal(browse.directoryAction([], true), 'narrow');
browse.setReturnPath(['Group']);
browse.setBrowsePath();
assert.deepEqual(model.searchReturnPath, ['Group']);
model.siteSearchView = false;
browse.restoreBrowsePath(['deleted']);
assert.deepEqual(model.activePath, []);
browse.restoreBrowsePath(['R18G']);
assert.deepEqual(model.activePath, []);
Object.assign(model, { allowR18g: true, allowNsfw: true });
browse.restoreBrowsePath(['R18G']);
browse.setReturnPath(['NSFW']);
assert.deepEqual(model.activePath, ['R18G']);
model.allowR18g = false;
browse.clearRestrictedPaths();
assert.deepEqual(model.activePath, []);
assert.deepEqual(model.searchReturnPath, ['NSFW']);
model.allowNsfw = false;
browse.clearRestrictedPaths();
assert.deepEqual(model.searchReturnPath, []);

assert.equal(browse.setBrowseUpdate(requestedUpdateFilter({ onlyNew: true })), true);
assert.equal(browse.reconcileBrowseUpdate(true).id, 'new');
assert.equal(browse.setBrowseUpdate('new'), false);
assert.equal(browse.setBrowseUpdate('new', { toggle: true }), true);
assert.equal(model.updateFilter, '');
browse.setBrowseUpdate('old');
assert.equal(browse.reconcileBrowseUpdate(false).id, 'old');
assert.equal(browse.reconcileBrowseUpdate(true), null);
assert.equal(model.updateFilter, '');
browse.setBrowseUpdate('missing');
assert.equal(model.updateFilter, '');
for (const mode of ['siteSearchView', 'favoritesView']) {
  browse.setBrowseUpdate('old');
  model[mode] = true;
  browse.setBrowseUpdate('old');
  assert.equal(model.updateFilter, '');
  browse.setBrowsePath(['Group']);
  assert.deepEqual(model.activePath, mode === 'favoritesView' ? [] : ['Group']);
  model[mode] = false;
}
// 选择 B 立刻解除 A 的等待，不依赖旧网络读完。A 的 finally 和外部取消不能清走 B。
const nav = createViewNavigation();
const owner = new AbortController();
const a = nav.begin({ id: 'a' }, { signal: owner.signal });
assert.equal(a.current(), true);
const b = nav.begin({ id: 'b' });
await a.settled;
assert.equal(a.signal.aborted, true);
a.finish();
owner.abort();
assert.equal(nav.pending, b);
assert.equal(b.current(), true);
b.finish();
await b.settled;
assert.equal(b.signal.aborted, false, '完成首批不取消后台来源');
assert.equal(b.current(), false, '一次换页结束后，迟到的回调不可再提交');
assert.equal(nav.pending, null);
const parent = new AbortController();
const c = nav.begin({ id: 'c' }, { signal: parent.signal });
parent.abort();
await c.settled;
assert.equal(c.signal.aborted, true);
assert.equal(nav.pending, null);
let token = true;
const d = nav.begin({ id: 'd' }, { isCurrent: () => token });
token = false;
assert.equal(d.current(), false, '历史回放令牌优先于请求先后顺序');
nav.interrupt();
await d.settled;
assert.equal(d.owns(), false);
const e = nav.begin({ id: 'e' }, { signal: parent.signal });
assert.equal(e.signal.aborted, true);
assert.equal(nav.pending, null);
console.log('browse state: PASS');

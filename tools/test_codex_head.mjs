/* 法典开头（site/assets/app/codex-head.js）：先出图、整本后到时，词条对象与各分级的数字都要对得上。 */
import assert from 'node:assert/strict';

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
globalThis.document ??= { addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], documentElement: { classList: { contains: () => false } }, body: { classList: { contains: () => false } } };

const { state } = await import('../site/assets/app/state.js');
const { codexFromHead, fetchCodexHead, graftHead, headAccessView } = await import('../site/assets/app/codex-head.js');
const { headDataPath, headFitsVisit } = await import('../site/assets/app/initial-codex.js');
const { normalizeCodex } = await import('../site/assets/app/data.js');
const { FEATURED_CODEX_ID, featuredDayIndex } = await import('../site/assets/app/featured.js');

const entry = (id, extra = {}) => ({ id, title: id, path: ['甲'], tags: 'solo', image: `${id}.webp`, ...extra });
const tree = count => [{ name: '甲', count, children: [] }];
const head = () => ({
  headSchema: 1, id: 'demo', source: {}, book: { id: 'demo', title: '演示', tree: tree(9) },
  entries: [entry('a'), entry('b', { rating: 'nsfw' }), entry('c')],
  tiers: {
    safe: { members: [0, 2], hidden: 3, visible: 6, tree: tree(6) },
    nsfw: { members: [0, 1, 2], hidden: 0, visible: 9, tree: tree(9) },
    r18g: { members: [0, 1, 2], hidden: 0, visible: 9, tree: tree(9) },
  },
  updates: { x: 4 },
});

const coverMeta = { id: 'demo', cover: 'front.jpg', coverRev: 'winter', coverCardRev: 'winter' };
const codex = codexFromHead(head(), coverMeta);
assert.equal(codex.coverCardRev, 'winter', '开头包继承书目的封面小图版本');
assert.equal(normalizeCodex(head().book, coverMeta).coverCardRev, codex.coverCardRev);
state.allowNsfw = false;
assert.deepEqual(headAccessView(codex, false).visible.map(e => e.id), ['a', 'c']);
assert.equal(headAccessView(codex, false).visibleCount, 6, '条数按整本算');
assert.equal(headAccessView(codex, false).hiddenCount, 3);
state.allowNsfw = true;
assert.deepEqual(headAccessView(codex, false).visible.map(e => e.id), ['a', 'b', 'c'], '开了 NSFW 用自己的那一段');
assert.deepEqual(headAccessView(codex, true).visible, [], '锁定的书不露内容');

const full = normalizeCodex({ id: 'demo', entries: [entry('a'), entry('b', { rating: 'nsfw' }), entry('c', { title: '新标题' }), entry('d')] }, { id: 'demo' });
const images = codex.entries[0].images;
graftHead(codex, full);
assert.equal(full.entries[0], codex.entries[0], '已显示的词条仍是同一个对象');
assert.equal(full.entries[0].images, images);
assert.equal(full.entries[2].title, '新标题', '内容以整本为准');
assert.equal(full.entries.length, 4);

assert.equal(codexFromHead({ ...head(), headSchema: 2 }, { id: 'demo' }), null);
assert.equal(codexFromHead(head(), { id: 'other' }), null);
const expired = { ...head(), id: FEATURED_CODEX_ID, featured: { from: featuredDayIndex() - 5, days: [['a']] }, featuredEntries: [] };
assert.equal(codexFromHead(expired, { id: FEATURED_CODEX_ID }), null, '今日画师排期用完就读整本');

assert.equal(headDataPath(FEATURED_CODEX_ID, 'post'), `heads/${FEATURED_CODEX_ID}.post.json`);
assert.equal(headDataPath('suozhang', 'post'), 'heads/suozhang.json');
const at = (search, hash = '', pathname = '/') => ({ search, hash, pathname });
assert.equal(headFitsVisit(at('?c=suozhang')), true);
for (const search of ['?q=1girl', '?entry=x', '?c=a&p=1', '?update=latest', '?new=1', '?fav=1', '?scope=site&q=a']) assert.equal(headFitsVisit(at(search)), false, search);
assert.equal(headFitsVisit(at(''), { scrollY: 1200 }), false, '要恢复到下面的位置就读整本');
assert.equal(headFitsVisit(at('', '', '/share/a/b')), false);
// 把独占等待缩为一个计时器回合，仍使用实际 data-source 与取消信号。
const originalFetch = globalThis.fetch;
const originalTimer = globalThis.setTimeout;
try {
  globalThis.setTimeout = callback => originalTimer(callback, 0);
  const response = () => ({ ok: true, json: async () => head() });
  const meta = { id: 'demo' };
  let priority;
  globalThis.fetch = async (_url, options) => { priority = options.priority; return response(); };
  let starts = 0;
  const quick = await fetchCodexHead(meta, { startWhole: async () => { starts++; } });
  assert.ok(quick._head);
  assert.equal(priority, 'high', '选择新书后优先取开头，不排在屏外封面后面');
  assert.equal(starts, 0, '开头正常时不抢跑整本');

  let release, request;
  globalThis.fetch = (_url, { signal }) => new Promise((resolve, reject) => {
    release = () => resolve(response());
    request = signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  assert.equal(await fetchCodexHead(meta, { startWhole: async () => { starts++; } }), null);
  assert.equal(starts, 1);
  assert.ok(request.aborted, '整本先到，释放卡住的开头');
  const slow = await fetchCodexHead(meta, { startWhole: () => {
    release();
    return new Promise(() => {});
  } });
  assert.ok(slow._head, '整本在路上，稍迟的开头仍然先显示');
  const controller = new AbortController();
  const canceled = fetchCodexHead(meta, { signal: controller.signal, startWhole: async () => {
    controller.abort();
    controller.signal.throwIfAborted();
  } });
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.ok(request.aborted);
  await assert.rejects(fetchCodexHead(meta, { startWhole: async () => { throw new Error('offline'); } }), /offline/);
  assert.ok(request.aborted, '整本失败后不一直等开头');
} finally {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalTimer;
}
console.log('codex head: PASS');

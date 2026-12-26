import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BLOCKING_STORAGE_KEY, normalizeBlockingPreferences, compileBlockedWords, positiveBlockingFields, matchBlockedWord,
} from '../site/assets/app/content-blocking-core.js';
import { state } from '../site/assets/app/state.js';
import {
  loadContentBlocking, getBlockingPreferences, getBlockingStatus, addBlockedWords, hideContentEntry, restoreContentEntry,
  contentBlockReason, isContentBlocked, setContentBlockingEnabled, removeBlockedWord,
  receiveBlockingStorage, invalidateBlockingEntry, subscribeContentBlocking, BLOCKING_SIGNAL_KEY,
} from '../site/assets/app/content-blocking.js';
import { attachArtistStyles, attachHeadStyles, deduplicateStyleEntries } from '../site/assets/app/artist-style.js';

const match = (word, entry) => matchBlockedWord(positiveBlockingFields(entry), compileBlockedWords([word]));
assert.equal(match('male', { tags: 'female, smile' }), '', '整词匹配不能误伤 female');
assert.equal(match('male', { tags: '{male}, solo' }), 'male');
assert.equal(match('blue eyes', { tags: '1.2::BLUE_EYES::' }), 'blue eyes');
assert.equal(match('蜘蛛', { title: '机械蜘蛛' }), '蜘蛛');
assert.equal(match('blood', { negative: 'blood', note: 'blood', path: ['blood'], tags: 'smile' }), '');
assert.equal(match('blood', { characterPrompts: [{ prompt: 'smile', negative: 'blood' }] }), '');
assert.equal(match('blood', { characterPrompts: [{ prompt: 'blood' }] }), 'blood');
assert.equal(match('blood', { images: [{ rawTag: 'smile' }, { rawTag: 'blood', negative: 'other' }] }), 'blood');
assert.equal(match('blood', { images: [{ negative: 'blood' }] }), '');
assert.equal(match('blue eyes', { title: 'blue', tags: 'eyes' }), '', '短语不能跨字段拼接');
assert.equal(match('a.b', { tags: 'axb' }), '', '屏蔽词必须按字面解释');
assert.equal(match('a.b', { tags: 'a.b' }), 'a.b');
assert.deepEqual(normalizeBlockingPreferences({ version: 1, words: ['ＢＬＵＥ_ＥＹＥＳ', 'blue eyes', 3] }).words, ['blue eyes']);
assert.deepEqual(normalizeBlockingPreferences({ version: 99, words: ['test'] }).words, []);
assert.doesNotThrow(() => normalizeBlockingPreferences({ version: 1, entries: [null, {}, { key: 'a' }, { key: 'a' }] }));

const storage = new Map();
// 此单页存储夹具走旧浏览器短锁；真实 Web Locks / renderer 传播另由浏览器回归覆盖。
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
state.codexes = [{ id: 'book', title: '书', aliases: ['old'], entryAliases: { 'book-2': 'book-1' } }, { id: 'other', title: '另一册' }];
state.codex = state.codexes[0];
loadContentBlocking();
const entry = { id: 'book-1', title: '测试', tags: 'smile', path: [] };
const saved = await hideContentEntry(entry);
assert.equal(saved.ok, true);
assert.equal(isContentBlocked(entry), true);
assert.equal(isContentBlocked({ ...entry, id: 'book-2' }), true, '旧 ID 合并后仍屏蔽');
assert.equal(isContentBlocked({ ...entry, _srcCodexId: 'book' }), true, '跨书搜索和收藏回溯真实来源');
assert.equal(isContentBlocked({ ...entry, _srcCodexId: 'other' }), false, '不同书同名 ID 不误伤');
assert.equal(isContentBlocked({ ...entry, id: 'old-1', _srcCodexId: 'old' }), true, '旧法典别名兼容');
const lateAlias = { ...entry, id: 'book-9' };
assert.equal(isContentBlocked(lateAlias), false);
state.codex.entryAliases = { ...state.codex.entryAliases, 'book-9': 'book-1' };
assert.equal(isContentBlocked(lateAlias), true, '社区更新原位替换了词条别名时不可沿用旧阴性缓存');
delete state.codex.entryAliases['book-9'];
assert.equal(isContentBlocked(lateAlias), false);
loadContentBlocking();
assert.equal(isContentBlocked(entry), true, '刷新后保留');
await setContentBlockingEnabled(false);
assert.equal(isContentBlocked(entry), false);
assert.equal(getBlockingPreferences().entries.length, 1, '暂停保留清单');
assert.deepEqual(getBlockingStatus(), { enabled: false, hasRules: true });
await setContentBlockingEnabled(true);
await restoreContentEntry(saved.key);
assert.equal(isContentBlocked(entry), false);
assert.deepEqual(getBlockingStatus(), { enabled: true, hasRules: false });
assert.equal((await addBlockedWords('smile， 蜘蛛, SMILE')).ok, true);
assert.deepEqual(getBlockingStatus(), { enabled: true, hasRules: true });
assert.equal(contentBlockReason(entry).word, 'smile');
assert.ok((await addBlockedWords('smile')).error);
assert.ok((await addBlockedWords('a'.repeat(81))).error);
assert.ok((await addBlockedWords(' ')).error);
await removeBlockedWord('smile');
assert.equal(isContentBlocked(entry), false);
entry.tags = '蜘蛛';
invalidateBlockingEntry(entry);
assert.equal(isContentBlocked(entry), true, '编辑后缓存失效');
localStorage.setItem(BLOCKING_STORAGE_KEY, JSON.stringify({ version: 1, words: [], entries: [] }));
receiveBlockingStorage({ key: BLOCKING_STORAGE_KEY, storageArea: localStorage });
assert.equal(isContentBlocked(entry), false, '跨标签页同步');
const write = localStorage.setItem;
const read = localStorage.getItem;
localStorage.setItem = () => { throw new Error('storage denied'); };
assert.ok((await addBlockedWords('smile')).error);
assert.equal(getBlockingPreferences().words.length, 0, '保存失败不得假装成功');
localStorage.setItem = write;
storage.set(BLOCKING_STORAGE_KEY, 'bad json');
assert.doesNotThrow(loadContentBlocking);

const original = JSON.stringify({ version: 1, enabled: false, words: ['old-word'], entries: [
  { key: 'book:old-card', codexId: 'book', title: '旧卡片', codexTitle: '旧册', rating: '', path: ['旧目录'] },
] }, null, 2);
storage.set(BLOCKING_STORAGE_KEY, original);
assert.equal(loadContentBlocking().ok, true);
const known = getBlockingPreferences();
// 合并后的失败提示仍须走事务保存：正文写入失败时保留清单、信号及内存。
for (const [name, reason, message] of [
  ['QuotaExceededError', 'quota', '浏览器存储已满'],
  ['NS_ERROR_DOM_QUOTA_REACHED', 'quota', '浏览器存储已满'],
  ['SecurityError', 'storage', '浏览器不允许本站保存数据'],
]) {
  const signalBefore = storage.get(BLOCKING_SIGNAL_KEY);
  localStorage.setItem = (key, value) => {
    if (key === BLOCKING_STORAGE_KEY) throw new DOMException('body write denied', name);
    return write(key, value);
  };
  const failed = await addBlockedWords('write-failed-word');
  assert.equal(failed.reason, reason);
  assert.ok(failed.error.includes(message), `${name} 提供对应的恢复提示`);
  assert.equal(storage.get(BLOCKING_STORAGE_KEY), original, `${name} 保留正文原字节`);
  assert.equal(storage.get(BLOCKING_SIGNAL_KEY), signalBefore, `${name} 不发布新信号`);
  assert.deepEqual(getBlockingPreferences(), known, `${name} 不安装未保存清单`);
}
localStorage.setItem = write;
localStorage.getItem = key => {
  if (key === BLOCKING_STORAGE_KEY) throw new Error('temporarily unavailable');
  return read(key);
};
assert.ok(loadContentBlocking().error);
assert.deepEqual(getBlockingPreferences(), known, '读失败保留最后已知清单，不安装空底本');
assert.ok((await addBlockedWords('blocked-during-failure')).error);
assert.equal(storage.get(BLOCKING_STORAGE_KEY), original, '读失败期间普通动作拒写，原字节保留');
localStorage.getItem = read;
assert.equal((await addBlockedWords('new-word')).ok, true);
let disk = JSON.parse(storage.get(BLOCKING_STORAGE_KEY));
assert.deepEqual(disk.words, ['old-word', 'new-word'], '权限恢复后锁内重读原清单再新增');
assert.deepEqual(disk.entries, known.entries);
assert.equal(disk.enabled, false, '权限恢复后保留暂停设置');

// 不经过 storage 回调或 load，用外部持久化值检验每个动作只改变自身字段。
storage.set(BLOCKING_STORAGE_KEY, original);
assert.equal((await removeBlockedWord('old-word')).ok, true);
disk = JSON.parse(storage.get(BLOCKING_STORAGE_KEY));
assert.deepEqual(disk.words, []);
assert.deepEqual(disk.entries, known.entries);
assert.equal(disk.enabled, false);
storage.set(BLOCKING_STORAGE_KEY, original);
assert.equal((await restoreContentEntry('book:old-card')).ok, true);
disk = JSON.parse(storage.get(BLOCKING_STORAGE_KEY));
assert.deepEqual(disk.words, ['old-word']);
assert.equal(disk.enabled, false);
storage.set(BLOCKING_STORAGE_KEY, original);
assert.equal((await setContentBlockingEnabled(true)).ok, true);
disk = JSON.parse(storage.get(BLOCKING_STORAGE_KEY));
assert.deepEqual(disk.words, ['old-word']);
assert.deepEqual(disk.entries, known.entries);
storage.set(BLOCKING_STORAGE_KEY, original);
assert.equal((await hideContentEntry(entry)).ok, true);
disk = JSON.parse(storage.get(BLOCKING_STORAGE_KEY));
assert.equal(disk.entries.length, 2);
assert.deepEqual(disk.words, ['old-word']);
assert.equal(disk.enabled, false);

const invalidRaws = [
  'invalid-json', 'null', '{"version":2,"enabled":false,"words":["future-word"],"entries":[]}',
  '{"version":1,"words":[42],"entries":[]}',
  '{"version":1,"words":["kept-word"],"entries":[{"title":"broken identity"}]}',
];
for (const raw of invalidRaws) {
  storage.set(BLOCKING_STORAGE_KEY, raw);
  const before = getBlockingPreferences();
  assert.ok(loadContentBlocking().error);
  assert.match(getBlockingStatus().error || '', /无法读取|更新版本/, '读取失败不能显示为正常空清单');
  assert.deepEqual(getBlockingPreferences(), before);
  for (const operation of [() => addBlockedWords('new-word'), () => removeBlockedWord('kept-word'),
    () => hideContentEntry(entry), () => restoreContentEntry('book:old-card'), () => setContentBlockingEnabled(true)]) {
    assert.ok((await operation()).error, '损坏或未来版本清单拒绝普通写入');
    assert.equal(storage.get(BLOCKING_STORAGE_KEY), raw, '损坏或未来版本原字节保持不变');
    assert.deepEqual(getBlockingPreferences(), before);
  }
}

storage.set(BLOCKING_STORAGE_KEY, original);
loadContentBlocking();
storage.set(BLOCKING_SIGNAL_KEY, 'previous-signal-bytes');
let failSignal = true;
localStorage.setItem = (key, value) => {
  if (key === BLOCKING_SIGNAL_KEY && failSignal) { failSignal = false; throw new Error('signal denied'); }
  return write(key, value);
};
assert.ok((await addBlockedWords('signal-failed-word')).error);
assert.equal(storage.get(BLOCKING_STORAGE_KEY), original, 'signal失败补偿主键的精确原字节');
assert.equal(storage.get(BLOCKING_SIGNAL_KEY), 'previous-signal-bytes');
assert.deepEqual(getBlockingPreferences(), known, 'signal失败不得安装新内存');
localStorage.setItem = (key, value) => { if (key !== BLOCKING_STORAGE_KEY) write(key, value); };
assert.ok((await addBlockedWords('ignored-write-word')).error);
assert.equal(storage.get(BLOCKING_STORAGE_KEY), original, '主键静默未写入时回读拒绝成功');
assert.deepEqual(getBlockingPreferences(), known);
localStorage.setItem = write;
assert.equal((await addBlockedWords('retry-word')).ok, true, '写权限恢复后允许重新提交');
assert.deepEqual(JSON.parse(storage.get(BLOCKING_STORAGE_KEY)).words, ['old-word', 'retry-word']);
// v5 画师词典一位画师只出一张卡：屏蔽任意一张例图就屏蔽整位画师，别的例图不能补上来。
const BOOK = 'artist_nai5_personal';
const single = (id, source, tags) => ({ id: `${BOOK}_${id}`, title: id, tags, path: ['单画师词典', source, '例图'] });
const nax = single('nax_1', 'nax.moe(无原图)', 'artist:alpha');
const mayrain = { ...single('baolong_1', 'MayRain', 'artist:alpha'), title: 'alpha' };
const yuyan = single('yuyan_1', '雨燕(无原图)', 'artist:alpha');
const other = single('baolong_2', 'MayRain', 'artist:beta');
const unsorted = single('agizt_9', 'AgIzT', 'artist:alpha, artist:beta');
const mix = { ...single('wof_1', 'W.O.F', 'artist:alpha, artist:beta'), path: ['画风组词典', 'W.O.F'] };
const v5Entries = [nax, mayrain, yuyan, other, unsorted, mix];
const styleData = {
  schema: 3, codexId: BOOK, idPrefix: `${BOOK}_`, nearShard: 8, nearRevision: '0123456789abcdef',
  parents: [{ name: '甲类', groups: [0] }], groups: [{ name: '甲一', parent: 0 }],
  artists: [{ e: 'nax_1', c: 'baolong_1', g: 0, x: ['baolong_1', 'yuyan_1'] }, { e: 'baolong_2', g: 0 }],
  sourceFingerprint: createHash('sha256').update(JSON.stringify(v5Entries.filter(item => item.path[0] === '单画师词典')
    .sort((a, b) => a.id < b.id ? -1 : 1)
    .map(item => [item.id, item.path, item.image || '', item.rating || 'safe', item.tags || '']))).digest('hex'),
};
const v5Book = { id: BOOK, title: 'v5 画师词典', entries: v5Entries, tree: [{ name: '单画师词典', count: 5, children: [] }] };
const visible = () => deduplicateStyleEntries(v5Entries.filter(item => !isContentBlocked(item)), v5Book).map(item => item.title);
const resetList = (entries = []) => {
  storage.set(BLOCKING_STORAGE_KEY, JSON.stringify({ version: 1, enabled: true, words: [], entries }));
  loadContentBlocking();
};
state.codexes = [...state.codexes, { id: BOOK, title: 'v5 画师词典' }];
state.codex = v5Book;

// 画风数据还没加载：旧记录只认得那一张；新记录自带其它例图的键。
resetList([{ key: `${BOOK}:${nax.id}`, codexId: BOOK, title: 'nax_1' }]);
assert.deepEqual([nax, mayrain].map(isContentBlocked), [true, false]);
resetList([{ key: `${BOOK}:${mayrain.id}`, codexId: BOOK, title: 'alpha', specimens: [`${BOOK}:${nax.id}`, `${BOOK}:${yuyan.id}`] }]);
assert.deepEqual([nax, mayrain, yuyan, other].map(isContentBlocked), [true, true, true, false]);

// 其它法典的收藏货架已显示 b 才发现它与 a 同属一位画师。没有第二次 storage 事件。
resetList([{ key: BOOK + ':' + BOOK + '_a', codexId: BOOK, title: 'a' }]);
const partner = { id: BOOK + '_b', _srcCodexId: BOOK };
let onShelf = !isContentBlocked(partner);
assert.equal(onShelf, true);
const unwatch = subscribeContentBlocking(() => { onShelf = !isContentBlocked(partner); });
assert.ok(attachHeadStyles({ id: BOOK, entries: [] }, {
  division: 'style', style: { artists: [[0, { e: 'a', x: ['b'], g: 0 }]], idPrefix: BOOK + '_',
    groups: [], parents: [], total: 1, tree: [] },
}));
await Promise.resolve();
unwatch();
assert.equal(contentBlockReason(partner)?.type, 'artist');
assert.equal(onShelf, false, '身份资料补齐时同步让已打开的收藏和样张失效');

resetList();
let styleRequests = 0;
globalThis.fetch = async () => { styleRequests += 1; return { ok: true, json: async () => styleData }; };
const hiddenArtist = await hideContentEntry(nax);
assert.equal(styleRequests, 1, '画风数据没加载时先认出画师再保存');
assert.equal(await attachArtistStyles(v5Book), true);
assert.deepEqual(visible(), ['baolong_2', 'agizt_9', 'wof_1'], '同一画师的其它例图不补位，未归类和画风串不受牵连');
assert.equal(contentBlockReason(yuyan).type, 'artist');
await restoreContentEntry(hiddenArtist.key);
assert.deepEqual(visible(), ['yuyan_1', 'baolong_2', 'agizt_9', 'wof_1']);

const again = await hideContentEntry(yuyan);
assert.deepEqual([again.key, again.artist], [`${BOOK}:${mayrain.id}`, 'alpha'], '不论点哪张例图，都记规范姓名那条');
assert.equal(getBlockingPreferences().entries.length, 1);
assert.deepEqual(getBlockingPreferences().entries[0].specimens, [`${BOOK}:${nax.id}`, `${BOOK}:${yuyan.id}`]);
assert.equal((await hideContentEntry(nax)).error, '这位画师已在屏蔽清单中');
assert.equal((await hideContentEntry(mix)).artist, undefined, '画风串仍按单张卡片屏蔽');
assert.deepEqual(visible(), ['baolong_2', 'agizt_9']);

// 以前逐张屏蔽留下的记录按画师生效；恢复其中一条即恢复整位画师。
resetList([nax, yuyan].map(item => ({ key: `${BOOK}:${item.id}`, codexId: BOOK, title: item.title })));
assert.deepEqual(visible(), ['baolong_2', 'agizt_9', 'wof_1'], '旧记录升级为整位画师');
assert.deepEqual(getBlockingPreferences().entries.map(item => item.title), ['nax_1'], '同一画师的旧记录在清单里只列一行');
await restoreContentEntry(`${BOOK}:${nax.id}`);
assert.equal(JSON.parse(storage.get(BLOCKING_STORAGE_KEY)).entries.length, 0);
assert.equal(getBlockingPreferences().entries.length, 0);
assert.equal(isContentBlocked(nax), false);
const badSpecimens = JSON.stringify({ version: 1, words: [], entries: [{ key: 'book:a', specimens: [3] }] });
storage.set(BLOCKING_STORAGE_KEY, badSpecimens);
assert.ok(loadContentBlocking().error, '损坏的例图键不裁掉后当成正常清单');
assert.equal(storage.get(BLOCKING_STORAGE_KEY), badSpecimens);
storage.set(BLOCKING_STORAGE_KEY, JSON.stringify({ version: 1, enabled: true, words: [], entries: [] }));
assert.ok(loadContentBlocking().ok);
assert.equal(getBlockingStatus().error, undefined);
console.log('content blocking: matching, aliases, persistence, latest-base edits, read recovery, invalid raw preservation, signal rollback and readback, whole-artist blocking passed');

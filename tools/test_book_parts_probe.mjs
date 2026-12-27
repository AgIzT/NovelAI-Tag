// 全部为内存合成数据。文件内容错、清单错和业务身份错分别造样，不能只靠一次哈希不符覆盖所有故障。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { objectPath, readV2Json } from '../site/assets/data-release.js';
import { bookPart } from '../site/assets/app/codex-parts.js';
import { compareViews, memoryRelease, readProbeBook, splitBook } from './probe_book_parts.mjs';

globalThis.fetch = () => { throw new Error('unexpected network request'); };
const encode = data => Buffer.from(JSON.stringify(data));
const decode = bytes => JSON.parse(Buffer.from(bytes).toString());
const sha = data => createHash('sha256').update(data).digest('hex');
const id = 'demo';
const entries = Array.from({ length: 40 }, (_, n) => ({
  id: n ? 'entry-' + n : '组/首项 #1', title: '画 ' + n, path: [n % 2 ? '甲' : '乙'],
  tags: 'sample, {red}', note: [0, n], negative: 'blur',
  characterPrompts: [{ label: 'A', prompt: 'portrait', negative: 'out of frame' }],
  rating: n === 1 ? 'r18' : n === 2 ? 'r18g' : 'safe',
  updateBatches: n < 5 ? ['added'] : [],
  images: [{ path: n + '.webp' }, { path: n + '-alt.webp' }],
}));
// 固定让第一组至少含两条，用于同片重号、顺序和缺项检查。
entries[3].id = Array.from({ length: 256 }, (_, i) => 'second-' + i)
  .find(key => bookPart(key, 16) === bookPart(entries[0].id, 16));
const source = {
  id, title: '示例', entries, entryCount: entries.length, noteTemplates: [['第', '条']],
  tree: ['甲', '乙'].map(name => ({ name, children: [], count: 20 })), categoryOrder: [['乙'], ['甲']],
  entryAliases: { former: entries[0].id }, updateFilters: [{ id: 'added', label: '新增' }],
};
const raw = Buffer.from(JSON.stringify(source, null, 2) + '\n');
const whole = id + '.json';
const all = await splitBook(raw);
const header = 'probe/demo/meta.json', order = 'probe/demo/order.json';
const part = n => 'probe/demo/' + n + '.json';
const group = bookPart(entries[0].id, 16);
const path = part(group);
const current = await memoryRelease({ [whole]: raw, ...all });
const partsOnly = await memoryRelease(all);
const legacy = await memoryRelease({ [whole]: raw });
const read = (release, options) => readProbeBook(release, id, options);
assert.equal(Object.keys(all).length, 18);
assert.equal(decode(all[header]).source, sha(raw));
assert.equal(decode(all[header]).proof, sha(encode(source)));
assert.deepEqual((await read(legacy)), { mode: 'whole', reason: 'legacy', book: source });
assert.deepEqual(await readV2Json(current.manifest, whole, current.loadBytes), source, '旧入口继续取得整书');
const result = await read(partsOnly);
assert.equal(result.mode, 'parts');
assert.equal(JSON.stringify(result.book), JSON.stringify(source), '保留根对象、条目、模板和字段顺序');
assert.deepEqual(await read(current), result);
const views = await compareViews(source, result.book, { ...source, entries: undefined });
assert.deepEqual(Object.values(views.tiers).map(v => v.visible), [38, 39, 40]);
assert.deepEqual(views.tiers.r18g, { visible: 40, directory: 20, search: 40, latest: 5 });
assert.equal(views.copyRows, 40);
assert.ok(views.shareSamples > 12);
assert.equal((await compareViews(source, result.book, { id, nsfw: true })).tiers.safe.visible, 0);

const wanted = [entries.at(-1).id, entries[0].id];
const paths = [];
const picked = await read({ ...partsOnly, loadBytes(key) { paths.push(key); return partsOnly.loadBytes(key); } }, { wanted });
assert.equal(picked.mode, 'selection');
assert.deepEqual(picked.book.entries, [entries[0], entries.at(-1)], '稀疏结果按整书位置恢复');
assert.equal(paths.length, new Set(wanted.map(k => bookPart(k, 16))).size + 2);
assert.ok(paths.every(key => /^objects\/sha256\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/.test(key)));
for (const outside of [['unknown'], [], entries.slice(0, 9).map(row => row.id)]) {
  assert.equal((await read(current, { wanted: outside })).mode, 'whole');
}

async function checkDelta(changed, touched) {
  const next = await splitBook(encode(changed));
  const diff = Object.keys(next).filter(name => sha(next[name]) !== sha(all[name]));
  assert.deepEqual(diff.sort(), touched.sort());
  const restored = await read(await memoryRelease(next));
  assert.deepEqual(restored.book, changed);
  return next;
}
const edit = structuredClone(source);
edit.entries[0].title = '新标题';
const changed = await checkDelta(edit, [header, path]);
await checkDelta({ ...source, title: '元数据' }, [header]);
await checkDelta({ ...source, entries: [...entries].reverse() }, [header, order]);
await checkDelta({ ...source, entries: entries.slice(1), entryCount: 39 }, [header, order, path]);
assert.deepEqual(await splitBook(raw), all);

async function rejected(files, pattern) {
  await assert.rejects(read(await memoryRelease(files)), pattern);
  assert.deepEqual(await read(await memoryRelease({ ...files, [whole]: raw })),
    { mode: 'whole', reason: 'rejected', book: source }, '整组丢弃，只回退同一 release 的整书');
}
const absent = { ...all };
delete absent[path];
await rejected(absent, /missing or mixed/);
await rejected({ ...all, [path]: changed[path] }, /missing or mixed/);
assert.equal((await read(await memoryRelease({ ...changed, [whole]: raw }))).mode, 'whole');
await assert.rejects(read(await memoryRelease({ ...changed, [whole]: raw }), { fallback: false }), /different whole/);

// 修改分片后也同步更新其索引摘要、重建有效 v2 清单，专门验证业务校验。
function rebind(name, data) {
  const head = decode(all[header]);
  const bytes = encode(data);
  if (name === order) head.order = sha(bytes);
  else head.parts[group] = sha(bytes);
  return { ...all, [name]: bytes, [header]: encode(head) };
}
const ids = decode(all[order]);
await rejected(rebind(order, ids.with(0, ids[1])), /invalid order/);
await rejected(rebind(order, ids.slice(1)), /invalid order/);
await rejected(rebind(order, ids.toReversed()), /reassembled book/);
const rows = decode(all[path]);
assert.ok(rows.length >= 2);
await rejected(rebind(path, rows.slice(1)), /incomplete part/);
await rejected(rebind(path, rows.with(0, rows[1])), /duplicate/);
await rejected(rebind(path, rows.toReversed()), /unsorted/);
await rejected(rebind(path, rows.with(0, entries.find(e => bookPart(e.id, 16) !== group))), /wrong/);
await rejected(rebind(path, decode(changed[path])), /reassembled book/);
// 变更词条和片表头、重算清单仍不代表数据与原书相同。稀疏通路必须与整读一致。
{
  const mixed = rebind(path, decode(changed[path]));
  const withFallback = await memoryRelease({ ...mixed, [whole]: raw });
  assert.deepEqual(await read(withFallback, { wanted }), { mode: 'whole', reason: 'rejected', book: source });
  await assert.rejects(read(await memoryRelease(mixed), { wanted }), /reassembled book|unverified/);
  const forged = decode(mixed[header]);
  forged.proof = sha(encode(edit));
  const wrongProof = await memoryRelease({ ...mixed, [header]: encode(forged), [whole]: raw });
  assert.equal((await read(wrongProof, { wanted })).mode, 'whole');
  assert.equal((await read(wrongProof)).mode, 'whole');
}
const badHead = decode(all[header]);
badHead.meta.id = 'other';
await rejected({ ...all, [header]: encode(badHead) }, /invalid book metadata/);
for (const bad of ['', false, ' ', 'bad\nid', entries[1].id]) {
  const book = structuredClone(source);
  book.entries[0].id = bad;
  await assert.rejects(splitBook(encode(book)), /entry id/);
}
for (const bad of ['community', 'manifest', '../other', 'x/y']) await assert.rejects(readProbeBook(current, bad), /static book id/);

// 用合法 JSON 尾部空白隔离原文件字节边界，不把它当成超大正文的性能样本。
{
  const limit = 32 * 1024 * 1024;
  const padded = Buffer.alloc(limit + 1, 32);
  raw.copy(padded);
  await memoryRelease({ [whole]: padded.subarray(0, limit) });
  await assert.rejects(memoryRelease({ [whole]: padded }), /invalid size/);
  const split = await splitBook(padded);
  assert.equal(decode(split[header]).parts.length, 32);
  assert.deepEqual(await read(await memoryRelease(split)), result);
}

// 清单正确、对象丢失、同长错字节和取消。既缺片又缺整书时不能伪造部分结果。
const key = objectPath(current.manifest.files[path].sha256);
const replacement = Buffer.from(all[path]);
replacement[0] ^= 1;
for (const wrong of [undefined, Buffer.of(1), replacement]) {
  const broken = { ...current, loadBytes: p => p === key ? wrong : current.loadBytes(p) };
  assert.deepEqual(await read(broken), { mode: 'whole', reason: 'rejected', book: source });
  await assert.rejects(read({ ...broken, manifest: partsOnly.manifest }), /Uint8Array|size mismatch|SHA-256/);
}
const controller = new AbortController();
const oldKey = objectPath(current.manifest.files[whole].sha256);
let fallbackCalls = 0;
await assert.rejects(read({ ...current, loadBytes(p) {
  if (p === key) controller.abort();
  if (p === oldKey) fallbackCalls++;
  return current.loadBytes(p);
} }, { signal: controller.signal }), { name: 'AbortError' });
assert.equal(fallbackCalls, 0);
{
  const { newBookObjects } = await import('./probe_book_parts.mjs');
  const kept = { sha256: sha(encode([])), size: 2 };
  const added = { sha256: sha(encode([0])), size: 3 };
  assert.deepEqual(newBookObjects({ one: kept }, { two: kept, three: added, four: added }), { objects: 1, bytes: 3 });
}
{
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const abort = new AbortController();
  let settled = false;
  const reading = read({ ...current, loadBytes(p) {
    if (p === oldKey) fallbackCalls++;
    started.resolve();
    return pending.promise;
  } }, { signal: abort.signal });
  const checked = assert.rejects(reading, { name: 'AbortError' }).then(() => { settled = true; });
  await started.promise;
  abort.abort();
  await new Promise(resolve => setImmediate(resolve));
  const immediate = settled;
  pending.resolve(current.loadBytes(objectPath(current.manifest.files[header].sha256)));
  await checked;
  assert.ok(immediate, '无需等悬挂的读取返回才能取消');
  assert.equal(fallbackCalls, 0);
}
console.log('PASS book parts probe: stable IDs, v2 validation, fallback and reader parity');

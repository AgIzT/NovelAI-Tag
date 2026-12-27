// 大书分片的离线对照。只在内存里组成候选 release，不生成发布文件，不接入主站。
// node tools/probe_book_parts.mjs [--book nai5_community_pack] [--runs 3] [--stress]
import { objectPath, parseReleaseManifest, readV2Json } from '../site/assets/data-release.js';
import { bookPart, bookPartCount, bookPartPath } from '../site/assets/app/codex-parts.js';
import { normalizeCodex, codexUpdateFilters } from '../site/assets/app/data.js';
import { accessibleEntries, visibleTree } from '../site/assets/app/access-view.js';
import { calculateViewResults } from '../site/assets/app/view-results.js';
import { parseSearchQuery } from '../site/assets/app/search.js';
import { atlasUrlForRoute, readSharePathname, resolveDeepLinkEntry, documentTitleForRoute } from '../site/assets/app/router.js';
import { formatCopyText } from '../site/assets/app/nai-sd.js';
import { state } from '../site/assets/app/state.js';

const utf8 = new TextEncoder();
const json = value => utf8.encode(JSON.stringify(value));
const decode = data => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
const check = (valid, message) => { if (!valid) throw new Error(message); };
const validId = id => typeof id === 'string' && id && id.trim() === id && !/[\x00-\x1f\x7f]/.test(id);
const bookId = id => check(validId(id) && /^[a-zA-Z0-9_-]+$/.test(id)
  && !['community', 'manifest'].includes(id), 'invalid static book id');
const partName = (id, label) => 'probe/' + id + '/' + label + '.json';
const idsOf = rows => rows.map(row => row.id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bytesOf = files => Object.values(files).reduce((n, data) => n + data.length, 0);

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

// 同生产读端一样，通过实际的内容寻址路径取字节。文件名、哈希、长度与 release 一并校验。
export async function memoryRelease(files) {
  const items = {};
  const objects = new Map();
  let identity = 'r2-cas-v2\n';
  for (const path of Object.keys(files).sort()) {
    const data = files[path];
    const sha256 = await digest(data);
    const size = data.byteLength;
    items[path] = { sha256, size };
    objects.set(objectPath(sha256), data);
    identity += path + '\0' + sha256 + '\0' + size + '\n';
  }
  const contentHash = await digest(utf8.encode(identity));
  const release = 'r2-' + contentHash;
  const raw = utf8.encode(JSON.stringify({ contentHash, files: items, release, schemaVersion: 2 }) + '\n');
  const manifest = await parseReleaseManifest(raw, release);
  const eligible = Object.create(null);
  const result = { manifest, manifestBytes: raw.length, loadBytes: path => objects.get(path) };
  // 离线构建阶段只核验一次，不计入读端请求成本。保留坏清单以便验证读端回退。
  for (const path of Object.keys(items)) {
    const id = /^probe\/([a-zA-Z0-9_-]+)\/meta\.json$/.exec(path)?.[1];
    if (!id) continue;
    try {
      const full = await readProbeBook(result, id, { fallback: false });
      const source = files[id + '.json'];
      if (!source || same(full.book, decode(source))) eligible[id] = release;
    } catch { /* 不发给稀疏读端，通过整读保留具体报错。 */ }
  }
  return { ...result, checkedBooks: Object.freeze(eligible) };
}

// 顺序只写一次。分片内部按稳定 ID 排序，既没有全书指纹也没有原位置。
// 元数据保留根对象字段次序和两种摘要。带缩进的源文件原字节与重组后的紧凑 JSON 不同。
export async function splitBook(source) {
  const book = decode(source);
  const { entries, ...meta } = book;
  const { id } = meta;
  bookId(id);
  check(!meta.dataUrl && Array.isArray(entries) && entries.length && Array.isArray(meta.tree), 'unsupported book');
  const order = idsOf(entries);
  check(order.every(validId) && new Set(order).size === order.length, 'missing or duplicate entry id');
  check(meta.entryCount == null || meta.entryCount === order.length, 'entry count mismatch');
  const count = bookPartCount(source.length);
  const groups = Array.from({ length: count }, () => []);
  for (const row of entries) groups[bookPart(row.id, count)].push(row);
  const orderBytes = json(order);
  const files = { [partName(id, 'order')]: orderBytes };
  const parts = await Promise.all(groups.map((rows, index) => {
    rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const bytes = json(rows);
    files[partName(id, index)] = bytes;
    return digest(bytes);
  }));
  files[partName(id, 'meta')] = json({
    schema: 1, fields: Object.keys(book), meta, length: order.length, sourceBytes: source.length,
    source: await digest(source), proof: await digest(json(book)), order: await digest(orderBytes), parts,
  });
  return files;
}

// 全书与稀疏读取共享身份校验。只给出整本或已核实的目标，不能把半本放进整书缓存。
export async function readProbeBook(release, id, options = {}) {
  const { signal } = options;
  if (!signal) return readCandidate(release, id, options);
  signal.throwIfAborted();
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([stopped, readCandidate(release, id, options)]); }
  finally { signal.removeEventListener('abort', cancel); }
}

async function readCandidate(release, id, { wanted, signal, fallback = true }) {
  bookId(id);
  const { manifest, loadBytes } = release;
  const whole = id + '.json';
  const read = async path => {
    signal?.throwIfAborted();
    const result = await readV2Json(manifest, path, loadBytes);
    signal?.throwIfAborted();
    return result;
  };
  const readWhole = async reason => {
    const book = await read(whole);
    check(book?.id === id && Array.isArray(book.entries), 'whole book identity mismatch');
    return { mode: 'whole', reason, book };
  };
  const header = partName(id, 'meta');
  if (!manifest.files[header]) return readWhole('legacy');
  try {
    const head = await read(header);
    const { fields, meta, parts, length, sourceBytes } = head;
    check(head.schema === 1 && meta?.id === id && !meta.dataUrl && !Object.hasOwn(meta, 'entries')
      && Array.isArray(meta.tree) && Array.isArray(fields) && new Set(fields).size === fields.length
      && fields.includes('entries') && fields.length === Object.keys(meta).length + 1
      && fields.every(field => typeof field === 'string' && (field === 'entries' || Object.hasOwn(meta, field))),
    'invalid book metadata');
    check(Number.isSafeInteger(sourceBytes) && sourceBytes > 0 && Array.isArray(parts)
      && parts.length === bookPartCount(sourceBytes) && Number.isSafeInteger(length) && length > 0
      && (meta.entryCount == null || meta.entryCount === length)
      && [head.proof, head.source, head.order, ...parts].every(hash =>
        typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)), 'invalid book identity');
    if (manifest.files[whole]) check(manifest.files[whole].sha256 === head.source
      && manifest.files[whole].size === sourceBytes, 'different whole book');
    const bound = (name, hash) => {
      const path = partName(id, name);
      check(hash && manifest.files[path]?.sha256 === hash, 'missing or mixed part');
      return path;
    };
    const order = await read(bound('order', head.order));
    check(Array.isArray(order) && order.length === length && order.every(validId)
      && new Set(order).size === length, 'invalid order');
    const groups = new Map();
    const requested = wanted && new Set(wanted);
    if (requested) {
      check(release.checkedBooks?.[id] === manifest.release, 'unverified sparse book');
      check(requested.size && requested.size <= 8 && [...requested].every(validId), 'invalid sparse selection');
      for (const key of requested) groups.set(bookPart(key, parts.length), new Set());
      check(groups.size <= 4, 'outside sparse budget');
    } else parts.forEach((_, i) => groups.set(i, new Set()));
    const selected = [];
    for (const key of order) {
      groups.get(bookPart(key, parts.length))?.add(key);
      if (!requested || requested.has(key)) selected.push(key);
    }
    check(!requested || selected.length === requested.size, 'unknown entry');
    const byId = new Map();
    // 限制同时解析和校验的对象数。片缺失或错放时丢弃整个候选。
    const indexes = [...groups.keys()];
    for (let i = 0; i < indexes.length; i += 4) {
      await Promise.all(indexes.slice(i, i + 4).map(async index => {
        const rows = await read(bound(index, parts[index]));
        const expected = groups.get(index);
        check(Array.isArray(rows) && rows.length === expected.size, 'incomplete part');
        let previous = '';
        for (const row of rows) {
          check(validId(row?.id) && previous < row.id && expected.delete(row.id), 'wrong, duplicate or unsorted entry');
          previous = row.id;
          if (!requested || requested.has(row.id)) byId.set(row.id, row);
        }
      }));
    }
    const entries = selected.map(key => byId.get(key));
    const book = Object.fromEntries(fields.map(k => [k, k === 'entries' ? entries : meta[k]]));
    if (!requested) check(await digest(json(book)) === head.proof, 'reassembled book mismatch');
    if (!requested && release.checkedBooks) {
      check(release.checkedBooks[id] === manifest.release, 'reassembled book differs from source');
    }
    signal?.throwIfAborted();
    return { mode: requested ? 'selection' : 'parts', book };
  } catch (error) {
    signal?.throwIfAborted();
    if (!fallback || error.name === 'AbortError' || !manifest.files[whole]) throw error;
    return readWhole('rejected');
  }
}

// 只调用真实前端的纯计算，不打开界面、写剪贴板或发请求。单画师在此按来源目录验证。
export async function compareViews(original, rebuilt, meta) {
  const old = { codex: state.codex, codexes: state.codexes, favoritesView: state.favoritesView,
    siteSearchView: state.siteSearchView, allowNsfw: state.allowNsfw, allowR18g: state.allowR18g };
  const shim = typeof window === 'undefined';
  if (shim) globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
  try {
    const { entryPromptText, combinedPrompt } = await import('../site/assets/app/copy.js');
    const prompt = entry => {
      const plain = entryPromptText(entry, { sdMode: false });
      const sd = formatCopyText(entryPromptText(entry, { sdMode: true }), { sdMode: true }).text;
      return [plain, sd, combinedPrompt(entry)];
    };
    const books = [original, rebuilt].map(raw => normalizeCodex(raw, meta));
    const [a, b] = books;
    check(a.id === b.id && a.entries.length === b.entries.length, 'different normalized book');
    Object.assign(state, { codexes: [meta], favoritesView: false, siteSearchView: false });
    const links = new Set(Object.keys(a.entryAliases || {}));
    const stride = Math.max(1, Math.floor(a.entries.length / 12));
    for (const [i, row] of a.entries.entries()) {
      const other = b.entries[i];
      check(row.id === other.id && same(prompt(row), prompt(other)) && same(row.images, other.images)
        && row.note === other.note, 'copy, image, note or position mismatch');
      if (i % stride === 0 || i === a.entries.length - 1) links.add(row.id);
    }
    const counts = {};
    for (const [tier, allowNsfw, allowR18g] of [['safe', false, false], ['nsfw', true, false], ['r18g', true, true]]) {
      Object.assign(state, { allowNsfw, allowR18g });
      const snapshots = books.map(codex => {
        state.codex = codex;
        const visible = accessibleEntries();
        const changes = codexUpdateFilters(codex);
        const view = (query = '', filters = [], options = {}) => {
          const result = calculateViewResults({
            codex, mode: 'codex', entries: visible, plan: parseSearchQuery(query, filters),
            blocked: () => false, ...options,
          });
          return idsOf(result.list);
        };
        const routes = [...links].map(entry => {
          const url = atlasUrlForRoute({ codex: codex.id, entry, imageIndex: 1 });
          const path = readSharePathname(url.split('?')[0]);
          check(path.codex === codex.id && path.entry === entry, 'share path mismatch');
          return [url, resolveDeepLinkEntry(codex, entry)?.id, documentTitleForRoute(path, codex)];
        });
        return {
          visible: idsOf(visible), tree: visibleTree(), order: view(), routes, changes,
          directory: view('', [], { activePath: visible[0]?.path || [] }),
          search: view('画'), images: view('', ['has:image']),
          blocked: view('', [], { blocked: row => row.id === visible[0]?.id }),
          latest: changes.length ? view('', [], { updateFilter: changes[0] }) : [],
        };
      });
      check(same(...snapshots), 'access, search, order or share mismatch');
      const { visible, directory, search, latest } = snapshots[0];
      counts[tier] = { visible: visible.length, directory: directory.length, search: search.length, latest: latest.length };
    }
    return { tiers: counts, copyRows: a.entries.length, shareSamples: links.size };
  } finally {
    Object.assign(state, old);
    if (shim) delete globalThis.window;
  }
}

// 路径变化不一定产生新对象。空分片等同字节内容即使改名也只计一次。
export function newBookObjects(before, after) {
  const known = new Set(Object.values(before).map(item => item.sha256));
  let objects = 0, bytes = 0;
  for (const item of Object.values(after)) {
    if (known.has(item.sha256)) continue;
    known.add(item.sha256);
    objects++;
    bytes += item.size;
  }
  return { objects, bytes };
}

// 修改和重排统一按紧凑 JSON 重编码，单列因体积跨阈值而改变分片数的情况。
async function delta(before, next) {
  const files = await splitBook(json(next));
  const release = await memoryRelease(files);
  const result = await readProbeBook(release, next.id);
  check(result.mode === 'parts' && same(result.book, next), 'changed book mismatch');
  const changed = Object.keys(files).filter(path =>
    before.manifest.files[path]?.sha256 !== release.manifest.files[path].sha256);
  return { ...newBookObjects(before.manifest.files, release.manifest.files), changedPaths: changed.length,
    beforeParts: Object.keys(before.manifest.files).length - 2, afterParts: Object.keys(files).length - 2,
    order: changed.includes(partName(next.id, 'order')), metadata: changed.includes(partName(next.id, 'meta')) };
}

const objectLimit = 32 * 1024 * 1024;
async function doubleBody(book) {
  // 只放大正文，沿用已有目录和媒体引用；这份合成数据不能交给发布器。
  const entries = book.entries.concat(book.entries.map(row => ({ ...row, id: 'probe_' + row.id })));
  const bigger = { ...book, entries, entryCount: entries.length };
  if (Number.isInteger(book.imagedCount)) bigger.imagedCount *= 2;
  const source = json(bigger);
  const files = await splitBook(source);
  let wholeAccepted = true;
  try { await memoryRelease({ [book.id + '.json']: source }); }
  catch (error) {
    if (!/invalid size/.test(error.message)) throw error;
    wholeAccepted = false;
  }
  check(wholeAccepted === (source.length <= objectLimit), 'unexpected v2 object limit');
  const result = await readProbeBook(await memoryRelease(files), book.id);
  check(result.mode === 'parts' && result.book.entries.length === entries.length, 'stress round trip failed');
  return { rows: entries.length, bytes: source.length, wholeAccepted,
    largestPart: Math.max(...Object.values(files).map(data => data.length)), splitBytes: bytesOf(files) };
}

async function timings(tasks, runs) {
  const names = Object.keys(tasks);
  const samples = Object.fromEntries(names.map(name => [name, []]));
  for (const name of names) await tasks[name]();
  for (let i = 0; i < runs; i++) {
    for (const name of i % 2 ? [...names].reverse() : names) {
      const start = performance.now();
      await tasks[name]();
      samples[name].push(Math.round((performance.now() - start) * 10) / 10);
    }
  }
  return samples;
}

// 已有 P1 的所有片都带原文件摘要，每次改动都会使它们全部失效。
// 只读已生成的同版片，不导入会写文件的构建脚本。
async function existingParts(read, book, source, sourceHash) {
  const { entries, ...meta } = book;
  const count = bookPartCount(source.length);
  const files = {}, seen = new Set();
  for (let i = 0; i < count; i++) {
    const path = bookPartPath(book.id, i);
    try { files[path] = await read(path); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const data = decode(files[path]);
    if (data.source?.[book.id + '.json'] !== sourceHash) return null;
    check(data.id === book.id && data.partSchema === 1 && data.part === i && same(data.book, meta), 'invalid P1 metadata');
    let previous = -1;
    for (const pair of data.rows) {
      check(Array.isArray(pair) && pair.length === 2, 'invalid P1 row');
      const [position, row] = pair;
      check(Number.isSafeInteger(position) && previous < position && position < entries.length && !seen.has(position)
        && bookPart(row.id, count) === i && same(entries[position], row), 'P1 row mismatch');
      previous = position;
      seen.add(position);
    }
  }
  check(seen.size === entries.length, 'incomplete P1');
  return files;
}

async function probe(read, meta, source, runs, stress) {
  const { gzipSync } = await import('node:zlib');
  const sizes = files => ({
    objects: Object.keys(files).length, bytes: bytesOf(files),
    gzip6: Object.values(files).reduce((sum, file) => sum + gzipSync(file, { level: 6 }).length, 0),
    largest: Math.max(...Object.values(files).map(file => file.length)),
  });
  const { id } = meta;
  const book = decode(source);
  check(book.id === id && book.entries?.length >= 2, 'invalid source');
  const sourceHash = await digest(source);
  const whole = id + '.json';
  const parts = await splitBook(source);
  const candidate = await memoryRelease(parts);
  const current = await existingParts(read, book, source, sourceHash);
  const compatible = source.length <= objectLimit;
  const baseline = compatible ? await memoryRelease({ [whole]: source }) : null;
  const readOld = () => readV2Json(baseline.manifest, whole, baseline.loadBytes);
  const readNew = () => readProbeBook(candidate, id, { fallback: false });
  const result = await readNew();
  check(result.mode === 'parts', 'unintended fallback');
  const semantics = await compareViews(compatible ? await readOld() : book, result.book, meta);
  // 选原书最先遇到的不同组，避免把同一片重复算成多次请求。
  const selected = new Map();
  const count = bookPartCount(source.length);
  for (const row of book.entries) {
    const i = bookPart(row.id, count);
    if (!selected.has(i)) selected.set(i, row.id);
    if (selected.size === 4) break;
  }
  const sparse = [];
  for (const n of new Set([1, selected.size])) {
    const indexes = [...selected.keys()].slice(0, n);
    const wanted = [...selected.values()].slice(0, n);
    const picked = await readProbeBook(candidate, id, { wanted });
    check(picked.mode === 'selection' && same(picked.book.entries, book.entries.filter(e => wanted.includes(e.id))),
      'sparse results differ');
    sparse.push({ entries: n,
      existing: current && sizes(indexes.map(i => current[bookPartPath(id, i)])),
      candidate: sizes(['meta', 'order', ...indexes].map(label => parts[partName(id, label)])) });
  }
  const edited = [...book.entries];
  edited[0] = { ...edited[0], title: edited[0].title + ' [probe]' };
  const edit = await delta(candidate, { ...book, entries: edited });
  const moved = [book.entries.at(-1), ...book.entries.slice(0, -1)];
  const reorder = await delta(candidate, { ...book, entries: moved });
  const readMs = await timings({ ...(compatible && { whole: readOld }), parts: readNew }, runs);
  return {
    schema: 1, node: process.version, id, rows: book.entries.length, sourceHash,
    whole: { ...sizes([source]), compatible, manifestBytes: baseline?.manifestBytes ?? null },
    existingP1: current && sizes(current),
    candidate: { ...sizes(parts), manifestBytes: candidate.manifestBytes,
      checkedAtBuild: candidate.checkedBooks[id] === candidate.manifest.release,
      metaBytes: parts[partName(id, 'meta')].length, orderBytes: parts[partName(id, 'order')].length },
    sparse, edit, reorder, semantics, runs, readMs,
    ...(stress && { doubledBody: await doubleBody(book) }),
  };
}

async function main() {
  const { parseArgs } = await import('node:util');
  const { lstat, readFile, realpath } = await import('node:fs/promises');
  const { resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { values } = parseArgs({ options: {
    book: { type: 'string', default: 'nai5_community_pack' }, runs: { type: 'string', default: '3' },
    stress: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node tools/probe_book_parts.mjs [--book nai5_community_pack] [--runs 1..20] [--stress]');
    return;
  }
  const id = values.book, runs = Number(values.runs);
  bookId(id);
  check(Number.isInteger(runs) && runs >= 1 && runs <= 20, '--runs must be 1..20');
  globalThis.fetch = async () => { throw new Error('network disabled'); };
  const root = resolve(fileURLToPath(new URL('../site/data/', import.meta.url)));
  check(await realpath(root) === root, 'unsafe data directory');
  const read = async path => {
    const resolved = resolve(root, path);
    check((await lstat(resolved)).isFile() && await realpath(resolved) === resolved, 'unsafe data link');
    return readFile(resolved);
  };
  const index = await read('codexes.json');
  const matches = decode(index).filter(meta => meta.id === id && !meta.dataUrl);
  check(matches.length === 1, 'expected one local book');
  const source = await read(id + '.json');
  const report = await probe(read, matches[0], source, runs, values.stress);
  check(source.equals(await read(id + '.json')) && index.equals(await read('codexes.json')), 'source changed during probe');
  console.log(JSON.stringify(report, null, 2));
}

if (typeof process !== 'undefined' && process.argv?.[1]
    && (await import('node:url')).pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); }
  catch (error) {
    // JSON 语法错误可能带出原文，只打印错误分类。
    console.error(error instanceof SyntaxError ? 'invalid JSON' : error.message);
    process.exitCode = 1;
  }
}

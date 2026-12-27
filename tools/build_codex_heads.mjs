// 生成法典的「开头」数据：site/data/heads/<书>[.post].json。
// 首屏先读这一小份就能出图，整本在后台接着下（前端见 site/assets/app/codex-head.js）。
// 大书另切固定公共分片，供跨书取少量条目使用。小书、无稳定身份或无完整目录的书仍整本读取。
//   node tools/build_codex_heads.mjs            重新生成
//   node tools/build_codex_heads.mjs --check    只核对是否与当前数据一致，不写文件
// 顺序、分级、目录和条数直接调用前端的同一批函数算，不在这里另写一套规则。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const dataArg = args.indexOf('--data');
const DATA = dataArg >= 0 ? resolve(args[dataArg + 1]) : join(ROOT, 'site', 'data');
const OUT = join(DATA, 'heads');

const MIN_SOURCE_BYTES = 1_000_000;   // 小书整本就很快，不另做开头
const MAX_CARDS = 120;
const MIN_CARDS = 60;
const GZIP_BUDGET = 32 * 1024;
const FEATURED_DAYS = 45;             // 今日画师往后备多少天；超出后前端自动退回整本读取
const TIERS = { safe: [false, false], nsfw: [true, false], r18g: [true, true] };

/* 前端模块在载入时会碰一下 DOM，这里只给到不报错的程度。 */
const noop = () => {};
const classList = { add: noop, remove: noop, toggle: noop, contains: () => false };
globalThis.HTMLElement ??= class {};
globalThis.window = { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
  innerWidth: 1200, innerHeight: 800, scrollY: 0, performance, setTimeout, clearTimeout };
globalThis.document = { body: { classList }, documentElement: { classList, clientHeight: 800, dataset: {}, style: {} },
  addEventListener: noop, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
globalThis.location = { href: 'http://localhost/', origin: 'http://localhost', hostname: 'localhost', protocol: 'http:', pathname: '/', search: '', hash: '' };
let division = 'style';
globalThis.localStorage = { getItem: key => (key === 'fadian-artist-division' ? division : null), setItem: noop };
globalThis.requestAnimationFrame ??= () => 1;
globalThis.cancelAnimationFrame ??= noop;
globalThis.fetch = async url => {
  const path = decodeURIComponent(new URL(url, 'http://localhost/').pathname).replace(/^\/data\//, '');
  const file = join(DATA, path);
  if (!existsSync(file)) return { ok: false, status: 404 };
  return { ok: true, json: async () => JSON.parse(readFileSync(file, 'utf8')) };
};

const app = join(ROOT, 'site', 'assets', 'app');
const load = name => import(new URL(`file:///${join(app, name).replaceAll('\\', '/')}`).href);
const { state } = await load('state.js');
const { bookPartCount, bookPart, bookPartPath } = await load('codex-parts.js');
const { normalizeCodex, codexUpdateFilters, resolveEntryNote } = await load('data.js');
const { accessibleEntries, visibleTree, accessHiddenCount, visibleEntryCount, invalidateAccessViewMemo } = await load('codex-ui.js');
const style = await load('artist-style.js');
const { sortCategoryEntries } = await load('category-order.js');
const { FEATURED_CODEX_ID, featuredOrder, featuredDayIndex } = await load('featured.js');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const readBytes = name => readFileSync(join(DATA, name));

function setTier(name) {
  [state.allowNsfw, state.allowR18g] = TIERS[name];
  invalidateAccessViewMemo();
}

/* 与 applyFilter 的无搜索、无目录路径一致：分级可见 → 画师合并 → 按目录排。 */
function browseOrder(codex) {
  const visible = accessibleEntries();
  return style.styleActive(codex)
    ? style.sortStyleEntries(style.deduplicateStyleEntries(visible, codex), codex)
    : sortCategoryEntries(visible, codex.tree, codex.categoryOrder);
}

async function buildHead(meta, mode, savedFrom) {
  division = mode || 'style';
  const file = `${meta.id}.json`;
  const bytes = readBytes(file);
  const raw = JSON.parse(bytes);
  const source = { [file]: sha256(bytes) };
  const codex = normalizeCodex(raw, meta);
  const rawById = new Map(raw.entries.map((entry, i) => [codex.entries[i].id, entry]));
  const position = new Map(codex.entries.map((entry, i) => [entry.id, i]));
  state.codex = codex;
  state.favoritesView = false;
  state.siteSearchView = false;
  state.activePath = [];
  let styleData = null;
  if (style.supportsArtistStyles(codex)) {
    const stylesBytes = readBytes('artist_styles.json');
    source['artist_styles.json'] = sha256(stylesBytes);
    styleData = JSON.parse(stylesBytes);
    if (!await style.attachArtistStyles(codex)) throw new Error('画风数据与词典对不上，先运行 tools/build_artist_styles.py');
    if (style.artistDivision(codex) !== division) throw new Error(`分法没有切到 ${division}`);
  }
  // 同一位画师的其它例图一起带上：屏蔽、换例图、分级筛选才能和整本一样挑
  const companions = entry => {
    const artist = style.isSinglePath(entry.path) ? style.artistOf(entry) : null;
    return artist ? style.specimensOf(artist) : [entry];
  };

  const views = {};
  for (const tier of Object.keys(TIERS)) {
    setTier(tier);
    if (codex.nsfw && tier === 'safe') continue;   // 整本受限，没开分级时进不来
    views[tier] = { order: browseOrder(codex), tree: visibleTree(), hidden: accessHiddenCount(), visible: visibleEntryCount() };
  }

  let featured = null;
  if (meta.id === FEATURED_CODEX_ID) {
    const order = featuredOrder(codex.entries);
    const from = savedFrom ?? featuredDayIndex() - 1;   // 比发布地晚一天的时区也查得到
    if (order.length) {
      featured = { from, days: Array.from({ length: FEATURED_DAYS }, (_, i) => companions(
        order[(((from + i) % order.length) + order.length) % order.length]).map(entry => entry.id)) };
      // 第一项固定为当天那条本身，其余是同一画师的别的例图
      featured.days = featured.days.map((ids, i) => {
        const id = order[(((from + i) % order.length) + order.length) % order.length].id;
        return [id, ...ids.filter(other => other !== id)];
      });
    }
  }

  const compose = cards => {
    const members = {};
    const needed = new Set();
    for (const [tier, view] of Object.entries(views)) {
      members[tier] = new Set(view.order.slice(0, cards).flatMap(companions).map(entry => entry.id));
      for (const id of members[tier]) needed.add(id);
    }
    // 保持整本里的先后：同 post 的画师按出现顺序排，打乱后开头会和整本对不上
    const inOrder = ids => [...ids].sort((a, b) => position.get(a) - position.get(b));
    const ids = inOrder(needed);
    const index = new Map(ids.map((id, i) => [id, i]));
    const extra = featured ? inOrder(new Set(featured.days.flat().filter(id => !needed.has(id)))) : [];
    const rawEntry = id => {
      const entry = rawById.get(id);
      const note = resolveEntryNote(entry.note, raw.noteTemplates);
      const { note: _packed, ...rest } = { ...entry, id };
      return note ? { ...rest, note } : rest;
    };
    const { entries: _entries, noteTemplates: _templates, ...book } = raw;
    const head = {
      headSchema: 1,
      id: meta.id,
      source,
      book: { ...book, tree: codex.tree, entryCount: codex.entryCount, imagedCount: codex.imagedCount },
      entries: ids.map(rawEntry),
      tiers: Object.fromEntries(Object.entries(views).map(([tier, view]) => [tier, {
        members: inOrder(members[tier]).map(id => index.get(id)),
        hidden: view.hidden, visible: view.visible, tree: view.tree,
      }])),
      updates: Object.fromEntries(codexUpdateFilters(codex).map(filter => [filter.id, filter.count])),
    };
    if (styleData) {
      const indexes = new Set();
      for (const id of [...ids, ...extra]) {
        const artist = style.artistOf(codex.entries[position.get(id)]);
        if (artist) indexes.add(artist.index);
      }
      head.division = division;
      head.style = {
        nearShard: styleData.nearShard, nearRevision: styleData.nearRevision, idPrefix: styleData.idPrefix,
        total: styleData.artists.length,
        parents: styleData.parents.map(({ showcase: _s, ...parent }) => parent),
        groups: styleData.groups.map(({ reps: _r, famous: _f, ...group }) => group),
        artists: [...indexes].sort((a, b) => a - b).map(i => {
          const { o: _o, ...artist } = styleData.artists[i];
          return [i, artist];
        }),
        tree: codex.styleTree,
      };
    }
    if (featured) {
      head.featured = { from: featured.from, days: featured.days };
      head.featuredEntries = extra.map(rawEntry);
    }
    return head;
  };

  const longest = Math.max(...Object.values(views).map(view => view.order.length));
  let cards = Math.min(MAX_CARDS, longest);
  for (;;) {
    const text = JSON.stringify(compose(cards));
    const packed = gzipSync(text).length;
    if (packed <= GZIP_BUDGET || cards <= MIN_CARDS) return { text, packed, cards };
    cards = Math.max(MIN_CARDS, Math.floor(cards * .85));
  }
}

function plannedHeads(codexes) {
  const planned = [];
  for (const meta of codexes) {
    const file = join(DATA, `${meta.id}.json`);
    if (meta.dataUrl || !existsSync(file) || statSync(file).size < MIN_SOURCE_BYTES) continue;
    planned.push({ meta, mode: '', name: `${meta.id}.json` });
    if (style.supportsArtistStyles(meta)) planned.push({ meta, mode: 'post', name: `${meta.id}.post.json` });
  }
  return planned;
}

function* bookParts(planned) {
  for (const { meta, mode } of planned) {
    if (mode || meta.id === 'community') continue;
    const key = meta.id + '.json';
    const bytes = readBytes(key);
    const { entries, ...book } = JSON.parse(bytes);
    if (entries.length < 2000 || !Array.isArray(book.tree) || book.id !== meta.id
        || entries.some(e => typeof e.id !== 'string' || !e.id)
        || new Set(entries.map(e => e.id)).size !== entries.length) continue;
    const source = { [key]: sha256(bytes) };
    const count = bookPartCount(bytes.length);
    const buckets = Array.from({ length: count }, () => []);
    entries.forEach((entry, index) => buckets[bookPart(entry.id, count)].push([index, entry]));
    for (const [part, rows] of buckets.entries()) {
      yield {
        name: bookPartPath(meta.id, part).slice('heads/'.length),
        text: JSON.stringify({ partSchema: 1, id: meta.id, part, source, book, rows }),
      };
    }
  }
}

async function checkHeads(planned) {
  const problems = [];
  for (const { meta, mode, name } of planned) {
    const file = join(OUT, name);
    if (!existsSync(file)) { problems.push(`缺少 heads/${name}`); continue; }
    const head = JSON.parse(readFileSync(file, 'utf8'));
    const from = head?.featured?.from;
    const today = featuredDayIndex();
    if (head?.featured && (!Number.isSafeInteger(from) || from > today || today - from > FEATURED_DAYS - 15)) {
      problems.push(`heads/${name} 的今日画师排期无效或快用完`);
      continue;
    }
    // 保留有效排期的起日，在内存重建同一天的词条、分级成员、目录与样图，不信任自报摘要。
    const expected = JSON.parse((await buildHead(meta, mode, from)).text);
    if (!isDeepStrictEqual(head, expected)) problems.push(`heads/${name} 与当前数据不一致`);
  }
  const names = new Set(planned.map(item => item.name));
  for (const { name, text } of bookParts(planned)) {
    names.add(name);
    const file = join(OUT, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) problems.push(`heads/${name} 缺失或与整本不一致`);
  }
  for (const name of existsSync(OUT) ? readdirSync(OUT) : []) if (!names.has(name)) problems.push(`多余的 heads/${name}`);
  return problems;
}

const codexes = JSON.parse(readFileSync(join(DATA, 'codexes.json'), 'utf8'));
state.codexes = codexes;
const planned = plannedHeads(codexes);
if (CHECK) {
  const problems = await checkHeads(planned);
  for (const problem of problems) console.log(problem);
  if (problems.length) console.log('运行 node tools/build_codex_heads.mjs 重新生成');
  else console.log(`开头数据与当前数据一致，共 ${planned.length} 份`);
  process.exit(problems.length ? 1 : 0);
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const { meta, mode, name } of planned) {
  const { text, packed, cards } = await buildHead(meta, mode);
  writeFileSync(join(OUT, name), text);
  console.log(`heads/${name}  ${cards} 张卡  压缩后 ${(packed / 1024).toFixed(1)} KB`);
}
let parts = 0;
for (const { name, text } of bookParts(planned)) {
  writeFileSync(join(OUT, name), text);
  parts++;
}
console.log(`跨书读取分片共 ${parts} 份`);

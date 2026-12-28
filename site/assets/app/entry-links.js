/* 附属词条：所长的书里，「原版服装」「其他版本」这类词条跟在母条后面，各自是一条独立词条。
   这里只按标题和先后算出谁跟着谁，供卡片墙收成一张卡；名字、拼词和界面在 link-words.js 与 link-ui.js。
   数据不加字段，词条、编号、条数、收藏和分享链接都不变；归错了改下面的表。

   - part：从母条里抽出来的一块（原版服装 / 动作 / 杂项……），用法是「加上去」；
   - ver：另一条完整写法（原版 / 其他版本），用法是「换一版」。
   附属一律平铺在最近的一条普通词条下，不做附属的附属。 */
import { state } from './state.js';
import { isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { hasEntryImage } from './media.js';

const BOOKS = new Set(['suozhang_nai5', 'suozhang', 'suozhang_nai5_r18', 'suozhang_r18']);
const ATTACHED = /^(?:原版|其他版本|其它版本)/;
const WHOLE = /^原版(?:$|[（(【,，]|.*(?:r18|自然语言|未整理))/i;

/* 标题像附注的词条夹在母条和附属中间：它自己单独一张，后面的附属仍归前面那条 */
const NOTES = new Set(['suozhang-0212', 'suozhang-0681', 'suozhang-0709', 'suozhang-1347', 'suozhang-1699']);
/* 标题像部件，内容是整条另一种写法 */
const WHOLE_IDS = new Set(['codex_6e699406-1273', 'codex_6e699406-5003']);

const titleOf = entry => String(entry?.title || '').trim();

export function linkKind(entry) {
  const title = titleOf(entry);
  if (NOTES.has(entry.id)) return 'alone';
  if (!ATTACHED.test(title)) return '';
  if (!title.startsWith('原版') || WHOLE.test(title) || WHOLE_IDS.has(entry.id)) return 'ver';
  // 只有负面词的附属没有「加上去」或「换一版」可言，留作独立卡
  return /^原版负面/.test(title) ? 'alone' : 'part';
}

/* ---------- 归属 ---------- */

const indexes = new WeakMap();   // 词条数组 → { anchorOf, kidsOf }
const NONE = { anchorOf: new Map(), kidsOf: new Map() };

function buildIndex(entries) {
  const anchorOf = new Map(), kidsOf = new Map();
  let anchor = null;
  for (const entry of entries) {
    const kind = linkKind(entry);
    if (!kind) { anchor = entry; continue; }
    if (kind === 'alone' || !hasEntryImage(entry)) continue;
    // 开头数据只有前几十条，前后不相邻时靠目录相同兜底；没图的母条没有角可放小图
    if (!anchor || !hasEntryImage(anchor) || !samePlace(anchor, entry)) continue;
    anchorOf.set(entry, anchor);
    if (!kidsOf.has(anchor)) kidsOf.set(anchor, []);
    kidsOf.get(anchor).push(entry);
  }
  return anchorOf.size ? { anchorOf, kidsOf } : NONE;
}

function samePlace(a, b) {
  const x = a._srcPath || a.path || [], y = b._srcPath || b.path || [];
  return x === y || (x.length === y.length && x.every((name, i) => name === y[i]));
}

const editing = () => Boolean(globalThis.document?.body?.classList?.contains('edit-mode'));

function sourceEntries(entry, codex) {
  const source = state.siteSearchView ? entry._srcCodexId : codex?.id;
  // 收藏页只有收藏过的那几条，本地编辑要看到每条原样：都不收
  if (!BOOKS.has(source) || state.favoritesView || editing()) return null;
  if (!state.siteSearchView) return codex.entries;
  return codex._sourceDirectoryTrees?.find(item => item.codexId === source)?.entries || null;
}

function indexFor(entry, codex = state.codex) {
  const entries = entry && codex && sourceEntries(entry, codex);
  if (!entries) return NONE;
  let index = indexes.get(entries);
  if (!index) indexes.set(entries, index = buildIndex(entries));
  return index;
}

/** 附属的母条，不看能否显示；屏蔽母条时附属跟着走。 */
export function linkedParent(entry) {
  return indexFor(entry).anchorOf.get(entry) || null;
}

/** 屏蔽了母条，收在它那张卡里的附属一起不显示。 */
export function isCardBlocked(entry) {
  if (isContentBlocked(entry)) return true;
  const parent = linkedParent(entry);
  return Boolean(parent) && isContentBlocked(parent);
}

const shown = entry => !isEntryAccessBlocked(entry) && !isContentBlocked(entry);

/** 词条所在的一组：{ anchor, members: [母条, ...附属], parts, versions }。独立词条返回 null。 */
export function entryGroup(entry, codex = state.codex) {
  const { anchorOf, kidsOf } = indexFor(entry, codex);
  const anchor = anchorOf.get(entry) || entry;
  const kids = kidsOf.get(anchor);
  if (!kids || !shown(anchor)) return null;
  const visible = kids.filter(shown);
  if (!visible.length || (entry !== anchor && !visible.includes(entry))) return null;
  const members = [anchor, ...visible];
  return {
    anchor, members,
    parts: visible.filter(isPart),
    versions: members.filter(item => !isPart(item)),
  };
}

export const isPart = entry => linkKind(entry) === 'part';

/* ---------- 卡片墙：同组收成一张卡 ---------- */

/* 卡片以母条为准：大小、位置和重排都认它；翻到哪一面另记。搜索只命中附属时，先翻到命中的那面。 */
const walls = new WeakMap();   // 结果列表 → { codex, editing, cards, first }
let turned = new WeakMap();    // 母条 → { face 翻到的那面, base 最后看过的那一版 }
let turnedQuery = '';

function wallOf(list, codex) {
  const saved = walls.get(list);
  if (saved && saved.codex === codex && saved.editing === editing()) return saved;
  const first = new Map(), cards = [];
  for (const entry of list) {
    const { anchorOf, kidsOf } = indexFor(entry, codex);
    const group = anchorOf.has(entry) || kidsOf.has(entry) ? entryGroup(entry, codex) : null;
    if (!group) { cards.push(entry); continue; }
    if (first.has(group.anchor)) continue;
    first.set(group.anchor, entry);
    cards.push(group.anchor);
  }
  const wall = { codex, editing: editing(), cards: first.size ? cards : list, first };
  walls.set(list, wall);
  return wall;
}

/** 按词条的结果列表 → 按卡片的列表。没有附属时原样返回。 */
export function cardEntries(list, codex = state.codex) {
  return list?.length ? wallOf(list, codex).cards : list || [];
}

/* 换了搜索词，翻过的面从头算 */
export function turnOf(anchor) {
  const query = String(state.query || '');
  if (query !== turnedQuery) {
    turnedQuery = query;
    turned = new WeakMap();
  }
  return turned.get(anchor);
}

/** 这张卡现在翻到哪一面。 */
export function cardFace(anchor, group = entryGroup(anchor)) {
  if (!group) return anchor;
  const first = state.list?.length ? wallOf(state.list, state.codex).first.get(anchor) : null;
  return [turnOf(anchor)?.face, first].find(face => face && group.members.includes(face)) || anchor;
}

export function setCardFace(anchor, face) {
  const base = isPart(face) ? turnOf(anchor)?.base : face;
  turned.set(anchor, { face, base });
}

/** 词条在哪张卡上：返回 state.placements 的下标，不在墙上返回 -1。 */
export function cardIndexOf(entry) {
  if (!entry) return -1;
  const anchor = entryGroup(entry)?.anchor || entry;
  const find = item => state.placements.findIndex(p => p.entry === item
    || (p.entry.id === item.id && p.entry._srcCodexId === item._srcCodexId));
  const index = find(anchor);
  return index >= 0 || anchor === entry ? index : find(entry);
}

/** 附属单看标题认不出是谁的，前面带上母条名。 */
export function memberTitle(entry, group = entryGroup(entry)) {
  return group && entry !== group.anchor ? `${group.anchor.title} · ${titleOf(entry)}` : entry.title;
}

/** 复制提示和中转站里用的那份：附属词条带上母条名，其余原样返回。 */
export function namedEntry(entry) {
  const title = memberTitle(entry);
  return title === entry.title ? entry : { ...entry, title };
}

/* ---------- 附属的界面 ---------- */

/* 角上小图、版本行和接词只有这几本书用得到，不进首屏脚本：墙上有附属才取，取到后由调用方补画。 */
let ui = null, loading = null;

export const linkUi = () => ui;

/** 取不到时返回 null，下次用到再取。 */
export function loadLinkUi() {
  return loading ||= import('./link-ui.js').then(module => (ui = module), () => (loading = null));
}

import { state } from './state.js';
import { samePath } from './utils.js';
import { finishInSlices } from './view-work.js';
import { isCodexLocked, isEntryAccessBlocked, isSourceCodexLocked, isEntryNsfw, isNsfwPathSegment, isR18gEntry, isR18gPath } from './access.js';
import { headAccessView } from './codex-head.js';
import { sortCategoryTree } from './category-order.js';
import { artistOf, artistDivision, isSinglePath, styleTreeSkeleton, styleActive, supportsArtistStyles, treePathOf } from './artist-style.js';

const EMPTY_ACCESS_ENTRIES = Object.freeze([]);
const EMPTY_ACCESS_PATHS = Object.freeze([]);
let accessViews = new WeakMap();
let searchGroupViews = new WeakMap();

export function invalidateAccessViewMemo() {
  accessViews = new WeakMap();
  searchGroupViews = new WeakMap();
}

export function accessHiddenCount() {
  if (!state.codex) return 0;
  return accessViewSnapshot().hiddenCount;
}

export function visibleEntryCount() {
  const snapshot = accessViewSnapshot();
  return snapshot.visibleCount ?? Math.max(0, Number(state.codex?.entryCount || 0) - snapshot.hiddenCount);
}

export function visibleTree() {
  return accessViewSnapshot().tree;
}

// 只缓存分级可见的候选，个人屏蔽、条件和收藏每次仍按实时状态过滤。
// 每本书保留最近一种权限和分法；离开已释放的虚拟法典不会把词条留在内存中。
function accessContext(codex, realBook) {
  const entries = codex?.entries || EMPTY_ACCESS_ENTRIES;
  return {
    codex, entries, length: entries.length, catalog: state.codexes,
    emptyPaths: codex?.emptyCategories || EMPTY_ACCESS_PATHS,
    categoryOrder: codex?.categoryOrder || EMPTY_ACCESS_PATHS,
    locked: isCodexLocked(codex), allowNsfw: state.allowNsfw, allowR18g: state.allowR18g,
    styleStamp: realBook && supportsArtistStyles(codex) && styleActive(codex) && artistDivision(codex),
  };
}

function matchesAccessContext(previous, next) {
  return previous && Object.keys(next).every(key => previous[key] === next[key]);
}

// 换书时在旧视图之外整理目录，落地时再核对权限。编辑或撤权期间的半成品不能复用。
export async function prepareAccessView(codex, signal) {
  signal?.throwIfAborted();
  if (!(codex?.entries?.length >= 1000)) return;
  const views = accessViews;
  const realBook = codex.view !== 'site-search' && codex.view !== 'favorites';
  const context = accessContext(codex, realBook);
  if (context.locked) return;
  const cached = views.get(context.entries);
  if (matchesAccessContext(cached, context)) return cached.visible;
  const groups = codex.view === 'site-search' && codex._sourceDirectoryTrees;
  const view = groups?.length && groups.every(group => group.entries)
    && groups.reduce((n, group) => n + group.entries.length, 0) === context.length
    && new Set(groups.map(group => group.entries[0]?.path?.[0])).size === groups.length
    ? await prepareSearchGroups(context, groups, signal)
    : await finishInSlices(buildAccessView(context, cached), signal);
  signal?.throwIfAborted();
  if (views === accessViews && matchesAccessContext(context, accessContext(codex, realBook))) {
    views.set(context.entries, { ...context, ...view });
    return view.visible;
  }
}

// 各书的展示分组互不重叠时，权限过滤、目录与锁定计数可以按书复用。
// 同名分组仍走完整合并。权限切换和编辑与整本缓存一起失效。
async function prepareSearchGroups(context, groups, signal) {
  const memo = searchGroupViews;
  const { catalog, allowNsfw, allowR18g } = context;
  const parts = [];
  for (const { entries } of groups) {
    let part = memo.get(entries);
    if (!part || part.length !== entries.length || part.catalog !== catalog || part.allowNsfw !== allowNsfw || part.allowR18g !== allowR18g) {
      const view = await finishInSlices(buildAccessView({ ...context, entries }), signal);
      part = { ...view, length: entries.length, catalog, allowNsfw, allowR18g };
      memo.set(entries, part);
    }
    parts.push(part);
  }
  return {
    visible: [].concat(...parts.map(part => part.visible)),
    hiddenCount: parts.reduce((n, part) => n + part.hiddenCount, 0),
    tree: parts.flatMap(part => part.tree),
  };
}

function accessViewSnapshot() {
  const context = accessContext(state.codex, !state.favoritesView && !state.siteSearchView);
  const cached = accessViews.get(context.entries);
  if (matchesAccessContext(cached, context)) return cached;
  // 同步入口（特别是撤权）必须当帧完成，不能留下过期卡片。
  const steps = buildAccessView(context, cached);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const snapshot = { ...context, ...step.value };
  accessViews.set(context.entries, snapshot);
  return snapshot;
}

export function accessibleEntries() {
  return accessViewSnapshot().visible;
}

function* collectAccessRows({ entries, locked, styleStamp, allowNsfw }) {
  const visible = [];
  const safeFirst = [], remaining = [];
  const allArtists = new Set();
  const visibleArtists = new Set();
  let others = 0, visibleOthers = 0;
  for (let i = 0; i < entries.length; i++) {
    if (i && !(i % 512)) yield;
    const entry = entries[i];
    const artist = styleStamp && isSinglePath(entry.path) ? artistOf(entry) : null;
    if (artist) allArtists.add(artist);
    else others++;
    if (locked || isEntryAccessBlocked(entry)) {
      if (styleStamp) remaining.push(entry);
      continue;
    }
    visible.push(entry);
    if (artist) visibleArtists.add(artist);
    else visibleOthers++;
    if (styleStamp) {
      const safe = !allowNsfw || (!isEntryNsfw(entry) && !entry.path?.some(isNsfwPathSegment));
      if (safe) safeFirst.push(entry);
      else remaining.push(entry);
    }
  }
  const visibleCount = visibleArtists.size + visibleOthers;
  const counts = { visible, hiddenCount: allArtists.size + others - visibleCount };
  if (styleStamp) counts.visibleCount = visibleCount;
  return { counts, candidates: styleStamp ? safeFirst.concat(remaining) : entries, safeCount: safeFirst.length };
}

function* buildAccessView(context, previous) {
  const { codex, emptyPaths, categoryOrder, locked, allowR18g, styleStamp } = context;
  if (codex?._head) return headAccessView(codex, locked);
  // 换分法只改画师的展示路径。目录仍重算，权限、书目、编辑或来源有变化就重选全部代表。
  const reuse = styleStamp && previous?.styleRows && matchesAccessContext(previous, { ...context, styleStamp: previous.styleStamp });
  const { counts, candidates, safeCount } = reuse ? previous.styleRows : yield* collectAccessRows(context);
  if (locked) return { ...counts, tree: [] };
  const root = new Map();
  const treeNode = (map, name) => {
    if (!map.has(name)) map.set(name, { name, count: 0, nsfwCount: 0, explicitNsfw: false, children: new Map() });
    return map.get(name);
  };
  // v5 画师词典按画风重排（原型）：单画师词典下的大类、小组按数据顺序先占位，「未归类」垫底；
  // 每位画师只计一次，有常规级备用图时不因首选来源受限而锁住整个小组。
  const skeleton = styleTreeSkeleton(codex);
  if (skeleton) {
    const top = treeNode(root, skeleton.name);
    for (const parent of skeleton.children) {
      const branch = treeNode(top.children, parent.name);
      for (const group of parent.children) treeNode(branch.children, group);
    }
  }
  const counted = new Set();
  const styleRows = reuse ? previous.styleRows : styleStamp ? { counts, candidates: [] } : null;
  let lastPath;
  const lastNodes = [];
  for (let i = 0; i < candidates.length; i++) {
    if (i && !(i % 512)) yield;
    const entry = candidates[i];
    if (!reuse) {
      // 虚拟页在整书刚被上锁、来源尚未重建时也不能继续列出该书的目录。
      if (entry._srcCodexId && isSourceCodexLocked(entry)) continue;
      if (!allowR18g && i >= safeCount && isR18gEntry(entry)) continue;
      if (styleStamp) {
        const key = artistOf(entry)?.canonicalEntryId || entry.id;
        if (counted.has(key)) continue;
        counted.add(key);
        styleRows.candidates.push(entry);
      }
    }
    const entryNsfw = isEntryNsfw(entry);
    const path = styleStamp ? entry.stylePath || entry.path : skeleton ? treePathOf(entry, codex) : entry.path;
    if (!Array.isArray(path)) continue;
    if (!lastPath || !samePath(lastPath, path)) {
      lastPath = path;
      lastNodes.length = 0;
      const explicitNsfwFrom = path.findIndex(isNsfwPathSegment);
      let level = root;
      path.forEach((name, index) => {
        const cur = treeNode(level, name);
        if (explicitNsfwFrom >= 0 && index >= explicitNsfwFrom) cur.explicitNsfw = true;
        lastNodes.push(cur);
        level = cur.children;
      });
    }
    for (const cur of lastNodes) {
      cur.count += 1;
      if (entryNsfw) cur.nsfwCount += 1;
    }
  }
  // 本地编辑器登记的空分类（还没有词条）：只保证节点存在，不计数。
  // 普通法典没有这个字段，行为完全不变。
  for (const path of emptyPaths || []) {
    if (!Array.isArray(path) || !path.length || (!allowR18g && isR18gPath(path))) continue;
    let node = root;
    for (const name of path) {
      if (!node.has(name)) node.set(name, { name, count: 0, nsfwCount: 0, explicitNsfw: false, children: new Map() });
      node = node.get(name).children;
    }
  }
  const toList = map => [...map.values()].map(n => ({
    name: n.name,
    count: n.count,
    /* 混合目录保持可进入；只有纯 NSFW 分支或显式名为 NSFW 的分支才锁。 */
    locked: Boolean(n.explicitNsfw || (n.count > 0 && n.nsfwCount === n.count)),
    children: toList(n.children),
  }));
  return { ...counts, styleRows, tree: sortCategoryTree(toList(root), categoryOrder) };
}

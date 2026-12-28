import { t as uiText } from './ui-language.js';
import { state, NSFW_LOCKED_MESSAGE, R18G_LOCKED_MESSAGE } from './state.js';
import { toast } from './feedback.js';

let lockedSourceCodexMemo = null;

export function isNsfwCodex(c) {
  return Boolean(c?.nsfw);
}

export function entryRating(e) {
  const rating = e?.rating, level = e?.level;
  if (!Array.isArray(rating) && !Array.isArray(level)) {
    const current = String(rating || '').trim().toLowerCase();
    if (!level || current === 'r18g') return current;
    const legacy = String(level).trim().toLowerCase();
    return !current || isNsfwRating(legacy) ? legacy : current;
  }
  // 与分享索引一致，旧数据同时声明多个值时保留最严格的门控。
  const values = [rating, level].flat().map(value => String(value || '').trim().toLowerCase());
  return values.includes('r18g') ? 'r18g' : values.find(isNsfwRating) || values.find(Boolean) || '';
}

export function isNsfwRating(rating) {
  return ['restricted', 'r18', 'r18g', 'nsfw'].includes(String(rating || '').toLowerCase());
}

export function isNsfwPathSegment(name) {
  return String(name || '').toLowerCase() === 'nsfw';
}

export function isEntryNsfw(e) {
  return isNsfwRating(entryRating(e));
}

export function isCodexLocked(c) {
  return isNsfwCodex(c) && !state.allowNsfw;
}

function lockedSourceCodexIds() {
  const codexes = state.codexes;
  const allowNsfw = state.allowNsfw;
  if (lockedSourceCodexMemo?.codexes === codexes && lockedSourceCodexMemo.allowNsfw === allowNsfw) {
    return lockedSourceCodexMemo.ids;
  }
  const ids = new Set();
  for (const codex of codexes || []) {
    if (!isCodexLocked(codex)) continue;
    for (const value of [codex?.id, ...(codex?.aliases || [])]) {
      const id = String(value || '').trim();
      if (id) ids.add(id);
    }
  }
  lockedSourceCodexMemo = { codexes, allowNsfw, ids };
  return ids;
}

export function firstUnlockedCodex() {
  return state.codexes.find(c => !isCodexLocked(c));
}

export function showNsfwLockedHint() {
  toast(uiText(NSFW_LOCKED_MESSAGE), '!');
}

/* R18G / 重口：作者已把这类内容单独归入顶级分类「r18g/重口」，按分类名识别 */
export function isR18gName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('r18g') || s.includes('重口');
}

// 同一目录下的相邻词条路径相同。只复用上一条路径的字面分类，不缓存权限、来源锁或词条等级。
// 留一份字符串快照，编辑器即便原地改路径也不会沿用原判定。
const ordinaryPath = { nsfw: false, r18g: false };
let previousPath = [];
let previousFlags = ordinaryPath;
function pathFlags(path) {
  if (!Array.isArray(path) || !path.length) return ordinaryPath;
  let i = 0;
  if (path.length === previousPath.length) {
    while (i < path.length && path[i] === previousPath[i]) i++;
    if (i === path.length) return previousFlags;
  }
  const flags = { nsfw: path.some(isNsfwPathSegment), r18g: path.some(isR18gName) };
  if (path.every(name => typeof name === 'string')) {
    previousPath = path.slice();
    previousFlags = flags;
  }
  return flags;
}

export function isR18gEntry(e) {
  return entryRating(e) === 'r18g' || pathFlags(e?.path).r18g;
}

export function isR18gPath(path) {
  return Array.isArray(path) && path.some(isR18gName);
}

export function isR18gBlocked(e) {
  return isR18gEntry(e) && !state.allowR18g;
}

export function isSourceCodexLocked(entry) {
  const id = entry?._srcCodexId;
  return Boolean(id && !state.allowNsfw && lockedSourceCodexIds().has(String(id).trim()));
}

export function isEntryAccessBlocked(e) {
  /* 收藏墙 / 全站搜索的词条保留真实来源法典。权限收回后，虚拟法典会异步重建，
     但重建前的同步过滤也必须立即挡住整本已锁来源，不能只依赖词条 rating/path。 */
  if (isSourceCodexLocked(e)) return true;
  if (state.allowNsfw && state.allowR18g) return false;
  const flags = pathFlags(e?.path);
  const rating = entryRating(e);
  return (!state.allowR18g && (rating === 'r18g' || flags.r18g))
    || (!state.allowNsfw && (isNsfwRating(rating) || flags.nsfw));
}

export function showR18gLockedHint() {
  toast(uiText(R18G_LOCKED_MESSAGE), '!');
}

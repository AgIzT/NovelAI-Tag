import { state } from './state.js';
import { getDataSource } from '../data-source.js';
import { isNsfwPathSegment, isR18gName } from './access.js';
import { canReportWorkStats } from './site-analytics.js';
import { writePreference } from './preferences-storage.js';

const KEY = 'fadian-card-metrics';
let mode = '', generation = 0, queue, loading, waiting = 0;

// 只保存关闭偏好。动作不落盘，读不到偏好时也不发送。
function permits() {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return false; }
}

function reset() {
  generation++;
  queue?.clear();
}

export function bindCardActivity(value) {
  const toggle = document.getElementById('cardStatsToggle');
  if (!toggle || (value !== 'both' && value !== 'copy') || !canReportWorkStats()) return;
  mode = value;
  const sync = () => {
    toggle.checked = permits();
    if (!toggle.checked) reset();
  };
  sync();
  toggle.closest('.set-row').hidden = false;
  toggle.onchange = () => {
    if (!toggle.checked) reset();
    if (!writePreference(KEY, toggle.checked ? '1' : '0')) sync();
  };
  window.addEventListener('storage', event => { if (!event.key || event.key === KEY) sync(); });
  window.addEventListener('pageshow', sync);
}

const restrictedPath = path => path != null && (!Array.isArray(path) || path.some(part =>
  typeof part !== 'string' || isNsfwPathSegment(part.trim()) || isR18gName(part)));

// 先于剪贴板、收藏写锁固定归属。访问已解锁也一律跳过受限的书、目录和词条。
export function cardSource(entry) {
  try {
    if (!mode || !entry?.id || entry.communityId || !canReportWorkStats() || !permits()) return;
    const id = entry._srcCodexId || state.codex?.id;
    const book = state.codexes.find(c => c.id === id);
    if (!book || book.nsfw || book.dataUrl || restrictedPath(entry.path) || restrictedPath(entry._srcPath)) return;
    for (const value of [entry.rating, entry.level]) {
      if (value != null && (typeof value !== 'string' || !/^(safe|general|sfw)?$/i.test(value.trim()))) return;
    }
    return [getDataSource().release, id, entry.id, generation];
  } catch {}
}

export function recordCard(ref, star = false) {
  try {
    if (!ref || ref[3] !== generation || !mode || (star && mode !== 'both') || !canReportWorkStats()) return;
    if (queue) return queue.add(ref, star);
    if (waiting >= 16) return;
    // 首次成功操作后才取发送逻辑。仅保留受限长度的编号，不持有词条、按钮或剪贴板文本。
    waiting++;
    loading ||= import('./card-queue.js').then(m => queue = m.createCardQueue(() => canReportWorkStats() && permits()));
    loading.then(q => {
      waiting--;
      if (ref[3] === generation) q.add(ref, star);
    }, () => { waiting--; mode = ''; });
  } catch {}
}

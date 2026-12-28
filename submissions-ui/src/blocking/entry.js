import { t as uiText } from '@site/app/ui-language.js';
import { h, render } from 'vue';
import { getBlockingPreferences } from '@site/app/content-blocking.js';
import { isCodexLocked, isEntryAccessBlocked } from '@site/app/access.js';
import { findCodexMeta, createReferenceReader } from '@site/app/data.js';
import { canonicalizeAtlasStorageKey, createCodexLookup } from '@site/app/favorites-backup-core.js';
import { state } from '@site/app/state.js';
import BlockingControls from './BlockingControls.vue';
import BlockingList from './BlockingList.vue';
import { createManagerMotion } from './motion.js';

const PAGE_SIZE = 40;

// 只把当前允许显示的文字交给组件，标题和读屏名取同一个值。
function entryRow(item, lookup, sources, visible) {
  let identity;
  try { identity = canonicalizeAtlasStorageKey(item.key, lookup); } catch { /* 旧键仍可恢复 */ }
  const meta = identity && findCodexMeta(identity.codexId);
  const restricted = isCodexLocked(meta) || isEntryAccessBlocked({ ...item, _srcCodexId: item.codexId });
  const { book, failed } = meta && !restricted ? sources.read(meta, visible) : {};
  const current = book?.entries.find(entry => entry.id === identity.entryId);
  const locked = restricted || (current && isEntryAccessBlocked(current));
  if (!locked && !current) {
    const pending = meta && !book && !failed;
    return { key: item.key, title: pending ? uiText('正在核对卡片…') : uiText('暂时无法查看的卡片'),
      subtitle: failed ? uiText('读取失败，重新打开可重试') : uiText('仍可从清单中恢复') };
  }
  return {
    key: item.key,
    title: locked ? uiText('受限卡片') : current.title,
    subtitle: locked ? uiText('开启相应内容分级后可查看名称') : meta.title,
  };
}

export function mountBlocking(mask, showError) {
  const controls = mask.querySelector('#blockingControls');
  const words = mask.querySelector('#blockingWordsContent');
  const views = {
    words: mask.querySelector('#blockingWordsPanel'),
    entries: mask.querySelector('#blockingEntriesPanel'),
  };
  const transitions = createManagerMotion(mask, views);
  let tab = 'words';
  let shown = PAGE_SIZE;
  let entryRows = null;
  let prefs;
  const sources = createReferenceReader(() => {
    if (mask.classList.contains('show') && tab === 'entries') refresh({ motion: false });
  });
  function buildRows() {
    const lookup = createCodexLookup(state.codexes || []);
    const visible = tab === 'entries' && mask.classList.contains('show');
    return prefs.entries.slice(0, shown).map(item => entryRow(item, lookup, sources, visible));
  }

  function select(next) {
    if (next !== tab) {
      if (next === 'entries') entryRows = null;
      paint(next);
    }
    mask.querySelector(next === 'words' ? '#blockingWordsTab' : '#blockingEntriesTab').focus({ preventScroll: true });
  }

  function more() {
    shown += PAGE_SIZE;
    entryRows = null;
    paint(tab);
  }

  function paint(next, motion = true) {
    transitions.change(tab, next, motion, () => update(next));
  }

  function update(next) {
    tab = next;
    render(h(BlockingControls, {
      enabled: prefs.enabled, words: prefs.words.length, entries: prefs.entries.length,
      tab, onSelect: select, showError,
    }), controls);
    for (const [key, view] of Object.entries(views)) {
      view.hidden = view.inert = key !== tab;
      view.setAttribute('aria-hidden', String(key !== tab));
    }
    render(h(BlockingList, { words: true, rows: prefs.words, showError }), words);
    if (tab === 'entries' || entryRows) {
      entryRows ??= buildRows();
      render(h(BlockingList, {
        rows: entryRows,
        more: prefs.entries.length > shown, onMore: more, showError,
      }), views.entries);
    }
  }

  function refresh({ motion = true, retry = false } = {}) {
    if (retry) sources.retry();
    prefs = getBlockingPreferences();
    // 已访问的后台页也要立即脱敏。尚未查看的页签不建行。
    if (entryRows) entryRows = buildRows();
    paint(tab, motion);
  }

  refresh({ motion: false });
  return { refresh, settle: transitions.settle };
}

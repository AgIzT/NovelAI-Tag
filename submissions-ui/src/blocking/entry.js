import { h, render } from 'vue';
import { getBlockingPreferences } from '@site/app/content-blocking.js';
import { isCodexLocked, isEntryAccessBlocked } from '@site/app/access.js';
import { findCodexMeta } from '@site/app/data.js';
import BlockingControls from './BlockingControls.vue';
import BlockingList from './BlockingList.vue';
import { createManagerMotion } from './motion.js';

const PAGE_SIZE = 40;

// 只把当前允许显示的文字交给组件，标题和读屏名取同一个值。
function entryRow(item) {
  const locked = isCodexLocked(findCodexMeta(item.codexId))
    || isEntryAccessBlocked({ ...item, _srcCodexId: item.codexId });
  return {
    key: item.key,
    title: locked ? '受限卡片' : item.title,
    subtitle: locked ? '开启相应内容分级后可查看名称' : item.codexTitle,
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

  function select(next) {
    if (next !== tab) paint(next);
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
      entryRows ??= prefs.entries.slice(0, shown).map(entryRow);
      render(h(BlockingList, {
        rows: entryRows,
        more: prefs.entries.length > shown, onMore: more, showError,
      }), views.entries);
    }
  }

  function refresh({ motion = true } = {}) {
    prefs = getBlockingPreferences();
    // 已访问的后台页也要立即脱敏。尚未查看的页签不建行。
    if (entryRows) entryRows = prefs.entries.slice(0, shown).map(entryRow);
    paint(tab, motion);
  }

  refresh({ motion: false });
  return { refresh, settle: transitions.settle };
}

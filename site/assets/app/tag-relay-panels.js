// 只在中转站面板内使用的成品记录、备份和来源注解共用一次加载。
import { t as uiText, uiMsg } from './ui-language.js';
import { requestRelayAction } from './tag-relay-action.js';
import { clearCopyHistory, planFolds, restoreHistoryAsPlan, reviewStoredList } from './tag-relay-v4.js';
import { commitRelay, relayState } from './tag-relay-store.js';
export { setupRelayBackup } from './tag-relay-backup.js';
import { isContentBlocked } from './content-blocking.js';
import { isEntryAccessBlocked } from './access.js';
import { communitySource } from './community-codex.js';
import { lookupTagZh, tagZhKey } from './tag-zh-core.js';
import { isTagZhComplete, peekTagZh } from './tag-zh.js';
import { snapshotLocked } from './tag-relay-snapshot.js';
import { tokenizePrompt, serializeSelection } from './prompt-fragments.js';
import { communityField, communityPromptText } from './community-zh.js';
import { scrub, tokens } from './tag-relay-text.js';

export async function clearHistory() {
  const history = relayState().history;
  if (!history.length) return;
  const review = reviewStoredList(relayState(), 'history');
  if (await requestRelayAction({ title: uiText('清空成品记录？'), message: uiMsg('将清空 {0} 条记录。', history.length), confirmLabel: uiText('清空'), danger: true })) {
    await commitRelay(next => clearCopyHistory(next), { changed: 'history', review });
  }
}

function historyLocked(record) { return !record.snapshotComplete || planFolds(record.plan).some(snapshotLocked); }
function historyText(record) {
  return record.channel === 'positive' ? record.positive : record.channel === 'negative' ? record.negative
    : [record.positive, record.negative && `Negative:\n${record.negative}`].filter(Boolean).join('\n\n');
}

export function historyModel(history, { copyText, flushCompose, refreshComposeAccess, restored }) {
  async function copyHistory(id, trigger) {
    const record = relayState().history.find(item => item.id === id);
    if (!record || historyLocked(record)) { refreshComposeAccess(); return; }
    await copyText(historyText(record), uiText('已复制成品记录'), trigger, { convert: false, promptCopy: true, sampleCount: false,
      accessGuard: () => !historyLocked(record), onAccessBlocked: () => refreshComposeAccess() });
  }
  async function restoreHistory(id) {
    const record = relayState().history.find(item => item.id === id);
    if (!record || historyLocked(record) || !await flushCompose()) return;
    const result = await commitRelay(next => restoreHistoryAsPlan(next, id, { isLocked: snapshotLocked }), { changed: 'plan' });
    if (result.ok && result.result) restored();
  }

  // 只向视图暴露允许查看的摘要。操作时按 id 读取最新记录并再次核验。
  const records = history.map(record => {
    if (!historyLocked(record)) return { id: record.id, locked: false, label: record.label, text: historyText(record) };
    return { id: record.id, locked: true, label: record.snapshotComplete ? uiText('内容已锁定') : uiText('记录缺少完整快照'),
      text: record.snapshotComplete ? uiText('当前权限下不可查看、复制或恢复') : uiText('无法核验原内容，不能查看、复制或恢复') };
  });
  return { records, copy: copyHistory, restore: restoreHistory };
}

// 来源折叠块或选段与灯箱共用同一份公开范围。改稿、清空、不可见或用户编辑后不猜测旧位置。
export function sourceMeanings(fold, channel, entry, meaning = (_, hit) => hit?.zh) {
  if (fold?.codexId !== 'community' || !entry?.zh?.length || entry.communityId !== fold.entryId) return [];
  const index = fold.origin?.image ?? entry.coverIndex ?? 0;
  const slot = fold.channel?.startsWith('character-') ? fold.channel+'-'+fold.characterIndex : channel;
  const slots = [slot];
  if (slot === 'positive' && (!fold.channel || fold.scope === 'merged-positive')) {
    const characters = entry.images?.[index]?.characterPrompts ?? entry.communityPromptDefaults?.characterPrompts ?? entry.characterPrompts;
    characters?.forEach((_,i) => slots.push('character-positive-'+i));
  }
  const mapped = [];
  for (const key of slots) {
    const text = communityPromptText(entry,index,key);
    const field = communityField(entry,index,key,text);
    if (fold.scope === 'selection') {
      if (!field || !fold.origin?.starts?.length) return [];
      const starts = new Set(fold.origin.starts);
      const pieces = tokenizePrompt(text,field);
      const chosen = pieces.filter(p => starts.has(p.start));
      if (chosen.length !== starts.size) return [];
      const exact = serializeSelection(text,chosen.map(p => p.id),pieces);
      if (scrub(exact).trim() !== fold.body.trim()) return [];
      if (chosen.length !== pieces.length) {
        // 选词可能复制了分配过权重的独立项，用原编号找回各处含义。
        const all = tokens(fold.body);
        let pos = 0, i = 0;
        const notes = all.map(() => []);
        for (const p of chosen) {
          const start = fold.body.indexOf(scrub(p.raw), pos);
          if (start < 0) return [];
          pos = start + scrub(p.raw).length;
          while (all[i]?.end <= start) i++;
          if (!all[i] || start < all[i].start) return [];
          if (p.hit) notes[i].push(meaning(p.label,p.hit));
          for (const r of p.group || []) notes[i].push(meaning(p.raw.slice(r.start,r.end),r.hit));
        }
        return notes.map(items => items.length ? items.filter(Boolean).join(' · ') : null);
      }
    }
    const ranges = field?.ranges || [];
    let next = 0;
    for (const token of tokens(text)) {
      const hits = [];
      while (next < ranges.length && ranges[next].start < token.end) {
        const {start,end,hit} = ranges[next++];
        if (start >= token.start) hits.push(meaning(text.slice(start,end),hit));
      }
      mapped.push({ raw:scrub(token.core), note:hits.length ? hits.filter(Boolean).join(' · ') : null });
    }
  }
  const body = tokens(fold.body);
  if (body.length !== mapped.length || body.some((t,i) => t.core !== mapped[i].raw)) return [];
  return mapped.map(t => t.note);
}

export function sourceMeaning(source, index, channel) {
  const rows = communitySource.peek()?.entries;
  if (rows && !snapshotLocked(source)) {
    let byId = sourcesByList.get(rows);
    if (!byId) {
      byId = new Map(rows.map(entry => [entry.communityId, entry]));
      sourcesByList.set(rows, byId);
    }
    const entry = byId.get(source.entryId);
    if (entry?.zh && !isEntryAccessBlocked(entry) && !isContentBlocked(entry)) {
      let cached = sourceNotes.get(source);
      if (cached?.rows !== entry.zh || cached.channel !== channel || cached.complete !== isTagZhComplete('community')) {
        const resolve = (text, hit) => lookupTagZh(peekTagZh('community'), tagZhKey(text), hit)?.zh;
        cached = { rows: entry.zh, channel, complete:isTagZhComplete('community'), notes:sourceMeanings(source, channel, entry, resolve) };
        sourceNotes.set(source, cached);
      }
      const note = cached.notes[index ?? 0];
      if (note != null) return note;
    }
  }
}
const sourcesByList = new WeakMap(), sourceNotes = new WeakMap();

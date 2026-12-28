import { t as uiText } from '../../site/assets/app/ui-language.js';
// 返图只保存投稿者选中的作品 ID。候选、同串和反馈状态都不写入稿件。
export function newReturnChoice(ids = []) {
  return { ids: [...new Set(ids)], quiet: ids.length > 0, shown: false, suggested: [], outcome: '', matches: new Map() };
}

// 已关联的几篇作品可能已并成同一套图。界面只显示一项，删除时按原始 ID 一起移除。
export function linkedSources(ids, candidates) {
  const linked = new Map();
  for (const id of ids) {
    const row = candidates.find(x => x.id === id || x.linkedIds?.includes(id)) || { id, title: uiText('当前不可见') };
    linked.set(row.id, row);
  }
  return [...linked.values()];
}

export function sourceSelected(ids, row) {
  return ids.includes(row.id) || row.linkedIds?.some(id => ids.includes(id)) || false;
}

export function toggleSource(ids, row) {
  return sourceSelected(ids, row) ? ids.filter(id => id !== row.id && !row.linkedIds?.includes(id))
    : [...ids, ...(row.linkedIds || [row.id])];
}

export function markReturnChoice(choice, ids, candidates, answeredNo = false) {
  const selected = new Set(ids);
  choice.ids = [...selected];
  choice.quiet = true;
  const hits = candidates.filter(item => item.hit && selected.has(item.id));
  for (const item of hits) {
    if (item.imageKey) choice.matches.set(item.id, item.imageKey);
  }
  if (!choice.shown) return;
  if (answeredNo) choice.outcome = 'no';
  else if (choice.suggested.some(id => selected.has(id))) choice.outcome = 'yes';
  else if (choice.outcome === 'yes') choice.outcome = 'removed';
}

// 套图上选的来源只给明确对应的那张（手选无匹配或直接带入时给首张）。
// 切回合稿再拆开时，逐张明确选过的关联留在原行，取消的来源不复活。
export function splitReturns(p) {
  const choice = p.returnChoice;
  const assigned = new Set();
  for (const file of p.files) {
    const row = file.returnChoice ||= newReturnChoice();
    const ids = row.ids.filter(id => choice.ids.includes(id));
    if (ids.length !== row.ids.length) markReturnChoice(row, ids, []);
    for (const id of ids) assigned.add(id);
  }
  for (const id of choice.ids) {
    if (assigned.has(id)) continue;
    const file = p.files.find(item => item.requestKey === choice.matches.get(id)) || p.files[0];
    const row = file.returnChoice;
    markReturnChoice(row, [...row.ids, id], []);
  }
  if (choice.shown) {
    const owner = p.files.find(file => file.returnChoice.ids.some(id => choice.suggested.includes(id))) || p.files[0];
    if (!owner.returnChoice.shown) {
      Object.assign(owner.returnChoice, { shown: true, outcome: choice.outcome, suggested: choice.suggested.slice() });
    }
  }
  if (choice.quiet && !choice.ids.length) for (const file of p.files) file.returnChoice.quiet = true;
}

export function combineReturns(files) {
  if (files.length === 1) return files[0].returnChoice || newReturnChoice();
  const rows = files.map(file => file.returnChoice).filter(Boolean);
  const choice = newReturnChoice(rows.flatMap(row => row.ids));
  choice.quiet ||= rows.some(row => row.quiet);
  choice.shown = rows.some(row => row.shown);
  choice.suggested = [...new Set(rows.flatMap(row => row.suggested))];
  choice.outcome = ['yes', 'removed', 'no'].find(result => rows.some(row => row.outcome === result)) || '';
  return choice;
}

// 一篇套图最多问一次，取每个来源在各图中的最高匹配，保留对应图片的稳定键。
export function combineCandidates(lists) {
  if (lists.length <= 1) return lists[0] || [];
  const found = new Map();
  for (const rows of lists) for (const row of rows) {
    const old = found.get(row.id);
    if (!old || Number(row.hit) > Number(old.hit) || (row.hit === old.hit && row.score > old.score)) {
      found.set(row.id, row);
    }
  }
  return [...found.values()].sort((a, b) => Number(b.hit) - Number(a.hit) ||
    Number(b.full) - Number(a.full) || b.score - a.score);
}

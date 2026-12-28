import { t as uiText } from './ui-language.js';
/* 单张快捷菜单与未分类逐张整理。只缓存键和本轮新增的归属，图片、标题始终回到可见词条取。 */
import { thumbUrl, imageItemUrl } from './media.js';
import { entryPromptText } from './copy.js';
import { commitLibrary, undoFailureMessage } from './favorites-library-store.js';
import { setFolderMembership, FavoritesLibraryError } from './favorites-library-core.js';
import { toast } from './feedback.js';

export const FOLDER_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M2.5 7V5.5a2 2 0 0 1 2-2h5L12 6h7.5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/><path d="M12 10v6m-3-3h6"/></svg>';

// 按最近一次加入时间排，同时间和还没用过的夹子保留夹栏顺序。
export function quickFolders(index, ordered) {
  const recent = new Map();
  for (const { folderId, itemKey, addedAt } of index.doc.memberships) {
    if (index.visible.has(itemKey) && addedAt > (recent.get(folderId) || '')) recent.set(folderId, addedAt);
  }
  return ordered.slice().sort((a, b) => (recent.get(b.id) || '').localeCompare(recent.get(a.id) || ''));
}

export async function addQuickMembership(key, folderId, validate) {
  return commitLibrary(doc => {
    validate(doc);
    if (!setFolderMembership(doc, [key], folderId, true)) return null;
    return doc.memberships.at(-1);
  }, { changed: 'memberships' });
}

function matches(row, saved) {
  return row.itemKey === saved.itemKey && row.folderId === saved.folderId && row.addedAt === saved.addedAt;
}

// 撤销不能移除其它标签页后来重加的同名关系，也不能覆盖别的收藏夹。
export async function undoQuickMemberships(added, refresh) {
  // 一次拖入可能包含整批卡片。按收藏夹和条目建索引，避免逐条扫描整批新增记录。
  const targets = new Map();
  for (const row of added) {
    if (!targets.has(row.folderId)) targets.set(row.folderId, new Map());
    targets.get(row.folderId).set(row.itemKey, row);
  }
  const result = await commitLibrary(doc => {
    const keep = doc.memberships.filter(row => {
      const saved = targets.get(row.folderId)?.get(row.itemKey);
      return !saved || !matches(row, saved);
    });
    if (doc.memberships.length - keep.length !== added.length) {
      throw new FavoritesLibraryError('UNDO_CONFLICT', uiText('收藏夹归属已变化，无法撤销这一步'));
    }
    doc.memberships = keep;
  }, { changed: 'memberships', silent: true });
  if (!result.ok) { toast(undoFailureMessage(result), '!'); return false; }
  refresh();
  return true;
}

function previewUrl(entry) {
  if (entry.image) return thumbUrl(entry);
  const item = entry.images?.[entry.coverIndex || 0];
  return item?.path ? imageItemUrl('image', entry, item) : '';
}

// 只向面板提供当前可见的一张及下一张预加载地址。队列、写锁与撤销凭据始终留在原生层。
export function createQuickReview({ index, folders, refresh, more, close, draw }) {
  let run = null;
  function render() {
    if (!run) return;
    const { visible, assigned } = index();
    // 写入订阅先于 Promise 返回。等本次写入或多选面板结束后再推进，避免跳过下一张。
    if (!run.busy && !run.edit) {
      run.queue = run.queue.filter(key => visible.has(key) && !assigned.has(key));
    }
    const [key, next] = run.queue;
    const entry = visible.get(key);
    const nextEntry = visible.get(next);
    const ordered = folders();
    run.ids = ordered.map(folder => folder.id);
    draw({
      item: entry ? {
        key, image: previewUrl(entry), title: entry.title || uiText('未命名收藏'),
        source: entry._srcCodexTitle || '', prompt: () => entryPromptText(entry),
      } : null,
      nextImage: nextEntry ? previewUrl(nextEntry) : '',
      folders: ordered, remaining: run.queue.length, total: run.total,
      steps: run.steps.length, skipped: run.steps.filter(step => !step.added.length).length,
      status: run.status, busy: Boolean(run.busy),
      assign, skip, again, undo: stepBack, more: openMore,
      close: () => { if (!run?.busy) close(); },
    });
  }

  function advance(added = []) {
    const name = added.length === 1 && index().doc.folders.find(folder => folder.id === added[0].folderId)?.name;
    run.status = !added.length ? uiText('已跳过') : name ? uiText('已加入「') + name + '」' : (uiText('已加入') + ' ') + added.length + (' ' + uiText('个夹'));
    run.steps.push({ key: run.queue.shift(), added });
    render();
  }
  async function assign(id) {
    const session = run;
    const key = session?.queue[0];
    if (!key || session.busy || session.edit || !id) return;
    session.busy = true;
    render();
    const result = await addQuickMembership(key, id, doc => {
      if (run !== session || !index().visible.has(key) || doc.memberships.some(row => row.itemKey === key)) {
        throw new FavoritesLibraryError('ITEM_MISSING', uiText('收藏已变化，请重新选择'));
      }
    });
    if (result.ok) refresh();
    session.busy = false;
    if (run !== session) return;
    if (result.ok && result.result) advance([result.result]);
    else render();
  }
  async function stepBack() {
    const session = run, step = session?.steps.at(-1);
    if (!step || session.busy || session.edit) return;
    session.busy = true;
    render();
    const restored = !step.added.length || await undoQuickMemberships(step.added, refresh);
    session.busy = false;
    if (run !== session) return;
    if (!restored) { render(); return; }
    session.steps.pop();
    session.queue.unshift(step.key);
    session.status = uiText('已撤销');
    render();
  }
  function skip() {
    if (run?.queue.length && !run.busy && !run.edit) advance();
  }
  function again() {
    if (!run || run.busy || run.edit) return;
    run.queue = run.steps.filter(step => !step.added.length).map(step => step.key);
    run.steps = run.steps.filter(step => step.added.length);
    run.status = '';
    render();
  }
  function openMore(trigger) {
    const key = run?.queue[0];
    if (!key || run.busy || run.edit) return;
    run.edit = { key, added: new Map() };
    more([key], trigger);
  }
  return {
    get busy() { return Boolean(run?.busy); },
    start(keys) {
      run = { queue: keys, steps: [], total: keys.length, ids: [], status: '' };
    },
    render,
    record(key, folderId) {
      const edit = run?.edit;
      if (edit?.key !== key) return;
      const row = index().doc.memberships.find(m => m.itemKey === key && m.folderId === folderId);
      if (row) edit.added.set(folderId, row);
    },
    finishMore() {
      if (!run?.edit) return;
      const { added } = run.edit;
      run.edit = null;
      const kept = index().doc.memberships.filter(row => added.has(row.folderId) && matches(row, added.get(row.folderId)));
      if (kept.length) advance(kept);
      else render();
    },
    stop() {
      run = null;
      draw(null);
    },
    keydown(event) {
      if (!run || event.altKey || event.isComposing || event.defaultPrevented) return;
      const command = event.ctrlKey || event.metaKey;
      let action;
      if (command && event.key.toLowerCase() === 'z' && !event.shiftKey) action = stepBack;
      if (!command && event.key === ' ') action = skip;
      if (!command && /^[0-9]$/.test(event.key)) action = () => assign(run.ids[event.key === '0' ? 9 : Number(event.key) - 1]);
      if (action) {
        event.preventDefault();
        if (!event.repeat) action();
      }
    },
  };
}

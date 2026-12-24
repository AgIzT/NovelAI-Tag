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
      throw new FavoritesLibraryError('UNDO_CONFLICT', '收藏夹归属已变化，无法撤销这一步');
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

export function createQuickReview(root, { index, folders, refresh, more, close, motion }) {
  root.innerHTML =
    '<header class="fq-head"><h2 class="settings-title" id="favoritesQuickTitle">快速整理</h2>' +
    '<span class="fq-remaining"></span><span class="fq-status" role="status"></span><button class="bar-btn fq-close" type="button">退出</button></header>' +
    '<div class="fq-progress"><i></i></div>' +
    '<div class="fq-stage"><div class="fq-preview"></div>' +
      '<div class="fq-finished" hidden><strong>本轮整理完成</strong><span></span>' +
      '<button type="button" class="panel-action fq-again">继续整理跳过的收藏</button></div></div>' +
    '<div class="fq-caption" aria-live="polite"><strong></strong><span></span></div>' +
    '<section class="fq-destinations" aria-label="选择收藏夹，加入后自动切换下一张">' +
      '<div class="fq-folders-head"><strong>我的收藏夹</strong><span></span></div>' +
      '<div class="fq-folders"></div></section>' +
    '<footer class="fq-foot"><button type="button" class="bar-btn fq-undo">撤销</button>' +
    '<button type="button" class="bar-btn fq-skip">跳过 <kbd>空格</kbd></button>' +
    '<button type="button" class="bar-btn fq-more">多选 / 新建</button></footer>';
  const find = selector => root.querySelector(selector);
  const preview = find('.fq-preview'), choices = find('.fq-folders');
  const status = find('.fq-status');
  const undo = find('.fq-undo'), skip = find('.fq-skip'), extra = find('.fq-more');
  const again = find('.fq-again'), done = find('.fq-finished');
  const preload = new Image();
  preload.fetchPriority = 'low';
  let run = null;

  function setPreview(entry, next) {
    const url = entry && previewUrl(entry);
    const nextUrl = next && previewUrl(next);
    if (!nextUrl) preload.removeAttribute('src');
    else if (preload.getAttribute('src') !== nextUrl) preload.src = nextUrl;
    if (run.entry === entry && run.url === url) return;
    const title = entry?.title || (entry ? '未命名收藏' : '');
    find('.fq-caption strong').textContent = title;
    find('.fq-caption span').textContent = entry?._srcCodexTitle || '';
    run.entry = entry;
    run.url = url;
    preview.replaceChildren();
    if (!entry) return;
    const fallback = () => {
      const p = document.createElement('p');
      p.textContent = entryPromptText(entry) || title;
      preview.replaceChildren(p);
    };
    if (url) {
      const image = new Image();
      image.alt = title;
      image.onerror = () => { if (image.parentNode === preview) fallback(); };
      image.src = url;
      preview.append(image);
    } else fallback();
    motion(preview, [{ opacity: .35, translate: '8px 0' }, { opacity: 1, translate: '0 0' }], { duration: 160 });
  }

  function renderChoices(ordered) {
    // 夹栏顺序就是键位顺序。保存后不重建按钮，连续归类时焦点和滚动位置都留在原处。
    const signature = JSON.stringify(ordered.map(folder => [folder.id, folder.name]));
    if (signature === run.signature) return;
    const scroll = run.signature ? choices.scrollTop : 0;
    const focus = document.activeElement?.dataset.quickFolder;
    run.signature = signature;
    run.ids = ordered.map(folder => folder.id);
    root.classList.toggle('fq-split', ordered.length > 5);
    root.classList.toggle('fq-dense', ordered.length > 10);
    find('.fq-folders-head span').textContent = ordered.length + ' 个';
    choices.replaceChildren();
    ordered.forEach(({ id, name }, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fq-folder ui-press';
      btn.dataset.quickFolder = id;
      const digit = i < 10 ? String((i + 1) % 10) : '';
      if (digit) btn.setAttribute('aria-keyshortcuts', digit);
      btn.innerHTML = FOLDER_ICON + '<span></span>' + (digit ? '<kbd>' + digit + '</kbd>' : '');
      btn.querySelector('span').textContent = btn.title = name;
      btn.addEventListener('click', () => assign(id));
      choices.append(btn);
      if (focus === id) btn.focus({ preventScroll: true });
    });
    choices.scrollTop = scroll;
    extra.textContent = ordered.length ? '多选 / 新建' : '新建收藏夹';
  }

  function render() {
    if (!run) return;
    const { visible, assigned } = index();
    // 写入订阅先于 Promise 返回。等本次写入或多选面板结束后再推进，避免跳过下一张。
    const pending = run.busy || run.edit;
    if (!pending) {
      run.queue = run.queue.filter(key => visible.has(key) && !assigned.has(key));
    }
    const [key, next] = run.queue;
    setPreview(visible.get(key), visible.get(next));
    if (pending) return;
    const left = run.queue.length;
    const skipped = run.steps.filter(step => !step.added.length).length;
    find('.fq-remaining').textContent = '剩余 ' + left + ' 项';
    find('.fq-progress i').style.transform = 'scaleX(' + (1 - left / run.total) + ')';
    done.hidden = Boolean(left);
    choices.parentElement.hidden = skip.hidden = extra.hidden = !left;
    undo.disabled = !run.steps.length;
    if (left) {
      renderChoices(folders());
    } else {
      done.querySelector('span').textContent = '已归类 ' + (run.steps.length - skipped) + ' 项 · 跳过 ' + skipped + ' 项';
      again.hidden = !skipped;
    }
  }

  function advance(added = []) {
    const name = added.length === 1 && index().doc.folders.find(folder => folder.id === added[0].folderId)?.name;
    status.textContent = !added.length ? '已跳过' : name ? '已加入「' + name + '」' : '已加入 ' + added.length + ' 个夹';
    run.steps.push({ key: run.queue.shift(), added });
    render();
  }
  async function assign(id) {
    const session = run;
    const key = session?.queue[0];
    if (!key || session.busy || session.edit || !id) return;
    session.busy = true;
    choices.setAttribute('aria-busy', 'true');
    const result = await addQuickMembership(key, id, doc => {
      if (run !== session || !index().visible.has(key) || doc.memberships.some(row => row.itemKey === key)) {
        throw new FavoritesLibraryError('ITEM_MISSING', '收藏已变化，请重新选择');
      }
    });
    if (result.ok) refresh();
    session.busy = false;
    choices.removeAttribute('aria-busy');
    if (run !== session) return;
    if (result.ok && result.result) advance([result.result]);
    else render();
  }
  async function stepBack() {
    const session = run, step = session?.steps.at(-1);
    if (!step || session.busy || session.edit) return;
    session.busy = true;
    const restored = !step.added.length || await undoQuickMemberships(step.added, refresh);
    session.busy = false;
    if (run !== session || !restored) return;
    session.steps.pop();
    session.queue.unshift(step.key);
    status.textContent = '已撤销';
    render();
  }
  skip.onclick = () => { if (run?.queue.length && !run.busy && !run.edit) advance(); };
  undo.onclick = stepBack;
  again.onclick = () => {
    if (!run || run.busy) return;
    run.queue = run.steps.filter(step => !step.added.length).map(step => step.key);
    run.steps = run.steps.filter(step => step.added.length);
    status.textContent = '';
    render();
  };
  find('.fq-close').onclick = () => { if (!run?.busy) close(); };
  extra.onclick = () => {
    const key = run?.queue[0];
    if (!key || run.busy || run.edit) return;
    run.edit = { key, added: new Map() };
    more([key], extra);
  };
  return {
    get busy() { return Boolean(run?.busy); },
    start(keys) {
      run = { queue: keys, steps: [], total: keys.length, ids: [] };
      render();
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
      status.textContent = '';
      preload.removeAttribute('src');
      preview.replaceChildren();
      find('.fq-caption strong').textContent = find('.fq-caption span').textContent = '';
      choices.replaceChildren();
    },
    keydown(event) {
      if (!run || event.altKey || event.isComposing || event.defaultPrevented) return;
      const command = event.ctrlKey || event.metaKey;
      let action;
      if (command && event.key.toLowerCase() === 'z' && !event.shiftKey) action = stepBack;
      if (!command && event.key === ' ') action = skip.onclick;
      if (!command && /^[0-9]$/.test(event.key)) action = () => assign(run.ids[event.key === '0' ? 9 : Number(event.key) - 1]);
      if (action) {
        event.preventDefault();
        if (!event.repeat) action();
      }
    },
  };
}

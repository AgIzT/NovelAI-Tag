import { t as uiText, uiMsg } from './ui-language.js';
import { fetchDataJson } from '../data-source.js';
import { state } from './state.js';
import { $ } from './utils.js';
import { createReferenceReader, findCodexMeta } from './data.js';
import { getBlockedWords, getBlockingStatus, isContentBlocked, subscribeContentBlocking } from './content-blocking.js';
import { isCodexLocked, isEntryAccessBlocked } from './access.js';
import { assetUrl } from './media.js';
import { openRecentEntry } from './history.js';
import { copyText } from './copy.js';
import { clearCopyButton } from './copy-fx.js';
import { STYLE_CODEX_ID, landingPathOf, styleBookEntry } from './artist-style.js';
import {
  ARTIST_VERSION_LABELS,
  formatArtistWeight,
  normalizeArtistIndex,
  promptArtists,
  resolveArtistTiles,
} from './artist-core.js';

/* ---------------- 画师串拆解（灯箱「画师」一栏） ----------------
   把正向提示词里的 artist:xxx 逐个对到画师词典的单画师样张，排成缩略图。
   点缩略图在大图位置换成样张，再点或点「回到原图」换回；可就地复制该画师 tag，「打开词条」跳到那条画师词条。
   索引 artist_index.json 第一次遇到带画师的词条才下载；旧数据版本没有这个文件时整栏不显示。 */

const INDEX_PATH = 'artist_index.json';
const COLLAPSED_LIMIT = 20;
const DEFAULT_VERSION = 'n5';

let artistIndex;          // undefined = 还没加载完；null = 当前数据版本没有索引
let indexLoad = null;
let renderSeq = 0;
let chosenVersion = '';   // 本次灯箱里手动切过的版本；关灯箱清空
let expanded = false;
let current = null;       // { entry, codexId, artists }
let currentTiles = [];    // 画师一栏解析出的全部样张（含折起的），预览前后翻用
let peekKey = '';
let peekList = [];        // 正在预览的那一串；电脑与手机的 ‹ ›、键盘 ←/→ 与横滑都在里面翻
let peekIndex = -1;
let peekSteppedAt = 0;    // 横滑翻过去后，鼠标拖动松手那一下的 click 不算「换回原图」
const peekListeners = new Set();

export function currentPeekState() {
  if (!peekKey || peekIndex < 0 || !peekList[peekIndex]) return null;
  return { item: peekList[peekIndex], index: peekIndex, total: peekList.length };
}

export function onSamplePeekChange(listener) {
  if (typeof listener !== 'function') return () => {};
  peekListeners.add(listener);
  return () => peekListeners.delete(listener);
}

function notifyPeekChange() {
  const snapshot = currentPeekState();
  for (const listener of peekListeners) listener(snapshot);
}

function loadArtistIndex() {
  if (artistIndex !== undefined) return Promise.resolve(artistIndex);
  indexLoad ??= fetchDataJson(INDEX_PATH)
    .then(normalizeArtistIndex)
    .catch(error => {
      console.warn('画师样张索引不可用，灯箱不显示画师一栏。', error);
      return null;
    })
    .then(index => {
      artistIndex = index;
      return index;
    });
  return indexLoad;
}

function sampleUrl(sample) {
  const book = artistIndex?.books[sample.version];
  const meta = findCodexMeta(book);
  if (!meta) return '';
  return assetUrl('image', { image: sample.image, assetCodexId: sample.assetCodexId, assetRev: sample.assetRev }, meta);
}

function currentVersion() {
  if (chosenVersion) return chosenVersion;
  return artistIndex?.codexModel.get(current?.codexId) || DEFAULT_VERSION;
}

function skipEntryFor(entry, codexId) {
  const isBook = Object.values(artistIndex?.books || {}).includes(codexId);
  return isBook ? { codexId, entryId: entry.id } : null;
}

export function renderArtistStrip(entry, positive, codexId) {
  const block = $('#artistStripBlock');
  if (!block) return;
  const seq = ++renderSeq;
  closeArtistPeek();
  const artists = promptArtists(positive);
  current = { entry, codexId, artists };
  if (!artists.length || artistIndex === null) {
    block.hidden = true;
    return;
  }
  if (artistIndex === undefined) {
    block.hidden = true;
    loadArtistIndex().then(() => {
      if (seq === renderSeq) paintArtistStrip();
    });
    return;
  }
  paintArtistStrip();
}

function paintArtistStrip() {
  const block = $('#artistStripBlock');
  const grid = $('#artistStrip');
  const missingLine = $('#artistStripMissing');
  if (!block || !grid || !current || !artistIndex) return;
  const version = currentVersion();
  const { tiles: allTiles, missing, bothVersions } = resolveArtistTiles(artistIndex, current.artists, version, {
    skipEntry: skipEntryFor(current.entry, current.codexId),
  });
  const tiles = allTiles.filter(visibleTile);
  currentTiles = tiles;
  block.hidden = !tiles.length;
  if (!tiles.length) { grid.replaceChildren(); missingLine.textContent = ''; return; }

  $('#artistStripCount').textContent = uiMsg('{0} 位', current.artists.length);
  const switcher = $('#artistVersion');
  switcher.hidden = !bothVersions;
  const buttons = [...switcher.querySelectorAll('button[data-version]')];
  buttons.forEach((button, i) => {
    const on = button.dataset.version === version;
    button.setAttribute('aria-checked', on ? 'true' : 'false');
    if (on) switcher.style.setProperty('--seg-index', String(i));
  });

  const folded = !expanded && tiles.length > COLLAPSED_LIMIT;
  const shown = folded ? tiles.slice(0, COLLAPSED_LIMIT - 1) : tiles;
  const nodes = shown.map(tile => artistTile(tile));
  if (folded) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'artist-tile artist-tile-more ui-press';
    more.textContent = `+${tiles.length - shown.length}`;
    more.setAttribute('aria-label', uiMsg('展开全部 {0} 位', tiles.length));
    more.onclick = ev => {
      ev.stopPropagation();
      expanded = true;
      paintArtistStrip();
    };
    nodes.push(more);
  } else if (tiles.length > COLLAPSED_LIMIT) {
    const less = document.createElement('button');
    less.type = 'button';
    less.className = 'artist-tile artist-tile-more ui-press';
    less.textContent = uiText('收起');
    less.onclick = ev => {
      ev.stopPropagation();
      expanded = false;
      paintArtistStrip();
    };
    nodes.push(less);
  }
  grid.replaceChildren(...nodes);

  missingLine.hidden = !missing.length;
  missingLine.textContent = missing.length
    ? uiMsg('无样张（{0}）：{1}', missing.length, missing.map(artist => artist.name).join('、'))
    : '';
}

let sampleSources;
function visibleTile({ sample, name }) {
  const id = artistIndex.books[sample.version];
  const meta = findCodexMeta(id);
  if (!meta || isCodexLocked(meta)) return false;
  const ref = { id: sample.entryId, title: name, tags: 'artist:' + name, path: sample.path, _srcCodexId: id };
  if (isEntryAccessBlocked(ref)) return false;
  const { enabled, hasRules } = getBlockingStatus();
  if (!enabled || !hasRules) return true;
  if (isContentBlocked(ref)) return false;
  // 规则还可能命中样图的其它正向字段；没查清前不写入图像地址。
  if (!getBlockedWords().length) return true;
  sampleSources ??= createReferenceReader(paintArtistStrip);
  const source = sampleSources.read(meta).book?.entries.find(e => e.id === sample.entryId);
  return Boolean(source && !isEntryAccessBlocked(source) && !isContentBlocked({ ...source, _srcCodexId: id }));
}

function tileKey(tile) {
  return `${tile.sample.version}:${tile.sample.entryId}`;
}

function artistTile(tile) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'artist-tile ui-press';
  button.title = `artist:${tile.name}`;
  button.dataset.peekKey = tileKey(tile);
  button.setAttribute('aria-pressed', peekKey === tileKey(tile) ? 'true' : 'false');
  const frame = document.createElement('span');
  frame.className = 'artist-tile-img';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.src = sampleUrl(tile.sample);
  frame.append(img);
  const weight = formatArtistWeight(tile.weight);
  if (weight) {
    const badge = document.createElement('span');
    badge.className = 'artist-tile-weight';
    badge.classList.toggle('is-down', tile.weight < 1);
    badge.textContent = weight;
    frame.append(badge);
  }
  if (tile.fallback) {
    const ver = document.createElement('span');
    ver.className = 'artist-tile-ver';
    ver.textContent = ARTIST_VERSION_LABELS[tile.sample.version];
    frame.append(ver);
  }
  const name = document.createElement('span');
  name.className = 'artist-tile-name';
  name.textContent = tile.name;
  button.append(frame, name);
  button.onclick = ev => {
    ev.stopPropagation();
    if (!visibleTile(tile)) return;
    toggleSamplePeek(peekItemOf(tile), currentTiles.map(peekItemOf));
  };
  return button;
}

/* 灯箱里所有样张缩略图（画师一栏、画风一栏）按 data-peek-key 同步按下态 */
function syncPressedTiles() {
  for (const button of document.querySelectorAll('#lightbox .artist-tile[data-peek-key]')) {
    button.setAttribute('aria-pressed', peekKey && button.dataset.peekKey === peekKey ? 'true' : 'false');
  }
}

function configurePeekNav(button, target, direction) {
  if (!button) return;
  const label = direction < 0 ? uiText('上一位') : uiText('下一位');
  const name = target?.tag || target?.name || '';
  const text = name ? `${label}：${name}` : label;
  button.title = text;
  button.setAttribute('aria-label', text);
  if (name) button.dataset.navLabel = text;
  else button.removeAttribute('data-nav-label');
}

export function updateSamplePeekMeta(text) {
  const el = $('#artistPeekMeta');
  if (!el) return;
  const value = String(text || '').trim();
  el.textContent = value;
  el.hidden = !value;
}

/* 在大图位置盖一张样张；复制与「打开词条」交给调用方。画风接近一栏也用它。
   item = { key, kind, src, name, tag, source, metaText, onCopy, onOpen }；list 是同一串的全部 item，可以在里面前后翻。
   手机有图阅读时大图常已滚出屏幕，这一层改挂到灯箱根部、盖住阅读区，底下的滚动位置不动。 */
export function openSamplePeek(item, list = [item]) {
  const peek = $('#artistPeek');
  const lb = $('#lightbox');
  if (!peek || !lb) return;
  peekList = list.length ? list : [item];
  peekIndex = Math.max(0, peekList.findIndex(other => other.key === item.key));
  peekKey = item.key;
  const sheet = lb.classList.contains('native-reader');
  if (sheet && peek.parentElement !== lb) lb.append(peek);
  peek.classList.toggle('is-sheet', sheet);
  const many = peekList.length > 1;
  $('#artistPeekImg').src = item.src;
  const displayName = item.tag || item.name || '';
  const nameEl = $('#artistPeekName');
  if (nameEl) {
    nameEl.textContent = displayName;
    nameEl.title = displayName;
  }
  // 位次放最前：窄屏截断时也看得到；写「位」免得和来源里的「共 N 张」混
  const position = many ? uiMsg('第 {0} / {1} 位', peekIndex + 1, peekList.length) : '';
  $('#artistPeekSource').textContent = [position, item.source].filter(Boolean).join(' · ');
  updateSamplePeekMeta(item.metaText || '');
  const prevBtn = $('#artistPeekPrev');
  const nextBtn = $('#artistPeekNext');
  if (prevBtn) {
    prevBtn.hidden = !many;
    if (many) configurePeekNav(prevBtn, peekList[(peekIndex - 1 + peekList.length) % peekList.length], -1);
  }
  if (nextBtn) {
    nextBtn.hidden = !many;
    if (many) configurePeekNav(nextBtn, peekList[(peekIndex + 1) % peekList.length], 1);
  }
  const copyBtn = $('#artistPeekCopy');
  const openBtn = $('#artistPeekOpen');
  const canCopy = typeof item.onCopy === 'function';
  if (copyBtn) {
    clearCopyButton(copyBtn);
    copyBtn.hidden = !canCopy;
    copyBtn.classList.toggle('is-primary', canCopy);
    copyBtn.title = state.sdMode ? uiText('将以 Stable Diffusion 格式复制') : '复制当前预览画师';
    copyBtn.onclick = canCopy ? ev => {
      ev.stopPropagation();
      item.onCopy(copyBtn);
    } : null;
  }
  if (openBtn) {
    openBtn.classList.toggle('is-primary', !canCopy);
    openBtn.onclick = ev => {
      ev.stopPropagation();
      closeArtistPeek();
      item.onOpen();
    };
  }
  peek.hidden = false;
  lb.classList.add('artist-peeking');
  syncPressedTiles();
  notifyPeekChange();
}

/* 同一张再点就收起，别的就换过去 */
export function toggleSamplePeek(item, list) {
  if (peekKey === item.key) closeArtistPeek();
  else openSamplePeek(item, list);
}

/* 在正在预览的那一串里前后翻（到头绕回）；没开预览或只有一张返回 false */
export function stepSamplePeek(delta) {
  if (!peekKey || peekList.length < 2) return false;
  const next = peekList[(peekIndex + Math.sign(delta) + peekList.length) % peekList.length];
  openSamplePeek(next, peekList);
  peekSteppedAt = Date.now();
  return true;
}

export function samplePeekKey() {
  return peekKey;
}

function peekItemOf(tile) {
  const book = artistIndex.books[tile.sample.version];
  const meta = findCodexMeta(book);
  const title = meta?.title || ARTIST_VERSION_LABELS[tile.sample.version];
  const tag = `artist:${tile.name}`;
  return {
    key: tileKey(tile),
    kind: 'strip',
    src: sampleUrl(tile.sample),
    name: tag,
    tag,
    source: tile.sample.count > 1 ? uiMsg('{0} · 共 {1} 张', title, tile.sample.count) : title,
    onCopy: button => {
      const realEntry = book === STYLE_CODEX_ID ? styleBookEntry(tile.sample.entryId) : null;
      const copyEntry = realEntry ? {
        ...realEntry,
        _srcCodexId: book,
        _srcCodexTitle: meta?.selectorTitle || title,
        _srcPath: realEntry.path,
        assetCodexId: realEntry.assetCodexId || book,
      } : {
        id: tile.sample.entryId,
        title: tile.name,
        tags: tag,
        image: tile.sample.image,
        assetCodexId: tile.sample.assetCodexId || book,
        assetRev: tile.sample.assetRev,
        path: tile.sample.path,
        rating: 'safe',
        _srcCodexId: book,
        _srcCodexTitle: meta?.selectorTitle || title,
        _srcPath: tile.sample.path,
      };
      return copyText(tag, uiMsg('已复制画师：{0}', tile.name), button, {
        entry: copyEntry,
        fragment: { text: tag, channel: 'positive', scope: 'positive' },
      });
    },
    // v5 画师词典按画风重排时，样张落到画师所在的画风小组，不落到已不在目录里的来源路径
    onOpen: () => openRecentEntry({
      codexId: book, entryId: tile.sample.entryId,
      path: landingPathOf(styleBookEntry(tile.sample.entryId) || { id: tile.sample.entryId, path: tile.sample.path }),
    }, { historyMode: 'push' }),
  };
}

/* 收起样张、换回原图；本来就没开返回 false（Esc 据此决定是否继续关灯箱）。 */
export function closeArtistPeek() {
  const peek = $('#artistPeek');
  const wasOpen = Boolean(peek && !peek.hidden);
  peekKey = '';
  peekList = [];
  peekIndex = -1;
  if (peek) {
    peek.hidden = true;
    peek.classList.remove('is-sheet');
    $('#artistPeekImg')?.removeAttribute('src');
    updateSamplePeekMeta('');
    const copyBtn = $('#artistPeekCopy');
    if (copyBtn) {
      clearCopyButton(copyBtn);
      copyBtn.onclick = null;
      copyBtn.hidden = true;
      copyBtn.classList.remove('is-primary');
    }
    const openBtn = $('#artistPeekOpen');
    if (openBtn) {
      openBtn.onclick = null;
      openBtn.classList.remove('is-primary');
    }
    for (const id of ['artistPeekPrev', 'artistPeekNext']) {
      const btn = $('#' + id);
      if (!btn) continue;
      btn.hidden = true;
      btn.removeAttribute('data-nav-label');
      btn.removeAttribute('title');
    }
    const stage = $('#lightboxStage');
    if (stage && peek.parentElement !== stage) stage.append(peek);
  }
  $('#lightbox')?.classList.remove('artist-peeking');
  syncPressedTiles();
  if (wasOpen) notifyPeekChange();
  return wasOpen;
}

export function resetArtistStrip() {
  renderSeq += 1;
  chosenVersion = '';
  current = null;
  currentTiles = [];
  closeArtistPeek();
}

export function refreshArtistStripAccess() {
  // 画风接近和样张条共用预览层，任一来源改变后都不能继续翻旧清单。
  if (peekKey) closeArtistPeek();
  if (current) paintArtistStrip();
}

export function bindArtistStripControls() {
  subscribeContentBlocking(refreshArtistStripAccess);
  $('#artistVersion')?.addEventListener('click', ev => {
    const button = ev.target instanceof Element ? ev.target.closest('button[data-version]') : null;
    if (!button) return;
    ev.stopPropagation();
    chosenVersion = button.dataset.version;
    closeArtistPeek();
    paintArtistStrip();
  });
  $('#artistPeekClose')?.addEventListener('click', ev => {
    ev.stopPropagation();
    closeArtistPeek();
  });
  $('#artistPeekPrev')?.addEventListener('click', ev => {
    ev.stopPropagation();
    stepSamplePeek(-1);
  });
  $('#artistPeekNext')?.addEventListener('click', ev => {
    ev.stopPropagation();
    stepSamplePeek(1);
  });
  // 点样张本身或它周围的空白都是换回原图，不冒泡成「点背景关灯箱」
  $('#artistPeek')?.addEventListener('click', ev => {
    if (ev.target instanceof Element && ev.target.closest('.artist-peek-bar,.artist-peek-nav')) return;
    ev.stopPropagation();
    if (Date.now() - peekSteppedAt < 300) return;
    closeArtistPeek();
  });
}

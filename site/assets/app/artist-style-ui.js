import { t as uiText, uiMsg } from './ui-language.js';
/* 单画师按画风重排（原型）的画师详情：单画师词条打开时，词条详情的信息栏改按画师排（#lightbox.is-artist）。
   浏览页不另加界面：目录、结果栏、卡片都是站里原有的，分类只体现在侧栏目录和卡片顺序上。
   数据与列表逻辑在 artist-style.js；切目录、打开词条、关详情经 setStyleUiActions 注入（app.js 提供），不反向静态依赖 codex-ui / lightbox。 */

import { state } from './state.js';
import { $, esc } from './utils.js';
import { thumbUrl, cardUrl, assetUrl } from './media.js';
import { fetchCodex, findCodexMeta } from './data.js';
import { fetchDataJson } from '../data-source.js';
import { openRecentEntry } from './history.js';
import { isContentBlocked } from './content-blocking.js';
import { isEntryAccessBlocked } from './access.js';
import { copyText } from './copy.js';
import { clearCopyButton } from './copy-fx.js';
import { artistKey, formatArtistWeight } from './artist-core.js';
import { isArtistStyleStylesReady, loadArtistStyleStyles, revealWhenStylesReady } from './lazy-styles.js';
import {
  closeArtistPeek, currentPeekState, onSamplePeekChange,
  samplePeekKey, toggleSamplePeek, updateSamplePeekMeta,
} from './artist-strip.js';
import {
  STYLE_CODEX_ID, SINGLE_ROOT,
  artistOf, artistByIndex, groupOf, parentOf, groupPath, artistNameOf,
  formatCount, nearArtistSummary, loadNearArtists, specimensOf, specimenSource,
  attachArtistStyles, mayHaveStyle, styleActive, styleBookCodex, styleBookEntry, stylePathText, landingPathOf,
} from './artist-style.js';

const STRIP_COLLAPSED = 20;
const PATH_SEP = '\u0001';
const styleUiActions = {
  selectPath: () => {},
  openLightbox: () => {},
  switchLightboxEntry: () => false,
  closeLightbox: () => {},
};

export function setStyleUiActions(actions = {}) {
  Object.assign(styleUiActions, actions);
}

/* ---------------- 共用 ---------------- */

function entryThumb(entry) {
  const book = styleBookCodex();
  return entry && book ? thumbUrl(entry, book) : '';
}

/* 例图小方块只有几十像素宽：用卡片小图档（多半已在卡片上下过），不再为它另下一份缩略图；
   没有小图或小图缺失时用缩略图（缺失由 bindArtistStyleUi 的 error 监听换回）。 */
const TILE_CSS_WIDTH = 120;
function entryTileImage(entry) {
  const book = styleBookCodex();
  if (!entry || !book) return { src: '', fallback: '' };
  const thumb = thumbUrl(entry, book);
  const card = cardUrl(entry, TILE_CSS_WIDTH, book);
  return card ? { src: card, fallback: thumb } : { src: thumb, fallback: '' };
}

function repEntry(artist) {
  return artist ? styleBookEntry(artist.canonicalEntryId) : null;
}

function previewEntry(artist) {
  return specimensOf(artist).find(showable) || null;
}

function showable(entry) {
  if (!entry) return false;
  // 这些例图来自 v5 原书，收藏和全站搜索的虚拟法典不能充当屏蔽键的来源。
  const sourceEntry = { ...entry, _srcCodexId: STYLE_CODEX_ID };
  return !isEntryAccessBlocked(sourceEntry) && !isContentBlocked(sourceEntry);
}

let bookLoad = null;
/* 从收藏、全站搜索或别的书打开 v5 画师词条时，画风数据可能还没挂上：先挂上那本书 */
/* 只有开头那几十位画师时，别处打开的画师多半不在里面，同样要等整本。 */
const styleBookKnows = entry => Boolean(styleBookCodex() && (!styleBookCodex()._head || styleBookEntry(entry?.id)));

function ensureStyleBook() {
  if (styleBookCodex() && !styleBookCodex()._head) return Promise.resolve(true);
  const meta = findCodexMeta(STYLE_CODEX_ID);
  if (!meta) return Promise.resolve(false);
  bookLoad ??= fetchCodex(meta)
    .then(codex => attachArtistStyles(codex))
    .catch(() => false)
    .finally(() => { bookLoad = null; });
  return bookLoad;
}

let peekSubscribed = false;

export function bindArtistStyleUi() {
  const box = $('#artistProfile');
  box?.addEventListener('click', onProfileClick);
  // 小方块的小图缺失时换回缩略图；error 不冒泡，用捕获
  box?.addEventListener('error', event => {
    const img = event.target;
    const next = img?.dataset?.fallback;
    if (!next) return;
    delete img.dataset.fallback;
    img.src = next;
  }, true);
  if (!peekSubscribed) {
    peekSubscribed = true;
    onSamplePeekChange(syncPeekTagCard);
  }
}

/* ---------------- 画风串反查（artist_strings.json，随数据发布） ---------------- */

let stringsIndex;      // undefined = 没加载；null = 不可用
let stringsLoad = null;

/* 画风串表里的画师名与词条里的画师名用同一套归一（artistKey 只认带 artist: 前缀的写法） */
function nameKey(name) {
  return name ? artistKey(`artist:${name}`) : '';
}

function loadStringsIndex() {
  if (stringsIndex !== undefined) return Promise.resolve(stringsIndex);
  stringsLoad ??= fetchDataJson('artist_strings.json')
    .then(raw => {
      const info = raw?.schema === 1 ? raw.versions?.n5 : null;
      if (!info || !Array.isArray(info.strings)) return null;
      const books = Array.isArray(info.books) ? info.books : [];
      const names = Array.isArray(info.artists) ? info.artists : [];
      const byArtist = new Map();
      info.strings.forEach((record, index) => {
        if (!Array.isArray(record) || !Array.isArray(record[0])) return;
        const [members, bookIndex, entryId, image, assetRev, assetCodexId, images] = record;
        const rep = typeof books[bookIndex] === 'string' && typeof entryId === 'string' && entryId
          ? { codexId: books[bookIndex], entryId, image: image || `${entryId}.jpg`, assetRev: assetRev || '', assetCodexId: assetCodexId || '', images: Number(images) || 1 }
          : null;
        for (const member of members) {
          const [artistIndex, weight] = Array.isArray(member) ? member : [member, 1];
          const key = nameKey(names[artistIndex]);
          if (!key) continue;
          if (!byArtist.has(key)) byArtist.set(key, []);
          byArtist.get(key).push({ index, weight: Number(weight) || 1, rep, size: members.length });
        }
      });
      return byArtist;
    })
    .catch(() => null)
    .then(result => {
      stringsIndex = result;
      return result;
    });
  return stringsLoad;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) * 50) / 100;
}

function stringThumb(rep) {
  const meta = findCodexMeta(rep.codexId);
  return meta ? assetUrl('image', { image: rep.image, assetCodexId: rep.assetCodexId, assetRev: rep.assetRev }, meta) : '';
}

/* ---------------- 画师详情（词条详情的画师版式） ---------------- */

let profileSeq = 0;
let profileArtist = -1;
let originTag = '';
let originName = '';
let lastPeekCardKey = '';
const expanded = { near: false, strings: false, prompts: false };
// 上一位画师的画风接近名单：换同一位画师的例图时同步画出，不先藏起再异步补，免得版面跳
let nearCache = { artist: -1, indexes: null };

function syncPromptPanel() {
  const open = expanded.prompts;
  $('#lightbox')?.classList.toggle('artist-prompts-open', open);
  const toggle = $('#artistProfile')?.querySelector('[data-ap-prompts]');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = uiMsg('{0}完整提示词与中文对照', open ? uiText('收起') : uiText('展开'));
  }
}
let profileTiles = new Map();   // data-key → 点击动作

/* peek：点格子是盖图预览（按下态由 artist-strip.js 按 data-peek-key 同步），不是换词条 */
function tile({ key, src, fallback = '', caption, badge = '', pressed = false, peek = false, onOpen }) {
  profileTiles.set(key, onOpen);
  const peekAttr = peek ? ` data-peek-key="${esc(key)}"` : '';
  const on = peek ? samplePeekKey() === key : pressed;
  return `<button type="button" class="artist-tile ui-press" data-ap-key="${esc(key)}"${peekAttr} aria-pressed="${on ? 'true' : 'false'}" title="${esc(caption)}">
    <span class="artist-tile-img">${src ? `<img loading="lazy" decoding="async" src="${esc(src)}"${fallback ? ` data-fallback="${esc(fallback)}"` : ''} alt="">` : ''}${badge ? `<span class="artist-tile-weight${badge.startsWith('×0') ? ' is-down' : ''}">${esc(badge)}</span>` : ''}</span>
    <span class="artist-tile-name">${esc(caption)}</span>
  </button>`;
}

export function artistStripContents(items, open, toggleAttr) {
  const folded = !open && items.length > STRIP_COLLAPSED;
  const shown = folded ? items.slice(0, STRIP_COLLAPSED - 1) : items;
  const more = items.length > STRIP_COLLAPSED
    ? `<button type="button" class="artist-tile artist-tile-more ui-press" ${toggleAttr} aria-expanded="${!folded}"${folded ? 'aria-label="' + uiMsg('展开全部 {0} 项', items.length) + '"' : ''}>${folded ? `+${items.length - shown.length}` : uiText('收起')}</button>`
    : '';
  return shown.join('') + more;
}

function stripHtml(key, items) {
  return `<div class="artist-strip">${artistStripContents(items, expanded[key], `data-ap-more="${key}"`)}</div>`;
}

function inStyleBook() {
  return state.codex?.id === STYLE_CODEX_ID && !state.favoritesView && !state.siteSearchView;
}

function tileButton(key) {
  return [...($('#artistProfile')?.querySelectorAll('[data-ap-key]') || [])].find(el => el.dataset.apKey === key) || null;
}

/* 同一位画师的另一张例图：在书里原地换词条，读到的位置和「第 N 条」翻页都不变 */
function switchStyleExample(entry, key) {
  if (!showable(entry)) return;
  if (inStyleBook() && styleUiActions.switchLightboxEntry(entry, { anchor: () => tileButton(key) })) return;
  openStyleExample(entry, 'replace');
}

function openStyleExample(entry, historyMode) {
  if (!showable(entry)) return;
  if (inStyleBook()) {
    styleUiActions.openLightbox(entry, 0, null, { historyMode });
    return;
  }
  // 跳到真实词典，保证目标不在当前收藏或搜索结果里时也能刷新；后退回到来时的详情。
  openRecentEntry({ codexId: STYLE_CODEX_ID, entryId: entry.id, path: landingPathOf(entry) }, { historyMode: 'push' });
}

function specimensHtml(entry, artist) {
  const specimens = specimensOf(artist).filter(showable);
  if (specimens.length < 2) return '';
  const names = new Set(specimens.map(artistNameOf));
  const items = specimens.map(item => tile({
    key: `specimen:${item.id}`,
    ...entryTileImage(item),
    caption: names.size > 1 ? `${specimenSource(item)} · ${artistNameOf(item)}` : specimenSource(item) || item.title,
    pressed: item.id === entry.id,
    onOpen: () => {
      if (item.id !== entry.id) switchStyleExample(item, `specimen:${item.id}`);
      else closeArtistPeek();
    },
  }));
  return ('<div class="lightbox-section ap-section" data-ap-specimens><div class="section-head"><div class="section-label">' + uiText('例图') + ' <span class="artist-strip-count">' + (items.length) + '</span></div></div>' + (stripHtml('specimens', items)) + '</div>');
}

function stylePathHtml(group, parent) {
  return `<span class="ap-path">
    <button type="button" class="ap-link ui-press" data-ap-path="${esc([SINGLE_ROOT, parent.name].join(PATH_SEP))}">${esc(parent.name)}</button>
    <span class="ap-sep" aria-hidden="true">›</span>
    <button type="button" class="ap-link ui-press" data-ap-path="${esc(groupPath(group.index).join(PATH_SEP))}">${esc(group.name)}</button>
  </span>`;
}

/* weight：undefined = 画风串表还在加载；null = 没出现在画风串里 */
function weightStatHtml(weight) {
  const value = weight === undefined ? '…' : weight ? String(Number(weight.median.toFixed(2))) : '—';
  const note = weight === undefined ? '' : weight ? uiMsg('{0} 条画风串的中位数', formatCount(weight.count)) : uiText('没出现在画风串里');
  return ('<div class="ap-stat" data-ap-weight><dt>' + uiText('常用权重') + '</dt><dd>' + (esc(value)) + '</dd><small>' + (esc(note)) + '</small></div>');
}

/* 「NAI v5 画得像吗」：画师识别模型（Kaloscope）看这位画师的一张 v5 例图，在它认识的画师里把这位排到第几名。
   第 1 名 = 模型第一个想到的就是这位，说明 v5 画出了这位的画风；名次靠后时原因有两种，分不开，所以写「不确定」而不写「不像」。 */
function rankStatHtml(artist) {
  const title = uiText('NAI v5 画得像吗');
  const sample = styleBookEntry(artist.rankSampleId);
  if (!showable(sample) || !artist.rank) {
    return ('<div class="ap-stat ap-rank-stat"><dt>' + (title) + '</dt><dd>' + uiText('未评估') + '</dd><small>' + uiText('这位画师还没有可展示的评估例图') + '</small></div>');
  }
  const key = `rank:${sample.id}`;
  const source = specimenSource(sample);
  const guess = artist.seenAs || uiText('另一位画师');
  const verdict = artist.rank === 1 ? uiText('像') : artist.rank <= 10 ? uiText('接近') : uiText('不确定');
  const basis = artist.rank === 1
    ? uiText('画师识别模型看这张 v5 例图，第一个想到的就是这位画师。')
    : uiMsg('画师识别模型看这张 v5 例图，把这位画师排在第 {0} 名，最先想到的是 {1}。', formatCount(artist.rank), guess);
  const caveat = artist.rank > 10 ? uiText('可能是 v5 没学会这位的画风，也可能是识别模型不认识这位。') : '';
  profileTiles.set(key, () => {
    if (sample.id !== state.lightbox?.entry?.id) switchStyleExample(sample, key);
    else closeArtistPeek();
  });
  return `<div class="ap-stat ap-rank-stat"><dt>${title}</dt><dd>${verdict}</dd>
    <small>${esc(basis)}${esc(caveat)}</small>
    <button type="button" class="ap-rank-sample ui-press" data-ap-key="${esc(key)}">${esc(source ? uiMsg('看评估用的例图（{0}）', source) : uiText('看评估用的例图'))}</button></div>`;
}

function statsHtml(artist, weight) {
  return ('<dl class="ap-stats">\n    <div class="ap-stat"><dt>' + uiText('post 数') + '</dt><dd>' + (artist.post == null ? '—' : formatCount(artist.post)) + '</dd><small>' + uiText('Danbooru 作品数') + '</small></div>\n    ' + (weightStatHtml(weight)) + '\n    ' + (rankStatHtml(artist)) + '\n  </dl>');
}

function stringsOf(artist, index) {
  const keys = new Set(specimensOf(artist).map(entry => nameKey(artistNameOf(entry))));
  const rows = new Map();
  for (const key of keys) {
    for (const item of index?.get(key) || []) {
      if (!rows.has(item.index)) rows.set(item.index, item);
    }
  }
  return [...rows.values()];
}

function weightOf(list) {
  return list.length ? { median: median(list.map(item => item.weight)), count: list.length } : null;
}

function summaryForNear(near) {
  const weight = stringsIndex === undefined ? undefined : weightOf(stringsOf(near, stringsIndex));
  const rankShowable = showable(styleBookEntry(near.rankSampleId));
  return nearArtistSummary(near, weight, { rankShowable });
}

function nearTagText(rep, near) {
  const raw = String(rep?.tags || '').trim();
  if (raw) return raw;
  const name = artistNameOf(repEntry(near)) || artistNameOf(rep);
  return name ? `artist:${name}` : '';
}

function nearCopyEntry(rep) {
  const meta = findCodexMeta(STYLE_CODEX_ID);
  return {
    ...rep,
    _srcCodexId: STYLE_CODEX_ID,
    _srcCodexTitle: meta?.selectorTitle || meta?.title || '',
    _srcPath: rep.path,
    assetCodexId: rep.assetCodexId || STYLE_CODEX_ID,
  };
}

function copyNearArtist(near, rep, button) {
  if (!showable(rep)) return;
  const tag = nearTagText(rep, near);
  if (!tag) return;
  const name = artistNameOf(repEntry(near)) || artistNameOf(rep);
  return copyText(tag, uiMsg('已复制画师：{0}', name), button, {
    entry: nearCopyEntry(rep),
    fragment: { text: tag, channel: 'positive', scope: 'positive' },
    accessGuard: () => showable(rep),
  });
}

function syncPeekTagCard(peek = currentPeekState()) {
  const box = $('#artistProfile');
  const card = box?.querySelector('[data-ap-tag]');
  if (!card) return;
  const head = card.querySelector('[data-ap-peek-head]');
  const label = card.querySelector('[data-ap-peek-label]');
  const back = card.querySelector('[data-ap-peek-back]');
  const code = card.querySelector('[data-ap-tag-code]');
  const copyBtn = card.querySelector('[data-ap-copy]');
  const metaEl = card.querySelector('[data-ap-peek-meta]');
  const activeNear = peek?.item?.kind === 'near' ? peek : null;
  const nextKey = activeNear ? activeNear.item.key : '';
  if (nextKey !== lastPeekCardKey) {
    clearCopyButton(copyBtn);
    lastPeekCardKey = nextKey;
  }
  card.classList.toggle('is-peeking', Boolean(activeNear));
  if (activeNear) {
    const item = activeNear.item;
    if (head) head.hidden = false;
    if (label) label.textContent = uiMsg('正在预览画风接近 · {0} / {1}', activeNear.index + 1, activeNear.total);
    if (back) {
      back.textContent = originName ? uiMsg('回到 {0}', originName) : uiText('回到原画师');
      back.title = originName ? uiMsg('退出预览，回到 {0}', originName) : uiText('退出预览');
    }
    if (code) {
      code.textContent = item.tag || item.name || '';
      code.title = item.tag || item.name || '';
    }
    if (copyBtn) {
      copyBtn.textContent = uiText('复制此画师');
      copyBtn.title = state.sdMode ? uiText('将以 Stable Diffusion 格式复制') : uiText('复制当前预览画师');
    }
    const near = Number.isInteger(item.artistIndex) ? artistByIndex(item.artistIndex) : null;
    const summary = near ? summaryForNear(near) : { pills: [], text: item.metaText || '' };
    updateSamplePeekMeta(summary.text);
    if (metaEl) {
      metaEl.innerHTML = summary.pills
        .map(pill => `<span class="ap-peek-pill${pill.tone !== 'neutral' ? ` is-${pill.tone}` : ''}">${esc(pill.text)}</span>`)
        .join('');
      metaEl.hidden = !summary.pills.length;
    }
    return;
  }
  if (head) head.hidden = true;
  if (metaEl) {
    metaEl.replaceChildren();
    metaEl.hidden = true;
  }
  if (code) {
    code.textContent = originTag;
    code.title = originTag;
  }
  if (copyBtn) {
    copyBtn.textContent = uiText('复制正向');
    copyBtn.title = state.sdMode ? uiText('将以 Stable Diffusion 格式复制') : uiText('复制 NovelAI 原文');
  }
}

/* 画风接近：点格子在大图位置预览那位画师，可就地复制并连着换；「打开词条」才跳过去（push，能后退回来） */
function paintNear(box, indexes) {
  const peeks = indexes.map(artistByIndex).map(near => {
    const rep = previewEntry(near);
    if (!rep) return null;
    const source = specimenSource(rep);
    const name = artistNameOf(repEntry(near)) || artistNameOf(rep);
    const tag = nearTagText(rep, near);
    const summary = summaryForNear(near);
    return {
      // src 是盖图预览用的缩略图，小方块本身用小图
      key: `near:${near.index}`, kind: 'near', artistIndex: near.index,
      src: entryThumb(rep), tile: entryTileImage(rep),
      name, tag,
      source: source ? uiMsg('例图来源 {0}', source) : '',
      metaText: summary.text,
      onCopy: button => copyNearArtist(near, rep, button),
      onOpen: () => openStyleExample(rep, 'push'),
    };
  }).filter(Boolean);
  const items = peeks.map(item => tile({
    key: item.key, ...item.tile, caption: item.name, peek: true,
    onOpen: () => toggleSamplePeek(item, peeks),
  }));
  box.innerHTML = items.length
    ? ('<div class="section-head"><div class="section-label">' + uiText('画风接近') + ' <span class="artist-strip-count">' + (items.length) + '</span></div></div>' + (stripHtml('near', items)))
    : '';
  box.hidden = !items.length;
}

function paintStrings(box, list) {
  // 串表的代表图只取常规级有图词条（build_artist_index.py），没有代表图的串不列图
  const shown = list.filter(item => item.rep).sort((a, b) => b.rep.images - a.rep.images || a.size - b.size);
  const items = shown.map(item => {
    const own = item.rep.codexId === STYLE_CODEX_ID ? styleBookEntry(item.rep.entryId) : null;
    const caption = own?.title || findCodexMeta(item.rep.codexId)?.title || '';
    return tile({
      key: `string:${item.index}`, src: stringThumb(item.rep), caption, badge: formatArtistWeight(item.weight) || '',
      onOpen: () => {
        if (own && inStyleBook()) {
          styleUiActions.openLightbox(own, 0, null, { historyMode: 'push' });
          return;
        }
        openRecentEntry({ codexId: item.rep.codexId, entryId: item.rep.entryId }, { historyMode: 'push' });
      },
    });
  });
  box.innerHTML = items.length
    ? ('<div class="section-head"><div class="section-label">' + uiText('出现在画风串') + ' <span class="artist-strip-count">' + (formatCount(list.length)) + '</span></div></div>' + (stripHtml('strings', items)))
    : '';
  box.hidden = !items.length;
}

/* 返回是否按画师版式显示；由 lightbox.js 的 renderLightbox 调用 */
export function renderArtistProfile(entry) {
  const box = $('#artistProfile');
  const lb = $('#lightbox');
  const seq = ++profileSeq;
  profileTiles = new Map();
  const off = () => {
    lb?.classList.remove('is-artist', 'artist-prompts-open');
    if (box) {
      box.hidden = true;
      box.replaceChildren();
    }
    profileArtist = -1;
    originTag = '';
    originName = '';
    lastPeekCardKey = '';
    expanded.prompts = false;
    styleUiActions.onProfileRendered?.(entry);
    return false;
  };
  if (!box || !lb) return off();
  if (mayHaveStyle(entry) && !styleBookKnows(entry)) {
    ensureStyleBook().then(ok => {
      if (ok && seq === profileSeq && state.lightbox?.entry === entry) renderArtistProfile(entry);
    });
    return off();
  }
  if (!profileApplies(entry)) return off();
  revealWhenStylesReady(box, isArtistStyleStylesReady, loadArtistStyleStyles);
  const artist = artistOf(entry);
  // 换同一位画师的另一张例图时保留展开状态，换画师才收起
  if (artist.index !== profileArtist) {
    expanded.near = false;
    expanded.strings = false;
    expanded.prompts = false;
  }
  profileArtist = artist.index;
  const group = groupOf(artist);
  const parent = parentOf(group);
  const name = artistNameOf(entry);
  originName = artistNameOf(repEntry(artist)) || name;
  originTag = entry.tags || '';
  lastPeekCardKey = '';
  $('#lightboxTitle').textContent = originName;
  lb.classList.add('is-artist');
  const strings = stringsIndex === undefined ? undefined : stringsOf(artist, stringsIndex);
  const weight = strings === undefined ? undefined : weightOf(strings);
  const tags = group.tags.filter(tag => tag !== '辨识度高' && tag !== '辨识度低');
  box.innerHTML = ('\n    <div class="ap-tag" data-ap-tag>\n      <div class="ap-tag-head" data-ap-peek-head hidden>\n        <span class="ap-peek-status" data-ap-peek-label></span>\n        <button type="button" class="ui-press ap-peek-back" data-ap-peek-back></button>\n      </div>\n      <div class="ap-tag-row">\n        <code data-ap-tag-code title="' + (esc(originTag)) + '">' + (esc(originTag)) + '</code>\n        <button type="button" class="ui-press ap-copy" data-ap-copy>' + uiText('复制正向') + '</button>\n      </div>\n      <div class="ap-peek-meta" data-ap-peek-meta hidden></div>\n    </div>\n    <button type="button" class="ui-press ap-prompt-toggle" data-ap-prompts aria-expanded="' + (expanded.prompts) + '" aria-controls="lightboxTags lightboxNegative lightboxCharacterPrompts lightboxNote">' + uiText('展开完整提示词与中文对照') + '</button>\n    <div class="ap-details">\n    <div class="lightbox-section ap-section ap-style">\n      <div class="section-head"><div class="section-label">' + uiText('画风') + '</div>' + (stylePathHtml(group, parent)) + '</div>\n      ' + (tags.length ? `<div class="ap-tags">${tags.map(tag => `<span>${esc(tag)}</span>`).join('')}</div>` : '') + '\n      <p class="ap-desc">' + (esc(group.desc)) + '</p>\n    </div>\n    ' + (statsHtml(artist, weight)) + '\n    ' + (specimensHtml(entry, artist)) + '\n    <div class="lightbox-section ap-section" data-ap-near hidden></div>\n    <div class="lightbox-section ap-section" data-ap-strings hidden></div>\n    ' + (entry.note ? `<p class="ap-note">${esc(entry.note)}</p>` : '') + '\n    </div>');
  box.hidden = false;
  syncPromptPanel();
  syncPeekTagCard();
  styleUiActions.onProfileRendered?.(entry);
  const paintNearPart = indexes => {
    const near = box.querySelector('[data-ap-near]');
    if (near) paintNear(near, indexes);
  };
  if (nearCache.artist === artist.index) {
    paintNearPart(nearCache.indexes);
  } else {
    loadNearArtists(artist.index).then(indexes => {
      // 读失败给的是空名单，不记，下次再读
      if (indexes.length) nearCache = { artist: artist.index, indexes };
      if (seq === profileSeq) paintNearPart(indexes);
    });
  }
  const paintStringPart = list => {
    const holder = box.querySelector('[data-ap-strings]');
    if (holder) paintStrings(holder, list);
  };
  if (strings === undefined) {
    loadStringsIndex().then(index => {
      if (seq !== profileSeq) return;
      const list = stringsOf(artist, index);
      const stat = box.querySelector('[data-ap-weight]');
      if (stat) stat.outerHTML = weightStatHtml(weightOf(list));
      paintStringPart(list);
      // 若画风串表到达时正开着相近画师预览，顺手补上常用权重
      syncPeekTagCard();
    });
  } else {
    paintStringPart(strings);
  }
  return true;
}

export function resetArtistProfile() {
  profileSeq += 1;
  profileArtist = -1;
  originTag = '';
  originName = '';
  lastPeekCardKey = '';
  expanded.prompts = false;
  profileTiles = new Map();
  $('#lightbox')?.classList.remove('is-artist', 'artist-prompts-open');
}

function onProfileClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest('[data-ap-peek-back]')) {
    event.stopPropagation();
    closeArtistPeek();
    return;
  }
  if (target.closest('[data-ap-prompts]')) {
    event.stopPropagation();
    if (!expanded.prompts) closeArtistPeek();
    expanded.prompts = !expanded.prompts;
    syncPromptPanel();
    return;
  }
  const apCopy = target.closest('.ap-copy');
  if (apCopy) {
    event.stopPropagation();
    const peek = currentPeekState();
    if (peek?.item?.kind === 'near' && typeof peek.item.onCopy === 'function') {
      peek.item.onCopy(apCopy);
      return;
    }
    // 借灯箱「复制正向」的同一个动作；像手机底栏那样把被点的按钮当锚点，打勾落在这个按钮上
    const copyPositive = $('#copyPositive');
    if (typeof copyPositive?.onclick === 'function') copyPositive.onclick({ currentTarget: apCopy, stopPropagation() {} });
    else copyPositive?.click();
    return;
  }
  const more = target.closest('[data-ap-more]');
  if (more) {
    event.stopPropagation();
    expanded[more.dataset.apMore] = !expanded[more.dataset.apMore];
    const entry = state.lightbox?.entry;
    if (entry) renderArtistProfile(entry);
    return;
  }
  const tileButton = target.closest('[data-ap-key]');
  if (tileButton) {
    event.stopPropagation();
    profileTiles.get(tileButton.dataset.apKey)?.();
    return;
  }
  const link = target.closest('[data-ap-path]');
  if (link) {
    event.stopPropagation();
    const path = link.dataset.apPath.split(PATH_SEP);
    styleUiActions.closeLightbox();
    window.setTimeout(() => styleUiActions.selectPath(path), 0);
  }
}

/* 收藏、全站搜索里的词条是拷贝，路径前面加了书名：按 ID 找回书里的原词条再判断 */
function originalOf(entry) {
  return styleBookEntry(entry?.id) || entry;
}

/* 这条词条打开时是否用画师版式（画风数据已挂上、单画师词条、找得到画师） */
function profileApplies(entry) {
  return Boolean(styleActive(styleBookCodex()) && originalOf(entry)?.path?.[0] === SINGLE_ROOT && artistOf(entry));
}

/* 词条详情第一行：画师版式写例图来源；其它单画师词条写画风路径（与侧栏一致）；其余照旧。
   refreshLightboxNavigation 先于 renderArtistProfile 运行，所以这里自己判定版式，不看 is-artist。 */
export function lightboxPathText(entry) {
  if (profileApplies(entry)) {
    const source = specimenSource(originalOf(entry));
    return source ? uiMsg('例图来源 {0}', source) : '';
  }
  return stylePathText(entry) || (entry?.path || []).join(' › ');
}

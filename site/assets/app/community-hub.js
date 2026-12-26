import { state, NSFW_LOCKED_MESSAGE } from './state.js';
import { esc, safeHttpUrl } from './utils.js';
import { collectArtistNames, promptArtists } from './artist-core.js';
import { finishInSlices } from './view-work.js';
import { STYLE_CODEX_ID, SINGLE_ROOT, artistOf, specimensOf, styleBookCodex, styleBookEntry } from './artist-style.js';
import { artistStripContents, setStyleUiActions } from './artist-style-ui.js';
import { isCodexLocked, isEntryAccessBlocked, isEntryNsfw, isNsfwCodex, isNsfwPathSegment } from './access.js';
import { LOCK_ICON, setTreeBranchExpanded } from './codex-ui.js';
import { isContentBlocked, subscribeContentBlocking } from './content-blocking.js';
import { openRecentEntry } from './history.js';
import { adaptCommunityCodex, communityAuthorKey } from './community-codex.js';
import { linkLabel, paintCommunityLinks, receivedWorks, visibleCommunityLinks } from './community-links.js';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset, isDefaultDisplayName } from './account-profile.js';
import { findCodexMeta, fetchCodex } from './data.js';
import { captureAtlasRoute, resolveDeepLinkEntry } from './router.js';
import { toast } from './feedback.js';
import { setButtonBusy } from './ui-motion.js';
import { copyEntry } from './copy.js';
import { initWorkStats } from '../community/work-stats.js';
import { lightboxImagePrompts, closeLightbox } from './lightbox.js';
import {
  COMMUNITY_CATEGORIES, COMMUNITY_PRESET_TAGS, LOCAL_UNKNOWN, MODEL_GROUPS, isLocalModel, modelChoiceLabel, resolveCommunityCategory,
} from '../community/constants.js';

const $ = id => document.getElementById(id);
const initialFilters = () => ({ sort: 'latest', category: '', tag: '', model: '', artist: '', author: '', topic: '', params: false,
  peer: '', received: false });
const sorts = [['latest', '最新公开'], ['likes', '最多喜欢'], ['returns', '最多返图'], ['peers', '同串对照'],
  ['featured', '✦ 精选作品'], ['random', '随机刷图']];
const SORT_IDS = new Set(sorts.map(([id]) => id));
let filters = initialFilters();
let categoriesExpanded = false;
// 分区：常规 / NSFW 两区不混排（2026-12-06 维护者定）。不放进筛选，「清除筛选」「返回全部作品」不会把人带出 NSFW 区。
let zone = 'sfw';
const scrollerFadeObservers = new WeakMap();
let actions;
let active = false;
let previousBook;
let seed = 0;
let lightboxContext;
let returnsRequest;
let loadedReturnKey = '';
let returnSection;
let returnTiles = [];
let returnsExpanded = false;
let returnNsfwTiles = [];
let returnNsfwOpen = false;
const singleArtistsByBook = new WeakMap();
const artistNames = new WeakMap();
const labels = { category: '分类', tag: '标签', model: '模型', artist: '画师', author: '作者', topic: '话题' };
const DEFAULT_AVATAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
const HUB_OFFLINE_ICON = '<svg class="ai-ico hub-state-ico" viewBox="0 0 24 24" aria-hidden="true">'
  + '<path class="ic-tint" d="M6.8 18.5H17.4a3.8 3.8 0 0 0-.1-7.6 5.3 5.3 0 0 0-10.2-.2 4.1 4.1 0 0 0-.3 7.8Z"/>'
  + '<path d="M9.5 5.7A5.3 5.3 0 0 1 17.3 10.5a3.8 3.8 0 0 1 3.3 6.1"/>'
  + '<path d="M16.4 18.5H6.8a4.1 4.1 0 0 1-.5-8.15"/>'
  + '<path d="m3.5 3.5 17 17"/>'
  + '</svg>';
const HUB_WARN_ICON = '<svg class="ai-ico hub-warn-ico" viewBox="0 0 24 24" aria-hidden="true">'
  + '<path class="ic-tint" d="M10.3 4.4 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z"/>'
  + '<path d="M10.3 4.4 2.7 17.5a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z"/>'
  + '<path d="M12 9.2v4.6"/>'
  + '<circle class="ic-solid" cx="12" cy="17.1" r="1.15"/>'
  + '</svg>';
const HUB_EMPTY_ICON = '<svg class="ai-ico hub-state-ico" viewBox="0 0 24 24" aria-hidden="true">'
  + '<rect class="ic-tint" x="3.5" y="4.5" width="17" height="15" rx="3"/>'
  + '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/>'
  + '<circle cx="9" cy="10" r="1.6"/>'
  + '<path d="m5 17.5 4.6-4.5a1.5 1.5 0 0 1 2.1 0l2.8 2.8"/>'
  + '<path d="m13.5 14.8 1.5-1.5a1.5 1.5 0 0 1 2.1 0l2.4 2.4"/>'
  + '</svg>';
const HUB_RETRY_ICON = '<svg class="ai-ico hub-retry-ico" viewBox="0 0 24 24" aria-hidden="true">'
  + '<path d="M20 12a8 8 0 1 1-2.35-5.65"/>'
  + '<path d="M20 4.5v4.8h-4.8"/>'
  + '</svg>';

function isUnavailableCommunity(codex) {
  return Boolean(codex && (codex.communityStamp === 'unavailable' || (codex.dataNotice && !codex.entries?.length)));
}

function creatorAvatarHtml(entry, className) {
  const avatar = entry?.authorAvatar || null;
  const uid = entry?.authorUid || null;
  const name = String(entry?.author || '');
  const initial = avatarInitial(name, uid);
  if (avatar?.kind === 'image') {
    const src = safeHttpUrl(avatar.src);
    if (src) {
      return '<span class="' + className + ' is-image" aria-hidden="true"><img src="' + esc(src) + '" alt="" loading="lazy" decoding="async"></span>';
    }
  }
  if (avatar?.kind === 'preset') {
    const preset = findAvatarPreset(avatar.preset) || AVATAR_PRESETS[0];
    return '<span class="' + className + ' is-preset" style="--av-bg:' + preset.bg + ';--av-fg:' + preset.fg + '" aria-hidden="true">' + esc(initial) + '</span>';
  }
  if (uid && isDefaultDisplayName(name, uid)) {
    return '<span class="' + className + ' is-default" aria-hidden="true">' + DEFAULT_AVATAR_ICON + '</span>';
  }
  return '<span class="' + className + '" aria-hidden="true">' + esc(initial) + '</span>';
}

function popularAuthors(list) {
  const groups = new Map();
  for (const entry of list) {
    const key = communityAuthorKey(entry);
    if (!key || !entry.author) continue;
    const current = groups.get(key);
    if (current) current.count += 1;
    else {
      const uid = entry.authorUid || null;
      groups.set(key, { key, name: entry.author, uid, note: uid ? '#' + uid : '(历史)', count: 1 });
    }
  }
  const top = [...groups.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || (a.uid || 0) - (b.uid || 0))
    .slice(0, 8);
  const byName = new Map();
  for (const item of top) {
    const sameName = byName.get(item.name);
    if (sameName) sameName.push(item);
    else byName.set(item.name, [item]);
  }
  const showNote = new Set(top.filter(item => byName.get(item.name).length > 1));
  // 附上身份后仍可能撞到另一人的完整昵称，撞到的项也显示身份。
  for (const item of showNote) {
    for (const match of byName.get(item.name + ' ' + item.note) || []) showNote.add(match);
  }
  return top.map(item => filterButton('author', item.key, item.name, showNote.has(item) ? item.note : '')).join('');
}

function names(entry) {
  if (!artistNames.has(entry)) {
    const prompts = new Set([entry.tags, ...(entry.images || []).map(item => item.rawTag ?? entry.communityPromptDefaults?.tags)]);
    const found = new Set();
    for (const text of prompts) collectArtistNames(text, found);
    artistNames.set(entry, found);
  }
  return artistNames.get(entry);
}

export async function prepareCommunityArtists(entries, signal) {
  function* prepare() {
    for (let i = 0; i < entries.length; i++) {
      names(entries[i]);
      if ((i & 15) === 15) yield;
    }
  }
  await finishInSlices(prepare(), signal);
}

function models(entry) {
  return new Set([entry.model, ...(entry.images || []).map(item => item.model)].filter(Boolean));
}

const ALL_LOCAL = 'local'; // 网址里的 model=local：全部本地模型
const modelFilterLabel = value => (value === ALL_LOCAL ? LOCAL_UNKNOWN : modelChoiceLabel(value));
function matchesModel(entry) {
  const found = models(entry);
  return filters.model === ALL_LOCAL ? [...found].some(isLocalModel) : found.has(filters.model);
}

function randomOrder(id) {
  let value = seed;
  for (const ch of String(id)) value = Math.imul(value ^ ch.charCodeAt(0), 16777619);
  return value >>> 0;
}

function newest(a, b) {
  return (b.firstPublishedAt || b.createdAt || 0) - (a.firstPublishedAt || a.createdAt || 0)
    || String(a.id).localeCompare(String(b.id));
}

function featuredTime(entry) {
  return entry.featuredAt || entry.firstPublishedAt || entry.createdAt || 0;
}

function isFeaturedPick(entry) {
  return entry.featured === true;
}

export function captureCommunityRouteState() {
  const out = {};
  if (zone === 'nsfw') out.hubZone = 'nsfw';
  if (filters.sort && filters.sort !== 'latest') out.hubSort = filters.sort;
  if (filters.sort === 'peers' && filters.peer) out.hubPeer = filters.peer;
  if (filters.author && filters.received) out.hubReceived = true;
  if (filters.category) out.hubCategory = filters.category;
  if (filters.tag) out.hubTag = filters.tag;
  if (filters.author) out.hubAuthor = filters.author;
  if (filters.model) out.hubModel = filters.model;
  if (filters.artist) out.hubArtist = filters.artist;
  if (filters.topic) out.hubTopic = filters.topic;
  if (filters.params) out.hubParams = true;
  return out;
}

export function applyCommunityRouteState(urlState) {
  if (!urlState || typeof urlState !== 'object') return;
  const nextZone = urlState.hubZone === 'nsfw' && state.allowNsfw ? 'nsfw' : 'sfw';
  const nextSort = SORT_IDS.has(urlState.hubSort) ? urlState.hubSort : 'latest';
  zone = nextZone;
  const category = resolveCommunityCategory(urlState.hubCategory);
  if (category !== filters.category) categoriesExpanded = Boolean(category);
  filters = {
    sort: nextSort,
    category,
    tag: String(urlState.hubTag || '').trim(),
    model: String(urlState.hubModel || '').trim(),
    artist: String(urlState.hubArtist || '').trim(),
    author: String(urlState.hubAuthor || '').trim(),
    received: Boolean(urlState.hubAuthor && urlState.hubReceived),
    peer: nextSort === 'peers' ? String(urlState.hubPeer || '').trim() : '',
    topic: String(urlState.hubTopic || '').trim(),
    params: Boolean(urlState.hubParams),
  };
  if (nextSort === 'random' && !seed) seed = Math.random() * 0xffffffff >>> 0;
  settleZone();
}

function syncMobileScrollFade(scroller) {
  if (!scroller || typeof IntersectionObserver !== 'function') return;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline', 'scroll()')) return;
  scrollerFadeObservers.get(scroller)?.disconnect();
  const first = scroller.firstElementChild;
  const last = scroller.lastElementChild;
  if (!first || !last) {
    scroller.classList.remove('more-start', 'more-end');
    return;
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, intersectionRatio } of entries) {
      scroller.classList.toggle(target === first ? 'more-start' : 'more-end', intersectionRatio < 1);
    }
  }, { root: scroller, threshold: 1, rootMargin: '1px' });
  observer.observe(first);
  observer.observe(last);
  scrollerFadeObservers.set(scroller, observer);
}

function revealMobileChip(el) {
  if (!el || !el.closest?.('#communityMobileCats, #communityMobileSort')) return;
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
  } catch {
    const scroller = el.closest('#communityMobileCats, #communityMobileSort');
    if (!scroller) return;
    const pad = 20;
    const left = el.offsetLeft - pad;
    const right = el.offsetLeft + el.offsetWidth + pad;
    if (left < scroller.scrollLeft) scroller.scrollLeft = Math.max(0, left);
    else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
  }
}

const zoneOf = entry => isEntryNsfw(entry) ? 'nsfw' : 'sfw';
const zoneEnabled = () => state.codex?.id === 'community' && state.codex.communityFeatures?.nsfwZone === true;

// 没开 NSFW 内容、或 NSFW 区关了，就回常规区。
function settleZone() {
  const next = zone === 'nsfw' && (!state.allowNsfw || !zoneEnabled()) ? 'sfw' : zone;
  if (next !== zone) {
    zone = next;
    filters.author = '';
    filters.peer = '';
    filters.received = false;
  }
  state.communityZone = zone;
  document.body.classList.toggle('community-zone-nsfw', active && zone === 'nsfw');
}

// 默认「最新公开」广场流里做轻量同作者打散：
// 同一署名作者连续最多放 maxConsecutive 篇，之后至少隔 minGap 篇其他作品再逐篇插回；
// 匿名投稿（communityAuthorKey 为空）不归为同一作者；尾部无可插队作者时按原时间序自然兜底，不藏稿、不丢稿。
export function interleaveLatestByAuthor(entries, { maxConsecutive = 2, minGap = 3 } = {}) {
  if (!Array.isArray(entries) || entries.length <= maxConsecutive) return Array.isArray(entries) ? entries.slice() : [];
  const cap = Math.max(1, Math.floor(maxConsecutive));
  const gap = Math.max(0, Math.floor(minGap));
  const result = [];
  const deferred = [];
  const lastPos = new Map();
  const streak = new Map();
  const cooling = new Map();

  const canEmit = (key, pos, fromDeferred) => {
    if (!key) return true;
    const prev = lastPos.get(key);
    if (prev === undefined) return true;
    const between = pos - prev - 1;
    if (fromDeferred || cooling.get(key)) return between >= gap;
    if (between === 0) return (streak.get(key) || 0) < cap;
    return true;
  };

  const emit = (entry, key, fromDeferred) => {
    const pos = result.length;
    result.push(entry);
    if (!key) return;
    const prev = lastPos.get(key);
    const between = prev === undefined ? Infinity : pos - prev - 1;
    lastPos.set(key, pos);
    if (fromDeferred) {
      streak.set(key, 1);
      cooling.set(key, true);
      return;
    }
    const nextStreak = between === 0 ? (streak.get(key) || 0) + 1 : 1;
    streak.set(key, nextStreak);
    cooling.set(key, nextStreak >= cap);
  };

  const flushReadyDeferred = () => {
    while (deferred.length) {
      const pos = result.length;
      const idx = deferred.findIndex(item => canEmit(item.key, pos, true));
      if (idx < 0) break;
      const [item] = deferred.splice(idx, 1);
      emit(item.entry, item.key, true);
    }
  };

  for (const entry of entries) {
    flushReadyDeferred();
    const key = communityAuthorKey(entry);
    if (canEmit(key, result.length, false)) emit(entry, key, false);
    else deferred.push({ entry, key });
  }

  while (deferred.length) {
    const pos = result.length;
    let idx = deferred.findIndex(item => canEmit(item.key, pos, true));
    if (idx < 0) {
      const prevKey = pos ? communityAuthorKey(result[pos - 1]) : '';
      idx = prevKey ? deferred.findIndex(item => item.key !== prevKey) : 0;
      if (idx < 0) idx = 0;
    }
    const [item] = deferred.splice(idx, 1);
    emit(item.entry, item.key, true);
  }
  return result;
}

function hasVerifiedParams(entry) {
  return entry.images?.some(item => item.params?.verified);
}

export function filterCommunityEntries(entries, codexId, options = {}) {
  if (codexId !== 'community') return entries;
  settleZone();
  renderHub();
  const collection = state.codex?.entries || entries;
  const received = filters.author && filters.received
    ? receivedWorks(collection.filter(e => zoneOf(e) === zone && communityAuthorKey(e) === filters.author)) : null;
  const focus = filters.peer && resolveDeepLinkEntry(state.codex, filters.peer);
  // 同串只对照与所选作品直接匹配的稿件。套图中两组不同的词，不能经第三篇传递归组。
  const peers = focus && zoneOf(focus) === zone ? visibleCommunityLinks(focus).peers : [];
  const compared = filters.peer ? new Set(peers.length ? [focus.communityId, ...peers.map(e => e.communityId)] : []) : null;
  const list = entries.filter(entry => zoneOf(entry) === zone &&
    (!filters.category || entry.path.includes(filters.category)) &&
    (!filters.tag || entry.communityTags?.includes(filters.tag)) &&
    (received ? received.has(entry.communityId) : !filters.author || communityAuthorKey(entry) === filters.author) &&
    (filters.sort !== 'peers' || (compared ? compared.has(entry.communityId) : visibleCommunityLinks(entry).peers.length)) &&
    (!filters.model || matchesModel(entry)) &&
    (!filters.artist || names(entry).has(filters.artist)) &&
    (!filters.topic || entry.communityTags?.includes(filters.topic)) &&
    (!filters.params || hasVerifiedParams(entry)) &&
    (filters.sort !== 'featured' || isFeaturedPick(entry)));
  if (filters.sort === 'likes') list.sort((a,b) => b.likeCount - a.likeCount || newest(a,b));
  else if (filters.sort === 'returns') {
    const totals = new Map(list.map(e => [e, visibleCommunityLinks(e).returns.length]));
    list.sort((a,b) => totals.get(b) - totals.get(a) || newest(a,b));
  }
  else if (filters.sort === 'featured') list.sort((a,b) => featuredTime(b) - featuredTime(a) || newest(a,b));
  else if (filters.sort === 'random') list.sort((a,b) => randomOrder(a.id) - randomOrder(b.id) || newest(a,b));
  else list.sort(newest);
  if (filters.sort === 'peers' && !compared) {
    // 先按时间选组，邻近显示和它同串的其它作品。始终保留每张卡自己的详情、收藏和喜欢。
    const remaining = new Map(list.map(e => [e.communityId, e]));
    const grouped = [];
    for (const entry of list) {
      if (!remaining.delete(entry.communityId)) continue;
      grouped.push(entry);
      for (const other of visibleCommunityLinks(entry).peers) {
        if (remaining.has(other.communityId)) grouped.push(remaining.get(other.communityId));
        remaining.delete(other.communityId);
      }
    }
    return grouped;
  }
  const hasHubFilter = Boolean(
    filters.category || filters.tag || filters.author || filters.model || filters.artist || filters.topic || filters.params
  );
  if (filters.sort === 'latest' && !hasHubFilter && !options.hasActiveSearch && !state.activePath?.length) {
    return interleaveLatestByAuthor(list);
  }
  return list;
}

function visibleEntry(entry) {
  return entry && !isEntryAccessBlocked(entry) && !isContentBlocked(entry);
}

function button(label, attrs, note = '') {
  const content = note ? '<span>' + esc(label) + '</span> <small>' + esc(note) + '</small>' : esc(label);
  return '<button type="button" class="hub-chip ui-press" ' + attrs + ' aria-pressed="false">' + content + '</button>';
}
function filterButton(key, value, label = value, note = '') {
  return button(label, 'data-hub-filter="' + key + '" data-value="' + esc(value) + '"', note);
}
function group(label, html, kind = 'tags') {
  return html ? '<section class="hub-facet hub-facet-' + kind + '"><h3>' + esc(label) + '</h3><div>' + html + '</div></section>' : '';
}
function categoryTree(total, categoryCounts) {
  const row = name => '<button type="button" class="hub-category ui-press" data-hub-filter="category" data-value="' + esc(name) +
    '" aria-pressed="false"><span class="tw-name">' + esc(name || '全部') +
    '</span><em>' + (name ? categoryCounts.get(name) || 0 : total) + '</em></button>';
  return '<div class="tree-item" id="hubCategoryTree"><div class="hub-category-root">' +
    '<button type="button" class="tw-arrow" data-hub-expand aria-controls="hubCategoryChildren">' +
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' + row('') +
    '</div><div class="tree-children" id="hubCategoryChildren">' + COMMUNITY_CATEGORIES.map(row).join('') + '</div></div>';
}
function counts(list, listOf) {
  const out = new Map();
  for (const entry of list) for (const value of listOf(entry)) if (value) out.set(value, (out.get(value) || 0) + 1);
  return out;
}
function popular(list, key, listOf) {
  return [...counts(list, listOf)].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8)
    .map(([value]) => filterButton(key, value)).join('');
}
// NovelAI 按版本从新到旧，本地模型按篇数、认不出底模的排最后；两个以上的本地家族前面再给一个「本地模型」总项。
function modelFilters(list) {
  const found = counts(list, models);
  const chip = value => filterButton('model', value, modelFilterLabel(value), String(found.get(value) || 0));
  const nai = MODEL_GROUPS[0].models.filter(model => found.has(model));
  const rank = model => (model === LOCAL_UNKNOWN ? 1 : isLocalModel(model) ? 0 : 2);
  const others = [...found.keys()].filter(model => !nai.includes(model))
    .sort((a, b) => rank(a) - rank(b) || found.get(b) - found.get(a) || a.localeCompare(b));
  if (others.filter(isLocalModel).length > 1) {
    found.set(ALL_LOCAL, list.filter(entry => [...models(entry)].some(isLocalModel)).length);
    others.unshift(ALL_LOCAL);
  }
  return [...nai, ...others].map(chip).join('');
}
function popularTags(list, excludeTopicTag = '') {
  const tagCounts = counts(list, entry => entry.communityTags || []);
  if (excludeTopicTag) tagCounts.delete(excludeTopicTag);
  const preset = COMMUNITY_PRESET_TAGS.filter(tag => (tagCounts.get(tag) || 0) > 0);
  const rest = [...tagCounts.entries()]
    .filter(([tag]) => !preset.includes(tag))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
  const picked = [...preset, ...rest].slice(0, 8);
  if (filters.tag && !picked.includes(filters.tag)) picked.unshift(filters.tag);
  return picked.map(tag => filterButton('tag', tag, '#' + tag)).join('');
}

function draw(node, markup) {
  if (!node || node._hubMarkup === markup) return;
  const focused = node.contains(document.activeElement) ? document.activeElement : null;
  const scrollEl = node.querySelector?.('.hub-nav-body');
  const scrollTop = scrollEl ? scrollEl.scrollTop : 0;
  node.innerHTML = markup;
  node._hubMarkup = markup;
  if (scrollTop) {
    const nextScrollEl = node.querySelector?.('.hub-nav-body');
    if (nextScrollEl) nextScrollEl.scrollTop = scrollTop;
  }
  const action = focused?.getAttributeNames().find(name => name.startsWith('data-') || name === 'href');
  if (action) {
    [...node.querySelectorAll('button, a, input')].find(el => el.getAttribute(action) === focused.getAttribute(action)
      && el.dataset.value === focused.dataset.value && el.className === focused.className)?.focus({ preventScroll: true });
  }
}

function drawPanel(lead, selector, markup) {
  const panel = lead.querySelector(selector);
  if (!panel) return;
  draw(panel, markup);
  panel.hidden = !markup;
}

function peerOverview() {
  if (filters.sort !== 'peers') return '';
  const focus = filters.peer && resolveDeepLinkEntry(state.codex, filters.peer);
  const peers = focus && zoneOf(focus) === zone ? visibleCommunityLinks(focus).peers : [];
  const title = !filters.peer ? '同串对照' : peers.length
    ? '与《' + esc(focus.title) + '》同串 · 共 ' + (peers.length + 1) + ' 篇' : '这组同串作品暂不可见';
  const note = filters.peer ? '至少一张图的正负面及角色词相同。各自独立署名，按公开时间排列。'
    : '点卡片上的「同串」并排查看同一套提示词的不同作品。同串不代表谁参考了谁。';
  const exit = filters.peer ? filterButton('sort', 'peers', '查看全部同串') : filterButton('sort', 'latest', '返回最新');
  return '<div><h2>' + title + '</h2><small>' + note + '</small></div>' + exit;
}

function zoneFacet(all) {
  if (!zoneEnabled()) return '';
  const locked = !state.allowNsfw;
  const count = name => all.filter(entry => zoneOf(entry) === name).length;
  return '<section class="hub-facet hub-facet-sort hub-zone-facet"><h3>分区</h3><div>' +
    '<button type="button" class="hub-chip ui-press" data-hub-zone="sfw" aria-pressed="false">常规 <em>' + count('sfw') + '</em></button>' +
    '<button type="button" class="hub-chip ui-press hub-zone-nsfw" data-hub-zone="nsfw" aria-pressed="false"' +
      (locked ? ' data-locked title="' + esc(NSFW_LOCKED_MESSAGE) + '">' + LOCK_ICON + 'NSFW' : '>NSFW <em>' + count('nsfw') + '</em>') +
    '</button></div></section>';
}

function mobileZoneChips() {
  if (!zoneEnabled()) return '';
  return '<button type="button" class="hub-chip ui-press" data-hub-zone="sfw" aria-pressed="false">常规</button>' +
    '<button type="button" class="hub-chip ui-press hub-zone-nsfw" data-hub-zone="nsfw" aria-pressed="false"' +
    (state.allowNsfw ? '>' : ' data-locked title="' + esc(NSFW_LOCKED_MESSAGE) + '">' + LOCK_ICON) + 'NSFW</button><i class="hub-mobile-sep" aria-hidden="true"></i>';
}

function renderHub() {
  if (!active || !state.codex) return;
  const nav = $('communityHubNav');
  const lead = $('communityHubLead');
  if (!nav || !lead) return;
  settleZone();
  const all = state.codex.entries.filter(visibleEntry);
  const list = all.filter(entry => zoneOf(entry) === zone);
  const categoryCounts = counts(list, entry => entry.path.slice(0, 1));
  const topic = zone === 'sfw' ? state.codex.topic : null;
  if (filters.topic && filters.topic !== topic?.tag) filters.topic = '';
  // 旧的普通标签链接可能正好指向本期征集，只保留一个入口和选中态。
  if (topic?.tag && filters.tag === topic.tag) {
    filters.topic = topic.tag;
    filters.tag = '';
  }
  const likes = state.codex.communityFeatures?.likes === true;
  if (!likes && filters.sort === 'likes') filters.sort = 'latest';
  const sortChips = sorts.filter(([id]) => id !== 'likes' || likes).map(([id, label]) => filterButton('sort', id, label)).join('');
  const unavailable = isUnavailableCommunity(state.codex);
  const partial = !unavailable && Boolean(state.codex.dataNotice);
  const emptySquare = !unavailable && !partial && !state.codex.entries.some(entry => zoneOf(entry) === zone);
  document.body.classList.toggle('community-unavailable', unavailable);
  document.body.classList.toggle('community-empty-square', emptySquare);
  const navStatus = unavailable ? '<small class="is-unavailable">暂不可用</small>'
    : partial ? '<small class="is-partial">部分可用</small>'
    : zoneEnabled() ? '<small class="hub-zone-name">' + (zone === 'nsfw' ? 'NSFW 区' : '常规区') + '</small>' : '';
  const refined = Object.keys(labels).some(key => Boolean(filters[key]));
  const campaign = topic?.tag ? filterButton('topic', topic.tag, '本期 · #' + topic.tag) : '';
  draw(nav, '<header class="hub-nav-head"><h2>社区绘集</h2>' + navStatus + '</header>' +
    '<div class="hub-nav-body">' +
      zoneFacet(all) + group('流式排序', sortChips, 'sort') +
      '<label class="hub-params set-row" title="仅显示含原图生成参数的作品（含重绘、放大），可与其他筛选组合">' +
        '<span aria-hidden="true">✦</span>仅看含原图参数' +
        '<span class="switch live"><input type="checkbox" role="switch" data-hub-filter="params"><i></i></span>' +
      '</label>' +
      group('内容分类', categoryTree(list.length, categoryCounts), 'categories') +
      group('模型', modelFilters(list)) + group('话题标签', campaign + popularTags(list, topic?.tag)) +
      group('常见画师', popular(list, 'artist', names)) + group('活跃创作者', popularAuthors(list)) +
    '</div>' +
    '<footer class="hub-nav-foot"><button type="button" class="hub-mine ui-press" data-my-submissions-open><span>我的投稿</span><span class="hub-mine-arrow" aria-hidden="true">↗</span></button></footer>');
  const picks = list.filter(e => e.featured && e.image).sort((a,b) => a.id.localeCompare(b.id));
  const featured = picks.length ? picks[Math.floor(Date.now() / 86400000) % picks.length] : null;
  const activeFilters = Object.keys(labels).filter(key => filters[key] && key !== 'author').map(key => esc(key === 'model' ? modelFilterLabel(filters.model) : filters[key]));
  if (filters.params) activeFilters.push('含原图参数');
  const creatorAll = filters.author ? all.filter(e => communityAuthorKey(e) === filters.author) : [];
  const creator = creatorAll.filter(entry => zoneOf(entry) === zone);
  const urls = [...new Set(creatorAll.map(entry => safeHttpUrl(entry.authorUrl)).filter(Boolean))];
  const mobileCategories = ['', ...COMMUNITY_CATEGORIES].map(name =>
    '<button type="button" class="hub-chip hub-mobile-cat ui-press" data-hub-filter="category" data-value="' + esc(name) +
    '" aria-pressed="false"><span>' + esc(name || '全部') +
    '</span><em>' + (name ? categoryCounts.get(name) || 0 : list.length) + '</em></button>').join('');
  const mobileSortEl = $('communityMobileSort');
  const mobileCatsEl = $('communityMobileCats');
  draw(mobileSortEl, mobileZoneChips() + sortChips);
  draw(mobileCatsEl, mobileCategories);
  syncMobileScrollFade(mobileSortEl);
  syncMobileScrollFade(mobileCatsEl);
  lead.querySelector('[data-hub-drawer]').setAttribute('aria-expanded', String(!$('sidebar').classList.contains('closed')));
  let creatorMarkup = '', topicMarkup = '', spotlightMarkup = '';
  if (creatorAll.length) {
    const sample = creator[0] || creatorAll[0];
    const isAccount = Boolean(sample.authorUid);
    const displayName = sample.author || '匿名';
    const showUid = isAccount && !isDefaultDisplayName(displayName, sample.authorUid);
    const liked = likes ? ' · 累计喜欢 ' + creator.reduce((sum, item) => sum + item.likeCount, 0) : '';
    const received = receivedWorks(creator).size;
    const viewTabs = '<div class="hub-creator-views" role="group" aria-label="作者作品与返图">' +
      '<button type="button" class="hub-chip ui-press" data-hub-received="0" aria-pressed="' + !filters.received + '">发布的作品</button>' +
      '<button type="button" class="hub-chip ui-press" data-hub-received="1" aria-pressed="' + filters.received + '">收到的返图 ' + received + '</button></div>';
    const profileUrl = isAccount ? safeHttpUrl(sample.authorUrl) : (urls.length === 1 ? urls[0] : '');
    const countCopy = (isAccount ? '' : '历史署名 · ') + (zone === 'nsfw' ? '在 NSFW 区公开 ' : '已公开 ') + creator.length + ' 组作品' + liked;
    // 另一区的作品只给出入口，不混进来。常规区里没开 NSFW 时 all 里本来就没有 NSFW 作品。
    const otherZone = zone === 'nsfw' ? 'sfw' : 'nsfw';
    const other = zoneEnabled() ? creatorAll.length - creator.length : 0;
    const cross = other ? '<button type="button" class="hub-chip ui-press hub-cross' + (otherZone === 'nsfw' ? ' is-to-nsfw' : '') +
      '" data-hub-zone="' + otherZone + '" data-keep-author>TA 在' + (otherZone === 'nsfw' ? ' NSFW 区' : '常规区') + '还有 ' + other + ' 组 →</button>' : '';
    creatorMarkup = creatorAvatarHtml(sample, 'hub-avatar') + '<div><div class="hub-creator-head"><h2>' + esc(displayName) +
      '</h2>' + (showUid ? '<span class="hub-creator-uid">#' + sample.authorUid + '</span>' : '') +
      '</div><small>' + countCopy + '</small></div><div class="hub-creator-tools">' + cross +
      (profileUrl ? '<a class="hub-chip ui-press" href="' + esc(profileUrl) + '" target="_blank" rel="noopener">创作者主页 ↗</a>' : '') +
      '<button type="button" class="hub-chip ui-press" data-hub-reset>返回全部作品</button></div>' + viewTabs;
  } else if (topic?.tag && topic.title && filters.sort !== 'peers') {
    const participating = list.filter(entry => entry.communityTags?.includes(topic.tag)).length;
    topicMarkup = '<div class="hub-topic-copy"><strong class="hub-topic-pill">#本期征集' +
      (topic.tag === topic.title ? '' : ' · ' + esc(topic.tag)) + '</strong><b>' + esc(topic.title) + '</b><small>已有 ' +
      participating + ' 组作品参与</small></div><div class="hub-topic-tools">' + filterButton('topic', topic.tag, '只看本期作品') +
      '<button type="button" class="hub-primary ui-press" data-hub-join>＋ 参与本期投稿</button></div>';
  }
  if (featured && (!filters.params || hasVerifiedParams(featured)) && !refined && !state.query && !state.activePath?.length && filters.sort === 'latest') {
    const cover = safeHttpUrl(featured.image);
    const coverPrompts = lightboxImagePrompts(featured, featured.images, featured.coverIndex || 0);
    const credit = safeHttpUrl(featured.authorUrl);
    const featuredAuthorKey = communityAuthorKey(featured);
    const coverParams = featured.images?.[featured.coverIndex || 0]?.params;
    const verified = coverParams?.verified === true;
    const paramFeature = coverParams?.derived === 'inpaint' ? '重绘原图含参数'
      : coverParams?.derived === 'upscale' ? '放大原图含参数' : '原图含生成参数';
    const features = [featured.model, verified && paramFeature,
      featured.perImagePrompts && featured.images?.length > 1 && featured.images.length + ' 张套图逐图留参'].filter(Boolean);
    spotlightMarkup = '<button type="button" class="hub-spot-image" data-hub-open="' + esc(featured.id) + '">' +
      (cover ? '<img src="' + esc(cover) + '" alt="' + esc(featured.title) + '">' : '') + '<b>精选</b></button><div class="hub-spot-copy">' +
      '<small><strong><span lang="en" class="hub-spot-en">TODAY · COMMUNITY PICK · </span>' + (zone === 'nsfw' ? '今日 NSFW 精选' : '今日共创精选') + '</strong>' + features.map(s => '<span>' + esc(s) + '</span>').join('') + '</small><h2>' + esc(featured.title) + '</h2>' +
      (coverPrompts.tags ? '<p><span>' + esc(coverPrompts.tags) + '</span></p>' : '') + '<footer><div class="hub-spot-author">' +
      (featured.author && featuredAuthorKey ? '<button type="button" class="hub-author-chip ui-press" data-hub-filter="author" data-value="' + esc(featuredAuthorKey) +
        '">' + creatorAvatarHtml(featured, 'hub-chip-avatar') + '<span>' + esc(featured.author) + '</span></button>' : '<span>匿名投稿</span>') +
      (credit ? '<a href="' + esc(credit) + '" target="_blank" rel="noopener">主页 ↗</a>' : '') +
      '</div><div class="hub-spot-tools">' + (coverPrompts.tags ? '<button type="button" class="hub-chip ui-press" data-hub-copy="' + esc(featured.id) + '">复制提示词</button>' : '') +
      '<button type="button" class="hub-primary ui-press" data-hub-open="' + esc(featured.id) + '">' +
      (verified ? '拆解与原图' : '查看详情') + '</button></div></footer></div>';
  }
  drawPanel(lead, '.hub-creator', creatorMarkup);
  drawPanel(lead, '.hub-peer-overview', peerOverview());
  drawPanel(lead, '.hub-topic', topicMarkup);
  drawPanel(lead, '.hub-spotlight', spotlightMarkup);
  drawPanel(lead, '.hub-active', activeFilters.length || (filters.author && !creatorAll.length) ? activeFilters.join(' / ') +
    '<button type="button" class="hub-chip ui-press" data-hub-reset>清除筛选</button>' : '');
  let notice = '';
  if (unavailable) {
    const returnTarget = returnBook();
    const reason = state.codex.dataNotice || '共创内容暂时无法更新，请稍后重试。';
    notice = '<div class="hub-state-emblem is-danger" aria-hidden="true">' + HUB_OFFLINE_ICON + '</div>' +
      '<span class="hub-state-kicker"><i aria-hidden="true"></i>社区绘集 · 暂不可用</span>' +
      '<h2 class="hub-state-title">共创内容暂时无法加载</h2>' +
      '<p class="hub-state-desc">' + esc(reason) + '</p>' +
      '<p class="hub-state-hint">可能是网络波动或共创服务短暂繁忙，其它常规法典仍可照常浏览。</p>' +
      '<div class="hub-state-actions">' +
        '<button type="button" class="hub-primary hub-state-btn ui-press" data-hub-retry>' + HUB_RETRY_ICON + '<span>重新加载</span></button>' +
        (returnTarget.meta ? '<button type="button" class="hub-chip hub-state-btn ui-press" data-hub-return-atlas>返回法典库</button>' : '') +
      '</div>';
  } else if (partial) {
    notice = '<div class="hub-notice-copy">' +
        '<span class="hub-notice-ico" aria-hidden="true">' + HUB_WARN_ICON + '</span>' +
        '<div class="hub-notice-text"><strong>部分共创内容暂未加载</strong><span>' + esc(state.codex.dataNotice) + '</span></div>' +
      '</div>' +
      '<button type="button" class="hub-chip hub-notice-retry ui-press" data-hub-retry>' + HUB_RETRY_ICON + '<span>重试</span></button>';
  } else if (emptySquare) {
    notice = '<div class="hub-state-emblem is-accent" aria-hidden="true">' + HUB_EMPTY_ICON + '</div>' +
      (zone === 'nsfw' ? '<h2 class="hub-state-title">NSFW 区还没有公开作品</h2>' +
        '<p class="hub-state-desc">NSFW 区只收登录账号的投稿。</p>'
        : '<h2 class="hub-state-title">广场还没有公开作品</h2>' +
        '<p class="hub-state-desc">还没有可展示的共创作品，欢迎分享你的第一组提示词与例图。</p>') +
      '<div class="hub-state-actions">' +
        '<button type="button" class="hub-primary hub-state-btn ui-press" data-open-submit>＋ 投第一组作品</button>' +
      '</div>';
  }
  const noticePanel = lead.querySelector('.hub-notice');
  if (noticePanel) {
    noticePanel.classList.toggle('is-unavailable', unavailable);
    noticePanel.classList.toggle('is-partial', partial);
    noticePanel.classList.toggle('is-empty', emptySquare);
    if (unavailable) noticePanel.setAttribute('role', 'alert');
    else if (partial) noticePanel.setAttribute('role', 'status');
    else noticePanel.removeAttribute('role');
  }
  drawPanel(lead, '.hub-notice', notice);
  // 筛选只更新按下状态，让指针回弹、Tab 焦点和手机横向滚动都留在原控件。
  nav.querySelector('[data-hub-filter="params"]').checked = filters.params;
  const tree = $('hubCategoryTree');
  if (tree.querySelector('[data-hub-expand]').getAttribute('aria-expanded') !== String(categoriesExpanded)) {
    setTreeBranchExpanded(tree, categoriesExpanded, { animate: false });
  }
  for (const region of [nav, lead]) {
    for (const el of region.querySelectorAll('[data-hub-filter][aria-pressed]')) {
      const key = el.dataset.hubFilter;
      const pressed = String(filters[key] === el.dataset.value);
      if (el.getAttribute('aria-pressed') !== pressed) el.setAttribute('aria-pressed', pressed);
    }
    for (const el of region.querySelectorAll('[data-hub-zone][aria-pressed]')) {
      const pressed = String(el.dataset.hubZone === zone);
      if (el.getAttribute('aria-pressed') !== pressed) el.setAttribute('aria-pressed', pressed);
    }
  }
}

function placeModeIndicator() {
  const rail = $('communityModeRail');
  const selected = $(active ? 'communityHubEntry' : 'codexBtn');
  if (!rail || !selected?.offsetWidth) return;
  rail.style.setProperty('--mode-left', selected.offsetLeft + 'px');
  rail.style.setProperty('--mode-width', selected.offsetWidth + 'px');
  rail.dataset.ready = '';
}

function returnBook() {
  const remembered = previousBook && findCodexMeta(previousBook.route.codex);
  if (remembered && !isCodexLocked(remembered)) return { meta: remembered, ...previousBook };
  const meta = state.codexes.find(book => book.id !== 'community' && !isCodexLocked(book));
  return { meta, route: { codex: meta?.id }, scroll: 0 };
}

function showView(value) {
  const modeChanged = active !== value;
  active = value;
  if (modeChanged && active) categoriesExpanded = Boolean(filters.category);
  document.body.classList.toggle('community-view', active);
  $('communityHubEntry')?.setAttribute('aria-pressed', String(active));
  const atlas = $('codexBtn');
  const label = $('communityAtlasBack');
  if (label) {
    const { meta } = returnBook();
    label.textContent = meta?.selectorTitle || meta?.title || '法典库';
    label.hidden = !active;
  }
  if (atlas) {
    atlas.setAttribute('aria-pressed', String(!active));
    const title = active ? label?.textContent : state.favoritesView ? '我的收藏' : state.siteSearchView ? '全站搜索'
      : state.codex?.selectorTitle || state.codex?.title;
    atlas.setAttribute('aria-label', active ? '返回法典库：' + (title || '法典库') : '选择法典');
    atlas.title = title || '法典库';
    const compact = $('communityAtlasCompact');
    if (compact) compact.textContent = (title || '法典库').replace(/NovelAI\s*/ig, '').replace(/^v(?=\d)/, 'V').replace(/(画师)词典$/, '$1');
  }
  // 常规换书由 ResizeObserver 跟随最终宽度；同宽切换模式也要移动高亮。
  if (modeChanged) requestAnimationFrame(placeModeIndicator);
  for (const id of ['communityHubLead', 'communityHubNav']) if ($(id)) $(id).hidden = !active;
  if (active) renderHub();
  else document.body.classList.remove('community-unavailable', 'community-empty-square', 'community-zone-nsfw');
}

async function browse() {
  if (!active && state.codex && !state.favoritesView && !state.siteSearchView) {
    previousBook = { route: captureAtlasRoute(''), scroll: window.scrollY };
  }
  await actions.loadCodex('community', { historyMode: 'push' });
}
function compose(detail) { document.dispatchEvent(new CustomEvent('community:compose', { detail })); }

// 换区：保留排序和分类；模型、画师、话题是按区算的，清掉。从创作者页跨区时保留作者。
function setZone(next, { keepAuthor = false, focus = false } = {}) {
  if (!active || !zoneEnabled() || (next === 'nsfw' && !state.allowNsfw)) return;
  if (next !== zone) {
    zone = next;
    filters = { ...filters, tag: '', model: '', artist: '', topic: '', peer: '', author: keepAuthor ? filters.author : '',
      received: keepAuthor && filters.received };
  }
  renderHub();
  actions.applyFilter({ resetScroll: true });
  actions.syncUrlState?.({ historyMode: 'replace', transition: 'filter' });
  if (focus && (document.activeElement === document.body || !document.activeElement?.isConnected)) {
    [...document.querySelectorAll('[data-hub-zone][aria-pressed=true]')]
      .find(button => button.offsetWidth && !button.closest('.sidebar.closed'))?.focus({ preventScroll: true });
  }
}

function requestZone(el) {
  const next = el.dataset.hubZone === 'nsfw' ? 'nsfw' : 'sfw';
  const options = { keepAuthor: el.hasAttribute('data-keep-author'), focus: document.activeElement === el };
  if (next === 'nsfw' && !state.allowNsfw) {
    document.dispatchEvent(new CustomEvent('atlas:request-nsfw', { detail: { trigger: el, onGranted: () => setZone('nsfw', options) } }));
    return;
  }
  setZone(next, options);
}

function comparePeers(entry) {
  if (state.lightbox.entry) closeLightbox({ historyMode: 'replace', immediate: true });
  const hubZone = zoneOf(entry);
  const hubPeer = entry.communityId;
  // 收藏、全站搜索和带查询的绘集需要退出原来的搜索上下文，避免只留下组内的一张图。
  if (!active || state.query || state.searchFilterValues?.length || state.activePath?.length) {
    return actions.loadCodex('community', { historyMode: 'push', transition: 'none',
      urlState: { codex: 'community', hubSort: 'peers', hubPeer, hubZone, q: '', path: [] } });
  }
  filters = { ...initialFilters(), sort: 'peers', peer: hubPeer };
  zone = hubZone;
  actions.applyFilter({ resetScroll: true });
  actions.syncUrlState?.({ historyMode: 'push', transition: 'filter' });
  revealMobileChip($('communityMobileSort')?.querySelector('[data-value="peers"]'));
}

// 卡片可能来自已打开的收藏或搜索快照。点击时重新核对关联、分区和屏蔽。
async function followWorkLink(el) {
  const host = el.closest('.hub-card')?._entry || lightboxContext?.entry;
  if (!host?.communityId || !visibleEntry(host)) return;
  const { sources, returns, peers } = visibleCommunityLinks(host);
  if (el.hasAttribute('data-hub-peer')) {
    if (peers.length && el.dataset.hubPeer === host.communityId) return comparePeers(host);
    return;
  }
  if (el.hasAttribute('data-hub-related')) {
    const id = el.dataset.hubRelated;
    if ([...sources, ...returns, ...peers].some(item => item.communityId === id)) return actions.openEntry(id);
    return;
  }
  const showSources = el.hasAttribute('data-hub-sources');
  const id = showSources ? el.dataset.hubSources : el.dataset.hubReturns;
  if (id !== host.communityId || !(showSources ? sources : returns).length) return;
  if (!el.closest('#lightbox')) {
    if (!await actions.openEntry(id)) return;
    // 开灯箱会在下一任务把焦点移给关闭按钮，等它完成再定位到指定区块。
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  requestAnimationFrame(() => {
    if (state.lightbox.entry?.communityId !== id) return;
    const section = $(showSources ? 'hubRelatedSources' : 'hubRelatedReturns');
    const target = section?.querySelector('button');
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  });
}

async function hubClick(event) {
  const el = event.target.closest?.('button, a, input[data-hub-filter]');
  if (!el) return;
  if (el.hasAttribute('data-hub-expand')) {
    categoriesExpanded = !categoriesExpanded;
    setTreeBranchExpanded($('hubCategoryTree'), categoriesExpanded);
    return;
  }
  if (el.id === 'communityHubEntry' || el.hasAttribute('data-hub-retry')) {
    if (el.getAttribute('aria-busy') === 'true' || (el.id === 'communityHubEntry' && active)) return;
    const retrying = el.hasAttribute('data-hub-retry');
    setButtonBusy(el, true);
    try {
      await (el.id === 'communityHubEntry' ? browse() : actions.refresh());
      if (retrying && active && isUnavailableCommunity(state.codex)) {
        toast('仍然无法连接共创服务，请稍后再试', '!');
      }
    } finally { setButtonBusy(el, false); }
    return;
  }
  if (el.hasAttribute('data-hub-return-atlas')) {
    document.dispatchEvent(new CustomEvent('community:return-atlas'));
    return;
  }
  if (el.hasAttribute('data-hub-zone')) return requestZone(el);
  if (el.matches('[data-hub-related],[data-hub-peer],[data-hub-sources],[data-hub-returns]')) return followWorkLink(el);
  if (el.hasAttribute('data-hub-expand-links')) {
    const key = el.dataset.hubExpandLinks;
    if (!lightboxContext?.entry?.communityId || !['returns', 'peers'].includes(key)) return;
    const region = el.closest('section');
    const visible = region.querySelectorAll('[data-hub-related]').length;
    if (expandedLinks.has(key)) expandedLinks.delete(key);
    else expandedLinks.add(key);
    paintWorkDetail(lightboxContext.entry);
    const next = $('communityRelatedGallery').querySelector('[data-hub-expand-links="' + key + '"]');
    const added = next?.closest('section')?.querySelectorAll('[data-hub-related]')[visible];
    (added || next)?.focus({ preventScroll: true });
    return;
  }
  if (el.hasAttribute('data-hub-open')) return actions.openEntry(el.dataset.hubOpen);
  if (el.hasAttribute('data-hub-copy')) {
    const entry = state.codex?.entries.find(item => item.id === el.dataset.hubCopy);
    if (visibleEntry(entry)) {
      const prompts = lightboxImagePrompts(entry, entry.images, entry.coverIndex || 0);
      return copyEntry({ ...entry, ...prompts }, el);
    }
    return;
  }
  const hadFocus = document.activeElement === el;
  let pushHistory = false;
  if (el.hasAttribute('data-hub-received')) {
    if (!filters.author) return;
    const received = el.dataset.hubReceived === '1';
    if (received === filters.received) return;
    filters = { ...initialFilters(), received, author: filters.author };
    pushHistory = true;
  } else if (el.hasAttribute('data-hub-filter')) {
    const key = el.dataset.hubFilter;
    if (!Object.hasOwn(filters, key)) return;
    const fromDetail = key === 'author' && Boolean(el.closest('#communityCreditLine'));
    if (fromDetail) closeLightbox({ historyMode: 'replace', immediate: true });
    const authorLink = key === 'author' && !el.closest('#communityHubNav');
    if (key === 'author' && (!active || state.query || state.searchFilterValues?.length || state.activePath?.length)) await browse();
    const val = el.dataset.value || '';
    if (key === 'params') filters.params = el.checked;
    else if (key === 'category') {
      filters.category = filters.category === val ? '' : val;
      if (val || el.closest('#hubCategoryTree')) {
        categoriesExpanded = true;
        setTreeBranchExpanded($('hubCategoryTree'), true);
      }
    } else if (key === 'sort') {
      filters.peer = '';
      filters.sort = val;
      if (val === 'random') seed = Math.random() * 0xffffffff >>> 0;
    }
    else if (key === 'author' && (authorLink || filters.author !== val)) { filters = { ...initialFilters(), author: val }; pushHistory = true; }
    else {
      filters[key] = filters[key] === val ? '' : val;
      if (key === 'author') filters.received = false;
    }
  } else if (el.hasAttribute('data-hub-reset')) { pushHistory = Boolean(filters.author); filters = initialFilters(); }
  else if (el.hasAttribute('data-hub-join')) {
    if (state.codex?.topic?.tag) return compose({ trigger: el, topic: state.codex.topic.tag });
    return;
  } else if (el.hasAttribute('data-hub-drawer')) return $('menuBtn')?.click();
  else return;
  renderHub();
  revealMobileChip(el);
  actions.applyFilter({ resetScroll: true });
  actions.syncUrlState?.({ historyMode: pushHistory ? 'push' : 'replace', transition: 'filter' });
  if (hadFocus && !el.isConnected && document.activeElement === document.body) {
    const next = $('communityHubLead').querySelector('.hub-creator [data-hub-reset]') ||
      [...document.querySelectorAll('[data-hub-filter="sort"][aria-pressed=true]')].find(button => button.offsetWidth && !button.closest('.sidebar.closed')) ||
      $('communityHubEntry');
    next?.focus({preventScroll:true});
  }
}

export function initCommunityHub(options) {
  if (actions) return;
  actions = options;
  initWorkStats();
  const rail = $('communityModeRail');
  if (rail) {
    const observer = new ResizeObserver(placeModeIndicator);
    for (const element of [rail, $('codexBtn'), $('communityHubEntry')]) {
      if (element) observer.observe(element, { box: 'border-box' });
    }
    window.addEventListener('resize', placeModeIndicator);
    placeModeIndicator();
  }
  document.addEventListener('community:return-atlas', async () => {
    if (!active) return;
    const target = returnBook();
    if (!target.meta) return;
    await actions.loadCodex(target.meta.id, {
      urlState: target.route, historyMode: 'push',
      onViewRendered: () => {
        if (state.codex?.id === target.meta.id) window.scrollTo({ top: target.scroll, behavior: 'instant' });
      },
    });
  });
  document.addEventListener('atlas:community-view', e => showView(e.detail.active));
  document.addEventListener('click', event => { void hubClick(event).catch(() => toast('暂时无法打开共创内容', '!')); });
  document.addEventListener('community:updated', event => {
    renderHub();
    if (!event?.detail?.likesOnly && lightboxContext) void updateReturns(lightboxContext, true);
  });
  document.addEventListener('community:owner-changed', () => { void actions.refresh({ afterCurrent: true }); });
  document.addEventListener('community:like-changed', ({ detail }) => {
    if (!active) return;
    // 点赞时就地保留当前卡片、焦点与滚动位置，不在指针下方重排整列；重选排序或刷新时按新赞数重排。
    if (filters.author && filters.author === communityAuthorKey(detail)) renderHub();
  });
  document.addEventListener('lightbox:rendered', event => { void updateReturns(event.detail); });
  // 打开某一篇（分享链接、返图、收藏）时切到它所在的分区，列表和上一张 / 下一张跟着换。
  document.addEventListener('community:before-open', ({ detail }) => {
    const entry = detail?.entry;
    if (!active || !entry?.communityId || !zoneEnabled()) return;
    const next = zoneOf(entry);
    if (next === zone || (next === 'nsfw' && !state.allowNsfw)) return;
    zone = next;
    const author = filters.author === communityAuthorKey(entry) ? filters.author : '';
    filters = { ...filters, tag: '', model: '', artist: '', topic: '', peer: '', author, received: Boolean(author && filters.received) };
    renderHub();
    actions.applyFilter({ resetScroll: true });
  });
  document.addEventListener('community:clear-detail', clearReturns);
  // 画师资料会独立重画（如从收藏进入后异步加载完成），保留返图区域和请求。
  returnSection = $('communityReturns');
  setStyleUiActions({ onProfileRendered: entry => {
    if (lightboxContext && entry === lightboxContext.entry) void updateReturns(lightboxContext);
  } });
  $('communityReturnAction')?.addEventListener('click', composeReturn);
  returnSection?.addEventListener('click', event => {
    if (event.target.closest('[data-return-nsfw]')) {
      returnNsfwOpen = !returnNsfwOpen;
      paintReturnTiles();
      returnSection.querySelector('[data-return-nsfw]')?.focus({ preventScroll: true });
      return;
    }
    if (!event.target.closest('[data-expand-returns]')) return;
    const oldCount = returnSection.querySelectorAll('[data-hub-open]').length;
    returnsExpanded = !returnsExpanded;
    paintReturnTiles();
    const focus = returnsExpanded ? returnSection.querySelectorAll('[data-hub-open]')[oldCount] : returnSection.querySelector('[data-expand-returns]');
    focus?.focus({ preventScroll: true });
  });
  $('communityRemixBtn')?.addEventListener('click', composeReturn);
  document.addEventListener('community:card-source', event => styleSourceRibbon(event.detail));
  const refreshDetailAccess = event => {
    for (const node of state.nodes.values()) {
      const foot = node._entry?.communityId && node.querySelector('.card-foot');
      if (foot) paintCommunityLinks(foot, node._entry);
    }
    for (const node of document.querySelectorAll('.hub-source-ribbon')) {
      const item = node.closest('.card')?._entry;
      if (item?.refEntry) styleSourceRibbon({ node, item, refEntry: item.refEntry });
    }
    if (lightboxContext) {
      const context = lightboxContext;
      // 屏蔽或分级收回时同步撤下旧图，再查询当前可见范围；刚开启 NSFW 时留着旧图直接重查。
      if (!event?.detail?.granted) clearReturns();
      void updateReturns(context);
    }
  };
  document.addEventListener('community:detail-access', refreshDetailAccess);
  subscribeContentBlocking(refreshDetailAccess);
  const refresh = () => {
    if (!document.hidden && lightboxContext) void updateReturns(lightboxContext, true);
  };
  document.addEventListener('visibilitychange', refresh);
  window.setInterval(refresh, 60_000);
}

function sourceBook(ref) {
  const meta = ref && findCodexMeta(ref.codexId);
  return meta && meta.id !== 'community' && !isCodexLocked(meta) ? meta : null;
}

function allowedSource(source, meta, ref) {
  const entry = resolveDeepLinkEntry(source, ref.entryId);
  return entry && !isCodexLocked(meta) && visibleEntry({ ...entry, _srcCodexId: meta.id }) ? entry : null;
}

function styleSourceRibbon({ node, item, refEntry }) {
  const meta = sourceBook(refEntry);
  const label = '↩ 法典返图';
  node.textContent = meta ? '↩ 返图自《' + (meta.selectorTitle || meta.title) + '》' : label;
  node.disabled = !meta;
  node.removeAttribute('title');
  node.onclick = null;
  if (!meta) return;
  const available = () => node.isConnected && visibleEntry(item) && sourceBook(refEntry);
  node.onclick = async event => {
    event.stopPropagation();
    if (!available()) return;
    try {
      const original = allowedSource(await fetchCodex(meta), meta, refEntry);
      if (!available() || !original) { node.textContent = label; node.disabled = true; return; }
      await openRecentEntry({ codexId: meta.id, entryId: original.id, path: original.path });
    } catch { toast('暂时读不到来源词条', '!'); }
  };
  // 冷开广场只展示已解锁的书名，不为一面卡片预载整本书。
  const cached = state.codexCache.get(meta.id);
  if (cached) void cached.then(source => {
    if (!available()) return;
    const original = allowedSource(source, meta, refEntry);
    node.textContent = original ? '↩ 返图自《' + original.title + '》' : label;
    node.disabled = !original;
  }).catch(() => {});
}

function paintCommunityCredit(entry, index) {
  const box = $('communityCreditLine');
  const metaEl = $('communityMetaLine');
  const show = Boolean(entry?.communityId);
  if (box) {
    box.hidden = !show;
    box.replaceChildren();
  }
  if (metaEl) {
    metaEl.hidden = true;
    metaEl.textContent = '';
  }
  if (!show) return;
  const name = entry.author || '匿名';
  const authorKey = communityAuthorKey(entry);
  const home = safeHttpUrl(entry.authorUrl);
  const image = entry.images?.[index];
  const byline = entry.author && authorKey
    ? '<button type="button" class="hub-detail-author" data-hub-filter="author" data-value="' + esc(authorKey) + '">' +
      creatorAvatarHtml(entry, 'hub-chip-avatar') + '<span>' + esc(name) + '</span></button>' : '<span>匿名投稿</span>';
  const model = image ? image.model : entry.model;
  const meta = [entry.path?.at(-1), model && image?.modelBy === 'author' ? model + '（作者填写）' : model, image?.checkpoint];
  const published = Number(entry.firstPublishedAt);
  const fromProduction = entry.catalogSource === 'production-public';
  const date = published || (fromProduction && Number(entry.createdAt));
  if (date > 0 && Number.isFinite(new Date(date).getTime())) {
    meta.push(new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(date) + (published ? ' 公开' : ' 投稿'));
  }
  if (fromProduction) meta.push('正式站公开作品');
  const metaText = meta.filter(Boolean).join(' · ');
  // 顶栏左侧只留作者身份与主页链接，不再把分类/模型/日期塞进同一行截断；元信息沉到标题下方与序号合一。
  if (box) {
    box.innerHTML = byline + (home ? '<a href="' + esc(home) + '" target="_blank" rel="noopener">主页 ↗</a>' : '');
  }
  if (metaEl && metaText) {
    metaEl.textContent = metaText;
    metaEl.hidden = false;
  }
}

function isArtistReturnEntry({ entry, codexId }) {
  return codexId === STYLE_CODEX_ID && !entry.communityId && (entry._srcPath || entry.path)?.[0] === SINGLE_ROOT;
}

// 缺少画风资料的单画师也可返图。只用原书单画师目录里的明确 artist 标签合并同名来源。
function ungroupedSpecimens(entry, book) {
  if (book?.id !== STYLE_CODEX_ID) return [entry];
  const tags = promptArtists(entry.tags);
  if (tags.length !== 1) return [entry];
  if (!singleArtistsByBook.has(book)) {
    const byName = new Map();
    for (const row of book.entries) {
      if (row.path?.[0] !== SINGLE_ROOT) continue;
      const names = promptArtists(row.tags);
      if (names.length !== 1) continue;
      const name = names[0].name;
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(row);
    }
    singleArtistsByBook.set(book, byName);
  }
  return singleArtistsByBook.get(book).get(tags[0].name) || [entry];
}

function returnSourceIds(entry, book) {
  const original = styleBookEntry(entry.id) || entry;
  const known = specimensOf(artistOf(original));
  const specimens = known.length ? known : ungroupedSpecimens(original, book);
  return [...new Set(specimens.filter(row => visibleEntry({ ...row, _srcCodexId: STYLE_CODEX_ID })).map(row => row.id))].sort();
}

function placeReturnSection() {
  const next = $('artistProfile')?.querySelector('[data-ap-near]');
  if (next) {
    if (returnSection.nextElementSibling !== next) next.before(returnSection);
  } else {
    const column = $('lightboxInfo')?.querySelector('.lightbox-column-main');
    if (column && returnSection.parentElement !== column) column.append(returnSection);
  }
}

// nsfwTiles：常规词条下的 NSFW 返图，收成一行，点开才排出来。没开 NSFW 时请求结果里本来就没有。
function paintReturnTiles(tiles = returnTiles, nsfwTiles = returnNsfwTiles) {
  returnTiles = tiles;
  returnNsfwTiles = nsfwTiles;
  const label = returnSection.querySelector('.section-label');
  const strip = returnSection.querySelector('.artist-strip');
  const fold = returnSection.querySelector('.hub-return-nsfw');
  label.hidden = !returnTiles.length && !returnNsfwTiles.length;
  strip.hidden = !returnTiles.length;
  label.querySelector('.artist-strip-count').textContent = String(returnTiles.length);
  draw(strip, artistStripContents(returnTiles, returnsExpanded, 'data-expand-returns'));
  if (!fold) return;
  fold.hidden = !returnNsfwTiles.length;
  draw(fold, returnNsfwTiles.length ? '<button type="button" class="hub-return-fold ui-press" data-return-nsfw aria-expanded="' +
    returnNsfwOpen + '"><span>另有 ' + returnNsfwTiles.length + ' 组 NSFW 返图 <small>来自「NSFW 区」</small></span><b>' +
    (returnNsfwOpen ? '收起' : '展开') + '</b></button>' +
    (returnNsfwOpen ? '<div class="artist-strip hub-return-nsfw-strip">' + returnNsfwTiles.join('') + '</div>' : '') : '');
}

// 法典返图继续使用原来的查询与入口。绘集互引只读同一份公开快照，不另发请求。
const expandedLinks = new Set();
function paintWorkDetail(entry) {
  const bar = $('communityRelatedLinks');
  const gallery = $('communityRelatedGallery');
  if (!bar || !gallery) return;
  if (!entry?.communityId) {
    draw(bar, '');
    draw(gallery, '');
    bar.hidden = gallery.hidden = true;
    return;
  }
  const { sources, returns, peers } = visibleCommunityLinks(entry);
  const id = esc(entry.communityId);
  const link = item => {
    const label = esc(linkLabel(item));
    return '<button type="button" class="hub-detail-source ui-press" data-hub-related="' +
      esc(item.communityId) + '" title="' + label + '">' + label + '</button>';
  };
  const action = (key, text) => '<button type="button" class="hub-detail-source ui-press" data-hub-' + key + '="' +
    id + '">' + text + '</button>';
  const compare = peers.length ? action('peer', '同串对照 ' + (peers.length + 1)) : '';
  const links = (sources.length ? link(sources[0]) : '') +
    (sources.length > 1 ? action('sources', '全部来源 ' + sources.length + ' ↓') : '') +
    (returns.length ? action('returns', returns.length + ' 篇返图 ↓') : '') + compare;
  draw(bar, links);
  bar.hidden = !links;
  const tile = item => {
    const src = safeHttpUrl(item.image);
    const author = esc(item.author || '匿名');
    const title = esc(item.title);
    return '<button type="button" class="artist-tile ui-press" data-hub-related="' + esc(item.communityId) +
      '" title="' + title + ' · ' + author + '"><span class="artist-tile-img">' +
      (src ? '<img loading="lazy" decoding="async" src="' + esc(src) + '" alt="">' : '') +
      '</span><span class="artist-tile-name">' + title + '</span><span class="artist-tile-name">' + author + '</span></button>';
  };
  const strip = (key, label, items) => {
    if (!items.length) return '';
    const peer = key === 'peers';
    const sectionId = peer ? 'hubRelatedPeers' : 'hubRelatedReturns';
    return '<section id="' + sectionId + '"><div class="section-head"><div class="section-label">' + label +
      ' <span class="artist-strip-count">' + items.length + '</span></div></div>' +
      (peer ? '<small>至少一张图的正负面和角色词相同，各自独立署名。</small>' : '') +
      '<div class="artist-strip">' + artistStripContents(items.map(tile), expandedLinks.has(key), 'data-hub-expand-links="' + key + '"') +
      '</div></section>';
  };
  const markup = (sources.length > 1 ? '<section id="hubRelatedSources"><div class="section-label">参考来源</div>' +
    sources.map(link).join('') + '</section>' : '') +
    strip('returns', '社区返图', returns) + strip('peers', '使用相同提示词的其他作品', peers);
  draw(gallery, markup);
  gallery.hidden = !markup;
}

function clearReturns() {
  lightboxContext = null;
  loadedReturnKey = '';
  returnsRequest?.abort();
  returnsRequest = null;
  returnTiles = [];
  returnNsfwTiles = [];
  returnsExpanded = false;
  returnNsfwOpen = false;
  if (returnSection) { returnSection.hidden = true; paintReturnTiles(); }
  const source = $('communityDetailSource');
  if (source) { source.hidden = true; source.replaceChildren(); }
  if ($('communityRemixBar')) $('communityRemixBar').hidden = true;
  expandedLinks.clear();
  paintWorkDetail(null);
  paintCommunityCredit(null);
  $('lightbox')?.classList.remove('is-community-detail');
}

function composeReturn(event) {
  if (!lightboxContext) return;
  const { entry, prompts, codexId } = lightboxContext;
  if (state.lightbox.entry !== entry || !visibleEntry(entry) || (!entry.communityId && !isArtistReturnEntry(lightboxContext))) return;
  // 归集按画师；来源、正负词和角色词始终对应投稿人当前打开的那一条、那一张。
  const refEntry = entry.communityId ? null : { codexId, entryId: entry.id, title: entry.title };
  compose({ trigger: event.currentTarget, prompt: prompts.tags, negative: prompts.negative,
    characterPrompts: prompts.characterPrompts, refEntry,
    ...(entry.communityId && { returnSourceIds: [entry.communityId], returnSourceNsfw: isEntryNsfw(entry) }) });
}

async function updateReturns(context, force = false) {
  const { entry, codexId } = context;
  const artistEntry = isArtistReturnEntry(context);
  if (!returnSection || !visibleEntry(entry) || (!artistEntry && !entry.communityId)) {
    if (lightboxContext) clearReturns();
    return;
  }
  let book = styleBookCodex() || (state.codex?.id === codexId ? state.codex : state.browseCodex);
  const needsFullBook = artistEntry && (book?.id !== codexId || Boolean(book._head && !artistOf(entry)));
  if (needsFullBook && lightboxContext?.entry !== entry) clearReturns();
  if (lightboxContext?.entry?.communityId !== entry.communityId) expandedLinks.clear();
  lightboxContext = context;
  $('lightbox')?.classList.toggle('is-community-detail', Boolean(entry.communityId));
  paintCommunityCredit(entry, context.index);
  paintWorkDetail(entry);
  if ($('communityRemixBar')) $('communityRemixBar').hidden = !entry.communityId;
  if (needsFullBook) {
    // 收藏和全站搜索里的一条词条不能代表这位画师的全部来源。
    try { book = await fetchCodex(findCodexMeta(codexId)); } catch { book = null; }
    if (lightboxContext !== context || state.lightbox.entry !== entry || !visibleEntry(entry)) return;
  }
  const ids = artistEntry ? returnSourceIds(entry, book) : [];
  if (artistEntry) placeReturnSection();
  returnSection.hidden = !ids.length;
  const key = JSON.stringify([codexId, entry.communityId || ids, state.allowNsfw, state.allowR18g]);
  const sameGroup = key === loadedReturnKey;
  if (sameGroup && !force) return;
  if (!sameGroup) {
    returnsExpanded = false;
    returnNsfwOpen = false;
    paintReturnTiles([], []);
  }
  loadedReturnKey = key;
  returnsRequest?.abort();
  const controller = new AbortController();
  returnsRequest = controller;
  const current = () => returnsRequest === controller && state.lightbox.entry === lightboxContext?.entry && visibleEntry(lightboxContext?.entry);
  const source = $('communityDetailSource');
  source.hidden = true;
  source.replaceChildren();
  if (entry.communityId) {
    const meta = sourceBook(entry.refEntry);
    if (!meta) return;
    try {
      const sourceBookData = await fetchCodex(meta, { signal: controller.signal });
      const original = allowedSource(sourceBookData, meta, entry.refEntry);
      if (!current() || !original) return;
      const link = document.createElement('a');
      link.href = '/?c=' + encodeURIComponent(meta.id) + '&entry=' + encodeURIComponent(original.id);
      link.className = 'hub-detail-source';
      link.textContent = '↩ 灵感来自《' + original.title + '》';
      link.onclick = event => {
        if (!current() || !allowedSource(sourceBookData, meta, entry.refEntry)) { event.preventDefault(); return; }
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void openRecentEntry({ codexId: meta.id, entryId: original.id, path: original.path })
          .catch(() => toast('暂时读不到来源词条', '!'));
      };
      source.replaceChildren(link);
      source.hidden = false;
    } catch { /* 来源失效时收起链接。 */ }
    return;
  }
  if (!ids.length) return;
  try {
    const search = new URLSearchParams({ view: 'returns', codexId });
    for (const id of ids) search.append('entryId', id);
    const response = await fetch('/api/community?' + search, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) {
      if (current()) paintReturnTiles([], []);
      return;
    }
    const data = await response.json();
    if (!current()) return;
    const items = adaptCommunityCodex(data).entries.filter(item => visibleEntry({ ...item, _srcCodexId: 'community' })).sort(newest);
    const tile = item => {
      const src = safeHttpUrl(item.image);
      return '<button type="button" class="artist-tile ui-press" data-hub-open="' + esc(item.id) + '" title="' + esc(item.title) + '">' +
        '<span class="artist-tile-img">' + (src ? '<img loading="lazy" decoding="async" src="' + esc(src) + '" alt="">' : '') +
        '</span><span class="artist-tile-name">' + esc(item.title) + '</span></button>';
    };
    // 词条本身在 NSFW 书或 NSFW 章节里时，NSFW 返图和常规返图排在一起。
    const hostNsfw = isEntryNsfw(entry) || [entry.path, entry._srcPath].some(path => Array.isArray(path) && path.some(isNsfwPathSegment))
      || isNsfwCodex(findCodexMeta(codexId));
    const folded = hostNsfw ? [] : items.filter(item => zoneOf(item) === 'nsfw');
    paintReturnTiles(items.filter(item => !folded.includes(item)).map(tile), folded.map(tile));
  } catch {
    if (current()) paintReturnTiles([], []); // 保留投稿按钮，移除可能已经下架的图片。
  }
}

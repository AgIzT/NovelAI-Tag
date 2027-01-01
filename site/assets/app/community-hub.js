import { uiLocale, t as uiText } from './ui-language.js';
import { state, NSFW_LOCKED_MESSAGE } from './state.js';
import { esc, safeHttpUrl } from './utils.js';
import { collectArtistNames, promptArtists } from './artist-core.js';
import { finishInSlices } from './view-work.js';
import { STYLE_CODEX_ID, SINGLE_ROOT, artistOf, specimensOf, styleBookCodex, styleBookEntry } from './artist-style.js';
import { artistStripContents, setStyleUiActions } from './artist-style-ui.js';
import { isCodexLocked, isEntryAccessBlocked, isEntryNsfw, isNsfwCodex, isNsfwPathSegment } from './access.js';
import { setTreeBranchExpanded } from './codex-ui.js';
import { blockingRevision, isContentBlocked, subscribeContentBlocking } from './content-blocking.js';
import { openRecentEntry } from './history.js';
import { adaptCommunityCodex, communityAuthorKey } from './community-codex.js';
import { linkLabel, paintCommunityLinks, receivedWorks, visibleCommunityLinks } from './community-links.js';
import { AVATAR_PRESETS, avatarInitial, findAvatarPreset, isDefaultDisplayName } from './account-profile.js';
import { findCodexMeta, fetchCodex } from './data.js';
import { captureAtlasRoute, resolveDeepLinkEntry } from './router.js';
import { toast } from './feedback.js';
import { focusableIn } from './modal.js';
import { toastLoadFailure } from './page-version.js';
import { loadVuePanel, warmVueRuntime } from './vue-panel.js';
import { setButtonBusy } from './ui-motion.js';
import { copyEntry } from './copy.js';
import { initWorkStats } from '../community/work-stats.js';
import { lightboxImagePrompts, closeLightbox } from './lightbox.js';
import {
  LOCAL_UNKNOWN, STYLE_RETURN_BOOKS, isLocalModel, modelChoiceLabel, resolveCommunityCategory,
} from '../community/constants.js';

const $ = id => document.getElementById(id);
const initialFilters = () => ({ sort: 'latest', category: '', tag: '', model: '', artist: '', author: '', topic: '', params: false,
  received: false });
const sorts = [['latest', '最新公开'], ['likes', '最多喜欢'],
  ['featured', '✦ 精选作品'], ['random', '随机刷图']];
const SORT_IDS = new Set(sorts.map(([id]) => id));
let filters = initialFilters();
let categoriesExpanded = false;
// 分区：常规 / NSFW 两区不混排（2026-12-06 维护者定）。不放进筛选，「清除筛选」「返回全部作品」不会把人带出 NSFW 区。
let zone = 'sfw';
let mobileFade;
const MOBILE_HUB_MEDIA = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(max-width: 600px)')
  : null;
let desktopActionsHost = null;
let actions;
let active = false;
let hubModule;
let hubView;
let loadingHub;
let hubLoadFailed = false;
let catalog;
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
const DEFAULT_AVATAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';

function isUnavailableCommunity(codex) {
  return Boolean(codex && (codex.communityStamp === 'unavailable' || (codex.dataNotice && !codex.entries?.length)));
}

function creatorAvatar(entry) {
  const avatar = entry?.authorAvatar;
  const uid = entry?.authorUid;
  const name = String(entry?.author || '');
  return {
    src: avatar?.kind === 'image' ? safeHttpUrl(avatar.src) : '',
    preset: avatar?.kind === 'preset' ? findAvatarPreset(avatar.preset) || AVATAR_PRESETS[0] : null,
    initial: avatarInitial(name, uid), isDefault: Boolean(uid && isDefaultDisplayName(name, uid)),
  };
}

function creatorAvatarHtml(entry, className) {
  const { src, preset, initial, isDefault } = creatorAvatar(entry);
  if (src) return '<span class="' + className + ' is-image" aria-hidden="true"><img src="' + esc(src) + '" alt="" loading="lazy" decoding="async"></span>';
  if (preset) return '<span class="' + className + ' is-preset" style="--av-bg:' + preset.bg + ';--av-fg:' + preset.fg + '" aria-hidden="true">' + esc(initial) + '</span>';
  if (isDefault) return '<span class="' + className + ' is-default" aria-hidden="true">' + DEFAULT_AVATAR_ICON + '</span>';
  return '<span class="' + className + '" aria-hidden="true">' + esc(initial) + '</span>';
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
function matchesModel(entry, model) {
  const found = models(entry);
  return model === ALL_LOCAL ? [...found].some(isLocalModel) : found.has(model);
}

function randomOrder(id, value) {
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
    topic: String(urlState.hubTopic || '').trim(),
    params: Boolean(urlState.hubParams),
  };
  if (nextSort === 'random' && !seed) seed = Math.random() * 0xffffffff >>> 0;
  settleZone();
}

function syncMobileScrollFade(scroller) {
  if (!scroller || typeof IntersectionObserver !== 'function') return;
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('animation-timeline', 'scroll()')) return;
  const first = scroller.firstElementChild;
  const last = scroller.lastElementChild;
  if (mobileFade && mobileFade.first === first && mobileFade.last === last) return;
  mobileFade?.observer.disconnect();
  if (!first || !last) {
    mobileFade = null;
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
  mobileFade = { first, last, observer };
}

function revealMobileChip(el) {
  if (!el || !el.closest?.('#communityMobileSort')) return;
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
  } catch {
    const scroller = el.closest('#communityMobileSort');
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

function hasActiveHubFilter({ ignoreParams = false } = {}) {
  return Boolean(
    filters.category || filters.tag || filters.author || filters.model || filters.artist || filters.topic || (!ignoreParams && filters.params)
  );
}

function currentFeaturedPick(entries, day = Math.floor(Date.now() / 86400000)) {
  const picks = entries.filter(e => e.featured && e.image).sort((a, b) => a.id.localeCompare(b.id));
  return picks.length ? picks[day % picks.length] : null;
}

function syncMobileSubmitHost() {
  if (typeof document === 'undefined') return;
  const submit = $('communityCodexActions');
  if (!submit) return;
  if (!desktopActionsHost) {
    const parent = submit.parentElement;
    if (parent?.classList?.contains('result-bar-actions')) desktopActionsHost = parent;
    else desktopActionsHost = document.querySelector('.result-bar-actions');
  }
  const mobileHost = $('communityMobileSubmitHost');
  const toMobile = Boolean(active && MOBILE_HUB_MEDIA?.matches && mobileHost);
  const target = toMobile ? mobileHost : desktopActionsHost;
  if (!target || submit.parentElement === target) return;
  const focused = submit.contains(document.activeElement) ? document.activeElement : null;
  const ref = toMobile ? null : target.firstChild;
  if (typeof target.moveBefore === 'function' && submit.isConnected && target.isConnected) {
    target.moveBefore(submit, ref);
  } else if (ref) {
    target.insertBefore(submit, ref);
  } else {
    target.appendChild(submit);
  }
  focused?.focus?.({ preventScroll: true });
}

// 在筛选之前校正分区和路由。范围、排序和今日精选使用同一份选择，计算期间不重新读取界面。
export function communitySelection(collection = state.codex?.entries || []) {
  settleZone();
  if (active) normalizeHubFilters();
  const selected = { ...filters };
  const section = zone;
  const received = selected.author && selected.received
    ? receivedWorks(collection.filter(e => zoneOf(e) === section && communityAuthorKey(e) === selected.author)) : null;
  const scope = entries => entries.filter(entry => zoneOf(entry) === section &&
    (!entry.returnOnly || selected.author) &&
    (!selected.category || entry.path.includes(selected.category)) &&
    (!selected.tag || entry.communityTags?.includes(selected.tag)) &&
    (received ? received.has(entry.communityId) : !selected.author || communityAuthorKey(entry) === selected.author) &&
    (!selected.model || matchesModel(entry, selected.model)) &&
    (!selected.artist || names(entry).has(selected.artist)) &&
    (!selected.topic || entry.communityTags?.includes(selected.topic)) &&
    (!selected.params || hasVerifiedParams(entry)) &&
    (selected.sort !== 'featured' || isFeaturedPick(entry)));

  const ordering = {
    sort: selected.sort, seed, day: Math.floor(Date.now() / 86400000),
    defaultStream: selected.sort === 'latest' && !hasActiveHubFilter() && !state.activePath?.length,
    searching: Boolean(state.query || state.searchFilterValues?.length),
  };
  return { scope, order: (entries, searching) => orderCommunityEntries(entries, ordering, searching) };
}

function orderCommunityEntries(entries, { sort, seed, day, defaultStream, searching }, hasActiveSearch = false) {
  const list = entries.slice();
  if (sort === 'likes') list.sort((a,b) => b.likeCount - a.likeCount || newest(a,b));
  else if (sort === 'featured') list.sort((a,b) => featuredTime(b) - featuredTime(a) || newest(a,b));
  else if (sort === 'random') list.sort((a,b) => randomOrder(a.id, seed) - randomOrder(b.id, seed) || newest(a,b));
  else list.sort(newest);
  if (defaultStream && !hasActiveSearch) {
    const interleaved = interleaveLatestByAuthor(list);
    const spot = !searching && currentFeaturedPick(list, day);
    if (spot && interleaved.length > 1) {
      const idx = interleaved.findIndex(item => item.id === spot.id);
      if (idx >= 0 && idx < interleaved.length - 1) {
        const [spotEntry] = interleaved.splice(idx, 1);
        interleaved.push(spotEntry);
      }
    }
    return interleaved;
  }
  return list;
}

export function filterCommunityEntries(entries, codexId, options = {}) {
  if (codexId !== 'community') return entries;
  const selection = communitySelection(state.codex?.entries || entries);
  const list = options.scoped ? entries : selection.scope(entries);
  return options.scopeOnly ? list : selection.order(list, options.hasActiveSearch);
}

// 等主列表提交后再更新绘集面板，排序计算不再触碰 DOM。
export { renderHub as renderCommunityHub };

function visibleEntry(entry) {
  return entry && !isEntryAccessBlocked(entry) && !isContentBlocked(entry);
}

// 灯箱里的来源与返图仍由原生模块绘制。
function draw(node, markup) {
  if (!node || node._hubMarkup === markup) return;
  const focused = node.contains(document.activeElement) ? document.activeElement : null;
  node.innerHTML = markup;
  node._hubMarkup = markup;
  const action = focused?.getAttributeNames().find(name => name.startsWith('data-') || name === 'href');
  if (action) {
    [...node.querySelectorAll('button, a, input')].find(el => el.getAttribute(action) === focused.getAttribute(action)
      && el.dataset.value === focused.dataset.value && el.className === focused.className)?.focus({ preventScroll: true });
  }
}

// 直达时跟书目并行，手动切入时跟公开列表并行。晚到的脚本只认当前页面和筛选条件。
export function prepareCommunityHub() {
  if (hubModule) return;
  if (loadingHub) return loadingHub;
  hubLoadFailed = false;
  loadingHub = loadVuePanel(() => import('../community/generated/hub.js'), 'hub').then(module => {
    hubModule = module;
  }, error => {
    hubLoadFailed = error;
    console.warn('绘集筛选加载失败', error?.name);
  }).finally(() => {
    loadingHub = null;
    if (!active) return;
    // 已经在浏览作品时，迟到的控件不能把视线下方的卡片推走。
    const anchor = window.scrollY > 0 ? actions.captureMasonryAnchor() : null;
    renderHub();
    if (anchor) actions.restoreMasonryAnchor(anchor);
  });
  return loadingHub;
}

function normalizeHubFilters() {
  const topic = zone === 'sfw' ? state.codex.topic : null;
  if (filters.topic && filters.topic !== topic?.tag) filters.topic = '';
  // 旧的普通标签链接可能正好指向本期征集，只保留一个入口和选中态。
  if (topic?.tag && filters.tag === topic.tag) {
    filters.topic = topic.tag;
    filters.tag = '';
  }
  const likes = state.codex.communityFeatures?.likes === true;
  if (!likes && filters.sort === 'likes') filters.sort = 'latest';
}

// 侧栏计数来自整个可见分区，不随条件变化。换书、换区、撤权和屏蔽变化均丢弃旧快照。
function hubCatalog(topic) {
  const entries = state.codex.entries;
  const revision = blockingRevision();
  const { allowNsfw, allowR18g } = state;
  if (catalog && catalog.entries === entries && catalog.zone === zone && catalog.revision === revision
      && catalog.allowNsfw === allowNsfw && catalog.allowR18g === allowR18g && catalog.tag === topic?.tag) return catalog;
  const all = entries.filter(visibleEntry);
  const gallery = all.filter(entry => !entry.returnOnly);
  const list = gallery.filter(entry => zoneOf(entry) === zone);
  const safe = zone === 'sfw' ? list.length : gallery.length - list.length;
  catalog = {
    entries, zone, revision, allowNsfw, allowR18g, tag: topic?.tag, all, list, safe, adult: gallery.length - safe,
    participating: topic?.tag ? list.filter(entry => entry.communityTags?.includes(topic.tag)).length : 0,
    facets: hubModule.buildHubFacets(list, { models, names, modelFilterLabel, topic: topic?.tag }),
  };
  return catalog;
}

function creatorHeader(all, likes) {
  if (!filters.author) return null;
  const total = all.filter(e => communityAuthorKey(e) === filters.author);
  if (!total.length) return null;
  const works = total.filter(entry => zoneOf(entry) === zone);
  const entry = works[0] || total[0];
  const name = entry.author || uiText('匿名');
  let url = safeHttpUrl(entry.authorUrl);
  if (!entry.authorUid) {
    const urls = new Set(total.map(item => safeHttpUrl(item.authorUrl)).filter(Boolean));
    url = urls.size === 1 ? [...urls][0] : '';
  }
  return {
    name, url, avatar: creatorAvatar(entry), legacy: !entry.authorUid,
    uid: entry.authorUid && !isDefaultDisplayName(name, entry.authorUid) ? entry.authorUid : null,
    count: works.length, likes: likes ? works.reduce((sum, item) => sum + item.likeCount, 0) : null,
    received: receivedWorks(works).size,
    // 另一区的作品只给出入口。关掉分区或收回权限后不暴露隐藏计数。
    other: zoneEnabled() ? total.length - works.length : 0,
  };
}

// 仅选参数时仍可展示符合条件的精选，和列表置尾的条件并不相同。
function canShowSpotlight() {
  return filters.sort === 'latest' && !hasActiveHubFilter({ ignoreParams: true })
    && !state.query && !state.searchFilterValues?.length && !state.activePath?.length;
}

function spotlight(list) {
  if (!canShowSpotlight()) return null;
  const entry = currentFeaturedPick(list);
  if (!entry || (filters.params && !hasVerifiedParams(entry))) return null;
  const index = entry.coverIndex || 0;
  const params = entry.images?.[index]?.params;
  const verified = params?.verified === true;
  const paramFeature = params?.derived === 'inpaint' ? uiText('重绘原图含参数')
    : params?.derived === 'upscale' ? uiText('放大原图含参数') : uiText('原图含生成参数');
  return {
    id: entry.id, title: entry.title, cover: safeHttpUrl(entry.image), verified,
    author: entry.author, authorKey: communityAuthorKey(entry), avatar: creatorAvatar(entry),
    url: safeHttpUrl(entry.authorUrl), tags: lightboxImagePrompts(entry, entry.images, index).tags,
    features: [entry.model, verified && paramFeature,
      entry.perImagePrompts && entry.images?.length > 1 && entry.images.length + (' ' + uiText('张套图逐图留参'))].filter(Boolean),
  };
}

function hubNotice() {
  const reason = state.codex.dataNotice;
  if (isUnavailableCommunity(state.codex)) return { kind: 'unavailable', reason, canReturn: Boolean(returnBook().meta) };
  if (reason) return { kind: 'partial', reason };
  if (!state.codex.entries.some(entry => (filters.author || !entry.returnOnly) && zoneOf(entry) === zone)) return { kind: 'empty', adult: zone === 'nsfw' };
  return null;
}

// 极慢网络下仍能浏览作品。占位只读当前可见结果，不渲染未验证的内容。
function renderPendingHub(lead, entries) {
  lead.setAttribute('aria-busy', String(!hubLoadFailed));
  if (hubLoadFailed && lead.querySelector('[data-hub-reload]')) return;
  const status = document.createElement('div');
  status.setAttribute('role', hubLoadFailed ? 'alert' : 'status');
  if (hubLoadFailed) {
    status.className = 'hub-notice is-partial';
    status.textContent = uiText('绘集筛选加载失败');
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'hub-chip hub-notice-retry ui-press';
    reload.dataset.hubReload = '';
    reload.textContent = uiText('重试');
    status.append(reload);
    void toastLoadFailure(hubLoadFailed);
  } else {
    status.className = 'hub-loading';
    status.textContent = uiText('正在加载绘集筛选…');
    const topic = zone === 'sfw' && state.codex.topic;
    status.classList.toggle('has-topic', Boolean(topic?.tag && topic.title && !filters.author));
    status.classList.toggle('has-creator', Boolean(filters.author));
    status.classList.toggle('has-pick', canShowSpotlight() && entries.some(e => e.featured && e.image));
  }
  lead.replaceChildren(status);
}

function renderHub(entries = state.list) {
  if (!active || state.codex?.id !== 'community') return;
  const nav = $('communityHubNav');
  const lead = $('communityHubLead');
  if (!nav || !lead) return;
  if (!hubModule) return renderPendingHub(lead, entries);
  const topic = zone === 'sfw' ? state.codex.topic : null;
  const { all, list, safe, adult, facets, participating } = hubCatalog(topic);
  const likes = state.codex.communityFeatures?.likes === true;
  const notice = hubNotice();
  document.body.classList.toggle('community-unavailable', notice?.kind === 'unavailable');
  document.body.classList.toggle('community-empty-square', notice?.kind === 'empty');
  const modelLabel = filters.model && modelFilterLabel(filters.model);
  const activeFilters = [uiText(filters.category), filters.tag, modelLabel, filters.artist, filters.topic, filters.params && uiText('含原图参数')].filter(Boolean);
  const creator = creatorHeader(all, likes);
  const campaign = !creator && topic?.tag && topic.title ? { title: topic.title, count: participating } : null;
  const zones = zoneEnabled() ? {
    current: zone, lock: state.allowNsfw ? '' : uiText(NSFW_LOCKED_MESSAGE),
    safe, adult,
  } : null;
  if (!hubView) {
    lead.removeAttribute('aria-busy');
    hubView = hubModule.mountHub(nav, lead);
  }
  hubView.update({
    filters: { ...filters }, total: list.length, topic: topic?.tag, notice, zones, zone,
    sorts: sorts.filter(([id]) => id !== 'likes' || likes).map(([id, name]) => [id, uiText(name)]), facets, count: entries.length,
    modelLabel, drawerOpen: !$('sidebar').classList.contains('closed'),
    labels: activeFilters, showFilters: Boolean(activeFilters.length || (filters.author && !creator)),
    creator, campaign, spotlight: spotlight(list),
  });
  syncMobileScrollFade($('communityMobileSort'));
  syncMobileSubmitHost();
  // 复用法典目录的展开动画、inert 与键盘语义，筛选时不重播。
  const tree = $('hubCategoryTree');
  if (tree && tree.querySelector('[data-hub-expand]').getAttribute('aria-expanded') !== String(categoriesExpanded)) {
    setTreeBranchExpanded(tree, categoriesExpanded, { animate: false });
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
    label.textContent = meta?.selectorTitle || meta?.title || uiText('法典库');
    label.hidden = !active;
  }
  if (atlas) {
    atlas.setAttribute('aria-pressed', String(!active));
    const title = active ? label?.textContent : state.favoritesView ? uiText('我的收藏') : state.siteSearchView ? uiText('全站搜索')
      : state.codex?.selectorTitle || state.codex?.title;
    atlas.setAttribute('aria-label', active ? uiText('返回法典库：') + (title || uiText('法典库')) : uiText('选择法典'));
    atlas.title = title || uiText('法典库');
    const compact = $('communityAtlasCompact');
    if (compact) compact.textContent = (title || uiText('法典库')).replace(/NovelAI\s*/ig, '').replace(/^v(?=\d)/, 'V').replace(/(画师)词典$/, '$1');
  }
  // 常规换书由 ResizeObserver 跟随最终宽度；同宽切换模式也要移动高亮。
  if (modeChanged) requestAnimationFrame(placeModeIndicator);
  for (const id of ['communityHubLead', 'communityHubNav']) if ($(id)) $(id).hidden = !active;
  // 进入时等 applyFilter 套用路由再绘制。离开时先把投稿入口移回桌面，避免被一起卸载。
  if (!active && modeChanged) {
    syncMobileSubmitHost();
    mobileFade?.observer.disconnect();
    mobileFade = null;
    if (hubView) hubView.unmount();
    else $('communityHubLead')?.replaceChildren();
    catalog = null;
    hubView = null;
    document.body.classList.remove('community-unavailable', 'community-empty-square', 'community-zone-nsfw');
  }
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
    filters = { ...filters, tag: '', model: '', artist: '', topic: '', author: keepAuthor ? filters.author : '',
      received: keepAuthor && filters.received };
  }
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

// 卡片可能来自已打开的收藏或搜索快照。点击时重新核对关联、分区和屏蔽。
async function followWorkLink(el) {
  const host = el.closest('.hub-card')?._entry || lightboxContext?.entry;
  if (!host?.communityId || !visibleEntry(host)) return;
  const { sources, returns, peers } = visibleCommunityLinks(host);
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
  if (el.hasAttribute('data-hub-reload')) {
    if (loadingHub) return;
    setButtonBusy(el, true);
    const lead = $('communityHubLead');
    lead.setAttribute('aria-busy', 'true');
    try {
      await prepareCommunityHub();
    } finally {
      setButtonBusy(el, false);
      if (active && !el.isConnected && document.activeElement === document.body) {
        const target = focusableIn(lead)[0] || $('communityHubEntry');
        target?.focus({ preventScroll: true });
      }
    }
    return;
  }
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
        toast(uiText('仍然无法连接共创服务，请稍后再试'), '!');
      }
    } finally { setButtonBusy(el, false); }
    return;
  }
  if (el.hasAttribute('data-hub-return-atlas')) {
    document.dispatchEvent(new CustomEvent('community:return-atlas'));
    return;
  }
  if (el.hasAttribute('data-hub-zone')) return requestZone(el);
  if (el.matches('[data-hub-related],[data-hub-sources],[data-hub-returns]')) return followWorkLink(el);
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
  actions.applyFilter({ resetScroll: true });
  revealMobileChip(el);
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
  // 只预热较大的共享运行时。真正切入后优先发作品请求，避免两份脚本一起抢弱网带宽。
  $('communityHubEntry')?.addEventListener('pointerdown', event => {
    if (!active && !hubModule && event.button === 0) {
      warmVueRuntime();
    }
  }, { passive: true });
  MOBILE_HUB_MEDIA?.addEventListener?.('change', syncMobileSubmitHost);
  syncMobileSubmitHost();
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
  document.addEventListener('click', event => { void hubClick(event).catch(() => toast(uiText('暂时无法打开共创内容'), '!')); });
  document.addEventListener('community:updated', event => {
    if (event?.detail?.likesOnly && filters.author) renderHub();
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
    filters = { ...filters, tag: '', model: '', artist: '', topic: '', author, received: Boolean(author && filters.received) };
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
  const label = uiText('↩ 法典返图');
  const prefix = item.matchedStyle ? uiText('↩ 同款画风《') : uiText('↩ 返图自《');
  node.textContent = meta ? prefix + (meta.selectorTitle || meta.title) + '》' : label;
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
    } catch { toast(uiText('暂时读不到来源词条'), '!'); }
  };
  // 冷开广场只展示已解锁的书名，不为一面卡片预载整本书。
  const cached = state.codexCache.get(meta.id);
  if (cached) void cached.then(source => {
    if (!available()) return;
    const original = allowedSource(source, meta, refEntry);
    node.textContent = original ? prefix + original.title + '》' : label;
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
  const name = entry.author || uiText('匿名');
  const authorKey = communityAuthorKey(entry);
  const home = safeHttpUrl(entry.authorUrl);
  const image = entry.images?.[index];
  const byline = entry.author && authorKey
    ? '<button type="button" class="hub-detail-author" data-hub-filter="author" data-value="' + esc(authorKey) + '">' +
      creatorAvatarHtml(entry, 'hub-chip-avatar') + '<span>' + esc(name) + '</span></button>' : ('<span>' + uiText('匿名投稿') + '</span>');
  const model = image ? image.model : entry.model;
  const meta = [uiText(entry.path?.at(-1)), model && image?.modelBy === 'author' ? model + uiText('（作者填写）') : model, image?.checkpoint,
    image?.promptEdited && uiText('提示词由作者编辑')];
  const published = Number(entry.firstPublishedAt);
  const fromProduction = entry.catalogSource === 'production-public';
  const date = published || (fromProduction && Number(entry.createdAt));
  if (date > 0 && Number.isFinite(new Date(date).getTime())) {
    meta.push(new Intl.DateTimeFormat(uiLocale(), { month: 'short', day: 'numeric' }).format(date) + (published ? (' ' + uiText('公开')) : (' ' + uiText('投稿'))));
  }
  if (fromProduction) meta.push(uiText('正式站公开作品'));
  const metaText = meta.filter(Boolean).join(' · ');
  // 顶栏左侧只留作者身份与主页链接，不再把分类/模型/日期塞进同一行截断；元信息沉到标题下方与序号合一。
  if (box) {
    box.innerHTML = byline + (home ? '<a href="' + esc(home) + ('" target="_blank" rel="noopener">' + uiText('主页 ↗') + '</a>') : '');
  }
  if (metaEl && metaText) {
    metaEl.textContent = metaText;
    metaEl.hidden = false;
  }
}

function isArtistReturnEntry({ entry, codexId }) {
  return STYLE_RETURN_BOOKS.includes(codexId) && !entry.communityId &&
    [SINGLE_ROOT, '画风组词典'].includes((entry._srcPath || entry.path)?.[0]);
}

// 缺少画风资料的单画师也可返图。只用原书单画师目录里的明确 artist 标签合并同名来源。
function ungroupedSpecimens(entry, book) {
  if (!STYLE_RETURN_BOOKS.includes(book?.id)) return [entry];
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

function returnSourceIds(entry, book, codexId) {
  const original = (codexId === STYLE_CODEX_ID && styleBookEntry(entry.id)) || entry;
  const known = codexId === STYLE_CODEX_ID ? specimensOf(artistOf(original)) : [];
  const specimens = known.length ? known : ungroupedSpecimens(original, book);
  return [...new Set(specimens.filter(row => visibleEntry({ ...row, _srcCodexId: codexId })).map(row => row.id))].sort();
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
    returnNsfwOpen + ('"><span>' + uiText('另有') + ' ') + returnNsfwTiles.length + (' ' + uiText('组 NSFW 返图') + ' <small>' + uiText('来自「NSFW 区」') + '</small></span><b>') +
    (returnNsfwOpen ? uiText('收起') : uiText('展开')) + '</b></button>' +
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
  const links = (sources.length ? link(sources[0]) : '') +
    (sources.length > 1 ? action('sources', (uiText('全部来源') + ' ') + sources.length + ' ↓') : '') +
    (returns.length ? action('returns', returns.length + (' ' + uiText('篇返图 ↓'))) : '');
  draw(bar, links);
  bar.hidden = !links;
  const tile = item => {
    const src = safeHttpUrl(item.image);
    const author = esc(item.author || uiText('匿名'));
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
      (peer ? ('<small>' + uiText('至少一张图的正负面和角色词相同，各自独立署名。') + '</small>') : '') +
      '<div class="artist-strip">' + artistStripContents(items.map(tile), expandedLinks.has(key), 'data-hub-expand-links="' + key + '"') +
      '</div></section>';
  };
  const markup = (sources.length > 1 ? ('<section id="hubRelatedSources"><div class="section-label">' + uiText('参考来源') + '</div>') +
    sources.map(link).join('') + '</section>' : '') +
    strip('returns', uiText('社区返图'), returns) + strip('peers', uiText('使用相同提示词的其他作品'), peers);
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
  let book = (codexId === STYLE_CODEX_ID && styleBookCodex()) || (state.codex?.id === codexId ? state.codex : state.browseCodex);
  const single = (entry._srcPath || entry.path)?.[0] === SINGLE_ROOT;
  const grouped = artistEntry && single;
  const needsFullBook = grouped && (book?.id !== codexId || Boolean(book._head && (codexId !== STYLE_CODEX_ID || !artistOf(entry))));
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
  const ids = grouped ? returnSourceIds(entry, book, codexId) : artistEntry ? [entry.id] : [];
  if (artistEntry) {
    placeReturnSection();
    $('communityReturnAction').textContent = single ? uiText('用这位画师返图') : uiText('用这条画风串返图');
  }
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
      link.textContent = (entry.matchedStyle ? uiText('↩ 同款画风《') : uiText('↩ 灵感来自《')) + original.title + '》';
      link.onclick = event => {
        if (!current() || !allowedSource(sourceBookData, meta, entry.refEntry)) { event.preventDefault(); return; }
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void openRecentEntry({ codexId: meta.id, entryId: original.id, path: original.path })
          .catch(() => toast(uiText('暂时读不到来源词条'), '!'));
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

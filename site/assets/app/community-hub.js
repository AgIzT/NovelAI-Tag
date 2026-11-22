import { state } from './state.js';
import { esc, safeHttpUrl } from './utils.js';
import { promptArtists } from './artist-core.js';
import { isCodexLocked, isEntryAccessBlocked } from './access.js';
import { isContentBlocked } from './content-blocking.js';
import { adaptCommunityCodex } from './community-codex.js';
import { findCodexMeta, fetchCodex } from './data.js';
import { captureAtlasRoute } from './router.js';
import { updateAnnouncementBadge } from './announcements.js';
import { setCommunityActivity, markCommunityActivityRead, renderUpdatesDigest, renderUpdatesList } from './updates.js';
import { closeMask, isMaskOpen } from './modal.js';
import { toast } from './feedback.js';
import { copyEntry } from './copy.js';
import { lightboxImagePrompts } from './lightbox.js';
import { COMMUNITY_CATEGORIES } from '../community/constants.js';

const $ = id => document.getElementById(id);
const initialFilters = () => ({ sort: 'latest', category: '', model: '', artist: '', author: '', topic: '', params: false });
const sorts = [['latest', '最新'], ['likes', '最多喜欢'], ['featured', '本周精选'], ['random', '随机']];
let filters = initialFilters();
let actions;
let active = false;
let previousBook;
let seed = 0;
let activity;
let activityRequest;
let lightboxContext;
let returnsRequest;
let loadedReturnKey = '';
const artistNames = new WeakMap();
const labels = { category: '分类', model: '模型', artist: '画师', author: '署名', topic: '话题' };

function names(entry) {
  if (!artistNames.has(entry)) {
    const prompts = new Set([entry.tags, ...(entry.images || []).map(item => item.rawTag)]);
    artistNames.set(entry, new Set([...prompts].flatMap(text => promptArtists(text).map(artist => artist.name))));
  }
  return artistNames.get(entry);
}

function models(entry) {
  return new Set([entry.model, ...(entry.images || []).map(item => item.model)].filter(Boolean));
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

function weeklyPick(entry) {
  const time = entry.featuredAt || entry.firstPublishedAt || entry.createdAt || 0;
  return entry.featured && time >= Date.now() - 7 * 86400000;
}

export function filterCommunityEntries(entries, codexId) {
  if (codexId !== 'community') return entries;
  renderHub();
  const list = entries.filter(entry =>
    (!filters.category || entry.path.includes(filters.category)) &&
    (!filters.author || entry.author === filters.author) &&
    (!filters.model || models(entry).has(filters.model)) &&
    (!filters.artist || names(entry).has(filters.artist)) &&
    (!filters.topic || entry.communityTags?.includes(filters.topic)) &&
    (!filters.params || entry.images?.some(item => item.params?.verified)) &&
    (filters.sort !== 'featured' || weeklyPick(entry)));
  if (filters.sort === 'likes') list.sort((a,b) => b.likeCount - a.likeCount || newest(a,b));
  else if (filters.sort === 'random') list.sort((a,b) => randomOrder(a.id) - randomOrder(b.id) || newest(a,b));
  else list.sort(newest);
  return list;
}

function visibleEntry(entry) {
  return entry && !isEntryAccessBlocked(entry) && !isContentBlocked(entry);
}

function button(label, attrs, selected = false) {
  return '<button type="button" class="hub-chip ui-press" ' + attrs + ' aria-pressed="' + selected + '">' + esc(label) + '</button>';
}
function filterButton(key, value, label = value) {
  return button(label, 'data-hub-filter="' + key + '" data-value="' + esc(value) + '"', filters[key] === value);
}
function group(label, html) {
  return html ? '<section class="hub-facet"><h3>' + esc(label) + '</h3><div>' + html + '</div></section>' : '';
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

function draw(node, markup) {
  if (!node || node._hubMarkup === markup) return;
  const focused = node.contains(document.activeElement) ? document.activeElement : null;
  node.innerHTML = markup;
  node._hubMarkup = markup;
  if (focused?.dataset.hubFilter) {
    [...node.querySelectorAll('[data-hub-filter]')].find(el => el.dataset.hubFilter === focused.dataset.hubFilter
      && el.dataset.value === focused.dataset.value)?.focus({ preventScroll: true });
  }
}

function renderHub() {
  if (!active || !state.codex) return;
  const list = state.codex.entries.filter(visibleEntry);
  const categoryCounts = counts(list, entry => entry.path.slice(0, 1));
  const categories = ['', ...COMMUNITY_CATEGORIES].map(name =>
    '<button type="button" class="hub-chip hub-category" data-hub-filter="category" data-value="' + esc(name) +
    '" aria-pressed="' + (filters.category === name) + '"><span>' + esc(name || '全部') +
    '</span><em>' + (name ? categoryCounts.get(name) || 0 : list.length) + '</em></button>').join('');
  const likes = state.codex.communityFeatures?.likes === true;
  if (!likes && filters.sort === 'likes') filters.sort = 'latest';
  const sortChips = sorts.filter(([id]) => id !== 'likes' || likes).map(([id, label]) => filterButton('sort', id, label)).join('');
  const refined = Object.keys(labels).some(key => Boolean(filters[key])) || filters.params;
  draw($('communityHubNav'), group('浏览方式', sortChips + button('含已验证原图参数', 'data-hub-filter="params"', filters.params)) +
    group('内容分类', categories) + group('模型', popular(list, 'model', models)) +
    group('常见画师', popular(list, 'artist', names)) + group('创作者', popular(list, 'author', e => [e.author])) +
    '<button type="button" class="hub-mine" data-my-submissions-open>我的投稿与审核进度 ↗</button>');

  const topic = activity?.topic ?? state.codex.topic;
  const picks = list.filter(e => e.featured && e.image).sort((a,b) => a.id.localeCompare(b.id));
  const featured = picks.length ? picks[Math.floor(Date.now() / 86400000) % picks.length] : null;
  const activeFilters = Object.keys(labels).filter(key => filters[key]).map(key => esc(filters[key]));
  if (filters.params) activeFilters.push('含已验证参数');
  const creator = filters.author ? list.filter(e => e.author === filters.author) : [];
  const urls = [...new Set(creator.map(entry => safeHttpUrl(entry.authorUrl)).filter(Boolean))];
  let html = '<div class="hub-mobile-controls">' + sortChips + '<button type="button" class="hub-chip" data-hub-drawer>筛选 ☰</button>' +
    COMMUNITY_CATEGORIES.map(name => filterButton('category', name)).join('') + '</div>';
  if (creator.length) {
    html += '<section class="hub-creator"><b class="hub-avatar">' + esc([...filters.author][0]) + '</b><div><h2>' + esc(filters.author) +
      '</h2><small>此署名的作品 · ' + creator.length + ' 组</small></div>' +
      (urls.length === 1 ? '<a href="' + esc(urls[0]) + '" target="_blank" rel="noopener">创作者主页 ↗</a>' : '') + '</section>';
  } else if (topic?.tag && topic.title) {
    html += '<section class="hub-topic"><span>本期征集</span><b>' + esc(topic.title) + '</b>' + filterButton('topic', topic.tag, '#' + topic.tag) +
      '<button type="button" class="hub-primary" data-hub-join>参与投稿</button></section>';
  }
  if (featured && !refined && !state.query && !state.activePath?.length && filters.sort === 'latest') {
    const cover = safeHttpUrl(featured.image);
    const coverPrompts = lightboxImagePrompts(featured, featured.images, featured.coverIndex || 0);
    const credit = safeHttpUrl(featured.authorUrl);
    const features = [featured.path[0], featured.model, featured.images?.[featured.coverIndex || 0]?.params?.verified && '含原图参数'].filter(Boolean);
    html += '<article class="hub-spotlight"><button type="button" class="hub-spot-image" data-hub-open="' + esc(featured.id) + '">' +
      (cover ? '<img src="' + esc(cover) + '" alt="' + esc(featured.title) + '">' : '') + '<b>社区精选</b></button><div class="hub-spot-copy">' +
      '<small>' + esc(features.join(' · ')) + '</small><h2>' + esc(featured.title) + '</h2>' +
      '<p>' + esc(coverPrompts.tags) + '</p><footer><div class="hub-spot-author">' + (featured.author ? filterButton('author', featured.author) : '<span>匿名投稿</span>') +
      (credit ? '<a href="' + esc(credit) + '" target="_blank" rel="noopener">主页 ↗</a>' : '') +
      '</div><div class="hub-spot-tools"><button type="button" class="hub-chip" data-hub-copy="' + esc(featured.id) + '">复制词</button>' +
      '<button type="button" class="hub-primary" data-hub-open="' + esc(featured.id) + '">拆解与原图</button></div></footer></div></article>';
  }
  if (refined) html += '<div class="hub-active">' + activeFilters.join(' / ') + '<button type="button" class="hub-chip" data-hub-reset>清除筛选</button></div>';
  if (state.codex.dataNotice) html += '<p class="hub-notice">' + esc(state.codex.dataNotice) + ' <button type="button" class="hub-chip" data-hub-retry>重试</button></p>';
  else if (!list.length) html += '<p class="hub-notice">广场还没有可展示的作品。<button type="button" class="hub-chip" data-open-submit>投第一组作品</button></p>';
  draw($('communityHubLead'), html);
}

function showView(value) {
  active = value;
  document.body.classList.toggle('community-view', active);
  $('communityHubEntry')?.setAttribute('aria-pressed', String(active));
  if ($('communityAtlasBack')) $('communityAtlasBack').hidden = !active;
  if ($('codexBtn')) $('codexBtn').setAttribute('aria-label', '选择法典');
  for (const id of ['communityHubLead', 'communityHubNav']) if ($(id)) $(id).hidden = !active;
  if (active) { markCommunityActivityRead(); updateAnnouncementBadge(); renderHub(); }
}

async function browse({ consumeLayer = false, remember = true } = {}) {
  if (remember && !active && state.codex && !state.favoritesView && !state.siteSearchView) {
    previousBook = { route: captureAtlasRoute(''), scroll: window.scrollY };
  }
  const mask = $('announcementsPanel');
  if (consumeLayer && mask && isMaskOpen(mask)) closeMask(mask, { historyMode: 'none' });
  await actions.loadCodex('community', { consumeLayer, historyMode: 'push' });
}
function compose(detail) { document.dispatchEvent(new CustomEvent('community:compose', { detail })); }

async function hubClick(event) {
  const el = event.target.closest?.('button, a');
  if (!el) return;
  if (el.id === 'communityHubEntry' || el.id === 'communityAtlasBack') {
    if (!active) return browse();
    const target = previousBook || { route: { codex: state.codexes.find(c => c.id !== 'community' && !isCodexLocked(c))?.id }, scroll: 0 };
    if (target.route.codex) {
      await actions.loadCodex(target.route.codex, { urlState: target.route, historyMode: 'push' });
      if (state.codex?.id === target.route.codex) window.scrollTo({ top: target.scroll, behavior: 'instant' });
    }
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
  if (el.hasAttribute('data-hub-filter')) {
    const key = el.dataset.hubFilter;
    if (!Object.hasOwn(filters, key)) return;
    if (key === 'author' && !active) await browse();
    const val = el.dataset.value || '';
    if (key === 'params') filters.params = !filters.params;
    else if (key === 'sort') { filters.sort = val; if (val === 'random') seed = Math.random() * 0xffffffff >>> 0; }
    else filters[key] = filters[key] === val ? '' : val;
  } else if (el.hasAttribute('data-hub-reset')) filters = initialFilters();
  else if (el.hasAttribute('data-hub-join')) {
    const topic = activity?.topic ?? state.codex.topic;
    return compose({ trigger: el, tags: [topic.tag], topic: topic.tag });
  } else if (el.hasAttribute('data-hub-drawer')) return $('menuBtn')?.click();
  else if (el.hasAttribute('data-hub-retry')) return actions.refresh();
  else return;
  renderHub();
  actions.applyFilter({ resetScroll: true });
}

async function loadActivity() {
  if (document.hidden || activityRequest) return;
  activityRequest = (async () => {
    try {
      const response = await fetch('/api/community?view=activity', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(String(response.status));
      activity = await response.json();
    } catch { activity = null; }
    setCommunityActivity(activity);
    const count = $('communityHubEntry')?.querySelector('b');
    if (count) {
      count.textContent = '+' + Number(activity?.dayCount || 0);
      count.hidden = !(activity?.dayCount > 0);
    }
    const pop = $('updatesPopover');
    if (pop && !pop.hidden) renderUpdatesDigest(pop);
    const panel = $('announcementsPanel');
    if (panel && isMaskOpen(panel) && !$('announcementsUpdatesView')?.hidden) renderUpdatesList($('updatesList'));
    if (active) markCommunityActivityRead();
    updateAnnouncementBadge();
    renderHub();
  })().finally(() => { activityRequest = null; });
  return activityRequest;
}

export function initCommunityHub(options) {
  if (actions) return;
  actions = options;
  document.addEventListener('atlas:community-view', e => showView(e.detail.active));
  document.addEventListener('community:browse', e => { filters = initialFilters(); void browse(e.detail); });
  document.addEventListener('click', event => { void hubClick(event).catch(() => toast('暂时无法打开共创内容', '!')); });
  document.addEventListener('community:updated', () => { renderHub(); if (lightboxContext) void updateReturns(lightboxContext, true); });
  document.addEventListener('community:owner-changed', () => { void actions.refresh(); void loadActivity(); });
  document.addEventListener('lightbox:rendered', event => { void updateReturns(event.detail); });
  document.addEventListener('community:clear-detail', clearReturns);
  $('communityReturnShortcut')?.addEventListener('click', composeReturn);
  document.addEventListener('community:card-source', async event => {
    const { node, refEntry, item } = event.detail;
    const meta = findCodexMeta(refEntry.codexId);
    if (!meta || meta.id === 'community' || isCodexLocked(meta)) return;
    // 普通卡只借用已载入的书。详情才按需读取来源，首屏不因返图下载整本静态书。
    const cached = state.codexCache.get(meta.id);
    if (!cached) return;
    try {
      const source = await cached;
      const original = source.entries.find(entry => entry.id === refEntry.entryId);
      if (!original || !node.isConnected || isCodexLocked(meta) || !visibleEntry({ ...original, _srcCodexId: meta.id }) || !visibleEntry(item)) return;
      node.textContent = '↩ ' + original.title;
      node.title = '灵感来自《' + original.title + '》';
    } catch { /* 源书不可用时保留普通返图标记。 */ }
  });
  window.addEventListener('focus', loadActivity);
  const refresh = () => {
    void loadActivity();
    if (!document.hidden && lightboxContext) void updateReturns(lightboxContext, true);
  };
  document.addEventListener('visibilitychange', refresh);
  window.setInterval(refresh, 60_000);
  if (window.requestIdleCallback) window.requestIdleCallback(loadActivity, { timeout: 1500 });
  else window.setTimeout(loadActivity, 0);
}

function clearReturns() {
  lightboxContext = null;
  loadedReturnKey = '';
  returnsRequest?.abort();
  const section = $('communityReturns');
  if (section) { section.replaceChildren(); section.hidden = true; }
  if ($('communityReturnShortcut')) $('communityReturnShortcut').hidden = true;
}

function composeReturn(event) {
  if (!lightboxContext) return;
  const { entry, prompts, codexId } = lightboxContext;
  if (!visibleEntry(entry) || entry.communityId) return;
  compose({ trigger: event.currentTarget, prompt: prompts.tags, negative: prompts.negative,
    characterPrompts: prompts.characterPrompts, refEntry: { codexId, entryId: entry.id, title: entry.title } });
}

async function updateReturns(context, force = false) {
  const section = $('communityReturns');
  if (!section || !visibleEntry(context.entry)) { clearReturns(); return; }
  const { entry, codexId } = context;
  if ($('communityReturnShortcut')) $('communityReturnShortcut').hidden = Boolean(entry.communityId || !findCodexMeta(codexId));
  lightboxContext = context;
  const key = JSON.stringify([codexId, entry.id, state.allowNsfw, state.allowR18g]);
  if (!force && key === loadedReturnKey) return;
  loadedReturnKey = key;
  returnsRequest?.abort();
  const controller = new AbortController();
  returnsRequest = controller;
  const current = () => returnsRequest === controller && lightboxContext?.entry === entry && visibleEntry(entry);
  section.hidden = false;
  if (entry.communityId) {
    section.replaceChildren();
    section.hidden = true;
    if (!entry.refEntry) return;
    const meta = findCodexMeta(entry.refEntry.codexId);
    if (!meta || meta.id === 'community' || isCodexLocked(meta)) return;
    try {
      const source = await fetchCodex(meta, { signal: controller.signal });
      const original = source.entries.find(item => item.id === entry.refEntry.entryId);
      if (!current() || !original || !visibleEntry({ ...original, _srcCodexId: meta.id }) || isCodexLocked(meta)) return;
      const link = document.createElement('a');
      link.href = '/?c=' + encodeURIComponent(meta.id) + '&entry=' + encodeURIComponent(original.id);
      link.textContent = '灵感来自《' + original.title + '》 ↗';
      section.replaceChildren(link); section.hidden = false;
    } catch { /* 来源失效时收起链接。 */ }
    return;
  }
  if (!codexId || !findCodexMeta(codexId)) { clearReturns(); return; }
  section.innerHTML = '<header><strong>社区返图</strong><button id="communityReturnAction" type="button" class="hub-chip">用此词返图</button></header><div class="hub-return-strip"></div>';
  section.querySelector('button').onclick = composeReturn;
  try {
    const search = new URLSearchParams({ view: 'returns', codexId, entryId: entry.id });
    const response = await fetch('/api/community?' + search, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return;
    const data = await response.json();
    if (!current()) return;
    const items = adaptCommunityCodex(data).entries.filter(item => visibleEntry({ ...item, _srcCodexId: 'community' }));
    if (!items.length) return;
    section.querySelector('strong').textContent = '社区返图（' + items.length + ' 组）';
    section.querySelector('.hub-return-strip').innerHTML = items.map(item => {
      const src = safeHttpUrl(item.image);
      return '<button type="button" data-hub-open="' + esc(item.id) + '">' + (src ? '<img loading="lazy" src="' + esc(src) + '" alt="">' : '') +
        '<span>' + esc(item.title) + '</span></button>';
    }).join('');
  } catch { /* 返图读取失败时仍可用源词条投稿。 */ }
}

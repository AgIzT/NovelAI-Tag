import { state, RANDOM_RECENT_LIMIT, NSFW_LOCKED_MESSAGE, SIDEBAR_DRAWER_MEDIA } from './state.js';
import { finishInSlices } from './view-work.js';
import { $, esc, samePath, pathStartsWith, relativeDay, updateSearchClear, prefersReducedMotion, safeHttpUrl } from './utils.js';
import { isCodexLocked, showNsfwLockedHint, showR18gLockedHint, isEntryAccessBlocked, isEntryNsfw, isNsfwPathSegment, isR18gEntry, isR18gName } from './access.js';
import { codexStatusLabel, codexStatusClass, codexStatusTitle, codexUpdateFilters, updateFilterDefinitions } from './data.js';
import { bannerCardUrl, hasEntryImage, thumbUrl } from './media.js';
import { toast } from './feedback.js';
import { bindOutsideDismiss } from './modal.js';
import { createSelectMenu } from './select-menu.js';
import { animateUi, cancelUiMotion, createLoader, setRollingNumber } from './ui-motion.js';
import { headAccessView, retryHead } from './codex-head.js';
import { originalSectionsOf } from './original-capability.js';
import { sortCategoryTree } from './category-order.js';
import { artistOf, artistDivision, artistPickedView, inSingleSection, isSinglePath, styleTreeSkeleton, styleActive, supportsArtistStyles, treePathOf } from './artist-style.js';
import { renderArtistPickControls, renderArtistDivisionSwitch } from './artist-pick.js';
import { isFeaturedEntry } from './featured.js';
import { isBirthdayCodex } from './birthday.js';
import { burstConfetti, canCelebrate, innerConfettiLayer, viewportConfettiLayer, buntingSVG, PARTY_HAT_HTML, createWishCombo, flipPartyHat } from './birthday-fx.js';
import { watchWishVisibility, sendWish, wishTotal, wishPageFull, formatWishes } from './birthday-wishes.js';
import { loadBirthdayWall, openBirthdayWall } from './birthday-wall.js';
import {
  closeHistoryLayer,
  forgetHistoryLayer,
  getManagedHistoryEntry,
  openHistoryLayer,
  registerHistoryLayer,
  topHistoryLayerId,
} from './browser-history.js';
import { pageVersion } from './page-version.js';

/* 选择器类型图标（描边 SVG，跟随 currentColor） */
const TYPE_ICONS = {
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H18a1 1 0 0 1 1 1v15H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M8 4v16"/></svg>',
  palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 1.9-1 1.9-1.9 0-.5-.3-.9-.3-1.6 0-.7.6-1.2 1.4-1.2H17a3.5 3.5 0 0 0 3.5-3.5C20.5 6.9 16.7 3.5 12 3.5Z"/><circle cx="8" cy="10.5" r="1"/><circle cx="12" cy="8" r="1"/><circle cx="16" cy="10.5" r="1"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="m4.5 17 4.8-4.8a1.5 1.5 0 0 1 2.1 0L16.2 17"/><path d="m13.8 14.6 1.4-1.4a1.5 1.5 0 0 1 2.1 0L20 16"/></svg>',
  /* 构图＝取景框 + 三分线；内线单独收细，17px 下五条线不糊成一块 */
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.2 4.5v15M14.8 4.5v15M3.5 9.5h17M3.5 14.5h17" stroke-width="1.4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3 2"/></svg>',
};

/* 锁图标：牌背、R18 小标与更新面板共用 */
export const LOCK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';

/* 选择器类型分类法。法典 / 画风 / 构图 / 图包均可由 codexes.json 按 type 接入。
   某类型在 codexes.json 里没有对应 type 的真法典时，显示其 placeholders（点击只提示「即将上线」，进不去）。
   将来给某本加 type:"string"/"composition"/"pack" 即自动变为可加载、该类占位被忽略。
   ⚠ 2026-08-31 类型名统一成两字并新增「构图」（装构图/服装/场景，成员曾塞在画风串里）。
   「构图」这个名字与将来的服装类典存在已知张力，是维护者定案，别改名——见 docs/decisions/法典重归类.md。 */
const CODEX_TYPES = [
  { id: 'codex', name: '法典', sub: '按分类查词条', icon: 'book' },
  { id: 'string', name: '画风', sub: '画师词典与画风串', icon: 'palette' },
  { id: 'composition', name: '构图', sub: '构图 · 服装 · 场景', icon: 'grid' },
  { id: 'pack', name: '图包', sub: '社区原图与生成参数', icon: 'image', placeholders: [
    { title: '精选构图图包', meta: '原图直出 · 含 NAI 生成参数' },
  ] },
];

/* 电脑端每类是一卷：书脊与卷头都写「卷一 / 卷二…」 */
const VOLUME_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const volumeLabel = index => `卷${VOLUME_NUMERALS[index] || index + 1}`;
const RECENT_UPDATE_MS = 7 * 24 * 3600 * 1000;

const codexType = c => (c && c.type) || 'codex';
const codexPickerTitle = c => c?.selectorTitle || c?.title || '';
const realCodexesOfType = typeId => state.codexes.filter(c => codexType(c) === typeId);
const typeIconOf = c => (CODEX_TYPES.find(t => t.id === codexType(c)) || CODEX_TYPES[0]).icon;
const codexImagedPct = c => (c?.entryCount ? Math.round(Number(c.imagedCount || 0) / Number(c.entryCount) * 100) : 0);
/* 线路图站点的红点：最新一期更新在 7 天内 */
const isRecentlyUpdated = c => {
  const latest = updateFilterDefinitions(c).find(filter => filter.latest);
  return Boolean(latest && Number.isFinite(latest.time) && Date.now() - latest.time < RECENT_UPDATE_MS);
};
/* 外部数据源：书与图都托管在别人站上（只用来打「外部源」小标） */
const isExternalCodex = c => /^https?:/i.test(String(c?.dataUrl || ''));
/* NovelAI 官方标记，由官方图描成的单色矢量：深底那版的锚点与手柄本就是从笔尖里挖掉的，
   所以填 currentColor 后浅底深底都成立，不需要两套图。 */
const V5_MARK = '<svg viewBox="0 0 64 64" focusable="false" aria-hidden="true"><path fill-rule="evenodd" fill="currentColor" d="M27.05,0.03 26.39,0.35 25.92,0.92 19.14,15.67 13.01,27.79 9.43,34.04 6.04,39.02 5.78,39.68 5.77,40.34 6.1,41.22 8.97,43.42 10.63,44.96 12.55,47.17 14.71,50.25 14.93,50.32 25.36,39.9 24.77,37.26 24.84,35.77 25.2,34.39 25.7,33.29 26.45,32.19 27.71,31 29.03,30.16 29.08,1.58 28.93,0.92 28.37,0.29 27.71,0.01ZM36.3,0 35.64,0.27 35.22,0.7 34.92,1.58 34.93,29.99 34.99,30.21 36.08,30.83 37.56,32.19 38.5,33.61 38.8,34.39 39.21,36.16 39.23,37.26 38.64,39.9 49.07,50.31 49.29,50.25 51.45,47.17 53.38,44.96 55.68,42.9 57.88,41.24 58.23,40.34 58.21,39.68 57.96,39.02 55.78,35.93 52.96,31.31 48.58,23.16 43.08,11.93 38.07,0.92 37.4,0.19ZM28.81,43.32 17.23,54.87 19.15,59.94 20.18,63.24 20.66,63.73 21.54,64 42.46,64 43.34,63.7 43.94,63.02 45.08,59.28 46.77,54.87 41.36,49.45 41.14,49.44 36.8,53.77 36.67,53.99 36.79,55.98 36.47,57.08 35.69,58.4 34.53,59.36 33.87,59.75 32.99,60 31.01,59.99 29.69,59.52 28.81,58.91 28.15,58.17 27.45,56.86 27.18,55.32 27.42,53.77 28.28,52.23 29.25,51.34 30.79,50.61 32.11,50.45 33.21,50.58 37.62,46.21 37.77,45.85 35.19,43.32 33.65,43.88 32.11,44.01 30.35,43.87Z"/></svg>';
const N5_LAUNCH_CODEX_IDS = new Set(['artist_nai5_personal', 'nai5_community_pack']);
const N5_LAUNCH_END_AT = Date.parse('2026-09-17T00:00:00+08:00');
const N5_LAUNCH_NOTICE_KEY = 'nai5-launch-notice:2026-08';

export const isN5LaunchCodex = c => N5_LAUNCH_CODEX_IDS.has(c?.id || '');

/* 版面右下角的日期戳：取上线两本里较新的版本日期，统一补零成 2026.08.26 – ver 5.0。
   版本号形如 2026.8.26，按字符串排会把 12 月排到 8 月前面，所以拆成数字比。 */
const parseCodexVersion = value => {
  const m = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(String(value || '').trim());
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
};
function n5LaunchStamp(list) {
  const latest = list.map(c => parseCodexVersion(c?.version))
    .filter(Boolean)
    .sort((a, b) => (a.y - b.y) || (a.m - b.m) || (a.d - b.d))
    .pop();
  const pad = n => String(n).padStart(2, '0');
  return latest ? `${latest.y}.${pad(latest.m)}.${pad(latest.d)} – ver 5.0` : 'ver 5.0';
}

/* 两本时写「两本」更像人话，将来多一本会自动退回「3 本」 */
const n5BooksLabel = count => (count === 2 ? '两本' : `${count} 本`);

function n5LaunchMode() {
  try {
    const mode = new URLSearchParams(window.location.search).get('n5Launch');
    if (mode === 'off') return { active: false, forceNotice: false };
    if (mode === 'preview') return { active: true, forceNotice: true };
  } catch {
    // URL 参数不可读时仍按正式上线窗口判断。
  }
  return { active: Date.now() < N5_LAUNCH_END_AT, forceNotice: false };
}

/* 模型例图优先展示模型来源；其余书沿用原图能力签。 */
const codexExampleLabel = c => {
  const model = String(c?.exampleModel || '').trim();
  return model ? `${model}模型例图` : '';
};

/* 书卡状态签只放能力：模型来源 / 原图能力 → NSFW。
   NSFW 解锁/未解锁两枚签同时留在 DOM，由 .locked 类切换，避免刷新整张书卡。
   更新日期和「外部源」写在副标题里（renderCodexSub）：更新日就是收录版本那天，另起一枚签是重复，
   窄书卡上还会被裁成半个字。 */
export function renderCodexChips(c = {}) {
  const hasOriginal = c.hasOriginal === true;
  const exampleLabel = codexExampleLabel(c);
  const chips = document.body.classList.contains('local-edition') ? [] : [
    exampleLabel ? `<span class="ci-chip model-example">${esc(exampleLabel)}</span>` :
    `<span class="ci-chip orig ${hasOriginal ? 'has-orig' : 'no-orig'}">${hasOriginal ? '含原图' : '无原图'}</span>`,
  ];
  if (c.nsfw) {
    chips.push(`<span class="ci-chip nsfw">NSFW</span><span class="ci-chip lock">${LOCK_ICON}NSFW</span>`);
  }
  return chips.join('');
}

/* 书卡副标题：作者 · 日期 · 外部源。作者名长时只截作者，日期段不截。
   有更新批次时日期写成强调色「11.30更新」，代替同一天的版本号。 */
export function renderCodexSub(c = {}) {
  const local = document.body.classList.contains('local-edition');
  /* 版本恰好是「外部源」时不和外部源标记重复说一遍 */
  const version = c.version === '外部源' ? '' : String(c.version || '');
  const updateLabel = local ? '' : updateFilterDefinitions(c).find(filter => filter.latest)?.label || '';
  const parts = [
    updateLabel ? `<em class="ci-upd">${esc(updateLabel)}</em>` : esc(version),
    !local && isExternalCodex(c) ? '外部源' : '',
  ].filter(Boolean);
  return `<span class="ci-sub ci-sub-split"><span class="ci-by">${esc(c.author || '未知作者')}</span>` +
    (parts.length ? `<span class="ci-when"> · ${parts.join(' · ')}</span>` : '') + '</span>';
}

/* 选择器封面：codexes.json 的 `cover` 字段（本站书＝该书图片目录下的缩略图文件名，
   外部源书＝对方站上的相对路径，两者都由 thumbUrl 按该书的 assetPathMode 解析）。
   没写就退化成占位块（渐变 + 类型图标），不会显示成坏图；换封面＝改这一行数据，不用动代码。 */
export function codexCoverUrl(c) {
  if (!c?.cover) return '';
  // coverCodexId：封面借用别本的图片前缀时才需要写（如合并册沿用的历史资源目录）
  return thumbUrl({ image: c.cover, assetRev: c.coverRev || '', assetCodexId: c.coverCodexId || '' }, c);
}

/* 封面构图只接受有界数值；独立 scale 与原有 hover transform 叠加。
   未配置时不输出 style 属性，继续使用各表面的默认构图。 */
export function codexCoverStyle(c) {
  const framing = coverFraming(c);
  if (!framing) return '';
  const { x, y, scale } = framing;
  return ` style="object-position:${x}% ${y}%;transform-origin:${x}% ${y}%;scale:${scale}"`;
}

function coverFraming(c) {
  const framing = c?.coverFraming;
  if (!framing || typeof framing !== 'object' || Array.isArray(framing)) return null;
  const bounded = (value, min, max, fallback) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  return { x: bounded(framing.x, 0, 100, 50), y: bounded(framing.y, 0, 100, 50), scale: bounded(framing.scale, 1, 2, 1) };
}

/* 详情横幅与法典选择器必须服从同一份 cover 元数据；只有未配置封面时，
   才回退到首条有图词条，供收藏总览等虚拟法典继续正常显示。 */
export function codexBannerCoverEntry(c = {}) {
  if (c.cover) {
    return {
      image: c.cover,
      assetRev: c.coverRev || '',
      assetCodexId: c.coverCodexId || '',
    };
  }
  return (Array.isArray(c.entries) ? c.entries : []).find(entry => hasEntryImage(entry) && !isEntryAccessBlocked(entry)) || null;
}
const pickerActiveCodex = () => (state.favoritesView || state.siteSearchView) ? state.browseCodex : state.codex;
const pickerActiveCodexId = () => pickerActiveCodex()?.id || '';
const hasActiveSearch = () => Boolean(state.searchPlan?.hasActiveSearch || state.query.trim() || state.searchFilterValues?.length);
const EMPTY_ACCESS_ENTRIES = Object.freeze([]);
const EMPTY_ACCESS_PATHS = Object.freeze([]);
let accessViews = new WeakMap();
let searchGroupViews = new WeakMap();
let refreshPickerContent = () => {};

const codexUiActions = {
  loadCodex: async () => {},
  applyFilter: () => {},
  applySearch: async () => {},
  cancelSearchWork: () => {},
  syncUrlState: () => {},
  closeMobileSidebar: () => {},
  openLightbox: () => {},
  updateVirtualCards: () => {},
  loadUpdates: async () => [],
  openUpdateBatch: async () => {},
  isContentBlocked: () => false,
  bookPreviews: () => [],
};

export function setCodexUiActions(actions = {}) {
  Object.assign(codexUiActions, actions);
}

export function invalidateAccessViewMemo() {
  accessViews = new WeakMap();
  searchGroupViews = new WeakMap();
}

/* 自绘法典选择器：PC = 四卷（每类一卷并排，打开的那卷占满，其余收成书脊）；
   移动端 = 线路图（每类一条竖向线路，书是线上的站，全部展开）。
   两套布局都沿用 `.codex-type[data-type]` / `.codex-item[data-id]` 与 `.locked/.active`，
   verify_ui 与 updateCodexPickerState 靠这几个钩子。原生 #codexSelect 仅做值同步。 */
export function setupCodexPicker() {
  const sel = $('#codexSelect');
  const btn = $('#codexBtn');
  const menu = $('#codexMenu');
  if (!btn || !menu) return;

  let activeType = null;  // 四卷里当前打开的那一卷
  let picking = null;
  const cancelPick = () => {
    picking?.controller.abort();
    picking = null;
  };
  let dismissN5LaunchNotice = () => {};
  let updateBatches = null;  // updates.json 的批次；卷头「最近新增」读它，载入前为 null
  const n5Launch = n5LaunchMode();
  const n5LaunchActive = n5Launch.active && state.codexes.some(isN5LaunchCodex);
  document.body.classList.toggle('n5-launch-active', n5LaunchActive);

  /* 已打开那卷的书脊被卷体盖住、tabindex=-1，方向键要跳过它 */
  const focusableItems = () => [...menu.querySelectorAll('.n5-launch-book, .codex-type, .vr-cap, .codex-item, .codex-door')]
    .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
  const focusItem = index => {
    const list = focusableItems();
    if (!list.length) return;
    list[(index + list.length) % list.length].focus();
  };
  const focusPreferredItem = ({ preventScroll = n5LaunchActive } = {}) => {
    if (menu.hidden) return;
    const target = (n5LaunchActive && menu.querySelector('.n5-launch-panel')) ||
      menu.querySelector('.codex-item.active') || focusableItems()[0];
    target?.focus({ preventScroll });
  };
  const mobileLayout = window.matchMedia('(max-width: 600px)');
  const isMobile = () => mobileLayout.matches;
  let renderedMobile = isMobile();
  let renderingMenu = false;
  const pickerScroll = new Map();
  const scrollContainers = () => [menu, ...menu.querySelectorAll('.vol-grid')];
  const scrollKey = element => element === menu ? (renderedMobile ? 'metro' : 'volumes')
    : `volume:${element.closest('.codex-vol').querySelector('.codex-type').dataset.type}`;
  // offsetTop 不含书卡的入场 translate；恢复浏览位置不能跟着动画中间帧偏移。
  const layoutTop = element => {
    let top = 0;
    for (let node = element; node; node = node.offsetParent) top += node.offsetTop;
    return top;
  };
  const bookOffset = (book, container) => {
    let top = layoutTop(book) - layoutTop(container) - container.clientTop - container.scrollTop;
    for (let node = book.parentElement; node && node !== container; node = node.parentElement) top -= node.scrollTop;
    return top;
  };
  const scrollPosition = container => {
    const bounds = container.getBoundingClientRect();
    const book = [...container.querySelectorAll('.codex-item[data-id], .n5-launch-book[data-id]')]
      .filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > bounds.top + container.clientTop && rect.top < bounds.top + container.clientHeight;
      })
      .sort((a, b) => bookOffset(a, container) - bookOffset(b, container))[0];
    return { top: container.scrollTop, left: container.scrollLeft,
      anchor: book ? { id: book.dataset.id, launch: book.classList.contains('n5-launch-book'), offset: bookOffset(book, container) } : null };
  };
  const rememberPickerScroll = () => {
    // 媒体查询已变、旧 DOM 尚未重排时，CSS 可能先把旧 scrollTop 夹成 0，不能覆盖检查点。
    if (menu.hidden || renderingMenu || renderedMobile !== isMobile()) return;
    scrollContainers().forEach(element => pickerScroll.set(scrollKey(element), scrollPosition(element)));
  };
  const restoreScrollPosition = (container, position) => {
    if (!position) return;
    const anchor = position.anchor;
    const book = anchor && [...container.querySelectorAll('.codex-item[data-id], .n5-launch-book[data-id]')]
      .find(element => element.dataset.id === anchor.id && element.classList.contains('n5-launch-book') === anchor.launch);
    const top = book ? container.scrollTop + bookOffset(book, container) - anchor.offset : position.top;
    container.scrollTop = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
    container.scrollLeft = Math.max(0, Math.min(position.left, container.scrollWidth - container.clientWidth));
  };
  const restorePickerScroll = fallback => {
    scrollContainers().forEach(element => restoreScrollPosition(element,
      pickerScroll.get(scrollKey(element)) || (fallback && { top: 0, left: 0, anchor: fallback.anchor })));
  };
  menu.addEventListener('scroll', rememberPickerScroll, { capture: true, passive: true });
  /* 四卷比按钮宽得多：窄桌面上「按钮左沿 + 菜单宽」会超出视口，往左收回来。手机端走 fixed，不处理。 */
  const placeMenu = () => {
    menu.style.left = '';
    if (menu.hidden || isMobile()) return;
    // 弹层正在从上角缩放时，变换后的可见右沿还未达到最终宽度。
    const right = btn.parentElement.getBoundingClientRect().left + menu.offsetWidth + btn.parentElement.clientLeft;
    const overflow = right - (document.documentElement.clientWidth - 14);
    if (overflow > 0) menu.style.left = `${-Math.ceil(overflow)}px`;
  };
  /* 入场跟着面板走：里面的东西按离起点的远近错开出场，--cascade-d 交给 CSS 当 animation-delay。
     距离量到元素盒子最近的那一点；后插进来的样图、最近新增继承最近祖先的值。 */
  const CASCADE_ANCHORS = '.codex-vol, .vol-head, .vh-text, .vol-recent, .codex-item, .codex-soon-banner, .codex-door-wrap, .n5-launch-panel, .metro-badge, .metro-bday';
  const CASCADE_MS_PER_PX = 0.16;
  const CASCADE_MAX_DELAY = 200;
  const cascadeFrom = (root, originX, originY, start) => {
    const base = root.getBoundingClientRect();
    root.querySelectorAll(CASCADE_ANCHORS).forEach(element => {
      const rect = element.getBoundingClientRect();
      const left = rect.left - base.left;
      const top = rect.top - base.top;
      const dx = Math.max(0, left - originX, originX - (left + rect.width));
      const dy = Math.max(0, top - originY, originY - (top + rect.height));
      const delay = Math.min(CASCADE_MAX_DELAY, start + Math.hypot(dx, dy) * CASCADE_MS_PER_PX);
      element.style.setProperty('--cascade-d', `${Math.round(delay)}ms`);
    });
  };
  /* 起点是按钮左下角：窄桌面面板被 placeMenu 往左推时，生长点也跟着按钮。
     量面板左沿时生长点要在面板左上角（CSS 默认），缩放起点那一帧左沿才不偏。 */
  const buttonOriginX = () => Math.round(btn.getBoundingClientRect().left - menu.getBoundingClientRect().left);
  const openDirect = ({ focus = false } = {}) => {
    // 上一次换书留下的「按下」淡化，只属于那一次关闭
    menu.classList.remove('is-choosing');
    menu.style.transformOrigin = '';
    renderMenu();
    menu.inert = false;
    menu.hidden = false;
    placeMenu();
    const originX = buttonOriginX();
    menu.style.transformOrigin = `${originX}px 0`;
    cascadeFrom(menu, originX, 0, 24);
    ensureUpdates();
    celebratePickerOpen();
    btn.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    rememberPickerScroll();
    if (focus) requestAnimationFrame(() => { focusPreferredItem(); rememberPickerScroll(); });
  };
  const closeDirect = ({ focusButton = false } = {}) => {
    cancelPick();
    menu.inert = true;
    menu.hidden = true;
    releasePickerImages();
    btn.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    if (focusButton) btn.focus({ preventScroll: true });
  };
  registerHistoryLayer('codex-menu', {
    isOpen: () => !menu.hidden,
    open: () => openDirect(),
    close: () => closeDirect({ focusButton: true }),
  });
  const open = ({ focus = false, historyMode = 'push' } = {}) => {
    const replaceLayer = isMobile() && topHistoryLayerId() === 'banner-about';
    if (replaceLayer) closeBannerAbout();
    openDirect({ focus });
    if (isMobile() && historyMode !== 'none') {
      openHistoryLayer('codex-menu', { mode: replaceLayer ? 'replace' : historyMode });
    }
  };
  const close = ({ focusButton = false, historyMode = 'back' } = {}) => {
    cancelPick();
    // 手机登记过的层随本次打开会话保留到真正关闭，跨回桌面也要消费。
    if (historyMode !== 'none' && topHistoryLayerId() === 'codex-menu' && closeHistoryLayer('codex-menu')) return;
    closeDirect({ focusButton });
  };
  closePickerRef = close;   // 供外部模块（本地编辑模式）正确收起选择器，含移动端托管历史层

  /* 换书接力的起点：按下那本书的封面图和它露出来的那一格（frame）。四本卷的样张条以条里第一张（就是封面）
     为准、只露它自己那一窄条；没配封面、图还没载好时不飞，横幅照常原地换。
     framing 是新书横幅封面的构图，替身落定时要和横幅取景一致。 */
  const switchOrigin = (c, source) => {
    if (!source || !c?.cover) return null;
    const strip = source.querySelector('.vb-strip img');
    const img = strip || source.querySelector('.ci-cover > img') || source.querySelector('.n5b-cover img');
    if (!img || !img.complete || !img.naturalWidth) return null;
    if (img.matches('.ci-cover > img') && !img.classList.contains('is-loaded')) return null;
    const frame = strip || img.closest('.ci-cover, .n5b-cover');
    if (!frame) return null;
    const framing = coverFraming(c);
    return { img, frame, framing: framing && { x: framing.x / 100, y: framing.y / 100, scale: framing.scale } };
  };

  const chooseCodex = (c, source) => {
    if (!c) return;
    if (isCodexLocked(c)) { showNsfwLockedHint(); return; }
    if (picking?.id === c.id) return;
    dismissN5LaunchNotice();
    menu.querySelectorAll('.is-selecting').forEach(el => el.classList.remove('is-selecting'));
    source?.classList.add('is-selecting');
    const changed = state.favoritesView || state.siteSearchView || sel.value !== c.id;
    if (!changed) {
      close({ focusButton: true });
      return;
    }
    // 等正文时仍可直接改选，关闭菜单或系统返回即取消。落地前才量封面，
    // 这样滚过菜单、跨过断点也能从真正按下的书卡起飞，不必提前锁住旧书。
    cancelPick();
    const request = { id: c.id, controller: new AbortController(), source };
    picking = request;
    prioritizeBookCover(request);
    source?.setAttribute('aria-busy', 'true');
    const activate = () => {
      const consumeLayer = topHistoryLayerId() === 'codex-menu';
      const item = request.source?.isConnected ? request.source
        : [...menu.querySelectorAll('[data-id]')].find(el => el.dataset.id === c.id);
      const origin = switchOrigin(c, item);
      picking = null;
      menu.classList.add('is-choosing');
      close({ focusButton: true, historyMode: 'none' });
      sel.value = c.id;
      return { consumeLayer, origin };
    };
    void codexUiActions.loadCodex(c.id, {
      historyMode: 'push', transition: 'route', signal: request.controller.signal, activate, userSwitch: true,
    }).finally(() => {
      if (picking === request) {
        picking = null;
        resumeBookCovers(request);
      }
      clearTimeout(request.resume);
      if (picking?.source === request.source) return;
      request.source?.removeAttribute('aria-busy');
      request.source?.classList.remove('is-selecting');
    });
  };

  // 旋转屏幕、切换卷或刷新权限都会重建按钮。把等待状态和回焦目标交给新节点。
  const bindBookChoice = (c, item) => {
    item.onclick = () => chooseCodex(c, item);
    if (!picking || picking.id !== c?.id) return;
    // 活动推荐与普通书卡可能同时展示同一本，只跟随原入口。
    if (item.classList.contains('n5-launch-book') !== picking.source?.classList.contains('n5-launch-book')) return;
    picking.source = item;
    item.classList.add('is-selecting');
    item.setAttribute('aria-busy', 'true');
  };

  /* 卷头「最近新增」的点击：进那本书并落到那一批，和顶栏「最近更新」的行点击同一条路 */
  const chooseBatch = (codexId, batchId) => {
    const c = state.codexes.find(item => item.id === codexId);
    if (!c || !batchId) return;
    if (isCodexLocked(c)) { showNsfwLockedHint(); return; }
    dismissN5LaunchNotice();
    const consumeLayer = topHistoryLayerId() === 'codex-menu';
    close({ focusButton: true, historyMode: 'none' });
    // 更新批次也可能取消。原生选中值随 renderCodexView 一起提交。
    void codexUiActions.openUpdateBatch({ codexId: c.id, batchId, consumeLayer });
  };

  /* 更新索引顶栏开站时就在载，这里只是复用同一个 Promise；载好时菜单若开着，把占位换成「最近新增」 */
  const ensureUpdates = () => {
    if (updateBatches) return;
    Promise.resolve(codexUiActions.loadUpdates()).then(list => {
      updateBatches = Array.isArray(list) ? list : [];
      if (menu.hidden) return;
      menu.querySelectorAll('.vol-recent.is-pending').forEach(el => {
        const t = buildTypes().find(item => item.id === el.dataset.type);
        if (t) el.outerHTML = recentHTML(t);
      });
      menu.querySelectorAll('.vol-grid[data-layout="strips"] .vbook[data-id]').forEach(addPreviewStrip);
    }, () => { updateBatches = []; });
  };

  /* 4 本卷「样张条」：封面位换成封面 + 书内几张竖图并排（构建时挑好，codexes.json 写 previews 可单独指定）。
     未解锁的书保持牌背；带 nsfw 标记的样图只给已解锁访客看；索引里没有就保持单张封面。 */
  const addPreviewStrip = card => {
    if (card.classList.contains('locked') || card.querySelector('.vb-strip')) return;
    const c = state.codexes.find(item => item.id === card.dataset.id);
    if (!c) return;
    const previews = (codexUiActions.bookPreviews(c.id) || [])
      .filter(item => (!item.nsfw || state.allowNsfw) && !codexUiActions.isContentBlocked({ id: item.id, _srcCodexId: c.id }));
    if (!previews.length) return;
    const framing = c.coverFraming && typeof c.coverFraming === 'object' ? c.coverFraming : null;
    const cover = codexCoverUrl(c);
    const shots = [
      ...(cover ? [{ url: cover, position: framing ? `${framing.x ?? 50}% ${framing.y ?? 50}%` : '' }] : []),
      ...previews.map(item => ({ url: thumbUrl({ image: item.image, assetRev: item.assetRev, assetCodexId: item.assetCodexId }, c) })),
    ].slice(0, 4);
    const strip = document.createElement('span');
    strip.className = 'vb-strip';
    strip.setAttribute('aria-hidden', 'true');
    strip.innerHTML = shots.map((shot, s) =>
      `<img src="${esc(shot.url)}" alt="" loading="lazy" decoding="async" style="--s:${s}${shot.position ? `;object-position:${shot.position}` : ''}">`).join('');
    card.querySelector('.ci-cover')?.appendChild(strip);
  };

  /* 卷头「最近新增」：这一类里访客看得到的最近一次更新（维护者给某本书那一批标了 pickerHidden 的不算）。
     条数按访客能看到的算（未解锁 NSFW 用 safeCount）。样图来自 updates.json 的 samples：与书内样张统一自动抽取，
     成人书或维护者指定的成人档样图带 nsfw 标记、只给已解锁的访客看。没有能看的图时改画「新增分布」——这一批落在
     哪几个目录、各多少条；连目录都数不出才用「待配图」卡顶上；索引里没有这一类的更新时退回前几本的封面。 */
  const visibleUpdateCount = book => (state.allowNsfw ? book.count : book.safeCount);
  const recentForType = t => {
    const open = new Map(t.real.filter(c => !isCodexLocked(c)).map(c => [c.id, c]));
    for (const batch of updateBatches || []) {
      const books = batch.books
        .filter(book => !book.pickerHidden && open.has(book.codexId) && visibleUpdateCount(book) > 0)
        .map(book => ({ ...book, meta: open.get(book.codexId), shown: visibleUpdateCount(book) }))
        .sort((a, b) => b.shown - a.shown);
      if (books.length) return { batch, books };
    }
    return null;
  };
  const mergeDirs = books => {
    const totals = new Map();
    books.forEach(book => (state.allowNsfw ? book.dirs : book.safeDirs)
      .forEach(([name, count]) => totals.set(name, (totals.get(name) || 0) + count)));
    return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 3);
  };
  /* 所长生日（birthday.js）：所长的书所在那一卷（法典），卷头「最近新增」那一格临时换成戴生日帽的所长头像，其余各卷照常；
     手机线路图没有这一格，挂在那条线的线路牌下面。打开选择器时头像看得见就在两侧「噗噗」各放一下礼花。
     点头像或「送上祝福」送一份祝福（birthday-wishes.js），和横幅生日签共用一个总数；连点有连击章（birthday-fx.js）；「生日贺卡」打开祝福墙（birthday-wall.js）。 */
  const birthdayPicker = () => (state.codexes || []).some(isBirthdayCodex);
  const birthdayHTML = cls => {
    watchWishes();
    return `<span class="${cls}"><button type="button" class="bd-avatar" tabindex="-1" aria-label="送上祝福">` +
      `<img src="assets/birthday/suozhang-avatar.webp" alt="" decoding="async">${PARTY_HAT_HTML}</button>` +
      `<span class="bd-text"><b>生日快乐</b><small>法典创作者 · 所长</small>` +
      `<span class="bd-actions"><button type="button" class="bd-wish" tabindex="-1">送上祝福${wishCountHTML()}</button>` +
      '<button type="button" class="bd-wall-btn" tabindex="-1">生日贺卡</button></span></span></span>';
  };
  const celebratePicker = () => {
    const avatar = [...menu.querySelectorAll('.bd-avatar')].find(el => el.getClientRects().length);
    if (!avatar) return;
    const r = avatar.getBoundingClientRect();
    const layer = viewportConfettiLayer();
    const y = r.top + r.height * 0.55;
    const shot = { spread: 40, count: 12, reach: 70 + r.height * 0.4, fall: 110 };
    burstConfetti(layer, r.left - 2, y, { ...shot, angle: -62 });
    window.setTimeout(() => burstConfetti(layer, r.right + 2, y, { ...shot, angle: -118 }), 180);
  };
  let birthdayEnterTimer = 0;
  const celebratePickerOpen = () => {
    if (!birthdayPicker()) return;
    // 生日帽落到头上的那一下只在打开时播（styles.css 的 .bd-enter），之后换卷、刷新不再重播
    menu.classList.add('bd-enter');
    window.clearTimeout(birthdayEnterTimer);
    birthdayEnterTimer = window.setTimeout(() => menu.classList.remove('bd-enter'), 1000);
    window.setTimeout(() => { if (!menu.hidden) celebratePicker(); }, 320);
  };
  const pickerCombo = createWishCombo();
  menu.addEventListener('click', ev => {
    const wallButton = ev.target.closest('.bd-wall-btn');
    if (wallButton) { void openBirthdayWall(wallButton, birthdayBookStats()); return; }
    const avatar = ev.target.closest('.bd-avatar, .bd-wish')?.closest('.vol-bday, .metro-bday')?.querySelector('.bd-avatar');
    if (!avatar) return;
    const counted = sendWish();
    const r = avatar.getBoundingClientRect();
    const layer = viewportConfettiLayer();
    pickerCombo({
      target: avatar, layer, x: r.right - r.width * 0.12, y: r.top + r.height * 0.1, counted, full: wishPageFull(),
      burst: () => burstConfetti(layer, r.left + r.width / 2, r.top + r.height * 0.35,
        { angle: -90, spread: 110, count: 7, reach: 40 + r.height * 0.3, fall: 90 }),
      big: () => { celebratePicker(); flipPartyHat(avatar); },
    });
  });

  const recentHTML = t => {
    if (t.real.some(isBirthdayCodex)) return birthdayHTML('vol-recent vol-bday');
    if (!updateBatches) return `<span class="vol-recent is-pending" data-type="${esc(t.id)}" aria-hidden="true"></span>`;
    // 旧版索引（线上数据还没用新脚本重建时）没有样图、分布和可见条数，整块退回封面
    const recent = updateBatches.some(batch => batch.books.some(book => book.hasPreview)) ? recentForType(t) : null;
    if (!recent) return t.real.length ? `<span class="vol-collage" aria-hidden="true">${t.real.slice(0, 4).map(c => miniCover(c, 'vc-card')).join('')}</span>` : '';
    const { batch, books } = recent;
    const lead = books[0];
    const total = books.reduce((sum, book) => sum + book.shown, 0);
    const [, month, day] = String(batch.date).split('-').map(Number);
    const when = `${month}.${day}`;
    const what = books.length > 1 ? `${codexPickerTitle(lead.meta)} 等 ${books.length} 本` : codexPickerTitle(lead.meta);
    const target = codexId => `data-recent-codex="${esc(codexId)}" data-recent-batch="${esc(batch.id)}"`;
    const samples = books
      .flatMap(book => book.samples.map(sample => ({ ...sample, book })))
      .filter(sample => (!sample.nsfw || state.allowNsfw) &&
        !codexUiActions.isContentBlocked({ id: sample.id, _srcCodexId: sample.book.codexId }))
      .slice(0, 4);
    const dirs = samples.length ? [] : mergeDirs(books);
    let visual;
    if (samples.length) {
      visual = `<span class="vol-collage vr-fan" style="--k:${samples.length}">` + samples.map((sample, j) =>
        `<button type="button" class="vc-card vr-card" style="--j:${j}" tabindex="-1" ${target(sample.book.codexId)} ` +
        `aria-label="${esc(codexPickerTitle(sample.book.meta))} ${when} 新增">` +
        `<img src="${esc(thumbUrl({ image: sample.image, assetRev: sample.assetRev, assetCodexId: sample.assetCodexId }, sample.book.meta))}" alt="" loading="lazy" decoding="async"></button>`).join('') +
        `</span>`;
    } else if (dirs.length) {
      const top = dirs[0][1];
      visual = `<button type="button" class="vr-dist" tabindex="-1" ${target(lead.codexId)} aria-label="${esc(what)} ${when} 新增分布">` +
        `<span class="vr-dist-k">新增分布</span>` +
        dirs.map(([name, count], i) =>
          `<span class="vr-row" style="--i:${i};--w:${Math.max(6, Math.round(count / top * 100))}%">` +
          `<span class="vr-name">${esc(name)}</span><b>${count.toLocaleString()}</b><span class="vr-bar"></span></span>`).join('') +
        `</button>`;
    } else {
      visual = `<span class="vol-collage vr-fan" style="--k:3">` +
        `<span class="vc-card vr-blank" style="--j:0"></span><span class="vc-card vr-blank" style="--j:1"></span>` +
        `<button type="button" class="vc-card vr-card vr-num" style="--j:2" tabindex="-1" ${target(lead.codexId)} aria-label="${esc(what)} ${when} 新增">` +
        `${TYPE_ICONS.image}<i>待配图</i></button></span>`;
    }
    return `<span class="vol-recent">` +
      `<button type="button" class="vr-cap" ${target(lead.codexId)}>` +
      `<span class="vr-k">最近新增</span><b>+${total.toLocaleString()}<i>条</i></b>` +
      `<span class="vr-sub">${when} · ${esc(codexPickerTitle(lead.meta))}` +
      (books.length > 1 ? ` <span class="vr-more">等 ${books.length} 本</span>` : '') + `</span></button>` +
      visual + `</span>`;
  };

  /* 类型清单：每类带真实法典 real[] 与是否占位 soon。
     锁定的书排到本类末尾，扣着的牌聚在一起；权限变化时菜单整体重建，顺序随之复原。 */
  const buildTypes = () => CODEX_TYPES.map(t => {
    const books = realCodexesOfType(t.id).filter(book => book.id !== 'community');
    const real = [...books.filter(c => !isCodexLocked(c)), ...books.filter(isCodexLocked)];
    return { ...t, real, soon: real.length === 0 };
  }).filter(t => !document.body.classList.contains('local-edition') || t.real.length > 0);

  /* 封面槽：占位块永远在底下垫着，图加载成功才淡入盖上去；图挂了/没配封面都自然露出占位，不会有破图 */
  // 原生 lazy 的提前范围大于整个手机菜单。只在进入菜单可视区域前一行开始取图。
  const nearbyCovers = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || menu.hidden || !menu.contains(target) || !target.dataset.coverSrc) continue;
      if (picking?.holdCovers && !picking.source?.contains(target)) continue;
      nearbyCovers.unobserve(target);
      target.src = target.dataset.coverSrc;
      delete target.dataset.coverSrc;
    }
  }, { root: menu, rootMargin: '64px 0px' }) : null;

  // 用户已选书时，先给开头数据留带宽。慢请求上限一秒半，之后菜单仍能正常浏览。
  function prioritizeBookCover(request) {
    if (!nearbyCovers || !isMobile()) return;
    request.holdCovers = true;
    for (const img of menu.querySelectorAll('.stn .ci-cover img')) {
      if (request.source?.contains(img)) {
        if (img.dataset.coverSrc) {
          nearbyCovers.unobserve(img);
          img.src = img.dataset.coverSrc;
          delete img.dataset.coverSrc;
        }
      } else if (!img.complete && img.hasAttribute('src')) {
        img.dataset.coverSrc = img.getAttribute('src');
        img.removeAttribute('src');
      }
    }
    request.resume = setTimeout(() => {
      if (picking === request) resumeBookCovers(request);
    }, 1500);
  }

  function resumeBookCovers(request) {
    if (!request.holdCovers || menu.hidden) return;
    request.holdCovers = false;
    for (const img of menu.querySelectorAll('img[data-cover-src]')) {
      nearbyCovers.unobserve(img);
      nearbyCovers.observe(img);
    }
  }

  // 关闭后书卡会在下次打开时重建。保留已显影的图供退场，释放没下完的图给新书。
  function releasePickerImages() {
    nearbyCovers?.disconnect();
    for (const img of menu.querySelectorAll('img[src]')) {
      if (img.complete) continue;
      img.onerror = img.onload = null;
      img.removeAttribute('src');
    }
  }

  const coverSlot = (iconKey, url = '', c = null, extra = '', defer = false) =>
    `<span class="ci-cover">` +
    `<span class="ci-ph">${TYPE_ICONS[iconKey]}</span>` +
    (url ? `<img ${defer && nearbyCovers ? 'data-cover-src' : 'src'}="${esc(url)}" alt="" loading="lazy" decoding="async" fetchpriority="low"${codexCoverStyle(c)}>` : '') +
    `<span class="ci-veil">${LOCK_ICON}</span>` + extra +
    `</span>`;

  const bindCoverReveal = (item, fallback) => {
    const img = item.querySelector('.ci-cover img');
    if (!img) return;
    if (fallback) img.onerror = () => {
      if (!img.hasAttribute('src')) return;
      img.onerror = null;
      if (img.isConnected && !menu.hidden) img.src = fallback;
    };
    const reveal = () => img.classList.add('is-loaded');
    if (img.complete && img.naturalWidth) reveal();
    else img.onload = reveal;   // 失败时保持透明，露出下面的占位块
    if (img.dataset.coverSrc) nearbyCovers.observe(img);
  };

  /* 一本书一个按钮：variant = 'vbook'（四卷里的等大书卡）| 'stn'（线路图上的站）。
     两种都是 .codex-item[data-id]，状态签与锁态同一套：含原图 / NSFW 两枚都进 DOM，靠 .locked 二选一。 */
  const makeRealItem = (c, variant) => {
    const locked = isCodexLocked(c);
    const active = pickerActiveCodexId() === c.id;
    const n5Featured = n5LaunchActive && isN5LaunchCodex(c);
    const pct = codexImagedPct(c);
    const count = Number(c.entryCount || 0);
    const cover = codexCoverUrl(c);
    // 手机线路图同时列出全部书，44px 封面优先复用与横幅相同的小图。
    const small = variant === 'stn' && cover
      ? bannerCardUrl(codexBannerCoverEntry(c), c, coverFraming(c)?.scale) : '';
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `codex-item ${variant}${locked ? ' locked' : ''}${active ? ' active' : ''}`;
    item.dataset.id = c.id;
    item.setAttribute('aria-disabled', locked ? 'true' : 'false');
    /* 锁定状态不写进 aria-label：解锁后只改类不重建，写了会残留成过期描述；由 aria-disabled + title 表达 */
    item.setAttribute('aria-label',
      `${codexPickerTitle(c)}，${c.author || '未知作者'}，${count} 条词条，配图率 ${pct}%${n5Featured ? '，V5 新上线' : ''}`);
    if (active) item.setAttribute('aria-current', 'true');
    if (locked) item.title = NSFW_LOCKED_MESSAGE;
    const ring = `<span class="ci-ring" style="--p:${pct}" title="配图率 ${pct}%" aria-hidden="true"><i></i></span>`;
    const stat = `<span class="ci-n"><b>${count.toLocaleString()}</b><i>条</i></span>${ring}`;
    const main =
      `<span class="ci-main">` +
      // 书名一行排不下时省略；悬停给出书的全名
      `<span class="ci-head"><span class="ci-name" title="${esc(c.title || codexPickerTitle(c))}">${esc(codexPickerTitle(c))}</span>` +
      (active ? '<span class="ci-now">当前</span>' : '') +
      (n5Featured ? '<span class="ci-n5-chip">V5</span>' : '') + `</span>` +
      renderCodexSub(c) +
      `<span class="ci-tags">${renderCodexChips(c)}</span>` +
      `</span>`;
    item.innerHTML = variant === 'stn'
      ? coverSlot(typeIconOf(c), small || cover, c, '', true) + main + `<span class="stn-stat">${stat}</span>` +
        (isRecentlyUpdated(c) ? '<span class="stn-fresh" aria-hidden="true"></span>' : '')
      : coverSlot(typeIconOf(c), cover, c, `<span class="vb-stat">${stat}</span>`) + main;
    bindCoverReveal(item, small && cover);
    bindBookChoice(c, item);
    return item;
  };

  const makeSoonItem = (t, ph, variant) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `codex-item ${variant} soon`;
    item.dataset.soon = t.id;
    item.innerHTML =
      coverSlot(t.icon) +
      `<span class="ci-main">` +
      `<span class="ci-head"><span class="ci-name">${esc(ph.title)}</span></span>` +
      `<span class="ci-sub">${esc(ph.meta || '')}</span>` +
      `<span class="ci-tags"><span class="ci-soon-chip">占位册</span></span>` +
      `</span>`;
    item.onclick = () => toast(`「${t.name}」即将上线`, '');
    return item;
  };

  const makeSoonBanner = t => {
    const b = document.createElement('div');
    b.className = 'codex-soon-banner';
    b.innerHTML = `${TYPE_ICONS.clock}<span><b>${esc(t.name)}</b> 即将上线 —— 下面是预览，一切内容均为占位，非实际内容。</span>`;
    return b;
  };

  const makeN5LaunchPanel = () => {
    if (!n5LaunchActive) return null;
    const featured = state.codexes.filter(isN5LaunchCodex);
    if (!featured.length) return null;
    const entries = featured.reduce((sum, c) => sum + Number(c.entryCount || 0), 0);
    const stamp = n5LaunchStamp(featured);
    const panel = document.createElement('section');
    panel.className = 'n5-launch-panel';
    panel.tabIndex = -1;
    panel.setAttribute('aria-label', 'NovelAI V5 新模型法典');
    /* 左栏标题、右栏书目，中间靠 1px 竖线分栏；日期戳窄屏时换到整块右下角（.n5-stamp-foot）。 */
    panel.innerHTML =
      `<div class="n5-launch-head">` +
      `<span class="n5-brand">${V5_MARK}</span>` +
      `<span class="n5-eyebrow">NEW · NOVELAI V5</span>` +
      `<strong>新模型法典</strong>` +
      `<small>${n5BooksLabel(featured.length)} · ${entries.toLocaleString()} 条词条</small>` +
      `<span class="n5-stamp">${esc(stamp)}</span>` +
      `</div>` +
      `<div class="n5-launch-books">${featured.map(c => {
        const shortTitle = c.id === 'artist_nai5_personal' ? '画师词典' : '社区精选图包';
        const count = Number(c.entryCount || 0);
        const cover = codexCoverUrl(c);
        return `<button type="button" class="n5-launch-book" data-id="${esc(c.id)}" ` +
          `aria-label="${esc(shortTitle)}，${count} 条词条">` +
          `<span class="n5b-cover">` +
          (cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async"${codexCoverStyle(c)}>` : '') +
          `</span>` +
          `<span class="n5b-main">` +
          `<span class="n5b-name">${esc(shortTitle)}</span>` +
          `<span class="n5b-sub">${esc(c.author || '未知作者')}</span>` +
          `</span>` +
          `<span class="n5b-n">${count.toLocaleString()}<i>条</i></span>` +
          `<span class="n5-tag">V5</span>` +
          `</button>`;
      }).join('')}</div>` +
      `<span class="n5-stamp n5-stamp-foot">${esc(stamp)}</span>` +
      `<span class="n5-wm" aria-hidden="true">V5</span>`;
    panel.querySelectorAll('.n5-launch-book').forEach(book => {
      bindBookChoice(featured.find(c => c.id === book.dataset.id), book);
    });
    return panel;
  };

  const fillItems = (container, t, variant) => {
    if (t.soon) {
      (t.placeholders || []).forEach(ph => container.appendChild(makeSoonItem(t, ph, variant)));
    } else {
      t.real.forEach(c => container.appendChild(makeRealItem(c, variant)));
    }
  };

  /* 入场动效按序号错开：--i 交给 CSS 算 animation-delay */
  const indexChildren = (container, start = 0) => {
    [...container.children].forEach((el, i) => el.style.setProperty('--i', start + i));
    return start + container.children.length;
  };
  const typeCount = t => (t.soon ? (t.placeholders || []).length : t.real.length);
  const typeEntries = t => t.real.reduce((sum, c) => sum + Number(c.entryCount || 0), 0);
  /* 书脊小封面与卷头拼贴共用；data-lock-id 让 updateCodexPickerState 就地切换锁态 */
  const miniCover = (c, cls) => {
    const url = codexCoverUrl(c);
    return `<span class="${cls}${isCodexLocked(c) ? ' locked' : ''}" data-lock-id="${esc(c.id)}">` +
      (url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async"${codexCoverStyle(c)}>` : '') +
      `</span>`;
  };

  /* PC：四卷。每类一卷并排，打开的那卷靠 flex-grow 过渡撑开，其余收成书脊。
     卷体只给打开的那卷渲染、换卷时同步替换——`.codex-item[data-id]` 永远只列这一卷（verify_ui 依赖）。 */
  const renderVolumes = types => {
    menu.classList.add('volumes');
    menu.classList.remove('metro');
    menu.innerHTML = '';
    // 本地版允许从零法典启动；此时选择器只需要下面的“法典管理”门。
    if (!types.length) return;
    if (!activeType || !types.some(t => t.id === activeType)) {
      const preferred = codexType(pickerActiveCodex());
      activeType = types.some(t => t.id === preferred) ? preferred : types[0].id;
    }
    const vols = document.createElement('div');
    vols.className = 'codex-vols';
    vols.style.setProperty('--n', types.length);
    const volumes = types.map((t, index) => {
      const section = document.createElement('section');
      section.className = `codex-vol cat-${t.id}`;
      section.style.setProperty('--i', index);
      const spine = document.createElement('button');
      spine.type = 'button';
      spine.className = 'codex-type vol-spine';
      spine.dataset.type = t.id;
      spine.title = t.sub;
      spine.setAttribute('aria-controls', `codexVol-${t.id}`);
      spine.setAttribute('aria-label', `${volumeLabel(index)} ${t.name}，${typeCount(t)} 本`);
      spine.innerHTML =
        `<span class="vs-no">${volumeLabel(index)}</span>` +
        `<span class="vs-ico">${TYPE_ICONS[t.icon]}</span>` +
        `<span class="vs-name">${esc(t.name)}</span>` +
        `<span class="vs-n">${t.soon ? '<span class="codex-soon-tag">占位</span>' : `<b>${t.real.length}</b>本`}</span>` +
        `<span class="vs-thumbs" aria-hidden="true">${t.real.slice(0, 3).map(c => miniCover(c, 'vs-thumb')).join('')}</span>`;
      spine.onclick = () => setActive(t.id, { fromSpine: spine });
      const body = document.createElement('div');
      body.className = 'vol-body';
      body.id = `codexVol-${t.id}`;
      section.append(spine, body);
      vols.appendChild(section);
      return { t, index, section, spine, body };
    });
    const fillVolume = ({ t, index, body }) => {
      const head = document.createElement('header');
      head.className = 'vol-head';
      head.innerHTML =
        `<span class="vh-text"><span class="vh-no">${volumeLabel(index)}</span>` +
        `<span class="vh-name">${TYPE_ICONS[t.icon]}<b>${esc(t.name)}</b></span>` +
        `<span class="vh-sub">${esc(t.sub)}</span>` +
        (t.soon ? '' : `<span class="vh-stats"><span><b>${t.real.length}</b> 本 · <b>${typeEntries(t).toLocaleString()}</b> 条词条</span> · <span>圆环＝配图率</span></span>`) +
        `</span>` + recentHTML(t);
      const grid = document.createElement('div');
      grid.className = 'vol-grid';
      const count = typeCount(t);
      /* 卷内一律等大，排法按本数换，目的都是让竖构图的封面别被横着裁成一条：
         ≤3 本一行高卡；4 本 2×2「样张条」——封面位换成封面 + 书内几张竖图并排；
         5 本起两列「书架」——竖版封面在左、文字在右，法典的封面画成精装书（行多了网格内部滚动）。 */
      const layout = count <= 3 ? 'row' : count === 4 ? 'strips' : 'shelf';
      grid.dataset.layout = layout;
      grid.style.setProperty('--cols', count <= 3 ? Math.max(1, count) : 2);
      fillItems(grid, t, 'vbook');
      indexChildren(grid);
      if (layout === 'strips') grid.querySelectorAll('.vbook[data-id]').forEach(addPreviewStrip);
      if (layout === 'shelf') {
        // 封面只有 80 宽，条数与圆环挪进文字栏
        grid.querySelectorAll('.vbook').forEach(card => {
          const stat = card.querySelector('.ci-cover .vb-stat');
          if (stat) card.querySelector('.ci-main').appendChild(stat);
        });
      }
      body.replaceChildren(head, ...(t.soon ? [makeSoonBanner(t)] : []), grid);
    };
    /* 换卷：旧卷内容留一个替身贴住旧卷不动的那条边淡出，真身当场清空，
       `.codex-item[data-id]` 仍然只列打开的那一卷（verify_ui 依赖）。替身淡完再摘掉；减少动态效果时没有淡出，当场摘。 */
    const leaveVolume = (body, anchorRight) => {
      if (!body.childElementCount) return;
      const ghost = body.cloneNode(true);
      ghost.removeAttribute('id');
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      ghost.classList.add('vol-ghost');
      ghost.classList.toggle('anchor-right', anchorRight);
      ghost.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
      ghost.querySelectorAll('[data-id], [data-lock-id], [data-recent-batch]').forEach(element => {
        element.removeAttribute('data-id');
        element.removeAttribute('data-lock-id');
        element.removeAttribute('data-recent-batch');
      });
      body.after(ghost);
      const fade = ghost.getAnimations().find(animation => animation.animationName === 'picker-out');
      if (fade) fade.finished.then(() => ghost.remove(), () => ghost.remove());
      else ghost.remove();
    };
    const setActive = (id, { fromSpine = null } = {}) => {
      rememberPickerScroll();
      const fromIndex = volumes.findIndex(v => v.t.id === activeType);
      activeType = id;
      const toIndex = volumes.findIndex(v => v.t.id === id);
      // 首次打开时卷内跟着面板一起铺开（openDirect 统一排时间）；点书脊换卷才走下面这套
      const switching = Boolean(fromSpine) && fromIndex >= 0 && fromIndex !== toIndex;
      // 点的书脊在旧卷右边：新卷向左撑开、右边不动，内容从右边进来；在左边则相反
      const fromRight = switching && toIndex > fromIndex;
      vols.classList.toggle('enter-from-left', switching && !fromRight);
      vols.classList.toggle('enter-from-right', fromRight);
      menu.querySelectorAll('.vol-ghost').forEach(ghost => ghost.remove());
      volumes.forEach(v => {
        const open = v.t.id === id;
        v.section.classList.toggle('is-open', open);
        v.spine.classList.toggle('active', open);
        v.spine.setAttribute('aria-expanded', open ? 'true' : 'false');
        v.spine.tabIndex = open ? -1 : 0;
        v.body.inert = !open;
        if (open) {
          v.body.classList.toggle('anchor-right', fromRight);
          fillVolume(v);
        } else {
          if (switching && v.index === fromIndex) leaveVolume(v.body, !fromRight);
          v.body.replaceChildren();
        }
      });
      // 宽度过渡先走 60ms 再进，起点是被点书脊那一侧的上角
      if (switching) {
        const opened = volumes[toIndex].body;
        cascadeFrom(opened, fromRight ? opened.getBoundingClientRect().width : 0, 0, 60);
      }
      restorePickerScroll();
      // 键盘换卷：被按的书脊随即藏到卷体后面，焦点交给新卷的第一本
      if (fromSpine && document.activeElement === fromSpine) {
        menu.querySelector('.codex-vol.is-open .codex-item')?.focus({ preventScroll: true });
      }
      rememberPickerScroll();
    };
    vols.addEventListener('click', ev => {
      const recent = ev.target.closest('[data-recent-batch]');
      if (recent) chooseBatch(recent.dataset.recentCodex, recent.dataset.recentBatch);
    });
    menu.appendChild(vols);
    setActive(activeType);
  };

  /* 手机：线路图。每类一条竖向线路，线路牌 + 一站一本，全部展开随面板滚动；
     手机上没有「选类型」这一步，所以不渲染 .codex-type。 */
  const renderMetro = types => {
    menu.classList.add('metro');
    menu.classList.remove('volumes');
    menu.innerHTML = '';
    let order = 0;
    types.forEach((t, index) => {
      const line = document.createElement('section');
      line.className = `metro-line cat-${t.id}${t.soon ? ' soon' : ''}`;
      line.style.setProperty('--li', index);
      line.innerHTML =
        `<div class="metro-badge" style="--i:${order}"><span class="mb-pill">${TYPE_ICONS[t.icon]}` +
        `<b>${esc(t.name)}</b><span class="mb-n">${t.soon ? '占位' : `${t.real.length} 本`}</span></span>` +
        `<span class="mb-sub">${esc(t.sub)}</span></div>`;
      if (t.real.some(isBirthdayCodex)) line.insertAdjacentHTML('beforeend', birthdayHTML('metro-bday'));
      if (t.soon) line.appendChild(makeSoonBanner(t));
      const track = document.createElement('div');
      track.className = 'metro-track';
      fillItems(track, t, 'stn');
      order = indexChildren(track, order + 1);
      line.appendChild(track);
      menu.appendChild(line);
    });
  };

  const renderMenu = () => {
    releasePickerImages();
    renderedMobile = isMobile();
    renderingMenu = true;
    if (isMobile()) renderMetro(buildTypes());
    else renderVolumes(buildTypes());
    const launchPanel = makeN5LaunchPanel();
    if (launchPanel) menu.prepend(launchPanel);
    const management = codexUiActions.createManagementDoor?.();
    if (management) menu.appendChild(management);
    renderingMenu = false;
  };
  refreshPickerContent = () => {
    if (menu.hidden) {
      // 关着的菜单也不能留旧样图；下次打开由 renderMenu 按最新权限重建。
      menu.querySelectorAll('.vol-recent, .vb-strip').forEach(element => element.remove());
      return;
    }
    const focused = menu.contains(document.activeElement) ? document.activeElement : null;
    rememberPickerScroll();
    renderMenu();
    placeMenu();
    // 重建后的内容照样从按钮那一角铺开（面板已经停稳，只排内容的时间）
    cascadeFrom(menu, buttonOriginX(), 0, 24);
    restorePickerScroll();
    if (focused) {
      const target = [...menu.querySelectorAll('button')].find(element =>
        element.className === focused.className &&
        ['id', 'type', 'recentCodex', 'recentBatch'].every(key => element.dataset[key] === focused.dataset[key]));
      (target || menu.querySelector('.codex-item.active') || focusableItems()[0])?.focus({ preventScroll: true });
    }
    rememberPickerScroll();
  };

  const setupN5LaunchNotice = () => {
    if (!n5LaunchActive) return;
    if (!n5Launch.forceNotice) {
      try {
        if (window.localStorage.getItem(N5_LAUNCH_NOTICE_KEY) === 'seen') return;
      } catch {
        // 隐私模式或禁用存储时，保留本次会话内的提示行为。
      }
    }
    let notice = null;
    let acknowledged = false;
    const remove = () => {
      if (!notice) return;
      const current = notice;
      notice = null;
      current.classList.remove('show');
      window.setTimeout(() => current.remove(), 220);
    };
    const acknowledge = () => {
      acknowledged = true;
      if (!n5Launch.forceNotice) {
        try {
          window.localStorage.setItem(N5_LAUNCH_NOTICE_KEY, 'seen');
        } catch {
          // 存储不可用时只关闭当前页面内的提示。
        }
      }
      remove();
    };
    dismissN5LaunchNotice = acknowledge;
    const show = () => {
      if (acknowledged || notice || document.querySelector('.n5-launch-notice')) return;
      const featured = state.codexes.filter(isN5LaunchCodex);
      const entries = featured.reduce((sum, c) => sum + Number(c.entryCount || 0), 0);
      notice = document.createElement('aside');
      notice.className = 'n5-launch-notice';
      notice.setAttribute('aria-label', 'NovelAI V5 上线提示');
      notice.innerHTML =
        `<button class="n5-notice-close" type="button" aria-label="关闭 V5 上线提示">×</button>` +
        `<span class="n5-brand">${V5_MARK}</span>` +
        `<span class="n5-eyebrow">NEW · NOVELAI V5</span>` +
        `<strong class="n5-notice-title">新模型法典上线</strong>` +
        `<p class="n5-notice-sub">${n5BooksLabel(featured.length)}新法典 · ` +
        `<b>${entries.toLocaleString()}</b> 条词条</p>` +
        `<div class="n5-notice-actions">` +
        `<button class="n5-btn solid n5-notice-open" type="button">查看新法典</button>` +
        `<button class="n5-btn ghost n5-notice-later" type="button">以后再说</button>` +
        `</div>` +
        `<span class="n5-stamp">${esc(n5LaunchStamp(featured))}</span>` +
        `<span class="n5-wm" aria-hidden="true">V5</span>`;
      notice.querySelector('.n5-notice-close').onclick = ev => {
        ev.stopPropagation();
        acknowledge();
      };
      notice.querySelector('.n5-notice-later').onclick = ev => {
        ev.stopPropagation();
        acknowledge();
      };
      notice.querySelector('.n5-notice-open').onclick = ev => {
        ev.stopPropagation();
        acknowledge();
        open({ focus: false });
        requestAnimationFrame(() => menu.querySelector('.n5-launch-panel')?.focus({ preventScroll: true }));
      };
      document.body.appendChild(notice);
      requestAnimationFrame(() => notice?.classList.add('show'));
    };
    const reveal = () => window.setTimeout(show, 260);
    if (document.documentElement.classList.contains('intro-done')) reveal();
    else document.addEventListener('intro:settle', reveal, { once: true });
  };

  btn.onclick = ev => {
    ev.stopPropagation();
    dismissN5LaunchNotice();
    if (menu.hidden && document.body.classList.contains('community-view') && !ev.target.closest('.codex-arrow')) {
      document.dispatchEvent(new Event('community:return-atlas'));
      return;
    }
    if (menu.hidden) open({ focus: true });
    else close();
  };
  btn.onkeydown = ev => {
    if (menu.hidden && document.body.classList.contains('community-view') && (ev.key === 'Enter' || ev.key === ' ')) return;
    if ((ev.key === 'Enter' || ev.key === ' ' || ev.key === 'ArrowDown') && menu.hidden) {
      ev.preventDefault();
      open({ focus: true });
    } else if (!menu.hidden && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault();
      focusItem(ev.key === 'ArrowUp' ? -1 : 0);
    }
  };
  menu.onkeydown = ev => {
    const list = focusableItems();
    const current = list.indexOf(document.activeElement);
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close({ focusButton: true });
    } else if (ev.key === 'Tab') {
      close();
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      focusItem(current + 1);
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') {
      ev.preventDefault();
      focusItem(current - 1);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      focusItem(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      focusItem(list.length - 1);
    }
  };
  bindOutsideDismiss([menu, btn, $('#bookPending')], () => {
    if (!menu.hidden) close();
  });
  window.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !menu.hidden) close({ focusButton: true });
  });
  mobileLayout.addEventListener('change', () => {
    if (menu.hidden) return;
    // 只在跨断点时重排；手机地址栏/软键盘改变高度不应重建书卡或重置滚动。
    const focused = document.activeElement;
    const departingScroll = pickerScroll.get(renderedMobile ? 'metro' : `volume:${activeType}`)
      || pickerScroll.get('volumes');
    const restoreFocus = menu.contains(focused);
    const focusedBook = state.codexes.find(c => c.id === focused?.dataset.id);
    if (focusedBook) activeType = codexType(focusedBook);
    const focusSelector = focused?.classList.contains('n5-launch-book') ? '.n5-launch-book' :
      focused?.classList.contains('codex-item') ? '.codex-item' :
      focused?.classList.contains('codex-door') ? '.codex-door' : '.codex-type';
    renderMenu();
    placeMenu();
    restorePickerScroll(departingScroll);
    if (isMobile() && !getManagedHistoryEntry()?.layers.some(layer => layer.id === 'codex-menu')) {
      openHistoryLayer('codex-menu', { mode: topHistoryLayerId() === 'banner-about' ? 'replace' : 'push' });
    }
    if (restoreFocus) {
      const target = [...menu.querySelectorAll(focusSelector)].find(el =>
        el.dataset.id === focused?.dataset.id && el.dataset.type === focused?.dataset.type);
      if (target) target.focus({ preventScroll: true });
      else focusPreferredItem({ preventScroll: true });
    }
    rememberPickerScroll();
  });
  window.addEventListener('resize', () => {
    if (!menu.hidden) placeMenu();
  });
  ensureUpdates();
  setupN5LaunchNotice();
}

/* 当前书和锁态通常就地更新；权限变化额外重建样图，保留展开卷、滚动位置和键盘焦点。
   R18 小标的解锁/未解锁两态、封面模糊与锁蒙版全部挂在 .locked 类上，由 CSS 切换。 */
export function updateCodexPickerState({ refreshContent = false } = {}) {
  if (refreshContent) refreshPickerContent();
  document.querySelectorAll('#codexMenu .codex-item').forEach(it => {
    if (!it.dataset.id) return;  // 跳过占位条目
    const c = state.codexes.find(item => item.id === it.dataset.id);
    const locked = isCodexLocked(c);
    const active = pickerActiveCodexId() === c?.id;
    it.classList.toggle('locked', locked);
    it.classList.toggle('active', active);
    it.setAttribute('aria-disabled', locked ? 'true' : 'false');
    if (active) it.setAttribute('aria-current', 'true');
    else it.removeAttribute('aria-current');
    if (locked) it.title = NSFW_LOCKED_MESSAGE;
    else it.removeAttribute('title');
  });
  // 书脊小封面与卷头拼贴只跟锁态走
  document.querySelectorAll('#codexMenu [data-lock-id]').forEach(el => {
    el.classList.toggle('locked', isCodexLocked(state.codexes.find(item => item.id === el.dataset.lockId)));
  });
}

export function accessHiddenCount() {
  if (!state.codex) return 0;
  return accessViewSnapshot().hiddenCount;
}

export function lockedCodexCount() {
  return (state.codexes || []).filter(isCodexLocked).length;
}

function showAccessLockedHint() {
  if (!state.allowNsfw) showNsfwLockedHint();
  else showR18gLockedHint();
}

export function syncCodexPickerCounts(codex = state.codex) {
  const meta = state.codexes?.find(item => item.id === codex?.id);
  if (!meta || !codex) return false;
  if (typeof codex.entryCount === 'number') meta.entryCount = codex.entryCount;
  if (typeof codex.imagedCount === 'number') meta.imagedCount = codex.imagedCount;
  return true;
}

export function visibleEntryCount() {
  const snapshot = accessViewSnapshot();
  return snapshot.visibleCount ?? Math.max(0, Number(state.codex?.entryCount || 0) - snapshot.hiddenCount);
}

/* ---------------- ??? ---------------- */
let treeEnterTimer = 0;
let resultEnterTimer = 0;
const treeBranchAnimations = new Map();

function syncTreeBranchState(item, expanded) {
  const row = item.firstElementChild;
  const kids = item.lastElementChild;
  if (!kids?.classList.contains('tree-children')) return;
  item.classList.toggle('collapsed', !expanded);
  kids.inert = !expanded;
  kids.setAttribute('aria-hidden', String(!expanded));
  const arrow = row.querySelector('.tw-arrow');
  arrow.setAttribute('aria-expanded', String(expanded));
  arrow.setAttribute('aria-label', `${expanded ? '收起' : '展开'}目录：${row.querySelector('.tw-name').textContent}`);
}

function cancelTreeBranchMotion(kids) {
  treeBranchAnimations.delete(kids);
  cancelUiMotion(kids);
  kids.classList.remove('tree-branch-moving');
}

function setTreeBranchExpanded(item, expanded, { animate = true } = {}) {
  const kids = item.lastElementChild;
  if (!kids?.classList.contains('tree-children')) return;
  if (animate && item.classList.contains('collapsed') === !expanded) return;
  const related = [...treeBranchAnimations.keys()].filter(branch => branch === kids || kids.contains(branch) || branch.contains(kids));
  const canAnimate = animate && item.isConnected && kids.animate && !prefersReducedMotion()
    && !document.documentElement.classList.contains('motion-off') && !item.closest('#sidebar.closed');
  // 祖先正在展开时点子目录，先保留当前画面，再按最新子树终态重测，避免旧高度截断内容。
  const moving = canAnimate ? [kids, ...related.filter(branch => branch !== kids && branch.contains(kids))].map(branch => ({
    branch,
    height: branch.getBoundingClientRect().height,
    opacity: Number(getComputedStyle(branch).opacity),
  })) : [];
  related.forEach(cancelTreeBranchMotion);
  syncTreeBranchState(item, expanded);
  const targets = moving.map(record => ({
    ...record,
    expanded: !record.branch.parentElement.classList.contains('collapsed'),
    heightTo: record.branch.parentElement.classList.contains('collapsed') ? 0 : record.branch.scrollHeight,
  }));
  for (const { branch, height, opacity, expanded: opening, heightTo } of targets) {
    if (!height && !heightTo) continue;
    branch.classList.add('tree-branch-moving');
    const animation = animateUi(branch, [
      { height: `${height}px`, opacity: height ? opacity : 0 },
      { height: `${heightTo}px`, opacity: opening ? 1 : 0 },
    ], { duration: opening ? 240 : 190 });
    if (!animation) {
      branch.classList.remove('tree-branch-moving');
      continue;
    }
    treeBranchAnimations.set(branch, animation);
    const finish = () => {
      if (treeBranchAnimations.get(branch) !== animation) return;
      treeBranchAnimations.delete(branch);
      branch.classList.remove('tree-branch-moving');
      refreshTreeSpy();
    };
    animation.finished.then(finish, finish);
  }
  if (animate) refreshTreeSpy();
}

function bindTreeSelection(row, action) {
  const name = row.querySelector('.tw-name');
  name.setAttribute('role', 'button');
  name.setAttribute('aria-label', `选择目录：${name.textContent}`);
  name.setAttribute('aria-disabled', row.getAttribute('aria-disabled') || 'false');
  name.tabIndex = 0;
  row.onclick = action;
  name.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  };
}

// 增量补书不应收起用户正在看的目录，或把焦点拉回搜索框。
export function refreshSearchNavigation() {
  const nav = $('#tree');
  const rail = $('#chipRail');
  const active = document.activeElement;
  const focusRow = nav.contains(active) && active.closest('.tree-row');
  const focusChip = rail.contains(active) && active.closest('.rail-chip');
  const branches = new Map();
  for (const arrow of nav.querySelectorAll('.tw-arrow[aria-expanded]')) {
    branches.set(arrow.closest('.tree-row').dataset.path, arrow.getAttribute('aria-expanded') === 'true');
  }
  const top = nav.scrollTop;
  const left = rail.scrollLeft;
  renderTree({ branches });
  renderCategoryRail({ animate: false, reveal: false });
  nav.scrollTop = top;
  rail.scrollLeft = left;
  if (focusRow) {
    const row = [...nav.querySelectorAll('.tree-row')].find(el => el.dataset.path === focusRow.dataset.path);
    row?.querySelector(active.classList.contains('tw-arrow') ? '.tw-arrow' : '.tw-name')?.focus({ preventScroll: true });
  } else if (focusChip) {
    [...rail.children].find(el => el.dataset.path === focusChip.dataset.path)?.focus({ preventScroll: true });
  }
}

export function renderTree({ branches } = {}) {
  if (state.favoritesView) return;
  const nav = $('#tree');
  const shouldAnimate = nav.dataset.codexId !== (state.codex?.id || '');
  clearTimeout(treeEnterTimer);
  nav.classList.remove('tree-entering');
  [...treeBranchAnimations.keys()].forEach(cancelTreeBranchMotion);
  nav.innerHTML = '';   // 同时清掉了 .tree-spy 指示条，下面 reset 后由下次滚动更新重建
  resetTreeSpy();
  nav.dataset.codexId = state.codex?.id || '';
  const searching = hasActiveSearch();
  const allActive = (!searching || state.siteSearchView) && !state.activePath.length;
  const all = document.createElement('div');
  all.className = 'tree-row' + (allActive ? ' active' : '');
  all.dataset.path = '';
  all.innerHTML = `<span class="tw-arrow"></span><span class="tw-name">全部</span><span class="tw-count">${visibleEntryCount()}</span>`;
  bindTreeSelection(all, () => selectPath([], all));
  nav.appendChild(all);
  buildNodes(visibleTree(), nav, [], 0, branches);
  renderArtistDivisionSwitch(nav);
  if (shouldAnimate) {
    /* 只给可见行编错峰序号——折叠子树里的行不占号，否则可见行延迟带空洞、节奏乱掉 */
    const visibleRows = [...nav.querySelectorAll('.tree-row')].filter(row => row.offsetParent !== null);
    visibleRows.forEach((row, i) => row.style.setProperty('--tree-i', String(Math.min(i, 18))));
    void nav.offsetWidth;
    nav.classList.add('tree-entering');
    /* 错峰播完即摘类：之后展开折叠分类时不再带着陈旧延迟补播入场动画 */
    treeEnterTimer = window.setTimeout(() => nav.classList.remove('tree-entering'), 720);
  }
}

/* ---------------- 浏览进度 ↔ 目录联动（scroll spy） ---------------- */
let spyLastPathKey = '';
let spyLastRowKey = '';
let spyLastIndex = 0;
let spyPointerIn = false;

export function setupTreeSpy() {
  const sidebar = $('#sidebar');
  if (!sidebar) return;
  /* 指针悬在侧栏上=用户在自己翻目录：指示条照常滑，但目录不自动滚，避免打架 */
  sidebar.addEventListener('pointerenter', () => { spyPointerIn = true; });
  sidebar.addEventListener('pointerleave', () => { spyPointerIn = false; });
}

export function resetTreeSpy() {
  spyLastPathKey = '';
  spyLastRowKey = '';
  spyLastIndex = 0;
}

/* 折叠开合后行的可见性变了：清缓存强制重解析一次 */
function refreshTreeSpy() {
  spyLastPathKey = '';
  spyLastRowKey = '';
  updateReadingSpy();
}

/* 阅读线（视口上沿下约 1/3，与 captureMasonryAnchor 同口径）落在哪张卡上，
   指示条就滑到目录里对应的分类行；由 masonry 的 rAF 虚拟滚动更新顺带驱动。
   命中折叠的子分类时不强行展开，退而指到其最深的可见祖先 */
export function updateReadingSpy(view) {
  const nav = $('#tree');
  const m = $('#masonry');
  if (!nav || !m) return;
  if (nav.closest?.('#sidebar.closed')) {
    // 闭栏期间字号、缩进、行高可能随断点改变。保留阅读索引，重开时重测当前行。
    spyLastPathKey = '';
    spyLastRowKey = '';
    return;
  }
  const spy = nav.querySelector('.tree-spy');
  // 分支高度过渡时先暂隐指示条，末轮结束按终态定位，避免逐帧重启其位移过渡。
  if (treeBranchAnimations.size) {
    if (spy) spy.hidden = true;
    resetTreeSpy();
    return;
  }
  // 只看所选时，卡片顺序和目录无关，指示条不跟。
  if (!state.codex || !state.placements.length || artistPickedView()) {
    if (spy) spy.hidden = true;
    resetTreeSpy();
    return;
  }
  const rawTop = view?.rawTop ?? -m.getBoundingClientRect().top;
  const anchorY = Math.max(0, rawTop + Math.min((view?.viewportHeight ?? window.innerHeight) * 0.32, 240));
  const P = state.placements;
  let i = Math.min(Math.max(spyLastIndex, 0), P.length - 1);
  const below = p => anchorY < p.top + p.height;
  if (below(P[i])) { while (i > 0 && below(P[i - 1])) i--; }
  else { while (i < P.length - 1 && !below(P[i])) i++; }
  spyLastIndex = i;
  // 今日画师是「全部」页的独立首卡，不代表已读到它原来所属的小组。
  // 过了这张卡再按正常目录跟随，避免开头先把侧栏拉到远处再拉回来。
  if (i === 0 && styleActive() && !state.activePath.length && !state.updateFilter
    && !state.favoritesView && !state.siteSearchView && !hasActiveSearch()
    && isFeaturedEntry(P[i].entry, state.codex)) {
    if (spy) spy.hidden = true;
    resetTreeSpy();
    return;
  }
  // 按画风展示时，卡片对到画风目录行（来源目录已不在侧栏里）
  const path = (styleActive() && P[i].entry.stylePath) || P[i].entry.path || [];
  const pathKey = path.join('\u0001');
  if (pathKey === spyLastPathKey && spy && !spy.hidden) return;
  spyLastPathKey = pathKey;
  let row = null;
  for (let d = path.length; d >= 1; d--) {
    const cand = nav.querySelector(`.tree-row[data-path="${CSS.escape(path.slice(0, d).join('\u0001'))}"]`);
    if (cand && !cand.closest('.tree-children[inert]') && cand.offsetParent !== null) { row = cand; break; }
  }
  if (!row) {
    if (spy) spy.hidden = true;
    spyLastRowKey = '';
    return;
  }
  if (row.dataset.path === spyLastRowKey && spy && !spy.hidden) return;
  spyLastRowKey = row.dataset.path;
  let el = spy;
  if (!el) {
    el = document.createElement('div');
    el.className = 'tree-spy';
    el.hidden = true;
    nav.prepend(el);
  }
  const navRect = nav.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  const top = Math.round(r.top - navRect.top + nav.scrollTop);
  const left = Math.round(r.left - navRect.left);   // 跟随行自身缩进：层级越深条越短越靠右
  if (el.hidden) {   // 新建/重建后的首次定位直接瞬移，别从旧书的位置飞过来
    el.style.transition = 'none';
    el.hidden = false;
  }
  el.style.width = `${Math.round(r.width)}px`;
  el.style.height = `${Math.round(r.height)}px`;
  el.style.translate = `${left}px ${top}px`;
  if (el.style.transition) {
    void el.offsetWidth;
    el.style.removeProperty('transition');
  }
  /* 目录滚动跟随：指示条快出目录视野时平滑带过去 */
  if (!spyPointerIn && !nav.contains(document.activeElement)) {
    const pad = 44;
    if (top < nav.scrollTop + pad || top + r.height > nav.scrollTop + nav.clientHeight - pad) {
      nav.scrollTo({ top: Math.max(0, top - nav.clientHeight * 0.38), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }
}

/* 法典选择器的收起入口。setupCodexPicker() 里把内部 close 挂上来，
   外部模块（本地编辑模式点「法典管理」时）据此正确收起，不必复制其历史层逻辑。 */
let closePickerRef = null;
export function closeCodexPicker(options = {}) {
  closePickerRef?.(options);
}

export function visibleTree() {
  return accessViewSnapshot().tree;
}

// 只缓存分级可见的候选，个人屏蔽、条件和收藏每次仍按实时状态过滤。
// 每本书保留最近一种权限和分法；离开已释放的虚拟法典不会把词条留在内存中。
function accessContext(codex, realBook) {
  const entries = codex?.entries || EMPTY_ACCESS_ENTRIES;
  return {
    codex, entries, length: entries.length, catalog: state.codexes,
    emptyPaths: codex?.emptyCategories || EMPTY_ACCESS_PATHS,
    categoryOrder: codex?.categoryOrder || EMPTY_ACCESS_PATHS,
    locked: isCodexLocked(codex), allowNsfw: state.allowNsfw, allowR18g: state.allowR18g,
    styleStamp: realBook && supportsArtistStyles(codex) && styleActive(codex) && artistDivision(codex),
  };
}

function matchesAccessContext(previous, next) {
  return previous && Object.keys(next).every(key => previous[key] === next[key]);
}

// 换书时在旧视图之外整理目录，落地时再核对权限。编辑或撤权期间的半成品不能复用。
export async function prepareAccessView(codex, signal) {
  if (!(codex?.entries?.length >= 1000)) return;
  const views = accessViews;
  const realBook = codex.view !== 'site-search' && codex.view !== 'favorites';
  const context = accessContext(codex, realBook);
  if (context.locked) return;
  const cached = views.get(context.entries);
  if (matchesAccessContext(cached, context)) return cached.visible;
  const groups = codex.view === 'site-search' && codex._sourceDirectoryTrees;
  const view = groups?.length && groups.every(group => group.entries)
    && groups.reduce((n, group) => n + group.entries.length, 0) === context.length
    && new Set(groups.map(group => group.entries[0]?.path?.[0])).size === groups.length
    ? await prepareSearchGroups(context, groups, signal)
    : await finishInSlices(buildAccessView(context, cached), signal);
  if (views === accessViews && matchesAccessContext(context, accessContext(codex, realBook))) {
    views.set(context.entries, { ...context, ...view });
    return view.visible;
  }
}

// 各书的展示分组互不重叠时，权限过滤、目录与锁定计数可以按书复用。
// 同名分组仍走完整合并。权限切换和编辑与整本缓存一起失效。
async function prepareSearchGroups(context, groups, signal) {
  const memo = searchGroupViews;
  const { catalog, allowNsfw, allowR18g } = context;
  const parts = [];
  for (const { entries } of groups) {
    let part = memo.get(entries);
    if (!part || part.catalog !== catalog || part.allowNsfw !== allowNsfw || part.allowR18g !== allowR18g) {
      const view = await finishInSlices(buildAccessView({ ...context, entries }), signal);
      part = { ...view, catalog, allowNsfw, allowR18g };
      memo.set(entries, part);
    }
    parts.push(part);
  }
  return {
    visible: [].concat(...parts.map(part => part.visible)),
    hiddenCount: parts.reduce((n, part) => n + part.hiddenCount, 0),
    tree: parts.flatMap(part => part.tree),
  };
}

function accessViewSnapshot() {
  const context = accessContext(state.codex, !state.favoritesView && !state.siteSearchView);
  const cached = accessViews.get(context.entries);
  if (matchesAccessContext(cached, context)) return cached;
  // 同步入口（特别是撤权）必须当帧完成，不能留下过期卡片。
  const steps = buildAccessView(context, cached);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const snapshot = { ...context, ...step.value };
  accessViews.set(context.entries, snapshot);
  return snapshot;
}

export function accessibleEntries() {
  return accessViewSnapshot().visible;
}

function* collectAccessRows({ entries, locked, styleStamp }) {
  const visible = [];
  const safeFirst = [], remaining = [];
  const allArtists = new Set();
  const visibleArtists = new Set();
  let others = 0, visibleOthers = 0;
  for (let i = 0; i < entries.length; i++) {
    if (i && !(i % 512)) yield;
    const entry = entries[i];
    const artist = styleStamp && isSinglePath(entry.path) ? artistOf(entry) : null;
    if (artist) allArtists.add(artist);
    else others++;
    if (locked || isEntryAccessBlocked(entry)) {
      if (styleStamp) remaining.push(entry);
      continue;
    }
    visible.push(entry);
    if (artist) visibleArtists.add(artist);
    else visibleOthers++;
    if (styleStamp) {
      const safe = !state.allowNsfw || (!isEntryNsfw(entry) && !entry.path?.some(isNsfwPathSegment));
      if (safe) safeFirst.push(entry);
      else remaining.push(entry);
    }
  }
  const visibleCount = visibleArtists.size + visibleOthers;
  const counts = { visible, hiddenCount: allArtists.size + others - visibleCount };
  if (styleStamp) counts.visibleCount = visibleCount;
  return { counts, candidates: styleStamp ? safeFirst.concat(remaining) : entries, safeCount: safeFirst.length };
}

function* buildAccessView(context, previous) {
  const { codex, emptyPaths, categoryOrder, locked, allowR18g, styleStamp } = context;
  if (codex?._head) return headAccessView(codex, locked);
  // 换分法只改画师的展示路径。目录仍重算，权限、书目、编辑或来源有变化就重选全部代表。
  const reuse = styleStamp && previous?.styleRows && matchesAccessContext(previous, { ...context, styleStamp: previous.styleStamp });
  const { counts, candidates, safeCount } = reuse ? previous.styleRows : yield* collectAccessRows(context);
  if (locked) return { ...counts, tree: [] };
  const root = new Map();
  const treeNode = (map, name) => {
    if (!map.has(name)) map.set(name, { name, count: 0, nsfwCount: 0, explicitNsfw: false, children: new Map() });
    return map.get(name);
  };
  // v5 画师词典按画风重排（原型）：单画师词典下的大类、小组按数据顺序先占位，「未归类」垫底；
  // 每位画师只计一次，有常规级备用图时不因首选来源受限而锁住整个小组。
  const skeleton = styleTreeSkeleton(codex);
  if (skeleton) {
    const top = treeNode(root, skeleton.name);
    for (const parent of skeleton.children) {
      const branch = treeNode(top.children, parent.name);
      for (const group of parent.children) treeNode(branch.children, group);
    }
  }
  const counted = new Set();
  const styleRows = reuse ? previous.styleRows : styleStamp ? { counts, candidates: [] } : null;
  let lastPath;
  const lastNodes = [];
  for (let i = 0; i < candidates.length; i++) {
    if (i && !(i % 512)) yield;
    const entry = candidates[i];
    if (!reuse) {
      if (!allowR18g && i >= safeCount && isR18gEntry(entry)) continue;
      if (styleStamp) {
        const key = artistOf(entry)?.canonicalEntryId || entry.id;
        if (counted.has(key)) continue;
        counted.add(key);
        styleRows.candidates.push(entry);
      }
    }
    const entryNsfw = isEntryNsfw(entry);
    const path = styleStamp ? entry.stylePath || entry.path : skeleton ? treePathOf(entry, codex) : entry.path;
    if (!Array.isArray(path)) continue;
    if (!lastPath || !samePath(lastPath, path)) {
      lastPath = path;
      lastNodes.length = 0;
      const explicitNsfwFrom = path.findIndex(isNsfwPathSegment);
      let level = root;
      path.forEach((name, index) => {
        const cur = treeNode(level, name);
        if (explicitNsfwFrom >= 0 && index >= explicitNsfwFrom) cur.explicitNsfw = true;
        lastNodes.push(cur);
        level = cur.children;
      });
    }
    for (const cur of lastNodes) {
      cur.count += 1;
      if (entryNsfw) cur.nsfwCount += 1;
    }
  }
  // 本地编辑器登记的空分类（还没有词条）：只保证节点存在，不计数。
  // 普通法典没有这个字段，行为完全不变。
  for (const path of emptyPaths || []) {
    if (!Array.isArray(path) || !path.length) continue;
    let node = root;
    for (const name of path) {
      if (!node.has(name)) node.set(name, { name, count: 0, nsfwCount: 0, explicitNsfw: false, children: new Map() });
      node = node.get(name).children;
    }
  }
  const toList = map => [...map.values()].map(n => ({
    name: n.name,
    count: n.count,
    /* 混合目录保持可进入；只有纯 NSFW 分支或显式名为 NSFW 的分支才锁。 */
    locked: Boolean(n.explicitNsfw || (n.count > 0 && n.nsfwCount === n.count)),
    children: toList(n.children),
  }));
  return { ...counts, styleRows, tree: sortCategoryTree(toList(root), categoryOrder) };
}

/* 整本无原图、但书目声明了 originalSections 的一级目录，在目录行上标「含原图」。 */
function treeOriginalSections() {
  return state.codex?.hasOriginal ? [] : originalSectionsOf(state.codex);
}

export function buildNodes(nodes, parent, prefix, depth, branches) {
  const originalSections = depth === 0 ? treeOriginalSections() : [];
  for (const nd of nodes) {
    if (!state.allowR18g && isR18gName(nd.name)) continue;  // 隐藏 R18G/重口 分类
    const path = prefix.concat(nd.name);
    const item = document.createElement('div');
    const locked = Boolean(nd.locked && !state.allowNsfw);
    const active = !locked && (!hasActiveSearch() || state.siteSearchView) && samePath(path, state.activePath);
    const activeAncestor = pathStartsWith(state.activePath, path);
    item.className = 'tree-item' + (depth >= 1 && !activeAncestor ? ' collapsed' : '');
    const row = document.createElement('div');
    row.className = 'tree-row' + (active ? ' active' : '') + (locked ? ' locked' : '');
    row.dataset.path = path.join('\u0001');
    row.dataset.locked = locked ? '1' : '';
    row.setAttribute('aria-disabled', locked ? 'true' : 'false');
    if (locked) row.title = NSFW_LOCKED_MESSAGE;
    const hasKids = nd.children && nd.children.length;
    row.innerHTML =
      `<span class="tw-arrow">${hasKids ? '▾' : ''}</span>` +
      `<span class="tw-name">${esc(nd.name)}</span>` +
      (originalSections.includes(nd.name)
        ? '<span class="tw-orig" title="这一节保留原图：放大后可拖入 NovelAI 读取生成参数">含原图</span>' : '') +
      `<span class="tw-count">${nd.count}</span>`;
    if (hasKids) {
      const arrow = row.querySelector('.tw-arrow');
      arrow.setAttribute('role', 'button');
      arrow.tabIndex = 0;
      const toggle = () => setTreeBranchExpanded(item, item.classList.contains('collapsed'));
      arrow.onclick = event => { event.stopPropagation(); toggle(); };
      arrow.onkeydown = event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle();
      };
    }
    bindTreeSelection(row, () => {
      if (locked) {
        showNsfwLockedHint();
        if (hasKids) setTreeBranchExpanded(item, true);
        return;
      }
      selectPath(path, row);
      if (hasKids) setTreeBranchExpanded(item, true);
      refreshTreeSpy();   // 展开后行可见性变了，指示条重解析
    });
    item.appendChild(row);
    if (hasKids) {
      const kids = document.createElement('div');
      kids.className = 'tree-children';
      buildNodes(nd.children, kids, path, depth + 1, branches);
      item.appendChild(kids);
      syncTreeBranchState(item, branches?.get(row.dataset.path) ?? !item.classList.contains('collapsed'));
    }
    parent.appendChild(item);
  }
}

export function selectPath(path, rowEl) {
  const parentScrollY = Math.max(0, window.scrollY || 0);
  const isMobile = window.matchMedia(SIDEBAR_DRAWER_MEDIA).matches;   // 抽屉侧栏：点完目录收起
  const routeChanged = !samePath(state.activePath, path) || (!state.siteSearchView && hasActiveSearch());
  if (isMobile) codexUiActions.closeMobileSidebar({ consumeLayer: routeChanged });
  if (!routeChanged) return;
  document.querySelectorAll('.tree-row.active').forEach(r => r.classList.remove('active'));
  rowEl.classList.add('active');
  if (state.siteSearchView) {
    // 全站搜索：点目录 = 保留搜索词，把结果收窄到该来源法典/分类（点「全部」回到全站）
    state.activePath = path;
    codexUiActions.applyFilter({ resetScroll: true, transition: 'filter' });
    codexUiActions.syncUrlState({ historyMode: 'push', transition: 'route', consumeLayer: true, parentScrollY });
    return;
  }
  codexUiActions.cancelSearchWork();
  state.activePath = path;
  state.query = '';
  state.searchDraft = '';
  state.searchFilters = [];
  state.searchFilterValues = [];
  state.searchIssues = [];
  state.searchPlan = null;
  state.relatedDirectories = [];
  state.relatedDirectoryCount = 0;
  $('#search').value = '';
  updateSearchClear();
  codexUiActions.applyFilter({ resetScroll: true, transition: 'filter' });
  codexUiActions.syncUrlState({ historyMode: 'push', transition: 'route', consumeLayer: true, parentScrollY });
}

/* 面包屑点击：按路径找到目录行，展开祖先并选中 */
export function selectPathByPath(path) {
  const key = path.join('\u0001');
  for (const row of document.querySelectorAll('.tree-row')) {
    if ((row.dataset.path || '') !== key) continue;
    if (row.dataset.locked === '1') {
      showNsfwLockedHint();
      return;
    }
    let item = row.closest('.tree-item');
    while (item) {
      setTreeBranchExpanded(item, true, { animate: false });
      item = item.parentElement ? item.parentElement.closest('.tree-item') : null;
    }
    selectPath(path, row);
    refreshTreeSpy();
    row.scrollIntoView({ block: 'nearest' });
    return;
  }
}


function activeUpdateFilter() {
  return codexUpdateFilters(state.codex).find(filter => filter.id === state.updateFilter) || null;
}

/* 往期下拉的实例要跨重绘存活：updateResultBar 每次搜索 / 筛选都会跑，
   每次重建等于关掉刚打开的菜单、抖掉焦点。updateSelectKey 记住上次喂进去的选项集，
   只有换书或批次真的变了才重新 setOptions。 */
let updateSelect = null;
let updateSelectKey = '';

/* 胶囊和往期下拉共用的落子动作。胶囊是开关（再点一次退出筛选），
   下拉是选择（取消由列表里的「不筛选」承担），所以 toggle 由调用方声明。 */
export function setUpdateFilter(id, { toggle = false } = {}) {
  const requested = String(id || '');
  const next = toggle && String(state.updateFilter || '') === requested ? '' : requested;
  if (next === String(state.updateFilter || '')) return;
  state.updateFilter = next;
  codexUiActions.applyFilter({ resetScroll: true, transition: 'filter' });
  codexUiActions.syncUrlState({ historyMode: 'replace' });
}

function updateFilterChip(filter) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `bar-btn update-filter-btn${filter.latest ? ' is-latest' : ''}`;
  btn.dataset.updateFilter = filter.id;
  const active = state.updateFilter === filter.id;
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  if (filter.latest) {
    const mark = document.createElement('span');
    mark.className = 'update-filter-mark';
    mark.textContent = 'NEW';
    btn.appendChild(mark);
  }
  const label = document.createElement('span');
  const batch = /^(.+)更新$/.exec(filter.label);
  label.textContent = batch ? batch[1] : filter.label;
  if (batch) label.append(Object.assign(document.createElement('span'), { className: 'result-wide-only', textContent: '更新' }));
  btn.append(label, Object.assign(document.createElement('span'), { textContent: '·' }));
  const count = document.createElement('strong');
  count.textContent = String(filter.count);
  btn.appendChild(count);
  btn.title = active ? `退出${filter.label}筛选` : `只看${filter.label}标记的词条`;
  btn.setAttribute('aria-label',
    `${filter.latest ? 'NEW ' : ''}${filter.label} · ${filter.count}${active ? '，当前已开启' : '，点击筛选'}`);
  return btn;
}

/* 批次只增不减：全部平铺时手机上三行起步，真正要点的 NEW 还被挤在最后。
   最新一期留成常驻胶囊，其余收进单选下拉，控件数就与更新期数脱钩了。
   ⚠ 这里只收窄「显示」，codexUpdateFilters 仍返回全部批次——resolveUpdateFilter 拿它校验
   URL 的 ?update=，截断了会让动态面板的老批次深链静默失效。 */
function pastUpdatesMenu(past) {
  const activeId = past.some(filter => filter.id === state.updateFilter) ? String(state.updateFilter) : '';
  const active = activeId ? past.find(filter => filter.id === activeId) : null;
  /* 「不筛选」只在选中往期时才给：没选中时它会顶掉触发按钮上「往期 · N 期」这句邀请。 */
  const options = [
    ...(active ? [{ value: '', label: '不筛选' }] : []),
    ...past.map(filter => ({
      value: filter.id,
      label: `${filter.label} · ${filter.count}`,
      description: relativeDay(filter.time),
    })),
  ];
  if (!updateSelect) {
    updateSelect = createSelectMenu({
      className: 'update-filter-select is-pill',
      onChange: value => setUpdateFilter(value),
    });
    updateSelectKey = '';
  }
  const key = `${state.codex?.id || ''}|${activeId}|${past.map(filter => `${filter.id}:${filter.count}`).join(',')}`;
  if (key !== updateSelectKey) {
    updateSelectKey = key;
    updateSelect.setOptions(options);
  }
  updateSelect.setLabel(`往期 · ${past.length} 期`);
  updateSelect.setValue(activeId);
  updateSelect.setTriggerLabel(active
    ? `往期更新：${active.label} · ${active.count} 条，当前已开启，可更换或取消`
    : `往期更新，共 ${past.length} 期，点击选择`);
  updateSelect.element.classList.toggle('is-active', Boolean(active));
  return updateSelect;
}

function destroyUpdateSelect() {
  if (!updateSelect) return;
  updateSelect.destroy();
  updateSelect.element.remove();
  updateSelect = null;
  updateSelectKey = '';
}

function updateFilterControls() {
  const root = $('#updateFilterControls');
  if (!root) return;
  const focusedFilterId = root.contains(document.activeElement)
    ? String(document.activeElement?.dataset?.updateFilter || '')
    : '';
  const latestOnly = inSingleSection() && !hasActiveSearch();
  const filters = (!state.favoritesView && !state.siteSearchView)
    ? codexUpdateFilters(state.codex).filter(filter => !latestOnly || filter.latest)
    : [];
  root.hidden = filters.length === 0;
  /* 常驻胶囊＝带 latest 的那期；万一它因为 count 为 0 被滤掉，退到按日期排第一的那期，
     保证任何有批次的书都至少有一枚一键入口。 */
  const primary = filters.find(filter => filter.latest) || filters[0] || null;
  const past = filters.filter(filter => filter !== primary);
  const menu = past.length ? pastUpdatesMenu(past) : null;
  if (!menu) destroyUpdateSelect();
  /* 下拉节点原地留着：整体 replaceChildren 会把它摘下来再挂回去，
     刚选完那一次重绘就会把焦点从触发按钮上抖掉。 */
  for (const node of [...root.children]) {
    if (menu && node === menu.element) continue;
    node.remove();
  }
  if (primary) root.prepend(updateFilterChip(primary));
  if (menu && menu.element.parentNode !== root) root.appendChild(menu.element);
  if (focusedFilterId) {
    const replacement = [...root.querySelectorAll('[data-update-filter]')]
      .find(button => button.dataset.updateFilter === focusedFilterId);
    replacement?.focus({ preventScroll: true });
  }
}

/* 全站搜索专用页头：书籍横幅回答「这本书是谁的」，搜索结果没有这个问题。藏掉横幅，把结果栏做成卡片当页头，
   结果数打头；来源轨只留书名，因为整本容量和当前结果数是两回事。样式挂在 body.site-search-head 上。 */
let siteSearchHeadLaidOut = false;

function syncSiteSearchHead(on = Boolean(state.siteSearchView)) {
  if (!document.body?.classList) return;
  document.body.classList.toggle('site-search-head', on);
  if (on === siteSearchHeadLaidOut) return;
  const bar = document.querySelector('.result-bar');
  const barHead = bar?.querySelector('.result-bar-head');
  const actions = bar?.querySelector('.result-bar-actions');
  const rail = $('#chipRail');
  const info = $('#resultInfo');
  const filters = $('#searchFilterSummary');
  const blocking = $('#blockingResultBtn');
  if (!barHead || !rail || !info || !filters || !blocking) return;
  if (on) {
    // 轨道前面贴着手机吸顶判定的零高度哨兵（ui.js），两者不能分开，所以挪结果栏，不挪轨道
    const sentinel = rail.previousElementSibling;
    (sentinel?.getAttribute('aria-hidden') === 'true' ? sentinel : rail).before(bar);
    // 键盘顺序跟视觉走：结果数与范围 → 搜索条件 → 受限提示 → 屏蔽管理 → 清除全部
    info.after(filters, blocking);
  } else {
    rail.after(bar);
    barHead.after(filters);
    if (actions) actions.prepend(blocking);
    else barHead.after(blocking, filters);
  }
  siteSearchHeadLaidOut = on;
}

/* 结果栏上一次显示的条数：只在两次之间数字变了时滚动，首屏不滚 */
let shownResultCount = null;
/* 面包屑：上一次显示的路径（新进的层级从左滑进来），手机上点开「…」的那条路径 */
let shownCrumbPath = null;
let expandedCrumbPath = '';
const CRUMB_FOLD_MEDIA = '(max-width:600px)';

export function updateResultBar() {
  syncSiteSearchHead();
  const searchHead = Boolean(state.siteSearchView);
  // 整本还没到齐：总数是按整本算好的，照常显示；目录和更新批次里到底有几条要等到齐，不拿眼下几条充数
  const head = !state.favoritesView && !state.siteSearchView && !artistPickedView() ? state.codex?._head : null;
  const rootTotal = head && !hasActiveSearch() && !activeUpdateFilter() && !state.activePath.length;
  const n = rootTotal ? visibleEntryCount() : state.list.length;
  const number = head && !rootTotal ? '<b data-pending>…</b>' : `<b>${n}</b>`;
  const box = $('#resultInfo');
  const favoritesBackupButton = $('#favoritesViewBackupBtn');
  if (favoritesBackupButton) favoritesBackupButton.hidden = !state.favoritesView;
  updateFilterControls();
  renderArtistPickControls();
  box.innerHTML = '';
  const searching = hasActiveSearch();

  const crumbs = document.createElement('span');
  crumbs.className = 'crumbs';
  const addChip = (label, path, isCurrent) => {
    const chip = document.createElement(isCurrent ? 'span' : 'button');
    chip.className = 'crumb' + (isCurrent ? ' current' : '');
    chip.textContent = label;
    if (!isCurrent) {
      chip.type = 'button';
      chip.title = label;   // 长名字在样式里截成「…」，悬停看全名
      chip.onclick = () => selectPathByPath(path);
    }
    crumbs.appendChild(chip);
    return chip;
  };
  const addSep = () => {
    const s = document.createElement('span');
    s.className = 'crumb-sep';
    s.textContent = '›';
    crumbs.appendChild(s);
    return s;
  };
  if (searching && !state.siteSearchView) {
    addChip('全部', [], false);
    shownCrumbPath = null;
  } else {
    addChip(searchHead ? '全站' : '全部', [], state.activePath.length === 0);
    const path = state.activePath;
    const pathKey = JSON.stringify(path);
    /* 手机上三层起把中间几层收成「…」，点开后这条路径保持展开；电脑上宽度够，长名字靠截断 */
    const fold = path.length >= 3 && expandedCrumbPath !== pathKey && Boolean(window.matchMedia?.(CRUMB_FOLD_MEDIA).matches);
    const previous = shownCrumbPath;
    let entering = 0;
    path.forEach((seg, i) => {
      if (fold && i > 0 && i < path.length - 1) {
        if (i === 1) {
          addSep();
          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'crumb crumb-more';
          more.textContent = '…';
          more.title = path.slice(1, -1).join(' › ');
          more.setAttribute('aria-label', `展开中间 ${path.length - 2} 层：${more.title}`);
          more.onclick = () => {
            expandedCrumbPath = pathKey;
            updateResultBar();
            // 「…」被展开的层级替换掉了，焦点交给展开出来的第一层（前面是「全部」和第一层）
            document.querySelectorAll('#resultInfo .crumbs button.crumb')[2]?.focus({ preventScroll: true });
          };
          crumbs.appendChild(more);
        }
        return;
      }
      const sep = addSep();
      const chip = addChip(seg, path.slice(0, i + 1), i === path.length - 1);
      // 比上一次多出来、或换了的层级从左边滑进来；第一次显示和往上退时不动
      if (previous && previous[i] !== seg) {
        for (const node of [sep, chip]) {
          node.classList.add('crumb-enter');
          node.style.setProperty('--crumb-i', String(entering));
        }
        entering++;
      }
    });
    shownCrumbPath = [...path];
  }
  // 分类轨上的「全部」已经是选中态，根目录不再写一遍；进目录和搜索才需要面包屑退回
  const showCrumbs = searchHead || searching || state.activePath.length > 0 || Boolean(state.favoritesView);

  // 数字永远锚定在行首（去前缀），切换目录或筛选时原地滚动，不被面包屑推着跳
  const count = document.createElement('span');
  count.className = searchHead ? 'search-head-count' : 'result-count';
  if (searching) {
    const scope = state.favoritesView ? '收藏内' : '本书';
    const relatedLabel = state.relatedDirectoryCount ? ` · ${state.relatedDirectoryCount} 个相关目录` : '';
    // 关键词和筛选都由条件胶囊呈现，这里不再写一遍
    count.innerHTML = searchHead
      ? (!n && state.codex?._siteSearchPendingSources ? '搜索中…' : `<b>${n}</b> 条图片结果${relatedLabel}`)
      : (head && !n ? '搜索中…' : `<b>${n}</b> <span class="result-count-unit">条图片结果</span><span class="result-count-meta"> · ${scope}搜索${relatedLabel}</span>`);
  } else if (state.favoritesView) {
    count.innerHTML = `<b>${n}</b> <span class="result-count-unit">条</span><span class="result-count-meta"> · 收藏</span>`;
  } else if (activeUpdateFilter()) {
    const filter = activeUpdateFilter();
    const imaged = state.list.filter(hasEntryImage).length;
    count.innerHTML = head
      ? `${number} <span class="result-count-unit">条</span><span class="result-count-meta"> · ${esc(filter.label)}</span>`
      : `<b>${n}</b> <span class="result-count-unit">条</span><span class="result-count-meta"> · ${esc(filter.label)} · ${imaged} 已配图</span>`;
  } else if (state.activePath.length) {
    count.innerHTML = `${number} <span class="result-count-unit">条</span>`;
  } else {
    count.classList.add('result-root-count');
    count.innerHTML = state.codex?.id === 'community'
      ? `共 <b>${n}</b> <span class="result-count-unit">${state.communityZone === 'nsfw' ? '组 NSFW 作品' : '组共创作品'}</span>`
      : `<b>${n}</b> <span class="result-count-unit">条</span>`;
    setRollingNumber(count.querySelector('b'), n, shownResultCount);
    shownResultCount = n;
    box.appendChild(count);
  }
  if (!count.parentNode) {
    const value = count.querySelector('b:not([data-pending])');
    if (value) setRollingNumber(value, n, shownResultCount);
    shownResultCount = value ? n : null;
    box.appendChild(count);
  }
  if (showCrumbs) {
    if (!searchHead) {
      const sep = document.createElement('span');
      sep.className = 'result-bar-sep';
      sep.setAttribute('aria-hidden', 'true');
      box.appendChild(sep);
    }
    box.appendChild(crumbs);
  }

  // 社区绘集的 NSFW 作品在单独的「NSFW 区」，分区开关上已经带锁，这里不再计入。
  const hiddenCount = (!state.siteSearchView && !state.favoritesView && state.codex?.id !== 'community') ? accessHiddenCount() : 0;
  if (hiddenCount > 0) {
    const hiddenHint = document.createElement('button');
    hiddenHint.type = 'button';
    hiddenHint.className = 'access-hidden-hint';
    // 外层再包一层：提示本身是 inline-flex，直接放会把「另有 」后面的空格吃掉
    hiddenHint.innerHTML = `<span><span class="result-wide-only">另有 </span>${hiddenCount} 条受限<span class="result-wide-only">内容</span></span>`;
    hiddenHint.title = '查看解锁说明';
    hiddenHint.onclick = showAccessLockedHint;
    box.appendChild(hiddenHint);
  }
  renderHeadStatus();
  // 受限提示排在搜索条件后面，不在 #resultInfo 里，上面清空 box 时清不到它
  document.querySelector('.search-head-locked')?.remove();
  const lockedBooks = state.siteSearchView ? lockedCodexCount() : 0;
  if (lockedBooks > 0) {
    const lockedHint = document.createElement('button');
    lockedHint.type = 'button';
    lockedHint.className = 'access-hidden-hint search-head-locked';
    lockedHint.textContent = `${lockedBooks} 本受限法典未纳入搜索`;
    lockedHint.title = '查看解锁说明';
    lockedHint.onclick = showNsfwLockedHint;
    $('#searchFilterSummary')?.after(lockedHint);
  }

  updateEmptyState(state.list.length);
  updateRailActive();
}

/* 整本还没到齐：屏幕底部和列表末尾都说明还在加载，失败时给重试。
   两处都不占列表上方的位置，到齐后撤掉时卡片不会跟着动。 */
function renderHeadStatus() {
  const head = !state.favoritesView && !state.siteSearchView && !artistPickedView() ? state.codex?._head : null;
  const failed = head?.status === 'failed';
  const partial = head && hasActiveSearch() && state.list.length;
  const key = head ? `${head.status}:${Boolean(partial)}` : '';
  for (const node of [$('#bookRest'), $('#listTail')]) {
    if (!node || node.dataset.state === key) continue;
    node.dataset.state = key;
    node.hidden = !head;
    node.replaceChildren();
    if (!head) continue;
    node.classList.toggle('is-failed', failed);
    const text = document.createElement('span');
    text.className = 'book-pending-copy';
    text.textContent = (partial && node.id === 'bookRest' ? '已显示部分结果，' : '') + (failed ? '其余词条加载失败' : '正在加载其余词条…');
    if (!failed) node.append(createLoader());
    node.append(text);
    if (!failed) continue;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'bar-btn';
    retry.textContent = '重新加载';
    retry.onclick = retryHead;
    node.append(retry);
  }
}

export function updateEmptyState(n) {
  const empty = $('#empty');
  if (!empty) return;
  if (hasActiveSearch()) {
    empty.hidden = true;
    return;
  }
  // 整本还没到齐时没有结果不等于真的没有，列表末尾已经写着在加载
  empty.hidden = n > 0 || Boolean(state.codex?._head && !state.favoritesView && !state.siteSearchView);
  if (empty.hidden) return;

  if (state.codex?.id === 'community' && !state.favoritesView && !state.siteSearchView) {
    if (state.codex.communityStamp === 'unavailable' || !state.codex.entries?.length) {
      empty.hidden = true;
      return;
    }
  }

  const q = state.query.trim();
  const updateFilter = activeUpdateFilter();
  const hasFilter = Boolean(updateFilter || state.onlyFav || state.activePath.length || q);
  let title = '这里还没有词条';
  let desc = '换个分类或稍后再来看看。';
  const actions = [];

  if (q) {
    title = state.searchPlan?.isSyntax ? '没有符合条件的筛选结果' : '没有找到匹配词条';
    desc = state.siteSearchView
      ? '试试换个关键词，或切到“本书”只在当前法典里找。'
      : (state.searchPlan?.isSyntax
        ? '删掉一两个筛选条件，或加一个普通关键词继续缩小范围。'
        : '试试换个关键词，或清空搜索回到当前法典。');
    actions.push({ label: '清空搜索', action: 'clear-search' });
    if (state.siteSearchView && lockedCodexCount() > 0) {
      desc += ' 部分受限法典尚未解锁，因此没有纳入本次搜索。';
      actions.push({ label: '查看未解锁范围', action: 'access-hint' });
    }
  } else if (state.favoritesView && !state.activePath.length) {
    title = '收藏夹还是空的';
    desc = '逛任意法典时点卡片右上角的星标，收藏就会集中到这里。';
  } else if (updateFilter) {
    title = state.activePath.length ? `这个分类没有${updateFilter.label}` : `${updateFilter.label}暂无可显示词条`;
    desc = state.activePath.length
      ? `可以查看全书的${updateFilter.label}，或从上方分类继续筛选。`
      : `退出${updateFilter.label}筛选后，可以继续浏览全部词条。`;
    actions.push(state.activePath.length
      ? { label: '查看全书更新', action: 'show-all-updates' }
      : { label: '退出更新筛选', action: 'exit-update-filter' });
  } else if (state.onlyFav) {
    title = '收藏夹还是空的';
    desc = '先在卡片右上角点星标收藏。';
    actions.push({ label: '查看全部词条', action: 'show-all' });
  } else if (state.activePath.length) {
    title = '这个分类还没有词条';
    desc = '可以返回全部，或从上方横向分类继续逛。';
    actions.push({ label: '返回全部', action: 'show-all' });
  } else if (state.codex?.id === 'community' && !state.favoritesView && !state.siteSearchView) {
    const allLocked = accessHiddenCount() > 0 && !state.codex.entries.some(e => !isEntryAccessBlocked(e));
    if (allLocked) {
      title = '当前无可浏览的共创作品';
      desc = '现有共创作品属于分级受限内容，开启对应权限后即可浏览。';
      actions.push({ label: '查看解锁说明', action: 'access-hint' });
    } else {
      title = '当前筛选下还没有作品';
      desc = '试试切换其它排序或分类，或清除左侧筛选查看全部共创作品。';
      actions.push({ label: '查看全部作品', hubReset: true });
    }
  } else if (!hasFilter) {
    desc = '当前法典暂未提供可显示的词条数据。';
  }

  empty.innerHTML =
    `<div class="empty-mark" aria-hidden="true">—</div>` +
    `<h2>${esc(title)}</h2>` +
    `<p>${esc(desc)}</p>` +
    (actions.length ? `<div class="empty-actions">${actions.map(a => a.hubReset
      ? `<button type="button" data-hub-reset>${esc(a.label)}</button>`
      : `<button type="button" data-empty-action="${esc(a.action)}">${esc(a.label)}</button>`).join('')}</div>` : '');

  empty.querySelectorAll('[data-empty-action]').forEach(btn => {
    btn.onclick = () => handleEmptyAction(btn.dataset.emptyAction);
  });
}

export function handleEmptyAction(action) {
  if (action === 'access-hint') {
    showNsfwLockedHint();
    return;
  }
  if (action === 'clear-search') {
    state.query = '';
    state.searchDraft = '';
    state.searchFilters = [];
    state.searchFilterValues = [];
    state.searchIssues = [];
    state.searchPlan = null;
    state.relatedDirectories = [];
    const search = $('#search');
    if (search) search.value = '';
    updateSearchClear();
    renderTree();
  } else if (action === 'show-all-updates') {
    state.activePath = [];
    renderTree();
  } else if (action === 'exit-update-filter') {
    state.updateFilter = '';
  } else if (action === 'show-all') {
    state.query = '';
    state.searchDraft = '';
    state.searchFilters = [];
    state.searchFilterValues = [];
    state.searchIssues = [];
    state.searchPlan = null;
    state.relatedDirectories = [];
    state.activePath = [];
    state.onlyFav = false;
    const search = $('#search');
    if (search) search.value = '';
    const onlyFav = $('#onlyFav');
    if (onlyFav) onlyFav.checked = false;
    updateSearchClear();
    renderTree();
  }
  void codexUiActions.applySearch({ resetScroll: true, transition: 'filter' });
}

export function randomExplore() {
  if (!state.codex) return;
  if (!state.list.length) {
    toast(state.codex._head && state.codex._head.status !== 'failed' ? '正在加载其余词条…' : '当前结果为空，换个筛选再试试', '!');
    return;
  }
  const candidates = state.list.filter(hasEntryImage);
  if (!candidates.length) {
    toast('当前筛选下没有可随机探索的配图词条', '!');
    return;
  }
  const recent = new Set(state.recentRandomIds);
  let pool = candidates.filter(e => !recent.has(randomKey(e)));
  if (!pool.length) {
    pool = candidates;
    state.recentRandomIds = [];
  }
  const entry = pool[Math.floor(Math.random() * pool.length)];
  rememberRandomEntry(entry);
  openRandomEntry(entry);
}

export function randomKey(entry) {
  const artist = styleActive() && !state.favoritesView && !state.siteSearchView ? artistOf(entry) : null;
  return `${state.codex?.id || ''}:${artist?.canonicalEntryId || entry.id}`;
}

export function rememberRandomEntry(entry) {
  const key = randomKey(entry);
  state.recentRandomIds = [key, ...state.recentRandomIds.filter(id => id !== key)].slice(0, RANDOM_RECENT_LIMIT);
}

export function openRandomEntry(entry) {
  const index = state.list.findIndex(e => e.id === entry.id);
  const placement = index >= 0 ? state.placements[index] : null;
  if (placement) {
    const top = Math.max(0, placement.top + $('#masonry').getBoundingClientRect().top + window.scrollY - 120);
    window.scrollTo({ top, left: 0, behavior: 'auto' });
    codexUiActions.updateVirtualCards(true);
  }
  requestAnimationFrame(() => {
    const node = index >= 0 ? state.nodes.get(index) : null;
    const img = node?.querySelector('.card-img');
    codexUiActions.openLightbox(entry, 0, img || null);
    toast(`随机到了：${entry.title}`, '');
  });
}

/* ---------------- 法典横幅 / 分类轨道 ---------------- */
const bannerImagedPct = c => (c.entryCount ? Math.round((c.imagedCount / c.entryCount) * 100) : 0);

/* 横幅主体：封面；字栏自上而下是卷号眉标、书名、作者（单独一行）、版本 · 原图签 · 作者主页；
   配图进度沉到卡片底边一条细线、条数在右下角（样式见 styles.css「法典横幅」）。这些都只读 codexes.json 也有的字段，
   所以换书接力时可以先用 meta 画好（pending：封面不播二段浮现、进度行留给计步与落地揭开）。
   收藏墙和全站搜索不用横幅，各有自己的页头。 */
function originalPillTitle(c) {
  if (c.hasOriginal) return '本法典保留原图：放大后可拖入 NovelAI 读取生成参数';
  const sections = originalSectionsOf(c);
  if (sections.length) return `除「${sections.join('」「')}」外为压缩缩略图，拖入 NovelAI 读不出参数`;
  return '本法典为压缩缩略图，拖入 NovelAI 读不出参数';
}

/* 所长生日那天（birthday.js）：作者后面挂一枚「生日快乐」，宽横幅右上角挂一串彩旗。
   进这本书时从生日签往右上方「噗噗」放两下礼花（开场还在播就等它落幕），之后点生日签再放一次。 */
function celebrateBanner(banner) {
  const pill = banner.querySelector('.banner-bday');
  if (!pill || !banner.isConnected) return;
  const layer = innerConfettiLayer(banner);
  const b = banner.getBoundingClientRect();
  const p = pill.getBoundingClientRect();
  const x = p.right - b.left - 4;
  const y = p.top - b.top + p.height / 2;
  // 横幅矮：角度压平、往右边空着的那片喷，别大半从顶边飞出去被裁掉
  burstConfetti(layer, x, y, { angle: -28, spread: 30, count: 12, reach: b.height * 1.15, fall: b.height * 0.5 });
  window.setTimeout(() => burstConfetti(layer, x, y, { angle: -16, spread: 30, count: 12, reach: b.height * 1.65, fall: b.height * 0.45 }), 170);
}

/* 生日贺卡封面上的「几本法典 · 多少条词条」：所长名下的书（birthday.js 按 author 认） */
function birthdayBookStats() {
  const books = (state.codexes || []).filter(isBirthdayCodex);
  return { books: books.length, entries: books.reduce((sum, c) => sum + (Number(c.entryCount) || 0), 0) };
}

/* 「送上祝福」的总数挂在横幅生日签和选择器那颗按钮的尾巴上；总数还没读回来或后端没开时不挂 */
function wishCountHTML() {
  const total = wishTotal();
  return total === null ? '' : `<span class="wish-n">${formatWishes(total)}</span>`;
}

/* 第一次画出生日入口时才读总数、挂监听（模块加载时不碰 document，测试里也能裸导入）。
   之后每 30 秒的刷新只在横幅生日签或选择器里那颗按钮露在视口里时才读。 */
let watchingWishes = false;
const wishEntryOnScreen = () => [...document.querySelectorAll('.banner-bday, .bd-wish')].some(el => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
});
function watchWishes() {
  if (watchingWishes) return;
  watchingWishes = true;
  document.addEventListener('birthday:wishes', updateWishCounts);
  watchWishVisibility(wishEntryOnScreen);
  void loadBirthdayWall();
}

function updateWishCounts(ev) {
  const total = ev.detail?.total;
  document.querySelectorAll('.banner-bday, .bd-wish').forEach(button => {
    const count = button.querySelector('.wish-n');
    if (total === null || total === undefined) { count?.remove(); return; }
    if (!count) {
      button.insertAdjacentHTML('beforeend', wishCountHTML());
      return;
    }
    const text = formatWishes(total);
    if (count.textContent === text) return;
    count.textContent = text;
    if (canCelebrate()) count.animate([{ scale: 1.25 }, { scale: 1 }], { duration: 220, easing: 'cubic-bezier(.3,1.4,.5,1)' });
  });
}

const bannerCombo = createWishCombo();
function wishFromBanner(banner) {
  const pill = banner.querySelector('.banner-bday');
  if (!pill || !banner.isConnected) return;
  const counted = sendWish();
  const layer = innerConfettiLayer(banner);
  const b = banner.getBoundingClientRect();
  const p = pill.getBoundingClientRect();
  bannerCombo({
    target: pill, layer, x: p.right - b.left + 8, y: p.top - b.top + p.height / 2, side: true, counted, full: wishPageFull(),
    burst: () => burstConfetti(layer, p.right - b.left - 4, p.top - b.top + p.height / 2,
      { angle: -26, spread: 44, count: 7, reach: b.height * 0.9, fall: b.height * 0.45 }),
    big: () => celebrateBanner(banner),
  });
}

function scheduleBannerCelebration(banner, id) {
  const fire = () => window.setTimeout(() => { if (banner.dataset.identity === id) celebrateBanner(banner); }, 480);
  if (document.documentElement.classList.contains('intro-arm')) document.addEventListener('intro:settle', fire, { once: true });
  else fire();
}

function fillBanner(banner, c, { pending = false } = {}) {
  const cover = codexBannerCoverEntry(c);
  const birthday = isBirthdayCodex(c);
  const previousIdentity = banner.dataset.identity;
  const exampleLabel = codexExampleLabel(c);
  const originalPill = document.body.classList.contains('local-edition') ? '' : exampleLabel ?
    `<span class="data-pill model-example">${esc(exampleLabel)}</span>` :
    `<span class="data-pill ${c.hasOriginal ? 'has-orig' : 'no-orig'}" title="${esc(originalPillTitle(c))}">${c.hasOriginal ? '含原图' : '无原图'}</span>`;
  const home = authorHomepage(c);
  // 卷号与分类色同选择器四卷：cat-* 类取 styles.css 里那套由强调色转色相的分类辅助色
  const typeIndex = Math.max(0, CODEX_TYPES.findIndex(t => t.id === codexType(c)));
  banner.classList.remove(...CODEX_TYPES.map(t => `cat-${t.id}`));
  banner.classList.add(`cat-${CODEX_TYPES[typeIndex].id}`);
  const head = `<div class="banner-eyebrow"><b>${volumeLabel(typeIndex)}</b><span>${esc(CODEX_TYPES[typeIndex].name)}</span></div>` +
    `<div class="banner-title">${esc(c.title)}</div>` +
    (c.author ? `<div class="banner-author" title="${esc(c.author)}">${esc(c.author)}` +
      `${birthday ? `<button type="button" class="banner-bday" title="送上祝福">生日快乐${wishCountHTML()}</button>` +
        '<button type="button" class="banner-wall">生日贺卡</button>' : ''}</div>` : '') +
    `<div class="banner-meta">${c.version ? `<span class="banner-version"><small>版本</small>${esc(c.version)}</span>` : ''}` +
    `${originalPill}${home ? renderAuthorHomepage(home) : ''}</div>`;
  banner.innerHTML =
    `<div class="banner-cover${pending ? ' no-enter' : ''}">${cover ? `<img alt=""${codexCoverStyle(c)}>` : ''}</div>` +
    `<div class="banner-info">${head}</div>` +
    (birthday ? buntingSVG() : '') +
    // 进度行直接挂在横幅下（不进 .banner-info）：字栏入场动画带位移，会临时成为绝对定位的参照，沉底的进度线会跟着跳
    `<div class="banner-progress${pending ? ' is-pending' : ''}"><div class="bp-track"><div class="bp-fill" style="width:${bannerImagedPct(c)}%"></div></div>` +
    `<span class="bp-text">${pending ? '' : `${c.imagedCount} / ${c.entryCount} 已配图`}</span></div>`;
  banner.dataset.identity = c.id;
  if (birthday) {
    watchWishes();
    banner.querySelector('.banner-bday').onclick = () => wishFromBanner(banner);
    banner.querySelector('.banner-wall').onclick = ev => { void openBirthdayWall(ev.currentTarget, birthdayBookStats()); };
    if (previousIdentity !== c.id) scheduleBannerCelebration(banner, c.id);
  }
  /* 先绑事件再赋 src，避免缓存命中或小图缺失时漏掉渐显和回退。 */
  const coverImg = banner.querySelector('.banner-cover img');
  if (coverImg) {
    const small = bannerCardUrl(cover, c, coverFraming(c)?.scale);
    const thumb = thumbUrl(cover, c);
    const reveal = () => coverImg.classList.add('is-loaded');
    coverImg.onload = reveal;
    coverImg.onerror = small ? () => {
      coverImg.onerror = reveal;
      if (coverImg.isConnected) coverImg.src = thumb;
    } : reveal;
    coverImg.src = small || thumb;
    if (coverImg.complete && coverImg.naturalWidth) reveal();
  }
}

/* 换书接力：数据还没到就先把横幅换成新书（app/codex-switch.js 回顶那一刻调）。
   awaitingCover：封面替身还在飞，横幅自己的封面先藏着，落定时再露出来。 */
export function renderBannerIdentity(c, { awaitingCover = false } = {}) {
  const banner = $('#codexBanner');
  if (!banner) return;
  closeBannerAbout();
  document.querySelectorAll('.banner-pop').forEach(pop => pop.remove());
  syncSiteSearchHead(false);   // 从搜索切书：回顶这一刻就把书籍横幅换回来，撤销时 renderCodexHeader 再同步
  fillBanner(banner, c, { pending: true });
  if (awaitingCover) banner.querySelector('.banner-cover')?.classList.add('awaiting-cover');
}

export function renderCodexHeader({ keepIdentity = false } = {}) {
  const c = state.codex;
  const banner = $('#codexBanner');
  if (!banner) return;
  closeBannerAbout();
  document.querySelectorAll('.banner-pop').forEach(pop => pop.remove());
  syncSiteSearchHead();
  if (state.siteSearchView) {
    banner.replaceChildren();
    banner.dataset.identity = '';
  } else if (keepIdentity && banner.dataset.identity === c.id) {
    /* 接力时已用 meta 画好：重建会让封面 / 文字的二段浮现在落地时再播一遍。
       只补数据才有的「关于」气泡；进度条按数据校准宽度，揭开与计数由编排器落地时做。 */
    banner.querySelector('.banner-about-btn')?.remove();
    const fill = banner.querySelector('.bp-fill');
    if (fill) fill.style.width = `${bannerImagedPct(c)}%`;
  } else {
    fillBanner(banner, c);
  }
  if (!state.siteSearchView) renderBannerAbout(c, banner);
  renderCategoryRail();
  /* 结果栏只在换书时一次性淡入（renderCodexHeader 只在 loadCodex/换书渲染时调）；搜索/筛选/就地刷新的高频更新保持瞬时 */
  const resultBar = document.querySelector('.result-bar');
  if (resultBar) {
    clearTimeout(resultEnterTimer);
    resultBar.classList.remove('result-entering');
    void resultBar.offsetWidth;
    resultBar.classList.add('result-entering');
    resultEnterTimer = window.setTimeout(() => resultBar.classList.remove('result-entering'), 420);
  }
}

/* 顶部横向分类轨道（chip rail）。animate=false 用于就地刷新（如收藏视图内取消收藏后重算计数），
   避免 chipIn 入场错峰在每次删收藏时重放。 */
export function renderCategoryRail({ animate = true, reveal = true } = {}) {
  if (state.favoritesView) return;
  const rail = $('#chipRail');
  if (!rail) return;
  rail.innerHTML = '';
  const mkChip = (label, path, count, hue, { locked = false } = {}) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'rail-chip' + (locked ? ' locked' : '');
    chip.dataset.path = path.join('\u0001');
    chip.setAttribute('aria-disabled', locked ? 'true' : 'false');
    if (locked) chip.title = NSFW_LOCKED_MESSAGE;
    chip.innerHTML = `<span class="rc-dot" style="background:${hue}"></span>${esc(label)}${state.siteSearchView ? '' : `<span class="rc-n">${count}</span>`}`;
    chip.onclick = () => locked ? showNsfwLockedHint() : selectPathByPath(path);
    chip.style.setProperty('--chip-i', String(Math.min(rail.childElementCount, 12)));   // 错峰序号=插入位置，封顶防长尾
    if (!animate) chip.style.animation = 'none';
    rail.appendChild(chip);
  };
  mkChip('全部', [], visibleEntryCount(), 'var(--accent)');
  for (const nd of visibleTree()) {
    if (!state.allowR18g && isR18gName(nd.name)) continue;  // 隐藏 R18G/重口 胶囊
    let h = 0;
    for (const ch of nd.name) h = (h * 31 + ch.codePointAt(0)) % 360;
    mkChip(nd.name, [nd.name], nd.count, `hsl(${h},58%,52%)`, { locked: Boolean(nd.locked && !state.allowNsfw) });
  }
  updateRailActive({ reveal });
}

export function updateRailActive({ reveal = true } = {}) {
  const rail = $('#chipRail');
  if (!rail) return;
  const head = (hasActiveSearch() && !state.siteSearchView) ? null : (state.activePath[0] || '');
  let activeChip = null;
  rail.querySelectorAll('.rail-chip').forEach(ch => {
    const active = head !== null && (ch.dataset.path || '') === head;
    ch.classList.toggle('active', active);
    if (active) activeChip = ch;
  });
  if (!activeChip || !reveal) return;
  const delta = railRevealDelta(rail.getBoundingClientRect(), activeChip.getBoundingClientRect());
  if (Math.abs(delta) < 0.5) return;
  const maxLeft = Math.max(0, rail.scrollWidth - rail.clientWidth);
  const left = Math.min(maxLeft, Math.max(0, rail.scrollLeft + delta));
  if (Math.abs(left - rail.scrollLeft) < 0.5) return;
  rail.scrollTo({
    left,
    top: rail.scrollTop,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

export function railRevealDelta(railRect, chipRect) {
  if (chipRect.left < railRect.left) return chipRect.left - railRect.left;
  if (chipRect.right > railRect.right) return chipRect.right - railRect.right;
  return 0;
}

/* 法典「关于」气泡：来源 / 贡献者 / 相关链接 */
const EXT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>';
let bannerAboutOpen = false;

function safeExternalLinks(links) {
  return links.flatMap(link => {
    if (!link || typeof link !== 'object') return [];
    const url = safeHttpUrl(link.url);
    return url ? [{ ...link, url }] : [];
  });
}

/* 作者主页：贡献者里与 author 同名且带 url 的那位才上横幅；合集书 author 是多人拼接，天然不命中，只在气泡里可点 */
const BILIBILI_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 3.5 10 6.2M16.5 3.5 14 6.2"/><rect x="3" y="6.2" width="18" height="13.6" rx="3.2"/><path d="M9 11.2v3M15 11.2v3"/></svg>';
const ARROW_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 16 8M9.5 8H16v6.5"/></svg>';

function homepagePlatform(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'b23.tv' || host === 'bilibili.com' || host.endsWith('.bilibili.com')) return 'bilibili';
  } catch {}
  return '';
}

function contributorHomepage(p) {
  if (!p || typeof p !== 'object' || !p.name) return null;
  const url = safeHttpUrl(p.url);
  return url ? { name: p.name, url, platform: homepagePlatform(url) } : null;
}

function authorHomepage(c) {
  const author = String(c.author || '').trim();
  if (!author) return null;
  const people = Array.isArray(c.contributors) ? c.contributors : [];
  for (const p of people) {
    if (p && typeof p === 'object' && String(p.name || '').trim() === author) return contributorHomepage(p);
  }
  return null;
}

function renderAuthorHomepage(home) {
  const bili = home.platform === 'bilibili';
  const title = `在新标签页打开 ${home.name} 的${bili ? ' B 站' : ''}主页`;
  return `<a class="banner-home${bili ? ' is-bilibili' : ''}" href="${esc(home.url)}" target="_blank" rel="noopener" title="${esc(title)}" aria-label="${esc(title)}">` +
    `${bili ? BILIBILI_ICON : EXT_ICON}<span>${bili ? '前往作者B站主页' : '前往作者主页'}</span>${ARROW_ICON}</a>`;
}

function positionBannerPop(pop, banner) {
  const r = banner.getBoundingClientRect();
  const isMobile = window.matchMedia('(max-width: 600px)').matches;
  const gap = isMobile ? 8 : 12;
  const topOffset = isMobile ? 40 : 46;
  const width = Math.min(280, Math.max(0, r.width - gap * 2));
  const left = Math.min(window.innerWidth - gap - width, Math.max(gap, r.right - gap - width));
  pop.style.width = `${Math.round(width)}px`;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(Math.max(gap, r.top + topOffset))}px`;
}

function positionOpenBannerPop() {
  if (!bannerAboutOpen) return;
  const openBtn = document.querySelector('.banner-about-btn.open');
  const openPop = document.querySelector('.banner-pop:not([hidden])');
  const banner = openBtn?.closest('.codex-banner');
  if (openPop && banner) positionBannerPop(openPop, banner);
  else bannerAboutOpen = false;
}

function closeBannerAboutDirect() {
  bannerAboutOpen = false;
  const openBtn = document.querySelector('.banner-about-btn.open');
  const openPop = document.querySelector('.banner-pop:not([hidden])');
  if (openPop) openPop.hidden = true;
  if (openBtn) openBtn.classList.remove('open');
}

function openBannerAboutDirect() {
  const btn = document.querySelector('.banner-about-btn');
  const pop = document.querySelector('.banner-pop');
  const banner = btn?.closest('.codex-banner');
  if (!btn || !pop || !banner) return;
  positionBannerPop(pop, banner);
  pop.hidden = false;
  btn.classList.add('open');
  bannerAboutOpen = true;
}

registerHistoryLayer('banner-about', {
  isOpen: () => Boolean(document.querySelector('.banner-pop:not([hidden])')),
  open: openBannerAboutDirect,
  close: closeBannerAboutDirect,
});

export function closeBannerAbout({ historyMode = 'none' } = {}) {
  if (historyMode === 'back' && closeHistoryLayer('banner-about')) return;
  closeBannerAboutDirect();
  if (historyMode !== 'none') forgetHistoryLayer('banner-about');
}

export function renderBannerAbout(c, banner) {
  const contributors = Array.isArray(c.contributors) ? c.contributors : [];
  const links = Array.isArray(c.links) ? c.links : [];
  if (!c.source && !contributors.length && !links.length && !c.dataStatus) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'banner-about-btn';
  btn.title = '关于本法典';
  btn.setAttribute('aria-label', '关于本法典');
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><path d="M12 11v4.5"/><path d="M12 8.25h.01"/></svg>';

  const pop = document.createElement('div');
  pop.className = 'banner-pop';
  pop.hidden = true;

  const typeMeta = CODEX_TYPES.find(t => t.id === codexType(c)) || CODEX_TYPES[0];
  const origSections = originalSectionsOf(c);
  const origTag = c.hasOriginal ? (c.exampleModel || '含原图') : (origSections.length ? '部分含原图' : '仅缩略图');
  const origShort = c.hasOriginal
    ? (c.exampleModel ? `例图由 ${c.exampleModel} 生成，支持原图查看` : '放大后可拖入 NovelAI 读取参数')
    : (origSections.length ? `仅「${origSections.join('」「')}」支持原图拖读` : '压缩缩略图，不含原图参数');
  const validLinks = safeExternalLinks(links);
  const homeLinks = contributors
    .map(p => contributorHomepage(p))
    .filter(Boolean)
    .map(h => ({ label: `${h.name}${h.platform === 'bilibili' ? ' · B 站主页' : ' · 主页'}`, url: h.url, bili: h.platform === 'bilibili' }));
  const quickLinks = [...homeLinks, ...validLinks].slice(0, 2);

  let html =
    `<div class="bp-head">` +
      `<span class="bp-tag is-type">${esc(typeMeta.name)}</span>` +
      `<span class="bp-tag">${esc(origTag)}</span>` +
      (c.version ? `<span class="bp-ver">${esc(c.version)}</span>` : '') +
    `</div>` +
    `<div class="bp-summary">` +
      `<div class="bp-authors">${esc(formatArchiveAuthors(c.author))}</div>` +
      `<div class="bp-note">${esc(origShort)}</div>` +
    `</div>`;
  if (c.dataNotice) {
    html += `<div class="bp-warn">${esc(c.dataNotice)}</div>`;
  }
  if (quickLinks.length) {
    html += `<div class="bp-links">${quickLinks.map(l =>
      `<a class="bp-link${l.bili ? ' is-bilibili' : ''}" href="${esc(l.url)}" target="_blank" rel="noopener"><span>${esc(l.label || l.url)}</span>${EXT_ICON}</a>`
    ).join('')}</div>`;
  }
  const archiveHint = contributors.length > 2 ? `查看完整档案 · ${contributors.length} 位贡献者` : '查看完整档案';
  html += `<button class="bp-archive ui-press" type="button"><span>${esc(archiveHint)}</span>${ARROW_ICON}</button>`;

  pop.innerHTML = html;
  pop.querySelector('.bp-archive')?.addEventListener('click', ev => {
    ev.stopPropagation();
    document.dispatchEvent(new CustomEvent('openCodexArchive', { detail: { trigger: ev.currentTarget } }));
  });

  btn.onclick = ev => {
    ev.stopPropagation();
    const show = pop.hidden;
    if (!show) {
      closeBannerAbout({ historyMode: 'back' });
      return;
    }
    closeBannerAboutDirect();
    positionBannerPop(pop, banner);
    pop.hidden = false;
    btn.classList.add('open');
    bannerAboutOpen = true;
    openHistoryLayer('banner-about');
  };

  banner.appendChild(btn);
  document.body.appendChild(pop);
}

window.addEventListener('resize', positionOpenBannerPop, { passive: true });
window.addEventListener('scroll', positionOpenBannerPop, { passive: true });

function normalizeArchiveDuty(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (/CC\s*BY/i.test(text)) return 'CC BY 4.0';
  if (/原作者/.test(text)) return text.includes('维护') ? '原作者 · 维护' : (text.includes('编撰') ? '原作者 · 编撰' : '原作者');
  if (/原图/.test(text) && /参数/.test(text)) return '原图 · 参数';
  if (/原图/.test(text) && /标签/.test(text)) return '标签 · 原图';
  if (/原图/.test(text)) return '原图提供';
  if (/词条整理/.test(text) && /配图/.test(text)) return '词条 · 配图';
  if (/素材收集/.test(text) && /配图/.test(text)) return '素材 · 配图';
  if (/标签/.test(text) && /配图/.test(text)) return '标签 · 配图';
  if (/标签整理/.test(text) && /例图/.test(text)) return '整理 · 例图';
  if (/提示词/.test(text) && /例图/.test(text)) return '提示词 · 例图';
  if (/配图数据提供/.test(text)) return '配图提供';
  if (/整理者/.test(text)) return '整理者';
  if (/图包整理/.test(text)) return '图包整理';
  if (/素材来源/.test(text)) return '素材来源';
  return text.replace(/\s*\/\s*/g, ' · ');
}

function formatArchiveAuthors(authorStr) {
  const names = String(authorStr || '').split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
  if (!names.length) return '社区整理';
  if (names.length <= 3) return names.join('、');
  return `${names.slice(0, 3).join('、')} 等 ${names.length} 位作者`;
}

function buildArchiveSourcesAndContribs(c) {
  const rawSources = String(c.source || '').split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
  const rawContribs = Array.isArray(c.contributors) ? c.contributors : [];

  // 从 source 串提取「无原图」归属（如 雨燕、wwuumm、u/Carlyone），补充到对应贡献者卡
  const noOrigNames = new Set();
  for (const s of rawSources) {
    if (!/无原图/.test(s)) continue;
    const owner = s.split(/\s*·\s*/)[0].trim().toLowerCase();
    if (owner) noOrigNames.add(owner);
  }

  const contribs = rawContribs.map(p => {
    const name = typeof p === 'string' ? p : String(p?.name || '').trim();
    const rawRole = typeof p === 'string' ? '' : String(p?.role || '').trim();
    const home = contributorHomepage(p);
    if (!name) return null;
    const parts = rawRole.split(/\s*·\s*/).map(s => s.trim()).filter(Boolean);
    let work = '';
    let duty = '';
    if (parts.length >= 2) {
      work = parts.slice(0, -1).join(' · ');
      duty = normalizeArchiveDuty(parts[parts.length - 1]);
    } else if (parts.length === 1) {
      duty = normalizeArchiveDuty(parts[0]);
    }
    const noOrig = noOrigNames.has(name.toLowerCase());
    return { name, work, duty, home, noOrig };
  }).filter(Boolean);

  // 若单人/少量贡献者卡都没写作品名，而 source 给出了清晰出处，挂给首项或单独展示
  const anyWork = contribs.some(x => x.work);
  let standaloneSources = [];
  if (!anyWork && rawSources.length) {
    if (contribs.length === 1 && rawSources.length === 1) {
      const cleaned = rawSources[0].replace(new RegExp(`^${contribs[0].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*·\\s*`), '').trim();
      if (cleaned && cleaned !== c.title) contribs[0].work = cleaned;
    } else if (rawSources.length > contribs.length || !contribs.length) {
      standaloneSources = rawSources;
    }
  }
  return { contribs, standaloneSources };
}

export function renderCodexArchive() {
  const c = state.codex;
  const body = $('#archiveBody');
  if (!c || !body) return;
  const pct = c.entryCount ? Math.round((c.imagedCount / c.entryCount) * 100) : 0;
  const typeMeta = CODEX_TYPES.find(t => t.id === codexType(c)) || CODEX_TYPES[0];
  const links = safeExternalLinks(Array.isArray(c.links) ? c.links : []);
  const cover = codexCoverUrl(c);
  const origSections = originalSectionsOf(c);
  const batches = updateFilterDefinitions(c);

  let origLabel = '仅缩略图';
  let origSub = '不含原图参数';
  let origSentence = '本册为压缩缩略图，无法拖入 NovelAI 读取参数。';
  if (c.hasOriginal) {
    origLabel = '含原图';
    origSub = c.exampleModel ? `例图 ${c.exampleModel}` : '可拖读生成参数';
    origSentence = c.exampleModel
      ? `例图由 ${c.exampleModel} 生成，支持查看并下载原图。`
      : '支持查看原图，放大后可拖入 NovelAI 读取生成参数。';
  } else if (origSections.length) {
    origLabel = '部分含原图';
    origSub = `仅 ${origSections.join('、')}`;
    origSentence = `「${origSections.join('」「')}」支持原图拖读参数，其余分区为缩略图。`;
  }

  const entrySub = pct === 100
    ? '全部已配图'
    : `已配图 ${c.imagedCount.toLocaleString()} · ${pct}%`;
  const isExternalVer = c.version === '外部源';
  const verVal = isExternalVer ? '外部同步' : (c.version || '未标注');
  const verSub = isExternalVer
    ? '实时拉取外部源'
    : (batches.length > 1 ? `累计 ${batches.length} 期更新` : '当前收录版本');

  const metrics = [
    ['收录词条', `${c.entryCount.toLocaleString()} 条`, entrySub],
    ['最近更新', verVal, verSub],
    ['原图与参数', origLabel, origSub],
  ];

  const alerts = [];
  if (c.dataNotice) alerts.push(['状态说明', c.dataNotice]);
  if (c.dataError) alerts.push(['加载提示', c.dataError]);

  const { contribs, standaloneSources } = buildArchiveSourcesAndContribs(c);
  const contribGridClass = contribs.length <= 1 ? ' is-single' : '';
  const dataSourceUrl = safeHttpUrl(c.sourceDataUrl || c.dataUrl);

  body.innerHTML =
    `<div class="archive-hero">` +
      (cover ? `<div class="archive-cover"><img src="${esc(cover)}" alt=""${codexCoverStyle(c)}></div>` : '') +
      `<div class="archive-hero-main">` +
        `<div class="archive-eyebrow">` +
          `<span class="archive-tag is-type">${esc(typeMeta.name)}</span>` +
          (c.exampleModel ? `<span class="archive-tag">${esc(c.exampleModel)}</span>` : '') +
          (c.nsfw ? `<span class="archive-tag is-nsfw">18+</span>` : '') +
        `</div>` +
        `<div class="archive-title">${esc(c.title)}</div>` +
        `<div class="archive-author">${esc(formatArchiveAuthors(c.author))}</div>` +
        `<div class="archive-orig-note">${esc(origSentence)}</div>` +
      `</div>` +
    `</div>` +
    `<div class="archive-stats">${metrics.map(([k, v, sub]) =>
      `<div class="archive-stat"><span>${esc(k)}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`
    ).join('')}</div>` +
    (alerts.length ? `<div class="archive-alerts">${alerts.map(([k, v]) =>
      `<div class="archive-alert"><b>${esc(k)}</b><span>${esc(v)}</span></div>`
    ).join('')}</div>` : '') +
    (standaloneSources.length ? `<div class="archive-section"><h3>收录来源</h3><ul class="archive-source-list">${standaloneSources.map(s => `<li>${esc(s)}</li>`).join('')}</ul></div>` : '') +
    (contribs.length ? `<div class="archive-section"><div class="archive-sec-head"><h3>收录与致谢</h3>${contribs.length > 2 ? `<span>共 ${contribs.length} 项</span>` : ''}</div><div class="archive-chips${contribGridClass}">${contribs.map(item => {
      const badges = [
        item.duty ? `<span class="ac-duty">${esc(item.duty)}</span>` : '',
        item.noOrig ? '<span class="ac-noorig">无原图</span>' : '',
      ].filter(Boolean).join('');
      const inner =
        `<div class="ac-top"><span class="ac-name">${esc(item.name)}${item.home ? ARROW_ICON : ''}</span>${badges ? `<span class="ac-badges">${badges}</span>` : ''}</div>` +
        (item.work ? `<div class="ac-work">${esc(item.work)}</div>` : '');
      return item.home
        ? `<a class="archive-contrib is-link${item.home.platform === 'bilibili' ? ' is-bilibili' : ''}" href="${esc(item.home.url)}" target="_blank" rel="noopener">${inner}</a>`
        : `<div class="archive-contrib">${inner}</div>`;
    }).join('')}</div></div>` : '') +
    (links.length ? `<div class="archive-section"><h3>相关链接</h3><div class="archive-links${links.length === 1 ? ' is-single' : ''}">${links.map(l => `<a class="archive-link" href="${esc(l.url)}" target="_blank" rel="noopener"><span>${esc(l.label || l.url)}</span>${EXT_ICON}</a>`).join('')}</div></div>` : '') +
    `<footer class="archive-foot">` +
      `<p>词条与例图版权归原作者所有，本站仅作整理与索引。</p>` +
      `<div class="archive-meta-line"><span>数据源：${esc(codexStatusLabel(c))}</span>${dataSourceUrl ? `<a href="${esc(dataSourceUrl)}" target="_blank" rel="noopener">查看源地址</a>` : ''}</div>` +
    `</footer>`;
}

/* 关于本站（设置框）+ 侧栏小贴士轮播 */
let tipTimer = 0;
export function normalizeAboutGroup(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.active === false) return null;
  const name = String(raw.name || '').trim();
  const number = String(raw.number || '').trim();
  const desc = String(raw.desc || '').trim();
  const url = safeHttpUrl(raw.url) || '';
  if (!number && !url) return null;
  return { name: name || 'QQ 交流群', number, desc, url };
}

let tipIndex = 0;
export function setupAbout() {
  const about = state.about || {};
  const links = Array.isArray(about.links) ? about.links : [];
  const tips = Array.isArray(about.tips) ? about.tips : [];
  const credits = Array.isArray(about.credits) ? about.credits : [];
  const localEdition = Boolean(document.body?.classList.contains('local-edition'));
  const group = localEdition ? null : normalizeAboutGroup(about.group);

  const intro = $('#aboutIntro');
  if (intro) intro.textContent = about.intro || '';

  const groupMenuBtn = $('#groupMenuBtn');
  const groupMenuSub = $('#groupMenuSub');
  if (groupMenuBtn) groupMenuBtn.hidden = !group;
  if (groupMenuSub) groupMenuSub.textContent = group ? (group.number ? `群号 ${group.number}` : group.name) : '';

  const aboutGroupSection = $('#aboutGroupSection');
  const aboutGroupName = $('#aboutGroupName');
  const aboutGroupMeta = $('#aboutGroupMeta');
  if (aboutGroupSection) aboutGroupSection.hidden = !group;
  if (aboutGroupName) aboutGroupName.textContent = group ? group.name : '';
  if (aboutGroupMeta) {
    aboutGroupMeta.textContent = group
      ? [group.number ? `QQ 群 ${group.number}` : '', group.desc].filter(Boolean).join(' · ')
      : '';
  }

  const groupTitle = $('#groupPanelTitle');
  const groupDesc = $('#groupPanelDesc');
  const groupNumberBox = $('#groupNumberBox');
  const groupNumberValue = $('#groupNumberValue');
  const groupJoinLink = $('#groupJoinLink');
  if (groupTitle) groupTitle.textContent = group ? group.name : 'QQ 交流群';
  if (groupDesc) {
    groupDesc.textContent = group?.desc || '';
    groupDesc.hidden = !group?.desc;
  }
  if (groupNumberBox) groupNumberBox.hidden = !group?.number;
  if (groupNumberValue) groupNumberValue.textContent = group?.number || '';
  if (groupJoinLink) {
    if (group?.url) {
      groupJoinLink.href = group.url;
      groupJoinLink.hidden = false;
      groupJoinLink.classList.toggle('is-primary', !group.number);
    } else {
      groupJoinLink.removeAttribute('href');
      groupJoinLink.hidden = true;
      groupJoinLink.classList.remove('is-primary');
    }
  }

  const linkBox = $('#aboutLinks');
  if (linkBox) {
    linkBox.innerHTML = '';
    for (const l of links) {
      if (!l || !l.label) continue;
      const url = safeHttpUrl(l.url);
      const real = Boolean(url);
      const el = document.createElement(real ? 'a' : 'div');
      el.className = 'about-link';
      if (real) { el.href = url; el.target = '_blank'; el.rel = 'noopener'; }
      el.innerHTML =
        `<span class="al-text"><span class="al-label">${esc(l.label)}</span>` +
        `<span class="al-desc">${esc(l.desc || (real ? url : '链接待补充'))}</span></span>` +
        (real ? `<span class="al-ext">${EXT_ICON}</span>` : '');
      linkBox.appendChild(el);
    }
  }

  const tipBox = $('#aboutTips');
  if (tipBox) {
    tipBox.innerHTML = '';
    for (const t of tips) {
      const li = document.createElement('li');
      li.textContent = t;
      tipBox.appendChild(li);
    }
  }

  const credBox = $('#aboutCredits');
  if (credBox) {
    credBox.innerHTML = '';
    for (const c of credits) {
      const p = document.createElement('p');
      p.textContent = c;
      credBox.appendChild(p);
    }
    const version = pageVersion();
    if (version) credBox.appendChild(Object.assign(document.createElement('p'), { textContent: `网页版本 ${version}` }));
  }

  /* 侧栏底：轮播贴士 */
  const foot = $('#sbFoot');
  const tipText = $('#sbTipText');
  if (foot && tipText && tips.length) {
    tipIndex = Math.floor(Math.random() * tips.length);
    tipText.textContent = tips[tipIndex];
    const rotate = () => {
      tipText.classList.add('fade');
      window.setTimeout(() => {
        tipIndex = (tipIndex + 1) % tips.length;
        tipText.textContent = tips[tipIndex];
        tipText.classList.remove('fade');
      }, 280);
    };
    const restart = () => {
      clearInterval(tipTimer);
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        tipTimer = window.setInterval(rotate, 9000);
      }
    };
    $('#sbTip').onclick = () => { rotate(); restart(); };
    restart();
    foot.hidden = false;
  }
}

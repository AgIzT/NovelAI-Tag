export const VIRTUAL_BUFFER_UP = 0.8;
export const VIRTUAL_BUFFER_DOWN = 1.4;
export const RESIZE_SETTLE_MS = 150;
export const RELAYOUT_ANIM_MS = 320;
export const DEFAULT_IMAGE_RATIO = 1.18;
export const RANDOM_RECENT_LIMIT = 20;
/* 左侧目录栏在这个宽度以下是抽屉（盖在正文上、点外面收起），以上贴边常驻；styles.css 同一断点。 */
export const SIDEBAR_DRAWER_MEDIA = '(max-width:799px)';
export const DENSITY_STORAGE_KEY = 'fadian-density';
export const DEFAULT_DENSITY = 'standard';
export const THEME_STORAGE_KEY = 'fadian-theme';
export const DEFAULT_THEME = 'dream';
export const THEMES = [
  { id: 'dream', name: '梦境' },
  { id: 'teal', name: '青翠' },
  { id: 'sakura', name: '樱粉' },
  { id: 'amber', name: '暖金' },
  { id: 'indigo', name: '靛蓝' },
  { id: 'ink', name: '素墨' },
];
/* 界面字体与配色、深浅色独立。各档复用首页的字族声明，未缓存的字形由浏览器按需加载。 */
export const FONT_STORAGE_KEY = 'fadian-font';
export const FONTS = [
  { id: '', name: '默认' },
  { id: 'classic', name: '典籍' },
  { id: 'terminal', name: '终端' },
];
/* 深浅色三档。⚠ 解析后的布尔值仍要写回 fadian-dark：404 和审核页各自
   早应用时只认那个旧键（test_404_page.mjs 有断言），换键就会让它们跟主站脱色。 */
export const DARK_MODE_STORAGE_KEY = 'fadian-dark-mode';
export const LEGACY_DARK_STORAGE_KEY = 'fadian-dark';
export const DARK_MODES = [
  { id: 'auto', name: '跟随系统' },
  { id: 'light', name: '浅色' },
  { id: 'dark', name: '深色' },
];
export const RECENT_STORAGE_KEY = 'fadian-recent';
export const LAST_BROWSE_STORAGE_KEY = 'fadian-last-browse';
export const RECENT_ENTRY_LIMIT = 18;
export const CARD_ZOOM_STORAGE_KEY = 'fadian-card-zoom';
/* 浅色档的背景动效（page-glow.js，各皮肤共用）；没存过视为开，'0' 才关 */
export const PAGE_GLOW_STORAGE_KEY = 'fadian-page-glow';
export const SEARCH_SCOPE_STORAGE_KEY = 'fadian-search-scope';
export const DEFAULT_SEARCH_SCOPE = 'site';
export const DENSITY_PRESETS = {
  comfort: {
    label: '舒适',
    minWidth: 290,
    gap: 16,
    bodyPadX: 15,
    bodyPadTop: 14,
    bodyPadBottom: 11,
    titleCharWidth: 14,
    titleLineHeight: 20,
    titleGap: 5,
    tagCharWidth: 7,
    tagLineHeight: 19.5,
    tagPaddingY: 2,
    minTagHeight: 22,
    maxTagHeight: 100,
    maxTagLines: 5,
    footGap: 8,
    footHeight: 27,
    footHeightNegative: 30,
  },
  standard: {
    label: '标准',
    minWidth: 236,
    gap: 12,
    bodyPadX: 13,
    bodyPadTop: 12,
    bodyPadBottom: 10,
    titleCharWidth: 13.5,
    titleLineHeight: 19,
    titleGap: 4,
    tagCharWidth: 6.8,
    tagLineHeight: 17.8,
    tagPaddingY: 2,
    minTagHeight: 20,
    maxTagHeight: 86,
    maxTagLines: 5,
    footGap: 7,
    footHeight: 25,
    footHeightNegative: 29,
  },
  compact: {
    label: '紧凑',
    minWidth: 176,
    gap: 8,
    bodyPadX: 9,
    bodyPadTop: 9,
    bodyPadBottom: 7,
    titleCharWidth: 12.2,
    titleLineHeight: 16,
    titleGap: 3,
    tagCharWidth: 6.2,
    tagLineHeight: 14.7,
    tagPaddingY: 1,
    minTagHeight: 16,
    maxTagHeight: 32,
    maxTagLines: 2,
    footGap: 5,
    footHeight: 21,
    footHeightNegative: 25,
  },
};
// 手机按浏览方式分档；图片上限不用 vh，避免地址栏伸缩触发布局跳动。
const MOBILE_DENSITY_PRESETS = {
  comfort: {
    ...DENSITY_PRESETS.comfort, mobile: true, columns: 1, gap: 12,
    imageMaxRatio: 1.15, imageMaxHeight: 320,
    titleActionWidth: 37, titleMinHeight: 20,
    titleGap: 4, footGap: 6, footHeight: 21,
    maxTagHeight: 64, maxTagLines: 3,
  },
  standard: {
    ...DENSITY_PRESETS.standard, mobile: true, columns: 2, gap: 10,
    imageMaxRatio: 1.35, imageMaxHeight: 280,
    bodyPadX: 10, bodyPadTop: 10, bodyPadBottom: 8,
    titleActionWidth: 41, titleMinHeight: 20,
    titleGap: 4, footGap: 6, footHeight: 21,
    tagPaddingY: 1, maxTagHeight: 34, maxTagLines: 2,
  },
  compact: {
    ...DENSITY_PRESETS.compact, mobile: true, minWidth: 108, maxColumns: 3, gap: 6,
    titleActionWidth: 42, titleMinHeight: 16, maxTitleLines: 1, footGap: 3, footHeight: 13,
    hideImageTags: true,
  },
};
export const NSFW_STORAGE_KEY = 'fadian-nsfw-ok';
export const ADULT_CONFIRMATION_STORAGE_KEY = 'fadian-adult-confirmed-v1';
export const NSFW_LOCKED_MESSAGE = '在设置中开启「显示 NSFW 内容」并完成成人内容确认后可查看';
export const R18G_STORAGE_KEY = 'fadian-r18g-ok';
export const R18G_LOCKED_MESSAGE = '在设置中开启「显示 R18G / 重口内容」并完成确认后可查看';

export const state = {
  codex: null,        // 当前法典数据
  browseCodex: null,  // 临时视图背后的真实当前法典
  favoritesView: false,
  pendingFavoriteSearch: null, // 收藏仍在补书时，留到完整列表再结算当前搜索
  favFolder: '',      // '' 全部、_unsorted 未分类，其余为收藏夹 id
  favSource: '',
  favSort: 'recent',
  favSelecting: false,
  favSelected: new Set(),
  // 挑画师（原型）：多选和只看所选只存在本页，不进地址栏；目录分法记在 codex.styleDivision
  artistPicking: false,
  artistPicked: new Map(),    // 画师下标 → 勾选时那张卡的词条 ID，按勾选顺序
  artistPickOnly: false,
  siteSearchView: false,
  codexes: [],
  catalogPending: false,
  codexCache: new Map(),
  list: [],           // 当前过滤后的词条
  blockingCandidates: null, // 当前范围未应用屏蔽前的候选，供修改规则时分批预匹配
  rendered: 0,        // 当前虚拟渲染数量
  placements: [],     // 虚拟瀑布流布局
  placementOrder: [], // 放置顺序（横图卡跨两列时与列表顺序最多错几位）
  layoutGap: 0,
  layoutSpans: false, // 本次布局有跨列卡时，高度校准改按放置顺序重放
  nodes: new Map(),   // index -> DOM node
  colN: 0,
  itemWidth: 0,
  activePath: [],     // 选中的目录路径
  searchReturnPath: [],
  searchHistorySessionId: '',
  query: '',
  searchDraft: '',
  searchFilters: [],
  searchFilterValues: [],
  searchIssues: [],
  searchPlan: null,
  relatedDirectories: [],
  relatedDirectoryCount: 0,
  searchScope: DEFAULT_SEARCH_SCOPE,
  updateFilter: '',
  onlyFav: false,
  allowNsfw: false,
  allowR18g: false,  // R18G/重口内容默认完全隐藏，需多重确认开启
  communityZone: 'sfw',  // 社区绘集当前分区：sfw 常规区 / nsfw NSFW 区（由 community-hub.js 维护）
  sdMode: false,      // 复制时把 NAI 权重转成 Stable Diffusion 格式
  cardZoom: false,    // 电脑端点有图的卡片也开大图（手机、图包本来就是）
  density: DEFAULT_DENSITY,
  favs: new Set(),    // V2 store 的派生键集合，键为 codexId:entryId
  loadedImages: new Set(),
  seenAnimated: new Set(),
  recentRandomIds: [],
  recentEntries: [],
  lastBrowse: null,
  sourceNoticesShown: new Set(),
  pendingUrlState: null,
  suppressUrlSync: false,
  lightbox: {
    entry: null,
    images: [],
    index: 0,
  },
  media: {
    baseUrl: '',
    imagePrefix: 'images',
    originalPrefix: 'originals',
    localFallback: true,
  },
};

export function normalizeDensity(value) {
  return DENSITY_PRESETS[value] ? value : DEFAULT_DENSITY;
}

export function densityConfig(viewportWidth = globalThis.window?.innerWidth ?? Infinity) {
  const presets = viewportWidth <= 600 ? MOBILE_DENSITY_PRESETS : DENSITY_PRESETS;
  return presets[state.density] || presets[DEFAULT_DENSITY];
}

export function normalizeSearchScope(value) {
  return value === 'codex' ? 'codex' : DEFAULT_SEARCH_SCOPE;
}

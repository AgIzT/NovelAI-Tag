// 瀑布流真实可视带与首图加载策略回归：node tools/test_masonry_viewport.mjs
import assert from 'node:assert/strict';

globalThis.HTMLElement = class {};
globalThis.window = {
  addEventListener: () => {},
  clearTimeout,
  innerHeight: 800,
  matchMedia: () => ({ matches: true }),
  performance,
  scrollY: 0,
  setTimeout,
};
globalThis.document = {
  activeElement: null,
  addEventListener: () => {},
  body: { classList: { add: () => {}, remove: () => {}, toggle: () => {} } },
  documentElement: {
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    clientHeight: 800,
    scrollHeight: 2000,
  },
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.location = {
  hash: '',
  hostname: 'localhost',
  href: 'http://localhost/',
  origin: 'http://localhost',
  pathname: '/',
  protocol: 'http:',
  search: '',
};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.getComputedStyle = () => ({ display: 'block' });

const {
  CARD_DBLCLICK_HINT_KEY,
  CARD_DOUBLE_CLICK_MS,
  applyCardImageLoadPolicy,
  applyCardHeightChanges,
  cardImageLoadPolicy,
  cleanupCard,
  clearMasonry,
  computeLayout,
  dismissCardDblclickHint,
  estimateBodyMetrics,
  estimateImageHeight,
  invalidateBodyMetrics,
  makeCard,
  masonryViewport,
  refreshCopyHints,
  relayoutForPanelChange,
  scheduleMasonryResize,
  setMasonryActions,
  syncCardDblclickHint,
  bestSpanColumn,
  cardSpan,
  SPAN_MAX_DEFER,
} = await import('../site/assets/app/masonry.js');
const { state, densityConfig, DEFAULT_DENSITY } = await import('../site/assets/app/state.js');

function viewportAt(rectTop, { totalHeight = 2400, viewportHeight = 800 } = {}) {
  window.innerHeight = viewportHeight;
  document.documentElement.clientHeight = viewportHeight;
  return masonryViewport({
    offsetHeight: totalHeight,
    style: { height: `${totalHeight}px` },
    getBoundingClientRect: () => ({ top: rectTop }),
  });
}

// masonry 在页首控件下方：只有 viewportHeight - rect.top 是真实可见区域。
{
  const view = viewportAt(286, { viewportHeight: 720 });
  assert.equal(view.top, 0);
  assert.deepEqual([view.visibleTop, view.visibleBottom], [0, 434]);
}

// 页面已经滚入 masonry：可视带两端都使用 masonry 内部坐标。
{
  const view = viewportAt(-320);
  assert.equal(view.top, 320);
  assert.deepEqual([view.visibleTop, view.visibleBottom], [320, 1120]);
}

// masonry 完全位于视口下方，以及恰好贴住视口底边时，都没有可见卡片。
{
  const below = viewportAt(900);
  const boundary = viewportAt(800);
  const onePixel = viewportAt(799);
  assert.deepEqual([below.visibleTop, below.visibleBottom], [0, 0]);
  assert.deepEqual([boundary.visibleTop, boundary.visibleBottom], [0, 0]);
  assert.deepEqual([onePixel.visibleTop, onePixel.visibleBottom], [0, 1]);
}

// 到达 masonry 尾部时，虚拟化仍保留原先的满视口锚点；真实可视带独立钳制。
{
  const view = viewportAt(-2100);
  assert.equal(view.top, 1600);
  assert.deepEqual([view.visibleTop, view.visibleBottom], [2100, 2400]);
}

// 只有真实可见卡片 eager；fetchpriority=high 仍只属于真正第一行。
{
  const band = { top: 0, bottom: 434 };
  assert.deepEqual(
    cardImageLoadPolicy({ index: 0, top: 0, height: 300 }, band, 4),
    { eager: true, highPriority: true },
  );
  assert.deepEqual(
    cardImageLoadPolicy({ index: 4, top: 310, height: 300 }, band, 4),
    { eager: true, highPriority: false },
  );
  assert.deepEqual(
    cardImageLoadPolicy({ index: 1, top: 434, height: 300 }, band, 4),
    { eager: false, highPriority: false },
  );
  assert.deepEqual(
    cardImageLoadPolicy({ index: 0, top: 0, height: 300 }, { top: 0, bottom: 0 }, 4),
    { eager: false, highPriority: false },
  );
}

// 已有 DOM 节点也要随滚动/转屏重算：离开第一行或列数变化时清掉旧 high。
// 何时发图交给图片队列（test_image_queue.mjs），策略不再改 loading，真正发出时才统一设为 eager。
{
  const attrs = new Map();
  const img = {
    loading: 'lazy',
    getAttribute: name => attrs.get(name) ?? null,
    setAttribute: (name, value) => attrs.set(name, String(value)),
    removeAttribute: name => attrs.delete(name),
  };
  const node = { querySelector: selector => selector === '.card-img' ? img : null };
  const placement = { index: 2, top: 0, height: 300 };

  applyCardImageLoadPolicy(node, placement, { band: { top: 0, bottom: 434 }, columnCount: 4 });
  assert.equal(attrs.get('fetchpriority'), 'high');
  assert.equal(img.loading, 'lazy', '加载时机属于图片队列，策略刷新不得改 loading');

  applyCardImageLoadPolicy(node, placement, { band: { top: 0, bottom: 434 }, columnCount: 1 });
  assert.equal(attrs.has('fetchpriority'), false, '转为单列后第 3 张图不得保留桌面首行 high');

  applyCardImageLoadPolicy(node, placement, { band: { top: 300, bottom: 600 }, columnCount: 1 });
  assert.equal(attrs.has('fetchpriority'), false);
}

// 手机标准必须双列、卡片不能越出可用宽度；长图也必须能在一屏内浏览。
{
  const originalQuery = document.querySelector;
  const masonry = { clientWidth: 0, style: {} };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  const tall = { id: 'tall', title: '长图', image: 'tall.webp', imageWidth: 100, imageHeight: 2000, tags: 'tag, '.repeat(200) };
  const textOnly = { id: 'text', title: '文字词条', tags: 'tag, '.repeat(200) };
  state.list = [tall, { ...tall, id: 'tall-2' }, textOnly];
  assert.equal(DEFAULT_DENSITY, 'standard');
  for (const width of [320, 351, 352, 360, 390, 430, 600]) {
    window.innerWidth = width;
    masonry.clientWidth = width - 16;
    for (const density of ['comfort', 'standard', 'compact']) {
      state.density = density;
      computeLayout();
      const expectedColumns = density === 'comfort' ? 1 : density === 'compact' && width >= 352 ? 3 : 2;
      assert.equal(state.colN, expectedColumns, `${width}px ${density} 列数`);
      for (const card of state.placements) {
        assert.ok(card.left + card.width <= masonry.clientWidth, '双列不能被 180px 下限撑出屏幕');
        assert.ok(card.height < 568, '长图与长摘要不能撑出一屏高度');
      }
      assert.ok(estimateImageHeight(tall, state.itemWidth) <= (densityConfig().imageMaxHeight || Infinity));
      assert.equal(estimateImageHeight(textOnly, state.itemWidth), 0);
      assert.ok(estimateBodyMetrics(textOnly, state.itemWidth).tagsHeight > 0, '无图卡保留文字');
      if (density === 'compact') assert.equal(state.placements[0].tagsHeight, 0, '图墙隐藏摘要且不预留空白');
    }
  }

  // 常规竖图沿用原版比例，不能再被正方形高度上限压出侧边空白。
  state.density = 'compact';
  window.innerWidth = 390;
  assert.equal(estimateImageHeight({ image: 'portrait.webp', imageWidth: 753, imageHeight: 1100 }, 120), 175);
  assert.equal(estimateBodyMetrics({ image: 'portrait.webp', title: '卡片', tags: '' }, 120).height, 48, '紧凑标题按单行估高，收藏触区不再撑高正文');

  // 卡宽恰好相同时，跨手机断点也不能复用旧摘要估高。
  state.density = 'compact';
  window.innerWidth = 600;
  assert.equal(estimateBodyMetrics(tall, 200).tagsHeight, 0);
  window.innerWidth = 601;
  assert.ok(estimateBodyMetrics(tall, 200).tagsHeight > 0);
  assert.equal(densityConfig().minWidth, 176, '桌面密度保持原配置');
  assert.equal(estimateImageHeight(tall, 200), 380, '桌面图片比例上限保持原值');
  document.querySelector = originalQuery;
  delete window.innerWidth;
  state.density = DEFAULT_DENSITY;
}

// 同宽重排必须保住实测尺寸、原列与屏外累计高度；变化的布局输入不能复用旧实测。
{
  const originalQuery = document.querySelector;
  const saved = { density: state.density, sdMode: state.sdMode, innerWidth: window.innerWidth };
  const masonry = { clientWidth: 780, style: {} };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  window.innerWidth = 1280;
  state.density = 'standard';
  state.nodes.clear();
  state.list = Array.from({ length: 8 }, (_, i) => ({ id: `resize-${i}`, title: '卡片', tags: 'tag' }));
  computeLayout();
  applyCardHeightChanges([{ placement: state.placements[0], nextHeight: state.placements[0].height + 37 }]);
  let previous = new Map(state.placements.map(p => [p.entry, p]));
  const geometry = () => state.placements.map(p => [p.col, p.top, p.width, p.height, p.tagsHeight]);
  const before = geometry();
  computeLayout({ previous, preserveColumns: true });
  assert.deepEqual(geometry(), before, '同宽重排不丢实测高度，也不重新分列制造位置变化');

  const entry = state.list[0];
  const expectedHeight = () => Math.ceil(estimateImageHeight(entry, state.itemWidth) + estimateBodyMetrics(entry, state.itemWidth).height);
  state.density = 'comfort';
  masonry.clientWidth = previous.get(entry).width;
  computeLayout({ previous, preserveColumns: true });
  assert.equal(state.itemWidth, previous.get(entry).width, '卡宽相同的密度切换夹具');
  assert.equal(state.placements[0].height, expectedHeight(), '同宽但密度变化时不能保留旧实测高度');

  applyCardHeightChanges([{ placement: state.placements[0], nextHeight: state.placements[0].height + 37 }]);
  previous = new Map(state.placements.map(p => [p.entry, p]));
  state.sdMode = !state.sdMode;
  computeLayout({ previous, preserveColumns: true });
  assert.equal(state.placements[0].height, expectedHeight(), '复制模式变化不能复用旧实测高度');

  applyCardHeightChanges([{ placement: state.placements[0], nextHeight: state.placements[0].height + 37 }]);
  previous = new Map(state.placements.map(p => [p.entry, p]));
  entry.tags = 'tag, '.repeat(80);
  invalidateBodyMetrics(entry);
  computeLayout({ previous, preserveColumns: true });
  assert.equal(state.placements[0].height, expectedHeight(), '词条内容失效后不能复用旧实测高度');
  document.querySelector = originalQuery;
  state.density = saved.density;
  state.sdMode = saved.sdMode;
  if (saved.innerWidth === undefined) delete window.innerWidth;
  else window.innerWidth = saved.innerWidth;
}

// 手机卡片的标题只保留收藏星星，负面/角色操作不再占据底栏。
{
  const previous = { density: state.density, favoritesView: state.favoritesView, innerWidth: window.innerWidth };
  window.innerWidth = 320;
  const base = { title: '角色测试', image: 'bear.webp', tags: 'tag, '.repeat(200) };
  const characters = { ...base, characterPrompts: [{ label: '角色一', positive: '1girl' }] };
  const negative = { ...base, negative: 'blurry' };
  for (const density of ['comfort', 'standard', 'compact']) {
    state.density = density;
    for (const width of [147, 167, 182, 300]) {
      const plainHeight = estimateBodyMetrics(base, width).height;
      assert.equal(estimateBodyMetrics(characters, width).height, plainHeight, '角色操作在灯箱中，卡片不预留按钮行');
      assert.equal(estimateBodyMetrics(negative, width).height, plainHeight, '负面操作在灯箱中，卡片不预留按钮行');
      state.favoritesView = true;
      assert.equal(estimateBodyMetrics(characters, width).height, plainHeight);
      state.favoritesView = false;
    }
  }
  state.density = previous.density;
  state.favoritesView = previous.favoritesView;
  if (previous.innerWidth === undefined) delete window.innerWidth;
  else window.innerWidth = previous.innerWidth;
}

// 两栏立即提交最终宽度，窗口及容器的重复通知只消费最近的一次有效网格。
{
  const saved = {
    query: document.querySelector, timeout: window.setTimeout, clear: globalThis.clearTimeout,
    raf: globalThis.requestAnimationFrame, cancelRaf: globalThis.cancelAnimationFrame,
    getComputedStyle: globalThis.getComputedStyle, matchMedia: window.matchMedia,
    codex: state.codex, list: state.list, density: state.density, cardZoom: state.cardZoom,
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
  };
  const frames = new Map();
  const timers = new Map();
  const animations = [];
  const flush = queue => {
    const callbacks = [...queue.values()];
    queue.clear();
    for (const callback of callbacks) callback(performance.now());
  };
  let nextId = 0;
  let height = '0px';
  let measuredHeight = 0;
  const body = {};
  const card = {
    isConnected: true,
    dataset: {},
    style: { setProperty() {}, getPropertyValue() { return ''; } },
    querySelector: selector => selector === '.card-body' ? body : null,
    getBoundingClientRect: () => ({ top: 160, bottom: 280, left: state.colN * 80 }),
    animate(keyframes) {
      let finish;
      const animation = {
        keyframes,
        cancelled: false,
        finished: new Promise(resolve => { finish = resolve; }),
        cancel() { this.cancelled = true; finish(); },
      };
      animations.push(animation);
      return animation;
    },
  };
  const masonry = {
    clientWidth: 1119,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getBoundingClientRect: () => ({ top: 160 }),
    style: { set height(value) { height = value; }, get height() { return height; } },
  };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  globalThis.requestAnimationFrame = callback => { frames.set(++nextId, callback); return nextId; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  window.setTimeout = callback => { timers.set(++nextId, callback); return nextId; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.getComputedStyle = target => target === body ? { height: `${measuredHeight}px` } : { display: 'block' };
  window.innerWidth = 1440;
  window.innerHeight = 800;
  state.codex = { id: 'resize-test' };
  state.list = [{ id: 'resize-card', title: '卡片', tags: 'tag' }];
  state.nodes.clear();
  state.nodes.set(0, card);
  state.cardZoom = true;
  state.density = 'standard';
  try {
    computeLayout();
    const beforePanel = state.placements;
    scheduleMasonryResize();
    const panelResult = relayoutForPanelChange(() => {
      masonry.clientWidth = 873;
      return 'panel updated';
    });
    assert.equal(panelResult, 'panel updated');
    assert.notEqual(state.placements, beforePanel);
    assert.equal(state.colN, 3, '第一块侧栏采用终态宽度');
    relayoutForPanelChange(() => { masonry.clientWidth = 681; });
    assert.equal(state.itemWidth, 334);
    const bothPanels = state.placements;
    relayoutForPanelChange(() => {});
    scheduleMasonryResize();
    flush(frames);
    assert.equal(state.placements, bothPanels, '浮层和开栏后的通知不重复提交已生效的网格');

    window.innerHeight = 760;
    scheduleMasonryResize();
    flush(frames);
    assert.equal(state.placements, bothPanels, '单独改变高度只更新虚拟渲染范围');
    masonry.clientWidth = 680; // 双列仍各占 334px。
    scheduleMasonryResize();
    flush(frames);
    assert.equal(state.placements, bothPanels, '容器差一像素但卡宽相同');

    window.matchMedia = () => ({ matches: false });
    masonry.clientWidth = 840;
    scheduleMasonryResize();
    masonry.clientWidth = 880;
    scheduleMasonryResize();
    assert.equal(frames.size, 1, '窗口与容器通知合并到同一帧');
    assert.equal(state.placements, bothPanels, '调度本身不立即重排');
    flush(frames);
    assert.equal(state.colN, 3);
    assert.equal(state.itemWidth, 285, '该帧只取最后通知对应的实际宽度');
    assert.equal(animations.length, 1, '窗口换列时为原有卡片播放一次补位');
    assert.deepEqual(animations[0].keyframes, [
      { translate: '-80px 0px' },
      { translate: '0 0' },
    ], '以当前视觉坐标到新落点的差值走默认 replace 模式播放位移，确保进入合成线程');

    masonry.clientWidth = 890;
    scheduleMasonryResize();
    flush(frames);
    assert.equal(state.itemWidth, 288, '补位过程中同列拖动继续更新卡宽');
    assert.equal(animations.length, 1, '同列后续宽度变化不重播补位');
    assert.equal(animations[0].cancelled, false, '原补位持续播放');
    const liveLayout = state.placements;
    const estimatedHeight = liveLayout[0].height;
    assert.equal(timers.size, 1);
    measuredHeight = estimatedHeight + 37;
    flush(timers);
    assert.equal(state.placements, liveLayout, '停止拖动时只校准测高');
    assert.equal(liveLayout[0].height, measuredHeight);
    flush(frames);

    window.matchMedia = () => ({ matches: true });
    state.density = 'compact';
    scheduleMasonryResize();
    flush(frames);
    assert.notEqual(state.placements, liveLayout, '容器同宽时仍需响应密度变化');
    assert.equal(animations[0].cancelled, true, '减少动效下的新网格结清上一轮');
    assert.equal(animations.length, 1, '减少动效时网格直接落定');
    flush(timers);
    flush(frames);
  } finally {
    document.querySelector = saved.query;
    window.setTimeout = saved.timeout;
    globalThis.clearTimeout = saved.clear;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.cancelRaf;
    globalThis.getComputedStyle = saved.getComputedStyle;
    window.matchMedia = saved.matchMedia;
    state.codex = saved.codex;
    state.list = saved.list;
    state.density = saved.density;
    state.cardZoom = saved.cardZoom;
    state.nodes.clear();
    window.innerHeight = saved.innerHeight;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
  }
}

// 屏下缓冲卡上移进视口时一并参与 FLIP，避免首帧瞬移重影；始终在屏外的缓冲卡不创建无用动画。
{
  const saved = {
    query: document.querySelector, timeout: window.setTimeout, clear: globalThis.clearTimeout,
    raf: globalThis.requestAnimationFrame, cancelRaf: globalThis.cancelAnimationFrame,
    getComputedStyle: globalThis.getComputedStyle, matchMedia: window.matchMedia,
    codex: state.codex, list: state.list, density: state.density, cardZoom: state.cardZoom,
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
  };
  const animatedTargets = [];
  let expanded = false;
  const makeNode = (id, rectFn) => ({
    id,
    isConnected: true,
    dataset: {},
    style: { setProperty() {}, getPropertyValue() { return ''; } },
    querySelector: () => null,
    getBoundingClientRect: rectFn,
    animate(keyframes) {
      let finish;
      const animation = {
        id,
        keyframes,
        finished: new Promise(resolve => { finish = resolve; }),
        cancel() { finish(); },
      };
      animatedTargets.push(animation);
      return animation;
    },
  });
  const enteringCard = makeNode('entering', () => expanded
    ? { top: 520, bottom: 720, left: 600 }
    : { top: 960, bottom: 1160, left: 20 });
  const offscreenCard = makeNode('offscreen', () => expanded
    ? { top: 1400, bottom: 1600, left: 300 }
    : { top: 1700, bottom: 1900, left: 20 });
  const masonry = {
    clientWidth: 1119,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getBoundingClientRect: () => ({ top: 0 }),
    style: { height: '0px' },
  };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  window.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  globalThis.getComputedStyle = () => ({ display: 'block', height: '200px' });
  window.matchMedia = () => ({ matches: false });
  window.innerWidth = 1440;
  window.innerHeight = 800;
  state.codex = { id: 'flip-buffer-test' };
  state.list = [
    { id: 'c0', title: '卡0', tags: 'tag' },
    { id: 'c1', title: '卡1', tags: 'tag' },
  ];
  state.nodes.clear();
  state.nodes.set(0, enteringCard);
  state.nodes.set(1, offscreenCard);
  state.cardZoom = true;
  state.density = 'standard';
  try {
    computeLayout();
    relayoutForPanelChange(() => {
      expanded = true;
      masonry.clientWidth = 1397;
    });
    assert.deepEqual(animatedTargets.map(a => a.id), ['entering'], '仅对进入视口的缓冲卡播放 FLIP，屏外到屏外卡跳过');
    assert.deepEqual(animatedTargets[0].keyframes, [
      { translate: '-580px 440px' },
      { translate: '0 0' },
    ]);
  } finally {
    document.querySelector = saved.query;
    window.setTimeout = saved.timeout;
    globalThis.clearTimeout = saved.clear;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.cancelRaf;
    globalThis.getComputedStyle = saved.getComputedStyle;
    window.matchMedia = saved.matchMedia;
    state.codex = saved.codex;
    state.list = saved.list;
    state.density = saved.density;
    state.cardZoom = saved.cardZoom;
    state.nodes.clear();
    window.innerHeight = saved.innerHeight;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
  }
}

// 同列缩放时保留落列，即使按新宽度从头排会让旧卡换边。
{
  const saved = {
    query: document.querySelector, list: state.list, density: state.density, innerWidth: window.innerWidth,
  };
  const masonry = { clientWidth: 490, style: {} };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  try {
    window.innerWidth = 1440;
    state.density = 'standard';
    const portrait = { image: 'portrait.webp', imageWidth: 1000, imageHeight: 1100, title: '卡', tags: 'tag' };
    state.list = [
      { ...portrait, id: 'long-summary', imageHeight: 1000, tags: 'word, '.repeat(12) },
      { ...portrait, id: 'short-summary' },
      { ...portrait, id: 'moves-if-repacked' },
    ];
    computeLayout();
    const narrow = state.placements;
    assert.equal(state.colN, 2);
    assert.equal(narrow[2].col, 1);
    masonry.clientWidth = 720;
    computeLayout({ previous: narrow, stableColumns: true });
    assert.equal(state.placements[2].col, narrow[2].col);
    computeLayout();
    assert.equal(state.placements[2].col, 0, '夹具在从头排版时确实会换列');
  } finally {
    document.querySelector = saved.query;
    state.list = saved.list;
    state.density = saved.density;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
  }
}

// 跨卡宽可复用文本度量，但复制模式、标题变化和显式编辑失效须更新其对应输入。
{
  const saved = { density: state.density, sdMode: state.sdMode, innerWidth: window.innerWidth };
  try {
    window.innerWidth = 1440;
    state.density = 'standard';
    state.sdMode = false;
    const entry = {
      title: '卡片',
      tags: 'tag',
      characterPrompts: [{ label: '角色'.repeat(25), prompt: '1girl' }],
    };
    const narrow = estimateBodyMetrics(entry, 180);
    const wide = estimateBodyMetrics(entry, 470);
    assert.deepEqual(narrow, estimateBodyMetrics({ ...entry }, 180));
    assert.deepEqual(wide, estimateBodyMetrics({ ...entry }, 470));
    assert.ok(wide.tagsHeight < narrow.tagsHeight, '同一份文本在不同卡宽下按各自宽度换行');
    state.sdMode = true;
    const sd = estimateBodyMetrics(entry, 180);
    assert.ok(sd.tagsHeight < narrow.tagsHeight, 'SD 省略角色标签，摘要行数应下降');

    entry.title = '卡片'.repeat(50);
    const longTitle = estimateBodyMetrics(entry, 180);
    assert.ok(longTitle.height > sd.height, '同宽标题改变后更新标题行数');
    entry.tags = '更多标签 '.repeat(40);
    invalidateBodyMetrics(entry);
    assert.ok(estimateBodyMetrics(entry, 330).tagsHeight > longTitle.tagsHeight, '编辑失效后新宽度读取新摘要');
  } finally {
    state.density = saved.density;
    state.sdMode = saved.sdMode;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
  }
}

// 电脑端默认「单击复制」卡片：单击延迟 220ms 判双击，双击整卡取消待发复制并进灯箱，避开按钮/多选/编辑态。
{
  const makeClassList = () => {
    const names = new Set();
    return {
      add: (...list) => list.forEach(n => names.add(n)),
      remove: (...list) => list.forEach(n => names.delete(n)),
      contains: name => names.has(name),
      toggle(name, force) {
        const on = force ?? !names.has(name);
        if (on) names.add(name);
        else names.delete(name);
        return on;
      },
    };
  };
  class StubNode {
    constructor(tag = 'DIV') {
      this.tagName = tag;
      this.dataset = {};
      this.classList = makeClassList();
      this.children = new Map();
      this.childNodes = [];
      this.parentElement = null;
      this.isConnected = true;
      const props = new Map();
      this.style = {
        setProperty: (k, v) => props.set(k, v),
        getPropertyValue: k => props.get(k) || '',
        removeProperty: k => props.delete(k),
      };
    }
    querySelector(selector) {
      if (!this.children.has(selector)) {
        const tag = selector === '.card-img' ? 'IMG' : selector.includes('btn') ? 'BUTTON' : 'DIV';
        const child = new StubNode(tag);
        child.parentElement = this;
        this.children.set(selector, child);
      }
      return this.children.get(selector);
    }
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const node of nodes) this.appendChild(node);
    }
    remove() {
      if (!this.parentElement) return;
      const siblings = this.parentElement.childNodes;
      const i = siblings.indexOf(this);
      if (i >= 0) siblings.splice(i, 1);
      this.parentElement = null;
    }
    contains(target) {
      for (let cur = target; cur; cur = cur.parentElement) {
        if (cur === this) return true;
      }
      return false;
    }
    closest(selector) {
      for (let cur = this; cur; cur = cur.parentElement) {
        if (selector === '.card' && cur.tagName === 'ARTICLE') return cur;
      }
      return null;
    }
    setAttribute(k, v) { this[k] = v; }
    removeAttribute(k) { delete this[k]; }
    getAttribute(k) { return this[k] ?? null; }
    cloneNode() { return new StubNode(this.tagName); }
  }

  const saved = {
    query: document.querySelector,
    createElement: document.createElement,
    bodyClassList: document.body.classList,
    localStorage: globalThis.localStorage,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    innerWidth: window.innerWidth,
    getSelection: window.getSelection,
    codex: state.codex,
    list: state.list,
    placements: state.placements,
    cardZoom: state.cardZoom,
    artistPicking: state.artistPicking,
    favSelecting: state.favSelecting,
    lightbox: state.lightbox,
  };
  const timers = new Map();
  const storage = new Map();
  let timerId = 0;
  let selectionCleared = 0;
  const template = { content: { firstElementChild: new StubNode('ARTICLE') } };
  const resultBar = new StubNode('DIV');
  const resultBarActions = resultBar.querySelector('.result-bar-actions');
  resultBar.insertBefore = (node, ref) => {
    if (node.parentElement) node.remove();
    node.parentElement = resultBar;
    const i = resultBar.childNodes.indexOf(ref);
    if (i >= 0) resultBar.childNodes.splice(i, 0, node);
    else resultBar.childNodes.push(node);
    return node;
  };
  resultBar.appendChild(resultBarActions);
  document.querySelector = selector => {
    if (selector === '#cardTpl') return template;
    if (selector === '.result-bar') return resultBar;
    return null;
  };
  document.createElement = tag => new StubNode(String(tag || 'DIV').toUpperCase());
  document.body.classList = makeClassList();
  globalThis.localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  };
  globalThis.setTimeout = (fn, delay) => {
    const id = ++timerId;
    timers.set(id, { fn, delay });
    return id;
  };
  globalThis.clearTimeout = id => timers.delete(id);
  window.innerWidth = 1440;
  window.getSelection = () => ({ removeAllRanges: () => { selectionCleared += 1; } });
  const runTimers = () => {
    const entries = [...timers.entries()];
    for (const [id, item] of entries) {
      if (!timers.has(id)) continue;
      timers.delete(id);
      item.fn();
    }
  };
  const copied = [];
  const opened = [];
  const favToggled = [];
  setMasonryActions({
    copyEntry: (entry, node) => copied.push({ entry, node }),
    openLightbox: (entry, index, img, opts) => opened.push({ entry, index, img, opts }),
    toggleFav: entry => favToggled.push(entry),
    hideCard: () => {},
    reportEntry: () => {},
    decorateFavoriteCard: () => {},
    decorateArtistPickCard: () => {},
    leanCard: () => false,
    favoriteBadgeHeight: () => 0,
  });

  state.codex = { id: 'suozhang', type: 'codex' };
  state.cardZoom = false;
  state.artistPicking = false;
  state.favSelecting = false;
  state.lightbox = { entry: null, images: [], index: 0 };

  const entryA = { id: 'a1', title: '词条 A', path: ['分类'], image: 'a1.webp', tags: '1girl' };
  const entryB = { id: 'b1', title: '词条 B', path: ['分类'], image: 'b1.webp', tags: '1boy' };
  const packEntry = { id: 'p1', title: '图包卡', path: ['分类'], image: 'p1.webp', tags: '1girl', _srcType: 'pack' };
  const plainTarget = { closest: () => null };
  const buttonTarget = { closest: sel => (sel.includes('button') ? {} : null) };
  const makePlacement = (entry, index) => ({ index, entry, col: 0, left: 0, top: 0, width: 240, height: 320, imageHeight: 200, tagsHeight: 40 });

  try {
    const cardA = makeCard(makePlacement(entryA, 0));
    const cardB = makeCard(makePlacement(entryB, 1));

    // 1. 真实单击：先等 CARD_DOUBLE_CLICK_MS，再复制，不开灯箱
    cardA.onclick({ detail: 1, target: plainTarget });
    assert.equal(copied.length, 0, '单击在双击窗口内不得提前复制');
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].delay, CARD_DOUBLE_CLICK_MS);
    runTimers();
    assert.equal(copied.length, 1);
    assert.equal(copied[0].entry, entryA);
    assert.equal(opened.length, 0);

    // 2. 快速双击：取消待发复制，阻止选字，清空选区，携带 card-img 进入灯箱，且 0 次复制
    let prevented = false;
    cardA.onclick({ detail: 1, target: plainTarget });
    cardA.onmousedown({ detail: 2, target: plainTarget, preventDefault: () => { prevented = true; } });
    cardA.onclick({ detail: 2, target: plainTarget });
    cardA.ondblclick({ detail: 2, target: plainTarget });
    runTimers();
    assert.equal(prevented, true, '双击第二下应阻止选中卡片文字');
    assert.equal(selectionCleared, 1, '双击打开前应清理残留选区');
    assert.equal(copied.length, 1, '双击不得触发误复制');
    assert.equal(opened.length, 1, '双击应进入灯箱');
    assert.equal(opened[0].entry, entryA);
    assert.equal(opened[0].img, cardA.querySelector('.card-img'));

    // 3. 连续点不同卡片：点 B 时立即兑现 A 的待发复制，再为 B 排队
    cardA.onclick({ detail: 1, target: plainTarget });
    cardB.onclick({ detail: 1, target: plainTarget });
    assert.equal(copied.length, 2, '切到另一张卡时立即兑现上一张的单击复制');
    assert.equal(copied[1].entry, entryA);
    runTimers();
    assert.equal(copied.length, 3);
    assert.equal(copied[2].entry, entryB);

    // 4. 点卡片后迅速点卡内按钮（如收藏）：取消待发复制；双击按钮本身不进灯箱
    cardA.onclick({ detail: 1, target: plainTarget });
    cardA.querySelector('.fav-btn').onclick({ stopPropagation() {} });
    runTimers();
    assert.equal(favToggled.length, 1);
    assert.equal(copied.length, 3, '点卡内按钮应取消待发复制');
    let btnPrevented = false;
    cardA.onmousedown({ detail: 2, target: buttonTarget, preventDefault: () => { btnPrevented = true; } });
    cardA.ondblclick({ detail: 2, target: buttonTarget });
    assert.equal(btnPrevented, false);
    assert.equal(opened.length, 1, '双击卡内按钮不得误进灯箱');

    // 5. 多选、收藏批量整理、编辑态、修饰键、已开灯箱均屏蔽双击进灯箱
    for (const toggle of [
      () => { state.artistPicking = true; return () => { state.artistPicking = false; }; },
      () => { state.favSelecting = true; return () => { state.favSelecting = false; }; },
      () => { document.body.classList.add('edit-mode'); return () => document.body.classList.remove('edit-mode'); },
      () => { state.lightbox = { entry: entryA, images: [{}], index: 0 }; return () => { state.lightbox = { entry: null, images: [], index: 0 }; }; },
    ]) {
      const restore = toggle();
      cardA.ondblclick({ detail: 2, target: plainTarget });
      restore();
    }
    cardA.ondblclick({ detail: 2, ctrlKey: true, target: plainTarget });
    assert.equal(opened.length, 1, '特殊模式或修饰键下双击不触发灯箱');

    // 6. 开启「点击卡片放大」、图包卡、手机宽度：单击直接进灯箱，不延迟且双击不重复开
    const packCard = makeCard(makePlacement(packEntry, 2));
    packCard.onclick({ detail: 1, target: plainTarget });
    assert.equal(opened.length, 2);
    assert.equal(opened[1].entry, packEntry);
    packCard.ondblclick({ detail: 2, target: plainTarget });
    assert.equal(opened.length, 2);

    state.cardZoom = true;
    cardA.onclick({ detail: 1, target: plainTarget });
    assert.equal(opened.length, 3);
    state.cardZoom = false;

    window.innerWidth = 390;
    cardA.onclick({ detail: 1, target: plainTarget });
    assert.equal(opened.length, 4);
    window.innerWidth = 1440;

    // 7. 程序触发 click（detail === 0）立即复制；cleanupCard / clearMasonry 取消待发复制
    cardA.onclick({ detail: 0, target: plainTarget });
    assert.equal(copied.length, 4, '程序触发 click 应立即复制');
    cardA.onclick({ detail: 1, target: plainTarget });
    cleanupCard(cardA);
    runTimers();
    assert.equal(copied.length, 4, '卡片回收必须取消待发复制');
    cardB.onclick({ detail: 1, target: plainTarget });
    clearMasonry();
    runTimers();
    assert.equal(copied.length, 4, '清空瀑布流必须取消待发复制');

    // 8. 卡片上方结果栏一次性引导胶囊：有合格有图卡时挂在结果栏中部（操作区前），仅在双击卡片或点「知道了」后永久收起，点放大镜不收起
    storage.clear();
    const noImgEntry = { id: 'n1', title: '无图卡', path: ['分类'], image: '', tags: '1girl' };
    const cardNoImg = makeCard(makePlacement(noImgEntry, 0));
    const cardFirstImg = makeCard(makePlacement(entryA, 1));
    const cardSecondImg = makeCard(makePlacement(entryB, 2));
    state.list = [noImgEntry, entryA, entryB];
    state.placements = [makePlacement(noImgEntry, 0), makePlacement(entryA, 1), makePlacement(entryB, 2)];
    state.nodes.clear();
    state.nodes.set(0, cardNoImg);
    state.nodes.set(1, cardFirstImg);
    state.nodes.set(2, cardSecondImg);
    const barHint = () => resultBar.childNodes.find(n => n.className === 'card-dblclick-hint') || null;

    syncCardDblclickHint();
    assert.ok(barHint(), '有可双击卡片时应在上方结果栏中部显示引导胶囊');
    assert.ok(resultBar.childNodes.indexOf(barHint()) < resultBar.childNodes.indexOf(resultBarActions), '引导胶囊应插在右侧操作区之前');
    assert.equal(cardFirstImg.querySelector('.zoom-btn').title, '放大查看（也可双击卡片）');

    // 开「点击卡片放大」时暂时隐藏，关闭后若尚未看过应恢复
    state.cardZoom = true;
    refreshCopyHints();
    assert.equal(barHint(), null, '开启点击卡片放大时应隐藏双击引导');
    assert.equal(storage.has(CARD_DBLCLICK_HINT_KEY), false, '临时切换设置不应提前消耗一次性提示');
    state.cardZoom = false;
    refreshCopyHints();
    assert.ok(barHint(), '关闭点击卡片放大后应恢复尚未看过的提示');

    // 点放大镜不算学会双击：不得关闭或消耗一次性引导
    cardFirstImg.querySelector('.card-img-wrap').querySelector('.zoom-btn').onclick({ stopPropagation() {} });
    assert.equal(storage.has(CARD_DBLCLICK_HINT_KEY), false, '点击放大镜不得消耗双击引导');
    assert.ok(barHint(), '点击放大镜后引导胶囊应继续保留');

    // 方式 1：点「知道了」永久关闭，且不触发复制或开灯箱
    const dismissBtn = barHint().childNodes.find(n => n.className?.includes('card-dblclick-hint-dismiss'));
    const copiedBeforeDismiss = copied.length;
    const openedBeforeDismiss = opened.length;
    dismissBtn.onclick({ stopPropagation() {} });
    assert.equal(storage.get(CARD_DBLCLICK_HINT_KEY), '1', '点「知道了」必须落盘标记');
    assert.equal(barHint(), null, 'reduced-motion 下点「知道了」应立即移除');
    assert.equal(copied.length, copiedBeforeDismiss);
    assert.equal(opened.length, openedBeforeDismiss);
    syncCardDblclickHint();
    assert.equal(barHint(), null, '已记住后不再出现');

    // 方式 2：双击任意合格卡片进入灯箱 → 永久关闭
    storage.clear();
    syncCardDblclickHint();
    assert.ok(barHint());
    cardSecondImg.ondblclick({ detail: 2, target: plainTarget });
    assert.equal(storage.get(CARD_DBLCLICK_HINT_KEY), '1', '双击任意合格卡片必须永久关闭引导');
    assert.equal(barHint(), null);

    // 手机宽度或图包法典不显示
    storage.clear();
    window.innerWidth = 390;
    syncCardDblclickHint();
    assert.equal(barHint(), null, '手机宽度不显示双击引导');
    window.innerWidth = 1440;
    state.codex = { id: 'pack1', type: 'pack' };
    syncCardDblclickHint();
    assert.equal(barHint(), null, '图包法典不显示双击引导');
    dismissCardDblclickHint();
  } finally {
    clearMasonry();
    timers.clear();
    document.querySelector = saved.query;
    document.createElement = saved.createElement;
    document.body.classList = saved.bodyClassList;
    globalThis.localStorage = saved.localStorage;
    globalThis.setTimeout = saved.setTimeout;
    globalThis.clearTimeout = saved.clearTimeout;
    window.getSelection = saved.getSelection;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
    state.codex = saved.codex;
    state.list = saved.list;
    state.placements = saved.placements;
    state.nodes.clear();
    state.cardZoom = saved.cardZoom;
    state.artistPicking = saved.artistPicking;
    state.favSelecting = saved.favSelecting;
    state.lightbox = saved.lightbox;
  }
}

// 横图卡跨两列：三列以上才跨；卡片不重叠、不越界；补平最多挪 SPAN_MAX_DEFER 位；同宽重排不挪；高度校准重放与从头排一致。
{
  const originalQuery = document.querySelector;
  const saved = { density: state.density, innerWidth: window.innerWidth, list: state.list };
  const masonry = { clientWidth: 1200, style: {} };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  window.innerWidth = 1440;
  state.density = 'standard';
  state.nodes.clear();
  const portrait = i => ({ id: `p-${i}`, title: '竖图', image: `p-${i}.webp`, imageWidth: 753, imageHeight: 1100, tags: 'tag, '.repeat(i % 7 * 6) });
  const landscape = i => ({ id: `l-${i}`, title: '横图', image: `l-${i}.webp`, imageWidth: 1216, imageHeight: 832, tags: 'tag' });

  assert.equal(cardSpan(landscape(0), 3), 2);
  assert.equal(cardSpan(landscape(0), 2), 2, '两列时横图占满整行');
  assert.equal(cardSpan(landscape(0), 1), 1, '一列不跨');
  assert.equal(cardSpan(portrait(0), 5), 1);
  assert.equal(cardSpan({ id: 'square', image: 's.webp', imageWidth: 1024, imageHeight: 1024 }, 5), 1, '方图不跨');
  assert.equal(cardSpan({ id: 'text', title: '无图', tags: 'tag' }, 5), 1);
  const ultraWide = { id: 'uw', image: 'uw.webp', imageWidth: 2100, imageHeight: 1000 };
  assert.equal(estimateImageHeight(ultraWide, 246), Math.round(246 * 0.55), '单列卡仍按 0.55 下限裁掉超宽图左右');
  assert.equal(estimateImageHeight(ultraWide, 504, 2), Math.round(504 / 2.1), '跨两列的卡完整显示 2.1:1 超宽图');
  assert.equal(estimateImageHeight({ ...ultraWide, imageWidth: 4000 }, 504, 2), Math.round(504 * 0.36), '跨列卡高度下限 0.36');
  assert.deepEqual(bestSpanColumn([300, 100, 120, 400], 2), { col: 1, top: 120, gap: 20 }, '挑顶部低、高差小的相邻两列');
  assert.deepEqual(bestSpanColumn([100, 300, 100], 1), { col: 0, top: 100, gap: 0 });

  const pattern = 'pplpppllplpppppllllpplppplplpp';
  state.list = Array.from({ length: 300 }, (_, i) => (pattern[i % pattern.length] === 'l' ? landscape(i) : portrait(i)));
  const overlap = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
  const checkGeometry = label => {
    const P = state.placements;
    assert.equal(P.length, state.list.length, `${label}：每条都有位置`);
    for (let i = 0; i < P.length; i++) {
      assert.ok(P[i].left >= 0 && P[i].left + P[i].width <= masonry.clientWidth, `${label}：第 ${i} 张不越界`);
      for (let j = i + 1; j < Math.min(P.length, i + 40); j++) assert.ok(!overlap(P[i], P[j]), `${label}：第 ${i}、${j} 张不重叠`);
    }
  };

  computeLayout();
  assert.ok(state.colN >= 3, '夹具至少三列');
  assert.ok(state.layoutSpans);
  checkGeometry('首排');
  let spanned = 0;
  for (const p of state.placements) {
    assert.ok(p.span <= cardSpan(p.entry, state.colN), '只有横图会跨列；补不平时可退回单列');
    assert.equal(p.width, p.span === 2 ? state.itemWidth * 2 + densityConfig().gap : state.itemWidth);
    if (p.span === 2) spanned++;
  }
  const landscapes = state.list.filter(e => cardSpan(e, state.colN) === 2).length;
  assert.ok(spanned >= landscapes * 0.8, `大部分横图跨两列（${spanned}/${landscapes}）`);
  const maxShift = Math.max(...state.placementOrder.map((index, seq) => Math.abs(seq - index)));
  assert.ok(maxShift <= SPAN_MAX_DEFER, `视觉顺序最多错 ${SPAN_MAX_DEFER} 位（实测 ${maxShift}）`);
  // 跨列卡底下的空洞不超过 0.45 个卡宽（加列间距）。
  {
    const bottoms = Array.from({ length: state.colN }, () => 0);
    let worst = 0;
    for (const index of state.placementOrder) {
      const p = state.placements[index];
      for (let c = p.col; c < p.col + p.span; c++) {
        worst = Math.max(worst, p.top - bottoms[c]);
        bottoms[c] = p.top + p.height + densityConfig().gap;
      }
    }
    assert.ok(worst <= state.itemWidth * 0.45 + 1, `空洞不超过 0.45 个卡宽（实测 ${worst}）`);
  }

  // 同宽重排：沿用原列和放置顺序，几何不变。
  const geometry = () => state.placements.map(p => [p.col, p.span, p.top, p.width, p.height]);
  const before = geometry();
  computeLayout({ previous: new Map(state.placements.map(p => [p.entry, p])), preserveColumns: true });
  assert.deepEqual(geometry(), before, '有跨列卡时同宽重排也不挪位置');

  // 高度校准：跨列卡上方的卡变高后，重放结果必须与按同样列和顺序从头排一致，且仍不重叠。
  applyCardHeightChanges([
    { placement: state.placements[1], nextHeight: state.placements[1].height + 53 },
    { placement: state.placements[4], nextHeight: state.placements[4].height - 21 },
  ]);
  checkGeometry('校准后');
  const afterReplay = geometry();
  computeLayout({ previous: new Map(state.placements.map(p => [p.entry, p])), preserveColumns: true });
  assert.deepEqual(geometry(), afterReplay, '重放与从头排一致');

  // 收窄到两列：横图卡占满整行，仍不重叠、不越界。
  masonry.clientWidth = 600;
  computeLayout();
  assert.equal(state.colN, 2);
  assert.ok(state.layoutSpans);
  assert.ok(state.placements.every(p => p.span === 1 || (p.col === 0 && p.width === state.itemWidth * 2 + densityConfig().gap)));
  checkGeometry('两列');

  // 一列：不跨，回到逐列累计。
  masonry.clientWidth = 400;
  computeLayout();
  assert.equal(state.colN, 1);
  assert.equal(state.layoutSpans, false);
  assert.ok(state.placements.every(p => p.span === 1 && p.width === state.itemWidth));
  checkGeometry('一列');

  document.querySelector = originalQuery;
  if (saved.innerWidth === undefined) delete window.innerWidth;
  else window.innerWidth = saved.innerWidth;
  state.density = saved.density;
  state.list = saved.list;
  state.placements = [];
  state.placementOrder = [];
  state.layoutSpans = false;
}

console.log('masonry viewport and mobile density regressions: PASS');

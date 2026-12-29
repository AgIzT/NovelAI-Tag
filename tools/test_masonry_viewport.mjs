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
  body: { classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false } },
  documentElement: {
    classList: { add: () => {}, remove: () => {}, toggle: () => {} },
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
  captureMasonryAnchor,
  cardImageLoadPolicy,
  cardImageQueue,
  cleanupCard,
  clearMasonry,
  computeLayout,
  prepareBookSizes,
  dismissCardDblclickHint,
  estimateBodyMetrics,
  estimateImageHeight,
  invalidateBodyMetrics,
  makeCard,
  masonryViewport,
  updateVirtualCards,
  refreshCopyHints,
  relayoutForPanelChange,
  renderList,
  scheduleRelayout,
  setMasonryActions,
  syncCardDblclickHint,
  bestSpanColumn,
  cardSpan,
  communityMultiThumbSlots,
  estimateCommunityMultiStripHeight,
  isCommunityHeroEligible,
  isCommunityHeroPlacement,
  SPAN_MAX_DEFER,
} = await import('../site/assets/app/masonry.js');
const { state, densityConfig, DEFAULT_DENSITY, VIRTUAL_BUFFER_UP, VIRTUAL_BUFFER_DOWN } = await import('../site/assets/app/state.js');

function viewportAt(rectTop, { totalHeight = 2400, viewportHeight = 800 } = {}) {
  window.innerHeight = viewportHeight;
  document.documentElement.clientHeight = viewportHeight;
  return masonryViewport({
    offsetHeight: totalHeight,
    style: { height: `${totalHeight}px` },
    getBoundingClientRect: () => ({ top: rectTop }),
  });
}

// 900px 视口的阅读线在 240px；标题区占据阅读线时，切换密度不应把首卡拉上来。
{
  const saved = { query: document.querySelector, placements: state.placements, height: window.innerHeight };
  let gridTop = 324;
  try {
    window.innerHeight = 900;
    document.querySelector = () => ({ getBoundingClientRect: () => ({ top: gridTop }) });
    state.placements = [{ entry: { id: 'first' }, top: 0, height: 320 }];
    assert.equal(captureMasonryAnchor(), null);
    gridTop = 100;
    assert.deepEqual(captureMasonryAnchor(), { entryId: 'first', offset: 140, viewportOffset: 240 });
  } finally {
    document.querySelector = saved.query;
    state.placements = saved.placements;
    window.innerHeight = saved.height;
  }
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
  const oldView = state.siteSearchView;
  state.siteSearchView = true;
  try {
    const one = estimateBodyMetrics({ image: 'one.webp', title: '短' }, 120);
    const two = estimateBodyMetrics({ image: 'two.webp', title: '长标题'.repeat(30), negative: '1' }, 156);
    assert.equal(one, two, '全站三列常规图卡正文共享定高');
    assert.equal(one.height, 48);
    assert.ok(estimateBodyMetrics(textOnly, 120).tagsHeight > 0);
    assert.equal(estimateBodyMetrics(tall, 120, densityConfig(), 24).height, 72);
    assert.notEqual(estimateBodyMetrics({ ...tall, communityId: 'u' }, 120), one);
  } finally { state.siteSearchView = oldView; }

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

// 补齐大书时沿用首批实测值。分批估高遇到转屏、密度切换、改内容或列表变动必须等价于当场计算。
{
  const query = document.querySelector;
  const saved = { density: state.density, list: state.list, innerWidth: window.innerWidth };
  const m = { clientWidth: 360, style: {} };
  document.querySelector = selector => selector === '#masonry' ? m : null;
  window.innerWidth = 390;
  const book = Array.from({ length: 1040 }, (_, i) => ({
    id: `append-${i}`, title: '卡片', tags: 'tag, '.repeat(i % 50),
    image: `${i}.jpg`, imageWidth: i % 11 === 0 ? 1024 : 512, imageHeight: 768,
  }));
  const geometry = () => state.placements.map(p => [p.entry.id, p.col, p.top, p.width, p.height, p.span, p.seq]);
  for (const mode of ['normal', 'density', 'width', 'edit', 'search']) {
    state.density = 'standard';
    m.clientWidth = 360;
    state.list = book.slice(0, 30);
    computeLayout();
    applyCardHeightChanges([{ placement: state.placements[1], nextHeight: state.placements[1].height + 19 }]);
    const previous = new Map(state.placements.map(p => [p.entry, p]));
    const priorGrid = { colN: state.colN, itemWidth: state.itemWidth };
    const preparedSizes = await prepareBookSizes(book);
    assert.ok(preparedSizes?.sizes[400]);
    if (mode === 'density') state.density = 'compact';
    if (mode === 'width') m.clientWidth = 470;
    if (mode === 'edit') {
      book[400].imageHeight = 310;
      invalidateBodyMetrics(book[400]);
    }
    state.list = mode === 'search' ? book.slice(12) : book;
    computeLayout({ previous, keepPlaced: true, preparedSizes });
    const result = geometry();
    if (mode === 'normal') {
      assert.equal(state.placements[1].height, previous.get(book[1]).height);
      assert.equal(state.placements[400], preparedSizes.sizes[400], '新卡用上分批估算');
    }
    // 上一次计算已写回新列数；对照组应从同一个旧网格开始。
    Object.assign(state, priorGrid);
    computeLayout({ previous, keepPlaced: true });
    assert.deepEqual(geometry(), result, mode);
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(prepareBookSizes(book, controller.signal), { name: 'AbortError' });
  document.querySelector = query;
  state.list = saved.list;
  state.density = saved.density;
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

// 面板同步切到终态；连点、窗口改宽和密度变化均使用当前几何。
{
  const saved = {
    query: document.querySelector, timeout: window.setTimeout, clear: globalThis.clearTimeout,
    raf: globalThis.requestAnimationFrame, cancelRaf: globalThis.cancelAnimationFrame,
    matchMedia: window.matchMedia, rootClasses: document.documentElement.classList,
    codex: state.codex, list: state.list, density: state.density, innerWidth: window.innerWidth,
  };
  const timers = new Map();
  let timerId = 0, commits = 0;
  let now = 0;
  function advance(ms) {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.due <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
  }
  const gridClasses = new Set();
  const masonry = {
    clientWidth: 1119, offsetWidth: 1119,
    getBoundingClientRect: () => ({ top: 0 }),
    classList: {
      add: (...names) => names.forEach(name => gridClasses.add(name)),
      remove: (...names) => names.forEach(name => gridClasses.delete(name)),
      contains: name => gridClasses.has(name),
    },
    style: { set height(value) { commits++; }, get height() { return '0px'; } },
  };
  document.querySelector = selector => ['#masonry', '#main'].includes(selector) ? masonry : null;
  window.setTimeout = (callback, delay) => {
    timers.set(++timerId, { callback, due: now + delay });
    return timerId;
  };
  globalThis.clearTimeout = id => timers.delete(id);
  window.innerWidth = 1440;
  state.codex = { id: 'resize-test' };
  state.list = [];
  state.nodes.clear();
  state.density = 'standard';
  try {
    computeLayout();
    masonry.clientWidth = 900;
    scheduleRelayout();
    assert.equal(timers.size, 1, '先模拟一条尚未执行的普通 resize');
    relayoutForPanelChange(() => { masonry.clientWidth = 681; });
    assert.equal(commits, 2, '本次开栏只提交一次终态');
    assert.equal(timers.size, 0, '开栏接管并取消旧 resize timer');
    assert.equal(state.itemWidth, 334);

    scheduleRelayout();
    assert.equal(timers.size, 0, '面板切换引发的 RO 不重复提交同一几何');
    relayoutForPanelChange(() => { masonry.clientWidth = 1119; });
    assert.equal(state.itemWidth, 270, '快速反向采用新一轮终态');
    const beforeEnd = commits;
    scheduleRelayout();
    advance(800);
    assert.equal(timers.size, 0, '收尾与最后一条 RO 都不能补排相同宽度');
    assert.equal(commits, beforeEnd);

    // 空结果没有卡片需要补列，连续改宽只在停稳后记下终态。
    for (const width of [1080, 980, 880]) {
      masonry.clientWidth = width;
      scheduleRelayout();
      advance(60);
      assert.equal(commits, beforeEnd, '连续拖动期间保留已提交的布局');
    }
    masonry.clientWidth = 800;
    scheduleRelayout();
    advance(149);
    assert.equal(commits, beforeEnd, '末次宽度变化重新起算 150ms');
    advance(1);
    assert.equal(commits, beforeEnd + 1);
    assert.deepEqual([state.colN, state.itemWidth], [3, 258], '一次提交采用最后的 800px 宽');

    // 全程三列，即使拖动超过 150ms，也不替换整表；回到起始宽度时取消收尾。
    const originalPlacements = state.placements;
    for (const width of [810, 850, 900]) {
      masonry.clientWidth = width;
      scheduleRelayout();
      advance(60);
      assert.equal(state.placements, originalPlacements, '同列缩放只更新可见区域');
    }
    masonry.clientWidth = 800;
    scheduleRelayout();
    advance(150);
    assert.equal(commits, beforeEnd + 1, '停拖前回到原宽，无须提交');

    state.density = 'compact';
    scheduleRelayout();
    assert.equal(timers.size, 1, '同宽但布局密度变化不能被去重掉');
    advance(150);
    assert.equal(commits, beforeEnd + 2);

    // 有内容时测真实 resize 帧。标准档 4→5 的容器断点是 1228px。
    const frames = new Map();
    globalThis.requestAnimationFrame = fn => { frames.set(++timerId, fn); return timerId; };
    globalThis.cancelAnimationFrame = id => frames.delete(id);
    const dragFrame = (...widths) => {
      for (const width of widths) {
        masonry.clientWidth = width;
        scheduleRelayout();
      }
      for (const [id, fn] of [...frames]) {
        frames.delete(id);
        fn();
      }
    };
    state.density = 'standard';
    state.list = Array.from({ length: 6 }, (_, i) => ({ id: String(i), title: '卡', tags: 'tag' }));
    masonry.clientWidth = 1227;
    computeLayout();
    for (const p of state.placements) {
      state.nodes.set(p.index, { dataset: {}, querySelector: () => null,
        style: { setProperty() {}, getPropertyValue: () => '' } });
    }
    const fourColumns = state.placements;
    dragFrame(1228, 1227);
    assert.equal(state.placements, fourColumns, '同一帧短暂跨线、又回到原宽，不提交过期的五列布局');
    dragFrame(1228);
    assert.equal(state.colN, 5, '加 1px 到断点，下一帧就出现第五列');
    assert.equal(state.placements[4].col, 4, '第五列在拖动中已经有卡');
    const fiveColumns = state.placements;
    for (const width of [1250, 1227, 1228, 1227]) {
      dragFrame(width);
      assert.equal(state.placements, fiveColumns, '同列区间及断点旁小幅往返不全表重排');
    }
    advance(149);
    assert.equal(state.placements, fiveColumns, '缩窄不足一个列间距时，连续拖动仍保留第五列');
    advance(1);
    assert.equal(state.colN, 4, '停在断点下方，以真实四列收尾');
    dragFrame(1228, 1250);
    assert.deepEqual([state.colN, state.itemWidth], [5, 240], '按帧内最后一个宽度提交');
    const beforeShrink = commits;
    dragFrame(1215);
    assert.deepEqual([state.colN, state.itemWidth], [4, 294], '缩窄超过一个列间距，拖动中立即收列');
    advance(150);
    assert.equal(commits, beforeShrink + 1, '收列后宽度未再变，停稳不重复提交');

    // 同一节点从当前屏幕位置滑到第五列，后续的列内缩放不打断这段位移。
    const animations = [];
    const movingCard = state.nodes.get(4);
    const beforeMove = state.placements;
    let reduced = false, motionOff = false, gridLeft = 0;
    window.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: reduced } : saved.matchMedia(query);
    document.documentElement.classList = { ...saved.rootClasses, contains: name => name === 'motion-off' && motionOff };
    for (const [index, node] of state.nodes) {
      node.isConnected = true;
      const classes = new Set();
      node.classList = { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) };
      node.getBoundingClientRect = () => {
        const p = state.placements[index];
        // 模拟卡面正好处于旧位移中途，模型里的 left 并非它当前的屏幕坐标。
        const left = gridLeft + p.left + (node === movingCard && state.placements === beforeMove ? 17 : 0);
        return { x: left, y: p.top, left, top: p.top, right: left + p.width, bottom: p.top + p.height, width: p.width, height: p.height };
      };
      node.animate = (frames, options) => {
        const call = { node, frames, options, cancelled: false };
        animations.push(call);
        return { cancel() { call.cancelled = true; }, finished: new Promise(() => {}) };
      };
    }
    const from = movingCard.getBoundingClientRect();
    dragFrame(1250);
    const to = movingCard.getBoundingClientRect();
    const movement = animations.find(call => call.node === movingCard);
    assert.ok(movement, '跨列时复用的可见卡播放位移动画');
    const [x, y] = movement.frames[0].translate.split(/\s+/).map(parseFloat);
    assert.deepEqual([x, y], [from.left - to.left, from.top - to.top], '从屏幕上读到的实际位置接续');
    assert.equal(movement.frames.at(-1).translate, '0px 0px', '终点交回当前网格位置');
    assert.equal(movement.options.composite, 'add', '额外位移保留卡面的跟手缩放');
    assert.ok(movement.options.duration > 0);
    const count = animations.length;
    dragFrame(1260);
    assert.equal(animations.length, count, '同列数只跟随窗口，不重启动画');
    assert.equal(movement.cancelled, false, '拖动中的位移继续播放');
    reduced = true;
    dragFrame(1200);
    assert.equal(state.colN, 4);
    assert.equal(animations.length, count, '减少动态效果时换列直接落位');
    assert.equal(movement.cancelled, true, '已在播放的旧位移也清理');
    reduced = false;
    motionOff = true;
    dragFrame(1250);
    assert.equal(state.colN, 5);
    assert.equal(animations.length, count, '站内关闭动效时也跳过换列动画');

    motionOff = false;
    const beforePanel = movingCard.getBoundingClientRect();
    relayoutForPanelChange(() => { gridLeft = 100; masonry.clientWidth = 1300; });
    const panelMovement = animations.slice(count).find(call => call.node === movingCard);
    assert.equal(state.colN, 5);
    assert.equal(parseFloat(panelMovement.frames[0].translate),
      beforePanel.left - movingCard.getBoundingClientRect().left, '同列开合也补偿左栏带来的网格屏幕位移');
  } finally {
    timers.clear();
    document.querySelector = saved.query;
    window.setTimeout = saved.timeout;
    globalThis.clearTimeout = saved.clear;
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.cancelRaf;
    window.matchMedia = saved.matchMedia;
    document.documentElement.classList = saved.rootClasses;
    state.nodes.clear();
    state.codex = saved.codex;
    state.list = saved.list;
    state.density = saved.density;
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

  // 拖动收尾后保留每张卡的列、跨度与原放置顺序，宽高按终态重新计算。
  const slots = state.placements.map(p => [p.col, p.span, p.seq]);
  masonry.clientWidth = 1000;
  computeLayout({ resizeInPlace: true });
  assert.equal(state.colN, 4);
  assert.equal(state.itemWidth, 241);
  for (const p of state.placements) {
    assert.deepEqual([p.col, p.span, p.seq], slots[p.index], `同列数缩放后第 ${p.index} 张保持原列位`);
    assert.equal(p.width, p.span * state.itemWidth + (p.span - 1) * state.layoutGap);
    assert.equal(p.imageHeight, estimateImageHeight(p.entry, p.width, p.span));
    assert.equal(state.placementOrder[p.seq], p.index);
  }
  checkGeometry('同列数缩放收尾');

  // 停拖前列表可能被等长搜索结果替换；旧列位不能复活已退出的条目。
  state.list = [...state.list];
  state.list[0] = landscape('replacement');
  computeLayout({ resizeInPlace: true });
  assert.equal(state.placements[0].entry, state.list[0]);
  assert.equal(state.placements[0].span, 2, '新首卡是横图，需按新列表分配跨度');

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

  // 等待补平的横图最后退回单列；它在列表中排得靠前，实际却在同列另一张卡的下方。
  masonry.clientWidth = 730;
  state.list = [194, 149, 125, 151, 129, 118, 150, 45, 132, 97, 136, 117, 123].map((imageHeight, i) =>
    ({ id: String(i), title: 'x', tags: 'tag', image: 'x', imageWidth: 100, imageHeight }));
  computeLayout();
  const deferred = state.placements[7];
  const earlier = state.placements[9];
  assert.equal(state.layoutSpans, false);
  assert.equal(deferred.col, earlier.col);
  assert.ok(deferred.seq > earlier.seq);
  const originalTop = deferred.top;
  applyCardHeightChanges([{ placement: earlier, nextHeight: earlier.height + 53 }]);
  assert.equal(deferred.top, originalTop + 53, '校高按实际列内顺序平移后继卡');
  checkGeometry('退回单列后校高');

  // 整页都是宽卡：各种列数都铺得满，不会只剩中间一条，也不会有一列一路空到底。
  {
    const filled = () => {
      const used = state.placements.reduce((sum, p) => sum + p.span * (p.height + state.layoutGap), 0);
      return used / (state.colN * parseFloat(masonry.style.height));
    };
    const pair = i => ({ id: `t-${i}`, title: '两张', tags: 'tag', image: `t-${i}-0.webp`, imageWidth: 832, imageHeight: 1216,
      images: [0, 1].map(k => ({ path: `t-${i}-${k}.webp`, width: k ? 1216 : 832, height: k ? 832 : 1216 })) });
    const mixed = 'lllpllpplllllplllpll';
    const lists = {
      横图: i => landscape(i), 并排: pair,
      横图居多: i => (mixed[i % mixed.length] === 'l' ? landscape(i) : portrait(i)),
    };
    for (const width of [600, 800, 1140, 1330, 1700]) {
      masonry.clientWidth = width;
      for (const [name, make] of Object.entries(lists)) {
        state.list = Array.from({ length: 120 }, (_, i) => make(i));
        computeLayout();
        checkGeometry(`${name} ${state.colN} 列`);
        assert.ok(filled() > 0.93, `${name} ${state.colN} 列铺满（实测 ${filled().toFixed(2)}）`);
        // 开头先排好、其余后台补上时，前面的卡不挪位置
        const whole = geometry();
        state.list = state.list.slice(0, 48);
        computeLayout();
        assert.deepEqual(geometry().slice(0, 40), whole.slice(0, 40), `${name} ${state.colN} 列：后面接上词条不改动前面`);
      }
      state.list = [pair(0)];
      computeLayout();
      const { tiles } = state.placements[0];
      assert.equal(tiles.length, 2);
      assert.ok(Math.abs(tiles[1].left + tiles[1].width - 100) < 0.01, '两块铺满整张卡');
    }
  }

  document.querySelector = originalQuery;
  if (saved.innerWidth === undefined) delete window.innerWidth;
  else window.innerWidth = saved.innerWidth;
  state.density = saved.density;
  state.list = saved.list;
  state.placements = [];
  state.placementOrder = [];
  state.layoutSpans = false;
}

// 非回顶重建不得先将 #masonry 归零导致浏览器把 scrollY 钳回顶部；带 preserveAnchor 时按阅读线词条保位。
{
  const saved = {
    query: document.querySelector,
    getComputedStyle: globalThis.getComputedStyle,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollY: window.scrollY,
    scrollTo: window.scrollTo,
    scrollHeight: document.documentElement.scrollHeight,
    codex: state.codex,
    list: state.list,
    placements: state.placements,
    density: state.density,
  };
  let heightPx = 0;
  let widthReadsAtZero = 0;
  const scrollCalls = [];
  const baseTop = 200;
  const makeStubCard = () => {
    const props = new Map();
    const classes = new Set();
    const children = new Map();
    const node = {
      tagName: 'ARTICLE',
      dataset: {},
      hidden: false,
      isConnected: true,
      scrollHeight: 20,
      style: {
        setProperty: (k, v) => props.set(k, v),
        getPropertyValue: k => props.get(k) || '',
        removeProperty: k => props.delete(k),
      },
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: name => classes.has(name),
        toggle(name, force) {
          const on = force ?? !classes.has(name);
          if (on) classes.add(name);
          else classes.delete(name);
          return on;
        },
      },
      setAttribute() {},
      removeAttribute() {},
      getAttribute: () => null,
      append() {},
      prepend() {},
      before() {},
      remove() { node.isConnected = false; },
      querySelector(selector) {
        if (!children.has(selector)) children.set(selector, makeStubCard());
        return children.get(selector);
      },
      cloneNode: () => makeStubCard(),
    };
    return node;
  };
  const cardTpl = { content: { firstElementChild: makeStubCard() } };
  const masonry = {
    innerHTML: '',
    children: [],
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    querySelectorAll: () => [],
    appendChild(child) { this.children.push(child); return child; },
    insertBefore(child, next) {
      assert.ok(this.children.includes(next));
      assert.ok(!this.children.includes(child), '补屏外卡不得移动已挂载的卡片');
      this.children.splice(this.children.indexOf(next), 0, child);
      return child;
    },
    get clientWidth() {
      // 模拟浏览器读 clientWidth 触发同步回流时，按当前高度把 scrollY 钳回可滚范围。
      const docHeight = baseTop + heightPx;
      const maxScroll = Math.max(0, docHeight - window.innerHeight);
      if (heightPx === 0) widthReadsAtZero += 1;
      if (window.scrollY > maxScroll) window.scrollY = maxScroll;
      return window.innerWidth <= 600 ? window.innerWidth - 16 : 1000;
    },
    get offsetHeight() { return heightPx; },
    getBoundingClientRect: () => ({ top: baseTop - window.scrollY }),
    style: {
      set height(value) {
        heightPx = parseFloat(value) || 0;
        document.documentElement.scrollHeight = baseTop + heightPx;
      },
      get height() { return `${heightPx}px`; },
    },
  };
  document.querySelector = selector => {
    if (selector === '#cardTpl') return cardTpl;
    if (['#masonry', '#main'].includes(selector)) return masonry;
    return null;
  };
  globalThis.getComputedStyle = el => ({ display: 'block', height: el?.style?.height || '80px' });
  window.innerWidth = 1280;
  window.innerHeight = 800;
  window.scrollTo = opts => {
    const top = typeof opts === 'object' ? opts.top : Number(opts) || 0;
    scrollCalls.push(opts);
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollY = Math.max(0, Math.min(top, maxScroll));
  };
  state.codex = { id: 'community', type: 'pack' };
  state.density = 'standard';
  state.nodes.clear();
  try {
    state.list = Array.from({ length: 40 }, (_, i) => ({
      id: `item-${i}`, title: `作品 ${i}`, path: ['插画'], image: `i-${i}.webp`, imageWidth: 800, imageHeight: 1200, tags: '1girl',
    }));
    computeLayout();
    assert.ok(heightPx > 3000, '夹具应足够高以容纳 2200px 滚动');

    window.scrollY = 2200;
    widthReadsAtZero = 0;
    scrollCalls.length = 0;
    renderList({ resetScroll: false, transition: 'none' });
    assert.equal(widthReadsAtZero, 0, '非回顶重建不得在读取 clientWidth 前把容器高度清零');
    assert.equal(window.scrollY, 2200, '非回顶重建应保持原滚动位置，不得跳回顶部');
    assert.ok([...state.nodes.keys()].some(index => index >= 20), '重建后仍应挂载当前滚动深度附近的卡片');

    // Chrome 触屏几次跨宽度后可能在派发 resize 之前把滚动位置挪到横幅。
    window.scrollY = 156;
    window.innerWidth = 1290;
    scheduleRelayout();
    assert.equal(window.scrollY, 2200, '宽度变化失去阅读卡时先找回上一帧的瀑布流位置');
    updateVirtualCards();
    window.scrollY = 150;
    scheduleRelayout();
    assert.equal(window.scrollY, 150, '同宽滚动不得被拦截');
    window.scrollY = 0;
    window.innerWidth = 1280;
    scheduleRelayout();
    assert.equal(window.scrollY, 0, '显式回到顶部后改宽不得翻回旧卡');
    window.scrollY = 2200;
    updateVirtualCards();

    // 新作品插到顶部并带 preserveAnchor：滚动位置跟随原先正在看的作品向下平移。
    const anchorBefore = captureMasonryAnchor();
    assert.ok(anchorBefore);
    const beforePlacement = state.placements.find(p => p.entry.id === anchorBefore.entryId);
    state.list = [
      { id: 'brand-new-0', title: '新投稿 0', path: ['插画'], image: 'n0.webp', imageWidth: 800, imageHeight: 1200, tags: '1girl' },
      { id: 'brand-new-1', title: '新投稿 1', path: ['插画'], image: 'n1.webp', imageWidth: 800, imageHeight: 1200, tags: '1girl' },
      { id: 'brand-new-2', title: '新投稿 2', path: ['插画'], image: 'n2.webp', imageWidth: 800, imageHeight: 1200, tags: '1girl' },
      { id: 'brand-new-3', title: '新投稿 3', path: ['插画'], image: 'n3.webp', imageWidth: 800, imageHeight: 1200, tags: '1girl' },
      ...state.list,
    ];
    renderList({ resetScroll: false, transition: 'none', preserveAnchor: true });
    const afterPlacement = state.placements.find(p => p.entry.id === anchorBefore.entryId);
    assert.ok(afterPlacement.top > beforePlacement.top, '顶部新增一行后锚点卡片下移');
    assert.ok(Math.abs(window.scrollY - (2200 + (afterPlacement.top - beforePlacement.top))) <= 2, '带 preserveAnchor 重建应锚定原阅读卡片');

    // 锚点卡片被删时退回保留原 scrollY，不跳到 0。
    const scrollBeforeRemove = window.scrollY;
    state.list = state.list.filter(item => item.id !== anchorBefore.entryId);
    renderList({ resetScroll: false, transition: 'none', preserveAnchor: true });
    assert.equal(window.scrollY, scrollBeforeRemove, '锚点消失时保持原滚动深度');

    // 显式 resetScroll: true 仍按原约定回到顶部。
    renderList({ resetScroll: true, transition: 'none' });
    assert.equal(window.scrollY, 0, '显式 resetScroll: true 必须回到顶部');

    // 人已在页首，即使阅读线落进卡片区，也要留在这里看到新增首排。
    const topAnchor = captureMasonryAnchor();
    assert.ok(topAnchor, '页首夹具的阅读线必须落在卡片区');
    const oldTop = state.placements.find(p => p.entry.id === topAnchor.entryId).top;
    const newestRow = state.list.slice(0, state.colN).map((entry, i) => ({ ...entry, id: `page-top-${i}` }));
    state.list = [...newestRow, ...state.list];
    renderList({ preserveAnchor: true });
    assert.ok(state.placements.find(p => p.entry.id === topAnchor.entryId).top > oldTop, '新增首排必须把旧锚点卡片推低');
    assert.equal(window.scrollY, 0, '页首刷新后必须停在顶部，展示新增首排');

    // 按列二分的挂载范围必须等于逐条扫描。包含跨列等位、反向滚动和滚动中校高。
    for (const wide of [false, true]) {
      clearMasonry();
      state.list = Array.from({ length: 1600 }, (_, i) => ({
        id: `range-${i}`, title: `作品 ${i}`, path: ['插画'], image: `r${i}.webp`,
        imageWidth: wide && i % 5 === 1 ? 1800 : 800, imageHeight: i % 3 ? 1100 : 850, tags: '1girl',
      }));
      computeLayout();
      assert.equal(state.layoutSpans, wide);
      for (const depth of [0, .15, .56, .98, 1, .64, .001, .32, 0]) {
        const p = state.placements[Math.floor(depth * (state.list.length - 1))];
        applyCardHeightChanges([{ placement: p, nextHeight: p.height + 63 }]);
        window.scrollTo({ top: depth * heightPx });
        const view = masonryViewport(masonry);
        const start = Math.max(0, view.top - view.viewportHeight * VIRTUAL_BUFFER_UP);
        const end = view.top + view.viewportHeight * (1 + VIRTUAL_BUFFER_DOWN);
        const expected = state.placements.filter(item => item.top + item.height >= start && item.top <= end);
        updateVirtualCards();
        assert.deepEqual([...state.nodes.keys()].sort((a, b) => a - b), expected.map(item => item.index));
        assert.equal(heightPx, Math.ceil(Math.max(...state.placements.map(item => item.top + item.height))));
      }
    }

    // 手机首批必须覆盖进场带。快滑跨过尚未补齐的预建带、折返或清空后重建也不能露白。
    window.innerWidth = 390;
    for (const density of ['standard', 'compact']) {
      state.density = density;
      state.list = state.list.slice(0, 400);
      renderList({ resetScroll: true });
      assert.equal(state.placements.length, 400);
      const assertVisible = () => {
        const view = masonryViewport(masonry);
        const margin = Math.min(120, view.viewportHeight * .15);
        for (const p of state.placements) {
          if (p.top + p.height >= view.top - margin && p.top <= view.top + view.viewportHeight + margin) {
            assert.ok(state.nodes.has(p.index), '进场带不能等待补帧 ' + p.index);
          }
        }
        return state.placements.filter(p => p.top + p.height >= Math.max(0, view.top - view.viewportHeight * VIRTUAL_BUFFER_UP)
          && p.top <= view.top + view.viewportHeight * (1 + VIRTUAL_BUFFER_DOWN));
      };
      assert.ok(state.nodes.size < assertVisible().length, '首帧不必建完屏外缓冲');
      for (const top of [680, 760, 6200, 5600, 12400, 0]) {
        window.scrollTo({ top });
        updateVirtualCards();
        assertVisible();
      }
      for (let i = 0; i < 20; i++) updateVirtualCards();
      assert.deepEqual([...state.nodes.keys()].sort((a, b) => a - b), assertVisible().map(p => p.index));
      renderList({ resetScroll: true, initialEntry: state.list[199].id });
      assert.ok(state.nodes.has(199), '深链先定位再一次性建齐缓冲');
      assert.ok(assertVisible().every(p => state.nodes.has(p.index)), '深链不可分批');
      updateVirtualCards();
      assert.equal(state.nodes.size, assertVisible().length, '校高后移除多余的边缘卡');
      window.scrollTo({ top: 0 });
      renderList({ deferBuffer: true });
      assert.ok(state.nodes.has(0) && state.nodes.size < 15, '大批云同步后先挂载首排');
      window.scrollTo({ top: 7200 });
      updateVirtualCards();
      assertVisible();
      for (let i = 0; i < 24; i++) updateVirtualCards();
      assert.deepEqual([...state.nodes.keys()].sort((a, b) => a - b), assertVisible().map(p => p.index),
        '补卡中滚动不能丢失新视口或留下旧缓冲');
    }
    // 不同列的高度可能交错，先进入视口的卡片不一定排在后补的屏外卡之前。
    window.innerHeight = 844;
    state.codex = { id: 'test' };
    state.density = 'compact';
    state.list = Array.from({ length: 50 }, (_, i) => ({
      id: 'photo-' + i, title: '图片', tags: '', image: i + '.webp', path: ['照片'],
      imageWidth: 1000, imageHeight: i === 14 ? 570 : 1200,
    }));
    masonry.children = [];
    renderList({ resetScroll: true });
    for (let i = 0; i < 15; i++) updateVirtualCards();
    const live = masonry.children.filter(node => node === state.nodes.get(Number(node.dataset.index)));
    assert.ok(live.length > 15);
    assert.deepEqual(live.map(n => Number(n.dataset.index)), [...state.nodes.keys()].sort((a,b) => a-b),
      '分帧后键盘导航和读屏顺序仍应与原列表相同');
  } finally {
    clearMasonry();
    cardImageQueue.clear();
    document.querySelector = saved.query;
    globalThis.getComputedStyle = saved.getComputedStyle;
    if (saved.innerWidth === undefined) delete window.innerWidth;
    else window.innerWidth = saved.innerWidth;
    window.innerHeight = saved.innerHeight;
    window.scrollY = saved.scrollY;
    if (saved.scrollTo === undefined) delete window.scrollTo;
    else window.scrollTo = saved.scrollTo;
    document.documentElement.scrollHeight = saved.scrollHeight;
    state.codex = saved.codex;
    state.list = saved.list;
    state.placements = saved.placements;
    state.nodes.clear();
    state.density = saved.density;
  }
}

// 社区多图套图 B+C：桌面 ≥3 列且非紧凑下 ≥4 图跨两列画报卡；2–3 图、紧凑与手机双列回落单列迷你副图条（手机 2–3 格、桌面 2–4 格）。
{
  const savedDensity = state.density;
  const savedWidth = window.innerWidth;
  const makeSet = (n, extra = {}) => ({
    id: `hub-set-${n}`,
    communityId: `hub-set-${n}`,
    title: `套图 ${n}`,
    image: 'img1.webp',
    imageWidth: 832,
    imageHeight: 1216,
    images: Array.from({ length: n }, (_, i) => ({ path: `img${i + 1}.webp`, width: 832, height: 1216 })),
    ...extra,
  });
  try {
    window.innerWidth = 1440;
    state.density = 'standard';
    const set2 = makeSet(2);
    const set3 = makeSet(3);
    const set4 = makeSet(4);
    const set7 = makeSet(7);
    const ordinary4 = { ...set4, communityId: undefined };

    assert.equal(isCommunityHeroEligible(set4, 3), true, '桌面 ≥3 列、≥4 图的社区套图满足跨两列画报卡门槛');
    assert.equal(cardSpan(set4, 3), 2);
    assert.equal(cardSpan(set3, 4), 1, '3 图竖图套图不跨两列，保持方案 B 副图条');
    assert.equal(cardSpan(set2, 4), 1, '2 图竖图套图不跨两列');
    assert.equal(cardSpan(set4, 2), 1, '2 列窄屏 / 手机双列下 ≥4 图不跨两列，保持方案 B');
    assert.equal(cardSpan(ordinary4, 4), 1, '普通法典多图词条不触发社区跨列画报卡');

    assert.equal(isCommunityHeroPlacement(set4, 2), true);
    assert.equal(isCommunityHeroPlacement(set4, 1), false);
    assert.equal(estimateImageHeight(set4, 520, 2), Math.round(520 * 0.56), '跨两列画报卡高度按 0.56 比例估高');
    assert.equal(estimateCommunityMultiStripHeight(set4, 2), 0, '跨两列画报卡副图在右侧，不叠加底条高度');
    assert.equal(estimateCommunityMultiStripHeight(set4, 1), 53, '退回单列的 ≥4 图套图叠加桌面副图条高度');
    assert.equal(estimateCommunityMultiStripHeight(set3, 1), 53, '桌面 2–3 图套图叠加副图条高度');

    // 桌面紧凑密度同样启用完整 B+C：≥4 图跨两列画报卡，2–3 图与回落单列叠加 43px 精简副图条（最多 3 格）。
    state.density = 'compact';
    assert.equal(cardSpan(set4, 5), 2, '桌面紧凑密度 ≥3 列下 ≥4 图同样跨两列');
    const communityCard = makeSet(1, { title: '海天冷光', author: '夕蓝', communityFeatures: { likes: true },
      workStats: { views: 128, copies: 16 } });
    const compactBody = width => estimateBodyMetrics(communityCard, width).height;
    assert.equal(compactBody(180), 75, '窄卡仅留作者和统计两行，点赞不另占行');
    assert.equal(compactBody(243), compactBody(180));
    assert.equal(compactBody(244), compactBody(180) - 4, '内容宽度达到 224px 时底栏并为一行');
    assert.equal(estimateBodyMetrics({ ...communityCard, workStats: null }, 180).height, compactBody(244),
      '读取不到统计时不留空行');
    assert.equal(isCommunityHeroPlacement(set4, 2), true);
    assert.equal(estimateImageHeight(set4, 380, 2), 250, '桌面紧凑画报卡保底 250px，避免竖图封面过扁');
    assert.equal(estimateCommunityMultiStripHeight(set4, 2), 0);
    assert.equal(estimateCommunityMultiStripHeight(set3, 1), 43, '桌面紧凑单列套图叠加 43px 精简副图条高度');
    assert.equal(estimateCommunityMultiStripHeight(set4, 1), 43, '桌面紧凑回落单列的 ≥4 图套图叠加 43px 副图条高度');
    assert.deepEqual(communityMultiThumbSlots(set7, { hero: false, mobile: false, compact: true }).items.map(s => s.index), [0, 1, 2]);
    assert.equal(communityMultiThumbSlots(set7, { hero: false, mobile: false, compact: true }).overflow, 4, '桌面紧凑单列最多 3 格，7 图余 +4');

    // 手机宽度下：标准档不跨列、叠加 45px 迷你副图条；手机紧凑（三列图墙）继续收起副图条。
    window.innerWidth = 375;
    assert.equal(cardSpan(set4, 3), 1, '手机紧凑三列图墙不跨两列');
    assert.equal(compactBody(115), 66, '手机三列下紧凑卡的标题、作者和互动数据不空出多余行');
    assert.equal(isCommunityHeroPlacement(set4, 2), false);
    assert.equal(estimateCommunityMultiStripHeight(set4, 1), 0, '手机紧凑三列图墙收起副图条');
    assert.equal(estimateCommunityMultiStripHeight(set3, 1), 0);
    state.density = 'standard';
    assert.equal(cardSpan(set4, 2), 1);
    assert.equal(estimateCommunityMultiStripHeight(set4, 1), 45, '手机标准档套图叠加 45px 迷你副图条高度');

    // 槽位切分：画报卡右侧去重封面取 3 张；桌面副图条 2–4 格；手机副图条 2–3 格；自定义 coverIndex 时必露封面。
    assert.deepEqual(communityMultiThumbSlots(set7, { hero: true }).items.map(s => s.index), [1, 2, 3]);
    assert.equal(communityMultiThumbSlots(set7, { hero: true }).overflow, 3, '7 图画报卡左 1 右 3，余 +3');
    assert.deepEqual(communityMultiThumbSlots(set7, { hero: false, mobile: false }).items.map(s => s.index), [0, 1, 2, 3]);
    assert.equal(communityMultiThumbSlots(set7, { hero: false, mobile: false }).overflow, 3);
    assert.deepEqual(communityMultiThumbSlots(set7, { hero: false, mobile: true }).items.map(s => s.index), [0, 1, 2]);
    assert.equal(communityMultiThumbSlots(set7, { hero: false, mobile: true }).overflow, 4, '手机端最多 3 格，7 图余 +4');
    assert.deepEqual(communityMultiThumbSlots(set2, { hero: false, mobile: true }).items.map(s => s.index), [0, 1]);
    const customCover = makeSet(5, { coverIndex: 4 });
    assert.deepEqual(communityMultiThumbSlots(customCover, { hero: true }).items.map(s => s.index), [0, 1, 2]);
    assert.equal(communityMultiThumbSlots(customCover, { hero: true }).overflow, 1);
    assert.deepEqual(communityMultiThumbSlots(customCover, { hero: false, mobile: true }).items.map(s => s.index), [4, 0, 1]);
  } finally {
    state.density = savedDensity;
    if (savedWidth === undefined) delete window.innerWidth;
    else window.innerWidth = savedWidth;
  }
}

console.log('masonry viewport and mobile density regressions: PASS');

// Test document only. Never log a URL, keyword, entry, or response body.
if (location.hostname === 'atlas.localhost') {
  const p = window.__weakProfile;
  const lab = window.__lab;
  const now = () => Math.round(performance.now());
  const first = selector => document.querySelector(selector);
  const fetchLocal = window.fetch;
  const transfers = [];
  const isShard = name => name.startsWith('tag_zh/search-v1/');
  const category = name => isShard(name) ? 'zh' : name;
  const key = path => p.objects[path] || path.split('/').pop();
  let site = false;
  let t0;
  let abortTest = '';
  const held = [];
  document.addEventListener('codex:loaded', e => {
    const book = e.detail.codex;
    site = book.view === 'site-search';
    if (book.id === p.book && book._head) p.head = true;
  });
  window.fetch = async (input, options = {}) => {
    const url = new URL(input?.url || input, location.href);
    if (url.pathname.startsWith('/api/')) return fetchLocal(input, options);
    if (![location.origin, p.media].includes(url.origin)) throw Error('Non-local request');
    const file = p.objects[url.pathname];
    if (!file) return fetchLocal(input, options);
    const row = { file: category(file), start: now() };
    transfers.push(row);
    if (abortTest === 'queue' && isShard(file)) {
      await new Promise(resolve => held.push(resolve));
    }
    if ((abortTest === 'zh' && isShard(file)) || (abortTest === 'book' && file === p.failBook)) {
      row.fail = true;
      throw new TypeError('Local fault injection');
    }
    options.signal?.addEventListener('abort', () => { row.abort = now(); }, { once: true });
    const r = await fetchLocal(input, options);
    row.headers = now();
    row.status = r.status;
    return r;
  };
  const count = () => Number(first('#resultInfo .result-count b')?.textContent || first('#resultInfo b')?.textContent || 0);
  const state = () => {
    if (!site) return 'waiting';
    const status = first('#searchStatus');
    if (status?.hidden && count() && first('#masonry .card:not(.card-retiring)')) return 'complete';
    if (!status?.hidden && status?.querySelector('button') && !first('#searchStatusLive .ui-loader')) return 'partial';
    return 'waiting';
  };
  window.weak = {
    fault(name) { abortTest = name; },
    held: () => held.length,
    resume() { abortTest = ''; held.splice(0).forEach(resolve => resolve()); },
    type(text) {
      const el = first('#search');
      el.value = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    },
    start() {
      t0 = now();
      lab.query('女孩');
      const watch = () => {
        const elapsed = now() - t0;
        if (elapsed > 125000 || p.finished) return;
        const s = state();
        if (s !== 'waiting') {
          p.outcome = s;
          p.end = elapsed;
          p.finished = true;
        } else requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    },
    state, count,
    retry() {
      const button = [...document.querySelectorAll('#searchStatusActions button')].find(b => b.textContent === '重新加载');
      if (!button) throw Error('No book retry');
      button.click();
    },
    requests() { return transfers.map(row => row.file); },
    summary() {
      const all = performance.getEntriesByType('resource');
      const resources = all.filter(t => p.objects[new URL(t.name).pathname] || t.name.endsWith('/' + p.main));
      const rows = resources.map(t => ({
        file: category(key(new URL(t.name).pathname)), media: new URL(t.name).origin === p.media,
        start: Math.round(t.startTime), headers: Math.round(t.responseStart),
        end: Math.round(t.responseEnd), bytes: t.encodedBodySize, network: t.transferSize, protocol: t.nextHopProtocol,
      }));
      const main = rows.find(t => t.file === p.main);
      const head = rows.find(t => t.file === 'heads/' + p.book + '.json');
      const full = rows.find(t => t.file === p.book + '.json');
      const zh = rows.filter(t => t.file === 'zh' && t.bytes > 0);
      const metrics = { ...lab.timings, script: main?.end, head: head?.end, bookStart: full?.start,
        peak: Math.max(0, ...lab.tasks) };
      if (t0) {
        const during = all.filter(t => t.initiatorType === 'img' && t.startTime >= t0
          && t.responseEnd <= t0 + p.end && t.encodedBodySize);
        p.searchImages = {count: during.length, bytes: during.reduce((n, t) => n + t.encodedBodySize, 0)};
        // The original probe only waits 90s. A full search can legitimately take longer.
        delete metrics.site_full;
        if (p.outcome === 'complete') metrics.site_full = p.end;
        if (zh.length) metrics.zh = zh[0].end - zh[0].start;
      } else {
        const images = [...document.querySelectorAll('#masonry .card:not(.card-retiring) .card-img')].filter(i => {
          const r = i.getBoundingClientRect();
          return r.bottom > 0 && r.top < innerHeight && r.width && r.height;
        });
        const visible = images.map(i => all.find(t => t.name === (i.currentSrc || i.src))).filter(t => t?.responseEnd);
        if (visible.length && visible.length === images.length) metrics.allImages = Math.round(Math.max(...visible.map(t => t.responseEnd)));
        p.visible = { count: images.length, recorded: visible.length, bytes: visible.reduce((n,t) => n + t.encodedBodySize, 0) };
      }
      return { metrics, rows, transfers, samples: lab.samples, errors: lab.errors, events: p.events, visible: p.visible, searchImages: p.searchImages,
        usedHead: !!p.head, cached: main?.network === 0, site, outcome: site ? state() : null,
        initialOutcome: p.outcome, settled: p.end, hits: site ? count() : null,
        searchAt: t0, version: first('meta[name=site-version]')?.content, nav: performance.getEntriesByType('navigation')[0].nextHopProtocol };
    },
  };
}

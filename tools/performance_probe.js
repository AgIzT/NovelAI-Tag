// 仅由 verify_performance.py 注入隔离浏览器。固定动作和计时数据不进入站点脚本。
if (location.hostname === '127.0.0.1' || location.hostname === 'atlas.localhost') {
  const profile = window.__weakProfile;
  const firstBook = profile?.book || 'suozhang';
  const $ = selector => document.querySelector(selector);
  const now = () => performance.now();
  const lab = window.__lab = { timings: {}, tasks: [], errors: 0, samples: [], requests: 0, data: {}, screen: '' };
  performance.setResourceTimingBufferSize(2000);
  localStorage.setItem('fadian-onboarding-v1-done', '1');
  localStorage.setItem('fadian-resume-prompt-dismissed-v1', '1');
  localStorage.setItem('fadian-density', 'compact');
  localStorage.setItem('fadian-nsfw-ok', '0');
  localStorage.setItem('fadian-search-scope', 'site');
  localStorage.setItem('fadian-sidebar', 'closed');
  localStorage.setItem('fadian-favs', JSON.stringify(/* LOCAL_KEYS */[]));
  // 让本次测量可复现。首次配置请求一发出就还原，测试不需要线上开关。
  const nativeRandom = Math.random;
  Math.random = () => .025;
  const nativeFetch = window.fetch;
  window.fetch = async function (input, options) {
    const url = new URL(input?.url || input, location.href);
    if (url.origin === location.origin && url.pathname === '/api/site-metrics') {
      Math.random = nativeRandom;
      if (options.method === 'POST') {
        lab.requests++;
        const batch = JSON.parse(options.body);
        if (options.credentials !== 'omit' || options.referrerPolicy !== 'no-referrer' || batch.events.length > 16) lab.errors++;
        for (const e of batch.events) {
          if (e.name.startsWith('perf2_')) lab.samples.push([e.name.slice(6), e.detail]);
          else if (profile && (e.name === 'diag1' || e.name === 'frontend_error')) profile.events.push([e.name, e.detail]);
        }
      }
      return Response.json({enabled: true, performance: 1, accepted: true},
        profile ? { headers: { 'x-atlas-diagnostics': profile.version } } : {});
    }
    if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/community') return Response.json({available:true,entries:[],items:[],nsfwZone:false});
      return Response.json({ enabled:false, available:false, user:null },{status:503});
    }
    return nativeFetch.call(this, input, options);
  };
  // 在隔离页面主动清空 15 秒队列，避免把采样等待算入下一段操作。
  lab.drain = async () => {
    for (let i = 0; i < 3; i++) {
      Object.defineProperty(document, 'visibilityState', { configurable:true, value:'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  };
  window.addEventListener('error', () => { lab.errors++; });
  window.addEventListener('unhandledrejection', () => { lab.errors++; });
  const observer = new PerformanceObserver(list => {
    for (const e of list.getEntries()) lab.tasks.push(Math.round(e.duration));
  });
  observer.observe({type:'longtask', buffered:true});
  const visible = () => {
    const grid = $('#masonry');
    if (!grid || grid.inert || grid.classList.contains('is-filtering') || $('#skeletonGrid')?.hidden === false) return false;
    if (document.documentElement.classList.contains('intro-arm') && !$('#introStage')?.classList.contains('is-opening')) return false;
    return !!grid.querySelector('.card:not(.card-retiring)');
  };
  const image = () => [...document.querySelectorAll('#masonry .card:not(.card-retiring) .card-img.is-loaded')].some(img => {
    const rect = img.getBoundingClientRect();
    return img.complete && img.naturalWidth > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.width > 0 &&
      img.checkVisibility({opacityProperty:true, visibilityProperty:true});
  });
  const mark = (key, start) => { lab.timings[key] ??= Math.round(now() - start); };
  function watch(prefix, start) {
    const frame = () => {
      if (prefix !== lab.phase || now() - start > 100000) return;
      if (lab.loaded && visible()) {
        mark(prefix + '_ready',start);
        if (lab.full) mark(prefix + '_full',start);
        if (!lab.timings[prefix + '_image'] && image()) mark(prefix + '_image',start);
        if (lab.full && lab.timings[prefix + '_image']) return;
      }
      requestAnimationFrame(frame);
    };
    lab.phase = prefix;
    lab.loaded = false;
    lab.full = false;
    requestAnimationFrame(frame);
  }
  watch('boot',0);
  document.addEventListener('codex:loaded', event => {
    const c = event.detail.codex;
    if (c.view === 'favorites' && lab.phase === 'fav') {
      lab.loaded = true;
      lab.data.fav = c.entries.length;
      return;
    }
    if (c.id !== firstBook && c.id !== 'raven_composition') return;
    if ((lab.phase === 'boot') !== (c.id === firstBook)) return;
    lab.loaded = true;
    lab.full = !c._head;
    if (lab.full) lab.data[lab.phase] = c.entries.length;
  });
  lab.switchBook = () => {
    const choice = $('#codexMenu .codex-item[data-id="raven_composition"]');
    if (!choice) throw Error('Missing test book');
    lab.choiceAt = now();
    watch('switch',lab.choiceAt);
    choice.click();
  };
  lab.favorites = () => {
    lab.phase = 'fav';
    lab.loaded = false;
    const t = now();
    $('#onlyFav').click();
    const frame = () => {
      if (lab.loaded && visible() && $('.favorite-library-card')) return mark('fav_ready',t);
      if (now() - t < 30000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  lab.scroll = () => new Promise(resolve => {
    const times = [];
    let last = now();
    const start = scrollY;
    const frame = () => {
      const t = now();
      if (times.length) times.push(t - last);
      else times.push(0);
      last = t;
      scrollBy(0, 75);
      if (times.length < 121) return requestAnimationFrame(frame);
      times.shift();
      times.sort((a,b) => a-b);
      lab.timings.scroll_p95 = +times[113].toFixed(1);
      lab.distance = Math.round(scrollY - start);
      const cards = [...document.querySelectorAll('#masonry .card')];
      lab.columns = new Set(cards.map(c => Math.round(c.getBoundingClientRect().left))).size;
      resolve(lab.distance);
    };
    requestAnimationFrame(frame);
  });
  lab.query = (text, warm = false) => {
    const input = $('#search');
    const t = now();
    const oldUrl = location.href;
    input.value = text;
    input.dispatchEvent(new InputEvent('input', { bubbles:true, data:text, inputType:'insertText' }));
    const key = text ? (warm ? 'site_warm' : 'site_first') : 'search_clear';
    const frame = () => {
      if (now() - t > 90000) return;
      if (location.href !== oldUrl && visible()) {
        mark(key,t);
        if (warm || !text) return;
        if ($('#searchStatus').hidden) return mark('site_full',t);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  // 仅本机回放保留固定测试书的分片传输分解，不输出 URL、请求参数或正文。
  function transfer() {
    const rows = performance.getEntriesByType('resource');
    const start = lab.choiceAt;
    if (!start) return {};
    const resources = {};
    for (const row of rows) {
      const path = new URL(row.name,location.href).pathname;
      if (!/^\/data\/(heads\/)?raven_composition\.json$/.test(path) || row.startTime < start) continue;
      resources[path.includes('/heads/') ? 'head' : 'whole'] = {
        start: Math.round(row.startTime - start), firstByte: Math.round(row.responseStart - start),
        end: Math.round(row.responseEnd - start), bytes: row.encodedBodySize,
      };
    }
    return resources;
  }
  lab.summary = () => ({
    timings: lab.timings, samples: lab.samples, requests: lab.requests, errors: lab.errors, data: lab.data,
    transfer: transfer(),
    peak: Math.max(0,...lab.tasks), blocks: lab.tasks.filter(x=>x>500).length,
    distance: lab.distance, columns: lab.columns, phase: lab.phase, loaded: lab.loaded, full: lab.full,
  });
}

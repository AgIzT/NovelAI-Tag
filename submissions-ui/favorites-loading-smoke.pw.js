// 在本机只读预览或本地发行包的静态站点运行。每例独立访客，禁止访问外部与业务 API。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('请先打开本机离线预览');
  const results = [];
  for (const part of ['back', 'batch', 'favorites', 'vue-runtime']) {
    const mobile = part === 'vue-runtime';
    const ctx = await page.context().browser().newContext({
      reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
    });
    const tab = await ctx.newPage(), errors = [], loads = [];
    tab.setDefaultTimeout(9000);
    tab.on('pageerror', error => errors.push(error.message));
    const delayed = part === 'back' || part === 'batch';
    const target = new RegExp('/(?:generated|dist)/' + (delayed ? 'favorites' : part) + '(-[0-9a-f]{8})?\\.js$');
    let requests = 0, failed = 0, offline = !delayed, release;
    const gate = new Promise(resolve => { release = resolve; });
    const check = (ok, why) => { if (!ok) throw Error(part + ' ' + why); };
    await ctx.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET' || url.pathname.startsWith('/api/')) return route.abort();
      if (/\/(generated|dist)\/(favorites|vue-runtime|account|composer|my-submissions)(-[0-9a-f]{8})?\.js$/.test(url.pathname)) {
        loads.push(url.pathname);
      }
      if (target.test(url.pathname)) {
        requests++;
        if (delayed) await gate;
        else if (offline) return route.abort('internetdisconnected');
      }
      return route.continue();
    });
    try {
      await tab.goto(origin + '/assets/favorites-library.css');
      const book = await tab.evaluate(async () => {
        const [{ id }] = await (await fetch('/data/codexes.json')).json();
        const { entries } = await (await fetch('/data/' + id + '.json')).json();
        localStorage.setItem('fadian-favs', JSON.stringify(entries.slice(0, 3).map(e => id + ':' + e.id)));
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-onboarding-v1', 'done');
        localStorage.setItem('fadian-resume-prompt', 'never');
        return id;
      });
      await tab.goto(origin + '/?c=' + book + '&fav=1');
      const entry = tab.locator('.favorite-organize-button').first();
      const open = async () => {
        if (mobile) return entry.tap();
        // 桌面展开夹栏时，鼠标走拖入，单张按钮保留给键盘。
        await tab.keyboard.press('Tab');
        await entry.focus();
        await entry.press('Space');
      };
      const mask = tab.locator('#favoritesOrganize.show');
      const identity = () => tab.evaluate(() => history.state?.id);
      await entry.waitFor({state: 'attached'});
      await tab.waitForFunction(() => !!history.state?.id);
      if (await tab.locator('.n5-notice-close').isVisible()) await tab.locator('.n5-notice-close').click();
      check(!loads.length, '浏览收藏墙不应加载 Vue 或面板 ' + loads);
      const id = await identity(), url = tab.url();
      if (part === 'batch') await tab.locator('.favorites-selection-toggle').click();
      else await open();
      if (delayed) {
        const surface = part === 'batch' ? tab.locator('#favoritesBatchBar') : mask;
        await surface.locator('.favorites-loading').waitFor();
        const response = tab.waitForResponse(target);
        await tab.goBack();
        await surface.waitFor({state: 'hidden'});
        check(await identity() === id && tab.url() === url, '等待期间返回离开收藏页');
        release();
        await (await response).finished();
        await tab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        check(!await mask.count() && !await tab.locator('#favoritesBatchBar').isVisible(), '过期响应重新打开了整理面板');
        await open();
      } else {
        const retry = mask.getByRole('button', {name:'重试', exact:true});
        await retry.waitFor();
        failed = requests;
        check(failed === 1 || (part === 'vue-runtime' && failed === 2), '离线请求异常 ' + failed);
        offline = false;
        await retry.click();
      }
      await mask.locator('[data-quick-pick]').first().waitFor();
      check(await mask.locator('[data-quick-pick]').count() === 5, '挂载缺失或重复');
      check(requests === failed + 1, '加载次数异常 ' + requests);
      check(!loads.some(path => /\/(account|composer|my-submissions)/.test(path)), '误载其他面板');
      await tab.goBack();
      await mask.waitFor({state:'hidden'});
      check(await identity() === id && tab.url() === url, '重试或再打开多占了历史记录');
      check(!errors.length, errors.join());
      results.push({ book, part, requests, mobile, loads });
    } finally { release(); await ctx.close(); }
  }
  return results;
}

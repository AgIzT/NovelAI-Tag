// 从 community_hub_preview 回环站点运行。合成两条可翻页图文，第二个同源标签页只写隔离上下文。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机演示库');
  const results = [];
  for (const mobile of [false, true]) {
    const ctx = await page.context().browser().newContext({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: mobile, hasTouch: mobile,
    });
    const tab = await ctx.newPage(), peer = await ctx.newPage(), errors = [];
    const check = (ok, reason) => { if (!ok) throw Error((mobile ? '手机' : '桌面') + ' ' + reason); };
    const click = selector => tab.locator(selector).first().click();
    const visible = selector => tab.locator(selector).first().waitFor();
    const gone = selector => tab.locator(selector).first().waitFor({ state: 'hidden' });
    const compose = selector => tab.locator(selector).first().dispatchEvent('keydown',
      { key: 'Escape', code: 'Escape', isComposing: true, bubbles: true, cancelable: true });
    const block = keys => peer.evaluate(keys => localStorage.setItem('fadian-content-blocking-v1', JSON.stringify({
      version: 1, enabled: true, words: [], entries: keys.map(k => ({ key: 'hub_demo:lamp-' + k, codexId: 'hub_demo', title: k })),
    })), keys);
    tab.setDefaultTimeout(8000);
    tab.on('pageerror', error => errors.push(error.message));
    await ctx.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET') return route.abort();
      if (url.pathname.endsWith('/hub_demo.json')) return route.fulfill({ json: {
        id: 'hub_demo', title: '演示法典', type: 'codex', entries: ['X', 'Y'].map(k => ({
          id: 'lamp-' + k, title: k, tags: k, rating: 'safe', path: ['场景'],
          image: 'demo.jpg', imageWidth: 600, imageHeight: 850, original: 'return.png',
        })),
      } });
      return route.continue();
    });
    try {
      await peer.goto(origin + '/assets/favorites-library.css');
      await peer.evaluate(() => {
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-onboarding-v1', 'done');
        localStorage.setItem('fadian-favorites-organize-guide-v1', '1');
        localStorage.setItem('fadian-resume-prompt', 'never');
      });
      await tab.goto(origin + '/?c=hub_demo');
      await visible('.card .card-img');
      if (!mobile) {
        await tab.locator('.card .card-img').first().hover();
        await click('.card .zoom-btn');
        await visible('#lightbox.is-open');
        await click('#favoriteLightbox');
        await visible('#favoriteLightbox[aria-pressed=true]');
        await click('#favoriteLightbox');
        await visible('#favoriteLightbox[aria-pressed=false]');
        await click('#lightboxNext');
        await tab.locator('#lightboxTitle').filter({ hasText: 'Y' }).waitFor();
        await click('#toast .toast-action');
        await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-favs-v2')).items.some(item => item.key === 'hub_demo:lamp-X'));
        check(await tab.locator('#favoriteLightbox').getAttribute('aria-pressed') === 'false', '撤销甲污染乙的星标');
        await click('#lightboxClose');
        await gone('#lightbox.is-open');
        await click('.card .fav-btn.on');
        await gone('.card .fav-btn.on');
      }
      await click('.card .fav-btn');
      await click('#toast .toast-action');
      await visible('#favoritesOrganize.show');
      await block(['X', 'Y']);
      await gone('#favoritesOrganize.show');
      await tab.waitForFunction(() => !history.state?.layers?.some(layer => layer.id === 'favoritesOrganize'));
      await block([]);
      await tab.waitForFunction(() => document.querySelectorAll('.card .fav-btn').length === 2);
      await click('.card .fav-btn:not(.on)');
      await tab.waitForFunction(() => document.querySelectorAll('.card .fav-btn.on').length === 2);
      await click('label:has(#onlyFav)');
      await visible('.favorite-library-card');
      if (mobile) await click('#menuBtn');
      for (const deleting of [false, true]) {
        await click('.favorites-folder-more');
        await click('#favoritesMenu [role="menuitem"]' + (deleting ? '.is-danger' : ':first-child'));
        const dialog = tab.locator('#favoritesDialog.show');
        await dialog.locator('[type=submit]').waitFor();
        if (!deleting) {
          await tab.locator('#favoritesFolderName').fill('本页输入');
          await compose('#favoritesFolderName');
          check(await dialog.isVisible(), '组字关闭收藏夹表单');
        }
        const latest = deleting ? '另一页再次改名' : '另一页改名';
        await peer.evaluate(name => {
          const value = JSON.parse(localStorage.getItem('fadian-favs-v2'));
          value.folders[0].name = name;
          localStorage.setItem('fadian-favs-v2', JSON.stringify(value));
        }, latest);
        await dialog.locator('[type=submit]').click();
        await dialog.locator('[role=alert]').filter({ hasText: latest }).waitFor();
        check(await peer.evaluate(name => JSON.parse(localStorage.getItem('fadian-favs-v2')).folders[0].name === name, latest), '旧确认覆盖夹名');
        if (!deleting) check(await tab.locator('#favoritesFolderName').inputValue() === '本页输入', '冲突丢失输入');
        await tab.keyboard.press('Escape');
        await gone('#favoritesDialog.show');
      }
      if (mobile) { await tab.goBack(); await gone('#favoritesDrawer.show'); }
      for (const method of ['Escape', 'click', 'back']) {
        await click('.favorites-selection-toggle');
        const done = tab.locator('[data-fav-batch="完成"]');
        await done.focus();
        if (method === 'Escape') await tab.keyboard.press('Escape');
        else if (method === 'click') await done.click();
        else await tab.goBack();
        await gone('#favoritesBatchBar');
        await tab.waitForFunction(() => document.activeElement.matches('.favorites-selection-toggle'));
      }
      await click('.favorites-selection-toggle');
      await click('[data-fav-batch="全选"]');
      await click('[data-fav-batch="加入收藏夹"]');
      await click('#favoritesOrganizeCreate');
      await tab.locator('#favoritesFolderName').fill('正在编辑');
      await block(['X']);
      await tab.locator('#favoritesOrganizeSubtitle').filter({ hasText: 'Y' }).waitFor({ state: 'attached' });
      check(await tab.locator('#favoritesFolderName').inputValue() === '正在编辑', '部分屏蔽清空输入');
      await block(['X', 'Y']);
      await gone('#favoritesDialog.show');
      await gone('#favoritesOrganize.show');
      await tab.waitForFunction(() => !history.state?.layers?.some(layer => ['favoritesDialog', 'favoritesOrganize'].includes(layer.id)));
      await block([]);
      await tab.goForward();
      check(!await tab.locator('#favoritesDialog.show,#favoritesOrganize.show').count(), '前进重新打开已失效目标');
      check(!errors.length, errors.join());
      results.push({ mobile, guarded: true, restoredFocus: 3 });
    } finally { await ctx.close(); }
  }
  return results;
}

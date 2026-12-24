// 不依赖源码模块单例。可复用在离线预览、合并版与本地发行包的静态站点。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机离线预览');
  const results = [];
  for (const mobile of [false, true]) {
    const ctx = await page.context().browser().newContext({
      reducedMotion: 'reduce', serviceWorkers: 'block', isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 320, height: 640 } : { width: 1366, height: 900 },
    });
    const tab = await ctx.newPage(), errors = [], scripts = [], peerScripts = [];
    tab.on('pageerror', error => errors.push(error.message));
    tab.setDefaultTimeout(8000);
    const hit = async selector => {
      const button = tab.locator(selector).first();
      if (mobile) await button.tap();
      else await button.click();
    };
    const check = (ok, why) => { if (!ok) throw Error((mobile ? '手机' : '桌面') + ' ' + why); };
    const key = value => tab.keyboard.press(value);
    const focus = async selector => {
      try { await tab.waitForFunction(s => document.activeElement.matches(s), selector, {timeout: 3000}); }
      catch { throw Error(selector + ' 应获焦，实际焦点在 ' + await tab.evaluate(() => document.activeElement.tagName + '#' + document.activeElement.id)); }
    };
    const memberships = count => tab.waitForFunction(n =>
      JSON.parse(localStorage.getItem('fadian-favs-v2')).memberships.length === n, count);
    const fits = async selector => {
      const box = await tab.locator(selector).boundingBox();
      check(box && box.x >= -1 && box.x + box.width <= tab.viewportSize().width + 1, '超出视口 ' + selector);
    };
    await ctx.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin || req.method() !== 'GET' || url.pathname.startsWith('/api/')) return route.abort();
      if (req.resourceType() === 'script' && /\/(generated|dist)\/(favorites|vue-runtime|account|composer|my-submissions)(-[0-9a-f]{8})?\.js$/.test(url.pathname)) {
        (req.frame() === tab.mainFrame() ? scripts : peerScripts).push(url.pathname);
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
      await tab.waitForFunction(() => document.querySelectorAll('.favorite-library-card').length === 3);
      if (await tab.locator('.n5-notice-close').isVisible()) await hit('.n5-notice-close');
      const menuItem = '#favoritesMenu:not([hidden]) [role=menuitem]';
      const name = tab.locator('#favoritesFolderName');
      if (mobile) await hit('#menuBtn');
      check(!scripts.length, '仅打开收藏夹栏就加载了面板');
      await hit('.favorites-folder-more');
      await focus(menuItem + ':first-child');
      await fits('#favoritesMenu');
      await key('End'); await focus(menuItem + ':last-child');
      await key('ArrowDown'); await focus(menuItem + ':first-child');
      await key('Escape'); await focus('.favorites-folder-more');
      await hit('.favorites-folder-more');
      await hit(menuItem);
      await name.waitFor();
      check(await name.inputValue() === '角色', '改名没有预填');
      await name.fill('画风');
      await hit('#favoritesDialog [type=submit]');
      await tab.getByText('已有同名收藏夹', { exact: true }).first().waitFor();
      await focus('#favoritesFolderName');
      await name.fill('测试夹');
      await hit('#favoritesDialog [type=submit]');
      await tab.locator('#favoritesDialog.show').waitFor({state:'hidden'});
      await tab.locator('.favorites-folder-more[aria-label="管理「测试夹」"]').waitFor();
      if (mobile) {
        await tab.goBack();
        await tab.locator('#favoritesDrawer.show').waitFor({state:'hidden'});
      }
      const single = tab.locator('.favorite-organize-button').first();
      if (mobile) await single.tap();
      else { await key('Tab'); await single.focus(); await key('Space'); }
      await tab.locator('[data-quick-pick]').filter({hasText:'测试夹'}).click();
      await memberships(1);
      await tab.locator('#favoritesOrganize.show').waitFor({state:'hidden'});
      await hit('.favorites-selection-toggle');
      await hit('[data-fav-batch="全选"]');
      await fits('#favoritesBatchBar');
      await hit('[data-fav-batch="加入收藏夹"]');
      const mixed = tab.locator('[data-folder-check][aria-checked=mixed]');
      await mixed.waitFor();
      check((await mixed.textContent()).includes('测试夹'), '半选夹不匹配');
      const folder = await mixed.getAttribute('data-folder-check');
      await mixed.click();
      await memberships(3);
      await tab.locator('[data-folder-check="' + folder + '"][aria-checked=true]').waitFor();
      await tab.goBack();
      await tab.locator('#favoritesOrganize.show').waitFor({state:'hidden'});
      await focus('[data-fav-batch="加入收藏夹"]');
      await hit('[data-fav-batch="取消收藏"]');
      await memberships(0);
      await hit('#toast .toast-action');
      await memberships(3);
      await tab.waitForFunction(() => document.querySelectorAll('.favorite-library-card').length === 3);
      await hit('[data-fav-batch="完成"]');
      await tab.locator('#favoritesBatchBar').waitFor({state:'hidden'});
      if (!mobile) {
        // 另一页删除正在用键盘操作的夹子时，当前整理弹窗必须保住焦点。
        await key('Tab'); await single.focus(); await key('Space');
        await hit('#favoritesOrganize .favorite-pick-more');
        const row = tab.locator('[data-folder-check="' + folder + '"]');
        await row.focus();
        const peer = await ctx.newPage();
        peer.on('pageerror', error => errors.push(error.message));
        peer.setDefaultTimeout(8000);
        await peer.goto(origin + '/?c=' + book + '&fav=1');
        if (await peer.locator('.n5-notice-close').isVisible()) await peer.locator('.n5-notice-close').click();
        await peer.locator('.favorites-folder-more[aria-label="管理「测试夹」"]').click();
        await peer.locator('#favoritesMenu .is-danger').click();
        await peer.locator('#favoritesDialog [type=submit]').click();
        await row.waitFor({state:'detached'});
        await tab.bringToFront();
        await focus('#favoritesOrganizeSearch');
        await peer.locator('#toast .toast-action').click();
        await memberships(3);
        await row.waitFor();
        await peer.close();
        check(peerScripts.length === 2 && peerScripts.every(s => scripts.includes(s)), '第二个标签页重复加载了面板');
        await key('Escape');
      }
      check(scripts.length === 2 && scripts.some(s => s.includes('/vue-runtime')), '脚本加载范围异常 ' + scripts);
      check(!errors.length, errors.join());
      results.push({ mobile, book, scripts, restored: 3 });
    } finally { await ctx.close(); }
  }
  return results;
}

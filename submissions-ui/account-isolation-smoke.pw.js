// 起始页为本机 community_hub_preview 的任意地址。每次新建隔离上下文，账号和同步接口全部由夹具响应。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机演示库');
  const results = [];
  for (const mobile of [false, true]) {
    const ctx = await page.context().browser().newContext({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      reducedMotion: 'reduce', serviceWorkers: 'block', hasTouch: mobile, isMobile: mobile,
    });
    const tab = await ctx.newPage(), errors = [], pushes = [];
    let who = 'A', offline = false;
    const resumed = Promise.withResolvers();
    let holdRead = false;
    const user = () => ({ id: 'demo-' + who, uid: who === 'A' ? 22 : 33, emailMasked: who + '***@example.com', profileRevision: 1 });
    const check = (ok, reason) => { if (!ok) throw Error((mobile ? '手机' : '桌面') + ' ' + reason); };
    tab.setDefaultTimeout(8000);
    tab.on('pageerror', error => errors.push(error.message));
    await ctx.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const ok = json => route.fulfill({ json: { ok: true, ...json } });
      const path = url.pathname;
      if (offline && (path.startsWith('/api/account/') || path.startsWith('/api/sync/'))) return route.abort();
      if (path === '/api/account/me') return who ? ok({ user: user() })
        : route.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } });
      if (path === '/api/account/login') { who = req.postDataJSON().email[0].toUpperCase(); return ok({ user: user() }); }
      if (path === '/api/account/code') return ok({ resendAfter: 1 });
      if (path === '/api/account/logout') { who = ''; return ok({}); }
      if (path === '/api/account/submissions') return ok({ userId: user().id, submissions: [] });
      if (path.startsWith('/api/sync/')) {
        const { ops = [] } = req.postDataJSON() || {};
        if (holdRead && path === '/api/sync/pull' && who === 'B') await resumed.promise;
        if (!who || req.headers()['x-expected-user-id'] !== user().id) errors.push('账号不符');
        if (ops.length) pushes.push({ who, ops });
        return ok({ userId: user().id, generation: 1, cursor: 0, more: false,
          results: ops.map(({ opId }) => ({ opId, status: 'applied', noteRev: 1 })) });
      }
      return req.method() === 'GET' ? route.continue() : route.abort();
    });
    const click = selector => tab.locator(selector).first().click();
    const modal = tab.locator('#accountDialog.show');
    const login = async name => {
      if (mobile) await click('#moreBtn');
      await click(mobile ? '[data-more="login"]' : '[data-login-pill]');
      await tab.locator('#accountEmailInput').fill(name + '@example.com');
      await click('[data-login-form] [data-send]');
      await tab.locator('.otp-cell').first().fill('123456');
    };
    const account = async () => {
      await click(mobile ? '#moreBtn' : '[data-account-btn]');
      await click(mobile ? '[data-more="account"]' : '[data-pop="account"]');
      await modal.locator('[data-tab="overview"]').waitFor();
    };
    const logout = async () => {
      await account();
      await click('[data-tab="security"]');
      await click('[data-logout]');
      await modal.waitFor({ state: 'hidden' });
      await tab.waitForFunction(() => !localStorage.getItem('fadian-account-hint'));
    };
    const read = () => tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-favs-v2')));
    try {
      await tab.goto(origin + '/assets/favorites-library.css');
      await tab.evaluate(onlyFolder => {
        const key = 'hub_demo:hub-demo-artist', folderId = 'fd_demo', when = '2026-12-21T00:00:00.000Z';
        localStorage.setItem('fadian-onboarding-v1', 'done');
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-favs-v2', JSON.stringify({
          format: 'novelai-tag-favorites-library', version: 2, libraryId: 'isolation', updatedAt: when,
          communityMigrated: true, migratedFrom: 'v1', presetsSeeded: 1,
          folders: [{ id: folderId, name: '收藏夹-A', createdAt: when, order: 0 }],
          items: onlyFolder ? [] : [{ key, note: '备注-A', addedAt: when }],
          memberships: onlyFolder ? [] : [{ itemKey: key, folderId, addedAt: when }],
        }));
      }, mobile);
      await tab.goto(origin + '/?c=hub_demo');
      await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
      await account();
      await modal.locator('[data-merge]').click();
      await modal.locator('#accountMergeTitle').waitFor();
      check(!pushes.length, '空云端首次关联未经同意上传');
      await modal.locator('[data-confirm]').click();
      await modal.waitFor({ state: 'hidden' });
      check(JSON.stringify(pushes).includes('收藏夹-A'), '明确确认后未上传');
      if (mobile) {
        await click('#moreBtn');
        await click('[data-more="sync"]');
        await tab.waitForFunction(() => document.querySelector('#moreMenu').hidden
          && !history.state?.layers?.some(layer => layer.id === 'more-menu'));
        await account();
        await tab.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        await tab.waitForFunction(() => document.activeElement.id === 'moreBtn');
      }
      await logout();
      check(!JSON.stringify(await read()).includes('收藏夹-A'), '退出后游客仍看到账号夹');
      await login('b');
      await modal.locator('#accountMergeTitle').waitFor();
      check(!pushes.some(item => item.who === 'B'), '确认之前向乙上传');
      check(!JSON.stringify(await read()).includes('收藏夹-A'), '乙看到甲的本机内容');
      await modal.locator('[data-confirm]').click();
      await modal.waitFor({ state: 'hidden' });
      check(!/fd_demo|备注-A|收藏夹-A/.test(JSON.stringify(pushes.filter(item => item.who === 'B'))), '乙收到甲的记录');
      await logout();
      await login('a');
      await modal.waitFor({ state: 'hidden' });
      const recovered = await read();
      check(recovered.folders.some(f => f.name === '收藏夹-A') && (mobile || recovered.items[0].note === '备注-A'), '重新登录后本机内容没有恢复');
      if (!mobile) {
        // 登录提示仍是甲，但服务器会话已变。触发被动 /me 的当前页也必须跟随另一页切库。
        const peer = await ctx.newPage();
        peer.setDefaultTimeout(8000);
        peer.on('pageerror', error => errors.push(error.message));
        await peer.goto(origin + '/?c=hub_demo');
        await peer.locator('[data-account-btn]').click();
        await peer.locator('[data-pop="account"]').click();
        await peer.locator('#accountDialog.show [data-tab="overview"]').waitFor();
        await tab.bringToFront();
        await account();
        const settled = target => target.locator('.more-account-sync.is-synced').waitFor({ state: 'attached' });
        await Promise.all([settled(tab), settled(peer)]);
        const reading = ctx.waitForEvent('request', {
          predicate: req => new URL(req.url()).pathname === '/api/sync/pull' && req.headers()['x-expected-user-id'] === 'demo-B',
          timeout: 8000,
        });
        holdRead = true;
        who = 'B';
        const resume = () => tab.evaluate(() => window.dispatchEvent(new Event('online')));
        const switched = (target, id) => target.waitForFunction(id => {
          const mirror = JSON.parse(localStorage.getItem('fadian-favs-cloud'));
          const hint = JSON.parse(localStorage.getItem('fadian-account-hint'));
          return hint?.id === 'demo-' + id && mirror?.userId === hint.id
            && !document.querySelector('#accountDialog.show')
            && document.querySelector('.more-account-card .ap-tag')?.textContent === 'UID ' + (id === 'A' ? '22' : '33');
        }, id);
        await resume();
        // 界面和库归属先切换，账号的第一轮同步仍可能在途。先核对隔离，再放行读取。
        await Promise.all([reading, switched(tab, 'B'), switched(peer, 'B')]);
        check(!JSON.stringify(await read()).includes('收藏夹-A'), '被动换号后保留旧库');
        holdRead = false;
        resumed.resolve();
        await Promise.all([settled(tab), settled(peer)]);
        // 服务端已退出。主动查询的标签页与停在后台的页都不得显示账号收藏。
        who = '';
        await resume();
        await tab.waitForFunction(() => !localStorage.getItem('fadian-account-hint') && !localStorage.getItem('fadian-favs-cloud'));
        await peer.locator('[data-login-pill]').waitFor();
        // 换号提示到达，但 /me 还没成功。不能仅凭提示从休眠区加载另一人的收藏。
        offline = true;
        who = 'A';
        await peer.evaluate(user => localStorage.setItem('fadian-account-hint', JSON.stringify(user)), user());
        await tab.reload();
        await tab.locator('.card').first().waitFor();
        check(!JSON.stringify(await read()).includes('收藏夹-A'), '仅凭离线提示恢复了账号收藏');
        offline = false;
        await resume();
        await switched(tab, 'A');
        check(JSON.stringify(await read()).includes('备注-A'), '联网核验后未恢复原账号');
        check(!/fd_demo|备注-A|收藏夹-A/.test(JSON.stringify(pushes.filter(item => item.who === 'B'))), '被动换号发生串传');
        await peer.close();
      }
      check(!errors.length, errors.join());
      results.push({ mobile, onlyFolder: mobile, requests: pushes.length, recovered: true });
    } finally { resumed.resolve(); await ctx.close(); }
  }
  return results;
}

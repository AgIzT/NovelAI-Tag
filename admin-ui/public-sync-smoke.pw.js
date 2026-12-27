// 仅访问 community_hub_preview --admin 的内存后台。真实重建前用一次旧状态模拟故障恢复。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/admin') throw Error('仅限本机后台演示页');
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 850 }, serviceWorkers: 'block' });
  try {
    const tab = await context.newPage();
    const errors = [], calls = [];
    tab.setDefaultTimeout(8000);
    tab.on('pageerror', e => errors.push(e.message));
    let reads = 0, release;
    const delayed = new Promise(resolve => { release = resolve; });
    await tab.route('**/*', async route => {
      const request = route.request(), path = new URL(request.url());
      if (path.origin !== url.origin) return route.abort();
      if (path.pathname === '/api/admin/v2/public-sync' && ++reads === 1) {
        return route.fulfill({ json: { ok: true, publicSync: { tracked: true, pending: true, changed: 2 } } });
      }
      if (path.pathname === '/api/admin/v2/public-sync' && calls.length === 2) {
        await delayed;
        return route.fulfill({ json: { ok: true, publicSync: { tracked: true } } });
      }
      if (request.method() !== 'GET') {
        if (path.pathname !== '/api/admin/v2/rebuild') return route.abort();
        calls.push(path.pathname);
        if (calls.length === 2) return route.fulfill({ status: 503, json: { ok: false, error: '模拟同步中断' } });
      }
      return route.continue();
    });
    await tab.goto(url.origin + '/admin#settings');
    await tab.getByRole('textbox', { name: '管理口令' }).fill('community-demo');
    await tab.getByRole('button', { name: '进入后台' }).click();
    await tab.locator('#shell').waitFor();
    await tab.locator('[data-nav="settings"]').click();
    const card = tab.locator('.card').filter({ has: tab.locator('[data-act="rebuild"]') });
    await card.getByText('2 篇待同步', { exact: true }).waitFor();
    await card.getByRole('button', { name: '重建公开列表' }).click();
    await card.getByText('已同步', { exact: true }).waitFor();
    await card.getByText(/上次同步于/).waitFor();
    if (reads < 2 || calls.length !== 1 || errors.length) throw Error(JSON.stringify({ reads, calls, errors }));
    await tab.setViewportSize({ width: 375, height: 812 });
    const requested = tab.waitForRequest(req => new URL(req.url()).pathname === '/api/admin/v2/public-sync');
    await card.getByRole('button', { name: '重建公开列表' }).click();
    await requested;
    try {
      await card.getByText('正在核对公开列表…').waitFor();
      if (await card.getByText(/已同步|上次同步于/).count()) throw Error('核对期间仍显示旧结论');
    } finally { release(); }
    await card.getByText('同步状态读取失败').waitFor();
    if (await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('窄屏溢出');
    if (calls.length !== 2 || errors.length) throw Error(JSON.stringify({ reads, calls, errors }));
    return 'PASS admin public list: pending, verified success, mobile delayed check and malformed response';
  } finally {
    await context.close();
  }
}

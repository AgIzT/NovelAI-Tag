// 本机演示书，模拟首次同步 429。检查真实页面切回概览、遵守等待时间、读回后才报完成。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const user = { id: 'capacity-demo', uid: 204, emailMasked: 'd***@example.test', profileRevision: 1 };
  const key = 'hub_demo:hub-demo-artist';
  try {
    const tab = await ctx.newPage(), errors = [], uploads = [];
    tab.setDefaultTimeout(12000);
    tab.on('pageerror', e => errors.push(e.message));
    await tab.addInitScript(key => {
      localStorage.setItem('fadian-favs-v2', JSON.stringify({
        version: 2, format: 'novelai-tag-favorites-library', libraryId: 'capacity-browser',
        updatedAt: '2026-01-01T00:00:00.000Z', communityMigrated: true, presetsSeeded: 1,
        items: [{ key, note: 'keep' }], folders: [], memberships: [],
      }));
      localStorage.setItem('fadian-onboarding-v1-done','1');
      localStorage.setItem('fadian-motion','off');
    }, key);
    let seq = 0, readBack = false;
    await tab.route('**/*', async route => {
      const req = route.request(), path = new URL(req.url());
      if (path.origin !== url.origin) return route.abort();
      const reply = data => route.fulfill({ json: { ok: true, userId: user.id, ...data } });
      if (path.pathname === '/api/account/me') return reply({ user });
      if (path.pathname === '/api/sync/pull') {
        if (seq) readBack = true;
        return reply({ generation: 1, cursor: seq, more: false, presetsSeeded: 1,
          items: seq && !req.postDataJSON().since ? [{ key, note: 'keep', noteRev: 1, seq, clearedSeq: 0 }] : [], folders: [], memberships: [] });
      }
      if (path.pathname === '/api/sync/push') {
        uploads.push(Date.now());
        if (uploads.length === 1) return route.fulfill({ status: 429, headers: { 'Retry-After': '2' }, json: { ok: false, code: 'RATE_LIMITED' } });
        const results = req.postDataJSON().ops.map(op => ({ opId: op.opId, status: 'applied', noteRev: 1, seq: ++seq }));
        return reply({ results, seq, generation: 1 });
      }
      return req.method() === 'GET' ? route.continue() : route.abort();
    });
    await tab.goto(url.origin + '/?c=hub_demo');
    await tab.locator('.card').first().waitFor();
    await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
    await tab.locator('#moreBtn').tap();
    await tab.locator('[data-more="account"]').tap();
    const panel = tab.locator('#accountDialog.show');
    await panel.locator('[data-merge]').click();
    await panel.locator('#accountMergeTitle').waitFor();
    await panel.locator('[data-confirm]').click();
    await panel.getByText('等待续传', { exact: true }).first().waitFor();
    if (readBack || await panel.getByText('云端一致', { exact: true }).count()) throw Error('错误地提前报完成');
    await panel.getByText('云端一致', { exact: true }).first().waitFor();
    const note = await tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-favs-v2')).items[0]?.note);
    if (!readBack || uploads.length !== 2 || uploads[1] - uploads[0] < 1950 || note !== 'keep' || errors.length) {
      throw Error(JSON.stringify({ uploads, readBack, errors, note }));
    }
    return 'PASS mobile account: waiting, resumed with confirmed note';
  } finally {
    await ctx.close();
  }
}

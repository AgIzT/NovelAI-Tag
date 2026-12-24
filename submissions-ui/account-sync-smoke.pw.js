// 本机合成数据，使用真实收藏库与同步引擎。云端只在本次浏览器拦截中存在。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const context = await page.context().browser().newContext({ reducedMotion: 'reduce', viewport: { width: 1366, height: 900 } });
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const tab = await context.newPage();
  tab.setDefaultTimeout(7000);
  const errors = [], sent = [];
  const user = { id: 'history-demo', uid: 101, emailMasked: 'd***@example.com', profileRevision: 1 };
  const day = '2026-12-18';
  const book = key => ({
    format: 'novelai-tag-favorites-library', version: 2, libraryId: 'local-test', updatedAt: '2026-12-16T00:00:00Z',
    items: [{ key, note: '' }], folders: [], memberships: [], presetsSeeded: 1, communityMigrated: true,
  });
  tab.on('pageerror', e => errors.push(e.message));
  await tab.addInitScript(local => localStorage.setItem('fadian-favs-v2', JSON.stringify(local)), book('hub_demo:local'));
  await tab.route('**/api/account/me', r => r.fulfill({ json: { ok: true, user } }));
  let lists = 0, previews = 0, release, failList = true;
  const pending = new Promise(resolve => { release = resolve; });
  await tab.route('**/api/sync/**', async r => {
    const req = r.request();
    if (req.headers()['x-expected-user-id'] !== user.id) errors.push('请求账号不匹配');
    const path = new URL(req.url()).pathname;
    const success = result => r.fulfill({ json: { ok: true, userId: user.id, ...result } });
    if (path === '/api/sync/snapshots') {
      lists++;
      if (failList) { failList = false; return r.fulfill({ status: 500, json: { code: 'SERVER', error: '临时不可用' } }); }
      return success({ snapshots: [{ day, items: 1, folders: 0, bytes: 1024 }] });
    }
    if (path.endsWith(day)) {
      if (++previews === 1) await pending;
      if (previews === 2) return r.fulfill({ status: 503, json: { code: 'SERVER', error: '模拟断网' } });
      return success({ library: book('hub_demo:restored') });
    }
    const data = req.postDataJSON();
    if (path === '/api/sync/push') {
      sent.push(...data.ops.map(op => op.type));
      return success({ results: data.ops.map(() => ({ status: 'applied', noteRev: 1 })) });
    }
    return success({ cursor: 1, generation: 1, more: false,
      items: data.since ? [] : [{ key: 'hub_demo:cloud', note: '', noteRev: 0, seq: 1, clearedSeq: 0 }] });
  });
  const panel = tab.locator('#accountDialog.show');
  const click = selector => panel.locator(selector).first().click();
  const keys = () => tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-favs-v2')).items.map(item => item.key).sort());
  try {
    await tab.goto(url.origin + '/?c=community');
    await tab.locator('[data-account-btn]').click();
    await tab.locator('[data-pop="account"]').click();
    await click('[data-tab="overview"]');
    await tab.keyboard.press('ArrowRight');
    await panel.locator('[data-retry]').click();
    await click('[data-restore]');
    await panel.locator('#accountSnapshotTitle').waitFor();
    check(await panel.locator('[data-confirm]').isDisabled(), '预览没读完允许恢复');
    await click('[data-back]');
    const first = tab.waitForResponse(r => r.url().endsWith(day));
    release();
    await first;
    await click('[data-restore]');
    await panel.locator('[data-retry]').waitFor();
    check(await panel.locator('[data-confirm]').isDisabled(), '失败预览允许恢复');
    await click('[data-retry]');
    await panel.locator('.snap-compare').waitFor();
    await click('[name="accountSnapMode"][value="replace"] + div');
    const warn = panel.locator('[data-snap-warn]');
    await warn.waitFor();
    check((await warn.innerText()).includes('1 条收藏'), '覆盖前移除数量错误');
    // 模拟别的标签页修改旧条目的备注：数量未变也不应直接覆盖。
    await tab.evaluate(() => {
      const lib = JSON.parse(localStorage.getItem('fadian-favs-v2'));
      lib.items[0].note = '另一个标签页刚修改';
      localStorage.setItem('fadian-favs-v2', JSON.stringify(lib));
    });
    await click('[data-confirm]');
    await panel.locator('[data-error]:visible').waitFor();
    check((await panel.locator('[data-error]').innerText()).includes('确认') && (await keys()).join() === 'hub_demo:local', '覆盖预览过期仍写入');
    await click('[name="accountSnapMode"][value="merge"] + div');
    await click('[data-confirm]');
    await panel.waitFor({ state: 'hidden' });
    check((await keys()).join() === 'hub_demo:local,hub_demo:restored', '合并恢复丢失本地收藏');
    await tab.locator('[data-account-btn]').click();
    await tab.locator('[data-pop="account"]').click();
    await click('[data-merge]');
    await panel.locator('#accountMergeTitle').waitFor();
    check((await panel.locator('.merge-stat.is-result dd').innerText()) === '3 条', '首次合并数量错误');
    await click('[name="accountMergeMode"][value="cloud"] + div');
    await panel.locator('[data-replace-warn]:visible').waitFor();
    await click('[name="accountMergeMode"][value="merge"] + div');
    await click('[data-confirm]');
    await panel.waitFor({ state: 'hidden' });
    check((await keys()).join() === 'hub_demo:cloud,hub_demo:local,hub_demo:restored', '首次合并结果错误');
    await tab.locator('[data-account-btn]').click();
    await tab.locator('[data-pop="history"]').click();
    await click('[data-restore]');
    await panel.locator('.snap-compare').waitFor();
    await click('[name="accountSnapMode"][value="replace"] + div');
    check((await warn.innerText()).includes('2 条收藏'), '二次覆盖范围错误');
    await click('[data-confirm]');
    await panel.waitFor({ state: 'hidden' });
    check((await keys()).join() === 'hub_demo:restored', '覆盖恢复结果错误');
    check(!errors.length, errors.join());
    return { lists, previews, sent, restored: await keys(), protected: true };
  } finally { release(); await context.close(); }
}

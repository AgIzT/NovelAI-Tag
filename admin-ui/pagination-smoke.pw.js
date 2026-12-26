// 只在本机 --feedback 演示后台执行。Playwright CLI 用法见 tools/README.md。
async page => {
  const { origin, hostname, pathname } = new URL(page.url());
  if (hostname !== '127.0.0.1' || pathname !== '/admin') throw Error('请先打开本机后台预览');
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 850 } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(6000);
  const errors = [];
  tab.on('pageerror', e => errors.push(e.message));
  const check = (pass, label) => { if (!pass) throw Error(label); };
  const button = name => tab.getByRole('button', { name, exact: true });
  const login = async () => {
    await tab.getByRole('textbox', { name: '管理口令' }).fill('community-demo');
    await button('进入后台').click();
    await tab.locator('#shell').waitFor();
  };
  const idle = async () => {
    await tab.locator('#saveBox .spin').waitFor({ state: 'hidden' });
    check(!await tab.locator('#saveBox .failed').count(), '保存失败');
  };
  const offsets = [], sizes = [];
  const failOnce = new Set([0, 59]);
  const rows = Array.from({ length: 134 }, (_, i) => ({
    id: 'p' + i, reviewVersion: 'r1', status: 'pending', title: '分页测试 ' + i, category: ['人物'], nsfw: false,
    images: [{ width: 120, height: 176 }], createdAt: Date.now(), prompt: '测试',
  }));
  await tab.route('**/api/**', async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'GET') {
      if (!url.pathname.endsWith('/submissions')) return route.continue();
      const offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'));
      offsets.push(offset);
      if (failOnce.delete(offset)) return route.fulfill({ status: 503, json: { ok: false, error: '模拟分页失败' } });
      const items = rows.filter(row => row.status === 'pending');
      return route.fulfill({ json: {
        ok: true, total: items.length, items: items.slice(offset, offset + limit),
        nextOffset: offset + limit < items.length ? offset + limit : null,
        counts: { pending: items.length, approved: rows.length - items.length },
      } });
    }
    const body = req.postDataJSON();
    const batch = body.ids || [body.id];
    sizes.push(batch.length);
    const succeeded = rows.filter(row => batch.includes(row.id)).map(row => {
      check((body.expectedReviewVersions?.[row.id] || body.expectedReviewVersion) === row.reviewVersion, '分页审核遗漏版本');
      row.status = 'approved';
      row.reviewVersion = 'r2';
      return { id: row.id, item: row };
    });
    return route.fulfill({ json: { ok: true, ...(body.ids ? { succeeded, failed: [] } : succeeded[0]) } });
  });
  try {
    await tab.goto(origin + '/admin#review');
    await login();
    const more = tab.locator('[data-act="more"]');
    const tiles = tab.locator('.tile');
    await tab.locator('[data-act="list-reload"]').click();
    await tiles.nth(59).waitFor();
    await tab.locator('[data-mode="focus"]').click();
    await tab.keyboard.press('a');
    await idle();
    await tab.locator('[data-mode="grid"]').click();
    await more.click();
    await button('重试').waitFor();
    check(await tiles.count() === 59, '分页失败丢失已取列表');
    await more.click();
    await tiles.nth(118).waitFor();
    await tab.locator('[data-mode="focus"]').click();
    const counter = await tab.locator('.counter').innerText();
    check(counter.includes('/ 133 '), '总数重复扣除 ' + counter);
    await tab.locator('[data-mode="grid"]').click();
    await more.click();
    await tiles.nth(132).waitFor();
    check(offsets.join(',') === '0,0,59,59,119', '翻页偏移错误 ' + offsets);
    const ids = await tiles.evaluateAll(list => list.map(card => card.dataset.open));
    check(ids.length === 133 && new Set(ids).size === 133, '列表丢稿或重复');
    await tab.keyboard.press('Control+a');
    await tab.getByText('已选 133 篇').waitFor();
    await tab.locator('[data-batch="approve"]').click();
    await idle();
    await tab.getByText('没有待审投稿。').waitFor();
    check(sizes.join(',') === '1,100,33', '分批上限错误');
    check(!rows.some(s => s.status === 'pending'), '未全部通过');
    check(!errors.length, errors.join('\n'));
    return 'admin pagination browser: PASS';
  } finally {
    await context.close();
  }
}

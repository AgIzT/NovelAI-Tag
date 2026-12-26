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
  const nav = key => tab.locator('[data-nav="' + key + '"]').click();
  const login = async () => {
    await tab.getByRole('textbox', { name: '管理口令' }).fill('community-demo');
    await button('进入后台').click();
    await tab.locator('#shell').waitFor();
  };
  const idle = async () => {
    await tab.locator('#saveBox .spin').waitFor({ state: 'hidden' });
    check(!await tab.locator('#saveBox .failed').count(), '保存失败');
  };
  const writes = [];
  let release;
  const pending = new Promise(done => { release = done; });
  await tab.route('**/api/**', async route => {
    const req = route.request();
    if (req.method() === 'GET') return route.continue();
    const path = new URL(req.url()).pathname.split('/').at(-1);
    const body = req.postDataJSON();
    writes.push({ path, body });
    if (path === 'link') {
      check(!!body.confirmation && body.ids.every(id => body.expectedReviewVersions[id]), '关联确认遗漏账号或稿件版本');
      const owners = Object.fromEntries(body.ids.map(id => [id, { uid: body.uid, via: 'admin' }]));
      return route.fulfill({ json: { ok: true, linked: body.ids, blocked: [], owners } });
    }
    if (path === 'topic') return route.fulfill({ json: { ok: true, topic: { ...body, revision: 'second' } } });
    const saved = async id => {
      const res = await context.request.get(origin + '/api/admin/v2/submission?id=' + encodeURIComponent(id),
        { headers: { authorization: 'Bearer community-demo' } });
      const { item } = await res.json();
      if (path !== 'batch') check(body.expectedReviewVersion === item.reviewVersion, '单篇编辑没有绑定审阅版本');
      return { ...item, ...body.edits, reviewVersion: 'r' + (Number(item.reviewVersion.slice(1)) + 1),
        ...(path === 'publish' && { status: 'approved' }) };
    };
    if (path === 'batch') {
      const succeeded = await Promise.all(body.ids.map(async id => ({ id, item: await saved(id) })));
      return route.fulfill({ json: { ok: true, succeeded, failed: [] } });
    }
    if (body.edits?.adminNote === '第一次编辑') await pending;
    return route.fulfill({ json: { ok: true, item: await saved(body.id) } });
  });
  try {
    await tab.goto(origin + '/admin#overview');
    await login();
    await nav('accounts');
    const search = tab.locator('#accQ');
    await search.fill('10088');
    await search.press('Enter');
    await tab.getByText('UID 10088', {exact:true}).waitFor();
    const dialog = tab.locator('#linkDialog');
    await button('关联投稿').click();
    const checkbox = dialog.locator('[data-pick]').first();
    await checkbox.check();
    const firstId = await checkbox.getAttribute('data-pick');
    await dialog.getByText('已选 1 篇').waitFor();
    await tab.locator('#linkQ').fill('不会有这个投稿');
    await dialog.getByText('没有匹配的投稿。').waitFor();
    await button('下一步').click();
    await button('上一步').click();
    await button('下一步').click();
    await button('确认关联').click();
    await idle();
    check(writes[0].path === 'link' && writes[0].body.ids[0] === firstId && writes[0].body.uid === 10088, '账号关联参数');
    const owned = tab.locator('.acc-table [data-open]').filter({ hasText: '自制画风 · 二' });
    await owned.waitFor();
    tab.once('dialog', d => d.dismiss());
    await tab.locator('[data-act="unlink"]').first().click();
    check(writes.length === 1, '取消解除仍写入');
    await owned.click();
    const drawer = tab.locator('#drawer.show');
    await drawer.waitFor();
    await drawer.locator('[data-cover="1"]').click();
    await drawer.getByRole('button', {name:'选择词条'}).click();
    await tab.locator('#entryCodex').selectOption('hub_demo');
    const q = tab.locator('#entryQ');
    await q.fill('雾中');
    await tab.locator('[data-entry="hub-demo-empty"]').waitFor();
    await q.press('Enter');
    check((await tab.getByLabel('关联法典词条').inputValue()).includes('雾中街景'), '词条定位');
    const note = drawer.locator('[data-draft="adminNote"]');
    await note.fill('第一次编辑');
    await drawer.getByText('保存修改').click();
    await tab.getByText('保存中 1').waitFor();
    await note.fill('第二次还在编辑');
    const field = await note.elementHandle();
    release();
    await idle();
    check(await field.evaluate(el => el.isConnected && el === document.activeElement && el.value === '第二次还在编辑'), '回执打断抽屉编辑');
    const edit = writes.at(-1).body.edits;
    check(edit.refEntry.entryId === 'hub-demo-empty' && edit.coverIndex === 1 && edit.adminNote === '第一次编辑', '封面、备注或词条错误');
    await tab.keyboard.press('Escape');
    await drawer.waitFor({state:'detached'});
    await nav('ai');
    await tab.locator('.ai-row').first().waitFor();
    await tab.locator('.ai-row').first().click();
    await drawer.waitFor();
    await drawer.locator('[data-act="link-sub"]').click();
    await dialog.locator('[data-pick-acc="10088"]').check();
    await button('下一步').click();
    await button('确认关联').click();
    await idle();
    await drawer.locator('[data-act="open-account"]').waitFor();
    check(writes.at(-1).path === 'link' && writes.at(-1).body.uid === 10088, '从投稿关联');
    await drawer.locator('[data-act="open-account"]').click();
    await tab.getByText('UID 10088', {exact:true}).waitFor();
    await nav('plaza');
    await tab.locator('[data-act="topic"]').click();
    const title = tab.locator('[name="title"]');
    await title.fill('测试话题');
    await button('保存').click();
    check(!writes.some(x => x.path === 'topic'), '缺标签提前写入');
    await tab.locator('[name="tag"]').fill('#话题');
    await button('保存').click();
    await idle();
    check(writes.at(-1).body.tag === '话题' && writes.at(-1).path === 'topic', '话题标签');
    await tab.locator('[data-act="unfeature"]').first().click();
    check(writes.at(-1).path === 'topic', '点击星标就写入了');
    await tab.locator('[data-picks-save]').click();
    await idle();
    check(writes.at(-1).path === 'batch' && writes.at(-1).body.edits.featured === false, '精选移除');
    await nav('ai');
    await tab.locator('[data-ai-range="all"]').click();
    for (const type of ['approve', 'hold', 'zone', 'overturned', 'reject']) {
      await tab.locator('[data-ai-view="' + type + '"]').click();
      await tab.locator('.ai-row').first().waitFor();
    }
    const publish = tab.locator('[data-ai-act="publish"]').first();
    const row = publish.locator('xpath=../..');
    const id = await row.getAttribute('data-ai-open');
    await publish.click();
    await idle();
    await tab.locator('[data-ai-open="' + id + '"]').getByText('你已改判公开').waitFor();
    check(writes.at(-1).path === 'publish' && !await drawer.count(), '改判错误');
    check(!errors.length, errors.join('\n'));
    return 'admin account and submission browser: PASS';
  } finally {
    release();
    await context.close();
  }
}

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
  await tab.route('**/api/**', route => {
    const req = route.request();
    if (req.method() === 'GET' || new URL(req.url()).pathname==='/api/admin/device') return route.continue();
    const path = new URL(req.url()).pathname.split('/').at(-1);
    const body = req.postDataJSON();
    writes.push({ path, body });
    const reply = {
      moderation: { moderation: { mode: body.mode }, relayHeld: 0 },
      'amendment-moderation': { amendmentModeration: { mode: body.mode } },
      'nsfw-zone': { nsfwZone: { enabled: body.enabled } },
      rebuild: {},
    }[path];
    if (!reply) return route.abort();
    return route.fulfill({ json: { ok: true, ...reply } });
  });
  try {
    await tab.goto(origin + '/admin#overview');
    await login();
    check(await tab.locator('.todo').count() === 3, '总览待办');
    check(await tab.locator('[data-nav]').count() === 9, '导航');
    const dark = () => tab.locator('body').evaluate(b => b.classList.contains('dark'));
    const before = await dark();
    await button('深浅色').click();
    check(before !== await dark(), '主题未切换');
    await button('深浅色').click();
    await tab.keyboard.press('?');
    await tab.locator('dialog[open]').getByText('全选（投稿列表）').waitFor();
    await tab.keyboard.press('Escape');
    const search = tab.locator('#globalSearch');
    await tab.keyboard.press('/');
    check(await search.evaluate(el => el === document.activeElement), '搜索快捷键');
    await search.fill('按最近使用排序');
    await tab.locator('#searchPop button').first().waitFor();
    await search.fill('中文注解和例图');
    await search.press('Enter');
    check(tab.url().endsWith('#overview'), '搜索打开了旧结果');
    await tab.locator('#searchPop button').filter({ hasText: '中文注解' }).waitFor();
    await search.press('Enter');
    await tab.locator('.fb-row.on').filter({ hasText: '中文注解' }).waitFor();
    await tab.goBack();
    await tab.locator('.todo-grid').waitFor();
    await tab.goForward();
    await tab.locator('#fbReply').waitFor();
    await nav('settings');
    await tab.locator('input[name="mod"][value="shadow"]').check();
    await idle();
    await tab.locator('input[name="amend"][value="shadow"]').check();
    await idle();
    const openZone=!(await tab.locator('input[name="zone"][value="on"]').isChecked());
    await tab.locator('input[name="zone"][value="'+(openZone?'on':'off')+'"]').check();
    await idle();
    await button('重建公开列表').click();
    await idle();
    check(writes.length === 4 && writes[0].body.mode === 'shadow' && writes[1].body.mode === 'shadow'
      && writes[2].path === 'nsfw-zone' && writes[2].body.enabled === openZone && writes[3].path === 'rebuild', '设置请求不符 ' + JSON.stringify(writes));
    for (const key of ['review', 'ai', 'accounts', 'plaza', 'models', 'translations', 'overview']) {
      await nav(key);
      await tab.locator('#page .card, #page .toolbar, #page .todo').first().waitFor();
      check(await tab.locator('[data-nav="' + key + '"]').getAttribute('aria-current') === 'page', '未切换到 ' + key);
    }
    await tab.route('**/api/admin/v2/feedback?*', r => r.fulfill({ status: 401, json: { error: '演示会话过期' } }), { times: 1 });
    await nav('feedback');
    await tab.getByText('演示会话过期').waitFor();
    check(!await tab.locator('#shell').count(), '401 后仍有管理界面');
    await login();
    await tab.locator('#fbReply').waitFor();
    await button('退出').click();
    await tab.locator('#loginToken').waitFor();
    await tab.route('**/api/admin/v2/overview', r => r.fulfill({ status: 409, json: { error: '演示存储未开启' } }), { times: 1 });
    await tab.locator('#loginToken').fill('community-demo');
    await button('进入后台').click();
    await tab.locator('a[href="/review.html"]').waitFor();
    check(!errors.length, errors.join('\n'));
    return 'admin shell browser: PASS';
  } finally {
    await context.close();
  }
}

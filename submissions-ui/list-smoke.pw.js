// 隔离本机凭据，拦截投稿回执。检查筛选、抽屉、预览乱序、旧记录、键盘回焦和分级。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅在共创联调预览中运行');
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' });
  const tab = await context.newPage();
  const errors = [], requests = [];
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const sheet = tab.locator('#mySubmissionsPanel.show');
  const card = id => sheet.locator('.msb-card-media[data-ms-drawer="' + id + '"]');
  const photos = ['/demo/return.png?one', '/demo/return.png?two'];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  tab.setDefaultTimeout(7000);
  tab.on('pageerror', error => errors.push(error.message));
  try {
    await tab.route('**/api/community-owner', async route => {
      const { id, action } = route.request().postDataJSON();
      requests.push([id, action]);
      if (action === 'draft') {
        if (id === 'first') await hold;
        return route.fulfill({ json: { ok: true, status: 'pending', prompt: id + ' 的草稿', negative: 'negative', images: photos, fields: { tags: ['云'] } } });
      }
      if (action !== 'status') { errors.push('意外写操作 ' + action); return route.abort(); }
      const row = {
        first: { status: 'pending', stage: 'held', title: '庭院的光', category: '构图', imageCount: 2 },
        second: { status: 'pending', title: '暮色', category: '画风', imageCount: 2 },
        rejected: { status: 'rejected', title: '清晨', aiRejected: true, reason: '<img src=x onerror=alert(1)>' },
        merged: { status: 'merged', title: '花园', mergedInto: { title: '四季', count: 3 } },
      }[id];
      return route.fulfill({json: {ok:true, ...row}});
    });
    await tab.goto(url.origin + '/?c=community');
    await tab.locator('#communityHubNav [data-my-submissions-open]').waitFor();
    await tab.evaluate(() => {
      const now = Date.now();
      localStorage.setItem('fadian-community-submissions-v1', JSON.stringify([{ id:'old', title:'旧记录', createdAt:now }]));
      for (const [i,id] of ['first','second','rejected','merged'].entries()) {
        localStorage.setItem('fadian-community-owner-v1:' + id, JSON.stringify({id, ownerToken:'fixture', title:id, createdAt:now-i}));
      }
    });
    await tab.locator('#communityHubNav [data-my-submissions-open]').click();
    await sheet.locator('[data-kpi-count="pending"]').getByText('2', {exact:true}).waitFor();
    await sheet.locator('[data-kpi-count="archived"]').getByText('1', {exact:true}).waitFor();
    check(await sheet.locator('[data-my-submission-id="old"]').isDisabled(), '旧稿缺少已下架标记');
    check(await sheet.getByText('更早的投稿没有管理凭据，不能编辑或撤回。').isVisible(), '旧稿缺少提示');
    check(await sheet.locator('.msb-card-strip img').count() === 0, '作者文本被当作 HTML 解析');
    await sheet.locator('[data-owner-filter="attention"]').click();
    check(await sheet.locator('.msb-card').count() === 1 && await card('rejected').isVisible(), '需处理筛选不正确');
    await sheet.locator('[data-ms-search]').fill('画风');
    await sheet.locator('[data-ms-clear-filters]').click();
    await sheet.locator('[data-ms-search]').fill('构图');
    check(await sheet.locator('.msb-card').count() === 1 && await card('first').isVisible(), '分类搜索不正确');
    await sheet.locator('[data-ms-search]').fill('');
    check(requests.length === 4, '筛选不应触发额外状态请求');
    await card('first').click();
    await sheet.locator('[data-ms-drawer-close]').click();
    await tab.waitForFunction(() => document.activeElement?.dataset.msDrawer === 'first');
    await card('second').click();
    await sheet.getByText('second 的草稿', {exact:true}).waitFor();
    release();
    await sheet.locator('[data-ms-preview-idx="1"]').click();
    check((await sheet.locator('.msb-hero-thumb img').getAttribute('src')).endsWith('?two'), '未切换到第二张');
    await sheet.locator('[data-owner-action="refresh"]').click();
    await sheet.locator('[data-owner-action="refresh"][aria-busy="false"]').waitFor();
    check(await sheet.getByText('second 的草稿', {exact:true}).isVisible(), '旧预读覆盖当前稿');
    await tab.keyboard.press('Escape');
    await card('merged').click();
    await sheet.getByText('已和你的另外 2 篇', {exact:false}).waitFor();
    check(await sheet.locator('.msb-drawer [data-owner-action]').count() === 0, '合并来源仍有可操作按钮');
    await tab.keyboard.press('Escape');
    await tab.keyboard.press('Escape');
    await sheet.waitFor({state:'hidden'});
    check(!errors.length, errors.join(','));
    return { statusQueries:requests.filter(pair => pair[1] === 'status').length, previews:requests.filter(pair => pair[1] === 'draft').length, errors };
  } finally { release(); await context.close(); }
}

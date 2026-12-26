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
  // 用独立的合成列表和受控写回，真实 GET 只读本机演示总览及修改审样本。
  const post = i => ({
    id: 'test-' + i, reviewVersion: 'r1', title: '审核样本 ' + i, status: 'pending', category: ['画风'], createdAt: Date.now(),
    perImagePrompts: true, images: [
      { width: 120, height: 176, rawTag: '正向一', negative: '负面一' },
      { width: 120, height: 176, rawTag: '正向二', negative: '负面二', characterPrompts: [{ label:'甲', prompt:'角色词' }] },
    ],
  });
  const rows = Array.from({ length: 5 }, (_, i) => post(i));
  rows[0].refEntry = { codexId: 'demo-book', entryId: 'demo-entry', title: '示例画师' };
  rows[1].returnSourceIds = ['c0de0000-0000-4000-8000-000000000001'];
  rows[1].characterPrompts = [{ label: '乙', prompt: '首图角色' }];
  rows[1].negative = '首图负面';
  Object.assign(rows[1].images[1], { characterPrompts: [], negative: '' });
  const writes = [];
  let release, releaseWrite;
  const paused = new Promise(done => { release = done; });
  const second = new Promise(done => { releaseWrite = done; });
  let failed = false;
  const json = (route, body) => route.fulfill({ json: { ok:true, ...body } });
  await tab.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.split('/').at(-1);
    if (req.method() === 'GET') {
      if (path !== 'submissions') return route.continue();
      const items = rows.filter(row => row.status === url.searchParams.get('status'));
      return json(route, { items, total:items.length, nextOffset:null, counts:{pending:items.length} });
    }
    const body = req.postDataJSON();
    writes.push({ path, body });
    if (body.amendmentId) return json(route, { id: body.id, items:[], total:0 });
    if (path === 'batch') {
      const [bad, ...ok] = body.ids;
      check(body.ids.every(id => body.expectedReviewVersions?.[id] === 'r1'), '批量通过缺少审阅版本');
      return json(route, { succeeded: ok.map(id => ({ id, item: { ...rows.find(one => one.id === id), status: 'approved', reviewVersion: 'r2' } })),
        failed: [{ id: bad, error: '模拟状态冲突' }] });
    }
    if (!failed && path === 'approve') {
      failed = true;
      await paused;
      return route.fulfill({ status: 409, json:{ ok:false, error:'模拟冲突' } });
    }
    if (path === 'reject') await second;
    const item = rows.find(row => row.id === body.id);
    check(item.reviewVersion === body.expectedReviewVersion, '单篇审核没有绑定到刚才的稿件');
    item.reviewVersion = 'r' + (Number(item.reviewVersion.slice(1)) + 1);
    Object.assign(item, body.edits);
    if (path === 'approve') item.status = 'approved';
    if (path === 'reject') item.status = 'rejected';
    return json(route, { item });
  });
  try {
    await tab.goto(origin + '/admin#review');
    await login();
    const focus = i => tab.locator('.focus[data-focus="test-' + i + '"]');
    const press = key => tab.keyboard.press(key);
    await tab.locator('.tile').first().waitFor();
    check(await tab.locator('.tile .chip', { hasText: /^返图$/ }).count() === 2, '列表返图标记');
    await tab.locator('.tile').first().focus();
    await press('Enter');
    await focus(0).waitFor();
    check(await tab.locator('[data-return-note] a').getAttribute('href') === '/share/demo-book/demo-entry', '返图词条链接');
    await press('ArrowRight');
    await tab.getByText('正向二', {exact:true}).waitFor();
    await tab.getByText('甲：角色词', {exact:true}).waitFor();
    await press('ArrowLeft');
    await tab.getByText('负面一', {exact:true}).waitFor();
    await press('j');
    await focus(1).waitFor();
    await tab.getByText('乙：首图角色', { exact:true }).waitFor();
    await press('ArrowRight');
    await tab.getByText('正向二', { exact:true }).waitFor();
    check(!await tab.getByText('乙：首图角色', { exact:true }).count()
      && !await tab.getByText('首图负面', { exact:true }).count(), '逐图清空后仍继承首图');
    await press('ArrowLeft');
    await press('k');
    await press('n');
    await idle();
    check(writes.length === 1 && writes[0].body.edits.nsfw, 'N 键写入');
    await press('a');
    await focus(1).waitFor();
    await press('r');
    const reason = tab.locator('#rejectCustom');
    await reason.fill('要保留的退回理由');
    await reason.press('j');
    await reason.press('Backspace');
    const field = await reason.elementHandle();
    release();
    await tab.locator('#saveBox .failed').waitFor();
    check(await field.evaluate(el => el.isConnected && el === document.activeElement), '前一篇回滚打断输入');
    check(await tab.locator('[data-rtab=pending] b').innerText() === '5', '回滚计数');
    await tab.locator('#saveBox .failed').click();
    await button('重试').click();
    await idle();
    check(await field.evaluate(el => el.isConnected && el.value === '要保留的退回理由'), '前一篇重试后丢失草稿');
    await focus(1).waitFor();
    await tab.locator('[data-act="reject-confirm"]').click();
    await focus(2).waitFor();
    await press('f');
    await focus(3).waitFor();
    check(writes.length === 4 && writes.at(-1).body.publicReason === '要保留的退回理由', '未等退回返回就发出下一笔保存');
    releaseWrite();
    await idle();
    check(writes.length === 5 && writes.at(-1).body.edits.featured && writes.at(-1).body.id === 'test-2', '精选顺序');
    await tab.locator('[data-mode="grid"]').click();
    await press('Control+a');
    await tab.getByText('已选 2 篇').waitFor();
    tab.once('dialog', d => d.dismiss());
    await tab.locator('[data-batch="delete"]').click();
    check(writes.length === 5, '取消删除后仍写入');
    await tab.locator('[data-batch="approve"]').click();
    await idle();
    check(writes.at(-1).body.ids.join(',') === 'test-3,test-4', '全选范围');
    check(await tab.locator('.tile').count() === 1 && await tab.locator('.tile').getAttribute('data-open') === 'test-3', '部分失败的条目未恢复');
    check(await tab.locator('[data-rtab=pending] b').innerText() === '1', '部分失败计数');
    await tab.locator('#toast').getByText(/模拟状态冲突/).waitFor();
    await tab.locator('[data-rtab="amend"]').click();
    await tab.locator('[data-amend="reject"]').first().click();
    check(await tab.locator('[data-amend="confirm-reject"]').isDisabled(), '修改退回理由不能为空');
    await tab.locator('[data-amend-reason]').first().click();
    await tab.locator('#amendRejectCustom').fill('请补充说明');
    await tab.locator('[data-amend="confirm-reject"]').click();
    await idle();
    check(writes.at(-1).body.amendmentId && writes.at(-1).body.reason === '请补充说明', '修改版本或退回理由错误');
    check(!errors.length, errors.join('\n'));
    return 'admin review browser: PASS';
  } finally {
    release();
    releaseWrite();
    await context.close();
  }
}

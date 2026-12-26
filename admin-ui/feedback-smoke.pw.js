// playwright-cli run-code --filename=admin-ui/feedback-smoke.pw.js
// 先在同一会话打开 --feedback 的本机预览。独立上下文，拦截写请求，不改变演示库。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/admin') throw Error('请先打开本机后台反馈预览');
  const context = await page.context().browser().newContext();
  const tab = await context.newPage();
  tab.setDefaultTimeout(6000);
  const button = name => tab.getByRole('button', { name, exact: true });
  const field = tab.locator('#fbReply');
  const writes = [];
  const errors = [];
  const check = (condition, message) => { if (!condition) throw Error(message); };
  let release, finishRetry;
  const held = new Promise(resolve => { release = resolve; });
  const retrying = new Promise(resolve => { finishRetry = resolve; });
  tab.on('pageerror', error => errors.push(error.message));
  await tab.route('**/api/**', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.continue();
    if (request.url() !== url.origin + '/api/admin/feedback-decide') return route.abort();
    writes.push(request.postDataJSON());
    if (writes.length === 1) await held;
    if (writes.length === 2) return route.abort();
    if (writes.length === 3) await retrying;
    const body = request.postDataJSON();
    return route.fulfill({ json: { ok: true, item: { ...body, editVersion: 'saved-' + writes.length,
      status: body.progressStatus === 'completed' ? 'resolved' : 'pending' } } });
  });
  try {
    await tab.goto(url.origin + '/admin#feedback');
    await tab.getByRole('textbox', { name: '管理口令' }).fill('community-demo');
    await button('进入后台').click();
    const first = tab.getByRole('button', { name: /按最近使用排序/ });
    const second = tab.getByRole('button', { name: /中文注解和例图/ });
    await first.click();
    const row = await second.elementHandle();
    const original = await field.elementHandle();
    await field.fill('第一条的回复');
    await button('已受理').click();
    check(await original.evaluate(el => el.isConnected), '只切换进度就换掉了回复框');
    check(await row.evaluate(el => el.isConnected), '切换进度重建了无关行');
    check(!writes.length, '草稿提前写入');

    await button('保存').click();
    await tab.getByText('保存中 1', { exact: true }).waitFor();
    await second.click();
    const text = '回复仍在编辑，上一条保存完成也不应该跳到顶部。\n'.repeat(24);
    await field.fill(text);
    const editing = await field.elementHandle();
    await editing.evaluate(el => { el.focus(); el.setSelectionRange(220, 232); el.scrollTop = 95; });
    release();
    await tab.getByText('保存中 1', { exact: true }).waitFor({ state: 'hidden' });
    const stable = await editing.evaluate(el => el.isConnected && el === document.activeElement
      && el.selectionStart === 220 && el.selectionEnd === 232 && Math.abs(el.scrollTop - 95) <= 1);
    check(stable && await field.inputValue() === text, '保存上一条打断了当前编辑');

    await button('已完成').click();
    await button('保存').click();
    await button('1 项未保存').click();
    check(await second.isVisible(), '保存失败后没有恢复原分组');
    await button('重试').click();
    await second.waitFor({ state: 'detached' });
    // 保存途中先重读来源组，再第一次打开目标组。两个 GET 都只能读到保存前的数据。
    const refresh = async status => {
      const returned = tab.waitForResponse(r => r.url().startsWith(url.origin + '/api/admin/v2/feedback?status=' + status));
      await tab.locator('[data-fbtab="' + status + '"]').click();
      await (await returned).finished();
      await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    };
    await refresh('pending');
    check(!await second.count(), '旧列表把已移动的反馈放回了来源组');
    await refresh('resolved');
    await second.click();
    check(await field.inputValue() === text, '保存中的反馈或回复从目标组消失');
    finishRetry();
    await tab.getByText('保存中 1', { exact: true }).waitFor({ state: 'hidden' });
    check(writes.length === 3 && writes[0].adminReply === '第一条的回复'
      && writes[1].adminReply === text && writes[1].progressStatus === 'completed'
      && JSON.stringify(writes[1]) === JSON.stringify(writes[2]), '保存次数、草稿或重试内容异常');
    await tab.getByRole('link', { name: '总览', exact: true }).click();
    check(!await field.count(), '离开后反馈面板仍挂载');
    check(!errors.length, errors.join('\n'));
    return 'admin feedback browser: PASS';
  } finally {
    release();
    finishRetry();
    await context.close();
  }
}

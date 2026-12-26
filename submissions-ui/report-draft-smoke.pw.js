// 只发到本机预览，拦住反馈请求，在回执前继续编辑同一份原生表单。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创预览');
  const ctx = await page.context().browser().newContext({ reducedMotion: 'reduce' });
  const tab = await ctx.newPage(), errors = [];
  tab.setDefaultTimeout(6000);
  tab.on('pageerror', e => errors.push(e.message));
  const description = tab.locator('#feedbackDesc'), contact = tab.locator('#feedbackContact');
  const submit = tab.locator('#feedbackSubmit');
  const initial = ['第一段已经提交的反馈内容', 'a@example.test'];
  const changed = ['正在整理的下一段反馈内容', 'b@example.test'];
  const open = async () => {
    await tab.locator('#moreBtn').click();
    await tab.locator('#globalReportBtn').click();
    await submit.waitFor();
  };
  let respond;
  await tab.route('**/api/feedback', r => respond(r));
  let offline = true, finishLoad;
  const loading = new Promise(resolve => { finishLoad = resolve; });
  await tab.route(/\/(?:generated|dist)\/report(?:-[a-f0-9]{8})?\.js$/, async route => {
    if (offline) return route.abort('internetdisconnected');
    await loading;
    await route.continue();
  });
  const results = [];
  try {
    await tab.addInitScript(() => localStorage.setItem('fadian-onboarding-v1-done', '1'));
    await tab.goto(url.origin + '/?c=hub_demo');
    await tab.locator('#moreBtn').click();
    await tab.locator('#globalReportBtn').click();
    const retry = tab.locator('#feedbackLoadRetry');
    await retry.waitFor();
    offline = false;
    const nextFocus = await retry.evaluate(button => {
      button.focus();
      button.click();
      return document.activeElement?.id;
    });
    if (nextFocus !== 'feedbackClose') throw Error('重试按钮隐藏前未交还焦点 ' + nextFocus);
    await description.fill(changed[0]);
    finishLoad();
    await submit.waitFor();
    if (!await description.evaluate(n => document.activeElement === n) || await description.inputValue() !== changed[0]) {
      throw Error('下载结束后抢走焦点或重置了输入');
    }
    results.push('retry-focus');
    await tab.locator('#feedbackClose').click();
    await tab.locator('#feedbackPanel.show').waitFor({ state: 'hidden' });
    for (const part of ['none', 'description', 'contact', 'both', 'space', 'failed', 'reopen', 'composing']) {
      await open();
      await description.fill(initial[0]);
      await contact.fill(initial[1]);
      let release, request;
      const pending = new Promise(resolve => { release = resolve; });
      respond = async route => {
        request = route.request().postDataJSON();
        await pending;
        return part === 'failed' ? route.fulfill({ status: 503, json: { ok: false } })
          : route.fulfill({ json: { ok: true, id: 'fixture-' + part } });
      };
      const sent = tab.waitForRequest('**/api/feedback');
      await submit.click();
      await sent;
      if (part === 'reopen') { await tab.locator('#feedbackClose').click(); await open(); }
      const next = ['', ''];
      if (['description', 'both', 'failed', 'reopen'].includes(part)) next[0] = changed[0];
      if (['contact', 'both', 'failed', 'reopen'].includes(part)) next[1] = changed[1];
      if (part === 'space') next[0] = initial[0] + '  ';
      if (part === 'composing') {
        // 已开始组字，浏览器尚未把候选字写进 value。回执不得改动正在组字的输入框。
        await description.focus();
        await description.dispatchEvent('compositionstart', { data: '' });
        next[0] = initial[0];
      }
      if (next[0]) await description.fill(next[0]);
      if (next[1]) await contact.fill(next[1]);
      const reply = tab.waitForResponse('**/api/feedback');
      release();
      await (await reply).finished();
      if (part === 'reopen') await tab.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      else await tab.locator(part === 'failed' ? '#feedbackFallback' : '#feedbackStatus.success').waitFor();
      if (request.description !== initial[0] || request.contact !== initial[1]) throw Error('请求快照不正确');
      if (await description.inputValue() !== next[0] || await contact.inputValue() !== next[1]) throw Error('回执误清或未清字段 ' + part);
      if (part === 'composing') await description.dispatchEvent('compositionend', { data: '新' });
      results.push(part);
      await tab.locator('#feedbackClose').click();
      await tab.locator('#feedbackPanel.show').waitFor({ state: 'hidden' });
    }
    if (errors.length) throw Error(errors.join());
    return results;
  } finally { finishLoad(); await ctx.close(); }
}

// 断网重试与等待中返回。后来的响应不能重开已经关掉的账号框。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const context = await page.context().browser().newContext({ reducedMotion: 'reduce' });
  const errors = [], results = [];
  try {
    for (const part of ['account', 'vue-runtime', 'back', 'code']) {
      const tab = await context.newPage();
      tab.setDefaultTimeout(7000);
      tab.on('pageerror', e => errors.push(e.message));
      let count = 0, offline = true, release, reached;
      const pending = new Promise(resolve => { release = resolve; });
      const ready = new Promise(resolve => { reached = resolve; });
      const target = part === 'code' ? '**/api/account/code'
        : new RegExp('/(?:generated|dist)/' + (part === 'back' ? 'account' : part) + '(-[a-f0-9]{8})?\\.js$');
      await tab.route(target, async r => {
        count++;
        if (part === 'back' || part === 'code') {
          reached();
          await pending;
          if (part === 'code') return r.fulfill({ json: { ok: true, resendAfter: 60 } });
        } else if (offline) return r.abort('internetdisconnected');
        return r.continue();
      });
      // 共享运行时在绘集打开时就会加载。用普通法典保留账号首次加载失败的覆盖。
      if (part === 'vue-runtime') await tab.addInitScript(() => localStorage.setItem('fadian-onboarding-v1-done', '1'));
      await tab.goto(url.origin + (part === 'vue-runtime' ? '/' : '/?c=community'));
      const form = tab.locator('#accountDialog.show');
      const email = form.locator('#accountEmailInput');
      await tab.locator('[data-login-pill]').click();
      if (part === 'back' || part === 'code') {
        if (part === 'code') {
          await email.fill('demo@example.com');
          await form.locator('[data-send]').click();
        }
        await Promise.race([ready, tab.waitForTimeout(3500)]);
        if (!count) throw Error(part + ' 未发起请求');
        await tab.goBack();
        await form.waitFor({ state: 'hidden' });
        const response = tab.waitForResponse(target);
        release();
        await (await response).finished();
        await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        if (await form.count()) throw Error(part + ' 返回后弹窗重开');
        await tab.locator('[data-login-pill]').click();
      } else {
        const retry = form.locator('[data-account-retry]');
        await retry.waitFor();
        const failed = count;
        if (failed !== 1 && !(part === 'vue-runtime' && failed === 2)) throw Error(part + ' 离线请求异常 ' + count);
        offline = false;
        await retry.click();
        await email.waitFor();
        if (count !== failed + 1) throw Error(part + ' 未补拉资源或重复请求');
      }
      await email.waitFor();
      if (await email.count() !== 1 || await email.inputValue() !== '') throw Error('意外保留输入或重复挂载');
      await tab.keyboard.press('Escape');
      await form.waitFor({ state: 'hidden' });
      if (await tab.evaluate(() => history.state.layers.length)) throw Error('历史层未清空');
      results.push({ part, count });
      await tab.close();
    }
    if (errors.length) throw Error(errors.join());
    return results;
  } finally { await context.close(); }
}

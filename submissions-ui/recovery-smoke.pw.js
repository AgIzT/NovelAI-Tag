// 首次脚本断网、重复点击、延迟切换与返回。浏览器必须仍在本机预览。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机预览');
  const context = await page.context().browser().newContext({reducedMotion:'reduce'});
  const tab = await context.newPage();
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const failures = [];
  tab.on('pageerror', e => failures.push(e.message));
  const mine = tab.locator('#communityHubNav [data-my-submissions-open]');
  const panel = tab.locator('#mySubmissionsPanel.show');
  const composer = tab.locator('#submitMask.show');
  let fetched = 0, release, delayed = false;
  const hold = new Promise(resolve => { release = resolve; });
  tab.setDefaultTimeout(5000);
  try {
    // 各入口失败后，第二次点击要能补拉缺少的模块。同一次重试的双击只允许挂载一个表单。
    const retries = [];
    for (const path of ['submit.js', 'generated/composer.js', 'generated/vue-runtime.js']) {
      const retry = await context.newPage();
      retry.setDefaultTimeout(7000);
      retry.on('pageerror', error => failures.push(error.message));
      const target = '#communityCodexActions [data-open-submit]';
      const button = retry.locator(target);
      const settled = () => retry.waitForFunction(selector => !document.querySelector(selector)?.hasAttribute('aria-busy'), target);
      let attempts = 0, offline = true;
      await retry.route('**/community/' + path, route => {
        attempts++;
        return offline ? route.abort('internetdisconnected') : route.continue();
      });
      await retry.goto(url.origin + '/?c=community');
      if (path === 'generated/vue-runtime.js') {
        // 先让绘集的运行时请求失败。作品和桌面结果栏仍应可用，投稿自己的尝试另计。
        await retry.locator('[data-hub-reload]').waitFor();
        await retry.locator('#masonry .hub-card').first().waitFor();
        check(attempts > 0, '绘集没有请求运行时');
        attempts = 0;
      }
      await button.click();
      await settled();
      // 预热立即失败后，浏览器发现静态依赖时可能再请求一次。离线两次都拦，恢复后只许发一次。
      const offlineRequests = attempts;
      check(offlineRequests === 1 || (path === 'generated/vue-runtime.js' && offlineRequests === 2),
        path + ' 离线尝试次数异常 ' + attempts);
      check(!await retry.locator('#submitMask').count(), path + ' 失败留下半开弹窗');
      offline = false;
      await button.evaluate(el => { el.click(); el.click(); });
      await settled();
      await retry.locator('#submitMask.show #subDrop').waitFor();
      check(attempts === offlineRequests + 1 && await retry.locator('#submitForm').count() === 1, path + ' 重试未合并');
      if (path === 'generated/vue-runtime.js') {
        await retry.locator('#submitMask [data-close-submit]').first().click();
        await retry.locator('#submitMask.show').waitFor({ state: 'hidden' });
        await retry.evaluate(() => { window.keptSession = true; });
        await retry.locator('[data-hub-reload]').click();
        await retry.locator('#communityHubNav [data-my-submissions-open]').waitFor();
        check(await retry.evaluate(() => window.keptSession), '绘集重试不应刷新页面');
        check(await retry.evaluate(() => document.activeElement !== document.body), '重试后焦点丢失');
        check(attempts === offlineRequests + 1, '绘集未复用已加载运行时');
      }
      retries.push(path);
      await retry.close();
    }
    await tab.route('**/community/generated/my-submissions.js*', route => {
      fetched++;
      if (fetched === 1) return route.abort('internetdisconnected');
      return route.continue();
    });
    await tab.goto(url.origin + '/?c=community');
    await mine.click();
    await tab.waitForFunction(() => !document.querySelector('#communityHubNav [data-my-submissions-open]')?.hasAttribute('aria-busy'));
    check(await panel.count() === 0 && fetched === 1, '加载失败留下半开弹窗');
    await mine.evaluate(el => { el.click(); el.click(); });
    await panel.waitFor();
    check(fetched === 2 && await tab.locator('#mySubmissionsPanel').count() === 1, '重试请求未合并');
    await tab.route('**/community/submit.js', async route => {
      delayed = true;
      await hold;
      return route.continue();
    });
    const create = panel.locator('.msb-head [data-ms-new-submit]');
    await create.click();
    await create.evaluate(el => { if (!el.hasAttribute('aria-busy')) throw Error('缺少加载提示'); });
    await tab.goBack();
    await panel.waitFor({state:'hidden'});
    await tab.goForward();
    await panel.locator('.my-submissions-empty').waitFor();
    release();
    await tab.waitForFunction(() => !document.querySelector('#mySubmissionsPanel .msb-head [data-ms-new-submit]')?.hasAttribute('aria-busy'));
    check(delayed && !await composer.count(), '延迟加载后误打开投稿表单');
    check(await panel.isVisible(), '迟到的请求替换了前进后新开的投稿列表');
    check(!failures.length,failures.join(','));
    return { fetched, retries, delayed, failures, forwardRestored: true };
  } finally { release(); await context.close(); }
}

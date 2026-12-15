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
    release();
    await tab.waitForFunction(() => !document.querySelector('#mySubmissionsPanel .msb-head [data-ms-new-submit]')?.hasAttribute('aria-busy'));
    check(delayed && !await composer.count(), '延迟加载后误打开投稿表单');
    await tab.goForward();
    await panel.locator('.my-submissions-empty').waitFor();
    check(!failures.length,failures.join(','));
    return { fetched, delayed, failures, forwardRestored: true };
  } finally { release(); await context.close(); }
}

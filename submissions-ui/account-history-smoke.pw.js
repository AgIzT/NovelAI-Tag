// 仅用本机共创预览，主动挂起绘集响应。先访问另一页，确保错误的返回确实会离站。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机共创联调预览');
  const previous = url.origin + '/assets/account.css';
  const entry = url.origin + '/?c=community&q=sky';
  const results = [];
  for (const mobile of [false, true]) {
    for (const scenario of ['immediate', 'arrived', 'forward', 'close', 'script', 'reload', 'settled']) {
      const ctx = await page.context().browser().newContext({
        viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
        hasTouch: mobile, isMobile: mobile, reducedMotion: mobile ? 'reduce' : 'no-preference',
      });
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(7000);
      const errors = [];
      const check = (ok, why) => { if (!ok) throw Error(why); };
      const tap = sel => mobile ? tab.locator(sel).tap() : tab.locator(sel).click();
      const panel = tab.locator('#accountDialog.show');
      const input = panel.locator('#accountEmailInput');
      const ready = () => tab.waitForFunction(() => history.state?.route?.codex === 'community');
      const state = () => tab.evaluate(() => ({
        id: history.state?.id, parent: history.state?.parentId, depth: history.length,
        layers: history.state?.layers?.map(layer => layer.id).join(), query: history.state?.route?.q,
      }));
      const open = async () => {
        // 动效开启时先用真实按键跳过开场，此时绘集请求仍然挂起。
        await tab.locator('[data-login-pill]').waitFor({ state: 'attached' });
        if (await tab.locator('html.intro-arm').count()) await tab.keyboard.press('Shift');
        if (mobile) await tap('#moreBtn');
        await tap(mobile ? '[data-more="login"]' : '[data-login-pill]');
        if (scenario === 'script') await panel.locator('#accountLoadingTitle').waitFor();
        else await input.waitFor();
      };
      const closed = async parent => {
        await panel.waitFor({ state: 'hidden' });
        check(tab.url().startsWith(url.origin + '/?c=community'), '第一次返回离开了绘集');
        await tab.waitForFunction(id => history.state?.id === id && !history.state.layers.length, parent);
        check(!await tab.locator('#moreMenu:visible').count(), '返回后重新打开了更多菜单');
      };
      let requests = 0, release, releaseScript;
      const gate = new Promise(resolve => { release = resolve; });
      const script = new Promise(resolve => { releaseScript = resolve; });
      tab.on('pageerror', e => errors.push(e.message));
      try {
        await tab.route('**/api/account/me', r => r.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } }));
        await tab.route('**/api/community?view=public', async r => {
          requests++;
          if (scenario !== 'settled' && (scenario !== 'reload' || requests > 1)) await gate;
          await r.continue();
        });
        if (scenario === 'script') {
          await tab.route(/\/(generated|dist)\/account(-[0-9a-f]{8})?\.js$/, async r => {
            await script;
            await r.continue();
          });
        }
        await tab.goto(previous);
        await tab.goto(entry, { waitUntil: 'domcontentloaded' });
        if (scenario === 'settled' || scenario === 'reload') await ready();
        const initial = await state();
        if (scenario === 'reload') {
          await open();
          await tab.reload({ waitUntil: 'domcontentloaded' });
        }
        await open();
        const opened = await state();
        check(requests === (scenario === 'reload' ? 2 : 1), '绘集请求次数异常');
        check(opened.layers === 'accountDialog' && !!opened.parent, '没有独立的登录层');
        if (scenario !== 'reload') check(opened.depth === initial.depth + 1, '菜单转入登录多加了一层');
        if (scenario !== 'settled' && scenario !== 'reload') check(tab.url() === entry, '提前改写了深链');
        const parent = scenario === 'reload' ? initial.id : opened.parent;
        if (scenario === 'arrived' || scenario === 'reload') {
          await input.fill('draft@example.com');
          release();
          await ready();
          const current = await state();
          check(current.id === opened.id && current.layers === 'accountDialog', '首屏就绪清掉了当前弹层');
          check(await input.inputValue() === 'draft@example.com', '加载完成后登录输入丢失');
        }
        if (scenario === 'close') {
          if (mobile) await tap('#accountDialog [data-dialog-close]');
          else await tab.keyboard.press('Escape');
        } else await tab.goBack();
        await closed(parent);
        if (scenario === 'forward') {
          await tab.goForward();
          await input.waitFor();
          check((await state()).id === opened.id, '前进没有复用登录层');
          await tab.goBack();
          await closed(parent);
        }
        if (scenario === 'script') {
          const download = tab.waitForResponse(/\/(generated|dist)\/account(-[0-9a-f]{8})?\.js$/);
          releaseScript();
          await (await download).finished();
        }
        release();
        await ready();
        check(!await panel.count() && (await state()).query === 'sky', '关窗后被异步结果重开或丢失查询');
        if (scenario === 'immediate') {
          await tab.goForward();
          await input.waitFor();
          check((await state()).query === 'sky', '前进恢复了未就绪的路由');
          await tab.goBack();
          await closed(parent);
        }
        check(requests === (scenario === 'reload' ? 2 : 1), '开关登录框不应重发绘集请求');
        await tab.goBack();
        check(tab.url() === previous, '多了一次空返回或无法离开');
        check(!errors.length, errors.join());
        results.push({ mobile, scenario });
      } catch (error) {
        throw Error((mobile ? '手机' : '桌面') + ' ' + scenario + ' ' + error.message);
      } finally { release(); releaseScript(); await ctx.close(); }
    }
  }
  return results;
}

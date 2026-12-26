// 账号侧辅助按钮、长邮箱、键盘、历史与三个 Vue 入口的共享依赖。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const results = [], failures = [];
  const widths = [320, 360, 375, 390, 430, 600, 601, 820, 900, 901, 1366];
  const domain = 'digitalillustrationandconceptartdemonstration.example.org';
  for (const width of widths) {
    const mobile = width <= 900;
    const ctx = await page.context().browser().newContext({
      viewport: { width, height: mobile ? (width === 375 ? 667 : 812) : 900 },
      isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(6500);
    const metrics = [], loads = [];
    const user = { id: 'layout', uid: 21884, profileRevision: 1, createdAt: 1795420912000,
      emailMasked: 'de***@' + domain, displayName: '试试这个很长的账号名称和创作者个人主页' };
    const tap = sel => mobile ? tab.locator(sel).first().tap() : tab.locator(sel).first().click();
    const check = (ok, reason) => { if (!ok) failures.push(width + ' ' + reason); };
    const root = tab.locator('#accountDialog.show');
    const layers = () => tab.evaluate(() => history.state.layers.map(x => x.id));
    const measure = async (view, selector) => {
      const button = root.locator(selector).first();
      await button.waitFor();
      const metricsNow = await button.evaluate(btn => {
        const panel = btn.closest('.acct-modal-panel');
        const wrap = panel.querySelector('.acct-modal-body');
        const head = panel.querySelector('.acct-modal-head');
        const rect = btn.getBoundingClientRect();
        return [Math.round(rect.width), Math.round(rect.height),
          Math.max(panel.scrollWidth - panel.clientWidth, wrap.scrollWidth - wrap.clientWidth, head.scrollWidth - head.clientWidth,
            panel.clientWidth - innerWidth, document.documentElement.scrollWidth - innerWidth)];
      });
      metrics.push([view, ...metricsNow]);
      check(metricsNow[2] < 2, view + ' 横向溢出 ' + metricsNow[2]);
      if (view === 'profile' || view === 'security') check(metricsNow[0] < 150 && metricsNow[1] >= 26, view + ' 辅助按钮尺寸错误');
    };
    tab.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (/\/(generated|dist)\/(hub|account|vue-runtime|composer|my-submissions|submit)(-[0-9a-f]{8})?\.js$/.test(path)) loads.push(path);
    });
    tab.on('pageerror', e => failures.push(width + ' ' + e.message));
    await tab.route('**/api/account/me', r => r.fulfill({ json: { ok: true, user } }));
    await tab.route('**/api/account/submissions', r => r.fulfill({ json: { ok: true, userId: user.id, submissions: [] } }));
    await tab.route('**/api/account/code', r => r.fulfill({ json: { ok: true, resendAfter: 12 } }));
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, userId: user.id, cursor: 0, generation: 1, snapshots: [] } }));
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
      await tab.locator('#communityHubNav .hub-params').waitFor({ state: 'attached' });
      if ([390, 820, 1366].includes(width)) await tab.evaluate(() => document.body.classList.add('dark'));
      const open = mobile ? '#moreBtn' : '[data-account-btn]';
      await tap(open);
      const account = mobile ? '[data-more="account"]' : '[data-pop="account"]';
      const stable = await tab.locator(account).evaluate(async b => {
        b.focus();
        window.dispatchEvent(new Event('offline'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return b.isConnected && b === document.activeElement;
      });
      check(stable, '状态变化导致入口失焦');
      check(loads.length === 2 && loads.some(p => p.includes('/hub')) && loads.some(p => p.includes('/vue-runtime')),
        '绘集打开菜单时不应提前加载账号或投稿面板 ' + loads);
      await tap(account);
      await measure('overview', '[data-tab="overview"]');
      await tap('[data-tab="security"]');
      await measure('security', '[data-toggle-email]');
      await tap('[data-toggle-email]');
      await root.locator('#accountNewEmail').fill('demo@' + domain);
      await tap('[data-send-email]');
      await measure('code', '[data-email-code] .otp-cell');
      await tap('#accountDialog .acct-avatar-trigger');
      await measure('profile', '[data-avatar-reset]');
      await tap('#accountDialog footer [data-leave]');
      await root.locator('[data-tab="security"][aria-selected=true]').waitFor();
      check((await layers()).join() === 'accountDialog', '账号内换页多出历史层');
      await tab.goBack();
      await root.waitFor({ state: 'hidden' });
      check(!(await layers()).length, '返回未清空历史层');
      if (width === 375 || width === 1366) {
        await tap('#communityCodexActions [data-open-submit]');
        await tab.locator('#submitMask.show #subDrop').waitFor();
        await tap('#submitMask [data-close-submit]');
        await tab.locator('#submitMask.show').waitFor({ state: 'hidden' });
        await tap(open);
        await tap(mobile ? '[data-more="submissions"]' : '[data-pop="submissions"]');
        await tab.locator('#mySubmissionsPanel.show').waitFor();
        check(loads.filter(p => p.includes('vue-runtime')).length === 1 && loads.some(p => p.includes('my-submissions')), '跨面板重复加载 Vue');
      }
      results.push({ width, metrics });
    } finally { await ctx.close(); }
  }
  if (failures.length) throw Error(failures.join(' / '));
  return results;
}

// 隔离的本机共创预览。拦截账号接口，不发信。原始模块和 --dist 两种首页都要能打开。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机共创联调预览');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const results = [];
  for (const mobile of [false, true]) {
    const context = await page.context().browser().newContext({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(7000);
    const errors = [], loads = [], attempts = [];
    const panel = tab.locator('#accountDialog.show');
    const input = panel.locator('#accountEmailInput');
    const otp = panel.locator('.otp-cell');
    const touch = el => mobile ? el.tap() : el.click();
    const layers = () => tab.evaluate(() => history.state?.layers?.map(layer => layer.id) || []);
    const open = async () => {
      if (mobile) await touch(tab.locator('#moreBtn'));
      await touch(tab.locator(mobile ? '[data-more="login"]' : '[data-login-pill]'));
      await input.waitFor();
    };
    const user = { id: 'local-login', uid: 102, emailMasked: 'd***@example.com', profileRevision: 1 };
    let codes = 0;
    tab.on('pageerror', err => errors.push(err.message));
    tab.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (/\/(generated|dist)\/(hub|account|vue-runtime|composer|my-submissions)(-[a-f0-9]{8})?\.js$/.test(path)) loads.push(path);
    });
    await tab.route('**/api/account/me', r => r.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } }));
    await tab.route('**/api/account/code', r => {
      codes++;
      const { email, purpose } = r.request().postDataJSON();
      if (email !== 'demo@example.com' || purpose !== 'login') errors.push('验证码请求参数错误');
      return r.fulfill({ json: { ok: true, resendAfter: 1 } });
    });
    await tab.route('**/api/account/login', r => {
      const { code } = r.request().postDataJSON();
      attempts.push(code);
      return code === '654321' ? r.fulfill({ json: { ok: true, user } })
        : r.fulfill({ status: 400, json: { code: 'BAD_CODE', error: '验证码错误' } });
    });
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, rows: [], entries: [], seq: 0, hasMore: false } }));
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('[data-more="login"]').waitFor({ state: 'attached' });
      await tab.locator('#communityHubNav .hub-params').waitFor({ state: 'attached' });
      check(loads.length === 2 && loads.some(p => p.includes('/hub')) && loads.some(p => p.includes('/vue-runtime')),
        '打开绘集时只应加载筛选组件与共享 Vue ' + loads);
      await open();
      check(loads.length === 3 && loads[2].includes('/account'), '登录时只应新增账号面板 ' + loads);
      check((await layers()).join() === 'accountDialog', '登录不应叠加更多菜单历史');
      const received = panel.getByRole('button', { name: '输入已收到的验证码' });
      check(!await received.count(), '普通登录不应显示本机预览入口');
      await input.fill('abc');
      await touch(panel.locator('[data-send]'));
      await panel.locator('[data-error]:visible').waitFor();
      check(!codes, '无效邮箱发了请求');
      await input.fill('demo@example.com');
      await touch(panel.locator('[data-privacy]'));
      await panel.locator('#accountPrivacyTitle').waitFor();
      await tab.keyboard.press('Escape');
      check(await input.inputValue() === 'demo@example.com', '隐私说明返回时邮箱丢失');
      // 仅在隔离页面模拟 preview_server 的标记，账号请求仍由上面的拦截器接管。
      await tab.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await tab.evaluate(() => document.head.append(Object.assign(document.createElement('meta'),
        { name: 'atlas-preview-accounts', content: 'production' })));
      await open();
      await input.fill('abc');
      await touch(received);
      await panel.locator('[data-error]:visible').waitFor();
      await input.fill('demo@example.com');
      await touch(received);
      await otp.first().waitFor();
      check(!codes && !attempts.length, '输入已有验证码不应请求发码或自动登录');
      await tab.locator('meta[name="atlas-preview-accounts"]').evaluate(el => el.remove());
      await touch(panel.locator('[data-change]'));
      check(await input.inputValue() === 'demo@example.com' && !await received.count(), '换邮箱时应保留地址并重新判断预览环境');
      await touch(panel.locator('[data-send]'));
      await otp.first().waitFor();
      await touch(panel.locator('[data-resend]:enabled'));
      await tab.waitForFunction(() => document.querySelector('.otp-cell') === document.activeElement);
      check(codes === 2, '重发次数错误');
      await otp.first().fill('123456');
      await panel.locator('.otp-cell.is-error').first().waitFor();
      check(await otp.evaluateAll(cells => cells.map(x => x.value).join('')) === '123456', '输错时应保留验证码');
      await otp.nth(2).fill('8');
      await tab.keyboard.press('ArrowLeft');
      check(attempts.join() === '123456', '修正中间一格时提前提交了');
      await otp.nth(4).evaluate(el => {
        const data = new DataTransfer();
        data.setData('text/plain', '654 321');
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await panel.waitFor({ state: 'hidden' });
      check(attempts.join() === '123456,654321' && !(await layers()).length, '粘贴验证码应只提交一次并收起');
      await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
      check(!errors.length, errors.join());
      results.push({ mobile, codes, attempts: attempts.length, loads });
    } finally { await context.close(); }
  }
  return results;
}

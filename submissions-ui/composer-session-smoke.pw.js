// 只在本机共创预览运行，账号和上传都在这里拦截。新建上下文模拟首次打开。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机共创预览');
  const results = [];
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  for (const scenario of ['pending', 'unavailable', 'closed', 'reopened', 'failed']) {
    const unconfirmed = scenario === 'pending' || scenario === 'unavailable';
    const ctx = await page.context().browser().newContext({ reducedMotion: 'reduce' });
    const tab = await ctx.newPage(), errors = [];
    tab.setDefaultTimeout(6500);
    const el = sel => tab.locator(sel).first();
    const form = el('#submitMask.show');
    const open = () => el('#communityCodexActions [data-open-submit]').click();
    const add = () => tab.evaluate(async () => {
      const files = new DataTransfer();
      const image = await (await fetch('/demo/return.png')).blob();
      files.items.add(new File([image], 'trial.png', { type: 'image/png' }));
      const input = document.querySelector('#subFile');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    let resume, started, upload, identityDelayed = false;
    const gate = new Promise(resolve => { resume = resolve; });
    const sending = new Promise(resolve => { started = resolve; });
    tab.on('pageerror', e => errors.push(e.message));
    if (scenario === 'unavailable') await tab.route(/\/(app|dist)\/account-ui(-[a-f0-9]{8})?\.js$/, route => {
      identityDelayed = true;
      return route.abort();
    });
    await tab.route('**/api/account/me**', async route => {
      if (scenario === 'pending') {
        identityDelayed = true;
        await gate;
        return route.fulfill({ json: { ok: true, user: { id: 'late-account', uid: 10042, emailMasked: 'x***@example.test' } } });
      }
      return route.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } });
    });
    await tab.route('**/api/submit-upload', route => {
      upload = route.request().postDataJSON();
      return route.fulfill({ json: { ok: true, missing: [] } });
    });
    await tab.route('**/api/submit', async route => {
      started();
      await gate;
      if (scenario === 'failed') return route.fulfill({ status: 400, json: { error: '模拟拒绝' } });
      return route.fulfill({ json: { ok: true, id: 'session-work', ownerToken: 'fixture' } });
    });
    try {
      await tab.goto(origin + '/?c=community');
      await open();
      await form.waitFor();
      await tab.evaluate(() => {
        const send = window.fetch;
        window.fetch = (path, options) => {
          if (path === '/api/submit') window.sentIdentity = {
            user: options.body.get('expectedUserId'), anonymous: options.body.get('anonymous'),
          };
          return send(path, options);
        };
      });
      await add();
      await el('#subGo:enabled').waitFor();
      await el('[aria-controls="subCommentBody"]').click();
      await el('#subComment').fill('只属于第一篇');
      await el('#subTags').fill('旧话题');
      await el('#subTags').press('Enter');
      await el('#subConsentWrap').click();
      check(await el('#subBylineName').innerText() === '匿名投稿', '不是匿名场景');
      await el('#subGo').click();
      await Promise.race([sending, tab.waitForTimeout(4000)]);
      const identity = await tab.evaluate(() => window.sentIdentity);
      check(identity, '未提交');
      check(upload.expectedUserId === '' && identity.user === '' && identity.anonymous === '1',
        '匿名表单的两步请求都应锁定游客且明确匿名');
      if (unconfirmed) {
        check(identityDelayed, '未触发账号延迟或加载失败');
      } else {
        await el('#submitMask [data-close-submit]').click();
        await form.waitFor({ state: 'hidden' });
        if (scenario === 'reopened') { await open(); await form.waitFor(); }
      }
      const response = tab.waitForResponse('**/api/submit');
      resume();
      await (await response).finished();
      if (unconfirmed) {
        await el('#subSuccess').waitFor();
      } else if (scenario === 'failed') {
        await tab.waitForFunction(() => !document.querySelector('#subGo').disabled);
        await open();
        await el('#subGo').waitFor();
        check(await el('#subConsent').isChecked() && await el('#subComment').inputValue() === '只属于第一篇',
          '失败的原稿被误清空');
      } else {
        await tab.waitForFunction(() => localStorage.getItem('fadian-community-owner-v1:session-work'));
        if (scenario === 'closed') await open();
        await form.waitFor();
        await el('#subEmptyWrap').waitFor();
        check(!await el('#subSuccess').isVisible(), '旧回执打开了成功页');
        await add();
        await el('#subGo:enabled').waitFor();
        check(!await el('#subConsent').isChecked() && !await el('#subComment').inputValue()
          && !await el('[data-topic-tag="旧话题"]').count(), '下一篇继承了已提交稿的授权、说明或话题');
      }
      check(!errors.length, errors.join());
      results.push(scenario);
    } finally { resume(); await ctx.close(); }
  }
  return results;
}

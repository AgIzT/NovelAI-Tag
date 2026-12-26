// 两张演示图。模拟限额、响应丢失、重新提交与游客认领，不向联调库写入。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅供本机联调预览');
  const ctx = await page.context().browser().newContext({reducedMotion:'reduce'});
  const tab = await ctx.newPage(), form = tab.locator('#submitMask.show');
  const errors = [], starts = [], writes = [], parts = [], claims = [];
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const author = { id: 'owner', uid: 1042, emailMasked: 'o***@example.org' };
  const peer = await ctx.newPage();
  let account = null, revision = 0;
  // 让当前页面通过真实的会话刷新路径响应另一个标签页，避免打包版导入一份独立的源码状态。
  await tab.route('**/api/account/me**', route => account
    ? route.fulfill({ json: { ok: true, user: account } })
    : route.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } }));
  await tab.route('**/api/sync/**', route => route.fulfill({
    json: { ok: true, userId: author.id, cursor: 0, generation: 1, snapshots: [] },
  }));
  const signIn = async user => {
    account = user ? { ...user, profileRevision: ++revision } : null;
    await peer.evaluate(user => {
      if (user) localStorage.setItem('fadian-account-hint', JSON.stringify(user));
      else localStorage.removeItem('fadian-account-hint');
    }, account);
    await tab.waitForFunction(user => user
      ? document.querySelector('[data-account-btn]') && window.lastComposerUser?.profileRevision === user.profileRevision
      : !window.lastComposerUser && document.querySelector('[data-login-pill]'), account);
  };
  const add = n => tab.evaluate(async n => {
    const bag = new DataTransfer();
    const blob = await (await fetch('/demo/return.png')).blob();
    for (let i = 0; i < n; i++) {
      const image = i === 0 ? blob : await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
      bag.items.add(new File([image], 'sky-' + i + '.png', {type:'image/png'}));
    }
    const input = document.querySelector('#subFile');
    input.files = bag.files;
    input.dispatchEvent(new Event('change', {bubbles:true}));
  }, n);
  const go = form.locator('#subGo');
  const click = sel => form.locator(sel).click();
  tab.setDefaultTimeout(7000);
  tab.on('pageerror', err => errors.push(err.message));
  await tab.route('**/api/submit-upload', async route => {
    const req = route.request(), headers = req.headers();
    if (req.method() === 'PUT') {
      parts.push(headers['x-upload-part']);
      return route.fulfill({json:{ok:true}});
    }
    const data = req.postDataJSON();
    starts.push({id:headers['idempotency-key'], user:data.expectedUserId});
    return route.fulfill({json:{ok:true, today:{remaining:starts.length === 1 ? 1 : 6}, missing:['0.preview','0.original']}});
  });
  await tab.route('**/api/submit', async route => {
    writes.push(route.request().headers()['idempotency-key']);
    if (writes.length === 2) return route.abort('internetdisconnected');
    const id = 'work-' + writes.length;
    const count = writes.length === 1 ? 5 : 6;
    const guest = writes.length === 4;
    return route.fulfill({json:{ok:true,id,ownerToken:'fixture',accountLinked:!guest,
      today:guest ? {count:1,limit:2,remaining:1} : {count,limit:8,remaining:8-count}}});
  });
  await tab.route('**/api/account/submissions**', route => {
    if (route.request().method() === 'POST') {
      const {items, expectedUserId} = route.request().postDataJSON();
      claims.push([expectedUserId, ...items.map(item => item.id)]);
      return route.fulfill({json:{ok:true, results:items.map(({id}) => ({id,status:'linked'}))}});
    }
    return route.fulfill({json:{ok:true,userId:'owner',submissions:[]}});
  });
  try {
    await peer.goto(url.origin + '/assets/favorites-library.css');
    await tab.addInitScript(() => {
      document.addEventListener('account:changed', event => { window.lastComposerUser = event.detail.user; });
    });
    await tab.goto(url.origin + '/?c=community');
    await tab.locator('[data-login-pill]').first().waitFor();
    await tab.locator('#communityCodexActions [data-open-submit]').click();
    await form.locator('#subDrop').waitFor();
    await tab.evaluate(() => {
      const send = window.fetch;
      window.bodyChecks = [];
      window.fetch = (path, init) => {
        if (path === '/api/submit') window.bodyChecks.push(Object.fromEntries(init.body.entries()));
        return send(path, init);
      };
    });
    await add(2);
    await form.locator('[data-pick="1"]').waitFor();
    await signIn(author);
    check(await form.locator('#subBylineName').innerText() === '用户 #1042' && await form.locator('[data-submit-edit-profile]').isVisible(), '账号默认署名缺失');
    await signIn({...author, displayName:'星尘', authorUrl:'https://example.org/'});
    check(await form.locator('#subBylineName').innerText() === '星尘' && (await form.locator('#subBylineNote').innerText()).includes('主页'), '资料更新未反映到投稿页');
    await click('#subAnonymous');
    check(await form.locator('#subBylineName').innerText() === '匿名投稿', '本次匿名开关失效');
    await signIn(null);
    check(!await form.locator('#subAnonymous').isChecked() && await form.locator('#subAnonymousWrap').isHidden() &&
      await form.locator('#subAccount').isVisible(), '退出登录仍沿用账号署名');
    await click('#subZone [data-zone="nsfw"]');
    check(await form.locator('[data-zone="sfw"]').getAttribute('aria-checked') === 'true', '游客未登录就切换了分区');
    await tab.locator('#accountDialog.show [data-dialog-close]').click();
    await tab.locator('#accountDialog.show').waitFor({state:'hidden'});
    await signIn(author);
    await click('[data-mode="batch"]');
    await go.click();
    await form.locator('#subConsent[aria-invalid="true"]:focus').waitFor();
    await click('#subConsentWrap');
    const prompt = form.locator('[data-batch-index="1"] [data-batch-field="prompt"]');
    await prompt.fill('');
    await go.click();
    check(await prompt.evaluate(el => el === document.activeElement && el.getAttribute('aria-invalid') === 'true'), '未聚焦缺词的图片');
    await prompt.fill('landscape, calm lake');
    await go.click();
    const model = form.locator('[data-batch-index="1"] [data-batch-field="model"]');
    check(await model.evaluate(el => el === document.activeElement && el.getAttribute('aria-invalid') === 'true')
      && (await form.locator('#subErr').innerText()).includes('图 2'), '缺少模型时没有定位到第 2 张图');
    check(!starts.length && !parts.length && !writes.length, '缺少模型时不应上传任何图片');
    await model.click();
    await click('.compose-choice-empty');
    await model.click();
    await click('[data-value="Krea2"]');
    check(await model.innerText() === 'Krea2', '主动不指定后不能更换模型');
    await click('.sub-topic-add');
    await form.locator('#subTags').fill('#远山，云海');
    await go.click();
    await form.locator('#subErr').filter({hasText:'今天还可以投 1 篇'}).waitFor();
    check(!parts.length && !writes.length, '超出当天篇数时已传图或投稿');
    await go.click();
    await form.locator('#subProgress').filter({hasText:'已提交'}).waitFor();
    await form.locator('#subGo:enabled').waitFor();
    check(await go.innerText() === '提交剩余 1 条' && (await form.locator('#subErr').innerText()).includes('「提交剩余 1 条」'),
      '中断提示没有指向剩余投稿按钮');
    check(writes.length === 2 && starts.length === 3 && parts.length === 4 && await prompt.isDisabled() &&
      await form.locator('#subTags').isDisabled() && await form.locator('[data-mode="set"]').isDisabled(), '响应中断后没有按篇冻结');
    await go.click();
    await form.locator('#subSuccess').waitFor();
    check(await form.locator('#submitTitle').innerText() === '投稿已提交' && await form.locator('#subSuccessNote').isHidden()
      && !(await form.locator('#subSuccess').innerText()).includes('已提交'), '成功页重复提示');
    const fields = await tab.evaluate(() => window.bodyChecks);
    check(JSON.parse(fields[1].imagesMeta)[0].model === 'Krea2', '未按图提交模型');
    check(fields.every(row => row.tags === '远山, 云海'), '批量提交或重试未保留自定义话题');
    check(writes.length === 3 && writes[1] === writes[2] && writes[0] !== writes[1] &&
      starts.length === 3 && parts.length === 4 && JSON.stringify(fields[1]) === JSON.stringify(fields[2]) &&
      fields[1].expectedUserId === 'owner' && fields[1].uploaded === '1' && fields[1].prompt === 'landscape, calm lake',
      '成功稿重复上传或失败稿没有原样重试');
    check((await form.locator('#subTodayNote').innerText()).includes('投了 6 篇') && await form.locator('[data-bind-submission]').isHidden(), '跨第 5 篇提醒不正确');
    await click('[data-submit-another]');
    await signIn(null);
    await add(1);
    await form.locator('#subPrompt').waitFor();
    check(!await form.locator('#subConsent').isChecked(), '新稿继承了上次授权');
    await click('#subConsentWrap');
    await go.click();
    await form.locator('[data-bind-submission]').waitFor();
    check((await form.locator('#subClaimNote').innerText()).includes('公开页面改用账号署名'), '游客绑定前未说明公开署名变化');
    check(await form.locator('#subTodayNote').isHidden(), '游客仍显示账号限额提醒');
    await signIn(author);
    await click('[data-bind-submission]');
    await form.locator('#subSuccessNote').filter({hasText:'已加入账号'}).waitFor();
    check(claims.length === 1 && claims[0].join() === 'owner,work-4', '认领了其它稿件');
    check(!errors.length, errors.join(','));
    return {uploads:parts.length, requests:writes.length, retriedOnce:true, linked:claims.length, errors};
  } finally { await ctx.close(); }
}

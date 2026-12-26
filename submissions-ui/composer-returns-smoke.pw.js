// 仅本机预览。独立触屏会话，所有投稿写入都由页面拦截，不改动预览库。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅供本机共创预览');
  const results = [];
  for (const width of [320, 390, 820]) {
    const ctx = await page.context().browser().newContext({
      viewport: { width, height: width === 320 ? 667 : 890 }, hasTouch: true, isMobile: true,
      reducedMotion: 'reduce', colorScheme: width === 390 ? 'dark' : 'light',
    });
    const tab = await ctx.newPage(), form = tab.locator('#submitMask.show');
    tab.setDefaultTimeout(5500);
    const errors = [], restricted = [], writes = [];
    const check = (ok, message) => { if (!ok) throw Error(width + ' ' + message); };
    const tap = selector => form.locator(selector).tap();
    const text = key => Array.from({ length: 60 }, (_, i) => key + i).join(', ');
    const user = { id: 'return-owner', uid: 10011, displayName: '投稿者', emailMasked: 't***@example.com' };
    const make = (id, title, authorUid, prompt, extras = {}) => ({
      id, title, submitter: '作者' + authorUid, authorUid, prompt, category: ['整图分享'], createdAt: Date.now() - 15000,
      firstPublishedAt: Date.now() - 12000, images: [{file: '/demo/return.png', width: 512, height: 768}], ...extras,
    });
    const entries = [
      make('aaaaaaaa', '绿海', 10001, text('waves')),
      make('bbbbbbbb', '长空', 10002, text('sky')),
      make('cccccccc', '同账号', user.uid, text('waves')),
      make('dddddddd', '另一分区', 10003, text('waves'), { nsfw: true, images: [{file:'/demo/return.png?restricted'}] }),
      make('eeeeeeee', '只读作品', 10004, text('waves'), { catalogSource:'production-public' }),
    ];
    tab.on('pageerror', e => errors.push(e.message));
    tab.on('request', r => { if (r.url().includes('restricted')) restricted.push(r.url()); });
    await tab.route('**/api/account/me', route => route.fulfill({json:{ok:true,user}}));
    await tab.route('**/api/account/submissions**', route => route.fulfill({json:{ok:true,userId:user.id,submissions:[]}}));
    await tab.route('**/api/sync/**', route => route.fulfill({json:{ok:true,rows:[],entries:[],seq:0,hasMore:false}}));
    await tab.route('**/api/community?view=public', route => route.fulfill({json:{entries,features:{nsfwZone:true,likes:false}}}));
    await tab.route('**/api/community?view=my-likes', route => route.fulfill({json:{available:false,ids:[]}}));
    await tab.route('**/api/submit-upload', route => route.fulfill({json:{ok:true,missing:[]}}));
    await tab.route('**/api/submit', route => {
      writes.push(route.request().headers()['idempotency-key']);
      return route.fulfill({json:{ok:true,id:'posted-' + writes.length, accountLinked:true}});
    });
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('#communityCodexActions [data-open-submit]').first().evaluate(el => el.click());
      await form.locator('#subDrop').waitFor();
      await tab.evaluate(async () => {
        const bag = new DataTransfer(), send = window.fetch;
        window.returnBodies = [];
        window.fetch = (path, init) => {
          if (path === '/api/submit') window.returnBodies.push(init.body.get('returnSourceIds'));
          return send(path, init);
        };
        for (let i = 0; i < 2; i++) {
          const blob = await new Promise(resolve => document.createElement('canvas').toBlob(resolve));
          bag.items.add(new File([blob], 'demo-' + i + '.png', {type:'image/png'}));
        }
        const input = document.querySelector('#subFile');
        input.files = bag.files;
        input.dispatchEvent(new Event('change', {bubbles:true}));
      });
      await form.locator('[data-pick="1"]').waitFor();
      await form.locator('#subPrompt').fill('short');
      await tap('[data-pick="1"]');
      await form.locator('#subPrompt').fill(text('waves'));
      await form.locator('.return-question').filter({hasText:'绿海'}).waitFor();
      check(await form.locator('[data-return-yes]').innerText() === '添加为返图', '单作品确认文案错误');
      check(await form.locator('[data-return-no]').innerText() === '没有参考', '未参考文案错误');
      await tap('[data-return-yes]');
      await tap('[data-mode="batch"]');
      const row = i => form.locator('[data-batch-index="' + i + '"]');
      check(await row(0).locator('.return-chip').count() === 0 && await row(1).locator('.return-chip').count() === 1,
        '拆条后必须把返图关系留给对应的图');
      await row(0).locator('[data-batch-field="prompt"]').fill(text('sky'));
      await row(0).locator('[data-return-no]').tap();
      await row(0).locator('[data-batch-field="prompt"]').fill(text('waves') + ', forest');
      await row(0).locator('.return-exact').waitFor({state:'hidden'});
      await row(1).locator('[data-return-open]').tap();
      const dialog = form.locator('dialog[open]');
      await dialog.locator('.return-option').first().waitFor();
      check(await dialog.locator('.return-option').count() === 2, '同账号、其它分区或只读预览进入候选');
      await dialog.locator('input[type=search]').fill('长空');
      await dialog.locator('.return-option').tap();
      await dialog.locator('[data-return-save]').tap();
      check(await row(1).locator('.return-chip').count() === 2, '手动多来源失败');
      check(await row(0).locator('.return-question').count() === 0 && await row(0).locator('.return-chip').count() === 0,
        '没有参考后重问或关联到其它行');
      await tap('[data-mode="set"]');
      await tap('[data-mode="batch"]');
      check(await row(0).locator('.return-chip').count() === 0 && await row(1).locator('.return-chip').count() === 2, '重复拆合串行');
      await row(1).locator('[data-return-open]').tap();
      await dialog.locator('.return-option').first().waitFor();
      await tab.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      check(await form.isVisible(), '关闭来源面板误关投稿框');
      const overflow = await form.evaluate(node => Array.from(node.querySelectorAll('#submitForm,.compose-work,.return-sources'))
        .some(el => el.scrollWidth > el.clientWidth + 1));
      check(!overflow, '手机返图表单横向溢出');
      if (width === 820) {
        await tap('#subZone [data-zone="nsfw"]');
        await tab.locator('#nsfwAccept').tap();
        await form.locator('#subZone [data-zone="nsfw"][aria-checked="true"]').waitFor();
        check(await form.locator('.return-chip').count() === 0, '切区后保留了异区来源');
        await row(1).locator('[data-return-open]').tap();
        await dialog.locator('.return-option .return-veil').waitFor();
        check(await dialog.locator('.return-option').count() === 1, '受限区混入常规作品');
        await dialog.locator('.return-option').tap();
        await dialog.locator('[data-return-save]').tap();
        await tap('#subZone [data-zone="sfw"]');
        check(await form.locator('.return-chip').count() === 0, '常规区带回了受限区来源');
        await row(1).locator('[data-return-open]').tap();
        for (const name of ['绿海','长空']) await dialog.locator('.return-option').filter({hasText:name}).tap();
        await dialog.locator('[data-return-save]').tap();
      }
      for (const i of [0,1]) {
        await row(i).locator('[data-batch-field="model"]').tap();
        await tap('.compose-choice-empty');
      }
      await tap('#subConsentWrap');
      await tap('#subGo');
      await form.locator('#subSuccess').waitFor();
      const bodies = await tab.evaluate(() => window.returnBodies);
      check(writes.length === 2 && bodies[0] === null && bodies[1] === JSON.stringify(['aaaaaaaa','bbbbbbbb']),
        '逐张提交关联错误 ' + JSON.stringify(bodies));
      check(!errors.length && !restricted.length, errors.join(' / ') || '分区图片泄漏');
      results.push({width, bodies, overflow});
    } finally { await ctx.close(); }
  }
  // 合并后公开显示套图标题，作者保存时保留原 ID，解除关联后不再允许新选晚发套图。
  const context = await page.context().browser().newContext({viewport:{width:1366,height:900}});
  const tab = await context.newPage(), errors = [], writes = [];
  const check = (ok, message) => { if (!ok) throw Error(message); };
  tab.setDefaultTimeout(7000);
  tab.on('pageerror', e => errors.push(e.message));
  const panel = tab.locator('#mySubmissionsPanel.show');
  const edit = panel.locator('.msb-drawer [data-owner-action="edit"]');
  const saveButton = panel.locator('[data-owner-action="save"]');
  const id = '99999999';
  const fields = {title:'旧返图', tags:[], category:'场景氛围', comment:'', anonymous:true, coverIndex:0, returnSourceIds:['bbbbbbbb']};
  const make = (id,title,createdAt) => ({id,title,createdAt,firstPublishedAt:createdAt,category:['整图分享'],images:[{file:'/demo/return.png'}]});
  const entries = [make('aaaaaaaa','合并套图',200), make('dddddddd','其它',50), make('eeeeeeee','太晚',250)];
  await tab.route('**/api/community?view=public', route => route.fulfill({json:{entries,entryAliases:{bbbbbbbb:'aaaaaaaa'}}}));
  await tab.route('**/api/community-owner', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'draft') return route.fulfill({json:{
      ok:true, id, scope:'full', status:'pending', createdAt:100, fields, limits:{tags:8},
      prompt:'landscape', negative:'', images:['/demo/return.png'], characters:0,
    }});
    if (body.action === 'edit') {
      writes.push(body.fields);
      Object.assign(fields, body.fields);
    } else if (body.action !== 'status') { errors.push('意外写操作 ' + body.action); return route.abort(); }
    return route.fulfill({json:{ok:true,id,status:'pending',title:fields.title,category:fields.category,imageCount:1}});
  });
  try {
    await tab.goto(url.origin + '/?c=community');
    await tab.evaluate(id => localStorage.setItem('fadian-community-owner-v1:' + id, JSON.stringify({
      id, title:'原始标题', createdAt:Date.now(), ownerToken:'fixture',
    })), id);
    await tab.locator('#communityHubNav [data-my-submissions-open]').click();
    await panel.locator('.msb-card').click();
    await panel.locator('.msb-prompt-pre').first().waitFor();
    await edit.click();
    const chip = panel.locator('.return-chip').filter({hasText:'合并套图'});
    const picker = panel.locator('dialog[open]');
    const merged = picker.locator('.return-option').filter({hasText:'合并套图'});
    await chip.waitFor();
    await panel.locator('[data-return-open]').click();
    check(await merged.getAttribute('aria-pressed') === 'true', '旧来源未显示已选');
    check(await picker.locator('.return-option').count() === 2, '不可选来源可见');
    await picker.locator('.return-option').filter({hasText:'其它'}).click();
    await picker.locator('[data-return-save]').click();
    await saveButton.click();
    await panel.getByText('已保存修改', {exact:true}).waitFor();
    check(writes[0].returnSourceIds.join() === 'bbbbbbbb,dddddddd', '应保留原始 ID');
    await edit.click();
    await chip.locator('button').click();
    await panel.locator('[data-return-open]').click();
    await picker.locator('.return-option').first().waitFor();
    check(await merged.count() === 0, '晚发套图不应可重新选择');
    await picker.locator('[data-return-save]').click();
    await saveButton.click();
    await panel.getByText('已保存修改', {exact:true}).waitFor();
    check(writes[1].returnSourceIds.join() === 'dddddddd','旧来源未清除');
    check(!errors.length, errors.join(','));
    return {results, writes};
  } finally { await context.close(); }
}

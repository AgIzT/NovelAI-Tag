// 模拟登录账号，验证手机「更多」和电脑头像入口。用普通演示 PNG 测分区开关与跨标签页撤权。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机共创联调预览');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const results = [];
  for (const mobile of [true,false]) {
    const context = await page.context().browser().newContext({
      viewport:mobile ? {width:390,height:844} : {width:1366,height:900}, hasTouch:mobile, isMobile:mobile, reducedMotion:'reduce',
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(6000);
    const errors = [], images = [];
    tab.on('pageerror', e => errors.push(e.message));
    tab.on('request', req => { if (req.url().includes('?restricted')) images.push(req.url()); });
    const tap = el => mobile ? el.tap() : el.click();
    const user = {id:'owner-smoke',uid:10143,displayName:'本机演示',emailMasked:'d***@example.com',createdAt:Date.now()};
    const item = {id:'mixed', title:'演示图', nsfw:true, status:'pending', createdAt:Date.now(), category:'场景',
      imageCount:2, thumbnail:'/demo/return.png?restricted'};
    const sheet = tab.locator('#mySubmissionsPanel.show');
    const imagesInPanel = sheet.locator('img[src*="restricted"]');
    await tab.route('**/api/account/me', route => route.fulfill({json:{ok:true,user}}));
    await tab.route('**/api/account/submissions', route => route.fulfill({json:{ok:true,userId:user.id,submissions:[item]}}));
    await tab.route('**/api/community?view=public', route => route.fulfill({json:{entries:[],features:{nsfwZone:true,likes:false}}}));
    await tab.route('**/api/community?view=my-likes', route => route.fulfill({json:{available:false,ids:[]}}));
    await tab.route('**/api/community-owner', route => {
      if (route.request().postDataJSON().action !== 'draft') { errors.push('不应写入'); return route.abort(); }
      return route.fulfill({json:{ok:true,...item, scope:'full',fields:{title:item.title,category:'场景',comment:'',tags:[],coverIndex:0,anonymous:false},
        canByline:true, prompt:'mountain',images:[item.thumbnail,item.thumbnail+'2'],limits:{title:60,tags:5,comment:500,prompt:2000,negative:2000}}});
    });
    await tab.route('**/api/sync/**', route => route.fulfill({json:{ok:true,rows:[],entries:[],seq:0,hasMore:false}}));
    const changeAccess = async enabled => tab.evaluate(on => {
      const key = 'fadian-nsfw-ok', newValue = on ? '1':'0';
      localStorage.setItem(key,newValue);
      window.dispatchEvent(new StorageEvent('storage',{key,newValue,storageArea:localStorage}));
    },enabled);
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('[data-more="submissions"], [data-pop="submissions"]').first().waitFor({state:'attached'});
      const opener = tab.locator(mobile ? '#moreBtn':'[data-account-btn]').first();
      await tap(opener);
      await tap(tab.locator(mobile ? '[data-more="submissions"]':'[data-pop="submissions"]'));
      await sheet.locator('.msb-card').waitFor();
      const layers = await tab.evaluate(() => history.state.layers.map(x => x.id));
      check(layers.join() === 'mySubmissionsPanel', '历史层异常 ' + layers);
      check(await sheet.locator('[data-ms-sort-group]').isHidden(), '已关闭喜欢后仍显示喜欢排序');
      check(await sheet.locator('.is-nsfw-veil').isVisible() && images.length === 0, '未解锁时请求了分区图片');
      await changeAccess(true);
      await imagesInPanel.first().waitFor();
      await tap(sheet.locator('.msb-card-meta'));
      await tap(sheet.locator('.msb-drawer [data-owner-action="edit"]'));
      await sheet.locator('#ownerEditTitle').fill('尚未提交的新标题');
      await sheet.locator('.owner-edit-cover img').first().waitFor();
      await changeAccess(false);
      await imagesInPanel.first().waitFor({state:'detached'});
      check(await sheet.locator('#ownerEditTitle').inputValue() === '尚未提交的新标题', '清理图片时打断了文字编辑');
      await tab.keyboard.press('Escape');
      await sheet.locator('.msb-hero').waitFor();
      await tab.keyboard.press('Escape');
      await sheet.locator('.msb-drawer').waitFor({state:'detached'});
      await tab.goBack();
      await sheet.waitFor({state:'hidden'});
      check(await tab.evaluate(() => history.state.layers.length === 0), '后退留下多余的菜单历史层');
      check(!errors.length, errors.join(' / '));
      results.push({mobile,layers,requestedAfterUnlock:images.length,errors});
    } finally { await context.close(); }
  }
  return results;
}

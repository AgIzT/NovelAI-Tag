// 使用独立上下文和抽象例图，在桌面、窄屏与平板交互。真实触摸模拟，所有投稿接口都由夹具接管。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请先打开本机共创联调预览');
  const report = [];
  const out = 'output/playwright/my-submissions/';
  const check = (ok, message) => { if (!ok) throw Error(message); };
  for (const [width,height,dark] of [[1366,900,false],[375,812,true],[320,667,false],[430,932,false],[820,1024,true]]) {
    const touch = width !== 1366;
    const context = await page.context().browser().newContext({ viewport:{width,height}, hasTouch:touch,
      isMobile:touch, colorScheme:dark ? 'dark':'light', reducedMotion:'reduce', locale:'zh-CN' });
    const tab = await context.newPage();
    tab.setDefaultTimeout(5500);
    const errors = [], writes = [];
    const tap = el => touch ? el.tap() : el.click();
    const sheet = tab.locator('#mySubmissionsPanel.show');
    const card = id => sheet.locator('button.msb-card[data-ms-drawer="' + id + '"]');
    const button = key => sheet.locator('.msb-drawer [data-owner-action="' + key + '"]');
    const names = ['雨后远山','日暮海湾','雪原来信','远方的城','新绿','风起云涌','白昼星河','无人山谷','黄昏物语','荒野之光'];
    const palettes = [['73bec7','ffe5a8','254269'],['d78591','ffcc8c','4a4777'],['90a8c9','edf6fc','4f6f98'],['8479c5','ffddcb','293661'],['8ddbc1','ffeb99','265f67']];
    const art = n => '/demo/my-image-' + n + '.svg';
    const rows = Array.from({length:26}, (_,i) => ({
      id:'work-' + i, createdAt:Date.now()-i*86400000, title:names[i%names.length] + (i>=10 ? ' · ' + (i+1) : ''),
      category:i%2 ? '构图':'场景', imageCount:2, status:i===2 ? 'rejected' : i%5===1 ? 'pending':'approved',
      stage:i===2 ? 'ai':i%5===1 ? 'manual':'', aiRejected:i===2, reason:i===2 ? '请核对图片与提示词':'',
      ownerToken:'fixture', anonymous:true,
    }));
    rows[3].amendment = {state:'pending',stage:'manual',fields:['title','comment']};
    rows[4].amendment = {state:'rejected',aiRejected:true,reason:'请核对署名',fields:['title']};
    rows[5].title = '云和漫长的夏夜 · 等一场黄昏的雨落下之后';
    const publicRows = rows.filter(row => row.status === 'approved').map((row,i) => ({
      ...row, ownerToken:undefined, category:[row.category], likeCount:i+1, tags:['远山','光影'],
      prompt:'landscape, soft lighting', negative:'lowres', comment:'试着用几层远山表现傍晚的光线。',
      images:[{file:art(i),width:480,height:640},{file:art(i+1),width:480,height:640}],
    }));
    tab.on('pageerror', e => errors.push(e.message));
    await tab.addInitScript(({dark,rows}) => {
      localStorage.setItem('fadian-onboarding-v1-done','1');
      localStorage.setItem('fadian-motion','off');
      localStorage.setItem('fadian-dark-mode',dark ? 'dark':'light');
      for (const r of rows) localStorage.setItem('fadian-community-owner-v1:'+r.id,JSON.stringify(r));
    }, {dark, rows});
    await tab.route('**/demo/my-image-*.svg', route => {
      const n = Number(route.request().url().match(/(\d+)\.svg/)[1]);
      const [sky,horizon,land] = palettes[n%5];
      const image = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 640" width="480" height="640">' +
        '<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#'+sky+'"/><stop offset="1" stop-color="#'+horizon+'"/></linearGradient></defs>' +
        '<rect width="480" height="640" fill="url(#g)"/><circle cx="'+(115+n*93%244)+'" cy="223" r="57" fill="#fff9df"/>' +
        '<path fill="#'+land+'" opacity=".36" d="M0 335 135 217 281 390 406 244 480 330V640H0Z"/>' +
        '<path fill="#'+land+'" opacity=".62" d="M0 286 176 430 335 300 480 430V640H0Z"/>' +
        '<path fill="#'+land+'" d="M0 398 Q180 516 480 385V640H0Z"/></svg>';
      return route.fulfill({contentType:'image/svg+xml',body:image});
    });
    await tab.route('**/api/community?view=public', route => route.fulfill({json:{entries:publicRows,features:{likes:true,nsfwZone:true}}}));
    await tab.route('**/api/community?view=my-likes', route => route.fulfill({json:{available:true,hasActor:false,ids:[]}}));
    await tab.route('**/api/community-owner', route => {
      const {id,action,fields} = route.request().postDataJSON();
      const row = rows.find(r => r.id === id);
      if (action === 'draft') return route.fulfill({json:{ok:true,id,status:row.status,scope:'amend',images:[art(0),art(1)],
        prompt:'landscape, soft lighting',negative:'lowres',characters:0,
        fields:{title:row.title,category:row.category,tags:['远山','光影'],comment:'试着用几层远山表现傍晚的光线。',coverIndex:0,anonymous:true},
        published:{title:row.title,tags:['远山','光影'],comment:'试着用几层远山表现傍晚的光线。'},
        limits:{title:60,comment:500,tags:8,prompt:2000,negative:2000}}});
      if (action !== 'status') writes.push(action);
      if (action === 'withdraw') Object.assign(row,{status:'withdrawn',restorable:true});
      if (action === 'restore') Object.assign(row,{status:'pending',stage:'manual'});
      if (action === 'edit') row.amendment = {state:'pending',stage:'manual',fields:Object.keys(fields)};
      return route.fulfill({json:{ok:true,...row,workStats:row.status === 'approved' ? {views:1234,copies:56} : undefined}});
    });
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('#communityHubNav [data-my-submissions-open]').waitFor({state:'attached'});
      if (await tab.locator('#sidebar.closed').count()) await tap(tab.locator('#menuBtn'));
      await tap(tab.locator('#communityHubNav [data-my-submissions-open]'));
      await sheet.locator('[data-kpi-count="approved"]').filter({hasText:'20'}).waitFor();
      await sheet.locator('.msb-head [aria-busy="false"]').waitFor();
      const coarse = await tab.evaluate(() => matchMedia('(pointer:coarse)').matches);
      check(coarse === touch,'触摸模拟未生效');
      check(await tab.evaluate(() => document.body.classList.contains('dark')) === dark, '明暗主题异常');
      const size = await sheet.evaluate(el => {
        const box = el.querySelector('.my-submissions-panel').getBoundingClientRect();
        const scroll = el.querySelector(innerWidth <= 600 ? '.msb-body' : '.msb-grid-wrap');
        scroll.scrollTop = 159;
        const before = scroll.scrollTop;
        scroll.scrollTop = 0;
        return { left:box.left,right:innerWidth-box.right, scroll:before, overflow:el.scrollWidth-el.clientWidth };
      });
      check(size.left >= 0 && size.right >= 0 && size.overflow < 2 && size.scroll > 0, '面板滚动或宽度异常 ' + JSON.stringify(size));
      await tap(sheet.locator('[data-ms-sort="likes"]'));
      check(await sheet.locator('.msb-card-title').first().innerText() === publicRows.at(-1).title, '喜欢排序有误');
      await tap(sheet.locator('[data-ms-sort="newest"]'));
      await tap(sheet.locator('[data-ms-zone="nsfw"]'));
      await tap(sheet.locator('[data-ms-clear-filters]'));
      await tab.evaluate(() => Promise.all(Array.from(document.querySelectorAll('.msb-card img')).slice(0,4).map(img => img.decode())));
      await tab.evaluate(() => document.fonts.ready);
      const cards = await sheet.locator('.msb-card').evaluateAll(list => list.slice(0,6).map(el => {
        const box = el.getBoundingClientRect();
        const meta = el.querySelector('.msb-stats') || el.querySelector('.msb-card-meta');
        const bottom = box.bottom - meta.getBoundingClientRect().bottom + parseFloat(getComputedStyle(meta).paddingBottom);
        return {height:Math.round(box.height), bottom:Math.round(bottom), overflow:el.scrollWidth - el.clientWidth};
      }));
      check(cards.length === 6 && cards.every(c => Math.abs(c.height - cards[0].height) <= 1 && c.bottom <= 12 && c.overflow < 2),
        '混排或长标题导致整排被撑高或溢出 ' + JSON.stringify(cards));
      check(await sheet.locator('.msb-card .msb-stats').count() === publicRows.length, '仅已公开演示稿应显示统计');
      await tab.screenshot({path:out+width+'-list.png'});
      const appeals = [];
      for (const id of ['work-2','work-4']) {
        await tap(card(id).locator('.msb-card-meta'));
        const appeal = button('appeal');
        await appeal.scrollIntoViewIfNeeded();
        const metrics = await appeal.evaluate(el => {
          const r = el.getBoundingClientRect();
          const hit = y => el.contains(document.elementFromPoint(r.left + r.width / 2, y));
          return {height:r.height, width:r.width, expanded:hit(r.top - 7) && hit(r.bottom + 7)};
        });
        check(metrics.height <= 34 && metrics.width < 120 && (!touch || metrics.expanded),
          '复审小按钮过大或触摸范围不足 ' + id + ' ' + JSON.stringify(metrics));
        appeals.push(metrics);
        if (id === 'work-2') await tab.screenshot({path:out+width+'-review.png'});
        await tap(sheet.locator('[data-ms-drawer-close]'));
      }
      await tap(card('work-0').locator(touch ? '.msb-card-title' : '.msb-card-media'));
      await button('withdraw').waitFor();
      check(await button('edit').isVisible() && await sheet.locator('.msb-drawer [data-my-submission-id="work-0"]').isVisible(),
        '已公开稿应同时提供编辑、撤回和词条详情');
      await tab.screenshot({path:out+width+'-drawer.png'});
      await tap(sheet.locator('[data-ms-preview-idx="1"]'));
      await tap(button('withdraw'));
      check(await button('cancel').evaluate(el => el === document.activeElement), '撤回确认没有默认选中取消');
      await tap(button('cancel'));
      check(!writes.length, '点取消时不应提交');
      await tap(button('edit'));
      const field = sheet.locator('#ownerEditTitle');
      await field.fill('雨后远山 · 暮色');
      const measure = await sheet.evaluate(el => {
        const drawer = el.querySelector('.msb-drawer');
        const body = drawer.querySelector('.msb-drawer-body');
        const save = drawer.querySelector('[data-owner-action="save"]');
        const r = save.getBoundingClientRect();
        return {width:drawer.clientWidth,overflow:body.scrollWidth-body.clientWidth,saveHeight:r.height,
          visible:r.bottom <= innerHeight && r.right <= innerWidth,bodyHeight:body.clientHeight};
      });
      check(measure.visible && measure.overflow <= 1 && measure.bodyHeight > 140 && (!touch || measure.saveHeight >= 42),
        '编辑区异常 ' + JSON.stringify(measure));
      await tab.screenshot({path:out+width+'-edit.png'});
      await tap(button('save'));
      await sheet.locator('.owner-revision').waitFor();
      await tap(button('withdraw'));
      await tap(button('confirm-withdraw'));
      await button('restore').waitFor();
      await tap(sheet.locator('[data-ms-drawer-close]'));
      await tap(card('work-0').locator('.msb-card-hint'));
      await tap(button('restore'));
      await button('edit').waitFor();
      check(writes.join() === 'edit,withdraw,restore', '写动作错误 ' + writes);
      await tap(sheet.locator('[data-ms-drawer-close]'));
      await tab.goBack();
      await sheet.waitFor({state:'hidden'});
      if (!touch) {
        await tap(tab.locator('#communityHubNav [data-my-submissions-open]'));
        await tap(card('work-3').locator('.msb-card-meta'));
        await tap(sheet.locator('.msb-drawer [data-my-submission-id="work-3"]'));
        await tab.locator('#lightbox.is-open #lightboxTitle').filter({hasText:rows[3].title}).waitFor();
        await sheet.waitFor({state:'hidden'});
        await tab.goBack();
        await tab.locator('#lightbox.is-open').waitFor({state:'hidden'});
      }
      check(!errors.length, errors.join(' / '));
      report.push({width,coarse,dark,size,card:cards[0],appeals,measure,writes});
    } catch (e) {
      await tab.screenshot({path:out+width+'-error.png'});
      throw Error(width + ' ' + e.message + ' errors=' + errors.join(','));
    } finally { await context.close(); }
  }
  return report;
}

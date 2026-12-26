// 账号 A → B、旧回执、认领归属、公开稿即时字段、修改审和人工复审。所有写请求仅由夹具响应。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请使用本机共创联调预览');
  const context = await page.context().browser().newContext({ viewport: {width:1366,height:900}, reducedMotion:'reduce' });
  const tab = await context.newPage();
  tab.setDefaultTimeout(7000);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const errors = [], writes = [];
  tab.on('pageerror', e => errors.push(e.message));
  const panel = tab.locator('#mySubmissionsPanel.show');
  const action = key => panel.locator('.msb-drawer [data-owner-action="' + key + '"]');
  const card = id => panel.locator('button.msb-card[data-ms-drawer="' + id + '"]');
  let current = '', linked = false, release, failNext = true, tally = 0;
  const held = new Promise(resolve => { release = resolve; });
  const work = {id:'public', status:'approved', createdAt: 3000, category:'画风', title:'广场的原版', imageCount:2, anonymous:false};
  const local = { id:'local', title:'旧作', status:'pending', createdAt:1500 };
  const fields = { title:work.title, category:work.category, tags:['秋日'], comment:'说明', anonymous:false, coverIndex:0 };
  const peer = await context.newPage();
  let user = null;
  await tab.route('**/api/account/me**', route => user
    ? route.fulfill({ json: { ok: true, user } })
    : route.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } }));
  await tab.route('**/api/sync/**', route => route.fulfill({
    json: { ok: true, userId: current, cursor: 0, generation: 1, snapshots: [] },
  }));
  const switchUser = async id => {
    current = id;
    user = id ? { id, uid: id === 'A' ? 10001 : 10002, displayName: '作者' + id, emailMasked: id + '***@example.org',
      avatar: { kind: 'preset', preset: 'aurora' }, profileRevision: 1 } : null;
    await peer.evaluate(account => {
      if (account) localStorage.setItem('fadian-account-hint', JSON.stringify(account));
      else localStorage.removeItem('fadian-account-hint');
    }, user);
    await tab.waitForFunction(id => window.lastAuthorId === id, id);
  };
  await tab.route('**/api/account/submissions**', async route => {
    const req = route.request(), id = current;
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      writes.push('claim');
      if (body.expectedUserId !== 'B' || body.items.length !== 1 || body.items[0].ownerToken !== 'fixture') errors.push('认领归属异常');
      linked = true;
      return route.fulfill({json:{ok:true,results:[{id:'local',status:'linked'}]}});
    }
    if (id === 'A') {
      tally++;
      await held;
      return route.fulfill({json:{ok:true,userId:id,submissions:[{id:'stale',title:'甲的私有稿',status:'pending'}]}});
    }
    if (id === 'B' && failNext) return route.fulfill({status:503,json:{ok:false,error:'模拟账号查询失败'}});
    return route.fulfill({json:{ok:true,userId:id,submissions:id === 'B' ? [work,...(linked ? [local] : [])] : []}});
  });
  await tab.route('**/api/community-owner', async route => {
    const { id, action, fields: diff, amendmentId, amendmentState } = route.request().postDataJSON();
    if (id === 'local') return route.fulfill({json:{ok:true, ...local}});
    if (action === 'draft') return route.fulfill({json:{
      ok:true,id,status:'approved',scope:'amend',fields:{...fields, ...work.amendment?.draft},published:{...fields},
      canByline:true,prompt:'public prompt',negative:'public negative',images:['/demo/return.png?1','/demo/return.png?2'],
      limits:{title:60,tags:8,comment:500,prompt:1000,negative:1000},
    }});
    writes.push(action);
    if (action === 'edit') {
      if (Object.keys(diff).sort().join() !== 'anonymous,category,coverIndex,title' || !diff.anonymous ||
          diff.category !== '服装穿搭' || diff.coverIndex !== 1 || diff.title !== '修订版') errors.push('错误的修改字段 ' + JSON.stringify(diff));
      work.category = diff.category;
      work.anonymous = true;
      work.amendmentId = 'first';
      work.amendment = {state:'pending', stage:'manual', fields:['title'], draft:{title:diff.title}};
    } else if (action === 'appeal') {
      work.amendment = {state:'pending', stage:'appeal', fields:['title'], appealedAt:Date.now()};
    } else if (action === 'discard') {
      if (amendmentId !== 'second' || amendmentState !== 'pending') errors.push('放弃修改没有绑定本次确认的版本');
      work.amendment = null;
      work.amendmentId = '';
    }
    else errors.push('意外操作 ' + action);
    return route.fulfill({json:{ok:true,...work}});
  });
  try {
    await peer.goto(url.origin + '/assets/favorites-library.css');
    await tab.addInitScript(() => {
      document.addEventListener('account:changed', e => { window.lastAuthorId = e.detail.user?.id || ''; });
    });
    await tab.goto(url.origin + '/?c=community');
    await tab.evaluate(() => localStorage.setItem('fadian-community-owner-v1:local', JSON.stringify({
      id:'local',ownerToken:'fixture',title:'旧作',createdAt:Date.now(),
    })));
    await tab.locator('#communityHubNav [data-my-submissions-open]').click();
    await panel.locator('[data-claim-action="login"]').waitFor();
    await card('local').waitFor();
    check((await panel.locator('[data-claim-card]').innerText()).includes('登录后，点「加入账号」'), '游客旧稿没有说明认领步骤');
    await switchUser('A');
    await panel.getByText('正在读取账号投稿…').waitFor();
    check(await panel.locator('.msb-card').count() === 0 && await panel.locator('[data-kpi-count="all"]').innerText() === '–' &&
      await panel.locator('[data-claim-card]').isHidden(), '账号投稿读完前先显示了本机凭据');
    await switchUser('B');
    await panel.locator('[data-claim-action="retry"]').waitFor();
    check(await card('local').isVisible(), '账号读取失败时应显示本机投稿');
    failNext = false;
    await panel.locator('[data-claim-action="retry"]').click();
    await panel.locator('[data-claim-action="claim"]').waitFor();
    release();
    await panel.locator('[data-claim-action="claim"]').click();
    await panel.locator('[data-claim-report]').filter({hasText:'已加入账号'}).waitFor();
    await panel.locator('[data-claim-card]').waitFor({state:'hidden'});
    check(tally > 0 && await card('stale').count() === 0 && await panel.locator('.msb-card').count() === 2, '切换账号后混入旧数据或本机稿重复');
    await card('public').click();
    await action('edit').click();
    await panel.locator('#ownerEditTitle').fill('修订版');
    check(await panel.locator('#ownerEditPrompt').count() === 0, '公开稿提示词应只读');
    await panel.locator('[data-cover="1"]').click();
    await panel.locator('[data-cat="服装穿搭"]').click();
    await panel.locator('[data-anon="1"]').click();
    const note = await panel.locator('[data-edit-note]').innerText();
    check(note.includes('分类、封面、署名保存后立即生效') && note.includes('标题更新前仍展示原版'), '修改提示错误 ' + note);
    await action('save').click();
    await panel.locator('.owner-revision').filter({hasText:'修改待审核'}).waitFor();
    check(await panel.locator('.msb-hero-title h4').innerText() === '广场的原版', '待审标题提前公开');
    await panel.locator('.msb-head [aria-busy="false"]').waitFor();
    work.amendment = {state:'rejected', fields:['title'], aiRejected:true,reason:'模拟退回'};
    await panel.locator('.msb-head [data-owner-action="refresh"]').click();
    await action('appeal').click();
    await panel.locator('.owner-appeal-done').waitFor();
    await action('discard').click();
    await tab.keyboard.press('Escape');
    check(!writes.includes('discard'), '取消放弃仍发出请求');
    await action('discard').click();
    work.amendmentId = 'second';
    await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:updated')));
    await action('confirm-discard').waitFor({ state: 'hidden' });
    check(!writes.includes('discard'), '同状态的新版本沿用了旧确认');
    await action('discard').click();
    await action('confirm-discard').click();
    await panel.getByText('已放弃修改', {exact:true}).waitFor();
    await action('edit').click();
    await panel.locator('#ownerEditTitle').fill('仅甲可见的内容');
    await switchUser('');
    await panel.locator('[data-claim-action="login"]').waitFor();
    check(await panel.locator('.msb-drawer').count() === 0 && await card('public').count() === 0, '退出后未清空账号稿及编辑内容');
    check(writes.join() === 'claim,edit,appeal,discard' && errors.length === 0, JSON.stringify({errors,writes}));
    return {writes, staleAccountQueries:tally, errors, note};
  } finally { release(); await context.close(); }
}

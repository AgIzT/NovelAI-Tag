// 登录后优先合并显示。首屏或后续分页过慢时，先显示已核实的本机稿并允许重试。
// 本机凭据、账号识别与分页服务均使用模拟响应，必须在本机隔离预览运行。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机预览');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const now = Date.now();
  const user = { id:'loader', uid:10001, emailMasked:'lo***@example.com', displayName:'加载', avatar:null, authorUrl:'', profileRevision:1, createdAt:now };
  const cloud = Array.from({ length:4 }, (_, i) => ({ id:'cloud-' + i, title:'账号稿 ' + i, status:'pending', category:'画风', imageCount:1,
    createdAt:now - i, thumbnail:'/demo/return.png?' + i }));

  // 一次打开：seen 是从面板出现起每次画面变化时的卡片数，重复的只记一次。
  async function open({ hint, me, list = 900, status = 500, slowPage = 0 }) {
    const context = await page.context().browser().newContext({ viewport:{ width:1366, height:900 }, reducedMotion:'reduce' });
    const tab = await context.newPage();
    tab.setDefaultTimeout(12000);
    const errors = [];
    tab.on('pageerror', error => errors.push(error.message));
    await tab.addInitScript(({ hint, user, cloud, now }) => {
      if (hint) localStorage.setItem('fadian-account-hint', JSON.stringify({ id:user.id, uid:user.uid, emailMasked:user.emailMasked }));
      // 前四篇账号里也有，第五篇只在本机。
      for (const [i, id] of [...cloud.map(row => row.id), 'only-local'].entries()) {
        localStorage.setItem('fadian-community-owner-v1:' + id, JSON.stringify({ id, ownerToken:'fixture', title:'本机 ' + i, createdAt:now - i }));
      }
      window.__seen = [];
      const record = () => {
        const panel = document.querySelector('#mySubmissionsPanel.show');
        if (!panel) return;
        const value = panel.querySelectorAll('.msb-card').length;
        if (window.__seen.at(-1) !== value) window.__seen.push(value);
      };
      new MutationObserver(record).observe(document, { subtree:true, childList:true, attributes:true, attributeFilter:['class'] });
    }, { hint, user, cloud, now });
    await tab.route('**/api/sync/**', route => route.fulfill({ status:503, json:{ ok:false } }));
    await tab.route('**/api/account/me**', async route => {
      if (me.delay) await wait(me.delay);
      if (me.hang) return;
      return route.fulfill(me.status ? { status:me.status, json:{ ok:false, code:me.code } } : { json:{ ok:true, user:me.user } });
    });
    await tab.route('**/api/account/submissions**', async route => {
      const params = new URL(route.request().url()).searchParams;
      const second = params.get('cursor') === 'next';
      if (!params.has('keys')) await wait(slowPage === (second ? 2 : 1) ? 6800 : list);
      return route.fulfill({ json:{ ok:true, userId:user.id, submissions:second ? cloud.slice(2) : cloud.slice(0, 2),
        nextCursor:second ? null : 'next' } });
    });
    await tab.route('**/api/community-owner', async route => {
      const { id } = route.request().postDataJSON();
      await wait(status);
      return route.fulfill({ json:{ ok:true, id, status:'pending', title:'本机稿', category:'画风', imageCount:1 } });
    });
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('#communityHubNav [data-my-submissions-open]').click();
      const panel = tab.locator('#mySubmissionsPanel.show');
      await panel.waitFor();
      const started = Date.now();
      await panel.locator('.msb-card').first().waitFor();
      const firstCards = Date.now() - started;
      if (slowPage) {
        check(firstCards < 6300 && await panel.locator('[data-ms-drawer="only-local"]').isVisible(),
          '账号第 ' + slowPage + ' 页阻塞了本机稿 ' + firstCards);
        check(await panel.locator('[data-claim-action="retry"]').isVisible() &&
          !await panel.locator('[data-claim-action="claim"]').count(), '云端未完成时应能重试，不能误认领');
      }
      await panel.locator('.msb-head [data-owner-action="refresh"][aria-busy="false"]').waitFor();
      await wait(200);
      return { seen:await tab.evaluate(() => window.__seen), firstCards,
        total:await panel.locator('[data-kpi-count="all"]').innerText(), claim:await panel.locator('[data-claim-card]').innerText(), errors };
    } finally { await context.close(); }
  }

  const signedIn = await open({ hint:true, me:{ user, delay:700 } });
  check(signedIn.seen.filter(Boolean).join() === '5' && signedIn.total === '5', '登录用户应一次显示全部 ' + JSON.stringify(signedIn));
  check(/1 篇投稿未加入账号/.test(signedIn.claim), '读完后应提示本机未加入账号的稿');
  // 本机凭据查得太慢：先显示已有的，不一直等。
  const slowStatus = await open({ hint:true, me:{ user }, list:100, status:5500 });
  check(slowStatus.firstCards > 3000 && slowStatus.firstCards < 5400, '本机凭据过慢时应到时间就显示 ' + JSON.stringify(slowStatus));
  const guest = await open({ hint:false, me:{ status:401, code:'SIGNED_OUT' } });
  check(guest.firstCards < 1000 && guest.seen.filter(Boolean).join() === '5' && /凭据保存在当前浏览器/.test(guest.claim), '没登录应直接显示本机记录 ' + JSON.stringify(guest));
  const down = await open({ hint:true, me:{ hang:true } });
  check(down.firstCards > 4000 && down.firstCards < 8000 && down.total === '5', '账号没有结果时应退回本机记录 ' + JSON.stringify(down));
  const slowPages = await Promise.all([1, 2].map(slowPage => open({ hint:true, me:{ user }, list:50, status:100, slowPage })));
  for (const result of slowPages) check(result.total === '5' && /1 篇投稿未加入账号/.test(result.claim), '分页结束后列表没有收敛');
  const errors = [signedIn, slowStatus, guest, down, ...slowPages].flatMap(one => one.errors);
  check(!errors.length, errors.join());
  return { signedIn, slowStatus, guest, down, slowPages };
}

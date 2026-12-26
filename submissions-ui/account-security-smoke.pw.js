// 账号操作全部拦截在本机临时浏览器，不登录或注销真实账号。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const results = [];
  for (const scenario of ['change', 'delete', 'withdraw', 'pending', 'all']) {
    const touch = ['withdraw', 'all'].includes(scenario);
    const ctx = await page.context().browser().newContext({
      viewport: touch ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      reducedMotion: 'reduce', hasTouch: touch, isMobile: touch,
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(7000);
    const errors = [], requests = [], changes = [], deletes = [], logouts = [];
    const user = { id: 'demo-actions', uid: 217, emailMasked: 'a***@example.com', profileRevision: 1 };
    const panel = tab.locator('#accountDialog.show');
    const tap = selector => touch ? tab.locator(selector).first().tap() : tab.locator(selector).first().click();
    let signedIn = true, failSync = scenario === 'pending';
    tab.on('pageerror', error => errors.push(error.message));
    await tab.route('**/api/account/**', r => {
      const req = r.request(), path = new URL(req.url()).pathname;
      const ok = data => r.fulfill({ json: { ok: true, ...data } });
      if (path === '/api/account/me') return signedIn ? ok({ user }) : r.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } });
      if (path === '/api/account/submissions') return ok({ userId: user.id, submissions: [] });
      const data = req.postDataJSON();
      if (path === '/api/account/code') { requests.push(data); return ok({ resendAfter: 1 }); }
      if (path === '/api/account/email') {
        changes.push(data);
        user.emailMasked = 'b***@example.com';
        return ok({ user });
      }
      if (path === '/api/account/logout') { signedIn = false; logouts.push(data); return ok({}); }
      if (path.endsWith('/delete')) {
        deletes.push(data);
        if (deletes.length === 1) return ok({ continuation: 'local-next' });
        signedIn = false;
        return ok({ snapshotsRemoved: 1 });
      }
      errors.push(path);
      return r.abort();
    });
    await tab.route('**/api/sync/**', r => {
      const req = r.request();
      if (req.url().endsWith('/push') && failSync) return r.fulfill({ status: 503, json: { code: 'SERVER', error: '稍后再试' } });
      const results = (req.postDataJSON()?.ops || []).map(() => ({ status: 'applied' }));
      return r.fulfill({ json: { ok: true, userId: user.id, generation: 1, cursor: 0, results } });
    });
    if (failSync) await tab.addInitScript(() => {
      // 该场景专测已关联账号的待传保护。首次关联另测，不能靠自动导入游客收藏触发失败。
      localStorage.setItem('fadian-favs-cloud', JSON.stringify({
        format: 'novelai-tag-favorites-cloud', version: 1, userId: 'demo-actions',
        generation: 1, cursor: 0, items: {}, folders: {}, members: {}, presetsSeeded: 1,
      }));
      localStorage.setItem('fadian-favs-v2', JSON.stringify({
        format: 'novelai-tag-favorites-library', version: 2, libraryId: 'local-guard',
        items: [{ key: 'hub_demo:pending', note: '' }], folders: [], memberships: [], presetsSeeded: 1, communityMigrated: true,
      }));
    });
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
      await tap(touch ? '#moreBtn' : '[data-account-btn]');
      await tap(touch ? '[data-more="account"]' : '[data-pop="account"]');
      if (failSync) await panel.locator('.acct-sync-console.is-error').waitFor();
      await tap('[data-tab="security"]');
      if (scenario === 'change') {
        await tap('[data-toggle-email]');
        await panel.locator('#accountNewEmail').fill('b@example.com');
        await tap('[data-send-email]');
        await panel.locator('[data-email-code] .otp-cell').first().waitFor();
        await panel.locator('#accountNewEmail').fill('c@example.com');
        check(await panel.locator('[data-email-code]').isHidden(), '邮箱改了仍可提交上一封验证码');
        await tap('[data-send-email]');
        await panel.locator('[data-email-code] .otp-cell').first().fill('123456');
        await panel.locator('p').filter({ hasText: '当前为 b***@example.com' }).waitFor();
        check(requests.length === 2 && requests.every(r => r.purpose === 'change-email') && changes.length === 1 &&
          changes[0].email === 'c@example.com' && changes[0].code === '123456', '换邮箱提交不正确');
      } else if (scenario === 'pending') {
        await tap('[data-logout]');
        await tap('[data-sync-out]');
        await panel.locator('[data-guard-error]:visible').waitFor();
        check(!logouts.length, '同步失败后误退出');
        failSync = false;
        await tap('[data-sync-out]');
        await panel.waitFor({ state: 'hidden' });
        check(logouts.length === 1 && !logouts[0].all && logouts[0].expectedUserId === user.id, '重试同步退出错误');
        check(await tab.evaluate(() => !localStorage.getItem('fadian-favs-v2').includes('hub_demo:pending')
          && localStorage.getItem('fadian-favs-cloud:saved:demo-actions')?.includes('hub_demo:pending')), '退出丢失本机收藏或向游客暴露账号内容');
      } else if (scenario === 'all') {
        await tap('[data-logout-all]');
        await tap('[data-guard-slot] [data-cancel]');
        check(!logouts.length, '取消后退出');
        await tap('[data-logout-all]');
        await tap('[data-confirm-all]');
        await panel.waitFor({ state: 'hidden' });
        check(logouts.length === 1 && logouts[0].all && logouts[0].expectedUserId === user.id, '全部设备退出错误');
      } else {
        check((await panel.locator('.acct-withdraw').innerText()).trim() === '同时撤回该账号下的全部投稿', '注销时未说明会撤回投稿');
        if (scenario === 'withdraw') await tap('[data-withdraw-submissions]');
        await panel.locator('#accountDeleteEmail').fill('a@example.com');
        await tap('[data-send-delete]');
        const first = panel.locator('[data-delete-code] .otp-cell').first();
        await first.fill('654321');
        await first.press('Enter');
        await panel.locator('[data-confirm-delete]:enabled').waitFor();
        check(!deletes.length && requests.length === 1 && requests[0].purpose === 'delete', '验证码自动触发注销');
        await tap('[data-confirm-delete]');
        await panel.waitFor({ state: 'hidden' });
        check(deletes.length === 2 && deletes.every(d => d.withdrawSubmissions === (scenario === 'withdraw')) &&
          deletes[0].code === '654321' && deletes[1].continuation === 'local-next' && !deletes[1].code, '注销续办或投稿选择错误');
      }
      if (!signedIn) check(await tab.evaluate(() => !localStorage.getItem('fadian-account-hint')), '退出后仍保留账号标记');
      check(!errors.length, errors.join());
      results.push({ scenario, changes: changes.length, deletes: deletes.length, logouts: logouts.length });
    } finally { await ctx.close(); }
  }
  return results;
}

// 本机共创演示站和 --dist 各跑一遍。显式截住面板响应，避免用耗时阈值推断并行。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('请先打开本机演示站');
  const results = [];
  const panels = {
    account: ['[data-login-pill]', '#accountEmailInput', 'account-modal', '#accountDialog'],
    report: ['#globalReportBtn', '#feedbackSubmit', '', '#feedbackPanel'],
    blocking: ['#blockingMenuBtn', '#blockingWordsTab', 'content-blocking', '#contentBlocking'],
    favorites: ['.favorite-organize-button', '#favoritesOrganize [data-quick-pick]', 'favorites-library', '#favoritesOrganize'],
    backup: ['#favoritesViewBackupBtn', '#favoritesImportFile', 'favorites-backup', '#favoritesBackupPanel'],
    relay: ['#tagRelayBtn', '#relaySourceList', 'tag-relay', '#tagRelayRail'],
    hub: ['#communityHubEntry', '#communityHubNav [data-my-submissions-open]'],
    submit: [null, '#submitMask.show [data-close-submit]', 'community-composer', '#submitMask'],
    'my-submissions': ['[data-pop="submissions"]', '#mySubmissionsPanel.show [data-my-submissions-close]',
      'community-composer', '#mySubmissionsPanel'],
  };
  for (const [name, [trigger, ready, style, root]] of Object.entries(panels)) {
    const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 840 },
      serviceWorkers: 'block', reducedMotion: 'reduce' });
    const tab = await context.newPage(), errors = [];
    context.setDefaultTimeout(9000);
    tab.on('pageerror', err => errors.push(err.message));
    const check = (ok, msg) => { if (!ok) throw Error(name + ' ' + msg); };
    const target = name === 'submit' ? '(composer|submit)' : name;
    const chunk = new RegExp('/(?:generated|dist)/' + target + '(?:-[0-9a-f]{8})?\\.js$');
    const runtime = /\/(?:generated|dist)\/vue-runtime(?:-[0-9a-f]{8})?\.js$/;
    const sheet = new RegExp('/(?:lazy-)?' + style + '(?:-[0-9a-f]{8})?\\.css$');
    let js = 0, vue = 0, css = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    const library = ['favorites', 'backup'].includes(name);
    const el = selector => tab.locator(selector).first();
    const hit = selector => el(selector).click();
    const open = async () => {
      if (name === 'submit') {
        await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:compose',
          { detail: { trigger: document.querySelector('#moreBtn') } })));
        return;
      }
      if (name === 'favorites') {
        await tab.keyboard.press('Tab');
        await el(trigger).focus();
        await el(trigger).press('Space');
        return;
      }
      if (name === 'report' || name === 'blocking') await hit('#moreBtn');
      if (name === 'my-submissions') await hit('[data-account-btn]');
      await hit(trigger);
    };
    try {
      await context.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.origin !== origin) return route.abort('blockedbyclient');
        if (name === 'my-submissions' && u.pathname.startsWith('/api/account/')) {
          const user = { id: 'demo-user', uid: 12007, emailMasked: 'x***@example.org', profileRevision: 1 };
          return route.fulfill({ json: { ok: true, user, userId: user.id, submissions: [] } });
        }
        if (name === 'my-submissions' && u.pathname.startsWith('/api/sync/')) {
          return route.fulfill({ json: { ok: true, userId: 'demo-user', cursor: 0, generation: 1, snapshots: [] } });
        }
        if (style && sheet.test(u.pathname) && ++css === 1) return route.abort('internetdisconnected');
        if (runtime.test(u.pathname)) vue++;
        if (chunk.test(u.pathname)) { js++; await gate; }
        await route.continue();
      });
      await tab.addInitScript(library => {
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-resume-prompt', 'never');
        if (library) localStorage.setItem('fadian-favs', JSON.stringify(['hub_demo:hub-demo-artist']));
      }, library);
      await tab.goto(origin + '/?c=hub_demo' + (library ? '&fav=1' : ''), { waitUntil: 'domcontentloaded' });
      await el(library ? '.favorite-library-card' : '.card').waitFor();
      check(!js && !vue, '普通书提前加载了面板或共享运行时');
      await Promise.all([tab.waitForRequest(chunk), tab.waitForRequest(runtime), open()]);
      if (name === 'relay') {
        const menu = el('#relayPlanMenuBtn');
        await menu.press('ArrowDown');
        await menu.press('Escape');
        check(await menu.getAttribute('aria-expanded') === 'false' && await menu.isVisible(), '等待时 Esc 未只关闭菜单');
      }
      release();
      if (name === 'backup') await hit('#favoritesBackupRetry');
      await el(ready).waitFor({ state: ['relay', 'hub'].includes(name) ? 'attached' : 'visible' });
      if (style) {
        check(await el(root).evaluate(n => ['sticky', 'fixed'].includes(getComputedStyle(n).position)), '首次断网丢失面板定位');
        if (name === 'relay') await hit('#tagRelayRailClose');
        else await tab.goBack();
        if (name === 'relay') await tab.waitForSelector('#tagRelayRail.closed', { state: 'attached' });
        else await el(root).waitFor({ state: 'hidden' });
        await open();
        await el(ready).waitFor({ state: name === 'relay' ? 'attached' : 'visible' });
        await tab.waitForFunction(pattern => Array.from(document.styleSheets).some(s => s.href && new RegExp(pattern).test(s.href) &&
          s.cssRules.length > 0), sheet.source);
        check(css === 2, '首次失败后仅补拉一次，实际 ' + css);
        check(await el(root).evaluate(n => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().left < innerWidth),
          '恢复后面板不可见');
      }
      check(js === 1 && vue === 1, '重复加载 ' + JSON.stringify({ js, vue }));
      check(!errors.length, errors.join(', '));
      results.push({ name, js, vue, css });
    } catch (e) {
      throw Error(name + ' ' + e.message);
    } finally { release(); await context.close(); }
  }
  return results;
}

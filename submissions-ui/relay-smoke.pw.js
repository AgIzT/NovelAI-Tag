// 只在回环预览或本地发行版静态站跑。独立访客和模拟剪贴板，不操作站外数据。
async page => {
  const base = new URL(page.url());
  if (base.hostname !== '127.0.0.1') throw Error('仅限单机回环地址');
  const results = [];
  for (const mobile of [false, true]) {
    const ctx = await page.context().browser().newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      reducedMotion: 'reduce', serviceWorkers: 'block', hasTouch: mobile, isMobile: mobile, acceptDownloads: true,
    });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const loads = [], errors = [];
    try {
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(8500);
      tab.on('pageerror', e => errors.push(String(e)));
      await tab.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.origin !== base.origin || route.request().method() !== 'GET' || u.pathname.startsWith('/api/')) {
          return route.abort();
        }
        if (/\/(?:generated|dist)\/(?:relay|vue-runtime)(?:-[0-9a-f]+)?\.js$/.test(u.pathname)) {
          loads.push(u.pathname.split('/').at(-1));
          if (/\/relay[-.]/.test(u.pathname)) await gate;
        }
        await route.continue();
      });
      await tab.addInitScript(() => {
        if (location.hostname !== '127.0.0.1') return;
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-tag-relay-rail', 'closed');
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async s => { window.copies.push(s); } } });
        if (localStorage.getItem('fadian-tag-relay-v4')) return;
        localStorage.setItem('fadian-tag-relay-v4', JSON.stringify({
          version: 4, activePlanId: 'initial', history: [],
          plans: [{ id: 'initial', name: '回环方案', revision: 1, positive: { text: '', folds: {} }, negative: { text: '', folds: {} } }],
          inbox: [{ key: 'entry:demo:sky', codexId: 'demo', entryId: 'sky', title: '天色样例', prompt: 'sky, clouds', negative: 'blue noise',
            accessKnown: true, access: { nsfw: false, r18g: false }, addedAt: new Date(0).toISOString() }],
        }));
      });
      const get = sel => tab.locator(sel).first();
      const press = async sel => { if (mobile) await get(sel).tap(); else await get(sel).click(); };
      const open = async () => {
        if (await get('#tagRelayBtn').isVisible()) await press('#tagRelayBtn');
        else { await press('#moreBtn'); await press('#tagRelayMenuLink'); }
      };
      const option = async id => { await press('#relayPlanMenuBtn'); await press('#relay' + id); };
      const verify = (ok, message) => { if (!ok) throw Error((mobile ? 'mobile ' : 'desktop ') + message); };
      await tab.goto(base.origin + '/', { waitUntil: 'domcontentloaded' });
      await get('.card').waitFor({ state: 'visible' });
      verify(!loads.length && !await get('#relayPlanLane textarea').count(), 'workspace loaded while closed');
      await open();
      const field = get('#relayEditorSurface-positive textarea');
      await field.click();
      await tab.keyboard.insertText('winter, frost');
      await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).plans[0].positive.text === 'winter, frost');
      verify(!await get('#relaySourceList').count(), 'late script fixture did not delay');
      const original = await field.elementHandle();
      release();
      await get('#relaySourceList').waitFor({ state: 'attached' });
      verify(await original.evaluate(e => e === document.querySelector('#relayEditorSurface-positive textarea') && e === document.activeElement),
        'mount replaced or blurred the active textarea');
      await tab.keyboard.press('Control+z');
      verify(await field.inputValue() === '', 'native undo failed across mount');
      await tab.keyboard.press('Control+y');
      verify(await field.inputValue() === 'winter, frost', 'native redo failed across mount');
      if (mobile) await press('#relayMobileSources');
      await press('.tag-relay-chip-negative');
      await tab.waitForFunction(() => document.querySelector('#relayNegativeOutput').value === 'blue noise');
      if (mobile) {
        verify(await get('#relaySourceDrawer').isVisible(), 'drawer closed after insertion');
        await press('#relayMobileSources');
      }
      await press('#relayEditorTab-positive');
      if (mobile) await press('#relayOutputMoreToggle');
      await press('#relayCopyAll');
      await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).history.length === 1);
      verify(await tab.evaluate(() => window.copies[0] === 'winter, frost\n\nNegative:\nblue noise'), 'wrong copied channels');
      await option('RenamePlan');
      await get('#relayInlineActionInput').fill('备份检查');
      await press('#relayInlineActionConfirm');
      await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).plans[0].name === '备份检查');
      const downloadEvent = tab.waitForEvent('download');
      await option('ExportBackup');
      const download = await downloadEvent;
      verify(download.suggestedFilename().startsWith('novelai-tag-relay-'), 'backup filename');
      const chooserEvent = tab.waitForEvent('filechooser');
      await option('ImportBackup');
      const chooser = await chooserEvent;
      await chooser.setFiles(await download.path());
      await get('#relayInlineActionConfirm').waitFor({ state: 'visible' });
      await press('#relayInlineActionConfirm');
      await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).plans.length === 2);
      const evidence = await tab.evaluate(() => {
        const state = JSON.parse(localStorage.getItem('fadian-tag-relay-v4'));
        return {
          offline: document.body.classList.contains('local-edition'), plans: state.plans.length,
          active: state.activePlanId !== 'initial',
          identical: state.plans.every(p => p.positive.text === 'winter, frost' && p.negative.text.includes('#')),
          hooks: document.querySelectorAll('#relayBackupFile').length,
          width: document.documentElement.scrollWidth - innerWidth,
        };
      });
      verify(evidence.active && evidence.identical && evidence.hooks === 1 && evidence.width <= 1, JSON.stringify(evidence));
      verify(!errors.length && loads.length === 2, JSON.stringify({ errors, loads }));
      results.push({ mobile, ...evidence, loads, status: 'PASS' });
    } finally {
      release();
      await ctx.close();
    }
  }
  return results;
}

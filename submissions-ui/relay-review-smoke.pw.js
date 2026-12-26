// 只在 community_hub_preview 本机演示站运行。跨页改动使用同源空白页，不写系统剪贴板。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('请先打开本机演示站');
  const results = [];
  const key = 'fadian-tag-relay-v4';
  for (const action of ['switch', 'plan', 'global', 'inbox', 'history']) {
    const ctx = await page.context().browser().newContext({
      reducedMotion: 'reduce', viewport: { width: 1440, height: 860 }, serviceWorkers: 'block',
    });
    const tab = await ctx.newPage(), peer = await ctx.newPage(), errors = [];
    const check = (ok, message) => { if (!ok) throw Error(action + ' ' + message); };
    const click = selector => tab.locator(selector).first().click();
    ctx.setDefaultTimeout(9000);
    tab.on('pageerror', e => errors.push(e.message));
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort('blockedbyclient'));
    try {
      await peer.goto(origin + '/assets/favorites-library.css');
      await peer.evaluate(key => {
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-resume-prompt', 'never');
        localStorage.setItem('fadian-motion', 'off');
        const plan = (id, name, text) => ({ id, name, revision: 1,
          positive: { text, folds: {} }, negative: { text: '', folds: {} } });
        localStorage.setItem(key, JSON.stringify({ version: 4, activePlanId: 'one',
          plans: [plan('one', '方案甲', 'alpha'), plan('two', '方案乙', 'beta')],
          inbox: [{ kind: 'entry', title: '素材甲', prompt: 'blue', body: 'blue', codexId: 'hub_demo',
            entryId: 'entry-a', access: { nsfw: false, r18g: false }, accessKnown: true }], history: [] }));
      }, key);
      await tab.addInitScript(key => {
        window.storageTick = 0;
        window.writes = 0;
        window.addEventListener('storage', e => { if (e.key === key) window.storageTick++; });
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } });
        const put = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) window.writes++;
          return put.call(this, name, value);
        };
      }, key);
      const read = () => tab.evaluate(key => ({ ...JSON.parse(localStorage.getItem(key)), writes }), key);
      await tab.goto(origin + '/?c=hub_demo');
      await tab.waitForSelector('.card');
      await click('#tagRelayBtn');
      await tab.waitForSelector('#relayEditorSurface-positive textarea');
      const confirm = tab.locator('#relayInlineActionConfirm');
      const request = async () => {
        if (action === 'inbox') {
          await click('#relaySourceMenuBtn');
          await click('#tagRelayClear');
        } else if (action === 'history') {
          if (!await tab.isVisible('#relayHistoryClear')) await click('#relayHistoryToggle');
          await click('#relayHistoryClear');
        } else {
          await click('#relayPlanMenuBtn');
          await click('#relayDeletePlan');
        }
        await confirm.waitFor();
      };
      if (action === 'history') {
        await click('#relayCopyPositive');
        await tab.waitForFunction(key => JSON.parse(localStorage.getItem(key)).history.length === 1, key);
      }
      await request();
      if (action === 'switch') {
        await click('#relayPlanPickerBtn');
        await click('#relayPlanList :text-is("方案乙")');
        await tab.waitForFunction(key => JSON.parse(localStorage.getItem(key)).activePlanId === 'two', key);
        check(!await confirm.isVisible() && (await read()).plans.length === 2, '切换后仍能删除旧方案');
      } else {
        const previous = await read();
        await peer.evaluate(({ key, action }) => {
          const v = JSON.parse(localStorage.getItem(key));
          if (action === 'global') v.activePlanId = 'two';
          if (action === 'plan') { v.plans[0].revision++; v.plans[0].positive.text = 'edited'; }
          if (action === 'inbox') v.inbox[0] = { ...v.inbox[0], entryId: 'entry-b', key: 'hub_demo:entry-b',
            prompt: 'red', body: 'red', title: '素材乙' };
          if (action === 'history') v.history.push({ ...v.history[0], id: 'another', createdAt: Date.now(), positive: 'later' });
          localStorage.setItem(key, JSON.stringify(v));
        }, { key, action });
        await tab.waitForFunction(() => window.storageTick > 0);
        const peerCopy = await read();
        if (await confirm.isVisible()) await confirm.click();
        await tab.evaluate(key => navigator.locks.request(key + ':lock', () => {}), key);
        check(JSON.stringify(peerCopy) === JSON.stringify(await read()), '旧确认写了新资料');
        await request();
        await confirm.click();
        const target = ['history', 'inbox'].includes(action) ? action : 'plans';
        await tab.waitForFunction(({ key, target }) => JSON.parse(localStorage.getItem(key))[target].length
          === (target === 'plans' ? 1 : 0), { key, target });
        const after = await read();
        check(after.writes === previous.writes + 1, '重新确认后应只写一次');
        if (target === 'plans') check(after.plans[0].id === 'two' && after.activePlanId === 'two', '影响了乙方案');
      }
      check(!errors.length, errors.join(', '));
      results.push(action);
    } finally { await ctx.close(); }
  }
  return results;
}

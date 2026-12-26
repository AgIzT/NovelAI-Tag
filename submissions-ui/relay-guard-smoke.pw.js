// 回环预览。只用内存书目与普通示例文字，模拟旧快照和书目、组件的两种到达顺序。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机共创预览');
  const results = [];
  for (const order of ['panels-first', 'catalog-first', 'library-pending', 'clear', 'mobile-clear', 'reload']) {
    const mobile = order === 'mobile-clear';
    const ctx = await page.context().browser().newContext({ isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const tab = await ctx.newPage(), errors = [], blockedImages = [];
    tab.setDefaultTimeout(7000);
    const el = sel => tab.locator(sel).first();
    const click = sel => mobile ? el(sel).tap() : el(sel).click();
    const askClear = async () => {
      if (mobile) {
        await click('#relayPlanMenuBtn');
        await click('#relayMenuClearChannel');
      } else await click('#relayClearChannelBtn');
      await el('#relayInlineActionConfirm').waitFor();
    };
    const check = (ok, message) => { if (!ok) throw Error(order + ' ' + message); };
    const frames = () => tab.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    tab.on('pageerror', e => errors.push(e.message));
    tab.on('request', req => { if (req.url().includes('protected-tag')) blockedImages.push(req.url()); });
    let catalogReady, scriptReady;
    const catalog = new Promise(resolve => { catalogReady = resolve; });
    const script = new Promise(resolve => { scriptReady = resolve; });
    try {
      await tab.addInitScript(restore => {
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => window.copies.push(text) } });
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-tag-relay-rail', 'open');
        // 使用已经迁移完成的库，确保早开的收藏货架无需等迁移写入通知也能刷新。
        localStorage.setItem('fadian-community-favorites-migrated-v1', '1');
        localStorage.setItem('fadian-favs-v2', JSON.stringify({ format: 'novelai-tag-favorites-library', version: 2,
          libraryId: 'relay-favorites', migratedFrom: 'v1', communityMigrated: true, presetsSeeded: 1, updatedAt: '2026-12-26T00:00:00Z',
          items: [{ key: 'hub_demo:hub-demo-artist', note: '' }], folders: [], memberships: [] }));
        if (!restore) {
          const plan = (id, name, text) => ({ id, name, revision: 1, positive: { text, folds: {} }, negative: { text: '', folds: {} } });
          localStorage.setItem('fadian-tag-relay-v4', JSON.stringify({ version: 4, activePlanId: 'one', inbox: [], history: [],
            plans: [plan('one', '正在输入', ''), plan('two', '切换目标', 'other-plan')] }));
          return;
        }
        const source = (id, word) => ({ kind: 'entry', title: word, prompt: word, body: word,
          codexId: id, entryId: 'row', image: '/demo/return.png?' + word, path: ['示例'],
          access: { nsfw: false, r18g: false }, accessKnown: true });
        const hidden = source('was-normal', 'protected-tag'), visible = source('hub_demo', 'allowed-tag');
        localStorage.setItem('fadian-tag-relay-v4', JSON.stringify({ version: 4, inbox: [hidden, visible],
          history: [], activePlanId: 'old', plans: [{ id: 'old', name: '旧方案', positive: {
            text: 'handwritten, \u200b#one\u200b, \u200b#two\u200b', folds: { one: hidden, two: visible },
          }, negative: { text: '', folds: {} } }] }));
      }, !order.endsWith('clear'));
      if (order === 'library-pending') {
        await tab.addInitScript(() => {
          localStorage.setItem('fadian-nsfw-ok', '1');
          const request = navigator.locks.request.bind(navigator.locks);
          navigator.locks.request = async (name, ...args) => {
            if (name === 'fadian-favs-v2:lock' && !window.releaseLibrary) {
              await new Promise(resolve => { window.releaseLibrary = resolve; });
            }
            return request(name, ...args);
          };
        });
      }
      let reclassified = false;
      if (order === 'reload') {
        // 模拟本地编辑服务，拦下所有编辑请求，绝不写入实际书目。
        await tab.addInitScript(() => localStorage.setItem('fadian-editmode', '1'));
        await tab.route('**/__edit__/**', route => {
          const request = route.request();
          if (request.url().endsWith('/ping')) return route.fulfill({ json: { ok: true, editable: ['hub_demo'] } });
          if (request.url().endsWith('/codex') && request.postDataJSON().fields?.nsfw) {
            reclassified = true;
            return route.fulfill({ json: { ok: true } });
          }
          return route.abort();
        });
      }
      await tab.route('**/data/codexes.json', async route => {
        const response = await route.fetch(), entries = await response.json();
        if (reclassified) entries.find(book => book.id === 'hub_demo').nsfw = true;
        entries.push({ id: 'was-normal', title: '分级变更演示', type: 'pack', nsfw: true });
        await catalog;
        return route.fulfill({ json: entries });
      });
      await tab.route(/\/(?:generated|dist)\/relay(?:-[a-f0-9]+)?\.js$/, async route => {
        await script;
        return route.continue();
      });
      if (order !== 'panels-first') catalogReady();
      if (order !== 'catalog-first' && order !== 'library-pending') scriptReady();
      await tab.goto(origin + '/?c=hub_demo', { waitUntil: 'domcontentloaded' });
      const positive = el('#relayEditorSurface-positive textarea');
      const negative = el('#relayEditorSurface-negative textarea');
      const output = el('#relayPositiveOutput');
      if (mobile) {
        await el('.card').waitFor();
        if (await el('#tagRelayBtn').isVisible()) await click('#tagRelayBtn');
        else { await click('#moreBtn'); await click('#tagRelayMenuLink'); }
      }
      await positive.waitFor();
      if (order.endsWith('clear')) {
        await positive.fill('positive-A');
        await click('#relayEditorTab-negative');
        await negative.fill('negative-B');
        await click('#relayEditorTab-positive');
        await askClear();
        await click('#relayEditorTab-negative');
        check(!await el('#relayInlineActionConfirm').isVisible(), '切换通道未取消清空');
        check(await positive.inputValue() === 'positive-A' && await negative.inputValue() === 'negative-B', '切换后误清');
        await askClear();
        await negative.fill('new-B');
        check(!await el('#relayInlineActionConfirm').isVisible(), '新输入未取消旧确认');
        await askClear();
        await click('#relayInlineActionConfirm');
        await tab.waitForFunction(() => document.querySelector('#relayEditorSurface-negative textarea').value === '');
        await click('#toast .toast-action');
        check(await negative.inputValue() === 'new-B' && await positive.inputValue() === 'positive-A', '清空撤销目标不匹配');
        await askClear();
        await click('#relayPlanPickerBtn');
        await click('#relayPlanList :text-is("切换目标")');
        await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).activePlanId === 'two');
        check(!await el('#relayInlineActionConfirm').isVisible(), '切换方案未取消清空');
        const plans = await tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).plans);
        check(plans.find(plan => plan.id === 'one').negative.text === 'new-B' &&
          plans.find(plan => plan.id === 'two').positive.text === 'other-plan', '换方案后清空了其它内容');
        if (!mobile) {
          // 阻止一次存盘。只清目标通道，失败后要能撤销，磁盘里的两个方案都不能被改写。
          await click('#relayEditorTab-positive');
          await tab.evaluate(() => {
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (key === 'fadian-tag-relay-v4') {
                Storage.prototype.setItem = setItem;
                throw new DOMException('模拟存储已满', 'QuotaExceededError');
              }
              return setItem.call(this, key, value);
            };
          });
          await askClear();
          await click('#relayInlineActionConfirm');
          await el('.relay-save-state').waitFor();
          check(!await positive.inputValue(), '存储失败后的操作目标错误');
          check(await tab.evaluate(expected => JSON.stringify(JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).plans)
            === JSON.stringify(expected), plans), '存储失败改写了已保存内容');
          await click('#toast .toast-action');
          check(await positive.inputValue() === 'other-plan', '存储失败后未能撤销');
        }
      } else {
        const checkLocked = async ready => {
          const text = await output.inputValue();
          check(text.includes('handwritten'), '误锁手写内容');
          check(!text.includes('protected-tag') && !await el('#tagRelayRail').evaluate(n => n.innerText.includes('protected-tag')), '显示了受限来源');
          check(text.includes('allowed-tag') === ready, '普通来源判定时序错误');
        };
        if (order === 'panels-first') {
          await output.waitFor({ state: 'attached' });
          await checkLocked(false);
          await click('#relaySourceTabFavorites');
          catalogReady();
        }
        if (order === 'library-pending') {
          await tab.waitForFunction(() => Boolean(window.releaseLibrary));
          const peer = await ctx.newPage();
          await peer.goto(origin + '/assets/favorites-library.css');
          await peer.evaluate(() => localStorage.setItem('fadian-nsfw-ok', '0'));
          scriptReady();
          await output.waitFor({ state: 'attached' });
          await checkLocked(false);
          await tab.evaluate(() => window.releaseLibrary());
        }
        await el('.card').waitFor();
        scriptReady();
        if (order === 'panels-first') {
          await el('#relaySourceList .tag-relay-chip').waitFor();
          await click('#relaySourceTabInbox');
        }
        await output.waitFor({ state: 'attached' });
        await frames();
        await checkLocked(true);
        check(await el('#relaySourceList').innerText().then(t => t.includes('allowed-tag')), '书目就绪后没有恢复普通来源');
        await click('#relayOutputToggle');
        await output.waitFor();
        await click('#relayCopyPositive');
        await tab.waitForFunction(() => window.copies.length && JSON.parse(localStorage.getItem('fadian-tag-relay-v4')).history.length);
        check(await tab.evaluate(() => window.copies[0].includes('allowed-tag') && !window.copies[0].includes('protected-tag')),
          '复制结果与分级不符');
        await click('#relayHistoryToggle');
        await el('.tag-relay-history-card').waitFor();
        check(!blockedImages.length && !await el('#relayCopyHistory').innerText().then(t => t.includes('protected-tag')),
          '锁定图片发起请求或被写入成品记录');
        if (order === 'reload') {
          await el('#editToggle').waitFor({ state: 'attached' });
          await click('#codexBtn');
          await click('.edit-door');
          await el('#cxNsfw').check();
          const loaded = tab.waitForResponse(r => reclassified && r.url().includes('/__edit__/ping'));
          await click('#cxSave');
          await loaded;
          await frames();
          await checkLocked(false);
          check(!(await el('#relaySourceList').innerText()).includes('allowed-tag'), '整本改为受限后仍可见');
          await el('.tag-relay-history-locked').waitFor();
          check(!(await el('#relayCopyHistory').innerText()).includes('allowed-tag'), '旧成品记录没有锁定');
          await click('#relayCopyPositive');
          await tab.waitForFunction(() => window.copies.length > 1);
          check(await tab.evaluate(() => window.copies[1].includes('handwritten') && !window.copies[1].includes('-tag')),
            '书目重载后复制了受限来源');
        }
      }
      check(!errors.length, errors.join());
      results.push(order);
    } finally { catalogReady(); scriptReady(); await ctx.close(); }
  }
  return results;
}

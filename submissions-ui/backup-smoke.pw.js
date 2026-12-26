// 用 playwright-cli --session=... run-code --filename=submissions-ui/backup-smoke.pw.js。
// 起始页为临时回环站点的 favicon.ico，本地发行版追加 ?edition=1。全程使用合成收藏和模拟剪贴板。
async page => {
  const base = new URL(page.url());
  if (base.hostname !== '127.0.0.1') throw Error('只用于隔离本机站点');
  const local = base.searchParams.has('edition');
  const results = [];
  for (const mobile of [false, true]) {
    const ctx = await page.context().browser().newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', serviceWorkers: 'block', acceptDownloads: true,
    });
    const errors = [], loads = [];
    // JSON 对象键顺序不影响内容。收藏、文件夹及归类的数组顺序仍逐项核对。
    const canonical = value => {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
      }
      return value;
    };
    const check = (ok, title) => { if (!ok) throw Error((mobile ? 'mobile ' : 'desktop ') + title); };
    try {
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(14000);
      tab.on('pageerror', err => errors.push(err.message));
      await ctx.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin !== base.origin || request.method() !== 'GET') return route.abort();
        // 只读预览不接账号服务。用明确的未登录响应验证云端入口和返回，不依赖真实会话。
        if (!local && url.pathname === '/api/account/me') {
          return route.fulfill({ status: 401, json: { ok: false, code: 'SIGNED_OUT' } });
        }
        if (/\/(?:generated|dist)\/(?:backup|vue-runtime)(?:-[a-f0-9]+)?\.js$/.test(url.pathname)) {
          loads.push(url.pathname.split('/').pop());
        }
        return route.continue();
      });
      const demo = !local && (await (await ctx.request.get(base.origin + '/data/codexes.json')).json()).some(book => book.id === 'hub_demo');
      await tab.addInitScript(({ local, demo }) => {
        if (location.hostname !== '127.0.0.1') return;
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-motion', 'off');
        localStorage.setItem('fadian-resume-prompt-dismissed-v1', '1');
        window.copies = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => window.copies.push(text) } });
        if (localStorage.getItem('fadian-favs-v2')) return;
        const when = '2026-01-01T00:00:00.000Z';
        const key = local ? 'demo:demo-0001' : demo ? 'hub_demo:hub-demo-artist' : 'suozhang:suozhang-5831';
        const items = [{ key, note: '保留测试备注', addedAt: when }];
        if (local) items.push({ key: 'community:kept-local', note: '本地恢复不可改写社区', addedAt: when });
        localStorage.setItem('fadian-community-favorites-migrated-v1', '1');
        localStorage.setItem('fadian-favs-v2', JSON.stringify({
          version: 2, format: 'novelai-tag-favorites-library', libraryId: 'qa-ui',
          updatedAt: when, migratedFrom: 'v1', communityMigrated: true, presetsSeeded: 1, items,
          folders: [{ id: 'qa', name: '备份测试夹', createdAt: when, order: 0, coverItemId: '' }],
          memberships: items.map(item => ({ itemKey: item.key, folderId: 'qa', addedAt: when })),
        }));
      }, { local, demo });
      const el = selector => tab.locator(selector).first();
      const press = selector => mobile ? el(selector).tap() : el(selector).click();
      const busy = () => tab.waitForFunction(() => document.querySelector('#favoritesBackupPanel')?.getAttribute('aria-busy') === 'false');
      const read = () => tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-favs-v2')));
      const choose = async file => {
        const chooser = tab.waitForEvent('filechooser');
        await press('label[for=favoritesImportFile]');
        await (await chooser).setFiles(file);
        await busy();
        await el('#favoritesImportPreview').waitFor({ state: 'visible' });
      };
      await tab.goto(base.origin + (demo ? '/?c=hub_demo' : '/'), { waitUntil: 'domcontentloaded' });
      await el('.card').waitFor();
      if (await el('.n5-notice-close').isVisible()) await press('.n5-notice-close');
      check(await tab.evaluate(() => document.body.classList.contains('local-edition')) === local, 'wrong edition');
      await press('label:has(#onlyFav)');
      await el('.favorite-library-card').waitFor();
      await el('#favoritesViewBackupBtn').waitFor();
      check(loads.length === 0 && !await el('#favoritesImportFile').count(), 'loaded early');
      const initial = await read();
      await press('#favoritesViewBackupBtn');
      await el('#favoritesExportBtn').waitFor();
      await busy();
      check(await el('#favoritesCurrentAtlas').textContent() === '1', 'visible count');
      check(Boolean(await el('#favoritesPickupSection').count()) !== local, 'pickup in wrong edition');
      check(!local || await el('link[href$="/local-edition.css"]').count(), 'local stylesheet absent');
      const downloaded = tab.waitForEvent('download');
      await press('#favoritesExportBtn');
      const download = await downloaded;
      check(download.suggestedFilename().startsWith('novelai-tag-favorites-'), 'download name');
      await busy();
      await press('#favoritesExportTextBtn');
      await busy();
      const transfer = await tab.evaluate(() => window.copies[0]);
      check(transfer?.startsWith('NAITAG1.'), 'missing transfer');
      await press('.favorites-transfer summary');
      await el('#favoritesImportText').dispatchEvent('keydown',
        { key: 'Escape', code: 'Escape', isComposing: true, bubbles: true, cancelable: true });
      check(await el('#favoritesBackupPanel').isVisible(), '组字关闭了备份面板');
      await el('#favoritesImportText').fill(transfer);
      await press('#favoritesImportTextBtn');
      await busy();
      await el('#favoritesImportPreview').waitFor({ state: 'visible' });
      check(await el('#favoritesRestoreBtn').isDisabled(), 'identical transfer not a no-op');
      await el('#favoritesImportText').fill(JSON.stringify({
        format: 'novelai-tag-favorites', version: 1,
        favorites: { atlas: [demo ? { codexId: 'hub_demo', entryId: 'hub-demo-empty' }
          : { codexId: local ? 'demo' : 'suozhang', entryId: local ? 'demo-0002' : 'suozhang-5860' }], community: [] },
      }));
      await press('#favoritesImportTextBtn');
      await busy();
      await press('#favoritesRestoreBtn');
      await busy();
      check((await read()).items.length === initial.items.length + 1, 'V1 merge');
      await choose(await download.path());
      await press('label:has(input[name=favoritesRestoreMode][value=replace])');
      await press('#favoritesRestoreBtn');
      await el('#favoritesReplaceBack').waitFor();
      check((await read()).items.length === initial.items.length + 1, 'wrote before explicit confirmation');
      await tab.goBack();
      await el('#favoritesReplaceConfirm').waitFor({ state: 'hidden' });
      check(await el('#favoritesBackupPanel').isVisible(), 'back closed two layers');
      await press('label:has(input[name=favoritesRestoreMode][value=merge])');
      await tab.goForward();
      await tab.waitForFunction(() => history.state?.layers?.at(-1)?.id === 'favoritesBackupPanel'
        && document.querySelector('#favoritesReplaceConfirm').hidden);
      check((await read()).items.length === initial.items.length + 1, 'forward restored an unconfirmed backup');
      await press('label:has(input[name=favoritesRestoreMode][value=replace])');
      await press('#favoritesRestoreBtn');
      await press('#favoritesReplaceConfirmBtn');
      await busy();
      await el('#favoritesReplaceConfirm').waitFor({ state: 'hidden' });
      const after = await read();
      for (const field of ['items', 'memberships', 'folders']) {
        check(JSON.stringify(canonical(after[field])) === JSON.stringify(canonical(initial[field])), field + ' changed after restore');
      }
      check(await el('#favoritesBackupStatus').textContent().then(text => text.includes('覆盖完成')), 'no receipt');
      if (local) {
        // 备份与设备复用了相同夹编号，但夹名已不同。本地版保留的社区归属不能跟着编号走。
        const restore = async (payload, empty = false) => {
          if (!await el('#favoritesImportText').isVisible()) await press('.favorites-transfer summary');
          await el('#favoritesImportText').fill(JSON.stringify(payload));
          await press('#favoritesImportTextBtn');
          await busy();
          await press('label:has(input[name=favoritesRestoreMode][value=replace])');
          await press('#favoritesRestoreBtn');
          await el('#favoritesReplaceMessage').waitFor();
          if (empty) check((await el('#favoritesReplaceMessage').innerText()).includes('清空全部本地法典收藏'), '缺少清空提示');
          await press('#favoritesReplaceConfirmBtn');
          await busy();
          await el('#favoritesReplaceConfirm').waitFor({ state: 'hidden' });
          return read();
        };
        const result = await restore({ format: 'novelai-tag-favorites', version: 2,
          favorites: { atlas: [{ codexId: 'demo', entryId: 'demo-0002' }], community: [] },
          folders: [{ id: 'qa', name: '导入夹' }], memberships: [{ itemKey: 'demo:demo-0002', folderId: 'qa' }] });
        const folder = (lib, key) => lib.memberships.filter(m => m.itemKey === key)
          .map(m => lib.folders.find(f => f.id === m.folderId).name).join();
        check(folder(result, 'demo:demo-0002') === '导入夹' && folder(result, 'community:kept-local') === '备份测试夹',
          '同编号异名夹恢复后归属错乱');
        const empty = await restore({ format: 'novelai-tag-favorites', version: 1, favorites: { atlas: [], community: [] } }, true);
        check(empty.items.length === 1 && folder(empty, 'community:kept-local') === '备份测试夹', '清空本地时丢失社区项');
        check((await el('#favoritesBackupStatus').innerText()).includes('本地法典收藏 0 条'), '保留项计入了本地数量');
      }
      const width = await tab.evaluate(() => {
        const node = document.querySelector('.favorites-backup-dialog');
        return Math.max(document.documentElement.scrollWidth - innerWidth, node.scrollWidth - node.clientWidth);
      });
      check(width <= 1, 'dialog overflow');
      await press('#favoritesBackupClose');
      await tab.waitForFunction(() => document.activeElement?.id === 'favoritesViewBackupBtn');
      check(loads.length === 2 && new Set(loads).size === 2, 'duplicate imports ' + JSON.stringify(loads));
      check(!errors.length, JSON.stringify(errors));
      let accountReturn = false;
      if (!local) {
        await press('#favoritesViewBackupBtn');
        await busy();
        await press('[data-backup-login]');
        await el('#accountLoginTitle').waitFor();
        await tab.goBack();
        await el('#accountDialog').waitFor({ state: 'hidden' });
        check(!await el('#favoritesBackupPanel').isVisible(), 'unexpected second layer after account');
        accountReturn = true;
      }
      check(!errors.length, JSON.stringify(errors));
      results.push({ mobile, local, loads, accountReturn, width, exactRestore: true, status: 'PASS' });
    } finally { await ctx.close(); }
  }
  return results;
}

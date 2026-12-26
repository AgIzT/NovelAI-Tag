// 仅本机 --admin --nsfw-zone 演示库。每项新建浏览器环境，无生产请求、真实账号或系统剪贴板写入。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('请先打开本机共创预览');
  const storageKey = 'fadian-content-blocking-v1';
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(label); };
  const run = async (name, fn) => {
    const ctx = await page.context().browser().newContext({ reducedMotion: 'reduce',
      viewport: { width: 1366, height: 840 }, serviceWorkers: 'block' });
    const tab = await ctx.newPage(), peer = await ctx.newPage();
    const errors = [];
    ctx.setDefaultTimeout(8000);
    tab.on('pageerror', error => errors.push(error.message));
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort('blockedbyclient'));
    try {
      await peer.goto(origin + '/assets/favorites-library.css');
      await peer.evaluate(() => {
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-resume-prompt', 'never');
        localStorage.setItem('fadian-motion', 'off');
      });
      await tab.addInitScript(() => {
        window.writes = [];
        Object.defineProperty(navigator, 'clipboard', { value: {
          write: async () => writes.push('image'), writeText: async text => writes.push(text),
        } });
      });
      const block = (words, keys = [], enabled = true) => peer.evaluate(({ storageKey, words, keys, enabled }) => {
        const entries = keys.map(key => ({ key, title: 'old snapshot', codexId: key.split(':')[0], rating: 'safe' }));
        localStorage.setItem(storageKey, JSON.stringify({ version: 1, words, entries, enabled }));
      }, { storageKey, words, keys, enabled });
      const go = async (search = '?c=hub_demo') => {
        await tab.goto(origin + '/' + search, { waitUntil: 'domcontentloaded' });
        await tab.waitForSelector('#moreBtn');
      };
      await fn({ tab, peer, block, go });
      check(!errors.length, name + ' 异常 ' + errors.join(', '));
      results.push(name);
    } finally { await ctx.close(); }
  };
  const rated = async route => {
    const json = await (await route.fetch()).json();
    json.entries[0].rating = 'nsfw';
    json.entries[0].nsfw = true;
    return route.fulfill({ json });
  };
  await run('启动等待中跨页撤权和屏蔽', async ({ tab, peer, block, go }) => {
    await peer.evaluate(() => localStorage.setItem('fadian-nsfw-ok', '1'));
    let release, photos = 0;
    const ready = tab.waitForRequest('**/data/codexes.json');
    const gate = new Promise(resolve => { release = resolve; });
    await tab.route('**/data/hub_demo.json', rated);
    await tab.route('**/data/codexes.json', async route => { await gate; await route.continue(); });
    tab.on('request', req => { if (req.url().endsWith('/images/hub_demo/demo.jpg')) photos++; });
    const launch = go();
    try {
      await ready;
      await peer.evaluate(() => localStorage.setItem('fadian-nsfw-ok', '0'));
      await block(['fog']);
    } finally { release(); }
    await launch;
    await tab.waitForFunction(() => document.querySelector('#blockingResultBtn').textContent.includes('1 项'));
    check(!await tab.locator('#nsfwToggle').isChecked() && !photos && !await tab.locator('#masonry .card').count(), '用了旧权限');
  });
  for (const change of ['remove', 'reclassify', 'silent-remove', 'unchanged']) {
    await run('一次例外 ' + change, async ({ tab, peer, block, go }) => {
      const id = await peer.evaluate(async () => {
        const data = await (await fetch('/api/community?view=public')).json();
        return data.entries.find(item => !item.nsfw && item.rating !== 'nsfw' && item.images?.length)?.id;
      });
      check(id, '需要带图演示作品');
      await block([], ['community:' + id]);
      let changed = false, seen = false;
      await tab.route('**/api/community?**', async route => {
        const json = await (await route.fetch()).json();
        if (changed && json.entries) {
          seen = true;
          if (change.endsWith('remove')) json.entries = json.entries.filter(item => item.id !== id);
          if (change === 'reclassify') Object.assign(json.entries.find(item => item.id === id), { nsfw: true, rating: 'nsfw' });
        }
        return route.fulfill({ json });
      });
      await go('?c=community&entry=' + id);
      await tab.waitForSelector('#blockingReveal.show');
      changed = true;
      if (change !== 'silent-remove') {
        const received = tab.waitForResponse(response => response.url().includes('/api/community?view=public'));
        await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:owner-changed')));
        await received;
        if (change !== 'unchanged') await tab.waitForFunction(() => document.querySelector('#blockingResultBtn').textContent === '屏蔽管理');
      }
      if (await tab.locator('#blockingRevealOnce').isVisible()) await tab.click('#blockingRevealOnce');
      await tab.waitForSelector('#blockingReveal', { state: 'hidden' });
      check(seen, '公开列表没有刷新');
      check(await tab.locator('#lightbox.is-open').isVisible() === (change === 'unchanged'), change + ' 例外复核');
    });
  }
  await run('停靠栏先发现撤稿时绘集同步移除卡片', async ({ tab, peer, go }) => {
    const id = await peer.evaluate(async () => {
      const data = await (await fetch('/api/community?view=public')).json();
      const item = data.entries.find(e => !e.nsfw && e.rating !== 'nsfw' && e.images?.length);
      localStorage.setItem('fadian-favs', JSON.stringify(['community:' + item.id]));
      return item.id;
    });
    let withdrawn = false, refreshed = 0;
    await tab.addInitScript(() => {
      const now = Date.now;
      window.advance = 0;
      Date.now = () => now() + window.advance;
    });
    await tab.route('**/api/community?**', async route => {
      const headers = { ...route.request().headers() };
      delete headers['if-none-match'];
      const json = await (await route.fetch({ headers })).json();
      if (json.entries) {
        if (withdrawn) refreshed++;
        json.entries = withdrawn ? [] : json.entries.filter(row => row.id === id);
      }
      return route.fulfill({ json });
    });
    await go('?c=community');
    await tab.waitForSelector('#masonry .hub-card');
    await tab.click('#tagRelayBtn');
    await tab.waitForSelector('#relaySourceTabFavorites');
    withdrawn = true;
    await tab.evaluate(() => { window.advance = 31_000; });
    await tab.click('#relaySourceTabFavorites');
    await tab.waitForSelector('#masonry .hub-card', { state: 'detached' });
    check(refreshed === 1, '其它视图应复用这次新列表，实际拉取 ' + refreshed);
    check(!await tab.locator('#lightbox.is-open').count(), '撤稿后仍打开详情');
  });
  await run('已打开的浏览记录跟随撤回', async ({ tab, peer, go }) => {
    const id = await peer.evaluate(async () => {
      const data = await (await fetch('/api/community?view=public')).json();
      const item = data.entries.find(e => !e.nsfw && e.rating !== 'nsfw' && e.images?.length);
      localStorage.setItem('fadian-recent', JSON.stringify([{ codexId: 'community', entryId: item.id, title: 'old' }]));
      return item.id;
    });
    let withdrawn = false;
    await tab.route('**/api/community?**', async route => {
      const json = await (await route.fetch()).json();
      if (withdrawn && json.entries) json.entries = json.entries.filter(e => e.id !== id);
      return route.fulfill({ json });
    });
    await go('?c=community');
    await tab.waitForSelector('.card');
    await tab.click('#moreBtn');
    await tab.click('#historyBtn');
    await tab.waitForSelector('.recent-item');
    withdrawn = true;
    await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:owner-changed')));
    await tab.waitForSelector('#recentList .recent-empty');
    check(!await tab.locator('#recentList img, #recentList .recent-title').count(), '撤回后仍有旧记录');
    check(!(await tab.innerText('#recentList')).includes('已被屏蔽'), '把已撤回写成已屏蔽');
  });
  await run('最近浏览和管理页不显示改级前的记录', async ({ tab, peer, block, go }) => {
    await peer.evaluate(() => localStorage.setItem('fadian-recent', JSON.stringify([{
      codexId: 'hub_demo', entryId: 'hub-demo-artist', title: 'old snapshot', thumb: '/images/hub_demo/demo.jpg',
    }])));
    await tab.route('**/data/hub_demo.json', rated);
    await go();
    await tab.waitForSelector('.card');
    await tab.click('#moreBtn');
    await tab.click('#historyBtn');
    await tab.waitForSelector('#historyPanel.show');
    check(!await tab.locator('#recentList img, #recentList .recent-title').count(), '受限旧记录');
    check((await tab.innerText('#recentList')).includes('限制级'), '把已改级写成已屏蔽');
    check(await tab.locator('#clearRecent').isEnabled(), '没有可见条目也能清空');
    await tab.click('#historyClose');
    await block([], ['hub_demo:hub-demo-artist']);
    await tab.click('#moreBtn');
    await tab.click('#blockingMenuBtn');
    await tab.click('#blockingEntriesTab');
    const button = tab.locator('#blockingEntryList button').first();
    await button.waitFor();
    check((await button.getAttribute('aria-label')).includes('受限卡片'), '读屏名漏出旧标题');
  });
  await run('坏清单和过新版本的恢复', async ({ tab, peer, block, go }) => {
    await peer.evaluate(key => localStorage.setItem(key, '{invalid'), storageKey);
    await go();
    await tab.click('#moreBtn');
    await tab.click('#blockingMenuBtn');
    await tab.waitForSelector('#blockingReadWarning');
    check(!await tab.isVisible('#blockingWordsEmpty'), '坏清单伪装为空');
    await peer.evaluate(key => localStorage.setItem(key, JSON.stringify({ version: 2 })), storageKey);
    await tab.waitForFunction(() => document.querySelector('#blockingReadMessage').textContent.includes('更新版本'));
    await tab.click('#blockingReadRetry');
    check(await peer.evaluate(key => JSON.parse(localStorage.getItem(key)).version === 2, storageKey), '重试覆盖过新版本');
    await block(['rain']);
    await tab.waitForSelector('[data-remove-word=rain]');
    check(!await tab.isVisible('#blockingReadWarning'), '恢复后仍然有警告');
  });
  await run('筛选范围内统计屏蔽', async ({ tab, peer, block, go }) => {
    const id = await peer.evaluate(async () => (await (await fetch('/api/community?view=public')).json()).entries
      .find(e => !e.nsfw && e.rating !== 'nsfw')?.id);
    check(id, '演示库没有普通作品');
    await block([], ['community:' + id]);
    await go('?c=community&tag=absent-fixture-tag');
    await tab.waitForSelector('#empty:not([hidden])');
    await tab.waitForFunction(() => document.querySelector('#empty').innerText.includes('当前筛选下还没有作品'));
    check(!await tab.locator('#masonry .card').count(), '无关作品影响空状态');
  });
  await run('跨页清空和前进历史', async ({ tab, peer, block, go }) => {
    const old = { codexId: 'hub_demo', entryId: 'hub-demo-empty', title: 'old X', at: Date.now() };
    await peer.evaluate(x => localStorage.setItem('fadian-recent', JSON.stringify([x])), old);
    await peer.goto(origin + '/?c=hub_demo');
    await peer.waitForSelector('.card');
    await go();
    await tab.click('#moreBtn');
    await tab.click('#historyBtn');
    await tab.waitForSelector('.recent-item');
    await tab.click('#clearRecent');
    await tab.click('#recentClearSubmit');
    await tab.waitForFunction(() => !JSON.parse(localStorage.getItem('fadian-recent')).length);
    await peer.locator('.card:not(.no-img) .zoom-btn').first().evaluate(n => n.click());
    await tab.waitForFunction(() => JSON.parse(localStorage.getItem('fadian-recent')).length);
    const ids = await tab.evaluate(() => JSON.parse(localStorage.getItem('fadian-recent')).map(x => x.entryId));
    check(ids.length === 1 && ids[0] === 'hub-demo-artist', '已清除的 X 复活');
    await tab.waitForSelector('.recent-item');
    await tab.goBack();
    await tab.waitForSelector('#historyPanel', { state: 'hidden' });
    await block([], ['hub_demo:hub-demo-artist']);
    await tab.waitForFunction(() => document.querySelectorAll('#masonry .card').length === 1);
    await tab.goForward();
    await tab.waitForSelector('#historyPanel.show');
    check(!await tab.locator('#recentList img, #recentList .recent-title').count(), '旧页面快照没有重新筛选');
  });
  await run('灯箱导航和图片转码期间撤权', async ({ tab, peer, block, go }) => {
    await peer.evaluate(() => localStorage.setItem('fadian-nsfw-ok', '1'));
    await tab.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (done, ...args) {
        original.call(this, blob => { window.finishCopy = () => done(blob); }, ...args);
      };
    });
    await tab.route('**/data/hub_demo.json', async route => {
      const json = await (await route.fetch()).json();
      json.entries = ['X', 'Y', 'Z'].map((title, index) => ({ ...json.entries[0], title, id: 'lamp-' + title, tags: title,
        nsfw: index === 0, rating: index === 0 ? 'nsfw' : 'safe' }));
      return route.fulfill({ json });
    });
    await go('?c=hub_demo&entry=lamp-X');
    await tab.waitForFunction(() => document.querySelector('#lightboxImg').naturalWidth > 0);
    await block(['Y']);
    await tab.waitForFunction(() => document.querySelector('#lightboxNext').title.includes('Z'));
    check((await tab.locator('#lightboxMeta').innerText()).includes('1 / 2'), '灯箱数量没有更新');
    await tab.locator('#copyImageLightbox').evaluate(button => button.click());
    await tab.waitForFunction(() => Boolean(window.finishCopy));
    await peer.evaluate(() => localStorage.setItem('fadian-nsfw-ok', '0'));
    await tab.waitForSelector('#lightbox', { state: 'hidden' });
    await tab.evaluate(() => window.finishCopy());
    check(await tab.evaluate(() => !writes.length), '撤权后仍写了剪贴板');
  });
  await run('画师多选和同源例图', async ({ tab, block, go }) => {
    await go('?c=artist_nai5_personal');
    await tab.waitForSelector('[data-artist-pick]');
    await tab.click('.artist-pick-toggle');
    await tab.locator('[data-artist-pick]').first().press('Enter');
    const button = tab.locator('[data-pick-action="复制"]');
    check(await button.isEnabled(), '未选中画师');
    await block([], ['artist_nai5_personal:artist_nai5_personal_demo_a']);
    await tab.waitForFunction(() => !document.querySelector('#masonry .card'));
    check(await button.isDisabled(), '隐藏的画师仍可复制');
    await block([]);
    await tab.waitForSelector('[data-artist-pick]');
    check(await button.isEnabled(), '解除屏蔽后未重新计算');
    await block([], ['hub_demo:hub-demo-artist']);
    await tab.route('**/data/hub_demo.json', async route => {
      const json = await (await route.fetch()).json();
      json.entries.push({ ...json.entries[0], id: 'pair', tags: 'artist:dairi, test' });
      return route.fulfill({ json });
    });
    const request = tab.waitForResponse(res => res.url().includes('artist_index.json'));
    await go('?c=hub_demo&entry=pair');
    await request;
    await tab.waitForSelector('#lightbox.is-open');
    check(!await tab.locator('#artistStrip img').count(), '隐藏的样张仍被加载');
    await block([]);
    await tab.waitForSelector('#artistStrip img');
  });
  await run('中转站实时收藏跟随屏蔽', async ({ peer, tab, block, go }) => {
    await peer.evaluate(() => localStorage.setItem('fadian-favs', JSON.stringify(['hub_demo:hub-demo-artist', 'hub_demo:hub-demo-empty'])));
    await go();
    await tab.click('#tagRelayBtn');
    await tab.click('#relaySourceTabFavorites');
    const count = n => tab.waitForFunction(expected => document.querySelectorAll('#relaySourceList .tag-relay-chip').length === expected, n);
    await count(2);
    await block(['rain']);
    await count(1);
    await tab.click('#relayFavoriteFindBtn');
    await tab.fill('#relayFavoriteQuery', 'dairi');
    await count(0);
    await block(['rain'], [], false);
    await count(1);
    await tab.locator('#relaySourceList .tag-relay-chip-main').first().click();
    await tab.waitForFunction(() => document.querySelector('#relayPositiveOutput').value.includes('rain'));
    await block([], ['hub_demo:hub-demo-artist']);
    await count(0);
    check((await tab.inputValue('#relayPositiveOutput')).includes('rain'), '规则不得自动改写已保存方案');
  });
  return results;
}

// 逐图编辑与分级撤回交错。仅连接本机 community_hub_preview.mjs，使用普通演示图。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (!['127.0.0.1', 'localhost'].includes(hostname)) throw new Error('仅限本机演示库');
  const results = [];
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  for (const mode of ['history', 'preview', 'loading', 'saving', 'idle', 'account', 'missing', 'stacked']) {
    const mobile = mode === 'idle' || mode === 'account';
    const ctx = await page.context().browser().newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1320, height: 850 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(6000);
    const hit = selector => mobile ? tab.locator(selector).first().tap() : tab.locator(selector).first().click();
    const errors = [];
    tab.on('pageerror', e => errors.push(e.message));
    const user = { id: 'owner-demo', uid: 10143, emailMasked: 'd***@example.com' };
    const item = { id: 'demo-pending', title: '演示作品', nsfw: true, status: 'pending', createdAt: Date.now(),
      category: '场景', imageCount: 2, thumbnail: '/demo/return.png?restricted' };
    const artworks = [0, 1].map(index => ({ index, url: item.thumbnail + index, prompt: 'mountain ' + index,
      negative: '', model: 'NAI v4.5', width: 160, height: 220, characterPrompts: [] }));
    if (mode === 'missing') artworks[1].url = '';
    const draft = { ok: true, ...item, scope: 'full', canByline: true, editVersion: 1, artworks, editCover: 0,
      fields: { title: item.title, category: item.category, tags: [], comment: '', anonymous: false, returnSourceIds: [] },
      prompt: 'mountain', images: artworks.map(image => image.url),
      limits: { title: 60, tags: 5, comment: 500, prompt: 2000, negative: 2000 } };
    let release, blocked, writes = 0, revoked = false, lateImages = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const paused = new Promise(resolve => { blocked = resolve; });
    tab.on('request', req => { if (revoked && req.url().includes('?restricted')) lateImages++; });
    await tab.route('**/api/account/me', r => r.fulfill({ json: { ok: true, user } }));
    await tab.route('**/api/account/submissions**', r => r.fulfill({ json: { ok: true, userId: user.id, submissions: [item] } }));
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, userId: user.id, cursor: 0, generation: 1 } }));
    await tab.route('**/api/community?view=public', r => r.fulfill({ json: { entries: [], features: { nsfwZone: true, likes: false } } }));
    await tab.route('**/api/community?view=my-likes', r => r.fulfill({ json: { available: false, ids: [] } }));
    await tab.route('**/api/community-owner', async r => {
      const { action, artworks: changed } = r.request().postDataJSON();
      if (action === 'draft') return r.fulfill({ json: draft });
      if (action !== 'edit') return r.abort();
      writes++;
      if (mode === 'preview') {
        draft.artworks[1].prompt = changed[1].prompt;
        draft.editVersion++;
        return r.fulfill({ json: { ok: true, ...item } });
      }
      blocked();
      await gate;
      return r.fulfill({ json: { ok: true, ...item } });
    });
    if (mode === 'loading') await tab.route(/\/(?:generated\/composer|dist\/submit-[a-f0-9]{8})\.js$/, async r => {
      blocked();
      await gate;
      return r.continue();
    });
    try {
      if (mode === 'stacked') {
        // 用演示书打开真正的受限灯箱，再经同一入口叠加「我的投稿」。
        await tab.addInitScript(() => localStorage.setItem('fadian-nsfw-ok', '1'));
        await tab.route('**/data/codexes.json', async route => {
          const books = await (await route.fetch()).json();
          books.find(book => book.id === 'hub_demo').nsfw = true;
          return route.fulfill({ json: books });
        });
        await tab.goto(origin + '/?c=hub_demo');
        await tab.locator('#masonry .card:not(.no-img) .zoom-btn').first().evaluate(button => button.click());
        await tab.locator('#lightbox.is-open').waitFor();
        await tab.route('**/api/submit-upload', r => r.fulfill({ json: { ok: true, missing: [] } }));
        await tab.route('**/api/submit', r => r.fulfill({ json: { ok: true, id: item.id, accountLinked: true } }));
        await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:compose', {
          detail: { trigger: document.querySelector('#lightboxClose') },
        })));
        await tab.locator('#submitMask.show #subFile').waitFor({ state: 'attached' });
        await tab.evaluate(async () => {
          const files = new DataTransfer();
          const image = await (await fetch('/demo/return.png')).blob();
          files.items.add(new File([image], 'trial.png', { type: 'image/png' }));
          const input = document.querySelector('#subFile');
          input.files = files.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await tab.locator('#subGo:enabled').waitFor();
        await hit('#subConsentWrap');
        await hit('#subGo');
        await hit('#subSuccess [data-my-submissions-open]');
      } else {
        await tab.goto(origin + '/?c=community');
        await hit(mobile ? '#moreBtn' : '[data-account-btn]');
        await hit(mobile ? '[data-more="submissions"]' : '[data-pop="submissions"]');
      }
      const sheet = tab.locator('#mySubmissionsPanel.show');
      await sheet.locator('.msb-card').first().waitFor();
      const peer = await ctx.newPage();
      await peer.goto(origin + '/assets/favorites-library.css');
      const toggle = on => peer.evaluate(enabled => localStorage.setItem('fadian-nsfw-ok', enabled ? '1' : '0'), on);
      await toggle(true);
      const listImage = sheet.locator('img[src*="restricted"]').first();
      await listImage.waitFor();
      await hit('.msb-card-meta');
      await hit('.msb-drawer [data-owner-action="edit"]');
      const form = tab.locator('#submitMask.show .is-editing');
      const images = tab.locator('#submitMask img[src*="restricted"]');
      if (mode === 'history' || mode === 'preview') {
        await form.locator('[data-pick="1"]').click();
        await form.locator('#subPrompt').fill('改过的第二张');
        if (mode === 'history') {
          await tab.goBack();
          await form.waitFor({ state: 'hidden' });
          await tab.goForward();
          await form.waitFor();
          check(await form.locator('#subPrompt').inputValue() === '改过的第二张', '前进后丢失原编辑稿');
          check(!writes && await form.locator('#submitTitle').innerText() === '编辑投稿', '前进后误开新投稿');
        } else {
          await hit('#subGo');
          await form.waitFor({ state: 'hidden' });
          await sheet.locator('[data-ms-preview-idx="1"]').click();
          await sheet.locator('.msb-prompt-pre').filter({ hasText: '改过的第二张' }).waitFor();
          check(writes === 1 && await sheet.locator('.msb-film-btn').count() === 2, '保存后同状态预览未更新');
        }
        check(!errors.length, errors.join(' / '));
        results.push({ mode, mobile, writes });
        continue;
      } else if (mode === 'missing') {
        await tab.getByText('请先确认当前分区允许预览这篇作品').first().waitFor();
        check(!await form.count(), '缺图的编辑器不应打开');
      } else {
        if (mode !== 'loading') {
          await form.locator('#subPrompt').fill('未保存的新内容');
          check(await images.count() === 3, mode + ' 未展示全部演示图');
          if (mode === 'saving' || mode === 'account') await hit('#subGo');
        }
        if (!['idle', 'stacked'].includes(mode)) check(await Promise.race([paused.then(() => true), tab.waitForTimeout(5000).then(() => false)]),
          mode + ' 未在预期的步骤阻塞');
        if (mode === 'stacked') check(await tab.locator('#lightbox.is-open').count(), '底层灯箱未保留');
        revoked = true;
        if (mode === 'account') {
          await peer.evaluate(() => localStorage.removeItem('fadian-account-hint'));
          await form.waitFor({ state: 'detached' });
        } else {
          await toggle(false);
          await listImage.waitFor({ state: 'detached' });
        }
        await images.first().waitFor({ state: 'detached' });
        if (mode === 'stacked') {
          await tab.locator('#lightbox').waitFor({ state: 'hidden' });
          if (await form.count()) await hit('[data-close-submit]');
        }
        if (mode === 'idle') {
          check(await form.locator('#subPrompt').inputValue() === '未保存的新内容', '撤回时丢失同账号文字');
          check(await form.locator('#subGo').isDisabled(), '锁定中仍能保存');
          revoked = false;
          await toggle(true);
          await form.locator('#subPreviews img').first().waitFor();
          check(await images.count() === 3, '恢复后图组不完整');
          check(await form.locator('#subPrompt').inputValue() === '未保存的新内容', '恢复时丢失同账号文字');
          await hit('[data-close-submit]');
        }
        release();
        if (mode === 'loading') await sheet.locator('.msb-drawer [data-owner-action="edit"]').waitFor();
        await form.waitFor({ state: 'detached' });
        check(!await images.count() && !lateImages, mode + ' 迟到的响应恢复了预览');
      }
      check(writes === Number(mode === 'saving' || mode === 'account'), mode + ' 保存次数错误');
      check(!errors.length, errors.join(' / '));
      results.push({ mode, mobile, writes, lateImages });
    } finally {
      release();
      await ctx.close();
    }
  }
  return results;
}

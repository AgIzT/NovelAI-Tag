// 资料预览、输入法、图片解码乱序、裁剪导出和返回路径。仅拦截本机预览。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const results = [];
  for (const mobile of [false, true]) {
    const context = await page.context().browser().newContext({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: 'reduce',
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(8000);
    const errors = [];
    const user = { id: 'ava-demo', uid: 203, emailMasked: 'a***@example.com', displayName: '初始', profileRevision: 1 };
    const panel = tab.locator('#accountDialog.show');
    const tap = s => mobile ? tab.locator(s).first().tap() : tab.locator(s).first().click();
    const field = panel.locator('#accountDisplayNameInput');
    const save = panel.locator('[data-save]');
    const clickTab = () => tap(mobile ? '#accountDialog .acct-avatar-trigger' : '#accountDialog .acct-head-controls [data-edit-profile]');
    tab.on('pageerror', e => errors.push(e.message));
    await tab.route('**/api/account/me', r => r.fulfill({ json: { ok: true, user } }));
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, userId: user.id, cursor: 0, generation: 1, snapshots: [] } }));
    // 浏览器端读真实 FormData，避免把测试图片或上传数据落盘。
    await tab.addInitScript(() => {
      const original = window.fetch;
      window.uploads = [];
      window.fetch = async (url, init) => {
        if (url !== '/api/account/profile') return original(url, init);
        const form = init.body;
        const record = JSON.parse(form instanceof FormData ? form.get('profile') : form);
        const blob = form instanceof FormData && form.get('image');
        if (blob) {
          const image = await createImageBitmap(blob);
          record.dimensions = [image.width, image.height];
          image.close();
        }
        window.uploads.push(record);
        if (window.uploads.length === 1) return Response.json({ code: 'BUSY', error: '试验保存失败' }, { status: 500 });
        const user = { id: record.expectedUserId, uid: 203, emailMasked: 'a***@example.com', displayName: record.displayName,
          authorUrl: record.authorUrl, avatar: { kind: 'preset', preset: 'sage' }, profileRevision: record.revision + 1 };
        return Response.json({ ok: true, user });
      };
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(value) {
        if (window.deferNext && value.startsWith('blob:')) {
          window.deferNext = false;
          window.finishImage = () => src.set.call(this, value);
        } else src.set.call(this, value);
      } });
    });
    const choose = (color, wait) => tab.evaluate(async ({ color, wait }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 420; canvas.height = 240;
      const g = canvas.getContext('2d');
      g.fillStyle = color; g.fillRect(0, 0, 420, 240);
      g.fillStyle = 'black'; g.fillRect(195, 36, 30, 164);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([blob], 'fixture.png', { type: 'image/png' }));
      const input = document.querySelector('[data-av-file]');
      window.deferNext = wait;
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { color, wait });
    try {
      await tab.goto(url.origin + '/?c=community');
      await tab.locator('[data-more="account"]').waitFor({ state: 'attached' });
      await tap(mobile ? '#moreBtn' : '[data-account-btn]');
      await tap(mobile ? '[data-more="account"]' : '[data-pop="account"]');
      await tap('[data-tab="history"]');
      await clickTab();
      await tap('#accountDialog footer [data-leave]');
      await panel.locator('[data-tab="history"][aria-selected=true]').waitFor();
      await clickTab();
      check(await save.isDisabled(), '没改动也可保存');
      await field.fill('用户 #100');
      await panel.locator('[data-name-error]:visible').waitFor();
      await field.fill('画师');
      const link = panel.locator('#accountAuthorUrlInput');
      await link.fill('invalid');
      check(await save.isDisabled(), '无效主页应禁止保存');
      await link.fill('https://example.com/gallery');
      const selection = await field.evaluate(async input => {
        input.focus();
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.value = '画师小星';
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
        input.setSelectionRange(1, 3);
        window.dispatchEvent(new Event('online'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const stable = document.activeElement === input && input.selectionStart === 1 && input.selectionEnd === 3;
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        return stable;
      });
      check(selection && await panel.locator('[data-preview-name]').innerText() === '画师小星', '输入法选区或预览错误');
      await tap('[data-av-tab="upload"]');
      await choose('red', true);
      check(await save.isDisabled(), '旧图还没解析完成就可保存');
      await tap('[data-av-tab="preset"]');
      await tap('[data-preset="sage"]');
      await tab.evaluate(() => window.finishImage());
      await tap('[data-av-tab="upload"]');
      await panel.locator('[data-av-drop]').waitFor();
      check((await panel.locator('[data-av-drop]').innerText()).includes('GIF 会保存为静态头像'), '未说明 GIF 保存结果');
      await choose('red', true);
      await choose('green', false);
      const canvas = panel.locator('[data-crop-canvas]');
      await canvas.waitFor();
      await tab.evaluate(() => window.finishImage());
      await tab.waitForFunction(() => {
        const ctx = document.querySelector('[data-crop-canvas]').getContext('2d');
        return ctx.getImageData(5, 5, 1, 1).data[1] > 90;
      });
      await tap('[data-zoom-step="0.15"]');
      check((await panel.locator('[data-zoom-label]').innerText()) === '115%', '缩放步长错误');
      await canvas.scrollIntoViewIfNeeded();
      const box = await canvas.boundingBox();
      await tab.mouse.move(box.x + 15, box.y + 15);
      await tab.mouse.down();
      await tab.mouse.move(box.x + 55, box.y + 15, { steps: 5 });
      await tab.mouse.up();
      await tap('[data-crop-reset]');
      check((await panel.locator('[data-zoom-label]').innerText()) === '100%', '复位构图失败');
      check((await panel.locator('[data-preview-avatar] canvas').count()) === 3, '实时预览不完整');
      await tap('#accountDialog [data-save]');
      await panel.locator('[data-av-error]:visible').waitFor();
      check(await field.inputValue() === '画师小星' && await canvas.isVisible(), '保存失败后草稿消失');
      await tap('#accountDialog [data-save]');
      await panel.locator('[data-tab="history"][aria-selected=true]').waitFor();
      const uploads = await tab.evaluate(() => window.uploads);
      check(uploads.length === 2 && uploads.every(x => x.expectedUserId === user.id && x.revision === 1 &&
        x.displayName === '画师小星' && x.authorUrl === 'https://example.com/gallery' && x.dimensions.join() === '256,256'), '提交参数不对');
      check((await panel.locator('#accountModalTitle').innerText()) === '画师小星', '保存后新资料未生效');
      check(!errors.length, errors.join());
      results.push({ mobile, selection, returned: 'history', previews: 3, dimensions: uploads[1].dimensions });
    } finally { await context.close(); }
  }
  return results;
}

// 常驻入口、投稿草稿与账号中心只占需要的历史层。仅在一次性本机预览里运行。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机共创联调预览');
  const results = [];
  for (const mobile of [false, true]) {
    const context = await page.context().browser().newContext({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1366, height: 900 },
      hasTouch: mobile, isMobile: mobile, reducedMotion: mobile ? 'reduce' : 'no-preference',
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(7000);
    const errors = [];
    const user = { id: 'bridge', uid: 102, emailMasked: 'd***@example.com', profileRevision: 2 };
    let signedIn = false;
    const first = s => tab.locator(s).first();
    const tap = s => mobile ? first(s).tap() : first(s).click();
    const check = (ok, reason) => { if (!ok) throw Error(reason); };
    const panel = first('#accountDialog.show');
    const layers = async expected => {
      await tab.waitForFunction(s => (history.state?.layers || []).map(x => x.id).join() === s, expected);
      await tab.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const actual = await tab.evaluate(() => (history.state?.layers || []).map(x => x.id).join());
      check(actual === expected, '历史层 ' + actual + ' 预期 ' + expected);
    };
    const settings = async () => {
      if (await first('#settingsBtn').isVisible()) await tap('#settingsBtn');
      else { await tap('#moreBtn'); await tap('#settingsMenuBtn'); }
      await tap('[data-settings-account]');
      await layers('accountDialog');
      await first('#settings.show').waitFor({ state: 'hidden' });
    };
    tab.on('pageerror', e => errors.push(e.message));
    await tab.route('**/api/account/me', r => signedIn ? r.fulfill({ json: { ok: true, user } })
      : r.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } }));
    await tab.route('**/api/account/code', r => r.fulfill({ json: { ok: true, resendAfter: 60 } }));
    await tab.route('**/api/account/login', r => { signedIn = true; return r.fulfill({ json: { ok: true, user } }); });
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, userId: user.id, cursor: 0, generation: 1, snapshots: [] } }));
    await tab.route('**/api/submit*', r => { errors.push('意外发稿'); return r.abort(); });
    try {
      await tab.goto(url.origin + '/?c=community');
      await first('[data-more="login"]').waitFor({ state: 'attached' });
      await settings();
      await first('#accountEmailInput').waitFor();
      await tab.goBack();
      await panel.waitFor({ state: 'hidden' });
      await layers('');
      await tap('label[title="我的收藏"]');
      await first('.favorites-storage #favoritesViewBackupBtn').waitFor();
      check(!await first('.favorites-head-more').isVisible(), '全部收藏不应显示单夹管理菜单');
      await tap('.favorites-storage #favoritesViewBackupBtn');
      await tap('#favoritesBackupPanel[aria-busy="false"] [data-backup-login]');
      await layers('accountDialog');
      await first('#accountEmailInput').waitFor();
      await tap('#accountDialog [data-dialog-close]');
      await layers('');
      await tab.goto(url.origin + '/?c=community');
      await tap('#communityCodexActions [data-open-submit]');
      await first('#submitMask.show').evaluate(async el => {
        const files = new DataTransfer();
        const blob = await (await fetch('/demo/return.png')).blob();
        files.items.add(new File([blob], 'sample.png', { type: 'image/png' }));
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: files }));
      });
      await first('#submitMask .sub-preview').waitFor();
      await first('#subTitle').fill('正在写的标题');
      await tap('[data-submit-login]');
      await layers('submitMask,accountDialog');
      await tab.goBack();
      await panel.waitFor({ state: 'hidden' });
      await layers('submitMask');
      await tap('[data-submit-login]');
      await first('#accountEmailInput').fill('demo@example.com');
      await tap('#accountDialog [data-send]');
      await first('#accountDialog .otp-cell').fill('123456');
      await panel.waitFor({ state: 'hidden' });
      await layers('submitMask');
      await tap('[data-submit-edit-profile]');
      await first('#accountProfileTitle').waitFor();
      await layers('submitMask,accountDialog');
      await tap('#accountDialog [data-leave]');
      await layers('submitMask');
      check(await first('#subTitle').inputValue() === '正在写的标题' && await first('#submitMask .sub-preview img').isVisible(), '账号操作丢失投稿草稿');
      await tap('#submitMask [data-close-submit]');
      await layers('');
      await settings();
      await first('#accountModalTitle').waitFor();
      await tap('#accountDialog [data-backup]');
      await layers('accountDialog,favoritesBackupPanel');
      await tap('#favoritesBackupPanel[aria-busy="false"] [data-backup-history]');
      await first('#accountDialog [data-tab="history"][aria-selected=true]').waitFor();
      await layers('accountDialog');
      await tab.goBack();
      await layers('');
      check(!errors.length, errors.join());
      results.push({ mobile, guest: true, backup: true, draft: true, history: true });
    } finally { await context.close(); }
  }
  return results;
}

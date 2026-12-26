// 本机 --admin --nsfw-zone 预览，账号、上传和投稿全部拦截。源码与合并版使用同一组操作。
async page => {
  const { hostname, origin } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机共创预览');
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const results = [];
  for (const mode of ['history', 'zone', 'upload', 'batch-2', 'batch-4', 'batch-8']) {
    const ctx = await page.context().browser().newContext({ reducedMotion: 'reduce', viewport: {width:1366, height:900} });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(8000);
    const user = { id: 'owner-demo', uid: 10007, displayName: '演示作者', emailMasked: 'o***@example.test' };
    const errors = [], reads = [], writes = [], uploads = [];
    let enabled = true, release, waiting, active = 0, peak = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { waiting = resolve; });
    const form = tab.locator('#submitMask.show');
    const click = sel => form.locator(sel).first().click();
    const count = Number(mode.split('-')[1]) || 1;
    tab.on('pageerror', error => errors.push(error.message));
    await tab.addInitScript(user => {
      localStorage.setItem('fadian-account-hint', JSON.stringify(user));
      localStorage.setItem('fadian-nsfw-ok', '1');
      const request = window.fetch;
      window.sentZones = [];
      window.fetch = (url, opts) => {
        if (url === '/api/submit') window.sentZones.push(opts.body.get('nsfw'));
        return request(url, opts);
      };
    }, user);
    await tab.route('**/api/account/me**', r => r.fulfill({ json: { ok: true, user } }));
    await tab.route('**/api/sync/**', r => r.fulfill({ json: { ok: true, userId: user.id, cursor: 0, generation: 1 } }));
    await tab.route('**/api/community?view=public', async r => {
      const data = await (await r.fetch({ maxRedirects: 0 })).json();
      data.features.nsfwZone = enabled;
      return r.fulfill({ json: data });
    });
    await tab.route('**/api/account/submissions**', async r => {
      const params = new URL(r.request().url()).searchParams;
      reads.push([params.get('keys'), params.get('cursor')]);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 130));
      active--;
      return r.fulfill({ json: { ok: true, userId: user.id, submissions: [], nextCursor: params.has('cursor') ? null : '2' } });
    });
    await tab.route('**/api/submit-upload', async r => {
      uploads.push(r.request().method());
      waiting();
      if (mode === 'upload') await gate;
      return r.fulfill({ json: { ok: true, missing: [] } });
    });
    await tab.route('**/api/submit', r => {
      const id = 'receipt-' + (writes.length + 1);
      writes.push(id);
      return r.fulfill({ json: { ok: true, id, ownerToken: 'fixture', accountLinked: true } });
    });
    try {
      await tab.goto(origin + '/?c=community');
      await tab.locator('#communityCodexActions [data-open-submit]').click();
      await form.locator('#subDrop').waitFor();
      await tab.evaluate(async count => {
        const bag = new DataTransfer();
        const file = await (await fetch('/demo/return.png')).blob();
        for (let i = 0; i < count; i++) bag.items.add(new File([file], 'test-' + i + '.png', { type: 'image/png' }));
        const input = document.querySelector('#subFile');
        input.files = bag.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, count);
      await form.locator('#subGo:enabled').waitFor();
      await form.locator('#subBylineName').filter({ hasText: user.displayName }).waitFor();
      await form.locator('#subPrompt').fill('new prompt');
      if (mode === 'history') {
        await click('[data-return-open]');
        await form.locator('.return-option').first().waitFor();
        await click('.return-close');
        await tab.goBack();
        await form.waitFor({ state: 'hidden' });
        await tab.goForward();
        await form.waitFor();
        check(await form.locator('#subPrompt').inputValue() === 'new prompt', '前进后丢失新稿');
        await click('[data-return-open]');
        await form.locator('.return-option').first().waitFor();
      } else if (count > 1) {
        await click('[data-mode="batch"]');
        await click('#subConsentWrap');
        await click('#subGo');
        await form.locator('#subSuccess').waitFor();
        await tab.waitForTimeout(550);
        const saved = await tab.evaluate(ids => ids.filter(id => localStorage.getItem('fadian-community-owner-v1:' + id)), writes);
        check(writes.length === count && saved.length === count, '批量投稿凭据缺失');
        check(peak === 1 && JSON.stringify(reads) === '[["1",null],["1","2"]]', '角标重复扫描 ' + JSON.stringify(reads));
      } else {
        await click('[data-zone="nsfw"]');
        await form.locator('[data-zone="nsfw"][aria-checked="true"]').waitFor();
        await click('#subConsentWrap');
        if (mode === 'upload') {
          await click('#subGo');
          check(await Promise.race([started.then(() => true), tab.waitForTimeout(4000).then(() => false)]), '未开始上传');
        }
        enabled = false;
        await tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:owner-changed')));
        await form.getByText('NSFW 区已关闭', { exact: false }).first().waitFor();
        release();
        await form.locator('#subGo:not([aria-busy="true"])').waitFor();
        check(await form.locator('#subGo').isDisabled() && !await form.locator('#subConsent').isChecked(), '分区关闭后仍可发送');
        check(await form.locator('#subPrompt').inputValue() === 'new prompt' && !writes.length, '原稿丢失或被改投');
        await click('[data-zone="sfw"]');
        await click('#subGo');
        check(!writes.length && !await form.locator('#subConsent').isChecked(), '切换到常规区后复用旧授权');
        await click('#subConsentWrap');
        await click('#subGo');
        await form.locator('#subSuccess').waitFor();
        check(await tab.evaluate(() => window.sentZones.join() === '0'), '只能在重新授权后主动改投常规区');
      }
      check(!errors.length, errors.join(' / '));
      results.push({ mode, writes: writes.length, reads, peak, uploads: uploads.length });
    } finally { release(); await ctx.close(); }
  }
  return results;
}

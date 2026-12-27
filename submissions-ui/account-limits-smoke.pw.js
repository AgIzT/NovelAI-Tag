// 联调预览的隔离账号。大库超限不关联，超长备注单独提示，手机上刷新后仍可辨认。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本机预览');
  for (const full of [true, false]) {
    const ctx = await page.context().browser().newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
      reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    try {
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(12000);
      const errors = [], user = { id: 'demo-limit', uid: 200, emailMasked: 'd***@example.test', profileRevision: 1 };
      const key = 'hub_demo:hub-demo-artist';
      let seq = full ? 1 : 0, writes = 0, sentNote = false;
      tab.on('pageerror', error => errors.push(error.message));
      await tab.addInitScript(({ full, key }) => {
        if (sessionStorage.getItem('started')) return;
        sessionStorage.setItem('started', '1');
        const doc = {
          format: 'novelai-tag-favorites-library', version: 2, libraryId: 'demo-limits',
          updatedAt: '2026-01-01T00:00:00.000Z', folders: [], items: [{ key, addedAt: null, note: '' }],
          memberships: [], migratedFrom: 'v1', communityMigrated: true, presetsSeeded: 1,
        };
        doc.items[0].note = 'a'.repeat(full ? 2 * 1024 * 1024 - JSON.stringify(doc).length : 20001);
        localStorage.setItem('fadian-favs-v2', JSON.stringify(doc));
        localStorage.setItem('fadian-onboarding-v1-done', '1');
        localStorage.setItem('fadian-motion', 'off');
      }, { full, key });
      await tab.route('**/*', async route => {
        const req = route.request(), path = new URL(req.url());
        if (path.origin !== url.origin) return route.abort();
        const reply = data => route.fulfill({ json: { ok: true, userId: user.id, ...data } });
        if (path.pathname === '/api/account/me') return reply({ user });
        if (path.pathname === '/api/sync/pull') {
          const row = { key: full ? 'hub_demo:another' : key, note: '', noteRev: 1, seq, clearedSeq: 0 };
          return reply({ generation: 1, cursor: seq, more: false, presetsSeeded: 1,
            items: seq && !req.postDataJSON().since ? [row] : [], folders: [], memberships: [] });
        }
        if (path.pathname === '/api/sync/push') {
          writes++;
          sentNote ||= req.postData().includes('a'.repeat(100));
          const results = req.postDataJSON().ops.map(op => ({ opId: op.opId, status: 'applied', noteRev: 1, seq: ++seq }));
          return reply({ results, seq, generation: 1 });
        }
        return req.method() === 'GET' ? route.continue() : route.abort();
      });
      const panel = tab.locator('#accountDialog.show');
      async function show() {
        await tab.locator('.card').first().waitFor();
        await tab.locator('#moreBtn').tap();
        await tab.locator('[data-more="account"]').tap();
        await panel.waitFor();
      }
      await tab.goto(url.origin + '/?c=hub_demo');
      await show();
      const read = () => tab.evaluate(() => localStorage.getItem('fadian-favs-v2'));
      const before = await read();
      await panel.locator('[data-merge]').click();
      await panel.locator('#accountMergeTitle').waitFor();
      const submit = panel.locator('[data-confirm]');
      if (full) {
        await panel.getByText(/合并后超过本机收藏的 2 MB/).waitFor();
        if (await submit.isEnabled()) throw Error('超限时仍可提交');
        await panel.getByText('用云端覆盖本机', { exact: true }).tap();
        if (!await submit.isEnabled() || !await panel.locator('[data-replace-warn]').isVisible()) throw Error('另一种方式未单独核对');
        await panel.locator('[data-dialog-close]').tap();
        if (before !== await read() || writes) throw Error('取消后有写入');
      } else {
        await panel.getByText(/合并后有 1 条超长备注仅保存在本机/).waitFor();
        await submit.tap();
        const partial = panel.getByText('部分备注仅本机', { exact: true }).first();
        await partial.waitFor();
        await tab.reload();
        await show();
        await partial.waitFor();
        if (!writes || sentNote || JSON.parse(await read()).items[0].note !== 'a'.repeat(20001)) throw Error('超长备注状态不一致');
      }
      if (errors.length) throw Error(errors.join(', '));
    } finally {
      await ctx.close();
    }
  }
  return 'PASS mobile link: blocked oversized merge, cancelled without writes, long note visible after reload';
}

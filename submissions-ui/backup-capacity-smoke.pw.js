// 本机演示站。使用真实文件下载、后台预览读取和空设备恢复，内容全部合成。
async page => {
  const { origin, hostname } = new URL(page.url());
  if (hostname !== '127.0.0.1') throw Error('仅限本机演示库');
  const create = () => page.context().browser().newContext({
    viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce', acceptDownloads: true, serviceWorkers: 'block',
  });
  const a = await create(), b = await create();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const open = async (ctx, full) => {
    await ctx.route('**/*', route => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.origin !== origin || req.method() !== 'GET') return route.abort();
      if (u.pathname === '/api/account/me') return route.fulfill({ status: 401, json: { code: 'SIGNED_OUT' } });
      return route.continue();
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(18000);
    await tab.addInitScript(full => {
      if (location.hostname !== '127.0.0.1') return;
      localStorage.setItem('fadian-onboarding-v1-done', '1');
      localStorage.setItem('fadian-motion', 'off');
      localStorage.setItem('fadian-community-favorites-migrated-v1', '1');
      const when = '2026-01-01T00:00:00.000Z';
      const items = [{ key: 'hub_demo:hub-demo-artist', addedAt: when, note: '' }];
      if (full) for (let i = 1; i < 1024; i++) items.push({ key: 'hub_demo:archive-' + i, addedAt: when, note: '' });
      const doc = { format: 'novelai-tag-favorites-library', version: 2, libraryId: full ? 'source' : 'destination',
        updatedAt: when, presetsSeeded: 1, communityMigrated: true,
        folders: [{ id: 'sample', name: 'Demo', order: 0, coverItemId: '', createdAt: when }],
        memberships: [{ folderId: 'sample', itemKey: items[0].key, addedAt: when }], items };
      if (full) {
        const padding = 2 * 1024 * 1024 - 8192 - JSON.stringify(doc).length;
        for (const item of items) item.note = 'x'.repeat(Math.floor(padding / items.length));
      }
      localStorage.setItem('fadian-favs-v2', JSON.stringify(doc));
    }, full);
    await tab.goto(origin + '/?c=hub_demo');
    await tab.locator('.card').first().waitFor();
    await tab.locator('label:has(#onlyFav)').first().click();
    await tab.locator('#favoritesViewBackupBtn').click();
    await tab.locator('#favoritesBackupPanel[aria-busy="false"] #favoritesExportBtn').waitFor();
    return tab;
  };
  const fingerprint = tab => tab.evaluate(async () => {
    const doc = JSON.parse(localStorage.getItem('fadian-favs-v2'));
    const rows = doc.items.map(item => [item.key, item.note, item.addedAt]).sort();
    const data = JSON.stringify([rows, doc.folders.map(f => [f.id, f.name]), doc.memberships.map(m => [m.folderId, m.itemKey])]);
    return { id: doc.libraryId, count: rows.length, digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data)))).join('-') };
  });
  try {
    const source = await open(a, true);
    const original = await fingerprint(source);
    check(original.count === 1024, '样本未进入本机库');
    const event = source.waitForEvent('download');
    await source.locator('#favoritesExportBtn').click();
    const download = await event;
    const destination = await open(b, false);
    const selector = destination.locator('#favoritesImportFile');
    await selector.evaluate(input => input.addEventListener('change', e => { window.fileBytes = e.target.files[0].size; }, { once: true, capture: true }));
    await selector.setInputFiles(await download.path());
    await destination.locator('#favoritesImportPreview').waitFor();
    const updated = await destination.evaluate(() => window.fileBytes);
    check(updated > 2097152 && updated <= 3145728, '样本没有跨过旧文件边界：' + updated);
    check((await fingerprint(destination)).count === 1, '预览提前覆盖');
    await destination.locator('label:has(input[name=favoritesRestoreMode][value=replace])').click();
    await destination.locator('#favoritesRestoreBtn').click();
    await destination.locator('#favoritesReplaceConfirmBtn').click();
    await destination.locator('#favoritesBackupStatus').filter({ hasText: '覆盖完成' }).waitFor();
    const recovered = await fingerprint(destination);
    check(recovered.id === 'destination' && recovered.digest === original.digest, '接收设备身份、备注或归属变化');
    return { status: 'PASS', bytes: updated, items: recovered.count };
  } finally { await a.close(); await b.close(); }
}

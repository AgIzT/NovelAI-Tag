// 只在本机 --feedback 预览执行。大列表和失败路径完全拦截，最后只在内存库交换两篇演示稿的星标并恢复。
async page => {
  const { origin, hostname, pathname } = new URL(page.url());
  if (hostname !== '127.0.0.1' || pathname !== '/admin') throw Error('请先打开本机后台预览');
  const check = (pass, label) => { if (!pass) throw Error(label); };
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 850 } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(6000);
  const errors = [], writes = [];
  tab.on('pageerror', error => errors.push(error.message));
  const el = selector => tab.locator(selector);
  const grid = el('.gallery-grid[aria-busy="false"]');
  const star = id => grid.locator('[data-pick-star="' + id + '"]');
  const nav = key => el('[data-nav="' + key + '"]').click();
  const button = name => tab.getByRole('button', { name, exact: true });
  const press = key => tab.keyboard.press(key);
  const active = async id => (await star(id).getAttribute('aria-pressed')) === 'true';
  const idle = async () => {
    await el('#saveBox .spin').waitFor({ state:'hidden' });
    check(!await el('#saveBox .failed').count(), '保存失败');
  };
  const start = async () => {
    await tab.goto(origin + '/admin#plaza');
    await el('#loginToken,#shell').first().waitFor();
    if (await el('#loginToken').count()) {
      await el('#loginToken').fill('community-demo');
      await button('进入后台').click();
    }
    await grid.waitFor();
  };
  const sample = index => ({
    id:'pick-' + index, status:'approved', title:'测试图 ' + index, category:['画风'],
    featured:index === 1, nominate:index === 3, createdAt:Date.now() - index,
    images:[1,2].map(n => ({ file:'/assets/favicon.svg?n=' + n, width:120, height:160, rawTag:'第' + n + '张',
      params:{ source:'NovelAI', via:'stealth', verified:n <= 2 - index % 3 } })),
    perImagePrompts:true,
  });
  const items = Array.from({ length: 116 }, (_, i) => sample(i));
  let fail = '', release, failLate;
  const delay = new Promise(resolve => { release = resolve; });
  const editing = new Promise(resolve => { failLate = resolve; });
  const mock = async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === 'GET') {
      if (!url.pathname.endsWith('/v2/submissions')) return route.continue();
      const q = url.searchParams, offset = Number(q.get('offset')), limit = Number(q.get('limit'));
      const all = items.filter(s => s.title.includes(q.get('q') || '') &&
        (q.get('original') !== '1' || s.images.every(im => im.params.verified)));
      const featured = all.filter(s => s.featured).length;
      const flag = q.get('flag');
      const rows = all.filter(s => !flag || (flag === 'unfeatured' ? !s.featured : s[flag]));
      if (q.get('sort') === 'oldest') rows.reverse();
      const nextOffset = offset + limit < rows.length ? offset + limit : null;
      const json = { ok:true, total:rows.length, items:rows.slice(offset, offset + limit), nextOffset,
        groups:{ all:all.length, featured, unfeatured:all.length - featured, nominate:all.filter(s => s.nominate).length } };
      return route.fulfill({ json });
    }
    if (!url.pathname.endsWith('/v2/submissions/batch')) return route.abort();
    const body = req.postDataJSON();
    writes.push(body);
    if (fail === 'editing') { await editing; fail = ''; return route.abort(); }
    if (fail === 'network') { fail = ''; return route.abort(); }
    if (fail === 'hold') await delay;
    const failed = [], succeeded = [];
    for (const id of body.ids) {
      const item = items.find(s => s.id === id);
      if (fail === 'one' && id === 'pick-36') failed.push({ id, error:'演示写入失败' });
      else { item.featured = body.edits.featured; succeeded.push({ id, item }); }
    }
    fail = '';
    return route.fulfill({ json:{ ok:true, succeeded, failed } });
  };
  try {
    await tab.route('**/api/**', mock);
    await start();
    check(await grid.locator('.artwork').count() === 36 && await active('pick-1'), '公开作品或首屏星标');
    const onlyOriginal = button('仅看原图');
    const badge = id => grid.locator('[data-open="' + id + '"] .pick-original');
    check(await onlyOriginal.getAttribute('aria-pressed') === 'false' && await badge('pick-0').innerText() === '原图' &&
      await badge('pick-1').innerText() === '原图 1/2' && !await badge('pick-2').count(), '原图、混合套图和待复检标记');
    const first = await star('pick-0').elementHandle();
    await first.click();
    check(await active('pick-0') && await first.evaluate(node => node.isConnected), '点星重建卡片');
    await star('pick-1').click();
    await el('[data-preview="pick-0"]').click();
    const dialog = el('dialog.pick-preview[open]');
    const preview = async id => dialog.locator('[data-pick-star="' + id + '"]').waitFor();
    await press('ArrowRight');
    await dialog.getByText('第2张', { exact:true }).waitFor();
    await press('j'); await preview('pick-1');
    check(await dialog.locator('.pick-original').innerText() === '原图 1/2', '大图未显示整篇的原图张数');
    await press('ArrowRight');
    await dialog.getByRole('button', { name:'上传图', exact:true }).waitFor();
    await press('k'); await preview('pick-0');
    await dialog.getByRole('button', { name:'原图', exact:true }).waitFor();
    await press('f'); await press('f'); await press('Escape');
    await el('[data-preview="pick-35"]').click();
    await press('j'); await preview('pick-36');
    await press('k'); await preview('pick-35');
    await press('j'); await preview('pick-36');
    await press('f'); await press('Escape');
    check(await active('pick-36'), '跨页预览点星');
    await onlyOriginal.click();
    await star('pick-0').waitFor();
    check(await active('pick-0') && await active('pick-36') && !await star('pick-1').count() &&
      await el('[data-gallery="all"] b').innerText() === '39', '仅看原图未回首页、计数错误或丢失草稿');
    await el('[data-gallery-next]').click();
    await star('pick-114').waitFor();
    check(await grid.locator('.artwork').count() === 3, '原图筛选跨页丢失');
    await el('[data-gallery="featured"]').click();
    await button('查看全部作品').click();
    await star('pick-1').waitFor();
    check(await onlyOriginal.getAttribute('aria-pressed') === 'false', '查看全部作品没有清除原图条件');
    await el('[data-gallery="featured"]').click();
    await star('pick-1').waitFor();
    check(!await active('pick-1'), '换分组丢失移出意向');
    await el('[data-gallery="all"]').click();
    const query = tab.getByLabel('搜索公开作品');
    await query.fill('测试图 115');
    await query.press('Enter');
    await star('pick-115').click();
    await query.fill('');
    await query.press('Enter');
    await star('pick-0').waitFor();
    await nav('feedback'); await nav('plaza');
    await grid.waitFor();
    await el('[data-picks-review]').click();
    check(await el('.change').count() === 4 && await el('.change .pick-original').count() === 4, '跨分组或跨页丢草稿或原图标记');
    await el('[data-undo="pick-115"]').click();
    await el('.change-image').first().click();
    await preview('pick-0');
    await press('Escape');
    await el('.pick-review[open]').waitFor();
    await button('继续挑选').click();
    await el('[data-picks-clear]').click();
    check(await button('取消').evaluate(node => document.activeElement === node), '重置没有优先聚焦取消');
    await button('取消').click();
    check(!writes.length && await active('pick-0') && !await active('pick-1'), '复核或取消时提前保存');
    fail = 'one';
    await el('[data-picks-review]').click();
    await el('[data-confirm-picks]').click();
    await idle();
    await grid.waitFor();
    check(writes.length === 2 && writes[0].ids.join() === 'pick-0,pick-36' && writes[0].edits.featured &&
      writes[1].ids.join() === 'pick-1' && !writes[1].edits.featured, '按增减分组保存');
    await el('[data-picks-review]').click();
    await el('.change .pick-error').getByText('演示写入失败').waitFor();
    check(await el('.change').count() === 1, '部分失败把成功项放回了');
    fail = 'network';
    await el('[data-confirm-picks]').click();
    await button('1 项未保存').click();
    fail = 'hold';
    await button('重试').click();
    await el('#saveBox .spin').waitFor();
    await el('[data-gallery-next]').click();
    await star('pick-36').waitFor();
    check(await active('pick-36'), '保存中的星标被旧请求覆盖');
    release();
    await idle();
    await grid.waitFor();
    check(writes.length === 4 && writes[2].ids.join() === 'pick-36' &&
      JSON.stringify(writes[2]) === JSON.stringify(writes[3]), '重试不应重发成功项');
    await nav('review');
    await el('[data-rtab="approved"]').click();
    await el('[data-act="more"]').click();
    await el('[data-open="pick-115"]').waitFor();
    await press('Control+a');
    await el('[data-batch="feature"]').click();
    await el('[data-picks-save]').click();
    await idle();
    check(writes.length === 6 && writes[4].ids.length === 100 && writes[5].ids.length === 14 &&
      items.every(s => s.featured), '批量添加超过 100 篇时遗漏或重复');
    check(writes.every(w => w.action === 'update' && w.status === 'approved' && Object.keys(w.edits).join() === 'featured'),
      '精选改动不应改其他字段');
    // 在精选保存途中进同一篇详情，晚到的失败只回滚星标，不覆盖标题输入。
    await nav('plaza');
    await el('[data-gallery="all"]').click();
    await star('pick-0').click();
    fail = 'editing';
    await el('[data-picks-save]').click();
    await el('.art-title[data-open="pick-0"]').click();
    const title = el('[data-draft="title"]');
    await title.fill('还在编辑标题');
    check(!await el('[data-draft="featured"]').isChecked(), '详情没有显示正在保存的状态');
    failLate();
    await el('#saveBox .failed').waitFor();
    check(await el('[data-draft="featured"]').isChecked() && await title.inputValue() === '还在编辑标题', '回滚时弄错了详情草稿');
    await press('Escape');
    await button('1 项未保存').click();
    await button('放弃').click();
    await tab.unroute('**/api/**', mock);

    // 真正写入本机演示库。只允许这两篇固定 ID 的精选编辑，校验公开接口后复原。
    const a = 'c0de0000-0000-4000-8000-000000000001', b = 'c0de0000-0000-4000-8000-000000000003';
    const allowed = [a, b];
    const publicState = async () => {
      const { entries } = await (await context.request.get(origin + '/api/community')).json();
      return allowed.map(id => entries.find(e => e.id === id)?.featured === true);
    };
    const real = [];
    await tab.route('**/api/**', route => {
      const req = route.request();
      if (req.method() === 'GET') return route.continue();
      const body = req.postDataJSON();
      if (req.url() !== origin + '/api/admin/v2/submissions/batch' || body.action !== 'update' ||
          body.status !== 'approved' || body.ids.length !== 1 || !allowed.includes(body.ids[0]) ||
          Object.keys(body.edits).join() !== 'featured') return route.abort();
      real.push(body.ids[0]);
      return route.continue();
    });
    check((await publicState()).join() === 'true,false', '请用全新的 --feedback 演示库');
    // 地址已经是 #plaza，只改 hash 不会重新请求，刷新以清掉合成列表和跨页状态。
    await tab.reload();
    await grid.waitFor();
    for (const expected of ['false,true', 'true,false']) {
      await star(a).click(); await star(b).click();
      await el('[data-picks-save]').click();
      await idle();
      await grid.waitFor();
      check((await publicState()).join() === expected, '公开接口的精选状态不符');
      await tab.reload();
      await grid.waitFor();
      check([await active(a), await active(b)].join() === expected, '刷新后星标不符');
    }
    check(real.join() === [b,a,a,b].join(), '本机精选写入次数');
    check(!errors.length, errors.join('\n'));
    return 'admin gallery: PASS (cross-page preview, staged picks, partial failure, retry, 100 + 14, public readback and restore)';
  } finally {
    release();
    failLate();
    await context.close();
  }
}

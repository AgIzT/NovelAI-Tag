// 仅在 tools/community_hub_preview.mjs --admin 创建的临时库内投演示稿。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅限本地共创联调预览');
  const context = await page.context().browser().newContext({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce' });
  const tab = await context.newPage();
  tab.setDefaultTimeout(7000);
  const errors = [], batches = [];
  tab.on('pageerror', e => errors.push(e.message));
  tab.on('request', req => {
    if (req.url().endsWith('/api/community-work-stats')) batches.push(...req.postDataJSON());
  });
  const check = (ok, note) => { if (!ok) throw Error(note); };
  const shot = name => tab.screenshot({ path: 'output/playwright/work-stats/' + name + '.png' });
  try {
    await tab.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { window.copied = (window.copied || 0) + 1; } } });
    });
    await tab.goto(url.origin + '/?c=community');
    const id = await tab.evaluate(async () => {
      const form = new FormData();
      form.set('title', '雨后的街道'); form.set('prompt', 'rain, cityscape'); form.set('consent', '1');
      const img = await (await fetch('/demo/return.png')).blob();
      form.append('images', img, 'one.png');
      form.append('images', img, 'two.png');
      const post = await (await fetch('/api/submit', { method: 'POST', body: form })).json();
      if (!post.ok) throw Error(post.error);
      const list = await (await fetch('/api/admin/community?status=pending', { headers: { Authorization: 'Bearer community-demo' } })).json();
      const expectedReviewVersion = list.items.find(item => item.id === post.id)?.reviewVersion;
      if (!expectedReviewVersion) throw Error('没有读到演示投稿的审阅版本');
      const approved = await fetch('/api/admin/community/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer community-demo' },
        body: JSON.stringify({ id: post.id, expectedReviewVersion }),
      });
      if (!approved.ok) throw Error('演示稿公开失败 ' + await approved.text());
      localStorage.setItem('fadian-community-owner-v1:' + post.id, JSON.stringify({
        id: post.id, ownerToken: post.ownerToken, title: '雨后的街道', createdAt: Date.now(),
      }));
      return post.id;
    });
    await tab.goto(url.origin + '/?c=community&entry=' + id);
    await tab.locator('#lightboxThumbs button').nth(1).click();
    await tab.locator('#copyPositive').click();
    await tab.waitForFunction(() => window.copied === 1);
    await tab.locator('#lightboxMore').click();
    await tab.locator('#shareLightbox').click();
    await tab.waitForFunction(() => window.copied === 2);
    await tab.waitForResponse(r => r.url().endsWith('/api/community-work-stats') && r.status() === 204, { timeout: 14000 });
    check(batches.length === 2 && batches.every(e => e.id === id) && batches.map(e => e.kind).join() === 'view,copy',
      '套图或分享计数异常 ' + JSON.stringify(batches));
    await tab.keyboard.press('Escape');
    await tab.locator('#lightbox').waitFor({ state: 'hidden' });
    // 内存预览无边缘缓存，重新读取公开列表应立刻拿到相同的两个累计值。
    await tab.goto(url.origin + '/?c=community');
    const publicCard = tab.locator('.hub-card').filter({ has: tab.locator('[data-like-entry="' + id + '"]') });
    await publicCard.getByRole('img', { name: '查看 1 次', exact: true }).waitFor();
    await publicCard.getByRole('img', { name: '提示词复制 1 次', exact: true }).waitFor();
    check(await publicCard.locator('.hub-work-stats svg').count() === 2, '卡片统计图标缺失');
    await tab.locator('#communityHubNav [data-my-submissions-open]').click();
    const card = tab.locator('[data-ms-drawer="' + id + '"]');
    const stats = card.locator('.msb-stats');
    await stats.waitFor();
    check((await stats.locator('b').allTextContents()).join() === '1,1', '列表计数错误');
    await shot('list');
    await card.click();
    const detail = tab.locator('.msb-work-activity');
    await detail.waitFor();
    check((await detail.locator('b').allTextContents()).join() === '1,1', '抽屉计数错误');
    await shot('desktop');
    await tab.setViewportSize({ width: 360, height: 800 });
    await detail.scrollIntoViewIfNeeded();
    check(await detail.evaluate(el => el.scrollWidth <= el.clientWidth), '手机统计超宽');
    await shot('mobile');
    await tab.locator('[data-ms-drawer-close]').click();
    await tab.route('**/api/community-owner', async route => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, workStats: { views: 1234567, copies: 98765 } } });
    });
    await tab.locator('#mySubmissionsPanel [data-owner-action="refresh"]').click();
    await stats.getByText('123.5万').waitFor();
    check(await stats.evaluate(el => el.scrollWidth <= el.clientWidth), '手机列表大数字溢出');
    await card.click();
    await detail.getByText('1,234,567').waitFor();
    check(await detail.evaluate(el => el.scrollWidth <= el.clientWidth), '手机大数字溢出');
    check(!errors.length, errors.join(', '));
    return 'PASS 绘集卡片和作者面板均为查看 1、复制 1，套图内翻页与复制链接未计入';
  } finally { await context.close(); }
}

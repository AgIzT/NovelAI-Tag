// 触屏必须实际点到缩略图中心。覆盖窄屏、平板、批量操作与 25 张上限。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('仅供本机共创预览');
  const results = [];
  for (const [width,height] of [[320,667],[375,812],[430,932],[820,1024]]) {
    const ctx = await page.context().browser().newContext({
      viewport:{width,height}, hasTouch:true, isMobile:true, reducedMotion:'reduce', colorScheme:width === 375 ? 'dark' : 'light',
    });
    const tab = await ctx.newPage(), errors = [];
    tab.on('pageerror', e => errors.push(e.message));
    await tab.route('**/api/submit*', route => { errors.push('意外上传'); return route.abort(); });
    tab.setDefaultTimeout(6000);
    const form = tab.locator('#submitMask.show');
    const check = (ok,msg) => { if (!ok) throw Error(width + ' ' + msg); };
    const tap = sel => form.locator(sel).tap();
    const count = () => form.locator('.sub-preview').count();
    const add = async (n, offset) => {
      await tab.evaluate(async ({n,offset}) => {
        const c = document.createElement('canvas');
        c.width = 60; c.height = 80;
        const paint = c.getContext('2d'), files = new DataTransfer();
        for (let i = offset; i < offset+n; i++) {
          paint.fillStyle = 'hsl(' + (i*47+165) + ' 48% 60%)';
          paint.fillRect(0,0,60,80);
          paint.fillStyle = '#fff'; paint.fillText(i+1,24,36);
          const blob = await new Promise(resolve => c.toBlob(resolve));
          files.items.add(new File([blob], '演示 ' + (i + 1) + '.png', {type:'image/png'}));
        }
        const input = document.querySelector('#subFile');
        input.files = files.files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
      }, {n,offset});
      await form.locator('#subGo:not(:disabled)').waitFor();
    };
    try {
      await tab.goto(url.origin + '/?c=community');
      check(await tab.evaluate(() => matchMedia('(pointer:coarse)').matches), '没有启用触屏模拟');
      await tab.locator('#communityCodexActions [data-open-submit]').first().evaluate(el => el.click());
      await form.locator('#subDrop').waitFor();
      await add(2,0);
      await form.locator('#subPrompt').fill('landscape');
      await tap('[data-pick="1"]');
      check(await count() === 2 && await form.locator('[data-pick="1"]').getAttribute('aria-pressed') === 'true', '点中心误删图片或未选中');
      await tap('#subSetCover');
      check(await form.locator('#subPrompt').inputValue() === '', '新封面串用了旧提示词');
      await tap('[data-pick="1"]');
      check(await form.locator('#subPrompt').inputValue() === 'landscape', '交换后旧图提示词丢失');
      await tap('.compose-remove-current');
      await form.locator('[data-remove-cancel]:focus').waitFor();
      await tap('[data-remove-cancel]');
      check(await count() === 2 && await form.locator('#subPrompt').inputValue() === 'landscape', '取消移除未保留编辑');
      await tap('.compose-remove-current');
      await tap('[data-remove-confirm]');
      check(await count() === 1, '确认移除未生效');
      await tap('.compose-remove-current');
      check(await form.getByText('移除最后一张图会清空这份草稿。').isVisible(), '没有提示清空影响');
      await tab.keyboard.press('Escape');
      check(await count() === 1, 'Esc 应只取消移除');
      await add(25,2);
      check(await count() === 25 && await form.locator('#subDrop').isDisabled() &&
        (await form.locator('#subErr').innerText()).includes('最多 25 张'), '选图没有正确限制为 25 张');
      const sizes = await form.evaluate(el => {
        const panel = el.querySelector('#submitForm');
        const drop = el.querySelector('#subDrop');
        const tray = el.querySelector('#subPreviews');
        const x = drop.getBoundingClientRect().left;
        tray.scrollLeft = tray.scrollWidth;
        return { panelOverflow:panel.scrollWidth - panel.clientWidth, moved:drop.getBoundingClientRect().left - x,
          scroll:tray.scrollLeft, dropOverflow:drop.scrollWidth - drop.clientWidth };
      });
      check(sizes.panelOverflow < 2 && sizes.dropOverflow < 2 && (width > 600 || (sizes.scroll > 0 && Math.abs(sizes.moved) < 1)),
        '窄屏加图入口跟着缩略图滚动或面板溢出 ' + JSON.stringify(sizes));
      await tap('[data-pick="24"]');
      check(await count() === 25 && await form.locator('[data-pick="24"]').getAttribute('aria-pressed') === 'true', '末图选择异常');
      await tap('[data-mode="batch"]');
      await tap('[data-batch-index="1"] .sub-remove');
      await tap('[data-remove-confirm]');
      check(await count() === 24 && await form.locator('#subDrop').isEnabled(), '移除后没有释放张数名额');
      check(!errors.length,errors.join(' / '));
      results.push({width,sizes,errors});
    } finally { await ctx.close(); }
  }
  return results;
}

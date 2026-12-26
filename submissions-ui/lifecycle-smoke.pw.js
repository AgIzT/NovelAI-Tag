// 仅用于 node tools/community_hub_preview.mjs --admin --port 0 的一次性内存库。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw Error('仅在本机预览中试投');
  const context = await page.context().browser().newContext({ reducedMotion: 'reduce', viewport: {width:1366,height:900} });
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  const errors = [], writes = [];
  tab.on('pageerror', e => errors.push(e.message));
  await tab.route('**/*', route => {
    const request = route.request();
    const target = new URL(request.url());
    if (target.origin !== url.origin) return route.abort();
    if (target.pathname === '/api/community-owner') {
      const { action } = request.postDataJSON();
      if (!['status','draft'].includes(action)) writes.push(action);
    }
    return route.continue();
  });
  const check = (val, label) => { if (!val) throw Error(label); };
  const panel = tab.locator('#mySubmissionsPanel.show');
  const button = name => panel.locator('.msb-drawer [data-owner-action="' + name + '"]');
  try {
    const fixture = await tab.request.get(url.origin + '/demo/return.png');
    check(fixture.ok() && fixture.headers()['content-type'].startsWith('image/png'), '请使用本机共创联调预览');
    await tab.goto(url.origin + '/?c=community');
    await tab.locator('#communityCodexActions [data-open-submit]').click();
    await tab.locator('#submitMask.show').waitFor();
    await tab.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 240;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#a6c4ce'; ctx.fillRect(0, 0, 320, 240);
      ctx.fillStyle = '#455357'; ctx.fillText('local ' + Date.now(), 24, 120);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([blob], 'sample.png', {type:'image/png'}));
      const input = document.querySelector('#subFile');
      input.files = files.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    });
    await tab.locator('#subPrompt').fill('blue sky, clouds, landscape');
    await tab.locator('#subTitle').fill('本机联调 · 晴空');
    await tab.locator('[aria-controls="subCommentBody"]').click();
    await tab.locator('#subComment').fill('只在本地演示库中流转。');
    await tab.locator('#subConsentWrap').click();
    await tab.locator('#subGo').click();
    const model = tab.locator('#subModel');
    await tab.locator('#subModel[aria-invalid=true]:focus').waitFor();
    check((await tab.locator('#subErr').innerText()).includes('不指定'), '未提示作者确认模型');
    await model.click();
    check(!await tab.locator('.compose-choice-menu [aria-selected=true]').count(), '不应默认选中不指定');
    await tab.keyboard.press('Escape');
    check(await model.getAttribute('aria-invalid') === 'true', '关闭菜单不算确认');
    await model.click();
    await tab.locator('.compose-choice-empty').click();
    check(await model.innerText() === '不指定' && !await model.getAttribute('aria-invalid') &&
      !await tab.locator('#subErr').innerText(), '主动选择不指定后没有更新按钮或清除提示');
    await tab.locator('#subGo').click();
    await tab.locator('#subSuccess [data-my-submissions-open]').click();
    const card = panel.locator('button.msb-card');
    await card.waitFor();
    const layers = await tab.evaluate(() => history.state.layers.map(x => x.id));
    check(layers.join() === 'mySubmissionsPanel', '投稿成功后应替换历史层');
    await card.click();
    await button('edit').click();
    // 真实稿件带有逐图数据，编辑器在列表上方复用投稿窗口。
    const editor = tab.locator('#submitMask.show .is-editing');
    const title = editor.locator('#subTitle');
    const prompt = editor.locator('#subPrompt');
    const save = editor.locator('#subGo');
    await title.waitFor();
    check(await title.inputValue() === '本机联调 · 晴空', '未取到已提交的原稿');
    check(await save.isDisabled(), '没有改动时不应允许保存');
    await title.fill('本机联调 · 云影');
    await editor.locator('#subTags').fill('云，海边,云');
    await editor.locator('#subTags').press('Enter');
    await prompt.fill('soft blue sky, clouds, landscape');
    await save.click();
    await editor.waitFor({ state: 'hidden' });
    await panel.locator('.msb-card-title').filter({ hasText: '本机联调 · 云影' }).waitFor();
    await button('edit').click();
    await title.waitFor();
    check(await title.inputValue() === '本机联调 · 云影', '修改后的标题没有保存');
    const tags = await editor.locator('[data-topic-tag][aria-pressed=true]').evaluateAll(nodes => nodes.map(el => el.dataset.topicTag));
    check(tags.join(', ') === '云, 海边', '去重后的标签没有保存');
    check(await prompt.inputValue() === 'soft blue sky, clouds, landscape', '修改后的提示词没有保存');
    await editor.locator('[data-close-submit]').click();
    await editor.waitFor({ state: 'hidden' });
    await button('withdraw').click();
    check(await button('cancel').evaluate(el => el === document.activeElement), '危险操作先回焦取消');
    await button('cancel').click();
    check(writes.join() === 'edit', '取消还发出了写操作');
    await button('withdraw').click();
    await button('confirm-withdraw').click();
    await button('restore').waitFor();
    await panel.locator('[data-ms-drawer-close]').click();
    await card.locator('.msb-card-title').click();
    await button('restore').click();
    await button('edit').waitFor();
    await button('withdraw').click();
    await button('confirm-withdraw').click();
    await button('dismiss').click();
    await button('confirm-dismiss').click();
    await panel.locator('.my-submissions-empty').waitFor();
    check(writes.join() === 'edit,withdraw,restore,withdraw,dismiss', '写操作顺序异常 ' + writes);
    check(await tab.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('fadian-community-owner-v1:'))), '本机凭据未清理');
    await tab.goBack();
    await panel.waitFor({state:'hidden'});
    check(!errors.length, errors.join(','));
    return { layers, writes, errors, emptyAfterDismiss:true };
  } catch (error) {
    throw Error(error.message + ' | ' + errors.join(' / ') + ' | ' + (await tab.locator('.community-action-mask.show').first().innerText({timeout:1500}).catch(() => '')).slice(-350));
  } finally { await context.close(); }
}

// 在本机共创预览内验证草稿来源、套图、逐张编辑和输入法。拦截所有投稿写入。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请使用本机共创预览');
  const ctx = await page.context().browser().newContext({ reducedMotion:'reduce', viewport:{width:1366,height:900} });
  const tab = await ctx.newPage(), errors = [];
  const form = tab.locator('#submitMask.show');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const first = form.locator('[data-batch-index="0"]');
  const start = detail => tab.evaluate(detail => document.dispatchEvent(new CustomEvent('community:compose', {detail})), detail);
  const close = async () => { await tab.keyboard.press('Escape'); await form.waitFor({state:'hidden'}); };
  const add = (event, names) => tab.evaluate(async ({event,names}) => {
    const data = new DataTransfer();
    for (const name of names) {
      const canvas = document.createElement('canvas');
      canvas.width = 60; canvas.height = 80;
      const blob = name === 'original' ? await (await fetch('/demo/return.png')).blob() : await new Promise(r => canvas.toBlob(r));
      data.items.add(new File([blob], name + '.png', {type:'image/png'}));
    }
    const target = document.querySelector('#submitMask.show') || document.body;
    if (event === 'paste') target.dispatchEvent(new ClipboardEvent('paste', {bubbles:true,clipboardData:data}));
    else target.dispatchEvent(new DragEvent('drop', {bubbles:true,dataTransfer:data}));
  }, {event,names});
  tab.setDefaultTimeout(8000);
  tab.on('pageerror', e => errors.push(e.message));
  await tab.route('**/api/community?view=public', async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), topic: { title:'山林征集', tag:'远山' } } });
  });
  await tab.route('**/api/submit*', route => { errors.push('意外提交'); return route.abort(); });
  try {
    await tab.goto(url.origin + '/?c=community');
    await tab.locator('#communityCodexActions [data-open-submit]').waitFor();
    await start({topic:'远山',prompt:'landscape',negative:'text',characterPrompts:[{label:'char1',prompt:'cloud',negative:''}]});
    await form.locator('#subDrop').waitFor();
    await add('drop', ['original','sky']);
    await form.locator('[data-pick="1"]').waitFor();
    for (const width of [320, 600, 601, 720, 820, 1366]) {
      await tab.setViewportSize({width,height:900});
      check(await form.locator('[data-pick="1"]').evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
      }), width + ' 像素下鼠标点中心会误移除');
    }
    const original = await form.locator('#subPrompt').inputValue();
    check(original && original !== 'landscape' && await form.locator('.compose-char').count() === 2, '没有读出原图参数和两个角色');
    await form.locator('[data-use="source"]').click();
    check(await form.locator('#subPrompt').inputValue() === 'landscape' && await form.locator('.compose-char').count() === 1, '切换来源词失败');
    await form.locator('[data-char-neg-toggle]').click();
    await form.locator('[data-char-field="negative"]').fill('snow');
    check(await form.locator('[data-char-neg-toggle]').innerText() === '负面 · 已填', '角色负面状态不符');
    await form.locator('[data-use="image"]').click();
    check(await form.locator('#subPrompt').inputValue() === original, '原图词被修改');
    await form.locator('[data-pick="1"]').click();
    await form.locator('#subModel').press('ArrowDown');
    await tab.keyboard.press('ArrowDown');
    check(await form.locator('[role="option"][data-value="NAI v5"]').evaluate(el => el === document.activeElement), '键盘未选中第一款模型');
    await tab.keyboard.press('Escape');
    check(await form.locator('#subModel').evaluate(el => el === document.activeElement && el.getAttribute('aria-expanded') === 'false'), '关闭菜单时焦点没有回到模型入口');
    await form.locator('#subModel').click();
    await form.locator('[role="option"][data-value="Krea2"]').click();
    await form.locator('#subTitle').fill('套图标题');
    await form.locator('#subMore').click();
    await form.locator('[aria-controls="subCommentBody"]').click();
    await form.locator('#subComment').fill('保留作品说明');
    await form.locator('[aria-controls="subCommentBody"]').click();
    check(await form.locator('#subCommentBody').evaluate(el => el.inert) &&
      await form.locator('#subComment').inputValue() === '保留作品说明', '说明收起时丢失了输入');
    await form.locator('#subSetCover').click();
    check(await form.locator('[data-pick="0"]').getAttribute('aria-pressed') === 'true' &&
      await form.locator('#subModel').getAttribute('value') === 'Krea2', '设封面后模型或选图错位');
    check(await form.locator('#subPresetTags > .sub-topic-add:first-child').isVisible() &&
      await form.locator('#subPresetTags > .sub-topic-campaign:nth-child(2)[data-topic-tag="远山"][aria-pressed="true"]').isVisible(),
      '自定义话题和征集入口位置或预选状态不符');
    await form.locator('[data-preset-tag]').first().click();
    const selected = () => form.locator('[data-topic-tag][aria-pressed="true"]').evaluateAll(nodes => nodes.map(n => n.dataset.topicTag));
    check((await selected()).includes('远山'), '常用标签覆盖来源话题');
    await form.locator('.sub-topic-add').click();
    await form.locator('#subTags').fill('#云层，月光, 远山');
    await form.locator('#subTags').press('Enter');
    check((await selected()).length === 4 && await form.locator('.sub-topic-add > span').isVisible(), '自定义话题添加或去重失败');
    const topic = form.locator('#subTags');
    await topic.fill('星空');
    await topic.press('Escape');
    check(await form.isVisible() && (await selected()).length === 4 && !await topic.inputValue(), '取消话题输入时关闭了投稿框或添加了话题');
    await topic.fill('夜景');
    await form.locator('[data-preset-tag]').nth(1).click();
    check((await selected()).includes('夜景') && (await selected()).length === 6, '移开焦点时需添加自定义话题并选中点下的常用话题');
    await form.locator('[data-topic-tag="云层"]').click();
    check(!(await selected()).includes('云层'), '自定义话题移除失败');
    await form.locator('[data-mode="batch"]').click();
    check(await first.locator('[data-batch-field="title"]').inputValue() === 'sky', '套图标题不该覆盖单图标题');
    await first.locator('.compose-disclosure').click();
    const negative = first.locator('[data-batch-field="negative"]');
    await negative.fill('rain noise');
    await negative.evaluate(el => { el.focus(); el.setSelectionRange(2,5); window.activeField = el; });
    await add('paste',['third']);
    await form.locator('[data-batch-index="2"]').waitFor();
    check(await negative.evaluate(el => el === window.activeField && el === document.activeElement &&
      el.selectionStart === 2 && el.selectionEnd === 5 && !el.closest('.compose-reveal').inert), '添加图片重建了已有输入框、选区或折叠状态');
    check(await form.locator('#subBatchLimit').isVisible(), '游客三篇缺少限额提示');
    await negative.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      el.value = '还在输入';
      el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true}));
    });
    await add('paste',['fourth']);
    await form.locator('[data-batch-index="3"]').waitFor();
    check(await negative.inputValue() === '还在输入', '输入法组合文字被覆盖');
    await negative.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
    await form.locator('[data-mode="set"]').click();
    check(await form.locator('#subTitle').inputValue() === '套图标题' && await form.locator('#subNegative').inputValue() === '还在输入',
      '切回套图丢失标题或逐图修改');
    await form.locator('[data-mode="batch"]').click();
    for (const index of [3,2,1]) await form.locator('[data-batch-index="' + index + '"] [data-remove]').click();
    check(await form.locator('#subTitle').inputValue() === 'sky', '删到单图后没有沿用单篇标题');
    await close();
    await start({topic:'新话题'});
    await form.locator('[data-draft-keep]:focus').waitFor();
    await form.locator('[data-draft-keep]').click();
    check(await form.locator('#subTitle').inputValue() === 'sky', '保留草稿后内容丢失');
    await close();
    await start({topic:'新话题'});
    await form.locator('[data-draft-replace]').click();
    check(!await form.locator('.sub-preview').count() && (await selected()).join() === '新话题', '切换来源未清理旧图片或话题');
    check(!errors.length, errors.join(' / '));
    return {modeSwitch:true,selection:true,ime:true,draftGuard:true,errors};
  } finally { await ctx.close(); }
}

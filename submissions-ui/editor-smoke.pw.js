// 模拟状态延迟、过期 GONE、保存失败与重试。所有投稿接口只用浏览器夹具。
async page => {
  const url = new URL(page.url());
  if (url.hostname !== '127.0.0.1') throw Error('请使用本机共创联调预览');
  const context = await page.context().browser().newContext({ viewport: {width:1366,height:900} });
  const tab = await context.newPage();
  const errors = [], writes = [];
  const check = (val, message) => { if (!val) throw Error(message); };
  const gate = () => { let release; const wait = new Promise(resolve => { release = resolve; }); return {wait,release}; };
  const slow = gate(), gone = gate(), save = gate(), lateDraft = gate();
  tab.setDefaultTimeout(7000);
  const panel = tab.locator('#mySubmissionsPanel.show');
  const edit = panel.locator('.msb-drawer [data-owner-action="edit"]');
  const field = panel.locator('#ownerEditPrompt');
  const saveButton = panel.locator('[data-owner-action="save"]');
  const refresh = () => tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:updated')));
  const ready = () => panel.locator('.msb-head [aria-busy="false"]').waitFor();
  let reads = 0, drafts = 0, approved = false;
  const id = 'owner-test';
  const draft = {
    scope:'full', status:'pending', id, canByline:false,
    fields:{title:'我的练习', tags:['风景'], category:'场景氛围', comment:'原创场景', anonymous:true, coverIndex:0},
    limits:{title:60,tags:2,comment:500,prompt:5000,negative:5000},
    prompt:'clouds', negative:'', images:['/demo/return.png?1','/demo/return.png?2'], characters:2,
  };
  tab.on('pageerror', error => errors.push(error.message));
  await tab.route('**/api/community-owner', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'status') {
      reads++;
      if (reads === 2) await slow.wait;
      if (reads === 3) {
        await gone.wait;
        return route.fulfill({ status:410, json:{ok:false,code:'GONE',error:'已删除'} });
      }
    } else if (body.action === 'draft') {
      // 打开待审稿先预读一次，延迟的是第一次进入编辑时的请求。
      const request = ++drafts;
      if (request === 2) await lateDraft.wait;
      return route.fulfill({json:{ok:true, ...draft, prompt:request === 2 ? 'old' : draft.prompt}});
    } else if (body.action === 'edit') {
      writes.push(body.fields);
      if (writes.length === 1) {
        await save.wait;
        return route.fulfill({status:503, json:{ok:false, error:'模拟保存失败'}});
      }
      draft.prompt = body.fields.prompt;
    } else { errors.push('意外写操作 ' + body.action); return route.abort(); }
    return route.fulfill({json:{ok:true, id, status:approved ? 'approved':'pending', title:'我的练习', category:'场景氛围', imageCount:2}});
  });
  try {
    await tab.goto(url.origin + '/?c=community');
    await tab.evaluate(id => localStorage.setItem('fadian-community-owner-v1:' + id, JSON.stringify({
      id, title:'原始标题', createdAt:Date.now(), ownerToken:'fixture',
    })), id);
    await tab.locator('#communityHubNav [data-my-submissions-open]').click();
    await panel.locator('.msb-card').click();
    await panel.locator('.msb-prompt-pre').first().waitFor();
    await edit.click();
    await panel.locator('.msb-loading-box').waitFor();
    await tab.keyboard.press('Escape');
    await edit.click();
    await field.waitFor();
    lateDraft.release();
    check(await field.inputValue() === 'clouds', '重开草稿被旧请求覆盖');
    await field.evaluate(input => {
      input.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
      input.value = '尚在输入';
      input.dispatchEvent(new InputEvent('input', {bubbles:true,isComposing:true}));
      input.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true,isComposing:true}));
    });
    check(await field.isVisible() && await saveButton.isDisabled(), '输入法组词期间不应退出编辑或提前提交');
    await field.evaluate(input => input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
    check(await saveButton.isEnabled(), '输入法上屏的文字没有进入草稿');
    await panel.locator('#ownerEditTags').fill('山，云, 风');
    check(await saveButton.isDisabled() && await panel.locator('#ownerEditTagsErr').isVisible(), '标签上限无效');
    await panel.locator('#ownerEditTags').fill('山，云，山');
    await field.fill('   ');
    check(await saveButton.isDisabled(), '空提示词不应允许提交');
    await panel.locator('[data-cover="1"]').click();
    await panel.locator('[data-cat="构图动作"]').click();
    const text = 'Clouds, blue sky, bright sun, '.repeat(70);
    await field.fill(text);
    await panel.locator('.owner-edit-locked summary').click();
    await refresh();
    await panel.locator('[data-owner-action="refresh"][aria-busy="true"]').waitFor();
    const before = await field.evaluate(node => {
      node.focus();
      node.setSelectionRange(220,232);
      node.scrollTop = 95;
      const drawer = node.closest('.msb-drawer-body');
      drawer.scrollTop = Math.max(0,node.offsetTop - 55);
      window.savedPrompt = node;
      window.savedDrawer = drawer;
      return [node.selectionStart,node.selectionEnd,node.scrollTop,drawer.scrollTop];
    });
    slow.release();
    await ready();
    const after = await field.evaluate(node => [node.selectionStart,node.selectionEnd,node.scrollTop,window.savedDrawer.scrollTop,
      node === window.savedPrompt, node === document.activeElement, window.savedDrawer === node.closest('.msb-drawer-body'),
      document.querySelector('.owner-edit-locked').open]);
    check(before[2] === 95 && before.every((n,i) => after[i] === n) && after.slice(4).every(Boolean), '输入现场被打断 ' + JSON.stringify({before,after}));
    const box = await field.boundingBox();
    const stage = await panel.locator('.msb-drawer-scrim').boundingBox();
    await tab.mouse.move(box.x+8,box.y+15);
    await tab.mouse.down();
    await tab.mouse.move(stage.x+24,stage.y+48,{steps:5});
    await tab.mouse.up();
    check(await field.isVisible(), '框内按下、框外松手不能误关草稿');
    await refresh();
    await panel.locator('[data-owner-action="refresh"][aria-busy="true"]').waitFor();
    await saveButton.click();
    await panel.locator('[data-owner-action="save"][aria-busy="true"]').waitFor();
    await panel.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    check(await field.evaluate(node => node.readOnly), '等待中应锁定输入');
    gone.release();
    save.release();
    await panel.getByText('模拟保存失败').waitFor();
    await ready();
    check(await field.inputValue() === text && writes.length === 1, '草稿丢失或重复提交');
    check(await tab.evaluate(id => Boolean(localStorage.getItem('fadian-community-owner-v1:' + id)),id), '旧 GONE 误删凭据');
    const sent = writes[0];
    check(Object.keys(sent).sort().join() === 'category,coverIndex,prompt,tags' && sent.category === '构图动作' &&
      sent.coverIndex === 1 && sent.tags.join() === '山,云' && sent.prompt === text, '只应提交规整后的差异');
    await saveButton.click();
    await panel.getByText('已保存修改', {exact:true}).waitFor();
    check(writes.length === 2 && JSON.stringify(writes[0]) === JSON.stringify(writes[1]), '失败重试字段不一致');
    await edit.click();
    await field.waitFor();
    approved = true;
    await refresh();
    await panel.getByText('投稿状态变了，这次修改没有保存。可以点「编辑投稿」重新编辑。').waitFor();
    check(await field.count() === 0, '状态已变仍能提交旧稿');
    check(!errors.length, errors.join(','));
    return {before,after,characters:text.length,writes:writes.length,reads,errors};
  } finally {
    for (const item of [slow,gone,save,lateDraft]) item.release();
    await context.close();
  }
}

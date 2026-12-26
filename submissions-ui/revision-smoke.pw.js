// 仅限 community_hub_preview.mjs --admin 的一次性演示库。
async page => {
  const base = new URL(page.url());
  if (base.hostname !== '127.0.0.1') throw Error('请使用本机演示库');
  const out = [];
  for (const width of [1366, 375, 360]) {
    const touch = width < 600;
    const ctx = await page.context().browser().newContext({
      viewport: { width, height: touch ? 740 : 900 }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce',
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(6200);
    const errors = [], sent = [];
    tab.on('pageerror', error => errors.push(error.message));
    tab.on('response', response => {
      if (/community-owner|submit-upload/.test(response.url()) && response.status() >= 400) errors.push(response.url() + ' ' + response.status());
    });
    tab.on('request', request => {
      if (request.url().endsWith('/api/community-owner') && request.postDataJSON().action === 'edit') sent.push(request.postDataJSON());
    });
    const assert = (condition, msg) => { if (!condition) throw Error(msg); };
    const form = tab.locator('#submitMask.show .is-editing');
    const use = async loc => touch ? loc.tap() : loc.click();
    const click = selector => use(tab.locator(selector));
    const shot = name => tab.screenshot({path:'output/playwright/owner-revision-1226/' + name + '-' + width + '.png'});
    try {
      await tab.goto(base.origin + '/?c=community');
      await tab.locator('#communityHubNav [data-my-submissions-open]').waitFor({state:'attached'});
      const id = await tab.evaluate(async rejected => {
        const body = new FormData();
        const png = await (await fetch('/demo/return.png')).blob();
        body.set('requestKey',crypto.randomUUID());
        body.set('consent','1'); body.set('title','落日下的海湾'); body.set('prompt','evening, bay, warm light');
        body.set('tags','风景,海边');
        body.set('comment','暖色调');
        body.append('images',png,'a.png');
        body.append('images',png,'b.png');
        const result = await (await fetch('/api/submit',{method:'POST',body})).json();
        if(!result.id) throw Error(result.error);
        const list = await (await fetch('/api/admin/community?status=pending', { headers: { Authorization: 'Bearer community-demo' } })).json();
        const expectedReviewVersion = list.items.find(item => item.id === result.id)?.reviewVersion;
        if (!expectedReviewVersion) throw Error('没有读到演示投稿的审阅版本');
        const res = await fetch('/api/admin/community/' + (rejected?'reject':'approve'),{
          method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer community-demo'},
          body:JSON.stringify({id:result.id,expectedReviewVersion,publicReason:'请核对第二张图的提示词'})});
        if(!res.ok) throw Error('本机预览库审核失败');
        localStorage.setItem('fadian-community-owner-v1:'+result.id,JSON.stringify({
          id:result.id,ownerToken:result.ownerToken,createdAt:Date.now(),title:'落日下的海湾',
        }));
        return result.id;
      }, width===375);
      const add = async (selector, name) => tab.evaluate(async ({selector,name}) => {
        const blob = await (await fetch('/demo/return.png')).blob();
        const input = document.querySelector(selector), transfer = new DataTransfer();
        transfer.items.add(new File([blob], name, {type:'image/png'}));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
      }, {selector,name});
      const newDraft = () => tab.evaluate(() => document.dispatchEvent(new CustomEvent('community:compose', { detail: {} })));
      await newDraft();
      await tab.locator('#submitMask.show #subFile').waitFor({state:'attached'});
      await add('#subFile','unsent.png');
      await tab.locator('#subTitle').fill('新投稿草稿');
      await click('#submitMask [data-close-submit]');
      if (await tab.locator('#sidebar.closed').count()) await click('#menuBtn');
      await click('#communityHubNav [data-my-submissions-open]');
      await click('.msb-card[data-ms-drawer="'+id+'"]');
      assert(await tab.locator('[data-owner-action=edit]').innerText() === (width === 375 ? '修改投稿' : '编辑投稿'), '编辑入口错误');
      await click('[data-owner-action=edit]');
      await form.waitFor();
      assert(await form.locator('#submitTitle').innerText() === (width === 375 ? '修改投稿' : '编辑投稿'), '编辑标题错误');
      assert(await form.locator('#subGo').innerText() === (width === 375 ? '重新提交' : '保存修改'), '编辑按钮错误');
      assert(!/审/.test(await form.locator('[data-edit-note]').innerText()), '提交前反复强调审核流程');
      if(width===375) assert((await form.innerText()).includes('请核对第二张图'), '缺少退回理由');
      assert(await form.locator('#subGo').isDisabled(),'未修改时不能提交');
      await click('#subPreviews [data-pick="1"]');
      await form.locator('#subPrompt').fill('edited clouds '+width);
      await click('#subSetCover');
      await use(form.getByRole('button',{name:'前移'}));
      assert(await form.locator('#subPrompt').inputValue()==='edited clouds '+width,'排序后丢失逐图词');
      await use(form.getByText('添加角色词',{exact:false}));
      await form.locator('.compose-char-prompt').first().fill('traveler');
      await shot('revision');
      await add('#subFile','added.png');
      await form.locator('[data-pick="2"]').waitFor();
      await click('#subPreviews [data-pick="1"]');
      await add('#subReplaceFile','replace.png');
      await tab.waitForFunction(()=>document.querySelector('[data-pick="1"] img')?.src.startsWith('blob:'));
      await click('#subPreviews [data-pick="2"]');
      await click(touch ? '#submitMask.show .compose-remove-current' : '#subPreviews [data-remove="2"]');
      await click('[data-remove-confirm]');
      await form.locator('[data-pick="2"]').waitFor({state:'detached'});
      const overflow = await form.evaluate(root => [root,root.querySelector('.compose-sidebar'),root.querySelector('.compose-workspace')]
        .some(node=>node.scrollWidth > node.clientWidth + 2));
      assert(!overflow, '横向溢出');
      await use(form.locator('#subConsentWrap'));
      await shot('added');
      await click('#submitMask.show #subGo');
      await form.waitFor({state:'hidden'});
      assert(sent.length===1 && sent[0].artworks[0].prompt==='edited clouds '+width && sent[0].artworks[1].index===null,'逐图数据有误');
      const status = await tab.evaluate(async id => {
        const {ownerToken} = JSON.parse(localStorage.getItem('fadian-community-owner-v1:'+id));
        const get = action => fetch('/api/community-owner',{method:'POST',headers:{'Content-Type':'application/json',
          Authorization:'Bearer '+ownerToken},body:JSON.stringify({id,action})}).then(r=>r.json());
        const [info,draft]=await Promise.all([get('status'),get('draft')]);
        return { status:info.status,queued:info.amendment?.state,first:draft.artworks[0].prompt,role:draft.artworks[0].characterPrompts[0]?.prompt };
      },id);
      assert(status.first==='edited clouds '+width && status.role==='traveler',JSON.stringify(status));
      assert(width===375 ? status.status==='pending' : status.status==='approved' && status.queued==='pending', JSON.stringify(status));
      await click('[data-ms-drawer-close]');
      await tab.keyboard.press('Escape');
      await tab.locator('#mySubmissionsPanel.show').waitFor({state:'hidden'});
      await newDraft();
      assert(await tab.locator('#submitMask.show #subTitle').inputValue()==='新投稿草稿','编辑覆盖了未提交草稿');
      if (width === 1366) {
        const admin = await ctx.newPage();
        admin.setDefaultTimeout(7000);
        admin.on('pageerror', error => errors.push(error.message));
        await admin.goto(base.origin + '/admin#review');
        await admin.getByRole('textbox', {name:'管理口令'}).fill('community-demo');
        await admin.getByRole('button', {name:'进入后台'}).click();
        await admin.locator('[data-rtab="amend"]').click();
        const card = admin.locator('.amend').filter({has:admin.locator('[data-amend=approve][data-id="'+id+'"]')});
        await card.locator('.amend-images').waitFor();
        assert((await card.innerText()).includes('edited clouds 1366'), '后台没有展示改后的提示词');
        assert(await card.locator('.amend-images details').count() === 4, '后台需要展示两个版本的全部图片');
        await card.locator('[data-amend=approve]').click();
        await admin.waitForFunction(async id => {
          const entries = (await (await fetch('/api/community?view=public')).json()).entries;
          return entries?.find(row=>row.id===id)?.prompt === 'edited clouds 1366';
        }, id);
        await admin.close();
      }
      assert(!errors.length,errors.join(' / '));
      out.push({width,status,overflow});
    } catch (error) {
      await shot('failure');
      throw Error(width+' '+error.message+' '+errors.join(' / ')+' '+(await tab.locator('#subErr').textContent({timeout:500}).catch(()=>'')));
    } finally { await ctx.close(); }
  }
  return out;
}

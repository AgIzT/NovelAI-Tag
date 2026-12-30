// 仅在 --ai-demo 本机预览运行，使用真实后台和模拟执行服务。
async page => {
  const {hostname,origin,pathname}=new URL(page.url());
  if(hostname!=='127.0.0.1'||pathname!=='/admin')throw Error('只允许本机演示后台');
  const context=await page.context().browser().newContext({viewport:{width:1366,height:900}});
  const tab=await context.newPage();
  const errors=[];
  tab.on('pageerror',e=>errors.push(e.message));
  tab.setDefaultTimeout(12000);
  const button=name=>tab.getByRole('button',{name,exact:true});
  const dialog=tab.locator('#modelDialog');
  const check=(ok,reason)=>{if(!ok)throw Error(reason)};
  const capture=async name=>tab.screenshot({path:'output/playwright/models-simple/'+name+'.png'});
  const fit=async label=>check(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('.mm-step,.mm-row,.mm-draft,.mm-dialog,.mm-columns,.mm-group-card')].every(n=>n.scrollWidth<=n.clientWidth+2)),label+' 溢出');
  const click=name=>button(name).click();
  const row=id=>tab.locator('.mm-choice[data-model="'+id+'"]');
  const order=k=>tab.locator('.mm-group-card[data-task="'+k+'"]');
  const idle=async()=>{await tab.locator('.mm-home[aria-busy="false"]:not(:has(.mm-draft,#modelDialog))').waitFor();};
  try{
    await tab.goto(origin+'/admin#models');
    await tab.getByRole('textbox',{name:'管理口令'}).fill('community-demo');
    await click('进入后台');
    await row('review-extra').waitFor();
    const state=await tab.locator('.model-page').innerText();
    check(!/http|api_key|故障演练|首选项目限流|测试与变更|TAG 补译|自然语言翻译/.test(state),'模型页出现冗余步骤或私密配置');
    check(await tab.locator('.mm-choice').count()===4,'共用渠道不重复');
    check(await tab.locator('.mm-library select').count()===0,'测试不必先选用途');
    const req=[],applied=[];
    tab.on('request',r=>{
      if(r.url().endsWith('/models/probe'))req.push(r.postDataJSON());
      if(r.url().endsWith('/models/apply'))applied.push(r.postDataJSON().config);
    });
    await fit('模型库');await capture('library');
    await row('review-extra').getByText('测试',{exact:true}).click();
    check(!await dialog.count(),'不应弹出测试框');
    await row('review-extra').getByText(/通过.*175 ms/).waitFor();
    await click('调用顺序');
    check(await tab.locator('.mm-group-card').count()===4,'只保留四组调用顺序');
    check(!/TAG 补译|自然语言翻译|单价|跳过/.test(await tab.locator('.mm-order-grid').innerText()),'排序不应要求填价或拆分翻译');
    const tr=order('sentence');
    await tr.locator('select').selectOption('review-extra');
    await tr.getByRole('button',{name:'上移 中转 A'}).click();
    await click('保存更改');
    await idle();
    check(applied.length===1&&req.length===1,'保存顺序不能自动请求模型');
    const cfg=applied[0];
    check(cfg.order.tags.join()===cfg.order.sentence.join() && cfg.order.tags[0]==='review-extra','统一顺序需同时保存');
    check(cfg.order.review[0]==='review-base','审核顺序不可改变');
    await tab.reload();await click('调用顺序');
    check((await tr.locator('.mm-step').first().innerText()).includes('中转 A'),'刷新后缺价中转仍为首选');
    await fit('顺序');await capture('order');
    await click('模型库');
    await row('review-extra').getByText('设置单价').click();
    await dialog.getByLabel('输入单价（美元）').fill('1.25');
    await click('保存');
    await dialog.getByRole('alert').waitFor();
    await dialog.getByLabel('输出单价（美元）').fill('4.5');
    await click('保存');await idle();
    await row('review-extra').getByText('$1.25 / $4.5').click();
    await click('清除单价');await click('保存');await idle();
    await row('review-extra').getByText('设置单价').waitFor();
    await click('添加模型');
    await dialog.locator('select').first().selectOption('translate-base');
    await dialog.locator('input').nth(0).fill('gemini-ui-check');
    await dialog.locator('input').nth(1).fill('临时模型');
    await click('保存');await idle();
    const extra=tab.locator('.mm-choice').filter({hasText:'临时模型'});
    await extra.getByText('编辑').click();
    await click('删除模型');await click('确认移出');await idle();
    check(!await extra.count(),'删除模型失败');
    await click('用量统计');await fit('用量');await capture('stats');
    await tab.setViewportSize({width:360,height:810});
    await click('模型库');await fit('窄屏模型库');await capture('mobile');
    await click('调用顺序');await fit('窄屏顺序');await capture('mobile-order');
    await click('深浅色');
    await tab.goto(origin+'/admin#translations');
    await tab.getByRole('button',{name:'调整顺序'}).click();
    await tr.waitFor();
    await fit('翻译入口');
    check(!errors.length,errors.join(' | '));
    return '模型库、单次测试、统一顺序、未定价首选、修改及清除单价、增删、统计、手机与翻译跳转通过';
  }catch(e){
    await capture('failed');
    throw Error(e.message+' '+errors.join(' | ')+' '+(await tab.locator('body').innerText()).slice(-520));
  }finally{await context.close()}
}

// 只允许 --ai-demo 创建的回环内存站点。修改的是一次性示例任务，不请求外部模型。
async page => {
  const {hostname,origin,pathname}=new URL(page.url());
  if(hostname!=='127.0.0.1'||pathname!=='/admin')throw Error('请打开本机后台');
  const id='c0de0000-0000-4000-8000-000000000001';
  const context=await page.context().browser().newContext({viewport:{width:1400,height:980}});
  const a=await context.newPage(),b=await context.newPage();
  const errors=[];
  for (const p of [a,b]){
    p.setDefaultTimeout(12000);
    p.on('pageerror',e=>errors.push(e.message));
  }
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const btn=(p,name)=>p.getByRole('button',{name,exact:true});
  const click=name=>btn(a,name).click();
  const capture=(p,name)=>p.screenshot({animations:'disabled',path:'output/playwright/community-ai-20261229/'+name+'.png'});
  const fit=async(p,label)=>check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
    [...document.querySelectorAll('.mm-row,.mm-dialog,.zt-grid,#lightboxTags')].every(n=>n.scrollWidth<=n.clientWidth+2)),label+' 溢出');
  const api=async i=>(await context.request.get(origin+'/api/community-zh?id='+id+'&image='+i)).json();
  try{
    await a.goto(origin+'/admin#translations');
    await a.getByRole('textbox',{name:'管理口令'}).fill('community-demo');
    await click('进入后台');
    await a.getByText('本机模拟 · 不计费').waitFor();
    if (await btn(a,'历史补译').isEnabled() && !await a.locator('.zt-job').count()){
      await click('历史补译');await click('只估量');
      await a.getByText(/常规区 · \d+ 篇/).waitFor();
      await click('确认启动');
      await a.locator('#translationDialog').waitFor({state:'hidden'});
      await a.locator('.zt-job').first().waitFor({timeout:24000});
    }
    const target=a.locator('.zt-job').filter({hasText:'雨夜站台'}).filter({hasText:'第 1 张 · 正向'}).first();
    await target.waitFor({timeout:24000});
    await target.click();
    await a.locator('.zt-detail .zt-sentence').first().waitFor();
    await fit(a,'后台');
    await capture(a,'translations');
    const publish=btn(a,'发布本栏');
    if(await publish.isVisible()){
      check(!(await api(0)).fields.some(f=>f.slot==='positive'),'发布前不能公开试译');
      await publish.click();
      await a.locator('#translationDialog').getByText('发布本栏',{exact:true}).click();
      await a.locator('#translationDialog').waitFor({state:'hidden'});
    }
    await a.getByLabel('选择图片').selectOption('1');
    await a.locator('.zt-detail').getByText(/她走进(?:了列车)?车厢。/,{exact:false}).waitFor();
    if(await publish.isVisible()){
      await publish.click();
      await a.locator('#translationDialog').getByText('发布本栏',{exact:true}).click();
      await a.locator('#translationDialog').waitFor({state:'hidden'});
    }
    if(!await a.locator('.zt-detail').getByText('人工锁定').isVisible()){
      await click('校对译文');
      await a.getByRole('textbox',{name:'第 3 段中文'}).fill('她走进了列车车厢。');
      await click('发布并锁定');
    }
    await a.locator('.zt-detail').getByText('人工锁定').waitFor();
    await click('补译整篇缺项');
    await click('只估量');
    await a.getByText('当前范围没有可补译的缺项。').waitFor();
    await click('取消');
    await a.locator('#translationDialog').waitFor({state:'hidden'});
    await a.bringToFront();
    await a.setViewportSize({width:360,height:800});
    await a.locator('.zt-detail .zt-sentence').first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await a.locator('.toast.show').waitFor({state:'hidden'});
    await a.waitForFunction(()=>{
      const n=document.querySelector('.zt-detail .zt-sentence');
      if(!n || !n.textContent.includes('列车车厢'))return false;
      const box=n.getBoundingClientRect();
      return box.top>0 && box.bottom<innerHeight && !!document.elementFromPoint(box.left+8,box.top+4)?.closest('.zt-sentence');
    });
    await fit(a,'手机校对');
    await capture(a,'translations-mobile');
    await click('翻译设置');
    await fit(a,'设置');
    await click('取消');
    const first=(await api(0)).fields.find(f=>f.slot==='positive');
    check(first?.parts.some(p=>p.type==='sentence'),'缺公开译文');
    const next=(await api(1)).fields.find(f=>f.slot==='positive');
    check(next.parts.some(p=>p.via==='m'&&p.zh==='她走进了列车车厢。'),'人工译文未发布');
    let calls=0;
    b.on('request',r=>{if(r.url().includes('/api/community-zh?'))calls++;});
    await b.addInitScript(()=>{
      window.__copied='';
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{window.__copied=value;}}});
    });
    await b.bringToFront();
    await b.goto(origin+'/?c=community&entry='+id+'&image=1');
    const prompt=b.locator('#lightboxTags');
    await b.locator('#lightboxTags .zh-line').first().waitFor();
    const raw=()=>prompt.evaluate(n=>{const c=n.cloneNode(true);c.querySelectorAll('.tag-zh-zh').forEach(el=>el.remove());return c.textContent;});
    const original=await raw();
    check(original.includes('1.2::backlighting::, As the last train pulls away, a woman opens a red umbrella.'),'原文权重或标点被改变');
    check((await prompt.innerText()).includes('末班车'),'首图句译');
    await b.locator('#lightbox.is-open:not(.flying)').waitFor();
    await fit(b,'灯箱');
    await capture(b,'lightbox');
    await b.locator('#copyPositive').click();
    check(await b.evaluate(()=>window.__copied)===original,'复制混入了译文');
    // 选词模式按原始 NAI 片段工作，退出还原逐句布局。
    const head=b.locator('.section-head').filter({has:b.locator('#tagZhToggle')});
    await head.locator('.prompt-selection-toggle').click();
    const selected=prompt.locator('.prompt-selection-token').filter({hasText:'backlighting'});
    await selected.click();
    check(await selected.getAttribute('aria-pressed')==='true','选择含权重的 tag 失败');
    await b.locator('.prompt-selection-bar:not([hidden]) .prompt-selection-copy').click();
    check(await b.evaluate(()=>window.__copied)==='1.2::backlighting::','复制所选丢失权重或混入注解');
    await b.locator('.prompt-selection-bar:not([hidden]) .prompt-selection-close').click();
    await prompt.locator('.zh-line').first().waitFor();
    check(await raw()===original,'退出选择改变了原文');
    await b.locator('#tagZhToggle').click();
    check(await prompt.textContent()===original,'关闭对照未还原原文');
    const off=calls;
    const thumbs=b.locator('#lightboxThumbs .lightbox-thumb');
    await thumbs.nth(1).click();
    await b.waitForFunction(()=>document.querySelector('#lightboxTags').textContent.includes('She steps'));
    check(calls===off,'关闭开关仍然发请求');
    await b.locator('#tagZhToggle').click();
    await b.waitForFunction(()=>document.querySelector('#lightboxTags').textContent.includes('列车车厢'));
    check(!(await prompt.innerText()).includes('末班车'),'换图串译文');
    await b.waitForFunction(()=>!document.querySelector('#lightboxCharacterPrompts').textContent.trim());
    await b.setViewportSize({width:375,height:820});
    await b.locator('#toast.show').waitFor({state:'hidden'});
    await prompt.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await fit(b,'手机灯箱');
    await b.waitForFunction(()=>{
      const rect=document.querySelector('#lightboxTags .zh-line')?.getBoundingClientRect();
      return rect && rect.top>0 && rect.bottom<innerHeight;
    });
    await capture(b,'lightbox-mobile');
    // 拦住旧图回执，确认快速切换后它不能覆盖新图的中文。
    let unblock,notify;
    const started=new Promise(r=>notify=r),held=new Promise(r=>unblock=r);
    const stale=async route=>{
      notify();
      await held;
      await route.fulfill({json:{ok:true,image:0,zone:'safe',fields:[first]}}).catch(()=>{});
    };
    await b.route('**/api/community-zh?*image=0',stale,{times:1});
    await b.setViewportSize({width:1366,height:900});
    await thumbs.nth(0).click();
    await Promise.race([started,b.waitForTimeout(6500).then(()=>{throw Error('未捕获首图译文请求')})]);
    await thumbs.nth(1).click();
    await b.waitForFunction(()=>document.querySelector('#lightboxTags').textContent.includes('列车车厢'));
    unblock();
    await b.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    check(!(await prompt.innerText()).includes('末班车'),'过期响应覆盖当前图');
    // 进入 SD 预览时仅使用原文转换，关闭后继续使用原坐标。
    await b.evaluate(()=>localStorage.setItem('fadian-sdmode','1'));
    await b.goto(origin+'/?c=community&entry='+id+'&image=1&smoke=sd');
    await prompt.locator('.zh-line').first().waitFor();
    await b.locator('#sdPositivePreview').click();
    check(await prompt.locator('.zh-line').count()===0,'SD 模式复用了原文坐标');
    check((await raw()).includes('backlighting')&&!(await raw()).includes('1.2::'),'SD 权重未转换');
    await b.locator('#sdPositivePreview').click();
    await prompt.locator('.zh-line').first().waitFor();
    check(await raw()===original,'从 SD 还原丢失原文');
    await b.locator('#lightboxClose').click();
    await b.locator('#lightbox').waitFor({state:'hidden'});
    check(!errors.length,errors.join(' | '));
    return '试译隔离、发布、逐图校对、双端灯箱、切图竞态、选择复制、SD 预览与原文通过';
  }catch(e){
    await capture(a,'translations-failure');await capture(b,'lightbox-failure');
    throw Error(e.message+' '+errors.join(' | ')+' '+(await a.locator('body').innerText()).slice(0,440)+' '+(await b.locator('#lightboxInfo').count()? (await b.locator('#lightboxInfo').textContent()).trim().slice(0,290):''));
  }finally{await context.close()}
}

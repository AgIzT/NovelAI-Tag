// 只允许 --ai-demo 创建的回环内存站点。译名和花费都是演示数据，不请求外部模型。
async page => {
  const {hostname,origin,pathname}=new URL(page.url());
  if(hostname!=='127.0.0.1'||pathname!=='/admin')throw Error('请打开本机后台');
  const context=await page.context().browser().newContext({viewport:{width:1400,height:980}});
  const a=await context.newPage(),b=await context.newPage();
  const errors=[];
  for(const p of [a,b]){p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));}
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const click=name=>a.getByRole('button',{name,exact:true}).click();
  const shard=async()=>(await context.request.get(origin+'/api/community-zh')).json();
  try{
    await a.goto(origin+'/admin#translations');
    await a.getByRole('textbox',{name:'管理口令'}).fill('community-demo');
    await click('进入后台');
    await a.getByText('翻译服务在线').waitFor();
    check(!Object.keys((await shard()).a).length,'没开启就出现了 AI 译名');
    const price=a.getByLabel('每次请求价格（美元）');
    if(await price.count())await price.fill('0.0035');
    await a.getByLabel('自动翻译').check();
    await click('保存设置');
    await a.getByText('已保存').waitFor();
    for(let i=0;i<20 && !Object.keys((await shard()).a).length;i++)await a.waitForTimeout(500);
    check((await shard()).a['green coat']==='绿色外套','没有补完待翻译的词');
    await click('刷新');
    await a.getByText(/成功 · 5 \/ 5 个词/).waitFor();
    await a.getByLabel('搜索英文词或译名').fill('green coat');
    await click('搜索');
    await a.getByLabel('green coat 的译名').fill('墨绿大衣');
    await a.getByRole('button',{name:'保存',exact:true}).click();
    await a.getByText('已改过').waitFor();
    for(let i=0;i<20 && (await shard()).m['green coat']!=='墨绿大衣';i++)await a.waitForTimeout(500);
    check((await shard()).m['green coat']==='墨绿大衣','改过的译名没有生效');
    for(const width of [1400,390]){
      await a.setViewportSize({width,height:900});
      check(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),width+' 宽度溢出');
    }
    await b.goto(origin+'/?c=community');
    await b.locator('.card',{hasText:'雨夜站台'}).first().click();
    await b.locator('#lightboxTags').getByText('墨绿大衣').waitFor();
    await b.locator('#lightboxTags').getByText('末班车缓缓驶离时').waitFor();
    check(!errors.length,errors.join('\n'));
    return '绘集翻译演示检查通过';
  }finally{await context.close();}
}

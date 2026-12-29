// 只用一次性回环演示。先登录再关标签、复开和退出，不导出登录凭据。
async page => {
  const {origin,hostname,pathname}=new URL(page.url());
  if(hostname!=='127.0.0.1'||pathname!=='/admin')throw Error('请先打开本机后台');
  const browser=page.context().browser();
  const ctx=await browser.newContext({viewport:{width:1260,height:790}});
  const other=await browser.newContext({viewport:{width:360,height:780}});
  const check=(ok,label)=>{if(!ok)throw Error(label)};
  const button=(p,name)=>p.getByRole('button',{name,exact:true});
  const input=p=>p.getByRole('textbox',{name:'管理口令'});
  const errors=[];
  async function open(context=ctx,hash='models'){
    const p=await context.newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
      window.sawLogin=false;
      const find=()=>{if(document.querySelector('#loginToken'))window.sawLogin=true;};
      new MutationObserver(find).observe(document,{childList:true,subtree:true});
    });
    await p.goto(origin+'/admin#'+hash);
    return p;
  }
  async function checked(p,key='models'){
    await p.locator('#shell[data-page="'+key+'"]').waitFor();
    check(!await p.evaluate(()=>window.sawLogin),'记住后出现了登录表单');
    check(await p.evaluate(()=>!(document.cookie.includes('nai_admin')||
      [localStorage,sessionStorage].some(s=>Object.values(s).some(v=>String(v).includes('community-demo'))))),
      '后台口令或受保护的 Cookie 出现在脚本可读的位置');
  }
  const screenshot=(p,name)=>p.screenshot({animations:'disabled',path:'output/playwright/community-ai-20261229/'+name+'.png'});
  try{
    const first=await open();
    await input(first).waitFor();
    const remember=first.getByRole('checkbox',{name:'记住这台设备 30 天'});
    check(!await remember.isChecked(),'共享设备不能默认记住');
    await remember.check();
    await screenshot(first,'device-login');
    await input(first).fill('community-demo');
    await button(first,'进入后台').click();
    await first.locator('.mm-order').waitFor();
    await first.close();
    const reopened=await open();
    await checked(reopened);
    await reopened.locator('.mm-order').waitFor();
    await screenshot(reopened,'device-restored');
    await reopened.reload();
    await checked(reopened);
    const sibling=await open(ctx,'settings');
    await checked(sibling,'settings');
    const clean=await open(other);
    await input(clean).waitFor();
    check(!await clean.locator('#shell').count(),'独立浏览器不应继承登录');
    await clean.getByRole('checkbox').check();
    await screenshot(clean,'device-mobile');
    check(await clean.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'手机登录溢出');
    const noDevice=await open(other);
    await input(noDevice).waitFor();
    await input(noDevice).fill('community-demo');
    await button(noDevice,'进入后台').click();
    await noDevice.locator('#shell').waitFor();
    await button(sibling,'退出').click();
    await input(sibling).waitFor();
    await input(reopened).waitFor();
    await reopened.reload();await input(reopened).waitFor();
    await noDevice.reload();await checked(noDevice);
    const signedOut=await open();
    await input(signedOut).waitFor();
    check(!errors.length,errors.join(' | '));
    return '记住登录、无表单复开、刷新和深链、跨标签退出、独立设备、手机布局通过';
  }finally{
    await ctx.close();
    await other.close();
  }
}

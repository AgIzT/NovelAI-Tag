"""主站导航交错回放。仅由 verify_history_resume 的回环双书夹具调用。"""
import json
from contextlib import contextmanager

from verify_ui import navigate, reload, wait_for


@contextmanager
def before_page(cdp, script):
    handler = cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': script})
    try:
        yield
    finally:
        cdp.command('Page.removeScriptToEvaluateOnNewDocument', handler)


def check_navigation_boundaries(cdp, setup, seed_favorites, record):
    def fresh():
        setup()
        cdp.eval('window.setTimeout=nativeTimer;true')

    fresh()
    base = cdp.eval('location.origin + "/"')
    # 全量回放已把双书的 48 条卡片加入收藏并改过夹名。新场景只使用独立 profile 的三条种子。
    cdp.eval("""(async()=>{
      if(location.hostname !== '127.0.0.1' || s.codexes.some(book=>!['a','b','community'].includes(book.id)))
        throw Error('expected synthetic loopback books');
      const result=await store.commitLibrary(doc=>{
        doc.items=[];doc.folders=[];doc.memberships=[];
      });
      if(!result.ok)throw Error('isolating synthetic favorites failed');
      return true;
    })()""")
    check_reload(cdp, base, fresh, seed_favorites, record)
    check_picker(cdp, base, fresh, record)
    check_locked(cdp, base, fresh, seed_favorites, record)
    check_slow(cdp, fresh, record)
    check_first_drafts(cdp, base, fresh, seed_favorites, record)
    check_intro_handoff(cdp, base, record)
    check_mobile_first_search(cdp, setup, seed_favorites, record)
    # 最后再创建两个来源的同名键，以免影响其他用例统计收藏数量。
    check_duplicate(cdp, base, fresh, record)


def check_reload(cdp, base, fresh, seed_favorites, record):
    value = cdp.eval("""(async()=>{
      const ui=await import('/assets/app/codex-ui.js');
      const e=s.codex.entries.find(e=>e.id==='a-1');
      e.rating='nsfw';e.title='PRIVATE_TEST_TITLE';s.allowNsfw=false;
      ui.invalidateAccessViewMemo();
      const seen=[], mo=new MutationObserver(()=>seen.push(document.title));
      mo.observe(document.querySelector('title'),{childList:true,subtree:true,characterData:true});
      await app.loadCodex('a',{transition:'none',urlState:{codex:'a',entry:'a-1'}});
      const mid={title:document.title,shown:s.list.includes(e),open:!!s.lightbox.entry};
      await new Promise(r=>nativeTimer(r,350));mo.disconnect();
      return {mid,seen,final:document.title,entry:history.state.route.entry,open:!!s.lightbox.entry};
    })()""")
    record('restricted detail never sets tab title before validation', value,
           'PRIVATE_TEST_TITLE' not in str(value) and not value['mid']['shown'] and not value['open'] and not value['entry'])

    navigate(cdp, base + '?c=a&q=cat&scope=bad')
    wait_for(cdp, "document.querySelectorAll('.card').length>0", 'invalid scope landing')
    value = cdp.eval("""(async()=>{const {state:s}=await import('/assets/app/state.js');
      return {site:s.siteSearchView,scope:s.searchScope,url:location.search,size:s.list.length,
        button:document.getElementById('searchScopeBtn').dataset.scope}
    })()""")
    record('unknown search scope agrees with actual list', value, value['scope'] == value['button'] == 'codex'
           and 'scope=codex' in value['url'] and value['size'] == 12 and not value['site'])

    fresh()
    before = cdp.eval("""(async()=>{
      await app.loadCodex('a',{transition:'none',urlState:{codex:'a',path:['Group']}});
      await app.openSiteSearchView({transition:'none',urlState:{codex:'a',scope:'site',q:'cat'}});
      return {path:s.searchReturnPath,id:history.state.id};
    })()""")
    reload(cdp)
    wait_for(cdp, "(async()=>{const {state:s}=await import('/assets/app/state.js');return s.siteSearchView && s.list.length===24})()", 'site reload')
    after = cdp.eval("""(async()=>{
      const {state:s}=await import('/assets/app/state.js'), app=await import('/assets/app.js');
      const {compileSearchState,setSearchScope}=await import('/assets/app/search-state.js');
      const result={path:s.searchReturnPath,id:history.state.id};
      compileSearchState('',[]);setSearchScope('codex');
      await app.exitSiteSearchView({transition:'none'});
      return {...result,exitPath:s.activePath};
    })()""")
    record('site reload keeps return directory', {'before': before, 'after': after},
           before['path'] == after['path'] == after['exitPath'] == ['Group'] and before['id'] == after['id'])

    fresh()
    seed_favorites()
    read = """(async()=>{
      const {state:s}=await import('/assets/app/state.js');
      return {source:s.favSource,sort:s.favSort,folder:s.favFolder,ids:s.list.map(e=>e.id),url:location.search,id:history.state.id};
    })()"""
    cdp.eval("""(async()=>{
      const {encodePathCode}=await import('/assets/app/path-code.js');
      const folder=store.librarySnapshot().folders.find(f=>f.id==='folder-42');
      await app.openFavoritesView({transition:'none',urlState:{codex:'a',favorites:true,
        folderCode:encodePathCode([folder.name]),favSource:'b',favSort:'title',q:'cat'}});
      return true;
    })()""")
    before = cdp.eval(read)
    reload(cdp)
    wait_for(cdp, "(async()=>{const {state:s}=await import('/assets/app/state.js');return s.favoritesView && s.list.length>0})()", 'favorites reload')
    after = cdp.eval(read)
    record('favorites reload keeps local source and order', {'before': before, 'after': after}, before == after
           and before['source'] == 'b' and before['sort'] == 'title' and before['folder'] == 'folder-42'
           and 'folder-42' not in before['url'] and 'Saved' not in before['url'])

    fresh()
    read = """(async()=>{const {state:s}=await import('/assets/app/state.js');
      return {path:s.activePath,q:s.query,size:s.list.length,entry:s.lightbox.entry?.id,url:location.pathname+location.search};
    })()"""
    cdp.eval("""(async()=>{
      await app.loadCodex('a',{transition:'none',urlState:{codex:'a',q:'cat',scope:'codex',path:['Group']}});
      lb.openLightbox(s.list[0],0,null,{allowEmpty:true,historyMode:'push'});return true;
    })()""")
    before = cdp.eval(read)
    reload(cdp)
    wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", 'share detail reload')
    after = cdp.eval(read)
    record('reloading the same detail keeps its local background', {'before': before, 'after': after},
           before == after and before['size'] == 12 and before['path'] == ['Group'] and before['url'].startswith('/share/a/'))
    # 明确导航到无关地址，再作为外部短链打开，不得带入旧搜索。
    navigate(cdp, base + '?c=b')
    wait_for(cdp, "document.querySelector('.card')!==null", 'other book')
    navigate(cdp, base + before['url'].lstrip('/'))
    wait_for(cdp, "document.querySelector('#lightbox')?.classList.contains('is-open')", 'fresh share detail')
    external = cdp.eval(read)
    record('fresh share link does not inherit local query', external,
           external['size'] == 24 and not external['q'] and external['entry'] == before['entry'])


def check_picker(cdp, base, fresh, record):
    script = r"""(()=>{
   localStorage.setItem('fadian-search-scope','site');
   const raw=fetch; window.waiting={}; window.reads={};window.gate=MODE;window.released=false;
   window.releaseAll=()=>{released=true;Object.values(waiting).forEach(f=>f())};
   window.fetch=async(...args)=>{
    const url=String(args[0]);
    if(url.includes('/data/codexes.json')){const src=await (await raw(...args)).json();return Response.json([...src,{id:'c',title:'Fixture c',entryCount:1}].map(meta=>({...meta,type:'codex',cover:'/fixture.svg'})))}
    const id=/\/data\/([abc])\.json/.exec(url)?.[1];
    if(!id)return raw(...args);
    reads[id]=(reads[id]||0)+1;
    if(gate!=='fly' && (id==='b'||id==='c')&&!released) await new Promise(r=>waiting[id]=r);
    if(id==='c'&&gate==='error')return new Response('unavailable',{status:503});
    return id==='c'? Response.json({id:'c',title:'Fixture c',type:'codex',entries:[{id:'c-1',title:'Cat c',tags:'cat',images:[{path:'/fixture.svg'}],path:['Group']}]}) :raw(...args)
   };
 })()"""
    choose = """(async()=>{
    const {state:s}=await import('/assets/app/state.js');
    const ui=await import('/assets/app/codex-ui.js'), $=key=>document.getElementById(key), wait=ms=>new Promise(r=>setTimeout(r,ms));
    let flights=0;
    if(gate==='fly'){localStorage.setItem('fadian-motion','on');document.documentElement.classList.remove('motion-off')}
    new MutationObserver(changes=>{for(const change of changes)for(const n of change.addedNodes)if(n.classList?.contains('cover-flight'))flights++}).observe(document.body,{childList:true,subtree:true});
    $('codexBtn').click();
    await wait(100);
    const next=gate==='first'?'a':'c', item=$('codexMenu').querySelector('.codex-item[data-id="'+next+'"]');
    const before={book:s.codex?.id,sel:$('codexSelect').value,title:$('codexBtnText').textContent};
    if(!item)return {error:'no item',menu:$('codexMenu').innerText.slice(0,160),reads};
    const pic=item.querySelector('.ci-cover img');
    if(pic){pic.src='/fixture.svg';await pic.decode();pic.classList.add('is-loaded')}
    item.click();await wait(40);
    if(['cancel','draft'].includes(gate)){
       if(gate==='draft'){
         $('search').value='dog';$('search').dispatchEvent(new Event('input',{bubbles:true}));await wait(270)
       }
       ui.closeCodexPicker();await wait(60)
    }
    releaseAll();
    const end=performance.now()+3500;
    while (performance.now()<end && (!s.codex || (gate==='draft' ? s.list.length!==24 : !s.list.length)
      || (['accept','fly'].includes(gate) && s.codex.id!=='c') || document.querySelector('#masonry[inert],.cover-flight'))) await wait(50);
    await wait(100);
    return {before,flights,reads,book:s.codex?.id||'',sel:$('codexSelect').value,menu:$('codexMenu').hidden,search:s.query,input:$('search').value,
      shown:s.list.length,url:location.search,route:history.state?.route?.codex,loading:$('loading').textContent,stale:!!document.querySelector('#masonry[inert],.cover-flight')};
  })()"""
    for mode, expected in [('fly', 'c'), ('first', 'a'), ('cancel', 'b'), ('draft', 'b'), ('accept', 'c'), ('error', 'b')]:
        fresh()
        with before_page(cdp, script.replace('MODE', json.dumps(mode))):
            navigate(cdp, base + '?c=b')
            ready = "document.querySelectorAll('.card').length" if mode == 'fly' else (
                "typeof window.waiting?.b==='function' && typeof document.querySelector('#codexBtn')?.onclick==='function'")
            wait_for(cdp, ready, 'picker available')
            if mode == 'fly':
                cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
            d = cdp.eval(choose, timeout=10)
            view = 'site-search' if mode == 'draft' else expected
            record('initial picker ' + mode, d, d.get('book') == view and d.get('sel') == d.get('route') == expected
                   and bool(d['shown']) and not d['stale'] and (mode != 'fly' or d['flights'] == 1)
                   and (mode != 'draft' or (d['search'] == d['input'] == 'dog' and d['shown'] == 24 and 'scope=site' in d['url'])))


def check_locked(cdp, base, fresh, seed_favorites, record):
    fresh()
    seed_favorites()
    with before_page(cdp, """(()=>{
   localStorage.removeItem('fadian-nsfw-ok');
   const raw=fetch;
   window.fetch=async(...args)=>{const v=await raw(...args);
     if(!String(args[0]).includes('/data/codexes.json'))return v;
     const books=await v.json();books.find(b=>b.id==='b').nsfw=true;return Response.json(books)};
 })()"""):
        for mode, path, count in [('site', '?c=b&scope=site&q=cat', 12), ('favorites', '?c=b&fav=1', 1),
                                  ('plain', '?c=b&entry=a-1', 24)]:
            navigate(cdp, base + path)
            wait_for(cdp, "!!history.state?.route && !!document.querySelector('.card')", 'locked landing')
            d = cdp.eval("""(async()=>{
    const {state:s}=await import('/assets/app/state.js');await new Promise(r=>setTimeout(r,400));
    return {book:s.browseCodex?.id,scope:s.siteSearchView?'site':s.favoritesView?'favorites':'plain',
     ids:s.list.map(e=>e.id),q:s.query,url:location.search,entry:s.lightbox?.entry?.id||''};
   })()""")
            record('locked book fallback ' + mode, d, d['book'] == 'a' and d['scope'] == mode and len(d['ids']) == count
                   and not d['entry'] and all(x.startswith('a-') for x in d['ids']))


def check_slow(cdp, fresh, record):
    script = """(async()=>{
    const type=ACTION, ui=await import('/assets/app/codex-ui.js'),nav=(await import('/assets/app/view-navigation.js')).viewNavigation;
    const field=document.getElementById('search'),delay=ms=>new Promise(r=>nativeTimer(r,ms));
    const view=()=>({book:s.codex?.id,path:s.activePath,entry:s.lightbox.entry?.id||'',query:s.query,field:field.value,
       history:history.state.route.codex,managed:history.state.route.entry,q:history.state.route.q,dir:history.state.route.path,loading:bh.isRestoringHistory()});
    const load=fetch;
    let go, ready;
    const gate=new Promise(resolve=>go=resolve),started=new Promise(resolve=>ready=resolve);
    window.fetch=async(...args)=>{if(String(args[0]).includes('/data/b.json')){ready();await gate}return load(...args)};
    const restore=type.startsWith('forward');
    s.searchScope='codex';
    r.syncUrlState({historyMode:'replace',saveBrowse:false});
    let task;
    if(restore){
      bh.commitHistoryRoute({mode:'push',transition:'route',route:{...r.captureAtlasRoute(),codex:'b'}});
      await pop();await delay(100);
      await forward();
    }else task=app.loadCodex('b',{transition:'route',userSwitch:true});
    if(!await Promise.race([started.then(()=>true),delay(2200).then(()=>false)]))return {error:'no pending request',before:view()};
    const before=view();
    if(type.endsWith('path'))ui.selectPath(['Group'],document.createElement('div'));
    else if(type.endsWith('detail'))lb.openLightbox(s.list[1],0,null,{allowEmpty:true,historyMode:'push'});
    else if(type.endsWith('dog')){field.value='dog';field.dispatchEvent(new Event('input',{bubbles:true}));await delay(400)}
    else if(type.endsWith('composition')){field.dispatchEvent(new CompositionEvent('compositionstart'));field.value='未完成'}
    else if(type.endsWith('draft')){field.value='title:';field.dispatchEvent(new Event('input',{bubbles:true}));await delay(360)}
    const during=view();
    go();await task;
    const end=performance.now()+2200;
    while((nav.pending || bh.isRestoringHistory()) && performance.now()<end)await new Promise(requestAnimationFrame);
    await delay(300);
    return {before,during,after:view()};
 })()"""
    for prefix in ('forward', 'switch'):
        for choice in ('none', 'path', 'detail', 'dog', 'draft', 'composition'):
            fresh()
            d = cdp.eval(script.replace('ACTION', json.dumps(prefix + choice)), timeout=10)
            expected = 'b' if choice == 'none' else 'a'
            a = d.get('after', {})
            ok = bool(a) and not a['loading'] and a['history'] == a['book'] == expected
            if ok and choice == 'path':
                ok = a['dir'] == a['path'] == ['Group']
            if ok and choice == 'detail':
                ok = a['managed'] == a['entry'] == 'a-1'
            if ok and choice == 'dog':
                ok = a['q'] == a['query'] == a['field'] == 'dog'
            if ok and choice in ('draft', 'composition'):
                ok = a['field'] == ('title:' if choice == 'draft' else '未完成')
            record('slow ' + prefix + ' then ' + choice, d, ok)


def check_first_drafts(cdp, base, fresh, seed_favorites, record):
    fresh()
    seed_favorites()
    with before_page(cdp, """(()=>{
      const raw=fetch;window.started=false;
      const first=new Promise(resolve=>window.resumeSource=resolve);
      window.fetch=async(...args)=>{
        if(String(args[0]).includes('/data/a.json')){window.started=true;await first}
        return raw(...args);
      };
    })()"""):
        for compose in (True, False):
            navigate(cdp, base + '?c=a')
            wait_for(cdp, "window.started && !!document.querySelector('#onlyFav').onchange", 'first book pending')
            d = cdp.eval("""(async()=>{
              const {state:s}=await import('/assets/app/state.js');
              const field=document.getElementById('search'),compose=""" + json.dumps(compose) + """;
              document.getElementById('onlyFav').click();
              field.focus();
              if(compose)field.dispatchEvent(new CompositionEvent('compositionstart'));
              field.value=compose?'正在输入':'title:';
              field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:compose}));
              const before=field.value;
              resumeSource();
              const end=performance.now()+3500;
              while(!s.favoritesView && performance.now()<end)await new Promise(requestAnimationFrame);
              await new Promise(resolve=>setTimeout(resolve,250));
              return {before,after:field.value,query:s.query,favorites:s.favoritesView,route:history.state?.route?.favorites};
            })()""")
            record('initial favorites takeover ' + ('composition' if compose else 'draft'), d,
                   d['before'] == d['after'] and d['favorites'] and d.get('route') and not d['query'])


def check_intro_handoff(cdp, base, record):
    # 用真实开场和合成开头包，把首书停在书头预排与原子接管之间。
    setup = """(()=>{
      localStorage.removeItem('fadian-motion');
      localStorage.setItem('fadian-search-scope','codex');
      const raw=fetch;
      window.fetch=async (input,...rest)=>{
        if(!String(input?.url||input).includes('/data/heads/a.json'))return raw(input,...rest);
        const {entries,...book}=await (await raw('/data/a.json')).json();
        const tier={members:[0,1,2,3],visible:24,hidden:0,tree:[{name:'Group',count:24,children:[]}]};
        return Response.json({headSchema:1,id:'a',book,entries:entries.slice(0,4),tiers:{safe:tier,nsfw:tier,r18g:tier}});
      };
      const post=scheduler.postTask.bind(scheduler);
      scheduler.postTask=(fn,options)=>{
        if(window.releaseIntro||!document.getElementById('codexBanner')?.inert)return post(fn,options);
        return new Promise(resolve=>window.releaseIntro=()=>resolve(fn()));
      };
      window.loadedBooks=[];
      document.addEventListener('codex:loaded',e=>loadedBooks.push(e.detail.codex.id));
    })()"""
    cdp.command('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 2, 'mobile': True})
    cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
    try:
        with before_page(cdp, setup):
            for action in ('skip', 'switch', 'search', 'compose', 'clear'):
                navigate(cdp, base + '?c=a')
                wait_for(cdp, '!!window.releaseIntro', 'intro header staged')
                value = cdp.eval("""(async action=>{
                  const {state:s}=await import('/assets/app/state.js'), $=id=>document.getElementById(id);
                  const next=()=>new Promise(requestAnimationFrame), wait=async ok=>{
                    const end=performance.now()+4000;while(!ok()&&performance.now()<end)await next();
                  };
                  const staged=!s.codex&&!s.list.length&&!loadedBooks.length&&$('codexBanner').inert&&$('chipRail').inert;
                  window.dispatchEvent(new KeyboardEvent('keydown',{key:'Shift'}));
                  await next();
                  const placeholder=el=>el.inert&&el.offsetHeight>0&&getComputedStyle(el,'::before').content==='""'&&
                    [...el.children].every(child=>getComputedStyle(child).display==='none');
                  const covered=!$('introStage')&&!$('skeletonGrid').hidden&&$('skeletonGrid').getBoundingClientRect().height>0&&
                    placeholder($('codexBanner'))&&placeholder($('chipRail'));
                  const field=$('search'),type=(text,isComposing=false)=>{
                    field.value=text;field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing}));
                  };
                  if(action==='switch'){
                    $('codexBtn').click();
                    $('codexMenu').querySelector('.codex-item[data-id="b"]').click();
                    await wait(()=>s.codex?.id==='b');
                  }else if(action!=='skip'){
                    $('mobileSearchBtn').click();await next();
                    if(action==='compose'){
                      field.dispatchEvent(new CompositionEvent('compositionstart'));type('拼音',true);
                    }else{
                      type('dog');field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
                      if(action==='clear')$('searchClear').click();
                      else type('cat');
                      await new Promise(r=>setTimeout(r,240));
                    }
                  }
                  releaseIntro();
                  await (await import('/assets/app.js')).init();
                  await wait(()=>s.codex&&!s.codex._head);
                  const composed=action!=='compose'||(field.value==='拼音'&&!s.query);
                  if(action==='compose'){
                    field.value='cat';field.dispatchEvent(new CompositionEvent('compositionend'));
                  }
                  const searching=action==='search'||action==='compose';
                  await wait(()=>!s.codex?._head&&s.list.length===(searching?12:24)&&$('skeletonGrid').hidden);
                  return {staged,covered,composed,book:s.codex?.id,route:history.state?.route?.codex,
                    loaded:[...new Set(loadedBooks)],draft:field.value,query:s.query,urlQuery:history.state?.route?.q,size:s.list.length,
                    mounted:!!$('masonry').querySelector('.card')&&$('skeletonGrid').hidden,
                    unlocked:!$('chipRail').inert&&!$('codexBanner').inert&&!$('masonry').inert,
                    identity:$('codexBanner').dataset.identity,complete:!s.codex?._head};
                })(""" + json.dumps(action) + """)""")
                book = 'b' if action == 'switch' else 'a'
                query = 'cat' if action in ('search', 'compose') else ''
                record('intro handoff ' + action, value, value == {
                    'staged': True, 'covered': True, 'composed': True, 'book': book, 'route': book,
                    'loaded': [book], 'draft': query, 'query': query, 'urlQuery': query, 'size': 12 if query else 24,
                    'mounted': True, 'unlocked': True, 'identity': book, 'complete': True,
                })
    finally:
        cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'reduce'}]})


def check_mobile_first_search(cdp, setup, seed_favorites, record):
    for action in ('scope', 'repeat', 'composition', 'draft'):
        setup(mobile=True)
        seed_favorites()
        # 完整回放已有多份跨文档历史。纯脚本 click 没有用户激活，本机 Chrome 会在栈满时
        # 裁掉新收藏夹的父记录。先用浏览器键盘进入页面，保留原历史与两次返回的全部断言。
        for kind in ('keyDown', 'keyUp'):
            cdp.command('Input.dispatchKeyEvent', {'type': kind, 'key': 'Tab', 'code': 'Tab', 'windowsVirtualKeyCode': 9})
        if not cdp.eval('navigator.userActivation.hasBeenActive'):
            raise RuntimeError('mobile history fixture did not receive browser input')
        d = cdp.eval("""(async()=>{
          window.setTimeout=nativeTimer;
          const action=""" + json.dumps(action) + """;
          const {encodePathCode}=await import('/assets/app/path-code.js');
          const $=id=>document.getElementById(id), next=()=>new Promise(requestAnimationFrame);
          const wait=async ok=>{const end=performance.now()+3500;while(!ok()&&performance.now()<end)await next()};
          const input=$('search'),control=$('searchScopeBtn');
          await app.openFavoritesView({transition:'none',urlState:{favorites:true,codex:'a',
            folderCode:encodePathCode(['Saved']),favSource:'b',favSort:'title',scope:'codex'}});
          const check=()=>({q:s.query,site:s.siteSearchView,scope:control.dataset.scope,folder:s.favFolder,
              size:s.list.length,route:history.state.route.siteSearch,url:location.search,id:history.state.id,
              layers:history.state.layers.map(l=>l.id),restoring:bh.isRestoringHistory()});
          const before=check();
          $('mobileSearchBtn').click();
          const length=history.length,id=history.state.id,url=location.search;
          input.value='dog';
          input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
          // 同一轮事件内改范围或中断，不先等待第一次搜索落地。
          if(action==='composition'||action==='draft'){
            if(action==='draft')app.applyFilter({transition:'blocking',updatingSources:true});
            const compose=action==='composition';
            if(compose)input.dispatchEvent(new CompositionEvent('compositionstart'));
            input.value=compose?'正在输入':'title:';
            input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:compose}));
            await new Promise(resolve=>nativeTimer(resolve,300));
            const shown=s.list.length,saved=h.currentBrowseSnapshot().q;
            app.applyFilter({transition:'none'});
            return {same:id===history.state.id&&url===location.search,extra:history.length-length,shown,saved,
              typed:input.value,query:s.query,q:history.state.route.q,rows:s.list.length};
          }
          for(let i=0;i<(action==='repeat'?3:1);i++)control.click();
          await wait(()=>s.siteSearchView && !s.codex._siteSearchPendingSources && history.state.route.siteSearch);
          const result=check();
          await pop();await next();await wait(()=>!bh.isRestoringHistory());const close=check();
          await pop();await next();await wait(()=>!bh.isRestoringHistory());const back=check();
          return {before,result,close,back};
        })()""", timeout=15)
        if action in ('draft', 'composition'):
            ok = (d['same'] and not d['extra'] and not d['q'] and not d['query'] and not d['saved']
                  and d['shown'] == d['rows'] == 2 and d['typed'] == ('title:' if action == 'draft' else '正在输入'))
        else:
            ok = all(x['site'] and x['scope'] == 'site' and x['size'] == 24 and x['route']
                     and 'scope=site' in x['url'] and 'fd=' not in x['url'] and 'fav=' not in x['url']
                     for x in (d['result'], d['close']))
            last = d['back']
            ok = (ok and d['result']['layers'] == ['mobile-search'] and not d['close']['layers']
                  and last['id'] == d['before']['id'] and last['folder'] == 'folder-42' and last['size'] == 2 and not last['site'])
        record('mobile first search ' + action, d, ok)
        if action in ('draft', 'composition'):
            # 此时搜索层仍打开，直接切回桌面会触发异步 history.back()，与下一次导航竞争。
            # 在原有草稿断言之后完成一次真实返回，不重试新页面。
            wait_for(cdp, "history.state.layers.at(-1)?.id === 'mobile-search'", 'mobile search layer')
            cdp.eval('pop()')
            wait_for(cdp, """!bh.isRestoringHistory() && !document.body.classList.contains('search-mode')
                && !history.state.layers.some(layer => layer.id === 'mobile-search')""", 'mobile search closed')


def check_duplicate(cdp, base, fresh, record):
    fresh()
    with before_page(cdp, r"""(()=>{
  const raw=fetch;
  window.fetch=async(...a)=>{
    const result=await raw(...a);
    if(!/\/data\/b\.json/.test(String(a[0])))return result;
    const book=await result.json();
    Object.assign(book.entries[1],{id:'a-1',title:'Cat duplicate B'});
    return Response.json(book)
  }
 })()"""):
        for mode in ('site', 'favorites'):
            navigate(cdp, base + '?c=a')
            wait_for(cdp, "document.querySelectorAll('.card').length>0", 'landing')
            before = cdp.eval("""(async()=>{
    const {state:s}=await import('/assets/app/state.js'),app=await import('/assets/app.js'),h=await import('/assets/app/history.js');
    const lb=await import('/assets/app/lightbox.js'), bh=await import('/assets/app/browser-history.js');
    const store=await import('/assets/app/favorites-library-store.js'), core=await import('/assets/app/favorites-library-core.js');
    const settle=async()=>{const end=performance.now()+2000;while(bh.isRestoringHistory() && performance.now()<end)await new Promise(requestAnimationFrame)};
    const step=async move=>{await new Promise(done=>{addEventListener('popstate',done,{once:true});history[move]()});await settle()};
    if(""" + json.dumps(mode == 'favorites') + """){
      await store.commitLibrary(doc=>{for (const key of ['a:a-1','b:a-1'])core.addLibraryItem(doc,key,{codexes:s.codexes})});
      await app.openFavoritesView({waitForSources:true,transition:'none',urlState:{codex:'a',favorites:true,q:'cat'}});
    } else await app.openSiteSearchView({transition:'none',urlState:{codex:'a',scope:'site',q:'cat'}});
    const matches=s.list.filter(e=>e.id==='a-1'),sources=matches.map(e=>e._srcCodexId);
    if(matches.length!==2)return {sources,error:'missing duplicate',ids:s.list.map(e=>e.id)};
    const target=matches[1], pick=()=>({source:s.lightbox?.entry?._srcCodexId,title:document.title,route:history.state.route.entrySource});
    lb.openLightbox(target,0,null,{allowEmpty:true,historyMode:'push'});
    const start=pick(), snapshot=h.currentBrowseSnapshot();
    await step('back');const closed=!s.lightbox.entry;
    await step('forward');const forward=pick();
    await step('back');await h.resumeLastBrowse({snapshot});const resume=pick();
    return {sources,start,closed,forward,resume,saved:snapshot.entrySource,url:location.search,id:history.state.id}
  })()""", timeout=12)
            if 'error' in before:
                record(mode + ' duplicate source fixture', before, False)
                continue
            reload(cdp)
            wait_for(cdp, "document.querySelectorAll('.card').length>0", 'reload')
            after = cdp.eval("""(async()=>{const {state:s}=await import('/assets/app/state.js');
    const end=performance.now()+2500;
    while(!s.lightbox.entry&&performance.now()<end)await new Promise(requestAnimationFrame);
    return {source:s.lightbox?.entry?._srcCodexId,title:document.title,route:history.state.route?.entrySource,id:history.state.id}
  })()""")
            wanted = before['sources'][1]
            contexts = [before['start'], before['forward'], before['resume'], after]
            record(mode + ' detail origin across Forward, resume and reload', {'before': before, 'after': after},
                   before['closed'] and before.get('saved') == wanted and 'entrySource' not in before['url']
                   and before['id'] == after['id'] and all(x.get('source') == x.get('route') == wanted
                   and x['title'] == before['start']['title'] for x in contexts))

"""收藏夹 V2 的真实浏览器回归；仅在独立浏览器配置与回环预览上运行。"""
from __future__ import annotations

import argparse
import json
import os
import traceback
from pathlib import Path
from urllib.parse import urlsplit

import verify_ui as ui

ROOT = Path(__file__).resolve().parents[1]


def run(base, out, cdp):
    results = []
    ui.disable_motion(cdp)
    ui.install_error_capture(cdp)
    ui.navigate(cdp, base + '?c=suozhang')
    ui.wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'source cards')

    def modules(page=cdp):
        page.eval("""(async()=>{window.qa={}; for(const [name,file] of Object.entries({
          app:'../app.js',state:'state.js',core:'favorites-library-core.js',store:'favorites-library-store.js',
          view:'favorites-view.js',fav:'favorites.js',blocking:'content-blocking.js',history:'browser-history.js',
          codex:'fav-codex.js',masonry:'masonry.js',access:'access.js',copy:'copy.js',lightbox:'lightbox.js',data:'data.js'})) qa[name]=await import('/assets/app/'+file);
          qa.s=qa.state.state;
          qa.waitFor=async(condition,label,timeout=6000)=>{
            const until=performance.now()+timeout;
            while(performance.now()<until){if(condition())return;await new Promise(r=>setTimeout(r,25));}
            throw new Error('Timed out: '+label);
          };
          qa.createFromOrganize=async(name)=>{
            document.querySelector('#favoritesOrganizeCreate').click();
            await qa.waitFor(()=>document.querySelector('#favoritesDialog').classList.contains('show'),'name dialog opens');
            document.querySelector('#favoritesFolderName').value=name;
            document.querySelector('#favoritesDialog form').requestSubmit();
            await qa.waitFor(()=>qa.store.librarySnapshot().folders.some(f=>f.name===name),'folder committed: '+name);
            await qa.waitFor(()=>document.querySelector('#favoritesDialog').hidden,'name dialog finishes closing');
            const organize=document.querySelector('#favoritesOrganize');
            if(!organize.classList.contains('show')||organize.inert)throw new Error('parent organizer must remain interactive');
            return qa.store.librarySnapshot().folders.find(f=>f.name===name).id;
          };
          qa.closeOrganize=async()=>{
            [...document.querySelectorAll('#favoritesOrganize .favorites-dialog-footer button')].find(button=>button.textContent==='完成').click();
            await qa.waitFor(()=>document.querySelector('#favoritesOrganize').hidden,'organizer finishes closing');
          };
          return true;})()""")

    modules()
    keys = cdp.eval("qa.s.codex.entries.filter(e=>e.image||e.images?.length).slice(0,12).map(e=>'suozhang:'+e.id)")
    cdp.eval("localStorage.removeItem('fadian-favs-v2'); localStorage.setItem('fadian-favs',JSON.stringify(" + json.dumps(keys) + ")); true")
    ui.navigate(cdp, base + '?c=suozhang&fav=1&p=legacy')
    ui.wait_for(cdp, "document.querySelectorAll('.favorite-library-card').length >= 5", 'favorite cards', timeout=20)
    modules()

    def test(name, script):
        def check():
            value = cdp.eval('(async()=>{const assert=(v,m)=>{if(!v)throw new Error(m)};' + script + '})()', timeout=25)
            ui.check_no_errors(cdp)
            return value
        ui.run_check(results, name, check)
        if not results[-1]['ok']:
            ui.screenshot(cdp, out, 'failure')
            ui.write_report(out, base, results)
            raise ui.CheckFailed(name)

    test('migration and folder shell', """
      const d=qa.store.librarySnapshot();
      assert(d.items.length===12 && d.items.every(i=>i.addedAt===null),'migration exact');
      assert(d.memberships.length===0,'migration unclassified');
      assert(d.presetsSeeded===1 && d.folders.map(f=>f.name).join()==='角色,画风,动作,场景,素材参考','preset folders seeded once');
      assert(!new URL(location.href).searchParams.has('p'),'old directory route removed');
      assert(getComputedStyle(document.querySelector('#tree')).display==='none','old tree hidden');
      assert(document.querySelector('#favoritesHeader h1').textContent==='全部','folder header');
      return {items:d.items.length,rows:document.querySelectorAll('.favorites-folder-row').length};
    """)
    test('create and join atomically through organize panel', """
      qa.first=qa.fav.favKey(qa.s.list[0]);
      document.querySelector('.favorite-organize-button').click();
      await qa.waitFor(()=>document.querySelector('#favoritesOrganize').classList.contains('show'),'organize opens');
      assert(!document.querySelector('#favoritesOrganize').inert,'organize interactive');
      await qa.waitFor(()=>document.querySelector('#favoritesOrganize.show #favoritesOrganizeList'),'lazy organizer mounted');
      assert(document.querySelectorAll('#favoritesOrganize [data-quick-pick]').length===5,'five folder shortcuts');
      document.querySelector('#favoritesOrganize .favorite-pick-more').click();
      qa.folderA=await qa.createFromOrganize('画风参考');
      let d=qa.store.librarySnapshot();
      assert(d.memberships.some(m=>m.itemKey===qa.first&&m.folderId===qa.folderA),'atomic join');
      qa.folderB=await qa.createFromOrganize('角色与服装');
      d=qa.store.librarySnapshot();
      assert(d.items.length===12&&d.memberships.length===2,'multiple folders one item');
      assert(qa.view.countVisible(d.items.map(i=>i.key))===12,'all count');
      const rows=[...document.querySelectorAll('.favorites-organize-row')];
      assert(rows.length===d.folders.length,'all preset and user folders present');
      const selected=rows.filter(r=>r.getAttribute('aria-checked')==='true').map(r=>r.dataset.folderCheck);
      assert(selected.length===2 && selected.includes(qa.folderA) && selected.includes(qa.folderB),'both new folders selected');
      assert(rows.every(r=>r.getAttribute('aria-checked')===String(selected.includes(r.dataset.folderCheck))),'presets remain unchecked');
      await qa.closeOrganize();
      return {folders:d.folders.length,memberships:d.memberships.length};
    """)
    test('membership badge height and batch move undo', """
      await new Promise(r=>setTimeout(r,300));
      let card=[...document.querySelectorAll('.card')].find(c=>c.dataset.favoriteKey===qa.first);
      assert(card.querySelectorAll('.favorite-folder-badge').length===2,'two badges');
      const before=card.style.height;
      Object.defineProperty(window,'innerHeight',{value:innerHeight-50,configurable:true}); window.dispatchEvent(new Event('resize'));
      await new Promise(r=>setTimeout(r,650));
      assert(card.style.height===before,'height-only resize stable');
      delete window.innerHeight;
      document.querySelector('[data-folder-id="'+qa.folderA+'"] .favorites-folder-open').click();
      await new Promise(r=>setTimeout(r,220));
      assert(qa.s.list.length===1,'folder filter');
      document.querySelector('.favorites-selection-toggle').click();
      assert(document.querySelector('.favorites-selection-toggle').textContent==='完成整理','selection toggle active');
      document.querySelector('.card').click();
      assert(qa.s.favSelected.size===1 && !qa.s.lightbox.entry,'selection capture');
      [...document.querySelectorAll('#favoritesBatchBar button')].find(b=>b.textContent==='移出本夹').click();
      await new Promise(r=>setTimeout(r,250));
      let d=qa.store.librarySnapshot();
      assert(d.items.length===12&&d.memberships.length===1&&d.memberships[0].folderId===qa.folderB,'move keeps item and other folder');
      document.querySelector('#toast .toast-action').click();
      await new Promise(r=>setTimeout(r,250));
      assert(qa.store.librarySnapshot().memberships.length===2,'move undo');
      [...document.querySelectorAll('#favoritesBatchBar button')].find(b=>b.textContent==='完成').click();
      await new Promise(r=>setTimeout(r,180)); return {height:before};
    """)
    test('delete folder undo keeps all favorites', """
      document.querySelector('[data-folder-id="'+qa.folderA+'"] .favorites-folder-more').click();
      [...document.querySelectorAll('#favoritesMenu button')].find(b=>b.textContent==='删除收藏夹').click();
      [...document.querySelectorAll('#favoritesDialog button')].find(b=>b.textContent==='删除收藏夹').click();
      await qa.waitFor(()=>document.querySelector('#favoritesDialog').hidden,'delete dialog finishes closing');
      assert(qa.store.librarySnapshot().items.length===12,'delete kept favorites');
      assert(!qa.store.librarySnapshot().folders.some(f=>f.id===qa.folderA),'folder deleted');
      document.querySelector('#toast .toast-action').click(); await new Promise(r=>setTimeout(r,220));
      assert(qa.store.librarySnapshot().folders.some(f=>f.id===qa.folderA),'folder undo');
      return true;
    """)
    test('single favorite undo and quota failure are truthful', """
      let entry=qa.s.list[0]; const key=qa.fav.favKey(entry);
      await qa.fav.toggleFav(entry); const undo=document.querySelector('#toast .toast-action');
      assert(undo?.textContent==='撤销'&&!qa.s.favs.has(key),'remove committed');
      undo.click(); await new Promise(r=>setTimeout(r,250));
      assert(qa.s.favs.has(key)&&qa.s.list.some(e=>qa.fav.favKey(e)===key),'undo rebuild includes entry');
      const set=Storage.prototype.setItem; const bytes=localStorage.getItem('fadian-favs-v2');
      Storage.prototype.setItem=function(k,v){if(k==='fadian-favs-v2')throw new DOMException('full','QuotaExceededError'); return set.call(this,k,v)};
      let result; try{result=await qa.fav.toggleFav(entry);}finally{Storage.prototype.setItem=set;}
      assert(!result.ok&&result.reason==='quota'&&qa.s.favs.has(key),'quota keeps state');
      assert(localStorage.getItem('fadian-favs-v2')===bytes,'quota keeps disk');
      assert(document.querySelector('#toast').textContent.includes('浏览器存储已满'),'quota truthful toast');
      return {reason:result.reason};
    """)
    test('personal blocking and all count agree', """
      const e=qa.s.list[0],key=qa.fav.favKey(e);
      assert((await qa.blocking.hideContentEntry(e)).ok,'hide committed');
      qa.app.applyFilter({transition:'none'});
      assert(!qa.s.list.some(i=>qa.fav.favKey(i)===key),'blocked absent');
      assert(qa.view.countVisible(qa.store.librarySnapshot().items.map(i=>i.key))===11,'blocked count');
      assert(document.querySelector('[data-folder-id=""] .favorites-count').textContent==='11','rail count');
      assert((await qa.blocking.restoreContentEntry(key)).ok,'restore committed');
      qa.app.applyFilter({transition:'none'});
      assert(qa.view.countVisible(qa.store.librarySnapshot().items.map(i=>i.key))===12,'restored count');
      return true;
    """)
    ui.screenshot(cdp, out, 'desktop-folders')

    # 第二页使用同一隔离 profile，真实 storage 事件和 Web Locks，无手动派发替身事件。
    target = cdp.command('Target.createTarget', {'url': base + '?c=suozhang&fav=1'})['targetId']
    port_pages = ui.http_json(run.debug_base + '/json/list')
    peer = ui.CDP(next(p['webSocketDebuggerUrl'] for p in port_pages if p['id'] == target))
    try:
        ui.wait_for(peer, "document.querySelectorAll('.favorite-library-card').length>0", 'peer cards', timeout=20)
        modules(peer)
        peer.command('Runtime.evaluate', {'expression': "window.peerTx=qa.store.commitLibrary(d=>qa.core.createFolder(d,'并发乙'))"})
        local_tx = cdp.eval("qa.store.commitLibrary(d=>qa.core.createFolder(d,'并发甲'))")
        peer_tx = peer.eval('window.peerTx')
        print('Cross-tab transactions: '+json.dumps({'local':local_tx,'peer':peer_tx}, ensure_ascii=False), flush=True)
        if not local_tx.get('ok') or not peer_tx.get('ok'):
            raise ui.CheckFailed('Cross-tab write failed')
        ui.wait_for(cdp, "qa.store.librarySnapshot().folders.some(f=>f.name==='并发乙')", 'peer write visible')
        ui.wait_for(peer, "qa.store.librarySnapshot().folders.some(f=>f.name==='并发甲')", 'local write visible')
        test('two tabs retain both writes and refresh UI', """
          assert(document.querySelector('#favoritesRail').textContent.includes('并发乙'),'remote rail refreshed');
          return {names:qa.store.librarySnapshot().folders.map(f=>f.name)};
        """)
    finally:
        peer.close()
        cdp.command('Target.closeTarget', {'targetId': target})

    test('same-page cloud removal and restore update stars and cards without navigation', """
      const first = document.querySelector('.favorite-library-card[data-favorite-key]');
      const key = first.dataset.favoriteKey;
      const before = qa.store.librarySnapshot();
      const remaining = qa.s.list.length - 1;
      const clicked = first.querySelector('.fav-btn');
      const other = [...document.querySelectorAll('.favorite-library-card')].find(node => node !== first);
      const saved = await qa.store.commitLibrary(doc => qa.core.removeLibraryItems(doc, [key]), {source:'cloud'});
      assert(saved.ok && !qa.s.favs.has(key), 'cloud removal persisted');
      assert(!clicked.classList.contains('on') && clicked.getAttribute('aria-label')==='收藏', 'old button updated immediately');
      await qa.waitFor(()=>qa.s.list.length===remaining && !first.isConnected,'cloud removal reaches the wall');
      assert(other.isConnected, 'unaffected card stays mounted');
      const restored = await qa.store.commitLibrary(doc => Object.assign(doc, structuredClone(before)), {source:'cloud'});
      assert(restored.ok, 'cloud restore committed');
      await qa.waitFor(()=>qa.s.list.length===remaining+1 &&
        [...document.querySelectorAll('.favorite-library-card')].some(n=>n.dataset.favoriteKey===key&&n.querySelector('.fav-btn.on')),
        'same-page cloud restore shows the starred card');
      return true;
    """)

    books = ['nai45_community_pack','nai5_community_pack','artist_nai45_personal','suozhang','artist_nai5_personal','kisegaeningyou','jiegou_yuandian']
    fixture = []
    for i, name in enumerate(books):
        data = json.loads((ROOT/'site'/'data'/f'{name}.json').read_text(encoding='utf-8'))
        fixture.extend(name+':'+e['id'] for e in data['entries'][:58 if i == 0 else 57])
    cdp.eval("localStorage.removeItem('fadian-favs-v2');localStorage.setItem('fadian-favs',JSON.stringify("+json.dumps(fixture)+"));localStorage.setItem('fadian-nsfw-ok','1');true")
    ui.navigate(cdp, base+'?c=suozhang&fav=1')
    ui.wait_for(cdp, "document.querySelectorAll('.favorite-library-card').length>0", '400 favorite wall', timeout=30)
    modules()
    test('400 favorite performance baseline and stable migrated order', r"""
      assert(qa.s.favs.size===400,'400 fixture');
      const order=qa.s.list.map(qa.fav.favKey); assert(JSON.stringify(order)===JSON.stringify([...order].sort()),'stable migrated key order');
      const timings=[];for(let i=0;i<9;i++){let t=performance.now();await qa.codex.buildFavoritesCodex();timings.push(performance.now()-t);}
      timings.sort((a,b)=>a-b);
      const resources=performance.getEntriesByType('resource').filter(r=>/data\/(nai45_community_pack|nai5_community_pack|artist_nai45_personal|suozhang|artist_nai5_personal|kisegaeningyou|jiegou_yuandian)\.json/.test(r.name));
      const result={items:qa.s.favs.size,visible:qa.s.list.length,warmMedianMs:timings[4],decodedBytes:resources.reduce((n,r)=>n+r.decodedBodySize,0),resources:resources.map(r=>({name:r.name.split('/').pop(),bytes:r.decodedBodySize}))};
      sessionStorage.setItem('qa-favorite-order',JSON.stringify(order));return result;
    """)
    for index in range(2):
        ui.navigate(cdp, base+'?c=suozhang&fav=1')
        ui.wait_for(cdp, "document.querySelectorAll('.favorite-library-card').length>0", 'stable refresh', timeout=30)
        modules()
        test('migrated order survives refresh '+str(index+1), "assert(JSON.stringify(qa.s.list.map(qa.fav.favKey))===sessionStorage.getItem('qa-favorite-order'),'refresh stable');return true;")

    def rail_gestures():
        try:
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 1, 'mobile': True})
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled': True})
            cdp.eval("window.scrollTo(0,0); document.getElementById('favoritesSources').scrollLeft=0")
            ui.settle(cdp, 460)
            point = cdp.eval("""(() => {
              const rail=document.querySelector('#favoritesSources'),r=rail.getBoundingClientRect();
              return {x:r.x+r.width*.8,y:r.y+r.height/2,overflow:rail.scrollWidth-rail.clientWidth};
            })()""")
            if point['overflow'] < 180:
                raise ui.CheckFailed('source rail needs multiple books: '+str(point))
            x, y = point['x'], point['y']
            cdp.command('Input.dispatchMouseEvent', {'type':'mouseWheel','x':x,'y':y,'deltaX':0,'deltaY':96})
            ui.wait_for(cdp, "document.querySelector('#favoritesSources').scrollLeft>50 && scrollY===0", 'wheel scrolls sources without scrolling the page')
            cdp.eval("document.querySelector('#favoritesSources').scrollLeft=0")
            ui.settle(cdp, 100)
            cdp.command('Input.dispatchTouchEvent', {'type':'touchStart', 'touchPoints':[{'x':x, 'y':y}]})
            for step in range(1, 10):
                cdp.command('Input.dispatchTouchEvent', {'type':'touchMove','touchPoints':[{'x':x-18*step,'y':y}]})
            cdp.command('Input.dispatchTouchEvent', {'type':'touchEnd','touchPoints':[]})
            ui.wait_for(cdp, "document.querySelector('#favoritesSources').scrollLeft>80 && !qa.s.favSource", 'finger swipe without selecting a source')
            return point
        finally:
            cdp.command('Emulation.setTouchEmulationEnabled', {'enabled': False})
            cdp.command('Emulation.clearDeviceMetricsOverride')
            ui.settle(cdp, 360)
    ui.run_check(results, 'favorite source rail wheel and touch', rail_gestures)
    if not results[-1]['ok']:
        ui.screenshot(cdp, out, 'rail-failure')
        ui.write_report(out, base, results)
        raise ui.CheckFailed('favorite source gestures')
    test('shared sort control changes ordering and restores stable migrated order', """
      const choose=async(value)=>{
        const control=document.querySelector('.favorites-sort.ui-select');
        assert(control&&!control.querySelector('select'),'shared custom sort control');
        control.querySelector('.ui-select-button').click();
        assert(!control.querySelector('[role="listbox"]').hidden,'sort list opens');
        control.querySelector('[role="option"][data-value="'+value+'"]').click();
        await qa.waitFor(()=>qa.s.favSort===value,'sort value '+value);
        const current=document.querySelector('.favorites-sort.ui-select');
        assert(current.querySelector('[role="listbox"]').hidden,'sort list closes');
        assert(current.querySelector('[role="option"][data-value="'+value+'"]').getAttribute('aria-selected')==='true','sort selection feedback');
      };
      await choose('title');
      const titles=qa.s.list.map(e=>String(e.title||''));
      assert(titles.every((title,i)=>!i||titles[i-1].localeCompare(title,'zh-CN')<=0),'titles ordered');
      await choose('oldest');
      assert(JSON.stringify(qa.s.list.map(qa.fav.favKey))===sessionStorage.getItem('qa-favorite-order'),'unknown dates keep stable order');
      await choose('recent');
      assert(JSON.stringify(qa.s.list.map(qa.fav.favKey))===sessionStorage.getItem('qa-favorite-order'),'recent restores stable order');
      return {items:qa.s.list.length,sort:qa.s.favSort};
    """)
    # 图包词条在收藏墙里沿用来源册的「点卡看图」；只有选择模式才拦下主点击。
    test('pack favorite keeps view-on-click and selection intercepts controls', """
      qa.s.favSource='nai45_community_pack';qa.app.applyFilter({transition:'none'});
      assert(qa.s.list.length>0&&qa.s.list[0]._srcType==='pack','pack fixture');
      let copied=0,opened=0;
      qa.masonry.setMasonryActions({copyEntry:()=>copied++,openLightbox:()=>opened++});
      try{
        document.querySelector('.card').click(); assert(opened===1&&copied===0,'favorite pack main click opens image');
        document.querySelector('.favorites-selection-toggle').click();
        document.querySelector('.card .fav-btn').click();
        assert(opened===1&&copied===0&&qa.s.favSelected.size===1,'selection stops star and open');
      }finally{qa.masonry.setMasonryActions({copyEntry:qa.copy.copyEntry,openLightbox:qa.lightbox.openLightbox});}
      await qa.waitFor(()=>document.querySelector('#favoritesBatchBar [data-fav-batch="完成"]'),'lazy batch actions mounted');
      [...document.querySelectorAll('#favoritesBatchBar button')].find(b=>b.textContent==='完成').click();
      await new Promise(r=>setTimeout(r,200));qa.s.favSource='';qa.app.applyFilter({transition:'none'});return true;
    """)
    test('permission counts agree across rail header and organizer', """
      qa.s.allowNsfw=true;
      const adultBook=await qa.data.fetchCodex(qa.s.codexes.find(c=>c.id==='suozhang_r18'));
      const adult=adultBook.entries.find(e=>(e.image||e.images?.length)&&!e.path.some(p=>/R18G|重口/i.test(p)));
      assert(adult,'real restricted fixture');
      await qa.store.commitLibrary(d=>qa.core.addLibraryItem(d,'suozhang_r18:'+adult.id,{codexes:qa.s.codexes}));
      await qa.app.openFavoritesView({historyMode:'replace',transition:'none'});
      const all=qa.s.codex.entries.map(qa.fav.favKey);
      const outcome=await qa.store.commitLibrary(d=>{const f=qa.core.createFolder(d,'计数核验');qa.core.setFolderMembership(d,all,f.id,true);return f.id;});
      qa.s.allowNsfw=false;qa.s.favFolder=outcome.result;qa.app.applyFilter({transition:'none'});
      const expected=qa.s.codex.entries.filter(e=>!qa.access.isEntryAccessBlocked(e)&&!qa.blocking.isContentBlocked(e)).length;
      assert(expected<all.length,'fixture must actually contain permission-hidden content');
      assert(expected===qa.s.list.length,'permission list');
      assert(qa.view.countVisible(all)===expected,'permission helper');
      assert(document.querySelector('[data-folder-id="'+outcome.result+'"] .favorites-count').textContent===String(expected),'permission folder count');
      assert(document.querySelector('#favoritesHeader .favorites-count').textContent===expected+' 项','permission header count');
      await qa.view.openOrganize([qa.fav.favKey(qa.s.list[0])]);
      const row=document.querySelector('[data-folder-check="'+outcome.result+'"]');
      assert(row.querySelector('.favorites-count').textContent===String(expected),'permission organize count');
      return {stored:all.length,visible:expected};
    """)
    test('organize from atlas toast keeps live folder counts after writes', """
      await qa.closeOrganize();
      await qa.app.loadCodex('suozhang',{historyMode:'replace',transition:'none'});
      const entry=qa.s.codex.entries.find(e=>!qa.fav.isFav(e)); assert(entry,'new atlas favorite fixture');
      await qa.fav.toggleFav(entry);
      document.querySelector('#toast .toast-action').click();
      await qa.waitFor(()=>document.querySelector('#favoritesOrganize').classList.contains('show'),'toast organize opens');
      await qa.createFromOrganize('图鉴整理核验');
      const folder=qa.store.librarySnapshot().folders.find(f=>f.name==='图鉴整理核验');
      const row=document.querySelector('[data-folder-check="'+folder.id+'"]');
      assert(row?.querySelector('.favorites-count').textContent==='1','new membership keeps visible count');
      assert([...document.querySelectorAll('.favorites-organize-row .favorites-count')].some(n=>Number(n.textContent)>=400),'other folder count preserved');
      return {count:row.querySelector('.favorites-count').textContent};
    """)
    test('actual browser quota rejects new favorite without changing star or data', """
      await qa.closeOrganize();
      const entry=qa.s.codex.entries.find(e=>!qa.fav.isFav(e)); assert(entry,'unstarred fixture');
      const key=qa.fav.favKey(entry),bytes=localStorage.getItem('fadian-favs-v2');
      const button=document.createElement('button'); button.textContent='☆';
      const filler='qa-favorites-quota-fill'; let low=0,high=8*1024*1024;
      try {
        while(low<high){
          const size=Math.ceil((low+high)/2);
          try{localStorage.setItem(filler,'x'.repeat(size));low=size;}
          catch(error){if(error.name!=='QuotaExceededError')throw error;high=size-1;}
        }
        localStorage.setItem(filler,'x'.repeat(low));
        const outcome=await qa.fav.toggleFav(entry,button);
        assert(!outcome.ok&&outcome.reason==='quota','real quota must reject add');
        assert(!qa.s.favs.has(key)&&!qa.fav.isFav(entry),'failed add stays absent');
        assert(button.textContent==='☆'&&!button.classList.contains('on'),'failed add keeps star');
        assert(localStorage.getItem('fadian-favs-v2')===bytes,'failed add keeps disk');
        assert(document.querySelector('#toast').textContent.includes('浏览器存储已满'),'failure feedback');
        return {fillerCodeUnits:low,reason:outcome.reason};
      } finally { localStorage.removeItem(filler); }
    """)
    test('permission removal clears an atlas organizer and a pending folder creation', """
      const target=qa.store.librarySnapshot().items.find(item=>item.key.startsWith('suozhang_r18:'));
      assert(target&&!qa.s.favoritesView,'ordinary book and a restricted favorite required');
      qa.s.allowNsfw=true;
      await qa.view.openOrganize([target.key]);
      const layer=document.querySelector('#favoritesOrganize');
      const name=document.querySelector('#favoritesOrganizeSubtitle');
      assert(layer.classList.contains('show')&&name.textContent,'organizer fixture is visible');
      document.querySelector('#favoritesOrganizeCreate').click();
      const dialog=document.querySelector('#favoritesDialog');
      const form=dialog.querySelector('form');
      assert(!!form&&dialog.classList.contains('show'),'new folder is open');
      const stored=localStorage.getItem('fadian-favs-v2');
      window.dispatchEvent(new StorageEvent('storage',{key:'fadian-nsfw-ok',newValue:'0',storageArea:localStorage}));
      assert(!qa.s.allowNsfw&&!name.textContent&&!layer.querySelector('img[src]'),'revoke clears sensitive DOM synchronously');
      assert(!layer.classList.contains('show')&&!dialog.classList.contains('show')&&!form.isConnected,'stale controls removed');
      await qa.waitFor(()=>!['favoritesDialog','favoritesOrganize'].includes(qa.history.topHistoryLayerId()),'expired layers discarded');
      assert(localStorage.getItem('fadian-favs-v2')===stored,'permission change must not change the library');
      return true;
    """)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True, help='工作区预览配置中的回环地址')
    parser.add_argument('--out-dir', default=str(ROOT/'output'/'favorites-v2-validation'/'integration'))
    args = parser.parse_args()
    preview_url = urlsplit(args.base_url)
    if preview_url.scheme != 'http' or preview_url.hostname not in ('localhost', '127.0.0.1') or preview_url.username or preview_url.password:
        parser.error('只允许回环预览地址')
    out = Path(args.out_dir).resolve(); out.mkdir(parents=True, exist_ok=True)
    preview = chrome = cdp = None
    try:
        preview = ui.start_preview(args.base_url)
        port = ui.find_free_port(); run.debug_base = f'http://127.0.0.1:{port}'
        chrome = ui.start_chrome(out, port)
        cdp = ui.CDP(ui.page_ws_url(port))
        results = run(args.base_url.rstrip('/')+'/', out, cdp)
        ui.write_report(out, args.base_url, results)
        print('PASS: '+str(len(results))+' browser checks')
        return 0
    except Exception:
        (out/'fatal.txt').write_text(traceback.format_exc(), encoding='utf-8')
        print(traceback.format_exc())
        return 1
    finally:
        if cdp: cdp.close()
        if chrome: chrome.terminate()
        if preview: preview.terminate()


if __name__ == '__main__':
    raise SystemExit(main())

"""Runs one actual local Pages-handler return/review lifecycle in isolated Chromium."""
import argparse
import base64
import json
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from urllib.error import URLError
from urllib.request import urlopen

from verify_community_composer import png
from verify_ui import (CDP, ROOT, find_free_port, find_chrome, page_ws_url, navigate,
                       install_error_capture, disable_motion, wait_for, check_no_errors, screenshot)

OUT = ROOT / 'output' / 'playwright' / 'community-return'
ARTISTS = 'artist_nai5_personal'


def return_queries(cdp, start):
    queries = []
    for event in cdp.events[start:]:
        if event.get('method') != 'Network.requestWillBeSent':
            continue
        url = urlsplit(event['params']['request']['url'])
        query = parse_qs(url.query)
        if url.path == '/api/community' and query.get('view') == ['returns']:
            queries.append(query['entryId'])
    return queries


def verify_atlas(cdp, base, out, *, dist=False):
    def read(path):
        with urlopen(base + path, timeout=20) as response:
            return json.load(response)

    def entry_route(entry_id):
        return '/?c=' + ARTISTS + '&entry=' + entry_id

    def open_artist(entry_id):
        navigate(cdp, base + entry_route(entry_id))
        wait_for(cdp, "document.querySelector('#artistProfile #communityReturnAction')?.offsetWidth > 0",
                 'V5 artist profile', timeout=40)

    def visible_tiles():
        return cdp.eval("[...document.querySelectorAll('#communityReturns [data-hub-open]')].map(b=>b.dataset.hubOpen)")

    book = read('/data/' + ARTISTS + '.json')
    styles = read('/data/artist_styles.json')
    by_id = {row['id']:row for row in book['entries']}
    publications = read('/api/community')['entries']
    sources = {}
    for row in publications:
        ref = row.get('refEntry') or {}
        if ref.get('codexId') == ARTISTS and not row.get('nsfw'):
            sources.setdefault(ref['entryId'], []).append(row['id'])
    populated = empty = None
    for artist in styles['artists']:
        ids = [ARTISTS + '_' + part for part in [artist['e'], *artist.get('x', [])]]
        safe = [key for key in ids if by_id[key].get('rating') == 'safe']
        multi = next((key for key in safe if len(by_id[key].get('images', [])) > 1), None)
        if not multi or len(safe) < 2:
            continue
        published = {item for key in safe for item in sources.get(key, [])}
        if populated is None and len(published) >= 2:
            populated = (multi, next(key for key in safe if key != multi), published)
        if empty is None and not any(key in sources for key in ids):
            empty = multi
        if populated and empty:
            break
    assert populated and empty, 'Local preview needs real multi-image artist groups with populated and empty results'
    current, sibling, published = populated
    combo = next(key for key, row in by_id.items() if row['path'][0] == '画风组词典' and row.get('rating') == 'safe')
    start = len(cdp.events)
    navigate(cdp, base + entry_route(combo))
    wait_for(cdp, "document.querySelector('#lightbox.is-open #lightboxTitle')?.textContent", 'V5 combination', timeout=40)
    wait_for(cdp, "document.querySelector('#communityReturnAction')?.offsetWidth && document.querySelector('#communityReturnAction').textContent.includes('画风串')",
             'V5 combination return action')
    assert not cdp.eval("document.querySelector('#communityRemixBar')?.offsetWidth")
    assert return_queries(cdp, start) == [[combo]]
    start = len(cdp.events)
    open_artist(current)
    wait_for(cdp, f"document.querySelectorAll('#communityReturns [data-hub-open]').length==={len(published)}", 'aggregated return tiles')
    assert set(visible_tiles()) == published
    assert cdp.eval("document.querySelector('#communityReturns').previousElementSibling.querySelector('[data-ap-key^=\"specimen:\"]') !== null && document.querySelector('#communityReturns').nextElementSibling.hasAttribute('data-ap-near')")
    cdp.eval("document.querySelector('#communityReturns').scrollIntoView({block:'center'})")
    screenshot(cdp, out, 'atlas-group')
    before_switch = len(cdp.events)
    cdp.eval("window.addEventListener('community:compose', e=>{window.sentRef=e.detail.refEntry;window.sentPrompt=e.detail.prompt},{capture:true,once:true})")
    cdp.eval("document.querySelector('#lightboxThumbs button:nth-of-type(2)').click()")
    wait_for(cdp, "document.querySelector('#lightboxThumbs button:nth-of-type(2)').classList.contains('active')", 'second atlas image')
    cdp.eval("document.querySelector('#communityReturnAction').click()")
    wait_for(cdp, "document.querySelector('#submitMask.show') && window.sentRef", 'second-image return composer')
    assert cdp.eval("window.sentRef.entryId") == current
    assert cdp.eval("window.sentPrompt === document.querySelector('#lightboxTags').textContent")
    cdp.eval("document.querySelector('#submitMask [data-close-submit]').click()")
    wait_for(cdp, "!document.querySelector('#submitMask.show')", 'composer closed')
    specimen = '[data-ap-key="specimen:' + sibling + '"]'
    cdp.eval("document.querySelector(" + json.dumps(specimen) + ").click()")
    wait_for(cdp, "location.pathname.endsWith(" + json.dumps('/' + sibling) + ")", 'same-artist alternate specimen')
    assert set(visible_tiles()) == published
    assert not return_queries(cdp, before_switch), 'switching within a loaded artist should reuse its request'
    queries = return_queries(cdp, start)
    assert queries and {current, sibling} <= set(queries[-1])
    # Suspend one real response after its HTTP body was received. Changing content access
    # must synchronously remove the tile and the former response must not resurrect it.
    blocked = sorted(published)[0]
    cdp.eval("""(()=>{
      const request=window.fetch;
      window.fetch=async function(...args){
        const response=await request.apply(this,args);
        if(!String(args[0]).includes('view=returns')) return response;
        window.fetch=request;
        const parse=response.json.bind(response);
        response.json=async()=>{
          const body=await parse();
          await new Promise(resolve=>{window.releaseReturn=resolve});
          return body;
        };
        return response;
      };
      document.dispatchEvent(new CustomEvent('community:updated'));
    })()""")
    wait_for(cdp, "typeof window.releaseReturn==='function'", 'delayed return response')
    key = cdp.eval("""(async()=>{
      const api=await import('/assets/app/content-blocking.js');
      const result=await api.hideContentEntry({id:""" + json.dumps(blocked) + """, _srcCodexId:'community'});
      return result.key;
    })()""")
    def publish_storage():
        # 合并版与测试导入的源码模块各有自己的内存状态，用真实的跨标签通知同步。
        if dist:
            cdp.eval("""(async()=>{
              const {BLOCKING_STORAGE_KEY:key}=await import('/assets/app/content-blocking-core.js');
              window.dispatchEvent(new StorageEvent('storage',{key,storageArea:localStorage,newValue:localStorage.getItem(key)}));
            })()""")
    publish_storage()
    assert key and blocked not in visible_tiles()
    cdp.eval("window.releaseReturn()")
    wait_for(cdp, f"document.querySelectorAll('#communityReturns [data-hub-open]').length==={len(published) - 1}", 'filtered returns')
    assert blocked not in visible_tiles()
    cdp.eval("(async()=>{const m=await import('/assets/app/content-blocking.js');await m.restoreContentEntry(" + json.dumps(key) + ")})()")
    publish_storage()
    wait_for(cdp, f"document.querySelectorAll('#communityReturns [data-hub-open]').length==={len(published)}", 'restored return tile')
    open_artist(empty)
    wait_for(cdp, "performance.getEntriesByType('resource').some(r=>r.name.includes('view=returns'))", 'empty result completed')
    assert not visible_tiles()
    assert cdp.eval("document.querySelector('#communityReturns .section-label').hidden && document.querySelector('#communityReturns .artist-strip').hidden")
    cdp.eval("document.querySelector('#communityReturns').scrollIntoView({block:'center'})")
    screenshot(cdp, out, 'atlas-empty')
    # An older client may already have published a return under a former atlas book/entry ID.
    ordinary = read('/data/qianteng.json')
    original = next(row for row in ordinary['entries'] if row['id'].startswith('qianteng-') and not row.get('nsfw') and not row.get('rating'))
    alias = next(meta for meta in read('/data/codexes.json') if meta['id'] == 'qianteng')['aliases'][0]
    legacy_ref = dict(codexId=alias, entryId=alias + original['id'][len('qianteng'):])
    legacy_post = cdp.eval("""(async () => {
      const form=new FormData();
      form.set('requestKey',crypto.randomUUID());
      form.set('consent','1'); form.set('title','历史来源验收'); form.set('prompt','rain, cityscape');
      form.set('refEntry',JSON.stringify(""" + json.dumps(legacy_ref) + """));
      const img=await (await fetch('/demo/return.png')).blob();
      form.set('images',img,'legacy.png');
      const submitted=await fetch('/api/submit',{method:'POST',body:form});
      const result=await submitted.json();
      if(!submitted.ok) throw Error(result.error || 'local submit failed');
      const list=await (await fetch('/api/admin/community?status=pending',{headers:{Authorization:'Bearer community-demo'}})).json();
      const expectedReviewVersion=list.items.find(item=>item.id===result.id)?.reviewVersion;
      if(!expectedReviewVersion) throw Error('missing review version');
      const approval=await fetch('/api/admin/community/approve',{
        method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer community-demo'},
        body:JSON.stringify({id:result.id,expectedReviewVersion})});
      if(!approval.ok) throw Error('local approval failed');
      return result.id;
    })()""")
    start = len(cdp.events)
    navigate(cdp, base + '/?c=community&entry=' + legacy_post)
    wait_for(cdp, "document.querySelector('#communityDetailSource a')?.textContent.includes(" + json.dumps(original['title']) + ")",
             'former ordinary book and entry IDs resolved', timeout=20)
    cdp.eval("document.querySelector('#communityDetailSource a').click()")
    wait_for(cdp, "document.querySelector('#lightbox.is-open #lightboxTitle')?.textContent===" + json.dumps(original['title']), 'original ordinary entry')
    assert not cdp.eval("Boolean(document.querySelector('#communityReturnAction')?.offsetWidth || document.querySelector('#communityRemixBar')?.offsetWidth)")
    assert not return_queries(cdp, start)
    check_no_errors(cdp)
    report = dict(bookEntries=len(by_id), group=by_id[current]['tags'], initial=current, sibling=sibling,
                  imageCount=len(by_id[current]['images']), requests=queries, returnCount=len(published),
                  emptyArtist=by_id[empty]['tags'], combination=combo, blockedDuringRefresh=blocked,
                  legacySource=legacy_ref, resolvedSource=original['id'])
    (out / 'atlas.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')
    print('PASS local V5 atlas: combination, grouped returns, per-image composer, sibling switch and empty group')


def verify_works(cdp, base, out):
    """Only runs against the private loopback server created below."""
    assert base.startswith('http://127.0.0.1:')
    def wait(expr, label):
        wait_for(cdp, expr, label, timeout=15)

    def click(selector):
        query = 'document.querySelector(' + json.dumps(selector) + ')'
        wait(f'Boolean({query} && !{query}.disabled)', selector)
        cdp.eval(query + '.click()')

    def visit(item=''):
        navigate(cdp, base + '/?c=community' + ('&entry=' + item if item else ''))
        wait("!!document.querySelector('#communityHubNav [data-my-submissions-open]')", 'community ready')

    def approve(key):
        result = cdp.eval("""(async id => {
          const list=await (await fetch('/api/admin/community?status=pending',{headers:{Authorization:'Bearer community-demo'}})).json();
          const expectedReviewVersion=list.items.find(item=>item.id===id)?.reviewVersion;
          if(!expectedReviewVersion) throw Error('missing review version');
          const res=await fetch('/api/admin/community/approve',{method:'POST',
            headers:{'content-type':'application/json',Authorization:'Bearer community-demo'},
            body:JSON.stringify({id,expectedReviewVersion})});
          return res.ok || await res.text();
        })(""" + json.dumps(key) + ")")
        assert result is True, result

    def fields(value):
        cdp.eval("""(value => {
          for(const [s,text] of [['#subPrompt',value],['#subTitle','返图测试 · 新稿']]){
            const el=document.querySelector(s);el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));
          }
        })(""" + json.dumps(value) + ")")

    visit()
    with urlopen(base + '/demo/garden.png', timeout=5) as response:
        demo = response.read()
    assert demo.startswith(b'\x89PNG')
    (out / 'garden.png').write_bytes(demo)
    wait("!!document.querySelector('.hub-card-links [data-hub-related]')", 'demo return credit')
    assert not cdp.eval("""!!document.querySelector('[data-hub-peer], .hub-peer-overview, [data-hub-filter="sort"][data-value="returns"], [data-hub-filter="sort"][data-value="peers"]')""")
    screenshot(cdp, out, 'works-gallery')
    click('[data-open-submit]')
    wait("!!document.querySelector('#submitMask.show #subDrop')", 'demo draft')
    cdp.eval("""(async () => {
      const d = new DataTransfer();
      d.items.add(new File([await (await fetch('/demo/garden.png')).blob()], 'garden.png', {type:'image/png'}));
      document.querySelector('#subDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));
    })()""")
    wait("document.querySelector('.return-suggestion')?.innerText.includes('温室清晨')", 'sample matches on drop')
    screenshot(cdp, out, 'works-demo')
    click('[data-return-yes]')
    wait("document.querySelector('.return-chip')?.innerText.includes('温室清晨')", 'accept suggestion')
    check_no_errors(cdp)
    visit()
    prompt = ', '.join(f'landscape{i}' for i in range(50))
    seed = cdp.eval("""(async prompt => {
      const body=new FormData();
      body.set('title','返图测试 · 来源');body.set('consent','1');body.set('requestKey',crypto.randomUUID());
      body.set('prompt',prompt);body.set('negative','noise 1');
      body.set('characterPrompts',JSON.stringify([{label:'char1',prompt:'first',negative:'first uc'},
        {label:'char2',prompt:'',negative:'second uc'}]));
      body.append('images',await (await fetch('/demo/return.png')).blob(),'demo.png');
      return await (await fetch('/api/submit',{method:'POST',body})).json();
    })(""" + json.dumps(prompt) + ")")
    assert seed.get('ok'), seed.get('error')
    source = seed['id']
    approve(source)
    visit(source)
    wait("document.querySelector('#communityRemixBtn')?.offsetWidth > 0", 'remix entry')
    click('#communityRemixBtn')
    wait("document.querySelector('#subContext')?.innerText.includes('返图')", 'preselected source')
    visit()
    click('[data-open-submit]')
    wait("!!document.querySelector('#submitMask.show #subDrop')", 'new draft')
    file = json.dumps(base64.b64encode(png(1)).decode())
    cdp.eval("""(()=>{const d=new DataTransfer();
      d.items.add(new File([Uint8Array.from(atob(""" + file + """),c=>c.charCodeAt(0))],'test.png',{type:'image/png'}));
      document.querySelector('#subDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));
    })()""")
    wait("document.querySelector('#subPrompt')?.value.includes('landscape 1')", 'metadata decoded')
    fields(prompt)
    wait("document.querySelector('[data-return-yes]')?.innerText==='添加为返图'", 'word candidate')
    assert cdp.eval("document.querySelector('[data-return-no]').innerText==='没有参考'")
    screenshot(cdp, out, 'works-question')
    click('[data-return-no]')
    fields(prompt + ', skyline')
    cdp.eval('new Promise(resolve=>setTimeout(()=>resolve(true),400))')
    assert not cdp.eval("!!document.querySelector('[data-return-yes]')")
    fields(prompt)
    click('#submitMask [data-return-open]')
    wait("!!document.querySelector('dialog[open] .return-option')", 'manual picker')
    cdp.eval("""(()=>{const box=document.querySelector('dialog[open] input');box.value='返图测试 · 来源';
                box.dispatchEvent(new Event('input',{bubbles:true}));})()""")
    wait("document.querySelectorAll('dialog[open] .return-option').length===1", 'find source')
    click('dialog[open] .return-option')
    click('dialog[open] [data-return-save]')
    wait("document.querySelector('#submitMask .return-chip')?.innerText.includes('返图测试 · 来源')", 'selected source')
    click('#subConsent')
    click('#subGo')
    wait("document.querySelector('#subSuccess')?.hidden===false", 'submitted return')
    child = cdp.eval("""Object.keys(localStorage).find(k=>k.startsWith('fadian-community-owner-v1:'))?.split(':')[1]""")
    assert child and child != source
    approve(child)
    visit(child)
    wait(f"!!document.querySelector('#communityRelatedLinks [data-hub-related=\"{source}\"]')", 'return to source')
    click(f'#communityRelatedLinks [data-hub-related="{source}"]')
    wait(f"!!document.querySelector('#hubRelatedReturns [data-hub-related=\"{child}\"]')", 'source to return')
    wait(f"!!document.querySelector('#hubRelatedPeers [data-hub-related=\"{child}\"]')", 'parallel link independent')
    screenshot(cdp, out, 'works-detail')
    # Switch between two independent guest receipts in this temporary profile.
    cdp.eval("""(([child,seed])=>{
      const key='fadian-community-owner-v1:';
      sessionStorage.setItem('child-receipt',localStorage.getItem(key+child));localStorage.removeItem(key+child);
      localStorage.setItem(key+seed.id,JSON.stringify({id:seed.id,ownerToken:seed.ownerToken,createdAt:Date.now(),title:'返图测试 · 来源'}));
    })(""" + json.dumps([child, seed]) + ")")
    visit()
    click('#communityHubNav [data-my-submissions-open]')
    wait("!!document.querySelector('.msb-returns .is-unread')", 'unread return in my submissions')
    click('.msb-returns-toggle')
    wait("document.querySelector('.msb-return-title')?.innerText.includes('返图测试 · 新稿')", 'inbox')
    screenshot(cdp, out, 'works-notification')
    click('.msb-returns-read')
    wait("!document.querySelector('.msb-returns .is-unread')", 'mark read')
    cdp.eval("""(([child,source])=>{
      const key='fadian-community-owner-v1:';localStorage.removeItem(key+source);
      localStorage.setItem(key+child,sessionStorage.getItem('child-receipt'));
    })(""" + json.dumps([child, source]) + ")")
    visit()
    click('#communityHubNav [data-my-submissions-open]')
    click(f'.msb-card[data-ms-drawer="{child}"]')
    click('[data-owner-action=edit]')
    click('#submitMask.show .return-chip button')
    click('#submitMask.show #subGo')
    wait("!document.querySelector('#submitMask.show')", 'remove source')
    visit(source)
    wait(f"!!document.querySelector('#hubRelatedPeers [data-hub-related=\"{child}\"]')", 'unlinked peer retained')
    assert not cdp.eval("!!document.querySelector('#hubRelatedReturns')")
    check_no_errors(cdp)
    print('PASS community works: match, opt-out, manual link, publish, bidirectional links, inbox, edit, independent peers')


def verify_style_display(cdp, base, out):
    """已公开返图从词条和作者页打开，收藏、分享与调回绘集仍用原 ID。"""
    def visit(path):
        navigate(cdp, base + path)

    def wait(expr, label):
        wait_for(cdp, expr, label, timeout=25)

    def click(selector):
        node = 'document.querySelector(' + json.dumps(selector) + ')'
        wait(f'{node}?.offsetWidth && !{node}.disabled', selector)
        cdp.eval(node + '.click()')

    def card(key):
        return f"[...document.querySelectorAll('#masonry .card')].some(node=>node._entry?.id==='{key}')"

    def has(title):
        return 'document.querySelector("#lightbox.is-open #lightboxTitle")?.textContent.includes(' + json.dumps(title) + ')'

    def display(flag):
        return cdp.eval("""(async returnOnly=>{
          const id='""" + simple + """';
          const headers={Authorization:'Bearer community-demo','Content-Type':'application/json'};
          const list=await (await fetch('/api/admin/community?status=approved',{headers})).json();
          const expectedReviewVersion=list.items.find(entry=>entry.id===id)?.reviewVersion;
          if(!expectedReviewVersion)throw Error('missing review version');
          const res=await fetch('/api/admin/community/update',{method:'POST',headers,
            body:JSON.stringify({id,status:'approved',expectedReviewVersion,edits:{returnOnly}})});
          if(!res.ok) throw Error(await res.text());
          return (await res.json()).item.id;
        })(""" + json.dumps(flag) + ')')

    trial, simple, creative = ['c0de0008-0000-4000-8000-' + str(i).zfill(12) for i in range(1, 4)]
    visit('/?c=community')
    wait(card(creative), 'creative work in gallery')
    wait(card(simple), 'added pose in gallery without a separate review')
    assert not cdp.eval(card(trial))
    # 简单动作正常展示。演示手动调整展示范围，原配方不能调回绘集。
    assert cdp.eval("""(async ([simple,trial])=>{
      const headers={Authorization:'Bearer community-demo','Content-Type':'application/json'};
      const read=async id=>(await (await fetch('/api/admin/v2/submission?id='+id,{headers})).json()).item;
      const change=async (action,item,edits)=>fetch('/api/admin/v2/submissions/'+action,{headers,method:'POST',
        body:JSON.stringify({id:item.id,status:item.status,expectedReviewVersion:item.reviewVersion,edits})});
      const a=await read(simple),b=await read(trial);
      if(a.status!=='approved'||a.returnOnly||!b.returnOnly||!b.styleOriginal) return false;
      if((await change('update',b,{returnOnly:false})).status!==400)return false;
      return (await change('update',a,{returnOnly:true,refEntry:a.moderation.styleReview.refEntry})).ok;
    })(""" + json.dumps([simple,trial]) + ")")
    visit('/?c=artist_nai45_personal&entry=demo45_sample')
    wait(f"""document.querySelector('#communityReturns [data-hub-open="{creative}"]')?.offsetWidth""", 'V4.5 author return')
    visit('/?c=artist_nai45_personal&entry=artist_nai45_personal_group')
    wait("document.querySelector('#communityReturnAction')?.offsetWidth && document.querySelector('#communityReturnAction').textContent.includes('画风串')", 'V4.5 group')
    click('#communityReturnAction')
    wait("document.querySelector('#submitMask.show #submitForm')?.offsetWidth", 'composer open')
    assert not cdp.eval("document.querySelector('#submitMask.show').innerText.includes('同一构图换画风')")
    visit('/?c=artist_nai5_personal&entry=artist_nai5_personal_group')
    click(f'#communityReturns [data-hub-open="{simple}"]')
    wait(has('简单动作'), 'simple return opened through style entry')
    wait("document.querySelector('#communityDetailSource a')?.innerText.includes('同款画风')", 'neutral automatic matching credit')
    click('#favoriteLightbox')
    wait("document.querySelector('#favoriteLightbox').getAttribute('aria-pressed')==='true'", 'added favorite')
    click('#communityCreditLine [data-hub-filter=author]')
    wait(card(simple) + '&&' + card(trial) + '&&' + card(creative), 'three works on creator page')
    screenshot(cdp, out, 'style-creator')
    visit('/?c=community&view=favorites')
    wait(card(simple), 'favorite on shelf')
    assert display(False) == simple
    visit('/?c=community')
    wait(card(simple), 'restored gallery card')
    assert display(True) == simple
    cdp.command('Emulation.setDeviceMetricsOverride', {'width': 375, 'height': 812, 'deviceScaleFactor': 1, 'mobile': True})
    visit('/?c=community&entry=' + simple)
    wait(has('简单动作'), 'mobile share after demotion')
    wait("document.querySelector('#favoriteLightbox').getAttribute('aria-pressed')==='true'", 'favorite survived promotion and demotion')
    click('#communityDetailSource a')
    wait(has('雨夜画风'), 'mobile back to style')
    click('#communityReturnAction')
    wait("document.querySelector('#submitMask.show #submitForm')?.offsetWidth", 'mobile composer open')
    assert not cdp.eval("document.querySelector('#submitMask.show').innerText.includes('同一构图换画风')")
    assert cdp.eval("document.querySelector('#submitForm').scrollWidth<=innerWidth")
    screenshot(cdp, out, 'style-mobile')
    check_no_errors(cdp)
    print('PASS style feed, both dictionaries, author, favorites, promotion, demotion, mobile share and composer')


def main():
    global OUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out-dir', type=Path, default=OUT)
    parser.add_argument('--atlas', action='store_true', help='check the real locally mounted V5 codex')
    parser.add_argument('--works', action='store_true', help='community work-to-work returns')
    parser.add_argument('--style', action='store_true', help='style returns and gallery visibility')
    parser.add_argument('--dist', action='store_true', help='use bundled assets')
    args = parser.parse_args()
    OUT = args.out_dir.resolve()
    OUT.mkdir(parents=True, exist_ok=True)
    port = find_free_port()
    base = f'http://127.0.0.1:{port}'
    server = subprocess.Popen(['node', str(ROOT / 'tools' / 'community_hub_preview.mjs'), '--port', str(port),
                               *(['--returns-demo'] if args.works else []),
                               *(['--style-demo'] if args.style else []),
                               *(['--atlas'] if args.atlas else ['--admin']), *(['--dist'] if args.dist else [])],
                              cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    chrome = cdp = None
    profile = TemporaryDirectory()
    try:
        for _ in range(75):
            if server.poll() is not None:
                raise RuntimeError('Preview exited before its HTTP listener started')
            try:
                with urlopen(base + '/api/community', timeout=1) as response:
                    if response.status == 200: break
            except (OSError, URLError): time.sleep(.2)
        else: raise RuntimeError('Preview did not start')
        chrome_port = find_free_port()
        chrome = subprocess.Popen([
            find_chrome(), '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
            '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--window-size=1280,720',
            f'--remote-debugging-port={chrome_port}', f'--user-data-dir={profile.name}', 'about:blank',
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        cdp = CDP(page_ws_url(chrome_port, chrome)); cdp.command('Runtime.enable')
        cdp.command('Network.enable')
        disable_motion(cdp); install_error_capture(cdp)
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
            localStorage.setItem('fadian-motion','off');localStorage.setItem('fadian-onboarding-v1-done','1');
            localStorage.setItem('fadian-dark-mode','light');"""})
        if args.style:
            verify_style_display(cdp, base, OUT)
            return
        if args.works:
            verify_works(cdp, base, OUT)
            return
        if args.atlas:
            verify_atlas(cdp, base, OUT, dist=args.dist)
            return
        def click(selector):
            q = json.dumps(selector)
            wait_for(cdp, f'Boolean(document.querySelector({q}))', selector)
            cdp.eval(f'document.querySelector({q}).click()')
        def fill(selector, value):
            cdp.eval(f"(()=>{{const el=document.querySelector({json.dumps(selector)});el.value={json.dumps(value)};el.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
        def wait(expr, name): return wait_for(cdp, expr, name)
        def visit(path): navigate(cdp, base + path)
        book = 'artist_nai5_personal'
        source_id = book + '_demo_b'
        sibling_id = book + '_demo_a'
        source = '/?c=' + book + '&entry=' + source_id
        title = '双角色回环返图'
        visit('/?c=hub_demo&entry=hub-demo-empty')
        wait("document.querySelector('#lightbox.is-open #lightboxTitle')?.textContent.includes('雾中街景')", 'ordinary detail')
        assert cdp.eval("document.querySelector('#communityReturns').hidden && document.querySelector('#communityRemixBar').hidden")
        assert not return_queries(cdp, 0)
        visit(source)
        wait("document.querySelector('#artistProfile #communityReturnAction')?.offsetWidth > 0", 'single artist return action')
        assert cdp.eval("document.querySelector('#communityReturns').previousElementSibling.querySelector('.artist-strip') !== null && document.querySelector('#communityReturns').nextElementSibling.hasAttribute('data-ap-near')")
        click('#communityReturnAction')
        wait("document.querySelector('#submitMask')?.classList.contains('show')", 'source return composer')
        assert '灵感来自' in cdp.eval("document.querySelector('#subContext').innerText")
        files = [base64.b64encode(png(index)).decode() for index in (1, 2)]
        cdp.eval("(()=>{const d=new DataTransfer();" + json.dumps(files) +
            ".forEach((s,i)=>d.items.add(new File([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],'roles'+i+'.png',{type:'image/png'})));"
            "document.querySelector('#subDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));})()")
        wait("document.querySelectorAll('.sub-preview').length === 2", 'two source PNGs')
        fill('#subTitle', title)
        click('#subConsent'); click('#subGo')
        wait("document.querySelector('#subSuccess')?.hidden===false", 'real submit')
        click('#subSuccess [data-my-submissions-open]')
        wait("Boolean(document.querySelector('.msb-card .state-pending'))", 'owner sees pending')
        item_id = cdp.eval("document.querySelector('.msb-card[data-ms-drawer]').dataset.msDrawer")
        assert item_id
        def moderate(key):
            visit('/review.html')
            wait("!document.querySelector('#login').hidden || !document.querySelector('#app').hidden", 'admin modules ready')
            if cdp.eval("!document.querySelector('#login').hidden"):
                fill('#tokenInput', 'community-demo'); click('#loginBtn')
            wait("!document.querySelector('#app').hidden", 'admin authenticated')
            click('[data-view=content]')
            row = '[data-pick-id="' + item_id + '"]'
            click(row)
            wait("document.querySelector('.detail-heading h2')?.textContent === " + json.dumps(title), 'right pending item')
            assert '已验证原图参数 2/2' in cdp.eval("document.querySelector('#detail .review-signals').innerText")
            cdp.eval("document.activeElement.blur();document.dispatchEvent(new KeyboardEvent('keydown',{key:" + json.dumps(key) + ",bubbles:true}))")
            wait('!document.querySelector(' + json.dumps(row) + ')','approval removes pending row')
            check_no_errors(cdp)
        def assert_return(visible):
            visit('/?c=' + book + '&entry=' + sibling_id)
            wait("document.querySelector('#artistProfile #communityReturnAction')?.offsetWidth > 0",'other specimen reopened')
            selector = '#communityReturns [data-hub-open="' + item_id + '"]'
            if visible:
                wait('Boolean(document.querySelector(' + json.dumps(selector) + '))','published return in source')
            else:
                url = '/api/community?view=returns&codexId=' + book + '&entryId=' + source_id + '&entryId=' + sibling_id
                payload = cdp.eval("(async()=>await (await fetch(" + json.dumps(url) + ")).json())()")
                assert not any(row.get('id') == item_id for row in payload['entries'])
                assert not cdp.eval('Boolean(document.querySelector(' + json.dumps(selector) + '))')
            return selector
        def open_mine():
            visit('/?c=community')
            click('#communityHubNav [data-my-submissions-open]')
            click(f'.msb-card[data-ms-drawer="{item_id}"]')
            wait("Boolean(document.querySelector('.msb-drawer [data-owner-action=withdraw]'))", 'current owner credential')
        moderate('f')
        posts = cdp.eval("(async()=>await (await fetch('/api/community')).json())()")
        published = next(entry for entry in posts['entries'] if entry['id'] == item_id)
        assert published['refEntry']['entryId'] == source_id
        def grade(restricted):
            status = cdp.eval("""(async()=> (await fetch('/api/admin/community/update',{
              method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer community-demo'},
              body:JSON.stringify({id:""" + json.dumps(item_id) + """,status:'approved',edits:{nsfw:""" +
                json.dumps(restricted) + """}})})).status)()""")
            assert status == 200
        grade(True)
        cdp.eval("localStorage.setItem('fadian-nsfw-ok','1')")
        # 服务端暂时下架分级作品，即使本机已解锁，也不进入返图条。
        selector = assert_return(False)
        cdp.eval("""localStorage.setItem('fadian-nsfw-ok','0');
            window.dispatchEvent(new StorageEvent('storage',{key:'fadian-nsfw-ok',oldValue:'1',newValue:'0',storageArea:localStorage}))""")
        wait("!document.querySelector(" + json.dumps(selector) + ")", 'restricted return stays hidden after access revocation')
        assert cdp.eval("document.querySelector('#artistProfile #communityReturnAction')?.offsetWidth > 0")
        grade(False)
        selector = assert_return(True)
        screenshot(cdp, OUT, 'source-return')
        click(selector)
        wait("document.querySelector('#lightboxTitle')?.innerText.includes(" + json.dumps(title) + ") || document.querySelector('#lightboxTags')?.innerText.includes('landscape 1')",'approved lightbox')
        wait("document.querySelector('#lightboxTags')?.textContent.includes('landscape 1')",'first image prompt')
        click('#lightboxThumbs button:nth-of-type(2)')
        wait("document.querySelector('#lightboxTags')?.textContent.includes('landscape 2')",'second image positive')
        assert 'noise 2' in cdp.eval("document.querySelector('#lightboxNegative').innerText")
        assert 'second uc' in cdp.eval("document.querySelector('#characterPromptsBlock').textContent")
        screenshot(cdp, OUT, 'approved-item')
        open_mine()
        click('[data-owner-action=edit]')
        wait("Boolean(document.querySelector('#submitMask.show .compose-panel.is-editing'))", 'open amendment form')
        click('#submitMask.show [aria-controls=subCommentBody]')
        fill('#subComment', '修改说明，等待审核。')
        click('#submitMask.show #subGo')
        wait("document.querySelector('.owner-revision')?.innerText.includes('修改待审核')", 'amendment goes pending')
        # 修改待审时原版继续公开。由一次性预览库中的修改审核接口放行。
        assert_return(True)
        result = cdp.eval("""(async id => {
            const base = '/api/admin/v2/amendments';
            const headers = {'Content-Type':'application/json',Authorization:'Bearer community-demo'};
            const data = await (await fetch(base, {headers})).json();
            const work = data.items.find(item => item.id === id);
            const body = JSON.stringify({id, amendmentId:work.amendment.id});
            return (await fetch(base+'/approve', {method:'POST',headers,body})).status;
        })(""" + json.dumps(item_id) + ")")
        assert result == 200
        assert_return(True)
        open_mine()
        click('[data-owner-action=withdraw]'); click('[data-owner-action=confirm-withdraw]')
        wait("document.querySelector('.my-submissions-list').innerText.includes('已撤回')",'owner withdraw')
        assert_return(False)
        check_no_errors(cdp)
        print('PASS real handlers: source return → two original PNGs → pending receipt → feature/publish → source return strip → second-image prompts → author edit → re-review → withdrawal')
    finally:
        if cdp:
            try: cdp.command('Browser.close', timeout=2)
            except (RuntimeError, OSError): pass  # Chrome may close the socket before its reply.
            cdp.close()
        if chrome:
            try: chrome.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome.terminate(); chrome.wait(timeout=10)
        server.terminate(); server.wait(timeout=10)
        profile.cleanup()


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()

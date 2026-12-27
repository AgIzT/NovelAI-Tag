"""Isolated full-app history/rail regression with synthetic loopback data only.

Own server/profile; exact origin Fetch gate plus dead proxy and CSP. Baseline
index and assets come from one named commit, never a mix with the working tree.
"""
import argparse
import hashlib
import io
import json
import re
import stat
import subprocess
import threading
import traceback
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from history_resume_scenarios import check_navigation_boundaries
from verify_ui import browser_server, CDP, disable_motion, find_chrome, find_free_port, navigate, page_ws_url, reload, wait_for
from verify_frontend_loading_recovery import asset_source
from site_shell import source_index

ROOT = Path(__file__).resolve().parents[1]


def site_source(root, commit):
    if not commit:
        def read_asset(path):
            source = asset_source(root, path)
            return source.read_bytes() if source is not None else None
        return (root / 'site/index.html').read_bytes(), read_asset

    # 固定首页和整棵依赖，包括旧版独有的文件。缺失一律返回 404，不向工作区借文件。
    # 忽略机器的自动换行设置，使记录的摘要可直接对照提交中的文件。
    raw = subprocess.check_output(
        ['git', '-c', 'core.autocrlf=false', 'archive', '--format=zip', '-0', commit, '--',
         'site/index.html', 'site/assets'], cwd=root)
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        files = {
            item.filename.removeprefix('site'): archive.read(item)
            for item in archive.infolist()
            if item.filename.startswith('site/assets/') and not item.is_dir()
            and not stat.S_ISLNK(item.external_attr >> 16)
        }
        return archive.read('site/index.html'), files.get


def fresh_output(root, raw):
    candidate = Path(raw)
    if not candidate.is_absolute():
        candidate = root / candidate
    candidate = candidate.absolute()
    if '..' in candidate.parts or not candidate.is_relative_to((root / 'output').absolute()) or candidate.exists():
        raise ValueError('Require a fresh output/ directory')
    for ancestor in [candidate, *candidate.parents]:
        try:
            info = ancestor.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise ValueError('Output ancestors cannot be symlinks or junctions')
    candidate.mkdir(parents=True)
    return candidate


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=['baseline', 'fixed'], default='fixed')
    parser.add_argument('--baseline', help='Required immutable git commit/ref with --source baseline')
    parser.add_argument('--out-dir', required=True)
    parser.add_argument('--only-views', action='store_true', help='Only exercise navigation and in-place view updates')
    args = parser.parse_args()
    if args.source == 'baseline' and (not args.baseline or args.baseline.startswith('-')):
        parser.error('--source baseline requires --baseline <git commit/ref>')
    baseline_ref = subprocess.check_output(['git', 'rev-parse', '--verify', args.baseline + '^{commit}'], cwd=ROOT, text=True).strip() if args.source == 'baseline' else ''
    try:
        out = fresh_output(ROOT, args.out_dir)
    except ValueError as error:
        parser.error(str(error))
    books = {key: {'id': key, 'title': 'Fixture ' + key, 'entries': [
        {'id': key + '-' + str(i), 'title': ('Cat ' if i % 2 else 'Dog ') + str(i), 'tags': 'cat' if i % 2 else 'dog',
         'path': ['Group'], 'images': [{'path': '/fixture.svg'}] if i else [{'path': '/fixture.svg?v=' + str(n)} for n in range(4)]}
        for i in range(24)]} for key in ['a', 'b']}
    fixtures = {'/data/codexes.json': [{'id': key, 'title': 'Fixture ' + key, 'entryCount': 24,
                                          'aliases': ['old-b'] if key == 'b' else []} for key in books],
                '/data/media.json': {}, '/data/about.json': {}, '/data/updates.json': [],
                '/data/tag_zh/core.json': {'schema': 1, 'm': {}, 'shards': []},
                **{'/data/' + key + '.json': value for key, value in books.items()}}
    encoded = {key: json.dumps(value, ensure_ascii=False).encode() for key, value in fixtures.items()}
    hashes, requests, blocked = {}, [], set()
    index, read_asset = site_source(ROOT, baseline_ref)
    hashes['site/index.html'] = hashlib.sha256(index).hexdigest()
    html = re.sub(rb'<link\b[^>]*https://[^>]*>', b'', source_index(index))
    html = html.replace(b'<head>', b'<head><base href="/">', 1)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            try:
                self.serve_path()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass  # Navigation can cancel a previous document's requests, including 404s.

        def serve_path(self):
            path = urlparse(self.path).path
            requests.append(path)
            content_type = 'application/json'
            if path == '/' or path.startswith('/share/'):
                payload, content_type = html, 'text/html; charset=utf-8'
            elif path in encoded:
                payload = encoded[path]
            elif path == '/fixture.svg':
                payload, content_type = b'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="navy"/></svg>', 'image/svg+xml'
            elif path.startswith('/assets/'):
                payload = read_asset(path)
                if payload is None:
                    self.send_error(404)
                    return
                relative = 'site/' + path.lstrip('/')
                hashes[relative] = hashlib.sha256(payload).hexdigest()
                content_type = 'text/css' if path.endswith('.css') else 'text/javascript'
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'")
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *args):
            pass

    class FixtureServer(ThreadingHTTPServer):
        # 源码版会并发读取整张模块图，连续导航时上一页的连接可能还没退出。
        request_queue_size = 128

    server = browser_server(FixtureServer, Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/'
    port = find_free_port()
    command = [find_chrome(), '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
               '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
               '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
               '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
               f'--remote-debugging-port={port}', f'--user-data-dir={out / "profile"}', '--window-size=1440,820', 'about:blank']
    log = (out / 'chrome.log').open('wb')
    chrome = subprocess.Popen(command, stdout=log, stderr=log, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    cdp = None
    checks = []
    env = {}

    def record(name, value, passed):
        checks.append({'name': name, 'status': 'PASS' if passed else 'FAIL', 'observed': value})
        print(name + ': ' + checks[-1]['status'], flush=True)

    def setup(*, mobile=False):
        cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'reduce'}]})
        # 直接用目标视口进站。载入后再缩窄会把常驻侧栏转换成额外的返回层。
        width, height = (390, 844) if mobile else (1440, 820)
        cdp.command('Emulation.setDeviceMetricsOverride', {'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': mobile})
        navigate(cdp, base + '?c=a')
        wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'fixture cards')
        attach()

    def attach():
        cdp.eval("""(async()=>{window.s=(await import('/assets/app/state.js')).state;window.h=await import('/assets/app/history.js');
          window.bh=await import('/assets/app/browser-history.js');window.app=await import('/assets/app.js');window.r=await import('/assets/app/router.js');window.lb=await import('/assets/app/lightbox.js');
          window.rail=await import('/assets/app/tag-relay-rail.js');window.modal=await import('/assets/app/modal.js');
          window.store=await import('/assets/app/favorites-library-store.js');window.core=await import('/assets/app/favorites-library-core.js');
          window.nativeTimer=window.setTimeout.bind(window);window.heldTimers=[];
          window.setTimeout=(fn,ms,...rest)=>{if(ms===120||ms===160||ms===180){heldTimers.push(()=>fn(...rest));return 0;}return nativeTimer(fn,ms,...rest)};
          window.drain=()=>{const held=heldTimers.splice(0);for(const fn of held)fn()};
          window.pop=()=>new Promise(resolve=>{addEventListener('popstate',()=>resolve(true),{once:true});history.back()});
          window.forward=()=>new Promise(resolve=>{addEventListener('popstate',()=>resolve(true),{once:true});history.forward()});return true})()""")

    def seed_favorites():
        cdp.eval("""(async()=>{const result=await store.commitLibrary(doc=>{if(!doc.folders.some(f=>f.id==='folder-42'))core.createFolder(doc,'Saved',{id:'folder-42'});
          for(const key of ['a:a-1','b:b-1','b:b-3'])core.addLibraryItem(doc,key,{codexes:s.codexes});
          core.setFolderMembership(doc,['b:b-1','b:b-3'],'folder-42',true)});if(!result.ok)throw Error('seed failed');return true})()""")

    try:
        cdp = CDP(page_ws_url(port))
        original_receive = cdp.ws.recv_text

        def receive():
            raw = original_receive()
            message = json.loads(raw)
            if message.get('method') == 'Fetch.requestPaused':
                params = message['params']
                parsed = urlparse(params['request']['url'])
                if parsed.scheme == 'http' and parsed.hostname == '127.0.0.1' and parsed.port == server.server_port:
                    cdp._send_command('Fetch.continueRequest', {'requestId': params['requestId']})
                else:
                    blocked.add(parsed.scheme + '://' + str(parsed.hostname))
                    cdp._send_command('Fetch.failRequest', {'requestId': params['requestId'], 'errorReason': 'BlockedByClient'})
            return raw

        cdp.ws.recv_text = receive
        cdp.command('Fetch.enable', {'patterns': [{'urlPattern': '*'}]})
        cdp.command('Runtime.enable')
        cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'reduce'}]})
        disable_motion(cdp)
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': "try{localStorage.setItem('fadian-onboarding-v1-done','1');localStorage.setItem('fadian-tag-relay-rail','closed')}catch(e){}"})
        env = {'browser': cdp.command('Browser.getVersion'), 'viewports': [[1440, 820], [1100, 820], [390, 844]], 'motion': 'off', 'prefersReducedMotion': True}
        if args.only_views:
            check_view_updates(cdp, setup, seed_favorites, record)
            if any(check['status'] != 'PASS' for check in checks):
                raise SystemExit(1)
            return
        setup()
        value = cdp.eval("""(async()=>{s.searchScope='codex';s.query='cat';app.applyFilter({transition:'none'});const saved=h.currentBrowseSnapshot('');
          s.query='';s.searchScope='site';app.applyFilter({transition:'none'});s.lastBrowse=saved;await h.resumeLastBrowse();
          return {scope:s.searchScope,button:document.querySelector('#searchScopeBtn').dataset.scope,site:s.siteSearchView,
            q:s.query,url:location.href,route:history.state.route,list:s.list.map(e=>e.id)}})()""")
        record('local scope agrees with control, URL and list', value, value['scope'] == 'codex' and value['button'] == 'codex' and not value['site'] and 'scope=codex' in value['url'] and len(value['list']) == 12)
        reload(cdp)
        wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'reload cards')
        value = cdp.eval("(async()=>{const s=(await import('/assets/app/state.js')).state;return {scope:s.searchScope,site:s.siteSearchView,count:s.list.length}})()")
        record('restored local search survives reload', value, value == {'scope': 'codex', 'site': False, 'count': 12})

        setup()
        value = cdp.eval("""(async()=>{s.lastBrowse=h.normalizeLastBrowse({codexId:'b',q:'cat',searchScope:'codex'});await h.resumeLastBrowse();
          return {codex:s.codex.id,scope:s.searchScope,site:s.siteSearchView,count:s.list.length,url:location.href}})()""")
        record('cross-book local scope restores list and URL', value, value['codex'] == 'b' and value['scope'] == 'codex' and not value['site'] and value['count'] == 12 and 'scope=codex' in value['url'])

        setup()
        value = cdp.eval("""(async()=>{s.activePath=['Group'];app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'replace'});
          s.lastBrowse=h.normalizeLastBrowse({codexId:'a',siteSearchView:true,q:'cat',searchScope:'site'});await h.resumeLastBrowse();
          return {scope:s.searchScope,site:s.siteSearchView,count:s.list.length,url:location.href}})()""")
        record('site search resumes from a directory', value, value['scope'] == 'site' and value['site'] and value['count'] == 24 and 'scope=site' in value['url'])

        setup()
        cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
        value = cdp.eval("""(async()=>{document.documentElement.classList.remove('motion-off');lb.openLightbox(s.codex.entries[1],0,null,{allowEmpty:true});
          await h.openRecentEntry({codexId:'b',entryId:'b-1',path:['Group']});drain();return {codex:s.codex.id,entry:s.lightbox.entry?.id,route:history.state.route}})()""")
        record('animated cross-book recent replaces the previous detail', value, value['codex'] == 'b' and value.get('entry') == 'b-1' and value['route']['entry'] == 'b-1')

        setup()
        cdp.eval("scrollTo(0,500);h.restoreBrowseScroll(500);document.activeElement?.blur();true")
        cdp.command('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': 'Home', 'code': 'Home', 'windowsVirtualKeyCode': 36})
        cdp.command('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Home', 'code': 'Home', 'windowsVirtualKeyCode': 36})
        wait_for(cdp, 'scrollY===0', 'real Home scroll')
        value = cdp.eval('(()=>{drain();return {scrollY}})()')
        record('real Home key cancels pending restore', value, value['scrollY'] == 0)

        setup()
        value = cdp.eval("""(async()=>{lb.openLightbox(s.codex.entries[0],3,null,{allowEmpty:true});const saved=h.currentBrowseSnapshot();
          lb.closeLightbox({historyMode:'none',immediate:true});s.lastBrowse=saved;await h.resumeLastBrowse();drain();
          return {saved:saved.imageIndex,index:s.lightbox.index,entry:s.lightbox.entry?.id,routeIndex:history.state.route.imageIndex}})()""")
        record('pack fourth image resumes', value, value.get('saved') == 3 and value['index'] == 3 and value['routeIndex'] == 3)

        # Saved contains cats only. A real site search must find dogs in both source books.
        for trigger, mobile in [('empty', False), ('scope', False), ('scope', True)]:
            setup(mobile=mobile)
            seed_favorites()
            value = cdp.eval("""(async()=>{
              window.setTimeout=nativeTimer;
              const {encodePathCode}=await import('/assets/app/path-code.js');
              const $=id=>document.getElementById(id), frame=()=>new Promise(requestAnimationFrame);
              const wait=async ok=>{const end=performance.now()+3500;while(!ok()&&performance.now()<end)await frame()};
              const mobile=innerWidth<600;
              await app.openFavoritesView({transition:'none',urlState:{favorites:true,codex:'a',
                folderCode:encodePathCode(['Saved']),favSource:'b',favSort:'title',scope:'codex'}});
              const parent=history.state.id, control=$('searchScopeBtn'), input=$('search');
              if(mobile)$('mobileSearchBtn').click();
              input.value='dog, title:dog, has:image';
              input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
              await wait(()=>history.state.route.q==='dog' && (mobile?history.state.layers.length===1:true));
              const action=[...$('searchStatusActions').children].find(b=>b.textContent==='切换到全站搜索');
              const before={scope:control.dataset.scope,empty:!s.list.length,offered:!!action,
                layers:history.state.layers.map(layer=>layer.id)};
              const historyLength=history.length;
              const target=""" + json.dumps(trigger) + """==='scope'?control:action;
              target?.click();
              await wait(()=>s.siteSearchView && !s.codex._siteSearchPendingSources && history.state.route.siteSearch);
              const siteQuery=location.search,params=new URLSearchParams(siteQuery);
              const site={scope:control.dataset.scope,view:s.siteSearchView,checked:$('onlyFav').checked,
                favorites:history.state.route.favorites,private:params.has('fav')||params.has('fd'),
                q:params.get('q'),f:params.getAll('f'),urlScope:params.get('scope'),input:input.value,
                books:[...new Set(s.list.map(e=>e._srcCodexId))].sort(),count:s.list.length,extra:history.length-historyLength};
              if(mobile){await pop();await frame()}
              const stable=s.siteSearchView && history.state.layers.length===0 && !document.body.classList.contains('search-mode');
              await pop();
              await wait(()=>s.favoritesView && s.list.length===2 && !s.query);
              const back={parent:history.state.id===parent,folder:s.favFolder,source:s.favSource,sort:s.favSort,
                scope:control.dataset.scope,checked:$('onlyFav').checked,input:input.value,count:s.list.length};
              await forward();
              await wait(()=>s.siteSearchView && s.list.length===24 && !bh.isRestoringHistory());
              const restored=s.siteSearchView && control.dataset.scope==='site' && input.value==='dog'
                && s.list.length===24 && location.search===siteQuery;
              return {before,site,stable,back,restored};
            })()""", timeout=15)
            record('favorites to site via ' + trigger + (' mobile' if mobile else ' desktop'), value,
                   value == {'before': {'scope': 'favorites', 'empty': True, 'offered': True, 'layers': ['mobile-search'] if mobile else []},
                             'site': {'scope': 'site', 'view': True, 'checked': False, 'favorites': False, 'private': False,
                                      'q': 'dog', 'f': ['title:dog', 'has:image'], 'urlScope': 'site', 'input': 'dog',
                                      'books': ['a', 'b'], 'count': 24, 'extra': 0}, 'stable': True, 'restored': True,
                             'back': {'parent': True, 'folder': 'folder-42', 'source': 'b', 'sort': 'title',
                                      'scope': 'favorites', 'checked': True, 'input': '', 'count': 2}})

        setup()
        seed_favorites()
        value = cdp.eval("""(async()=>{const {encodePathCode}=await import('/assets/app/path-code.js');
          await app.openFavoritesView({urlState:{favorites:true,codex:'a',folderCode:encodePathCode(['Saved']),favSource:'b',favSort:'title',scope:'codex'}});
          const saved=h.currentBrowseSnapshot('');await store.commitLibrary(doc=>core.renameFolder(doc,'folder-42','Renamed'));
          await app.loadCodex('a',{transition:'none'});s.lastBrowse=saved;await h.resumeLastBrowse();drain();
          return {folder:s.favFolder,source:s.favSource,sort:s.favSort,list:s.list.map(e=>e.id),route:history.state.route,url:location.href}})()""")
        record('favorites resume uses stable renamed folder, source and sort', value, value['folder'] == 'folder-42' and value['source'] == 'b' and value['sort'] == 'title' and len(value['list']) == 2 and bool(value['route'].get('folderCode')))

        setup()
        value = cdp.eval("""(async()=>{const events=[];addEventListener('popstate',()=>events.push({id:history.state.id,entry:history.state.route.entry}));
          await h.openRecentEntry({codexId:'a',entryId:'a-1',path:['Group']},{landOnCard:true});const before=history.state.id;
          await pop();await new Promise(requestAnimationFrame);const back={id:history.state.id,entry:s.lightbox.entry?.id||''};drain();
          return {before,back,events,final:{id:history.state.id,entry:s.lightbox.entry?.id||'',route:history.state.route}}})()""")
        record('Back prevents delayed recent detail and new history', value, not value['final']['entry'] and value['back']['id'] == value['final']['id'])

        for mode in ['recent', 'resume', 'favorites', 'site']:
            setup()
            if mode == 'favorites':
                seed_favorites()
            cdp.eval("""(()=>{s.codexCache.delete('b');const original=fetch;window.fetch=async(...args)=>{const response=await original(...args);
              if(String(args[0]).includes('/b.json'))await new Promise(resolve=>{window.releaseFetch=resolve});return response};return true})()""")
            cdp.eval("""(()=>{const mode=""" + json.dumps(mode) + """;s.lastBrowse=h.normalizeLastBrowse({codexId:mode==='recent'||mode==='resume'?'b':'a',
              entryId:'b-1',q:mode==='site'?'cat':'',favoritesView:mode==='favorites',siteSearchView:mode==='site',searchScope:mode==='site'?'site':'codex'});
              window.pendingWork=mode==='recent'?h.openRecentEntry({codexId:'b',entryId:'b-1',path:['Group']},{landOnCard:true}):h.resumeLastBrowse();return true})()""")
            wait_for(cdp, 'typeof releaseFetch === "function"', mode + ' fetch gate')
            value = cdp.eval("""(async()=>{s.searchScope='codex';s.query='dog';app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'push',entry:''});
              const newer=history.state.id;await pop();await new Promise(requestAnimationFrame);await forward();await new Promise(requestAnimationFrame);
              const before={id:history.state.id,codex:s.codex.id,q:s.query,entry:s.lightbox.entry?.id||'',url:location.href};
              releaseFetch();await pendingWork;drain();return {newer,before,after:{id:history.state.id,codex:s.codex.id,q:s.query,entry:s.lightbox.entry?.id||'',url:location.href}}})()""")
            record('pending ' + mode + ' ignores Back/Forward ABA', value, value['before'] == value['after'] and value['after']['id'] == value['newer'])

        for animated in [False, True]:
            setup()
            if animated:
                cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
                cdp.eval("document.documentElement.classList.remove('motion-off');true")
            cdp.eval("""(()=>{s.codexCache.delete('b');const original=fetch;window.fetch=async(...args)=>{const response=await original(...args);
              if(String(args[0]).includes('/b.json'))await new Promise(resolve=>{window.releaseFetch=resolve});return response};
              window.pendingWork=h.openRecentEntry({codexId:'b',entryId:'b-1',path:['Group']},{landOnCard:true});return true})()""")
            wait_for(cdp, 'typeof releaseFetch === "function"', 'modal cancellation fetch gate')
            value = cdp.eval("""(async()=>{modal.openMask(document.querySelector('#settings'));await new Promise(requestAnimationFrame);
              const snapshot=()=>({count:document.querySelectorAll('.card').length,title:document.querySelector('#codexTitle').textContent,
                banner:document.querySelector('#codexBtnText').textContent,input:document.querySelector('#search').value,url:location.href});
              const before=snapshot();releaseFetch();await pendingWork;drain();const during=snapshot();
              await pop();await new Promise(requestAnimationFrame);return {before,during,after:snapshot(),codex:s.codex.id,
                entry:s.lightbox.entry?.id||'',layers:history.state.layers}})()""")
            record('settings cancellation retains visible view, motion=' + str(animated), value, value['before']['count'] > 0 and value['before'] == value['during'] == value['after'] and value['after']['title'] == 'Fixture a' and value['codex'] == 'a' and not value['entry'] and not value['layers'])

            setup()
            if animated:
                cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
                cdp.eval("document.documentElement.classList.remove('motion-off');true")
            value = cdp.eval("""(async()=>{s.codexCache.delete('b');s.query='dog';s.searchScope='codex';document.querySelector('#search').value='dog';
              app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'replace'});
              const snapshot=()=>({count:document.querySelectorAll('.card').length,title:document.querySelector('#codexTitle').textContent,
                banner:document.querySelector('#codexBtnText').textContent,input:document.querySelector('#search').value,url:location.href,id:history.state.id});
              const before=snapshot();const original=fetch;window.fetch=(...args)=>String(args[0]).includes('/b.json')?Promise.resolve(new Response('{}',{status:503})):original(...args);
              await h.openRecentEntry({codexId:'b',entryId:'b-1',path:['Group']},{landOnCard:true});drain();
              return {before,after:snapshot(),error:document.querySelector('#loading').textContent,codex:s.codex.id}})()""")
            record('failed history view retains cards, banner, input and URL, motion=' + str(animated), value, value['before']['count'] > 0 and value['before'] == value['after'] and value['codex'] == 'a' and bool(value['error']))

        for foreground in ['lightbox', 'settings']:
            setup()
            cdp.eval("""(()=>{rail.openRelayRail(document.querySelector('#tagRelayBtn'));""" + ("lb.openLightbox(s.codex.entries[1],0,null,{allowEmpty:true});" if foreground == 'lightbox' else "modal.openMask(document.querySelector('#settings'));" ) + "return true})()")
            wait_for(cdp, "Boolean(document.activeElement.closest('#lightbox,#settings'))", 'foreground focus')
            before = cdp.eval("({id:history.state.id,focus:document.activeElement.id,layers:history.state.layers})")
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            wait_for(cdp, "matchMedia('(max-width:1240px)').matches", 'narrow viewport')
            cdp.eval('new Promise(requestAnimationFrame)')
            value = cdp.eval("({id:history.state.id,focus:document.activeElement.id,layers:history.state.layers,closed:document.querySelector('#tagRelayRail').classList.contains('closed'),preference:localStorage.getItem('fadian-tag-relay-rail')})")
            record(foreground + ' retains focus/history across narrow breakpoint', {'before': before, 'after': value}, value['id'] == before['id'] and value['focus'] == before['focus'] and value['layers'] == before['layers'] and value['closed'] and value['preference'] == 'open')
            cdp.command('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': 'Tab', 'code': 'Tab', 'windowsVirtualKeyCode': 9, 'modifiers': 8})
            cdp.command('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Tab', 'code': 'Tab', 'windowsVirtualKeyCode': 9, 'modifiers': 8})
            tab = cdp.eval("({inside:!!document.activeElement.closest('#lightbox,#settings'),focus:document.activeElement.id})")
            record(foreground + ' Shift+Tab remains in foreground', tab, tab['inside'])
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1440, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            value = cdp.eval("(async()=>{await pop();await new Promise(requestAnimationFrame);return {layers:history.state.layers,entry:s.lightbox.entry?.id||'',settings:!document.querySelector('#settings').hidden,rail:rail.isRelayRailOpen()}})()")
            record(foreground + ' first Back closes foreground without rail ghost', value, not value['layers'] and not value['entry'] and not value['settings'] and not value['rail'])
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            value = cdp.eval("(async()=>{rail.openRelayRail(document.querySelector('#tagRelayBtn'));const open={focus:document.activeElement.id,layers:history.state.layers};await pop();await new Promise(requestAnimationFrame);return {open,closed:!rail.isRelayRailOpen(),layers:history.state.layers}})()")
            record(foreground + ' later explicit rail open owns one Back layer', value, value['open']['focus'] == 'tagRelayRailClose' and len(value['open']['layers']) == 1 and value['closed'] and not value['layers'])

        for foreground in ['lightbox', 'settings']:
            setup()
            initial = cdp.eval('history.state.id')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            cdp.eval("(()=>{rail.openRelayRail(document.querySelector('#tagRelayBtn'));" + ("lb.openLightbox(s.codex.entries[1],0,null,{allowEmpty:true});" if foreground == 'lightbox' else "modal.openMask(document.querySelector('#settings'));") + "return true})()")
            wait_for(cdp, "Boolean(document.activeElement.closest('#lightbox,#settings'))", 'reverse foreground focus')
            before = cdp.eval('({id:history.state.id,focus:document.activeElement.id})')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1440, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            value = cdp.eval('({id:history.state.id,focus:document.activeElement.id,layers:history.state.layers})')
            record(foreground + ' widening retires lower rail without Back/focus change', {'before': before, 'after': value}, value['id'] == before['id'] and value['focus'] == before['focus'] and all(layer['id'] != 'tag-relay-rail' for layer in value['layers']))
            cdp.eval('pop()')
            wait_for(cdp, 'history.state.id===' + json.dumps(initial), 'retired rail Back collapse')
            value = cdp.eval("({entry:s.lightbox.entry?.id||'',settings:!document.querySelector('#settings').hidden,layers:history.state.layers,codex:s.codex.id})")
            record(foreground + ' one Back skips retired rail opening', value, not value['entry'] and not value['settings'] and not value['layers'] and value['codex'] == 'a')
            cdp.eval('forward()')
            try:
                wait_for(cdp, 'history.state.id===' + json.dumps(before['id']), 'retired rail Forward collapse', timeout=3)
            except RuntimeError:
                pass  # The failed target identity is recorded below, including on the old baseline.
            value = cdp.eval("({entry:s.lightbox.entry?.id||'',settings:!document.querySelector('#settings').hidden,layers:history.state.layers,focus:document.activeElement.id})")
            value['id'] = cdp.eval('history.state.id')
            record(foreground + ' one Forward restores foreground without retired rail', value, value['id'] == before['id'] and (bool(value['entry']) if foreground == 'lightbox' else value['settings']) and all(layer['id'] != 'tag-relay-rail' for layer in value['layers']))

        for mode in ['failed-resume', 'cancelled-resume', 'failed-recent', 'successful-resume']:
            setup()
            seed_favorites()
            cdp.eval("""(async()=>{await app.openFavoritesView({transition:'none'});s.codexCache.delete('b');
              window.controlSnapshot=()=>({onlyFav:s.favoritesView,checked:document.querySelector('#onlyFav').checked,filter:s.updateFilter,
                input:document.querySelector('#search').value,title:document.querySelector('#codexTitle').textContent,
                count:document.querySelectorAll('.card').length,route:history.state.route});window.controlsBefore=controlSnapshot();return true})()""")
            if mode in ['cancelled-resume', 'successful-resume']:
                cdp.eval("""(()=>{const original=fetch;window.fetch=async(...args)=>{const response=await original(...args);
                  if(String(args[0]).includes('/b.json'))await new Promise(resolve=>{window.releaseFetch=resolve});return response};return true})()""")
            else:
                cdp.eval("""(()=>{const original=fetch;window.fetch=(...args)=>String(args[0]).includes('/b.json')?Promise.resolve(new Response('{}',{status:503})):original(...args);return true})()""")
            cdp.eval("""(()=>{const mode=""" + json.dumps(mode) + """;s.lastBrowse=h.normalizeLastBrowse({codexId:'b',searchScope:'codex'});
              window.controlWork=mode==='failed-recent'?h.openRecentEntry({codexId:'b',entryId:'b-1'}):h.resumeLastBrowse();return true})()""")
            if mode in ['cancelled-resume', 'successful-resume']:
                wait_for(cdp, 'typeof releaseFetch === "function"', 'favorites control fetch gate')
                pending = cdp.eval('controlSnapshot()')
                if mode == 'cancelled-resume':
                    cdp.eval("modal.openMask(document.querySelector('#settings'));true")
                cdp.eval('releaseFetch();true')
            else:
                pending = None
            cdp.eval('controlWork')
            if mode == 'cancelled-resume':
                cdp.eval('pop()')
            value = cdp.eval('(()=>{drain();return {before:controlsBefore,pending:' + json.dumps(pending) + ',after:controlSnapshot(),codex:s.codex.id}})()')
            if mode == 'successful-resume':
                passed = value['before'] == value['pending'] and value['codex'] == 'b' and not value['after']['onlyFav'] and not value['after']['checked'] and not value['after']['route']['favorites']
            else:
                passed = value['before'] == value['after'] and (value['pending'] is None or value['before'] == value['pending'])
            record('favorites controls commit atomically: ' + mode, value, passed)

        for intervening_route in [False, True]:
            setup()
            initial = cdp.eval('history.state.id')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            cdp.eval("rail.openRelayRail(document.querySelector('#tagRelayBtn'));true")
            if intervening_route:
                cdp.eval("s.activePath=['Group'];app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'push',entry:''});true")
            list_id = cdp.eval('history.state.id') if intervening_route else initial
            cdp.eval('lb.openLightbox(s.codex.entries[1],0,null,{allowEmpty:true});true')
            detail_id = cdp.eval('history.state.id')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1440, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            reload(cdp)
            wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'retirement reload cards')
            attach()
            wait_for(cdp, "s.lightbox.entry?.id==='a-1'", 'detail restored after retirement reload')
            cdp.eval('pop()')
            wait_for(cdp, 'history.state.id===' + json.dumps(list_id), 'post-reload Back target')
            value = cdp.eval('({id:history.state.id,layers:history.state.layers,entry:s.lightbox.entry?.id||"",retired:history.state.retiredLayerIds||[]})')
            record('retirement survives reload and preserves real ancestor=' + str(intervening_route), value, value['id'] == list_id and not value['layers'] and not value['entry'])
            if intervening_route:
                reload(cdp)
                wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'ancestor reload cards')
                attach()
                cdp.eval('pop()')
                wait_for(cdp, 'history.state.id===' + json.dumps(initial), 'retired opener skipped after second reload')
            reload(cdp)
            wait_for(cdp, "document.querySelectorAll('.card').length > 0", 'parent reload cards')
            attach()
            cdp.eval('forward()')
            wait_for(cdp, 'history.state.id===' + json.dumps(list_id if intervening_route else detail_id), 'persisted Forward skip')
            if intervening_route:
                cdp.eval('forward()')
                wait_for(cdp, 'history.state.id===' + json.dumps(detail_id), 'Forward detail after real ancestor')
            wait_for(cdp, "s.lightbox.entry?.id==='a-1'", 'Forward restored detail')
            value = cdp.eval('({id:history.state.id,layers:history.state.layers,entry:s.lightbox.entry?.id||""})')
            record('retired opening Forward survives another reload, real ancestor=' + str(intervening_route), value, value['id'] == detail_id and not value['layers'] and value['entry'] == 'a-1')
            cdp.eval('pop()')
            wait_for(cdp, 'history.state.id===' + json.dumps(list_id), 'close restored detail before reopening rail')
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': 1100, 'height': 820, 'deviceScaleFactor': 1, 'mobile': False})
            cdp.eval('new Promise(requestAnimationFrame)')
            value = cdp.eval("(async()=>{rail.openRelayRail(document.querySelector('#tagRelayBtn'));const opened={layers:history.state.layers,focus:document.activeElement.id,retired:history.state.retiredLayerIds||[]};await pop();return {opened,id:history.state.id,layers:history.state.layers}})()")
            record('same rail id reopens after persisted retirement, real ancestor=' + str(intervening_route), value, len(value['opened']['layers']) == 1 and not value['opened']['retired'] and value['opened']['focus'] == 'tagRelayRailClose' and value['id'] == list_id and not value['layers'])

        def virtual_origin(origin):
            setup()
            seed_favorites()
            cdp.eval("""(async()=>{await store.commitLibrary(doc=>{core.addLibraryItem(doc,'b:b-0',{codexes:s.codexes});core.setFolderMembership(doc,['b:b-0'],'folder-42',true)});
              s.activePath=['Group'];app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'replace',entry:''});return true})()""")
            if origin == 'favorites':
                cdp.eval("app.openFavoritesView({transition:'none'})")
            elif origin == 'site':
                cdp.eval("app.openSiteSearchView({transition:'none',urlState:{codex:'a',scope:'site',q:'cat'}})")
            cdp.eval("""(()=>{window.virtualSnapshot=()=>({codex:s.codex.id,browse:s.browseCodex?.id||'',favorites:s.favoritesView,site:s.siteSearchView,
              onlyFav:s.favoritesView,checked:document.querySelector('#onlyFav').checked,title:document.querySelector('#codexTitle').textContent,
              input:document.querySelector('#search').value,scope:s.searchScope,returnPath:s.searchReturnPath,path:s.activePath,
              source:s.favSource,sort:s.favSort,folder:s.favFolder,url:location.href,route:history.state.route,list:s.list.map(e=>e.id),
              cards:document.querySelectorAll('.card').length});window.originalVirtual=virtualSnapshot();return true})()""")

        def hold_virtual_source(source):
            cdp.eval("""(async()=>{(await import('/assets/app/site-search.js')).invalidateSiteSearchCodex();s.codexCache.delete(""" + json.dumps(source) + """);
              const original=fetch;window.fetch=async(...args)=>{const response=await original(...args);if(String(args[0]).includes('/""" + source + """.json'))
                await new Promise(resolve=>{window.releaseVirtual=resolve});return response};return true})()""")

        for origin, target in [('favorites', 'favorites'), ('ordinary', 'favorites'), ('favorites', 'site'), ('site', 'site')]:
            for completion in ['cancel', 'success']:
                virtual_origin(origin)
                hold_virtual_source('a')
                cdp.eval("""(()=>{const target=""" + json.dumps(target) + """;s.lastBrowse=h.normalizeLastBrowse({codexId:'b',favoritesView:target==='favorites',siteSearchView:target==='site',
                  searchScope:target==='site'?'site':'codex',favFolder:'folder-42',favSource:'b',favSort:'title',q:'dog',entryId:'b-0',imageIndex:3});
                  window.virtualWork=h.resumeLastBrowse();return true})()""")
                wait_for(cdp, 'typeof releaseVirtual === "function"', 'virtual final-source gate')
                pending = cdp.eval('virtualSnapshot()')
                if completion == 'cancel':
                    cdp.eval("modal.openMask(document.querySelector('#settings'));true")
                cdp.eval('releaseVirtual();true')
                cdp.eval('virtualWork')
                if completion == 'cancel':
                    cdp.eval('pop()')
                value = cdp.eval('(()=>{drain();return {before:originalVirtual,pending:' + json.dumps(pending) + ',after:virtualSnapshot(),image:s.lightbox.index}})()')
                if completion == 'cancel':
                    passed = value['before'] == value['pending'] == value['after']
                else:
                    after = value['after']
                    passed = value['before'] == value['pending'] and after['browse'] == 'b' and value['image'] == 3 and after['route']['imageIndex'] == 3 and after['input'] == 'dog'
                    passed = passed and ((after['favorites'] and after['source'] == 'b' and after['sort'] == 'title' and after['folder'] == 'folder-42' and after['scope'] == 'codex') if target == 'favorites' else (after['site'] and after['scope'] == 'site'))
                record('virtual preparation commits once: ' + origin + ' to ' + target + ' ' + completion, value, passed)

        for target in ['favorites', 'site']:
            virtual_origin('favorites')
            value = cdp.eval("""(async()=>{s.codexCache.delete('b');const original=fetch;window.fetch=(...args)=>String(args[0]).includes('/b.json')?Promise.resolve(new Response('{}',{status:503})):original(...args);
              const target=""" + json.dumps(target) + """;s.lastBrowse=h.normalizeLastBrowse({codexId:'b',favoritesView:target==='favorites',siteSearchView:target==='site',searchScope:target==='site'?'site':'codex',q:'dog'});
              await h.resumeLastBrowse();drain();return {before:originalVirtual,after:virtualSnapshot(),error:document.querySelector('#loading').textContent}})()""")
            record('failed virtual base preparation retains original view: ' + target, value, value['before'] == value['after'] and bool(value['error']))

            virtual_origin('favorites')
            cdp.eval('s.browseCodex=null;window.originalVirtual=virtualSnapshot();true')
            hold_virtual_source('b')
            cdp.eval("""(()=>{window.allowVirtual=true;window.virtualWork=""" + ('app.openFavoritesView' if target == 'favorites' else 'app.openSiteSearchView') + """({isCurrent:()=>allowVirtual,
              urlState:""" + ('{favorites:true}' if target == 'favorites' else "{scope:'site',q:'dog'}") + """});return true})()""")
            wait_for(cdp, 'typeof releaseVirtual === "function"', 'fallback virtual-source gate')
            value = cdp.eval("""(async()=>{const pending=virtualSnapshot();allowVirtual=false;releaseVirtual();await virtualWork;drain();return {before:originalVirtual,pending,after:virtualSnapshot()}})()""")
            record('initial fallback base stays private until virtual commit: ' + target, value, value['before'] == value['pending'] == value['after'])

        virtual_origin('favorites')
        hold_virtual_source('a')
        cdp.eval("s.lastBrowse=h.normalizeLastBrowse({codexId:'b',favoritesView:true});window.virtualWork=h.resumeLastBrowse();true")
        wait_for(cdp, 'typeof releaseVirtual === "function"', 'newer virtual-intent gate')
        value = cdp.eval("""(async()=>{s.query='cat';s.searchScope='codex';document.querySelector('#search').value='cat';app.applyFilter({transition:'none'});r.syncUrlState({historyMode:'push',entry:''});
          const newer=virtualSnapshot();releaseVirtual();await virtualWork;drain();return {newer,after:virtualSnapshot()}})()""")
        record('cancelled virtual preparation never rolls back newer user state', value, value['newer'] == value['after'])

        setup()
        cdp.eval("""(()=>{s.searchScope='codex';s.query='cat';document.querySelector('#search').value='cat';app.applyFilter({transition:'none'});
          r.syncUrlState({historyMode:'replace',entry:''});s.query='dog';document.querySelector('#search').value='dog';app.applyFilter({transition:'none'});
          r.syncUrlState({historyMode:'push',entry:''});s.codexCache.delete('b');const original=fetch;window.fetch=async(...args)=>{const response=await original(...args);
            if(String(args[0]).includes('/b.json'))await new Promise(resolve=>{window.releaseUiLoad=resolve});return response};
          window.uiLoad=app.loadCodex('b',{transition:'none'});return true})()""")
        wait_for(cdp, 'typeof releaseUiLoad === "function"', 'ordinary UI load gate')
        cdp.eval('pop()')
        wait_for(cdp, "s.query==='cat'&&s.codex.id==='a'&&document.querySelectorAll('.card').length>0", 'Back to same-book search')
        value = cdp.eval("""(async()=>{const snapshot=()=>({codex:s.codex.id,q:s.query,input:document.querySelector('#search').value,
          title:document.querySelector('#codexTitle').textContent,list:s.list.map(e=>e.id),url:location.href,id:history.state.id,route:history.state.route});
          const before=snapshot();releaseUiLoad();await uiLoad;drain();return {before,after:snapshot()}})()""")
        record('Back to same-book search cancels an ordinary UI book load', value, value['before'] == value['after'])

        # A short first batch cannot reach the saved position. Keep B under explicit control
        # through the full history restore interval, even if both books are cached locally.
        def hold_book_on_next_page():
            return cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
              const sourceFetch=window.fetch.bind(window);
              window.released=new Promise(resolve=>{window.resumeBook=resolve});
              window.requestedB=0;
              window.fetch=async(...a)=>{
                if(String(a[0]).endsWith('/b.json')){requestedB++;await released}
                return sourceFetch(...a);
              };
            """})['identifier']

        for kind in ('search', 'favorites'):
            setup()
            cdp.eval('window.setTimeout=nativeTimer;true')
            if kind == 'search':
                cdp.eval("""(async()=>{s.searchScope='site';s.query='cat';document.querySelector('#search').value='cat';
                  await app.applySearch({transition:'none',historyMode:'replace'});return true})()""")
            else:
                cdp.eval("""(async()=>{await store.commitLibrary(doc=>{
                  for(const book of ['a','b'])for(let i=0;i<24;i++)core.addLibraryItem(doc,book+':'+book+'-'+i,{codexes:s.codexes});
                });await app.openFavoritesView({transition:'none',historyMode:'replace'});return true})()""")
            count = 24 if kind == 'search' else 48
            wait_for(cdp, 's.list.length===' + str(count) + ' && s.nodes.size>0', 'full ' + kind)
            cdp.eval('scrollTo(0,document.documentElement.scrollHeight-innerHeight-70);true')
            saved = cdp.eval("""(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
              (await import('/assets/app/browser-history.js')).checkpointHistoryScroll();
              return {y:scrollY,stored:history.state.scrollY,id:history.state.id}})()""")
            assert saved['y'] > 150 and saved['stored'] == saved['y'], saved
            gate = hold_book_on_next_page()
            reload(cdp)
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
            wait_for(cdp, "window.requestedB>0", 'delayed book on reload')
            cdp.eval("""(async()=>{window.s=(await import('/assets/app/state.js')).state;
              await new Promise(r=>setTimeout(r,1800));window.resumeBook();return true})()""")
            wait_for(cdp, 's.list.length===' + str(count) + ' && s.nodes.size>0', 'full view after reload')
            value = cdp.eval("""(async()=>{await new Promise(r=>setTimeout(r,450));return {y:scrollY,
              id:history.state.id,rows:s.list.length,max:document.documentElement.scrollHeight-innerHeight}})()""")
            record('slow ' + kind + ' reload keeps deep scroll', {'before': saved, 'after': value},
                   value['id'] == saved['id'] and abs(value['y'] - saved['y']) <= 3)

        # The first book may arrive before or after debounce. Neither may clobber the field
        # or make a site search return to the first book in the catalogue instead of B.
        for scope, action in [('site', 'quick'), ('site', 'wait'), ('codex', 'quick'), ('codex', 'wait'),
                              ('site', 'composition'), ('site', 'clear')]:
            gate = hold_book_on_next_page()
            navigate(cdp, base + '?c=b')
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
            wait_for(cdp, "window.requestedB>0 && !!document.querySelector('#search').oninput", 'early input')
            cdp.eval("""(async()=>{
              window.s=(await import('/assets/app/state.js')).state;
              const [scope, action]=""" + json.dumps([scope, action]) + """;
              s.searchScope=scope;
              window.field=document.getElementById('search');
              field.focus();
              if(action==='composition')field.dispatchEvent(new CompositionEvent('compositionstart'));
              field.value=action==='composition'?'输入':'cat';
              field.dispatchEvent(new Event('input',{bubbles:true}));
              if(action==='clear')document.getElementById('searchClear').click();
              await new Promise(r=>setTimeout(r,action==='quick'?30:430));
              resumeBook();return true})()""")
            draft = None
            if action == 'composition':
                wait_for(cdp, "s.codex?.id==='b' && s.nodes.size>0", 'first book during IME composition')
                draft = cdp.eval("({value:field.value,query:s.query,active:document.activeElement===field})")
                cdp.eval("field.value='cat';field.dispatchEvent(new CompositionEvent('compositionend'));true")
            expected = '' if action == 'clear' else 'cat'
            rows = 24 if scope == 'site' else 12
            wait_for(cdp, "history.state?.route?.codex==='b' && s.nodes.size>0 && !s.codex._siteSearchPendingSources", 'initial history settled')
            value = cdp.eval("""(async()=>{const end=performance.now()+2500;
              while(history.state.route.q!==""" + json.dumps(expected) + """ && performance.now()<end)
                await new Promise(requestAnimationFrame);
              await new Promise(r=>setTimeout(r,300));
              return {field:field.value,query:s.query,route:history.state?.route?.q,
                codex:history.state?.route?.codex,rows:s.list.length,site:s.siteSearchView}})()""")
            record('early search ' + scope + ' ' + action, {'snapshot':value,'draft':draft},
                   (draft is None or draft == {'value':'输入','query':'','active':True})
                   and value == {'field':expected,'query':expected,'route':expected,'codex':'b','rows':rows,
                                 'site':scope=='site' and action!='clear'})

        # A deep link must signal that it is waiting without presenting the wrong cards.
        for action in ('open', 'change', 'directory', 'onlyFav', 'bookPendingCancel'):
            change = action == 'change'
            gate = hold_book_on_next_page()
            navigate(cdp, base + '?c=a&scope=site&q=cat&entry=b-1')
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
            wait_for(cdp, "window.requestedB>0 && document.querySelector('#search').value==='cat'", 'waiting for exact result')
            before = cdp.eval("""(async()=>{
              window.s=(await import('/assets/app/state.js')).state;
              await new Promise(r=>setTimeout(r,420));
              const visible=node=>node.checkVisibility({visibilityProperty:true}) && node.getBoundingClientRect().width>0;
              return {busy:visible(document.querySelector('#skeletonGrid'))||visible(document.querySelector('#searchStatus')),
                cards:[...document.querySelectorAll('#masonry .card')].filter(visible).length,
                enabled:!document.querySelector('#search').disabled}})()""")
            if action == 'directory':
                cdp.eval("document.querySelector('#sidebar .tree-row').click();true")
                wait_for(cdp, "document.getElementById('skeletonGrid').hidden && !s.query && history.state?.route", 'directory abandons exact search')
                cdp.eval("resumeBook();true")
                value = cdp.eval("""(async()=>{await new Promise(r=>setTimeout(r,600));return {
                  book:s.codex.id,query:s.query,site:s.siteSearchView,lightbox:!!s.lightbox.entry,
                  visible:document.querySelector('#masonry .card')?.checkVisibility({visibilityProperty:true})}})()""")
                record('selecting a directory cancels pending deep search', value,
                       value == {'book':'a','query':'','site':False,'lightbox':False,'visible':True})
                continue
            if action in ('onlyFav', 'bookPendingCancel'):
                cdp.eval("s.favs=new Set(['b:b-1']);document.getElementById('onlyFav').click();true")
                wait_for(cdp, "!document.getElementById('bookPending').hidden", 'pending favorites before first results')
                cdp.eval("document.getElementById(" + json.dumps(action) + ").click();true")
                wait_for(cdp, "document.getElementById('bookPending').hidden", 'cancelled pending favorites')
            if change:
                cdp.eval("const field=document.getElementById('search');field.value='dog';field.dispatchEvent(new Event('input',{bubbles:true}));true")
                wait_for(cdp, "s.siteSearchView && s.query==='dog' && s.list.length===12", 'new query did not wait for B')
            cdp.eval("resumeBook();true")
            wait_for(cdp, "s.siteSearchView && !s.codex._siteSearchPendingSources && s.list.length===24", 'complete site results')
            after = cdp.eval("""(async()=>{await new Promise(r=>setTimeout(r,600));
              return {entry:s.lightbox.entry?.id||'',hidden:document.querySelector('#skeletonGrid').hidden,
                rows:s.list.length,query:s.query,cards:document.querySelector('#masonry .card')?.checkVisibility({visibilityProperty:true})}})()""")
            record('deep search waiting ' + action, {'before':before,'after':after},
                   before == {'busy':True,'cards':0,'enabled':True} and after['hidden'] and after['cards']
                   and after['query'] == ('dog' if change else 'cat') and after['entry'] == ('' if change else 'b-1'))

        # A transient first request must not discard the original search, favorites or share link.
        for suffix, mode in [('?c=a&scope=site&q=cat','site'), ('?c=a&fav=1','favorites'), ('share/a/a-1','detail')]:
            gate = cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
              const originalFetch=window.fetch.bind(window);
              window.failCount=0;
              window.fetch=async(...args)=>{
                if(String(args[0]).endsWith('/a.json') && !window.failCount++)return new Response('temporary',{status:503});
                return originalFetch(...args);
              }
            """})['identifier']
            navigate(cdp, base + suffix)
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier':gate})
            wait_for(cdp, "window.failCount>0 && !!history.state?.route", 'injected first failure')
            value = cdp.eval("""(async()=>{window.s=(await import('/assets/app/state.js')).state;
              return {search:s.siteSearchView,star:s.favoritesView,url:location.href,attempts:failCount}})()""")
            if mode == 'detail':
                reload(cdp)
                wait_for(cdp, "document.querySelectorAll('.card').length>0", 'cards after retry')
                value['detail'] = cdp.eval("""(async()=>{const s=(await import('/assets/app/state.js')).state;
                  await new Promise(r=>setTimeout(r,600));return s.lightbox.entry?.id||''})()""")
            record('first request failed ' + mode, value,
                   (value['search'] and 'q=cat' in value['url']) if mode=='site' else
                   (value['star'] and 'fav=1' in value['url']) if mode=='favorites' else
                   (value['url']==base+suffix and value['detail']=='a-1'))

        # Cancelling an attempted switch must not cancel the very first book too.
        gate = hold_book_on_next_page()
        navigate(cdp, base + '?c=b')
        cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
        wait_for(cdp, "window.requestedB>0 && !!document.querySelector('#onlyFav').onchange", 'first book gate')
        value = cdp.eval("""(async()=>{const state=(await import('/assets/app/state.js')).state;
          const control=document.querySelector('#onlyFav');
          control.click();await new Promise(r=>setTimeout(r,25));control.click();resumeBook();
          const end=performance.now()+2500;
          while(!state.nodes.size && performance.now()<end)await new Promise(requestAnimationFrame);
          return {id:state.codex?.id || '',count:state.list.length,checked:control.checked,
            route:history.state?.route?.codex||'',favorites:state.favoritesView}})()""")
        record('cancel favorites before first book arrives restores requested book',value,
               value['id'] == 'b' and value['count'] == 24 and not value['checked'] and not value['favorites']
               and value['route']=='b')

        for suffix in ['?c=old-b', '?c=b&scope=site&q=cat', '?c=old-b&scope=site&q=cat&entry=a-1']:
            gate = hold_book_on_next_page()
            navigate(cdp, base + suffix)
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
            wait_for(cdp, "window.requestedB>0 && !!document.querySelector('#onlyFav').onchange", 'cancellable first visit')
            value = cdp.eval("""(async()=>{const s=(await import('/assets/app/state.js')).state;
              const control=document.querySelector('#onlyFav');control.click();
              await new Promise(r=>setTimeout(r,25));control.click();resumeBook();
              const end=performance.now()+2500;
              while(!s.nodes.size && performance.now()<end)await new Promise(requestAnimationFrame);
              await new Promise(r=>setTimeout(r,650));
              return {id:s.browseCodex?.id,rows:s.list.length,site:s.siteSearchView,entry:s.lightbox.entry?.id||'',
                query:s.query,url:location.href,route:history.state?.route?.codex}})()""")
            is_site = 'scope=site' in suffix
            record('cancel favorites restores ' + suffix, value,
                   value.get('id') == value.get('route') == 'b' and value.get('site') == is_site
                   and value['query'] == ('cat' if is_site else '') and value['rows'] == 24
                   and value['entry'] == ('a-1' if 'entry=' in suffix else ''))

        # A second action while a cancelled favorite switch is returning to the startup book.
        for scope in ('site', 'codex'):
            gate = hold_book_on_next_page()
            navigate(cdp, base + '?c=old-b&scope=site&q=cat&entry=a-1')
            cdp.command('Page.removeScriptToEvaluateOnNewDocument', {'identifier': gate})
            wait_for(cdp, "window.requestedB>0 && !!document.querySelector('#onlyFav').onchange", 'first request')
            value = cdp.eval("""(async()=>{const s=(await import('/assets/app/state.js')).state;
              const sleep=ms=>new Promise(r=>setTimeout(r,ms)), control=document.getElementById('onlyFav');
              s.favs=new Set(['b:b-1']);
              control.click();await sleep(25);control.click();await sleep(40);
              const field=document.getElementById('search');s.searchScope=""" + json.dumps(scope) + """;
              field.value='dog';field.dispatchEvent(new Event('input',{bubbles:true}));await sleep(360);
              resumeBook();await sleep(1600);
              return {active:s.siteSearchView,query:s.query,field:field.value,entry:s.lightbox.entry?.id||'',
                count:s.list.length,route:history.state?.route?.codex,base:s.browseCodex?.id}})()""")
            record('early input after cancelled favorites ' + scope, value,
                   value == {'active':scope=='site','query':'dog','field':'dog','entry':'',
                             'count':24 if scope=='site' else 12,'route':'b','base':'b'})

        # The filter builder stays open until the first query commits. The user can still
        # request another view during the 280 ms panel exit interval.
        for cancel in ('onlyFav', 'bookPendingCancel'):
            setup()
            cdp.command('Emulation.setEmulatedMedia', {'features': [{'name':'prefers-reduced-motion','value':'no-preference'}]})
            cdp.eval("""(async()=>{
              s.favs=new Set(['b:b-1']);s.searchScope='site';window.gated=false;
              // 新版把在途条件与已显示列表分开，旧基线直接写入 state。两者都要等同一筛选进入退场。
              const request=(await import('/assets/app/search-state.js')).requestedSearch || (()=>s);
              const raw=fetch, held=new Promise(resolve=>{window.continueB=resolve});
              window.fetch=async(...a)=>{if(String(a[0]).endsWith('/b.json'))await held;return raw(...a)};
              const el=id=>document.getElementById(id);
              window.setTimeout=nativeTimer;
              el('searchFilterBtn').click();await new Promise(r=>nativeTimer(r,350));
              const field=el('searchFilterField');field.value='title';field.dispatchEvent(new Event('change',{bubbles:true}));
              el('searchFilterValue').value='cat';
              window.setTimeout=(fn,ms,...args)=>{
                if(!gated && ms===280 && request().searchFilterValues?.includes('title:cat') && el('searchFilterPanel').getClientRects().length){
                  window.gated=true;
                  nativeTimer(()=>{el('searchFilterClose').click();el('onlyFav').click();},20);
                }
                return nativeTimer(fn,ms,...args);
              };
              el('searchFilterForm').requestSubmit();return true})()""")
            wait_for(cdp, "window.gated && document.getElementById('onlyFav').checked", 'search panel transition')
            if cancel == 'bookPendingCancel':
                wait_for(cdp, "!document.getElementById('bookPending').hidden", 'cancel during first commit')
            cdp.eval("document.getElementById(" + json.dumps(cancel) + ").click();continueB();true")
            value = cdp.eval("""(async()=>{const end=performance.now()+2400;
              while(!(s.siteSearchView && s.list.length===24) && performance.now()<end)
                await new Promise(requestAnimationFrame);
              return {site:s.siteSearchView,rows:s.list.length,filters:s.searchFilterValues,
                checked:document.getElementById('onlyFav').checked}})()""")
            record('cancel during first search transition via ' + cancel, value,
                   value == {'site':True,'rows':24,'filters':['title:cat'],'checked':False})

        # The current search owns an outstanding book. Entering favorites should share it.
        for cancel in ('onlyFav', 'bookPendingCancel'):
            setup()
            cdp.eval("""(async()=>{
              window.setTimeout=nativeTimer;s.favs=new Set(['b:b-1']);s.searchScope='site';
              s.query='cat';document.querySelector('#search').value='cat';
              const raw=fetch;window.reads=0;const held=new Promise(r=>{window.release=r});
              window.fetch=async(...a)=>{if(String(a[0]).endsWith('/b.json')){reads++;await held}return raw(...a)};
              await app.applySearch({interactive:true,transition:'none',historyMode:'replace'});return true})()""")
            wait_for(cdp, 's.siteSearchView && s.codex._siteSearchPendingSources && s.list.length===12 && reads===1', 'partial search')
            cdp.eval("window.keepSearchId=history.state.id;document.querySelector('#onlyFav').click();true")
            wait_for(cdp, "!document.querySelector('#bookPending').hidden", 'shared read awaiting favorites')
            cdp.eval("document.getElementById(" + json.dumps(cancel) + ").click();release();true")
            value = cdp.eval("""(async()=>{const end=performance.now()+2400;
              while(s.codex._siteSearchPendingSources && performance.now()<end)await new Promise(requestAnimationFrame);
              return {rows:s.list.length,view:s.siteSearchView,pending:s.codex._siteSearchPendingSources||0,
                reads,same:history.state.id===keepSearchId,checked:document.querySelector('#onlyFav').checked}})()""")
            record('cancelling favorites keeps partial search alive via ' + cancel, value,
                   value=={'rows':24,'view':True,'pending':0,'reads':1,'same':True,'checked':False})
        check_view_updates(cdp, setup, seed_favorites, record)
    except Exception:
        (out / 'fatal.txt').write_text(traceback.format_exc(), encoding='utf-8')
        raise
    finally:
        (out / 'results.json').write_text(json.dumps({'source': args.source, 'baseline': baseline_ref, 'checks': checks}, ensure_ascii=False, indent=2), encoding='utf-8')
        (out / 'environment.json').write_text(json.dumps(env, indent=2), encoding='utf-8')
        (out / 'inputs.json').write_text(json.dumps({'assets': hashes, 'fixtures': {key: hashlib.sha256(value).hexdigest() for key, value in encoded.items()}}, indent=2), encoding='utf-8')
        (out / 'network-boundary.json').write_text(json.dumps({'allowed': base, 'blocked': sorted(blocked), 'requests': requests}, indent=2), encoding='utf-8')
        if cdp:
            cdp.close()
        chrome.terminate()
        chrome.wait(timeout=15)
        log.close()
        server.shutdown()
        server.server_close()
    if any(check['status'] != 'PASS' for check in checks):
        raise SystemExit(1)
    print(f'history/rail browser: PASS ({len(checks)} cases)', flush=True)


def check_view_updates(cdp, setup, seed_favorites, record):
    """Real storage events on synthetic books. Keep reading context when access changes."""
    for view in ('favorites', 'site'):
        setup()
        seed_favorites()
        value = cdp.eval("""(async()=>{
          window.setTimeout=nativeTimer;
          const {encodePathCode}=await import('/assets/app/path-code.js');
          const access=value=>{
            localStorage.setItem('fadian-nsfw-ok',value);
            window.dispatchEvent(new StorageEvent('storage',{key:'fadian-nsfw-ok',newValue:value,storageArea:localStorage}));
          };
          const favorite=""" + json.dumps(view == 'favorites') + """;
          access('1');
          const urlState={codex:'a',q:'cat',searchFilters:['has:image']};
          if(favorite)await app.openFavoritesView({transition:'none',urlState:{...urlState,favorites:true,
             folderCode:encodePathCode([store.librarySnapshot().folders.find(f=>f.id==='folder-42').name]),favSource:'b',favSort:'title'}});
          else {
            await app.openSiteSearchView({transition:'none',urlState:{...urlState,scope:'site'}});
            const path=s.list.find(e=>e._srcCodexId==='b').path.slice(0,1);
            const {selectPath}=await import('/assets/app/codex-ui.js');
            selectPath(path,document.createElement('div'));
          }
          const before=s.codex, url=location.href, id=history.state.id, length=history.length, path=[...s.activePath];
          const original=await s.codexCache.get('b');
          const entry=s.list.find(e=>e.id==='b-1');
          const count=s.list.length;
          original.entries.find(e=>e.id===entry.id).rating='nsfw';
          entry.rating='nsfw';
          access('0');
          const hidden=()=>!s.list.some(e=>e.id===entry.id);
          const immediate=hidden();
          const end=performance.now()+3500;
          while(s.codex===before && performance.now()<end)await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          return {count,immediate,hidden:hidden(),updated:s.codex!==before,
            stable:history.state.id===id&&history.length===length&&location.href===url,
            path:JSON.stringify(path)===JSON.stringify(s.activePath),
            q:s.query,input:document.querySelector('#search').value,f:s.searchFilterValues,
            favorite:s.favoritesView,site:s.siteSearchView,
            folder:s.favFolder,sort:favorite?s.favSort:'',source:s.favSource,remaining:s.list.length};
        })()""", timeout=9)
        favorite = view == 'favorites'
        record(view + ' access change preserves context and immediately removes restricted rows', value, value == {
            'count': 2 if favorite else 12, 'immediate': True, 'hidden': True, 'updated': True,
            'stable': True, 'path': True, 'q': 'cat', 'input': 'cat', 'f': ['has:image'],
            'favorite': favorite, 'site': not favorite, 'folder': 'folder-42' if favorite else '',
            'sort': 'title' if favorite else '', 'source': 'b' if favorite else '', 'remaining': 1 if favorite else 11,
        })

    for view in ('book', 'site'):
        setup()
        seed_favorites()
        value = cdp.eval("""(async()=>{
          window.setTimeout=nativeTimer;
          const {toggleFav}=await import('/assets/app/favorites.js');
          const site=""" + json.dumps(view == 'site') + """;
          const filter=async saved=>{
            const urlState={codex:'a',scope:site?'site':'codex',q:'',searchFilters:['fav:'+saved]};
            if(site)await app.openSiteSearchView({transition:'none',urlState});
            else await app.loadCodex('a',{transition:'none',urlState});
          };
          await filter(true);
          const id=history.state.id, length=history.length;
          const has=()=>s.list.some(entry=>entry.id==='a-1');
          const before=has();
          await toggleFav(s.list.find(entry=>entry.id==='a-1'),null);
          const hidden=!has(), stable=history.state.id===id&&history.length===length;
          await filter(false);
          const restored=s.list.find(entry=>entry.id==='a-1');
          if(!restored) return {before,hidden,stable,missing:true};
          lb.openLightbox(restored,0,null,{allowEmpty:true,historyMode:'none'});
          await toggleFav(restored,null,{deferViewRefresh:true});
          const held=has()&&s.lightbox.entry?.id==='a-1';
          lb.closeLightbox({historyMode:'none',immediate:true});
          return {before,hidden,stable,held,removed:!has()};
        })()""", timeout=9)
        record(view + ' favorite filters follow local star and deferred detail close', value, value == {
            'before': True, 'hidden': True, 'stable': True, 'held': True, 'removed': True,
        })

    setup()
    value = cdp.eval("""(async()=>{
      window.setTimeout=nativeTimer;
      await app.loadCodex('a',{transition:'none',urlState:{codex:'a',path:['Group']}});
      await app.openSiteSearchView({transition:'none',urlState:{codex:'a',scope:'site',q:'cat'}});
      const snap=h.normalizeLastBrowse(h.currentBrowseSnapshot());
      await app.loadCodex('b',{transition:'none'});
      s.lastBrowse=snap;
      await h.resumeLastBrowse();
      const restored={base:s.browseCodex.id,query:s.query,site:s.siteSearchView,count:s.list.length};
      const {compileSearchState}=await import('/assets/app/search-state.js');
      compileSearchState('',[]);
      document.querySelector('#search').value='';
      await app.applySearch({transition:'none',historyMode:'replace'});
      return {restored,base:s.codex.id,path:s.activePath,urlPath:history.state.route.path,
        returned:!s.siteSearchView&&!s.favoritesView&&!bh.isRestoringHistory()};
    })()""")
    record('resumed whole-site search exits to the original book directory', value, value == {
        'restored': {'base': 'a', 'query': 'cat', 'site': True, 'count': 24},
        'base': 'a', 'path': ['Group'], 'urlPath': ['Group'], 'returned': True,
    })

    setup()
    cdp.command('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
    value = cdp.eval("""(async()=>{
      window.setTimeout=nativeTimer;
      document.documentElement.classList.remove('motion-off');
      const input=document.getElementById('search'), wall=document.getElementById('masonry');
      const {compileSearchState,setSearchScope}=await import('/assets/app/search-state.js');
      const settled=[];
      setSearchScope('codex');
      const query=term=>{
        input.value=term;
        compileSearchState(term,[]);
        app.applyFilter({transition:'filter',onSearchSettled:result=>{
          settled.push({term,scope:result.scope,hasResults:result.hasResults,visible:!wall.classList.contains('is-filtering')
            && s.placements[0]?.entry===s.list[0] && !!s.nodes.get(0)?.isConnected});
        }});
      };
      scrollTo(0,0);
      query('cat');
      const leaving=wall.classList.contains('is-filtering');
      query('dog');
      const early=settled.length;
      await new Promise(resolve=>nativeTimer(resolve,550));
      return {leaving,early,settled,count:s.list.length};
    })()""")
    record('interrupted filter animation settles only the mounted result', value, value == {
        'leaving': True, 'early': 0, 'count': 12,
        'settled': [{'term': 'dog', 'scope': 'codex', 'hasResults': True, 'visible': True}],
    })

    setup()
    value = cdp.eval("""(async()=>{
      window.setTimeout=nativeTimer;
      const historyId=history.state.id, book=s.codex;
      let ready=0,loaded=0;
      document.addEventListener('atlas:controls-ready',()=>ready++);
      document.addEventListener('codex:loaded',()=>loaded++);
      const a=app.init(), b=app.init();
      await Promise.all([a,b]);
      return {shared:a===b,sameBook:book===s.codex,sameRoute:historyId===history.state.id,ready,loaded};
    })()""")
    record('repeat init reuses the original page and subscriptions', value, value == {
        'shared': True, 'sameBook': True, 'sameRoute': True, 'ready': 0, 'loaded': 0,
    })

    check_navigation_boundaries(cdp, setup, seed_favorites, record)


if __name__ == '__main__':
    main()

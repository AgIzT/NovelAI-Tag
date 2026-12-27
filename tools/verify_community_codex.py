# -*- coding: utf-8 -*-
"""Read-only UI check with a loopback-only community API and abstract SVG fixtures.

Real site HTML/CSS/JS is served unchanged. Mutations can reach only this in-memory
fixture server; production services and the local data tree are never written.
"""
from __future__ import annotations

import copy
import hashlib
import json
import sys
import threading
import time
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from site_shell import source_index
from verify_ui import (browser_server, CDP, ROOT, check_no_errors, disable_motion, find_free_port,
                       install_error_capture, navigate, page_ws_url, screenshot,
                       settle, start_chrome, wait_for)

OUT = ROOT / 'output' / 'playwright' / 'community-hub'
ENTRY_ID = 'qa-community-001'
ADULT_ID = 'qa-community-adult'
SAFE_TITLES = ['青岚·晨光', '折纸之城', '暮色群山', '海边来信', '月光庭院']


def fixture_entry(index, title, *, adult=False):
    entry = {
        'id': ADULT_ID if adult else f'qa-community-{index:03d}',
        'title': title, 'prompt': 'misty landscape, soft lighting, pastel colors',
        'negative': 'lowres, blurry',
        'comment': '用于兼容性验收的雾气说明' if index == 1 else '抽象图形测试作品；不包含实际成人素材。',
        'submitter': '测试画师 林青' if index == 1 else f'测试投稿人 {index}',
        'category': ['场景' if index % 2 else '构图'], 'tags': ['抽象', '测试'],
        'nsfw': adult, 'createdAt': 1791806400000 + index,
        'featured': index == 1 or adult, 'featuredAt': int(time.time() * 1000) if index == 1 or adult else 0,
        'model': 'NAI V5', 'coverIndex': 1 if index == 1 else 0,
        'images': [{'file': f'/qa/{index}-a.svg', 'original': f'/qa/{index}-original.svg', 'width': 720, 'height': 920}]
                  + ([{'file': '/qa/1-b.svg', 'original': '/qa/1-b-original.svg', 'width': 920, 'height': 720}] if index == 1 else []),
        'likeCount': 3 + index, 'liked': False,
    }
    if index == 1:
        entry['images'][1]['params'] = {'source': 'NovelAI', 'via': 'text', 'verified': True}
        entry['images'].append({'file': '/qa/1-c.svg', 'width': 720, 'height': 920})
        for i, image in enumerate(entry['images'], 1):
            image.update(rawTag=f'scene {i}', negative=f'negative {i}',
                         characterPrompts=[{'label': 'char1', 'prompt': f'role {i}', 'negative': f'role negative {i}'}])
        first = entry['images'][0]
        entry.update(prompt=first['rawTag'], negative=first['negative'], characterPrompts=first['characterPrompts'])
    return entry


class Fixtures:
    entries = [fixture_entry(i + 1, title) for i, title in enumerate(SAFE_TITLES)] + [fixture_entry(9, '成人分级测试（抽象图）', adult=True)]
    original = copy.deepcopy(entries)
    requests = []
    submitted = None
    uploads = {}
    fail_api = False
    limit_likes = False
    nsfw_zone = False


def svg_image(path):
    number = int(path.split('/')[-1].split('-')[0])
    palettes = [('d2e5db', '658c92', '334965'), ('f6dfc9', 'c88874', '775c7e'),
                ('c7d7ed', '6987b9', '374f80'), ('d6eae2', '83b4aa', '396c77'),
                ('e2d9f2', 'b397ce', '675990')]
    a, b, c = palettes[(number - 1) % len(palettes)]
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="720" height="920" viewBox="0 0 720 920">
      <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#{a}"/><stop offset="1" stop-color="#{b}"/></linearGradient></defs>
      <rect width="720" height="920" fill="url(#sky)"/><circle cx="510" cy="218" r="91" fill="#fff" opacity=".66"/>
      <path d="M-70 750L185 260 475 750Z" fill="#{b}"/><path d="M250 720L534 340 860 800Z" fill="#{c}" opacity=".72"/>
      <path d="M0 680Q190 580 410 745T760 720V920H0Z" fill="#{c}"/>
      <path d="M0 803Q230 739 425 836T760 825V920H0Z" fill="#{b}" opacity=".65"/>
      <text x="48" y="860" fill="#fff" font-family="sans-serif" font-size="20" letter-spacing="5">COMMUNITY / {number:02d}</text></svg>'''.encode()


# 源码入口在连续导航时并行读取整张模块图，允许上一页连接与新页短暂重叠。
class FixtureServer(ThreadingHTTPServer):
    request_queue_size = 128


def failed_assets(events):
    # 只记录本地脚本和样式路径，不留查询参数、请求头或响应正文。
    paths = {}
    failures = []
    for event in events:
        params = event.get('params', {})
        method = event.get('method')
        key = params.get('requestId')
        if method == 'Network.requestWillBeSent':
            uri = urlparse(params['request']['url'])
            if uri.hostname == '127.0.0.1' and uri.path.startswith('/assets/') and uri.path.endswith(('.js', '.css')):
                paths[key] = uri.path
            else:
                paths.pop(key, None)
        elif method == 'Network.loadingFailed' and key in paths and not params.get('canceled'):
            failures.append({'path': paths[key], 'error': params.get('errorText')})
        elif method == 'Network.responseReceived' and key in paths and params['response']['status'] >= 400:
            failures.append({'path': paths[key], 'status': params['response']['status']})
    return failures


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'site'), **kwargs)

    def log_message(self, *_):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def reply(self, payload, *, status=200, content_type='application/json; charset=utf-8'):
        body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        Fixtures.requests.append(('GET', path))
        if path == '/api/community':
            view = parse_qs(urlparse(self.path).query).get('view', [''])[0]
            if view == 'activity':
                return self.reply({'available': True, 'dayCount': 1, 'weekCount': 2})
            if view == 'returns':
                return self.reply({'entries': []})
            if view == 'my-likes':
                if Fixtures.fail_api:
                    return self.reply({'available': False, 'hasActor': False, 'ids': []})
                liked_ids = [entry['id'] for entry in Fixtures.entries if entry.get('liked')]
                return self.reply({
                    'available': True, 'hasActor': True, 'ids': liked_ids,
                    'serverNow': int(time.time() * 1000),
                })
            if Fixtures.fail_api:
                return self.reply({'error': 'fixture offline'}, status=503)
            stamp = hashlib.sha256(json.dumps(Fixtures.entries, sort_keys=True).encode()).hexdigest()
            if view == 'meta':
                return self.reply({'available': True, 'metaStamp': stamp, 'nsfwZone': Fixtures.nsfw_zone})
            return self.reply({
                'title': '社区绘集', 'entries': Fixtures.entries, 'features': {'likes': True, 'nsfwZone': Fixtures.nsfw_zone},
                'metaStamp': stamp,
                'topic': {'title': '雾中街景', 'tag': '雾中街景'}, 'revision': str(len(Fixtures.requests))})
        if path.startswith('/api/') or path.startswith('/__edit__/'):
            return self.reply({'error': 'fixture only'}, status=404)
        if path.startswith('/qa/'):
            return self.reply(svg_image(path), content_type='image/svg+xml')
        if path == '/data/codexes.json':
            return self.reply([{'id': 'sample', 'title': '测试法典', 'type': 'codex', 'author': '界面验收',
                                'entryCount': 1, 'imagedCount': 1, 'hasOriginal': False, 'nsfw': False}])
        if path == '/data/sample.json':
            return self.reply({'id': 'sample', 'title': '测试法典', 'type': 'codex', 'entries': [
                {'id': 'sample-0001', 'title': '主站抽象示例', 'tags': 'abstract landscape', 'path': ['示例'],
                 'image': f'http://{self.headers["Host"]}/qa/2-a.svg', 'rating': 'safe'}]})
        if path == '/data/media.json':
            return self.reply({})
        if path == '/data/about.json':
            return self.reply({'links': [], 'tips': [], 'credits': []})
        if path == '/data/announcements.json':
            return self.reply([])
        if path.startswith('/data/'):
            return self.reply({})
        if path == '/strings':
            self.path = '/strings.html' + ('?' + urlparse(self.path).query if urlparse(self.path).query else '')
        if path in ('/', '/index.html') or path.startswith('/share/'):
            return self.reply(source_index((ROOT / 'site/index.html').read_bytes()), content_type='text/html; charset=utf-8')
        return super().do_GET()

    def mutate(self):
        path = urlparse(self.path).path
        Fixtures.requests.append((self.command, path))
        if path == '/api/submit-upload' and self.command in ('POST', 'PUT'):
            key = self.headers['Idempotency-Key']
            body = self.rfile.read(int(self.headers['Content-Length']))
            if self.command == 'POST':
                image, = json.loads(body)['images']
                Fixtures.uploads[key] = {'0.preview': image['preview'], '0.original': image['original']}
                return self.reply({'ok': True, 'missing': list(Fixtures.uploads[key])})
            part = self.headers['X-Upload-Part']
            meta = Fixtures.uploads[key][part]
            assert len(body) == meta['size'] and hashlib.sha256(body).hexdigest() == meta['sha256']
            del Fixtures.uploads[key][part]
            return self.reply({'ok': True})
        if self.command == 'POST' and path == '/api/submit':
            body = self.rfile.read(min(int(self.headers.get('Content-Length', 0)), 1024 * 1024))
            assert not Fixtures.uploads[self.headers['Idempotency-Key']]
            Fixtures.submitted = {'uploaded': b'name="uploaded"\r\n\r\n1' in body,
                                  'hasImagesMeta': b'name="imagesMeta"' in body,
                                  'hasNsfw': b'name="nsfw"' in body,
                                  'bytes': len(body)}
            return self.reply({'ok': True, 'id': 'qa-submitted-local'})
        if self.command in ['PUT', 'DELETE'] and path.startswith('/api/community-likes/'):
            if Fixtures.limit_likes:
                return self.reply({'ok': False, 'error': '操作太频繁，稍后再试'}, status=429)
            entry = next((entry for entry in Fixtures.entries if entry['id'] == path.rsplit('/', 1)[-1]), None)
            if not entry:
                return self.reply({'error': 'not found'}, status=404)
            liked = self.command == 'PUT'
            entry['likeCount'] += int(liked) - int(entry['liked'])
            entry['liked'] = liked
            return self.reply({'ok': True, 'id': entry['id'], 'liked': liked, 'likeCount': entry['likeCount']})
        return self.reply({'error': 'fixture refuses submission'}, status=405)

    do_PUT = mutate
    do_DELETE = mutate
    do_POST = mutate


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    server = browser_server(FixtureServer, Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/'
    chrome = start_chrome(OUT / str(int(time.time())), find_free_port())
    # Read the port from the exact process argv passed by the existing driver.
    port = int(next(arg.split('=', 1)[1] for arg in chrome.args if str(arg).startswith('--remote-debugging-port=')))
    cdp = None
    results = []
    try:
        cdp = CDP(page_ws_url(port))
        cdp.command('Page.bringToFront')
        cdp.command('Runtime.enable')
        cdp.command('Network.enable')
        cdp.command('Network.setBlockedURLs', {'urls': ['https://*']})
        disable_motion(cdp)
        install_error_capture(cdp)
        # 在数据源获取 Date.now 引用之前安装夹具时钟。只推进读缓存和聚焦冷却用的墙钟，
        # 保持定时器、动画和真正的网络请求顺序。每次导航重新从零偏移开始。
        seed = """(() => {
          const now = Date.now;
          let offset = 0;
          Date.now = () => now() + offset;
          window.qaAdvance = ms => { offset += ms; };
        })();
        try{if(!localStorage.getItem('qa-community-seeded')){
          localStorage.clear();localStorage.setItem('qa-community-seeded','1');
          localStorage.setItem('fadian-motion','off');localStorage.setItem('fadian-onboarding-v1-done','1');
          localStorage.setItem('fadian-dark-mode','light');localStorage.setItem('fadian-search-scope','codex');
          localStorage.setItem('community-favorites-v1',JSON.stringify(['qa-community-001']));
          localStorage.setItem('fadian-community-submissions-v1',JSON.stringify([
            {id:'qa-community-001',title:'青岚·晨光',createdAt:Date.now()},
            {id:'qa-pending',title:'等待审核的测试投稿',createdAt:Date.now()}]));
        }}catch(e){}"""
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': seed})

        def check(name, function):
            started = time.time()
            event_start = len(cdp.events)
            try:
                result = function() or {}
                check_no_errors(cdp)
                results.append({'name': name, 'ok': True, 'seconds': round(time.time() - started, 2), 'detail': result})
                print(f'PASS {name}', flush=True)
            except Exception as error:
                detail = {'error': str(error), 'trace': traceback.format_exc(),
                          'failedAssets': failed_assets(cdp.events[event_start:])}
                try:
                    detail['dom'] = cdp.eval("({url:location.href,text:document.body.innerText.slice(0,900),errors:window.__qaErrors||[]})")
                    screenshot(cdp, OUT, 'failure-' + str(len(results)))
                except Exception:
                    pass
                results.append({'name': name, 'ok': False, **detail})
                print(f'FAIL {name}: {error}', flush=True)
            (OUT / 'report.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')

        def viewport(width, height):
            cdp.command('Emulation.setDeviceMetricsOverride', {'width': width, 'height': height, 'deviceScaleFactor': 1, 'mobile': width < 600})

        def click(selector):
            wait_for(cdp, f'Boolean(document.querySelector({json.dumps(selector)}))', selector)
            cdp.eval(f'document.querySelector({json.dumps(selector)}).click()')
            settle(cdp, 160)

        def visit(path='?c=community'):
            navigate(cdp, base + path)
            wait_for(cdp, "document.querySelector('#codexBtnText')?.textContent !== '加载中…'", 'app loaded')
            if 'view=favorites' in path:
                wait_state('state.favoritesView === true', 'favorites loaded, including an empty wall')
            else:
                wait_for(cdp, "document.querySelectorAll('.card').length > 0 || Boolean(document.querySelector('#lightbox.show'))", 'cards or detail')
            settle(cdp, 250)

        def state(expression):
            return cdp.eval(f"(async()=>{{const{{state}}=await import('/assets/app/state.js');return {expression};}})()")

        def list_ids():
            return state('state.list.map(entry=>entry.id)')

        def focus_after_cooldown(*, full=False):
            # 真实站点会合并短时间内的 focus 事件。模拟用户离开再回来，仍由站点处理刷新。
            cdp.eval("""(async () => {
              const config = await import('/assets/app/community-codex.js');
              const ttl = config.%s;
              window.qaAdvance(Math.max(ttl, config.COMMUNITY_VISIBLE_COOLDOWN_MS) + 1);
              window.dispatchEvent(new Event('focus'));
            })()""" % ('COMMUNITY_FULL_REFRESH_MS' if full else 'COMMUNITY_REFRESH_MS'))

        def wait_state(expression, label):
            return wait_for(cdp, f"(async()=>{{const{{state}}=await import('/assets/app/state.js');return {expression};}})()", label)

        params_toggle = '#communityHubNav [data-hub-filter="params"]'
        category_arrow = '#hubCategoryTree [data-hub-expand]'

        def selector_check():
            viewport(1440, 1000)
            visit('?c=sample')
            wait_for(cdp, "document.querySelector('#communityHubEntry')?.getBoundingClientRect().width > 0", 'first-level entry')
            assert not cdp.eval("performance.getEntriesByType('resource').some(r => r.name.endsWith('/generated/hub.js') || r.name.endsWith('/generated/vue-runtime.js'))")
            screenshot(cdp, OUT, 'desktop-entry')
            click('#communityHubEntry')
            wait_state("state.codex.id === 'community' && state.list.length === 5", 'community selected')
            assert not cdp.eval("document.querySelector('#communityCodexActions').hidden")
            assert not cdp.eval("Boolean(document.querySelector('a[href=\"strings.html\"]'))")
            wait_for(cdp, "document.querySelector('#communityHubLead .hub-spotlight')?.innerText.includes('青岚·晨光')", 'featured public work')
            assert cdp.eval("document.querySelector('.hub-spot-image b').textContent === '精选'")
            assert cdp.eval("document.querySelector('.hub-spot-copy strong').textContent === 'TODAY · COMMUNITY PICK · 今日共创精选'")
            assert cdp.eval("!document.querySelector('.hub-card :is(.zoom-btn,.copy-all,.copy-negative,.report-card-btn,.hide-card-btn)')")
            assert cdp.eval("Boolean(document.querySelector('.hub-card .card-foot .hub-card-like'))")
            screenshot(cdp, OUT, 'desktop-main')
            assert cdp.eval("""(() => {
                const list = document.querySelector('#hubCategoryChildren');
                return document.querySelector('.hub-facet-sort + .hub-params + .hub-facet-categories')
                  && document.querySelector('#hubCategoryTree [data-hub-expand]').ariaExpanded === 'false'
                  && list.inert && !list.offsetHeight && list.children.length
                  && !document.querySelector('#communityCodexActions [data-hub-filter="params"]');
            })()""")
            click(category_arrow)
            assert cdp.eval("document.querySelector('#hubCategoryChildren').offsetHeight > 0")
            click('#hubCategoryChildren [data-value="构图动作"]')
            wait_state("state.list.length === 2 && state.list.every(entry=>entry.path[0] === '构图动作')", 'child category filter')
            click(category_arrow)
            assert cdp.eval("document.querySelector('#hubCategoryChildren').inert && new URL(location).searchParams.get('cat') === '构图动作'")
            click('.hub-params')
            wait_state("state.list.length === 0", 'params intersect category while folded')
            assert cdp.eval("document.querySelector('#hubCategoryChildren').inert")
            click('#hubCategoryTree [data-value=""]')
            wait_state("state.list.length === 1 && state.list[0].id === 'qa-community-001'", 'all clears only category')
            assert cdp.eval("!document.querySelector('#hubCategoryChildren').inert")
            screenshot(cdp, OUT, 'desktop-categories')
            click(params_toggle)
            click('#communityHubNav [data-hub-filter="sort"][data-value="featured"]')
            wait_state("state.list.length === 1 && state.list[0].id === 'qa-community-001'", 'featured respects access')
            click('#masonry .card .card-img')
            wait_state("state.lightbox.entry?.id === 'qa-community-001' && state.lightbox.index === 1", 'featured opens its selected cover')
            click('#lightboxClose')
            visit()
            return {'visibleSafeEntries': len(list_ids()), 'url': cdp.eval('location.href')}

        check('desktop selector and shared masonry', selector_check)

        def author_facets_check():
            original = copy.deepcopy(Fixtures.entries)
            try:
                for entry, name, uid in zip(Fixtures.entries,
                                            ['林青', '林青', '林青 #1042', '林青', '林青 (历史)'],
                                            [1042, 1043, 1044, None, None]):
                    entry.update(submitter=name, authorUid=uid)
                visit('?c=community&qa=author-facets')
                selector = '#communityHubNav [data-hub-filter="author"]'
                wait_for(cdp, f'document.querySelectorAll({json.dumps(selector)}).length === 5', 'five creator facets')
                facets = cdp.eval(f'Array.from(document.querySelectorAll({json.dumps(selector)}), button => [button.dataset.value, button.textContent.trim()])')
                assert len(set(label for _, label in facets)) == 5, facets
                assert dict(facets)['uid:1042'] == '林青 #1042'
                assert dict(facets)['uid:1044'] == '林青 #1042 #1044'
                assert dict(facets)['legacy:林青'] == '林青 (历史)'
                click(selector + '[data-value="uid:1044"]')
                wait_state("state.list.length === 1 && state.list[0].authorUid === 1044", 'filter matches the account UID')
                assert cdp.eval("document.querySelector('.hub-creator-uid')?.textContent") == '#1044'
                return {'facets': facets}
            finally:
                Fixtures.entries = original

        check('creator facets disambiguate full labels and retain UID filters', author_facets_check)

        def author_refresh_check():
            original = copy.deepcopy(Fixtures.entries)
            try:
                Fixtures.entries[0].update(submitter='保存前署名', authorUid=1042)
                visit('?c=community&qa=author-refresh')
                wait_state("state.list.some(entry => entry.author === '保存前署名')", 'initial byline')
                cdp.eval("""(() => {
                    const realFetch = window.fetch;
                    window.qaBylineReads = 0;
                    window.qaRestoreFetch = () => { window.fetch = realFetch; };
                    window.fetch = async (...args) => {
                        const url = new URL(args[0], location.href);
                        const view = url.searchParams.get('view');
                        if (url.pathname !== '/api/community' || (view && view !== 'public')) return realFetch(...args);
                        const count = ++window.qaBylineReads;
                        const response = await realFetch(...args);
                        if (count === 1) await new Promise(resolve => { window.qaReleaseByline = resolve; });
                        return response;
                    };
                })()""")
                focus_after_cooldown(full=True)
                wait_for(cdp, "typeof window.qaReleaseByline === 'function'", 'pre-save response held in flight')
                Fixtures.entries[0]['submitter'] = '保存后署名'
                cdp.eval("""document.dispatchEvent(new CustomEvent('community:owner-changed', { detail: { profile: true } }));
                    window.qaReleaseByline();""")
                wait_state("state.list.some(entry => entry.author === '保存后署名')", 'byline refreshed after the write')
                assert cdp.eval("window.qaBylineReads") == 2
                return {'requests': 2}
            finally:
                cdp.eval("window.qaReleaseByline?.(); window.qaRestoreFetch?.()")
                Fixtures.entries = original

        check('author update refreshes after an in-flight stale response', author_refresh_check)

        def cover_copy_check():
            visit()
            cdp.eval("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.qaCopy=text}}})")

            def copied(selector, expected):
                cdp.eval("window.qaCopy=null")
                click(selector)
                wait_for(cdp, 'window.qaCopy === ' + json.dumps(expected), selector + ' copies current image')

            copied('[data-hub-copy]', 'scene 2\n\nchar1:\nrole 2')
            click('[data-hub-open="qa-community-001"]')
            viewport(390, 844)
            for number in [2, 1]:
                if number == 1:
                    click('#lightboxThumbs button:first-child')
                wait_state(f'state.lightbox.index === {number - 1}', 'reviewed cover or selected thumbnail')
                assert cdp.eval("document.querySelector('#lightboxTags').textContent") == f'scene {number}'
                assert cdp.eval("document.querySelector('#lightboxNegative').textContent") == f'negative {number}'
                copied('#copyPositive', f'scene {number}')
                copied('#copyNegative', f'negative {number}')
                copied('.character-prompt button[aria-label="复制 char1"]', f'role {number}')
                copied('.character-prompt-negative button[aria-label="复制 char1 负面"]', f'role negative {number}')
                click('#lightboxMore')
                assert cdp.eval("document.querySelector('#copyAll').getBoundingClientRect().width > 0")
                copied('#copyAll', f'scene {number}\n\nchar1:\nrole {number}\n\nNegative:\nnegative {number}\n\nchar1 Negative:\nrole negative {number}')
            click('#lightboxClose')
            viewport(1440, 1000)
            return {'coverImage': 2, 'thumbnailImage': 1, 'clipboardWritesChecked': 11}

        check('approved second cover and per-image clipboard', cover_copy_check)

        def original_status_check():
            for width in (1440, 390):
                viewport(width, 900)
                visit()
                cdp.eval("""(() => {
                    const status = document.querySelector('#lightboxOriginalStatus');
                    window.qaOriginalLabels = [];
                    new MutationObserver(() => window.qaOriginalLabels.push(status.textContent))
                      .observe(status, {childList: true});
                    window.open = url => { window.qaOpenedImage = new URL(url).pathname; };
                })()""")
                click('.hub-primary[data-hub-open="qa-community-001"]')
                for index, path, status, loading, action, readable, badge, icon in [
                    (1, '/qa/1-b-original.svg', '原图 ✓', '原图加载中…', '查看原图', True, '原图', 'orig-ico-ready'),
                    (0, '/qa/1-original.svg', '上传图 ✓', '上传图加载中…', '查看上传图', False, '上传图', 'orig-ico-thumb'),
                    (2, '/qa/1-c.svg', '仅缩略图', None, None, False, '', 'orig-ico-thumb'),
                ]:
                    if index != 1:
                        cdp.eval('window.qaOriginalLabels.length = 0')
                        click(f'#lightboxThumbs button:nth-child({index + 1})')
                    wait_state(f'state.lightbox.index === {index}', 'selected image')
                    wait_for(cdp, f"""(() => {{
                      const image = document.querySelector('#lightboxImg');
                      return image.naturalWidth > 0 && image.currentSrc.endsWith({json.dumps(path)})
                        && document.querySelector('#lightboxOriginalStatus').textContent === {json.dumps(status)};
                    }})()""", status)
                    labels = cdp.eval('window.qaOriginalLabels')
                    assert (loading in labels if loading else labels == [status]), labels
                    assert ('原图加载中…' in labels) == readable, labels
                    assert cdp.eval("document.querySelector('#lightbox').dataset.original") == ('ready' if readable else '')
                    shown = cdp.eval("(() => { const b = document.querySelector('#lightboxOrigBadge'); return b && !b.hidden ? b.textContent : ''; })()")
                    assert shown == badge, (width, index, shown)
                    if readable:
                        assert cdp.eval("document.querySelector('#lightboxTip').textContent") == '含生成参数'
                        assert cdp.eval("document.querySelector('#lightboxOrigStrip').title") == '原图含生成参数'
                    shown_icon = cdp.eval("""(() => [...document.querySelectorAll('#lightboxOrigStrip .lightbox-orig-ico > *')]
                      .filter(node => getComputedStyle(node).display !== 'none').map(node => node.classList[1]).join(' '))()""")
                    assert shown_icon == icon, (width, index, shown_icon)
                    visible = cdp.eval("document.querySelector('#viewOriginal').getBoundingClientRect().width > 0")
                    assert visible == bool(action), (width, index, visible)
                    if action:
                        assert cdp.eval("document.querySelector('#viewOriginal').textContent") == action
                        click('#viewOriginal')
                        assert cdp.eval('window.qaOpenedImage') == path
                click('#lightboxClose')
            viewport(1440, 1000)
            return {'viewports': [1440, 390], 'images': ['verified', 'uploaded', 'thumbnail only']}

        check('per-image original status and action on desktop and mobile', original_status_check)

        def campaign_filter_check():
            original = copy.deepcopy(Fixtures.entries)
            try:
                Fixtures.entries[0]['tags'].append('雾中街景')
                Fixtures.entries[1]['tags'].append('雾中街景')
                campaign = '#communityHubNav [data-hub-filter="topic"]'
                visit('?c=community&tag=雾中街景&params=1')
                wait_state("state.list.length === 1 && state.list[0].id === 'qa-community-001'", 'campaign and params intersect')
                assert cdp.eval("""(() => {
                    const topic = document.querySelector('#communityHubNav [data-hub-filter="topic"]');
                    return topic?.matches(':first-child[aria-pressed="true"]')
                      && topic.closest('section').querySelector('h3').textContent === '话题标签'
                      && document.querySelectorAll('#communityHubNav [data-value="雾中街景"]').length === 1;
                })()""")
                assert cdp.eval(f"""document.querySelector('{params_toggle}').checked""")
                click('.hub-active [data-hub-reset]')
                wait_state("state.list.length === 5", 'reset clears both filters')
                click(campaign)
                wait_state("state.list.length === 2", 'campaign from sidebar')
                assert cdp.eval("""document.querySelector('.hub-topic [data-hub-filter="topic"]').ariaPressed === 'true'""")
                click(params_toggle)
                wait_state("state.list.length === 1", 'params within campaign')
                click('.hub-topic [data-hub-filter="topic"]')
                assert cdp.eval(f"""document.querySelector('{campaign}').ariaPressed === 'false'""")
                assert cdp.eval("document.querySelector('.hub-active').innerText.includes('含原图参数') && !document.querySelector('.hub-spotlight').hidden")
                assert list_ids() == [ENTRY_ID]
            finally:
                Fixtures.entries = original

        check('params toggle and campaign facet share state with URL, banner and reset', campaign_filter_check)

        def derived_params_check():
            original = copy.deepcopy(Fixtures.entries)
            try:
                Fixtures.entries[1]['images'][0]['params'] = {'source': 'NovelAI', 'via': 'text', 'verified': True, 'derived': 'inpaint'}
                Fixtures.entries[2]['images'][0]['params'] = {'source': 'NovelAI', 'via': 'text', 'verified': True, 'derived': 'upscale'}
                Fixtures.entries[3]['images'][0]['params'] = {'source': 'NovelAI', 'via': 'text', 'verified': False}
                Fixtures.entries[4]['images'][0].update(model='Anima', params={'source': 'ComfyUI', 'via': 'text', 'verified': True})
                visit('?c=community&qa=derived-params')
                click(params_toggle)
                wait_state("state.list.length === 4", 'params filter includes direct, inpaint, upscale and ComfyUI')
                assert cdp.eval(f"""document.querySelector('{params_toggle}').checked && new URL(location).searchParams.get('params') === '1'""")
                filtered = sorted(list_ids())
                assert filtered == ['qa-community-001', 'qa-community-002', 'qa-community-003', 'qa-community-005'], filtered
                card_badges = cdp.eval("""(() => {
                    const out = {};
                    for (const card of document.querySelectorAll('#masonry .hub-card')) {
                        out[card._entry.id] = card.querySelector('.hub-spec-param')?.textContent || '';
                    }
                    return out;
                })()""")
                assert card_badges == {
                    'qa-community-001': '✦ 参数',
                    'qa-community-002': '✦ 参数',
                    'qa-community-003': '✦ 参数',
                    'qa-community-005': '✦ 参数',
                }, card_badges
                click(params_toggle)
                wait_state("state.list.length === 5", 'params filter cleared')
                assert cdp.eval(f"""!document.querySelector('{params_toggle}').checked && !new URL(location).searchParams.has('params')""")
                for entry_id, expected_badge, is_derived, expected_tip, expected_status, expected_action in [
                    ('qa-community-002', '原图 · 重绘', True, '含生成参数', '原图 ✓', '查看原图'),
                    ('qa-community-003', '原图 · 放大', True, '含生成参数', '原图 ✓', '查看原图'),
                    ('qa-community-004', '上传图', False, '可查看或保存上传图', '上传图 ✓', '查看上传图'),
                    ('qa-community-005', '原图', False, '含生成参数', '原图 ✓', '查看原图'),
                ]:
                    cdp.eval(f"""(() => {{
                        const card = [...document.querySelectorAll('#masonry .hub-card')].find(el => el._entry.id === {json.dumps(entry_id)});
                        card.querySelector('.card-img').click();
                    }})()""")
                    wait_state(f"state.lightbox.entry?.id === {json.dumps(entry_id)}", f'open {entry_id}')
                    wait_for(cdp, f"document.querySelector('#lightboxOriginalStatus')?.textContent === {json.dumps(expected_status)}", expected_status)
                    got = cdp.eval("""(() => {
                        const badge = document.querySelector('#lightboxOrigBadge');
                        return {
                            badge: badge && !badge.hidden ? badge.textContent : '',
                            derived: document.querySelector('#lightboxOrigStrip')?.dataset.state === 'derived',
                            tip: document.querySelector('#lightboxTip')?.textContent || '',
                            action: document.querySelector('#viewOriginal')?.textContent || '',
                        };
                    })()""")
                    assert got['badge'] == expected_badge, (entry_id, got)
                    assert got['derived'] == is_derived, (entry_id, got)
                    assert got['tip'] == expected_tip, (entry_id, got)
                    assert got['action'] == expected_action, (entry_id, got)
                    click('#lightboxClose')
                return {'filteredIds': filtered, 'detailChecked': ['inpaint', 'upscale', 'tampered', 'ComfyUI']}
            finally:
                Fixtures.entries = original

        check('derived inpaint/upscale filter, card badge and detail presentation', derived_params_check)

        def search_check():
            visit()
            for text in ['测试画师 林青', '雾气说明', '抽象']:
                cdp.eval(f"(()=>{{const input=document.querySelector('#search');input.value={json.dumps(text)};input.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
                wait_state('state.list.length === ' + ('5' if text == '抽象' else '1'), 'search ' + text)
            visit()
            return {'queries': ['投稿人', '说明', '标签'], 'usesMainSearch': True}

        check('main search recalls submitter note and labels', search_check)

        def links_check():
            visit(f'?c=community&entry={ENTRY_ID}&image=2')
            wait_state('state.lightbox.index === 1', 'second image')
            wait_for(cdp, "document.querySelector('#lightboxImg').currentSrc.includes('/qa/1-b') && document.querySelector('#lightboxImg').naturalWidth > 0", 'second image bytes')
            assert state('state.lightbox.entry.author') == '测试画师 林青'
            assert state('state.lightbox.entry.note') == '用于兼容性验收的雾气说明'
            screenshot(cdp, OUT, 'desktop-lightbox')
            for path in ['strings.html', 'strings']:
                visit(f'{path}?entry={ENTRY_ID}&image=2')
                wait_state('state.lightbox.index === 1', 'legacy second image')
                wait_for(cdp, "document.querySelector('#lightboxImg').currentSrc.includes('/qa/1-b') && document.querySelector('#lightboxImg').naturalWidth > 0", 'legacy second image bytes')
                assert state('state.lightbox.entry.id') == ENTRY_ID
                assert '/strings' not in cdp.eval('location.pathname')
            return {'legacyPaths': ['strings.html', 'strings'], 'sameImageIndex': 1, 'originalButton': cdp.eval("!document.querySelector('#viewOriginal').hidden")}

        check('same entry image and originals through old links', links_check)

        def likes_check():
            target = '#lightbox [data-like-entry="qa-community-001"]'
            Fixtures.limit_likes = True
            try:
                click(target)
                wait_for(cdp, "document.querySelector('#toast.show .toast-message')?.textContent === '点赞频率太高啦，请稍后再试'", 'like rate limit notice')
                assert cdp.eval(f"document.querySelector({json.dumps(target)})?.getAttribute('aria-pressed')==='false'")
            finally:
                Fixtures.limit_likes = False
            click(target)
            wait_for(cdp, f"document.querySelector({json.dumps(target)})?.getAttribute('aria-pressed')==='true'", 'liked')
            assert Fixtures.entries[0]['liked']
            click(target)
            wait_for(cdp, f"document.querySelector({json.dumps(target)})?.getAttribute('aria-pressed')==='false'", 'unliked')
            return {'rateLimitNotice': True, 'putAndDelete': True, 'count': Fixtures.entries[0]['likeCount']}

        check('existing anonymous likes API', likes_check)

        def favorites_check():
            assert state("state.favs.has('community:qa-community-001')"), 'legacy favorite missing'
            visit('?c=community&view=favorites')
            wait_state('state.favoritesView === true', 'favorites view')
            assert ENTRY_ID in list_ids()
            assert '社区绘集' in cdp.eval('document.body.innerText')
            screenshot(cdp, OUT, 'desktop-favorites')
            viewport(390, 844)
            settle(cdp, 450)
            assert cdp.eval("""(() => {
                const wrap = document.querySelector('.hub-card.favorite-library-card .card-img-wrap');
                const star = wrap.querySelector('.fav-btn'), pick = wrap.querySelector('.favorite-organize-button');
                const hit = el => {
                    const r = el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                };
                return hit(star) && hit(pick) && pick.getBoundingClientRect().right <= star.getBoundingClientRect().left;
            })()"""), 'mobile gallery shortcut and star must be separate hit targets'
            screenshot(cdp, OUT, 'mobile-gallery-favorite')
            click('.favorite-organize-button')
            wait_for(cdp, "Boolean(document.querySelector('#favoritesOrganize.is-shortcut.show [data-quick-pick]'))", 'mobile gallery quick menu')
            screenshot(cdp, OUT, 'mobile-gallery-shortcut')
            cdp.eval('history.back()')
            wait_for(cdp, "document.querySelector('#favoritesOrganize').hidden", 'mobile back closes shortcut')
            click('#menuBtn')
            click('[data-folder-id="_unsorted"] .favorites-folder-open')
            wait_state("state.favFolder === '_unsorted'", 'mobile unclassified')
            click('.favorites-quick-start')
            wait_for(cdp, "document.querySelector('#favoritesQuick.show .fq-preview img')?.naturalWidth > 0", 'cross-codex review image')
            screenshot(cdp, OUT, 'mobile-gallery-quick')
            click('.fq-skip')
            assert cdp.eval("!document.querySelector('.fq-again').hidden")
            click('.fq-again')
            click('.fq-folder')
            wait_state("state.list.length === 0", 'last item filed')
            click('.fq-undo')
            wait_state("state.list.length === 1", 'undo after last item')
            click('.fq-close')
            viewport(1440, 1000)
            settle(cdp, 400)
            click('[data-folder-id=""] .favorites-folder-open')
            click('#favoritesViewBackupBtn')
            wait_for(cdp, "document.querySelector('#favoritesImportText')?.disabled === false && document.querySelector('#favoritesBackupPanel').getAttribute('aria-busy') === 'false'", 'favorites backup ready')
            backup = json.dumps({'format': 'novelai-tag-favorites', 'version': 1,
                                 'favorites': {'atlas': [], 'community': ['qa-community-002']}})
            cdp.eval(f"document.querySelector('#favoritesImportText').value={json.dumps(backup)};document.querySelector('#favoritesImportText').closest('details').open=true")
            click('#favoritesImportTextBtn')
            wait_for(cdp, "!document.querySelector('#favoritesRestoreBtn').disabled", 'legacy backup preview')
            click('#favoritesRestoreBtn')
            wait_state("state.favs.has('community:qa-community-002')", 'legacy backup restored')
            click('#favoritesBackupClose')
            return {'legacyStorageMigrated': True, 'unifiedFavorites': True, 'legacyV1BackupRestored': True}

        check('legacy favorites migrate into unified favorites wall', favorites_check)

        def submission_check():
            visit()
            click('#communityCodexActions [data-open-submit]')
            wait_for(cdp, "document.querySelector('#submitMask')?.classList.contains('show')", 'submission form')
            assert cdp.eval("!document.querySelector('#subNsfw') && !!document.querySelector('.compose-nsfw-note')?.offsetWidth && !!document.querySelector('#subComment')")
            screenshot(cdp, OUT, 'desktop-submit')
            assert cdp.eval("document.querySelector('#subWork').hidden && !document.querySelector('#subConsent').checked")
            click('[data-close-submit]')
            click('#communityHubNav [data-my-submissions-open]')
            wait_for(cdp, "document.querySelector('#mySubmissionsPanel')?.classList.contains('show')", 'my submissions')
            text = cdp.eval("document.querySelector('#mySubmissionsPanel').innerText")
            assert '已公开' in text and '尚未公开' in text
            click('[data-my-submission-id="qa-community-001"]')
            wait_state("state.lightbox.entry?.id === 'qa-community-001'", 'owned submission detail')
            assert cdp.eval("!(history.state.layers||[]).some(layer=>layer.id==='mySubmissionsPanel')")
            click('#lightboxClose')
            click('#communityCodexActions [data-open-submit]')
            # Synthetic image upload remains inside the loopback fixture; no production mutation.
            cdp.eval("""(async()=>{const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;
              const context=canvas.getContext('2d');context.fillStyle='#aaccdd';context.fillRect(0,0,32,32);
              const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
              const files=new DataTransfer();files.items.add(new File([blob],'fixture.png',{type:'image/png'}));
              const input=document.querySelector('#subFile');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()""")
            wait_for(cdp, "document.querySelectorAll('.sub-preview').length === 1", 'upload preview')
            assert cdp.eval("!document.querySelector('#subName') && !document.querySelector('#subAuthorUrl') && !!document.querySelector('#subByline')")
            cdp.eval("""(()=>{for (const [id,value] of Object.entries({subPrompt:'abstract landscape, soft lighting',
              subTitle:'本地验收投稿',subComment:'仅发送给回环夹具服务器。'})) {
              const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));}
              document.getElementById('subConsent').click();})()""")
            click('#subGo')
            wait_for(cdp, """document.querySelector('#subModel[aria-invalid="true"]') &&
                     document.querySelector('#subErr').textContent.includes('不指定')""", 'confirm model first')
            assert cdp.eval("document.activeElement === document.getElementById('subModel')"), cdp.eval("document.activeElement.outerHTML.slice(0, 160)")
            assert not Fixtures.uploads and not Fixtures.submitted
            click('#subModel')
            click('#submitMask .compose-choice-empty')
            click('#subGo')
            wait_for(cdp, "!document.querySelector('#subSuccess').hidden", 'submission success')
            assert Fixtures.submitted and all(Fixtures.submitted[key] for key in ['uploaded', 'hasImagesMeta', 'hasNsfw'])
            click('#subSuccess [data-my-submissions-open]')
            wait_for(cdp, "document.querySelector('#mySubmissionsPanel')?.classList.contains('show')", 'success to owned panel')
            assert cdp.eval("!(history.state.layers||[]).some(layer=>layer.id==='submitMask')")
            assert '本地验收投稿' in cdp.eval("document.querySelector('#mySubmissionsPanel').innerText")
            return {'existingOwnershipKey': True, 'localFixtureUpload': Fixtures.submitted, 'successReplacesSubmitHistoryLayer': True}

        check('submission form and local my submissions', submission_check)

        def access_check():
            visit()
            assert ADULT_ID not in list_ids()
            visit(f'?c=community&entry={ADULT_ID}')
            assert not state('Boolean(state.lightbox.entry)')
            click('#settingsBtn')
            click('#nsfwToggle')
            wait_for(cdp, "document.querySelector('#nsfwConfirm')?.classList.contains('show')", 'adult consent')
            click('#nsfwAccept')
            wait_state('state.allowNsfw === true', 'adult enabled')
            wait_state(f"state.lightbox.entry?.id === '{ADULT_ID}'", 'consent resumes blocked deep link')
            click('#settingsClose')
            # Revoke as a second tab would, while the adult fixture is still open.
            cdp.eval("localStorage.setItem('fadian-nsfw-ok','0');window.dispatchEvent(new StorageEvent('storage',{key:'fadian-nsfw-ok',oldValue:'1',newValue:'0',storageArea:localStorage}))")
            wait_state('state.allowNsfw === false && !state.lightbox.entry', 'adult revoked while detail open')
            assert ADULT_ID not in list_ids()
            visit(f'?c=community&entry={ADULT_ID}')
            assert not state('Boolean(state.lightbox.entry)')
            return {'locked': True, 'consentRequired': True, 'blockedLinkResumesAfterConsent': True, 'revokedAndDeepLinkBlocked': True}

        check('main adult grading unlock revoke and deep link gate', access_check)

        def refresh_check():
            visit(f'?c=community&entry={ENTRY_ID}&image=2')
            Fixtures.entries = [entry for entry in Fixtures.entries if entry['id'] != ENTRY_ID]
            cdp.eval("document.dispatchEvent(new CustomEvent('community:owner-changed'))")
            wait_state("!state.lightbox.entry && !state.codex.entries.some(entry=>entry.id==='qa-community-001')", 'withdrawal refresh')
            click('#communityHubNav [data-my-submissions-open]')
            wait_for(cdp, "document.querySelector('[data-my-submission-id=\"qa-community-001\"]')?.disabled", 'withdrawn owned status')
            Fixtures.entries.append(copy.deepcopy(Fixtures.original[0]))
            focus_after_cooldown()
            wait_for(cdp, "document.querySelector('[data-my-submission-id=\"qa-community-001\"]')?.disabled === false", 'already open owned panel refresh')
            Fixtures.entries = [entry for entry in Fixtures.entries if entry['id'] != ENTRY_ID]
            focus_after_cooldown()
            wait_for(cdp, "document.querySelector('[data-my-submission-id=\"qa-community-001\"]')?.disabled", 'already open owned panel withdrawal')
            click('[data-my-submissions-close]')
            Fixtures.entries.append(fixture_entry(7, '刚通过审核的作品'))
            focus_after_cooldown()
            wait_state("state.codex.entries.some(entry=>entry.id==='qa-community-007')", 'approval refresh')
            visit('?c=community&view=favorites')
            assert ENTRY_ID not in list_ids()
            Fixtures.entries = copy.deepcopy(Fixtures.original)
            visit()
            return {'removedEntryAndLightboxCleared': True, 'approvedEntryAppeared': True, 'withdrawnFavoriteHidden': True}

        check('approval withdrawal and favorites refresh', refresh_check)

        def unavailable_check():
            visit(f'?c=community&entry={ENTRY_ID}')
            Fixtures.fail_api = True
            focus_after_cooldown()
            try:
                wait_state('!state.lightbox.entry && state.codex.entries.length === 0', 'API outage closes stale content')
                assert ENTRY_ID not in list_ids()
            finally:
                Fixtures.fail_api = False
            focus_after_cooldown()
            wait_state('state.codex.entries.length === 6', 'API recovered')
            return {'staleContentHidden': True, 'noFallbackResurrection': True, 'recovered': True}

        check('API failure clears stale community content and recovers', unavailable_check)

        def cold_outage_check():
            Fixtures.fail_api = True
            try:
                navigate(cdp, base + '?c=community')
                wait_for(cdp, "Boolean(document.querySelector('#communityHubLead [data-hub-retry]'))", 'cold failure shows retry')
                wait_state("state.codex.id === 'community' && state.list.length === 0", 'cold failure starts with empty live book')
            finally:
                Fixtures.fail_api = False
            click('#communityHubLead [data-hub-retry]')
            wait_state('state.list.length === 5', 'retry restores approved posts')
            return {'visibleRetry': True, 'recoveredWithoutReload': True}

        check('direct link during an outage can retry in place', cold_outage_check)

        def mobile_check():
            viewport(390, 844)
            visit()
            assert cdp.eval('document.documentElement.scrollWidth <= innerWidth + 1')
            screenshot(cdp, OUT, 'mobile-main')
            assert cdp.eval("document.querySelector('#communityHubEntry')?.getBoundingClientRect().width > 0")
            click('[data-hub-drawer]')
            assert cdp.eval("document.querySelector('#hubCategoryChildren').inert && document.querySelector('.hub-params').offsetHeight >= 44")
            click('.hub-params')
            wait_state("state.list.length === 1", 'mobile params switch in sidebar')
            screenshot(cdp, OUT, 'mobile-params')
            click('#hubCategoryTree [data-hub-expand]')
            click('#hubCategoryChildren [data-value="构图动作"]')
            click('#menuBtn')
            assert cdp.eval("""document.querySelector('#hubCategoryChildren [data-value="构图动作"]').ariaPressed === 'true'
                && !document.querySelector('#hubCategoryChildren').inert
                && document.querySelector('[data-hub-drawer-label]')?.textContent.includes('构图动作')
                && !document.querySelector('.hub-mobile-clear').hidden""")
            visit(f'?c=community&entry={ENTRY_ID}&image=2')
            wait_state('state.lightbox.index === 1', 'mobile second image')
            screenshot(cdp, OUT, 'mobile-lightbox')
            click('#lightboxClose')
            click('#communityCodexActions [data-open-submit]')
            wait_for(cdp, "document.querySelector('#submitMask')?.classList.contains('show')", 'mobile submit')
            screenshot(cdp, OUT, 'mobile-submit')
            assert cdp.eval('document.documentElement.scrollWidth <= innerWidth + 1')
            return {'viewport': [390, 844], 'horizontalOverflow': False}

        check('mobile selector masonry detail and submission layouts', mobile_check)

        def shared_layout_check():
            def bounds():
                return cdp.eval("""Object.fromEntries(['.topbar','#communityHubEntry','.search-wrap',
                  '#sidebar','#main'].map(selector => {
                    const {x,y,width,height} = document.querySelector(selector).getBoundingClientRect();
                    return [selector, (selector === '#main' ? [x,y,width] : [x,y,width,height]).map(Math.round)];
                  }))""")

            def toggle_and_wait(selector, opened):
                click(selector)
                # 抽屉关闭由浏览器回退驱动。下一次导航前同时核实层、焦点隔离与实际显示状态。
                wait_for(cdp, f"""(async () => {{
                    const {{ SIDEBAR_DRAWER_MEDIA }} = await import('/assets/app/state.js');
                    const opened = {json.dumps(opened)};
                    const sidebar = document.querySelector('#sidebar');
                    const layer = history.state?.layers?.some(item => item.id === 'mobile-sidebar') || false;
                    return !!sidebar && sidebar.classList.contains('closed') === !opened
                        && sidebar.inert === !opened && (sidebar.offsetWidth > 0) === opened
                        && layer === (matchMedia(SIDEBAR_DRAWER_MEDIA).matches && opened);
                }})()""", 'sidebar and history agree', timeout=3)

            for width in (1920, 720, 390):
                viewport(width, 844)
                cdp.eval("localStorage.removeItem('fadian-sidebar')")
                visit('?c=sample')
                wait_for(cdp, "document.querySelector('#communityHubEntry')?.textContent.trim() === '社区绘集'", 'community selector')
                assert cdp.eval("document.querySelector('#communityHubEntry').childElementCount === 0")
                initial = bounds()
                opened = initial['#sidebar'][2] > 0
                toggle_and_wait('#menuBtn', not opened)
                toggled = bounds()
                assert toggled['#sidebar'] != initial['#sidebar'], (width, initial, toggled)
                toggle_and_wait('#menuBtn', opened)
                assert bounds() == initial, (width, initial, bounds())
                click('#communityHubEntry')
                wait_state("state.codex.id === 'community'", 'entered gallery')
                assert bounds() == initial, (width, initial, bounds())
                toggle_and_wait('[data-hub-drawer]' if width <= 600 else '#menuBtn', not opened)
                assert bounds() == toggled, (width, toggled, bounds())
                toggle_and_wait('#menuBtn', opened)
                assert bounds() == initial, (width, initial, bounds())
                click('#codexBtn')
                wait_state("state.codex.id === 'sample'", 'returned to atlas')
                assert bounds() == initial, (width, initial, bounds())

        check('atlas and gallery share open and closed sidebar geometry', shared_layout_check)

        def hub_continuity():
            viewport(390, 844)
            visit('?c=community&qa=continuity')
            wait_for(cdp, "!!document.querySelector('#communityMobileSort [data-value=latest]')", 'mobile sorting')
            cdp.eval("""window.hubNodes = {
                submit: document.querySelector('#communityCodexActions button'),
                sort: document.querySelector('#communityMobileSort [data-value=likes]'),
                latest: document.querySelector('#communityMobileSort [data-value=latest]'),
                body: document.querySelector('.hub-nav-body')
            }; hubNodes.sort.focus(); true""")
            click('#communityMobileSort [data-value=likes]')
            assert cdp.eval("""hubNodes.sort.ariaPressed === 'true' && document.activeElement === hubNodes.sort &&
                hubNodes.latest.isConnected && hubNodes.body.isConnected &&
                document.querySelector('#communityHubNav [data-value=likes]').ariaPressed === 'true'""")
            click('#communityMobileSort [data-value=latest]')
            for width, host in [(900, '.result-bar-actions'), (390, '#communityMobileSubmitHost')]:
                viewport(width, 844)
                wait_for(cdp, f"hubNodes.submit === document.querySelector('{host} #communityCodexActions button')",
                         'one shared composer button')
            assert cdp.eval("document.querySelectorAll('#communityCodexActions').length === 1")
            click('#codexBtn')
            wait_state("state.codex.id === 'sample'", 'back to book')
            assert cdp.eval("""!hubNodes.sort.isConnected && !hubNodes.body.isConnected &&
                hubNodes.submit === document.querySelector('.result-bar-actions #communityCodexActions button')""")
            click('#communityHubEntry')
            wait_for(cdp, "!!document.querySelector('#communityMobileSort [data-value=latest]')", 'reopen gallery')
            assert cdp.eval("hubNodes.submit === document.querySelector('#communityMobileSubmitHost button')")

        check('sorting preserves controls and moving or leaving the panel preserves submission entry', hub_continuity)

        def creator_header_check():
            original = copy.deepcopy(Fixtures.entries)
            try:
                viewport(1440, 900)
                Fixtures.nsfw_zone = True
                Fixtures.entries[0].update(authorUid=4891, submitter='同一作者')
                Fixtures.entries[1].update(returnSourceIds=[ENTRY_ID])
                Fixtures.entries[-1].update(authorUid=4891, submitter='同一作者', tags=['分区独有标签'])
                cdp.eval("localStorage.setItem('fadian-nsfw-ok', '1')")
                visit('?c=community&author=uid%3A4891')
                wait_for(cdp, "document.querySelector('[data-hub-received=\"1\"]')?.innerText.includes('1')", 'received works')
                assert list_ids() == [ENTRY_ID]
                likes = Fixtures.entries[0]['likeCount']
                like = '#masonry .hub-card [data-like-entry="' + ENTRY_ID + '"]'
                cdp.eval("window.retainedCard = document.querySelector('#masonry .hub-card'); true")
                click(like)
                wait_for(cdp, f"document.querySelector('.hub-creator small').textContent.includes('累计喜欢 {likes + 1}')",
                         'like updates the header without rebuilding the wall')
                assert cdp.eval("retainedCard === document.querySelector('#masonry .hub-card')")
                click(like)
                wait_for(cdp, f"document.querySelector('.hub-creator small').textContent.includes('累计喜欢 {likes}')", 'unlike count')
                click('[data-hub-received="1"]')
                wait_state("state.list.length === 1 && state.list[0].id === 'qa-community-002'", 'received wall')
                assert cdp.eval("new URL(location).searchParams.get('received') === '1'")
                cdp.eval('history.back()')
                wait_state("state.list.length === 1 && state.list[0].id === 'qa-community-001'", 'back to published')
                click('.hub-creator [data-keep-author]')
                wait_state("state.communityZone === 'nsfw' && state.list.length === 1", 'same author in other zone')
                assert list_ids() == [ADULT_ID]
                assert cdp.eval("document.querySelector('#communityHubNav').textContent.includes('分区独有标签')")
                cdp.eval("""localStorage.setItem('fadian-nsfw-ok','0');
                    window.dispatchEvent(new StorageEvent('storage',{key:'fadian-nsfw-ok',oldValue:'1',newValue:'0',storageArea:localStorage}))""")
                wait_state("!state.allowNsfw && state.communityZone === 'sfw'", 'revoke access')
                assert ADULT_ID not in list_ids()
                assert cdp.eval("""!document.querySelector('#communityHubNav').textContent.includes('分区独有标签')
                    && !document.querySelector('[data-keep-author]')
                    && !!document.querySelector('#communityHubNav [data-hub-zone=nsfw][data-locked]')""")
            finally:
                cdp.eval("localStorage.setItem('fadian-nsfw-ok','0')")
                Fixtures.entries = original
                Fixtures.nsfw_zone = False

        check('creator counters, received history and revocation invalidate visible facets', creator_header_check)

        def blocked_facets_check():
            visit('?c=community&qa=blocking')
            wait_for(cdp, "!!document.querySelector('.hub-spotlight:not([hidden])')", 'visible featured work')
            key = cdp.eval("""(async () => {
                const {state} = await import('/assets/app/state.js');
                const {hideContentEntry} = await import('/assets/app/content-blocking.js');
                const work = state.codex.entries.find(item => item.id === 'qa-community-001');
                return (await hideContentEntry(work)).key;
            })()""")
            assert key
            try:
                wait_state('state.list.length === 4', 'blocked item removed')
                assert cdp.eval("""document.querySelector('.hub-spotlight').hidden &&
                    document.querySelector('#hubCategoryTree em').textContent === '4' &&
                    !document.querySelector('#communityHubNav').textContent.includes('林青')""")
            finally:
                cdp.eval(f"import('/assets/app/content-blocking.js').then(m => m.restoreContentEntry({json.dumps(key)}))")
            wait_state('state.list.length === 5', 'unblocked item restored')
            assert cdp.eval("""!document.querySelector('.hub-spotlight').hidden &&
                document.querySelector('#hubCategoryTree em').textContent === '5' &&
                document.querySelector('#communityHubNav').textContent.includes('林青')""")

        check('blocking and restoring a work update cached counts, featured and creator choices', blocked_facets_check)

        # Main-page network errors are expected only for the deliberately unimplemented editor probe.
        (OUT / 'fixture-requests.json').write_text(json.dumps(Fixtures.requests, indent=2), encoding='utf-8')
        return 0 if all(result['ok'] for result in results) else 1
    finally:
        if cdp:
            cdp.close()
        chrome.terminate()
        chrome.wait(timeout=10)
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    raise SystemExit(main())

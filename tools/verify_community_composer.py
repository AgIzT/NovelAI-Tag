"""Loopback-only browser regression for the community composer and review UI."""
import argparse
import base64
import hashlib
import json
import struct
import sys
import threading
import zlib
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from email.parser import BytesParser
from email import policy

from verify_community_codex import Fixtures, Handler, fixture_entry
from verify_ui import (browser_server, CDP, ROOT, find_free_port, start_chrome, page_ws_url, navigate,
                       install_error_capture, disable_motion, wait_for, check_no_errors, screenshot, settle)

OUT = ROOT / 'output' / 'playwright' / 'community-composer'
TOPIC = {'title': '', 'tag': '', 'revision': ''}
POSTS = []
JOB = {}
UPLOADS = {}
PRIVATE = {}
ACCOUNT = {'id': 'composer-account', 'emailMasked': 'dr***@example.org', 'uid': 1}
account_signed_in = False
ACCOUNT_WORKS = {'remote-only'}
CLAIMS = []
ADMIN = [dict(fixture_entry(n, f'快审样本 {n}'), status='pending', reviewVersion='r1', codexConsentVersion=1, codexConsentAt=123)
         for n in (2, 3, 4)]
REVIEWS = []
REVIEW_ASSETS = []
PROTECTED_PREFIX = 'community/protected-img/875ed622-a767-4659-8768-2c0909bc95db/'
ADMIN[0]['images'][0]['params'] = {'source': 'NovelAI', 'verified': True, 'via': 'text'}
ADMIN[0]['negative'] = ''
ADMIN[0]['images'][0].update(rawTag='first image detail', negative='first image negative',
                             file='/r2/' + PROTECTED_PREFIX + 'thumb.png', original='/r2/' + PROTECTED_PREFIX + 'original.png')
ADMIN[0]['images'].append({'file': '/qa/2-b.svg', 'rawTag': 'second image detail', 'negative': ''})
ADMIN[0]['duplicateImages'] = [{'index': 0, 'ids': ['相同文件样例']}]
HISTORICAL = dict(fixture_entry(1, '历史公开作品'), id='0', status='approved',
                  catalogSource='production-public', featured=False, featuredAt=0)


def png(number):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    pos = {'base_caption': f'landscape {number}', 'char_captions': [{'char_caption': 'first'}]}
    neg = {'base_caption': f'noise {number}', 'char_captions': [{'char_caption': 'first uc'}, {'char_caption': 'second uc'}]}
    fields = {'Software': 'NovelAI', 'Source': 'NovelAI Diffusion V4.5 Full', 'Comment': json.dumps({
        'v4_prompt': {'caption': pos}, 'v4_negative_prompt': {'caption': neg}})}
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 32, 32, 8, 2, 0, 0, 0))
            + b''.join(chunk(b'tEXt', k.encode() + b'\0' + v.encode()) for k, v in fields.items())
            + chunk(b'IDAT', zlib.compress((b'\0' + bytes([80 + number * 25, 130, 165]) * 32) * 32)) + chunk(b'IEND', b''))


class Server(Handler):
    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/api/account/me':
            return self.reply({'ok': True, 'user': ACCOUNT}) if account_signed_in else self.reply({'code': 'SIGNED_OUT'}, status=401)
        if path == '/api/account/submissions':
            rows = [dict(id=key, createdAt=1200, thumbnail='', **PRIVATE[key]) for key in sorted(ACCOUNT_WORKS)]
            return self.reply({'ok': True, 'userId': ACCOUNT['id'], 'submissions': rows, 'nextCursor': None})
        if path == '/api/admin/community/topic':
            return self.reply({'ok': True, 'topic': TOPIC})
        if path == '/api/admin/community/moderation':
            return self.reply({'ok': True, 'moderation': {'mode': 'enforce', 'online': True,
                               'heartbeat': {'at': 1, 'available': False}}})
        if path == '/api/admin/community/asset':
            key = parse_qs(urlparse(self.path).query).get('key', [''])[0]
            assert self.headers.get('authorization') == 'Bearer local-fixture'
            assert key in {PROTECTED_PREFIX + 'thumb.png', PROTECTED_PREFIX + 'original.png'}
            REVIEW_ASSETS.append(key)
            return self.reply(png(2), content_type='image/png')
        if path == '/api/admin/community/stats':
            rows = [*ADMIN, HISTORICAL]
            counts = {s: sum(row['status'] == s for row in rows) for s in ('pending', 'approved', 'rejected')}
            return self.reply({'ok': True, 'previewCatalog': True, 'counts': counts, 'categories': {}, 'images': 3, 'total': len(rows)})
        if path == '/api/admin/community':
            status = parse_qs(urlparse(self.path).query).get('status', ['pending'])[0]
            rows = [row for row in ADMIN if row['status'] == status]
            if status == 'approved':
                rows.insert(1, HISTORICAL)
            return self.reply({'ok': True, 'previewCatalog': True, 'items': rows})
        return super().do_GET()

    def do_PUT(self):
        assert urlparse(self.path).path == '/api/submit-upload'
        key, part = self.headers['Idempotency-Key'], self.headers['X-Upload-Part']
        raw = self.rfile.read(int(self.headers['content-length']))
        meta = UPLOADS[key].pop(part)
        assert len(raw) == meta['size'] and hashlib.sha256(raw).hexdigest() == meta['sha256']
        if part.endswith('.preview'):
            assert self.headers['content-type'] == 'image/webp'
            assert raw.startswith(b'RIFF') and raw[8:12] == b'WEBP'
        else:
            assert part.endswith('.original') and raw.startswith(b'\x89PNG')
        return self.reply({'ok': True})

    def do_POST(self):
        global TOPIC, account_signed_in
        path = urlparse(self.path).path
        body = self.rfile.read(int(self.headers.get('content-length', 0)))
        if path == '/api/submit-upload':
            key = self.headers['Idempotency-Key']
            data = json.loads(body)
            assert key not in JOB and data['images']
            missing = {f'{i}.{kind}': image[kind] for i, image in enumerate(data['images'])
                       for kind in ('preview', 'original')}
            UPLOADS[key] = missing
            return self.reply({'ok': True, 'missing': list(missing)})
        if path == '/api/submit':
            mail = BytesParser(policy=policy.default).parsebytes(
                ('Content-Type: ' + self.headers['Content-Type'] + '\r\n\r\n').encode() + body)
            assert not any(p.get_filename() for p in mail.iter_parts()), '图片在独立上传接口传送'
            fields = {p.get_param('name', header='content-disposition'): p.get_payload(decode=True).decode()
                      for p in mail.iter_parts() if not p.get_filename()}
            key = fields['requestKey']
            assert fields['uploaded'] == '1' and key == self.headers['Idempotency-Key'] and not UPLOADS[key]
            POSTS.append(fields)
            if fields['prompt'] == 'fixture rejects this work':
                return self.reply({'error': '这张图的参数无法保存'}, status=400)
            if key not in JOB:
                JOB[key] = 'owned-' + str(len(JOB) + 1)
                PRIVATE[JOB[key]] = {'status': 'pending', 'comment': fields['comment'], 'title': fields['title']}
                if len(POSTS) == 2:
                    return self.reply({'error': '响应中断，请重试'}, status=503)
            if account_signed_in:
                assert fields['expectedUserId'] == ACCOUNT['id']
                ACCOUNT_WORKS.add(JOB[key])
            return self.reply({'ok': True, 'id': JOB[key], 'ownerToken': 'local-' + JOB[key], 'accountLinked': account_signed_in})
        data = json.loads(body)
        if path == '/api/account/code':
            return self.reply({'ok': True, 'expiresAt': 123456, 'resendAfter': 60})
        if path == '/api/account/login':
            assert data['code'] == '123456'
            account_signed_in = True
            return self.reply({'ok': True, 'user': ACCOUNT})
        if path == '/api/sync/pull':
            assert self.headers['x-expected-user-id'] == ACCOUNT['id']
            return self.reply({'ok': True, 'userId': ACCOUNT['id'], 'items': [], 'folders': [], 'memberships': [],
                               'generation': 1, 'cursor': 0, 'more': False})
        if path == '/api/sync/push':
            assert self.headers['x-expected-user-id'] == ACCOUNT['id']
            return self.reply({'ok': True, 'userId': ACCOUNT['id'], 'seq': 0, 'results': []})
        if path == '/api/account/submissions/claim':
            assert account_signed_in and data['expectedUserId'] == ACCOUNT['id']
            results = []
            for item in data['items']:
                key = item['id']
                assert item['ownerToken'] == 'local-' + key
                status = 'other_account' if key == 'owned-1' else 'linked'
                if status == 'linked':
                    ACCOUNT_WORKS.add(key)
                results.append({'id': key, 'status': status})
            CLAIMS.append(results)
            return self.reply({'ok': True, 'results': results})
        if path == '/api/community-owner':
            if self.headers.get('Authorization'):
                assert self.headers['Authorization'] == 'Bearer local-' + data['id']
            else:
                assert account_signed_in and data['id'] in ACCOUNT_WORKS
            status = PRIVATE[data['id']]
            if data['action'] == 'draft':
                approved = status['status'] == 'approved'
                fields = dict(title=status['title'], comment=status['comment'], category='整图分享',
                              tags=[], coverIndex=0, anonymous=True)
                return self.reply(dict(ok=True, id=data['id'], status=status['status'], scope='amend' if approved else 'full',
                                       fields=fields, published=fields if approved else None, images=[],
                                       prompt='landscape', negative='', limits=dict(title=60, tags=8, comment=500, prompt=8000, negative=8000)))
            if data['action'] == 'withdraw':
                status['status'] = 'withdrawn'
            if data['action'] == 'edit':
                status.update(comment=data['fields']['comment'], status='pending')
            return self.reply(dict(ok=True, id=data['id'], **status))
        if path.startswith('/api/admin/community/'):
            action = path.rsplit('/', 1)[-1]
            if action == 'preview-feature':
                assert set(data) == {'id', 'featured'} and data['id'] == HISTORICAL['id']
                assert type(data['featured']) is bool
                HISTORICAL['featured'] = data['featured']
                REVIEWS.append(dict(data, action=action))
                return self.reply({'ok': True, 'item': HISTORICAL})
            if action == 'batch':
                assert data['action'] == 'moveCategory' and data['status'] == 'approved'
                rows = [row for row in ADMIN if row['status'] == 'approved']
                assert set(data['ids']) == {row['id'] for row in rows}
                assert data['expectedReviewVersions'] == {row['id']: row['reviewVersion'] for row in rows}
                for row in rows:
                    row['category'] = [data['category']]
                    row['reviewVersion'] = 'r' + str(int(row['reviewVersion'][1:]) + 1)
                REVIEWS.append(data)
                return self.reply({'ok': True, 'succeeded': [{'id': row['id'], 'item': row} for row in rows], 'failed': []})
            if action == 'topic':
                if data['revision'] != TOPIC['revision']:
                    return self.reply({'error': '话题刚被修改'}, status=409)
                TOPIC = dict(data, revision='revision-1')
                return self.reply({'ok': True, 'topic': TOPIC})
            item = next(row for row in ADMIN if row['id'] == data['id'])
            assert data['expectedReviewVersion'] == item['reviewVersion']
            item['reviewVersion'] = 'r' + str(int(item['reviewVersion'][1:]) + 1)
            edits = data.get('edits', {})
            item.update({k: v for k, v in edits.items() if k != 'editFirstImagePrompts'})
            if edits.get('editFirstImagePrompts'):
                for name, prop in [('prompt', 'rawTag'), ('negative', 'negative')]:
                    if name in edits:
                        item['images'][0][prop] = edits[name]
            item['status'] = {'approve': 'approved', 'reject': 'rejected'}.get(action, item['status'])
            REVIEWS.append(dict(data, action=action))
            return self.reply({'ok': True, 'item': item})
        return self.reply({'ok': False}, status=405)


def main(out=OUT):
    global account_signed_in
    out.mkdir(parents=True, exist_ok=True)
    server = browser_server(ThreadingHTTPServer, Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    port = find_free_port()
    chrome = start_chrome(out / f'run-{port}', port)
    cdp = None
    try:
        cdp = CDP(page_ws_url(port, chrome))
        cdp.command('Runtime.enable')
        cdp.command('Network.enable')
        disable_motion(cdp)
        install_error_capture(cdp)
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
            localStorage.setItem('fadian-motion','off');localStorage.setItem('fadian-onboarding-v1-done','1');
            sessionStorage.setItem('fadian-account-available','1');
            sessionStorage.setItem('strings-admin-token','local-fixture');"""})
        navigate(cdp, base + '/?c=sample')
        wait_for(cdp, "document.querySelectorAll('.card').length", 'atlas init')
        wait_for(cdp, "document.querySelector('#communityModeRail')?.dataset.ready!==undefined", 'community mode rail ready')
        view = lambda w,h: cdp.command('Emulation.setDeviceMetricsOverride', {'width': w, 'height': h, 'deviceScaleFactor': 1, 'mobile': w < 600})
        view(1280, 900)
        def click(sel):
            cdp.eval(f"document.querySelector({json.dumps(sel)}).click()")
        def fill(sel, value):
            cdp.eval(f"(()=>{{const el=document.querySelector({json.dumps(sel)});el.value={json.dumps(value)};el.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
        encoded = [base64.b64encode(png(n)).decode() for n in (1, 2, 3, 4)]
        def seed_files():
            cdp.eval("window.fixtureFiles=" + json.dumps(encoded) + ".map((s,i)=>new File([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],'sample'+i+'.png',{type:'image/png'}))")
        def image_event(selector, kind, index=0):
            return cdp.eval("""((selector,kind,index)=>{
                const data=new DataTransfer();data.items.add(fixtureFiles[index]);
                const options={bubbles:true,cancelable:true,clipboardData:data,dataTransfer:data};
                const event=kind==='paste'?new ClipboardEvent(kind,options):new DragEvent(kind,options);
                document.querySelector(selector).dispatchEvent(event);
                return event.defaultPrevented;
            })(""" + ','.join(map(json.dumps, [selector, kind, index])) + ')')
        def check_unclaimed(selector, *, editor_handles_paste=False):
            for kind in ('dragenter', 'dragover', 'drop'):
                assert not image_event(selector, kind), (selector, kind)
                hint = cdp.eval("document.querySelector('.community-drop-message:not([hidden])')?.textContent")
                assert not hint, (selector, kind, hint)
            assert image_event(selector, 'paste') == editor_handles_paste, (selector, 'paste')
            assert not cdp.eval("Boolean(document.querySelector('#submitMask, #communityInspector'))"), selector

        atlas_requests = {}
        def check_atlas_surface(selector, name):
            settle(cdp)
            start = len(cdp.events)
            check_unclaimed(selector)
            settle(cdp)
            traffic = [(e['params']['request']['url'].removeprefix(base), [
                       frame['functionName'] for frame in e['params'].get('initiator', {}).get('stack', {}).get('callFrames', [])])
                       for e in cdp.events[start:]
                       if e['method'] == 'Network.requestWillBeSent'
                       and e['params'].get('type') in ('Fetch', 'XHR', 'Script')]
            # The site's scheduled refresh can overlap a drag or paste in search results.
            traffic = [(url, stack) for url, stack in traffic
                       if url.split('?', 1)[0] != '/api/community' or 'refreshVisible' not in stack]
            assert not traffic and not POSTS, (name, traffic, POSTS)
            assert not cdp.eval("Boolean(document.querySelector('#submitMask, #communityInspector, .community-drop-message'))"), name
            atlas_requests[name] = traffic

        seed_files()
        check_atlas_surface('body', 'atlas')
        check_unclaimed('#search')
        click('#tagRelayBtn')
        wait_for(cdp, "document.querySelector('#relayEditorSurface-positive textarea')?.offsetWidth>0", 'relay open')
        check_unclaimed('#tagRelayRail')
        check_unclaimed('#relayEditorSurface-positive textarea', editor_handles_paste=True)
        click('#tagRelayRailClose')
        wait_for(cdp, "document.querySelector('#tagRelayRail').classList.contains('closed')", 'relay closed')
        fill('#search', 'landscape')
        wait_for(cdp, "history.state?.route?.siteSearch && history.state.route.q==='landscape' && document.querySelectorAll('.card').length>0", 'site search with matches')
        check_atlas_surface('#masonry', 'site-search-results')
        fill('#search', 'unlistedrainfall')
        wait_for(cdp, "history.state?.route?.siteSearch && document.querySelector('#searchStatus')?.dataset.kind==='empty' && !document.querySelector('.card')", 'empty site search')
        check_atlas_surface('#searchStatus', 'site-search-empty')
        assert cdp.eval("document.querySelector('#search').value==='unlistedrainfall'")
        navigate(cdp, base + '/?c=sample')
        wait_for(cdp, "document.querySelectorAll('.card').length", 'back to atlas')
        seed_files()
        click('#settingsBtn')
        wait_for(cdp, "Boolean(document.querySelector('#settings.show'))", 'open settings')
        check_unclaimed('#settings')
        assert cdp.eval("Boolean(document.querySelector('#settings.show'))")
        click('#settingsClose')
        wait_for(cdp, "!document.querySelector('#settings.show')", 'close settings')
        click('#moreBtn')
        wait_for(cdp, "document.querySelector('#communityInspectorMenu')?.offsetWidth>0", 'inspector in More menu')
        click('#communityInspectorMenu')
        wait_for(cdp, "document.querySelector('#communityInspector.show .sub-drop')?.offsetWidth>0", 'open inspector')
        assert image_event('#communityInspector .sub-drop', 'drop')
        wait_for(cdp, "document.querySelector('#communityInspector [data-inspect-full]')?.textContent.includes('second uc')", 'local parse')
        assert cdp.eval("document.querySelector('#communityInspector b').textContent.includes('NAI v4.5')")
        cdp.eval("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.qaClipboard=text}}})")
        click('#communityInspector [data-copy]')
        wait_for(cdp, "window.qaClipboard?.startsWith('landscape 1') && window.qaClipboard.includes('second uc')", 'copy original image parameters')
        cdp.eval("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('fixture denied')}}});document.execCommand=()=>false")
        click('#communityInspector [data-copy]')
        wait_for(cdp, "document.querySelector('#clipboardFallback.show textarea')?.value===window.qaClipboard", 'manual fallback for the same image parameters')
        click('#clipboardFallback [data-clipboard-close]')
        wait_for(cdp, "!document.querySelector('#clipboardFallback.show')", 'return to inspector')
        assert not POSTS
        screenshot(cdp, out, 'local-inspector')
        click('#communityInspector [data-submit]')
        wait_for(cdp, "document.querySelectorAll('.sub-preview').length === 1", 'inspected image in composer')
        assert cdp.eval("document.querySelector('#subPrompt').value === 'landscape 1' && !document.querySelector('#subConsent').checked")
        assert cdp.eval("document.querySelector('#subCharacters [data-char-field=prompt]').offsetWidth>0 && document.querySelector('#subPromptSrc').textContent.includes('NAI v4.5')")
        assert image_event('#submitMask', 'paste', 1)
        wait_for(cdp, "document.querySelectorAll('.sub-preview').length === 2", 'pasted image')
        click('[data-pick="1"]')
        assert cdp.eval("document.querySelector('#subPrompt').value === 'landscape 2' && document.querySelector('#subNegative').value === 'noise 2'")
        screenshot(cdp, out, 'set-editor')
        click('[data-mode="batch"]')
        assert cdp.eval("document.querySelectorAll('.compose-batch-row').length===2")
        assert cdp.eval("!document.querySelector('.compose-main:not([hidden])') && [...document.querySelectorAll('[data-batch-field=prompt]')].every(el=>el.offsetWidth>0)")
        assert cdp.eval("document.querySelector('#subBatchLimit').hidden")
        assert image_event('#submitMask', 'paste', 2)
        wait_for(cdp, "document.querySelectorAll('.compose-batch-row').length===3", 'three images exceed guest daily limit')
        assert cdp.eval("!document.querySelector('#subBatchLimit').hidden && document.querySelector('#subBatchLimit').textContent.includes('2 篇')")
        click('[data-batch-index="2"] [data-remove]')
        assert cdp.eval("document.querySelector('#subBatchLimit').hidden")
        fill('[data-batch-index="1"] [data-batch-field=prompt]', 'landscape 2 edited')
        # 2026-11-30 起不收 NSFW 投稿：没有 NSFW 勾选，只留提示
        assert cdp.eval("!document.querySelector('#subBatchNsfw, #subNsfw, [data-batch-field=nsfw]')")
        assert cdp.eval("(()=>{const el=document.querySelector('.compose-nsfw-note');return !!el.offsetParent && el.textContent.includes('本站不接收 NSFW 类投稿')})()"), '逐张投稿时也看得到不收 NSFW 的提示'
        click('[data-batch-index="1"] [data-batch-field=category]')
        click('#submitMask [role=option][data-value="构图动作"]')
        click('#subGo')
        assert not POSTS and '授权' in cdp.eval("document.querySelector('#subErr').textContent")
        assert cdp.eval("!document.querySelector('#subName') && !document.querySelector('#subAuthorUrl')")
        assert cdp.eval("document.querySelector('#subBylineName')?.textContent === '匿名投稿' && document.querySelector('#subAnonymousWrap')?.hidden")
        click('#subConsent')
        click('#subGo')
        wait_for(cdp, "document.querySelector('#subErr').textContent.includes('响应中断')", 'recoverable response failure')
        click('#subGo')
        wait_for(cdp, "!document.querySelector('#subSuccess').hidden", 'batch retry success')
        assert len(POSTS) == 3 and len(JOB) == 2 and POSTS[1]['requestKey'] == POSTS[2]['requestKey'] != POSTS[0]['requestKey']
        # 首批两张及失败重试都在登录之前。游客显式匿名，认领后再按当前账号资料显示公开署名。
        assert all('allowCodex' not in post and post['consent'] == '1' and post['submitter'] == ''
                   and post['authorUrl'] == '' and post['anonymous'] == '1' and post['expectedUserId'] == ''
                   for post in POSTS[:3])
        assert json.loads(POSTS[0]['imagesMeta'])[0]['characterPrompts'][1]['negative'] == 'second uc'
        assert POSTS[1]['prompt'] == 'landscape 2 edited' and POSTS[1]['category'] == '构图动作' and POSTS[0]['model'] == 'NAI v4.5'
        click('#subSuccess [data-my-submissions-open]')
        wait_for(cdp, "document.querySelectorAll('.msb-card .state-pending').length===2", 'private status')
        assert cdp.eval("[...document.querySelectorAll('.compose-owner-thumb')].every(el=>el.tagName==='IMG' && el.src.startsWith('data:image/jpeg;base64,'))")
        click('[data-my-submissions-close]')
        navigate(cdp, base + '/?c=community')
        wait_for(cdp, "document.querySelector('#communityHubNav [data-my-submissions-open]')?.offsetWidth>0", 'my submissions in gallery')
        seed_files()
        wait_for(cdp, "document.querySelector('[data-hub-join]')?.offsetWidth>0", 'gallery topic')
        click('[data-hub-join]')
        wait_for(cdp, """document.querySelector('#submitMask.show .sub-topic-campaign[data-topic-tag="雾中街景"]')?.getAttribute('aria-pressed')==='true'""", 'topic fills the tag')
        assert cdp.eval("document.querySelector('#subContext span').textContent==='参与话题 · 雾中街景'")
        click('[data-close-submit]')
        wait_for(cdp, "!document.querySelector('#submitMask.show')", 'close topic draft')
        image_event('body', 'dragenter')
        assert cdp.eval("document.querySelector('.community-drop-message:not([hidden])')?.textContent.includes('投稿')")
        assert image_event('body', 'dragover') and image_event('body', 'drop')
        wait_for(cdp, "document.querySelector('#submitMask.show .sub-preview')?.offsetWidth>0", 'gallery drop opens a draft')
        assert cdp.eval("document.querySelector('#subPrompt').value==='landscape 1' && !document.querySelector('#communityInspector.show')")
        assert not cdp.eval("Boolean(document.querySelector('.community-drop-message:not([hidden])'))")
        click('[data-close-submit]')
        wait_for(cdp, "!document.querySelector('#submitMask.show')", 'close dropped draft')
        assert image_event('body', 'paste', 1)
        wait_for(cdp, "document.querySelectorAll('#submitMask.show .sub-preview').length===2", 'gallery paste adds to the existing draft')
        click('[data-pick="1"]')
        assert cdp.eval("document.querySelector('#subPrompt').value==='landscape 2'")
        click('[data-close-submit]')
        wait_for(cdp, "!document.querySelector('#submitMask.show')", 'close pasted draft')
        click('#communityHubNav [data-my-submissions-open]')
        wait_for(cdp, "document.querySelectorAll('.msb-card .state-pending').length===2", 'reopen private status')
        PRIVATE['owned-1']['status'] = 'approved'
        Fixtures.entries.append(dict(fixture_entry(13, '刚公开的我的投稿'), id='owned-1'))
        cdp.eval("window.dispatchEvent(new Event('focus'))")
        wait_for(cdp, "document.querySelector('[data-ms-drawer=owned-1] .msb-media-status')?.textContent==='已公开'", 'open private receipt refreshes on approval')
        click('[data-ms-drawer=owned-2]')
        click('[data-owner-action=edit]')
        wait_for(cdp, "Boolean(document.querySelector('#ownerEditComment'))", 'pending edit form')
        cdp.eval("document.querySelector('#ownerEditComment').focus()")
        fill('#ownerEditComment', '改后的说明')
        Fixtures.entries.append(fixture_entry(11, '编辑期间获准的新作品'))
        # 紧邻的 focus 会被合并。模拟另一篇投稿刚更新，走主站的强制刷新入口。
        cdp.eval("document.dispatchEvent(new CustomEvent('community:owner-changed'))")
        wait_for(cdp, "(async()=>{const {state}=await import('/assets/app/state.js');return state.codex?.entries.some(e=>e.id==='qa-community-011')})()", 'public refresh while typing')
        assert cdp.eval("document.activeElement===document.querySelector('#ownerEditComment') && document.activeElement.value==='改后的说明'"), 'public refresh must preserve the focused comment draft'
        cdp.eval("document.querySelector('[data-owner-action=save]').focus()")
        click('[data-owner-action=save]')
        wait_for(cdp, "document.querySelector('[data-owner-message]').textContent.includes('已保存修改')", 'private edit')
        assert cdp.eval("document.activeElement.matches('[data-owner-action=edit]')"), 'saving returns keyboard focus to the edited work'
        click('[data-owner-action=withdraw]')
        click('[data-owner-action=confirm-withdraw]')
        wait_for(cdp, "document.querySelector('.my-submissions-list').textContent.includes('已撤回')", 'private withdraw')
        assert any(row['comment'] == '改后的说明' for row in PRIVATE.values())
        check_no_errors(cdp)

        # 匿名成功后只认领本次作品；另一台设备的稿件只用会话即可管理。
        PRIVATE['remote-only'] = {'status': 'rejected', 'comment': '', 'title': '另一台设备的作品', 'reason': '缺少说明'}
        navigate(cdp, base + '/?c=community')
        seed_files()
        wait_for(cdp, "document.querySelector('[data-hub-join]')?.offsetWidth>0", 'gallery ready for account test')
        assert image_event('body', 'drop')
        wait_for(cdp, "document.querySelector('#subAccount [data-submit-login]')?.offsetWidth>0 && !!document.querySelector('.sub-preview')", 'guest draft')
        fill('#subTitle', '保留标题')
        fill('#subComment', '保留说明')
        click('[data-submit-login]')
        wait_for(cdp, "!!document.querySelector('#accountDialog.show #accountEmailInput')", 'login above draft')
        click('#accountDialog [data-dialog-close]')
        wait_for(cdp, "!document.querySelector('#accountDialog.show') && !!document.querySelector('#submitMask.show')", 'return to draft')
        assert cdp.eval("document.querySelector('#subTitle').value==='保留标题' && document.querySelector('#subComment').value==='保留说明' && document.querySelector('#subPreviewImage').src.startsWith('blob:')")
        click('#subConsent')
        click('#subGo')
        wait_for(cdp, "document.querySelector('[data-bind-submission]')?.offsetWidth>0", 'explicit success claim button')
        assert cdp.eval("document.querySelector('#subClaimNote')?.textContent.includes('公开页面改用账号署名') && !document.querySelector('#subClaimNote').hidden"), 'receipt explains what is public after claim'
        click('[data-bind-submission]')
        fill('#accountEmailInput', 'draft@example.org')
        click('#accountDialog [data-send]')
        wait_for(cdp, "!!document.querySelector('#accountDialog .otp-cell')", 'login code')
        fill('#accountDialog .otp-cell', '123456')
        wait_for(cdp, "document.querySelector('#subSuccessNote').textContent.includes('已加入账号')", 'login and bind single work')
        assert cdp.eval("document.querySelector('#subClaimNote').hidden"), 'claim guidance dismisses with claim action'
        assert CLAIMS == [[{'id': 'owned-3', 'status': 'linked'}]], CLAIMS
        click('#subSuccess [data-my-submissions-open]')
        wait_for(cdp, "document.querySelector('[data-claim-action=claim]')?.offsetWidth>0", 'local and cross-device works')
        assert cdp.eval("document.querySelector('[data-claim-card]').textContent.includes('公开页面改用账号署名')"), 'bulk claim explains what is public'
        assert cdp.eval("document.querySelectorAll('.compose-owner-record').length===4")
        click('[data-owner-filter=rejected]')
        assert cdp.eval("document.querySelectorAll('.compose-owner-record').length===1")
        click('[data-ms-drawer=remote-only]')
        assert cdp.eval("document.querySelector('.msb-drawer').textContent.includes('缺少说明')")
        click('[data-owner-action=withdraw][data-id=remote-only]')
        click('[data-owner-action=confirm-withdraw]')
        wait_for(cdp, "document.querySelector('[data-owner-message]').textContent.includes('已撤回')", 'session-only withdrawal')
        click('[data-ms-drawer-close]')
        click('[data-owner-filter=""]')
        click('[data-claim-action=claim]')
        wait_for(cdp, "document.querySelector('[data-claim-report]').textContent.includes('已在另一个账号下') && !document.querySelector('[data-claim-action=claim]')", 'manual claim outcomes')
        assert len(CLAIMS) == 2 and {r['id'] for r in CLAIMS[1]} == {'owned-1', 'owned-2'}
        screenshot(cdp, out, 'account-submissions')
        check_no_errors(cdp)

        account_signed_in = False
        navigate(cdp, base + '/?c=community')
        wait_for(cdp, "document.querySelector('[data-hub-join]')?.offsetWidth>0", 'gallery after session expired')
        seed_files()
        assert image_event('body', 'drop')
        wait_for(cdp, "document.querySelector('#subAccount [data-submit-login]')?.offsetWidth>0 && !!document.querySelector('.sub-preview')", 'draft after expiry')
        fill('#subTitle', '登录前填的标题')
        fill('#subComment', '登录前填的说明')
        click('[data-submit-login]')
        wait_for(cdp, "!!document.querySelector('#accountDialog.show #accountEmailInput')", 'login form after session expiry')
        fill('#accountEmailInput', 'draft@example.org')
        click('#accountDialog [data-send]')
        wait_for(cdp, "!!document.querySelector('#accountDialog .otp-cell')", 'draft login code')
        cdp.eval("""(() => {
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && key === 'fadian-account-hint') throw new DOMException('full', 'QuotaExceededError');
                return setItem.call(this, key, value);
            };
        })()""")
        fill('#accountDialog .otp-cell', '123456')
        wait_for(cdp, "!document.querySelector('#accountDialog.show') && !!document.querySelector('#submitMask.show') && document.querySelector('#subAccount').hidden", 'signed-in draft hides the guest strip')
        assert cdp.eval("document.querySelector('#subBylineName')?.textContent === '用户 #1' && !document.querySelector('[data-submit-edit-profile]')?.hidden && !document.querySelector('#subAnonymousWrap')?.hidden")
        assert cdp.eval("document.querySelector('#subTitle').value==='登录前填的标题' && document.querySelector('#subComment').value==='登录前填的说明' && document.querySelector('.sub-preview img').src.startsWith('blob:')")
        click('#subConsent')
        click('#subGo')
        wait_for(cdp, "document.querySelector('#subSuccess')?.offsetWidth > 0 && document.querySelector('[data-bind-submission]').hidden", 'signed-in submission needs no claim')
        assert len(CLAIMS) == 2 and POSTS[-1]['expectedUserId'] == ACCOUNT['id'] and POSTS[-1]['anonymous'] == '0'
        assert JOB[POSTS[-1]['requestKey']] in ACCOUNT_WORKS
        assert cdp.eval("localStorage.getItem('fadian-account-hint')===null")
        ACCOUNT['deleteAccountUrl'] = 'https://novelai.quicktagcloud.com/'
        navigate(cdp, base + '/?c=community')
        wait_for(cdp, "(async()=>{const m=await import('/assets/app/account-slots.js');return m.submissionAccountState().user?.id==='composer-account'})()", 'restores session without local hint')
        cdp.eval("(async()=>{const {openAccount}=await import('/assets/app/account-ui.js');openAccount('security')})()")
        wait_for(cdp, "document.querySelector('[data-delete-on-main] a')?.href==='https://novelai.quicktagcloud.com/' && document.querySelector('[data-delete-controls]').hidden", 'preview links to formal account deletion')
        click('#accountDialog [data-dialog-close]')
        wait_for(cdp, "!document.querySelector('#accountDialog.show')", 'close security dialogue')
        ACCOUNT.pop('deleteAccountUrl')
        cdp.eval("""(async () => {
            const { favoritesSync, CLOUD_MIRROR_KEY } = await import('/assets/app/favorites-sync.js');
            const { openAccount } = await import('/assets/app/account-ui.js');
            const sync = favoritesSync();
            localStorage.removeItem(CLOUD_MIRROR_KEY);
            await sync.syncNow();
            const previewLink = sync.previewLink;
            sync.previewLink = () => new Promise(resolve => {
                window.replyToMergePreview = () => {
                    sync.previewLink = previewLink;
                    resolve({ local: 2, cloud: 1, merged: 3, localOnly: 2 });
                };
            });
            openAccount();
        })()""")
        wait_for(cdp, "Boolean(document.querySelector('#accountDialog.show [data-merge]'))", 'first merge action available')
        click('#accountDialog [data-merge]')
        wait_for(cdp, "Boolean(window.replyToMergePreview)", 'first merge preview in flight')
        click('#accountDialog [data-dialog-close]')
        wait_for(cdp, "!document.querySelector('#accountDialog.show')", 'leave first merge preview')
        cdp.eval("window.replyToMergePreview()")
        settle(cdp)
        assert cdp.eval("!document.querySelector('#accountDialog.show')"), 'late merge preview must not reopen dismissed dialogue'
        seed_files()
        # 在面板首次加载前连续收到三次粘贴，不能让第一张打开的历史层吞掉后两张。
        assert cdp.eval("""[0, 1, 2].every(i => {
            const data = new DataTransfer();
            data.items.add(fixtureFiles[i]);
            const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
            document.body.dispatchEvent(event);
            return event.defaultPrevented;
        })""")
        wait_for(cdp, "document.querySelectorAll('#submitMask.show .sub-preview').length===3", 'three-image batch')
        assert cdp.eval("history.state.layers.filter(layer => layer.id === 'submitMask').length === 1")
        click('[data-mode=batch]')
        fill('[data-batch-index="1"] [data-batch-field=prompt]', 'fixture rejects this work')
        click('#subAnonymous')
        assert cdp.eval("document.querySelector('#subBylineName')?.textContent === '匿名投稿'")
        click('#subConsent')
        previous_posts = len(POSTS)
        click('#subGo')
        wait_for(cdp, "document.querySelector('#subErr').textContent.includes('无法保存')", 'definite refusal after first item')
        assert len(POSTS) == previous_posts + 2
        assert cdp.eval("!document.querySelector('#subBatch [data-remove=\"0\"]')")
        click('#subBatch [data-remove="1"]')
        click('#subGo')
        wait_for(cdp, "document.querySelector('#subSuccess')?.offsetWidth>0", 'third succeeds after removing rejected item')
        assert [post['prompt'] for post in POSTS[previous_posts:]] == ['landscape 1', 'fixture rejects this work', 'landscape 3']
        assert all(post['anonymous'] == '1' for post in POSTS[previous_posts:])
        check_no_errors(cdp)
        click('[data-close-submit]')
        wait_for(cdp, "!document.querySelector('#submitMask.show')", 'close composer before checking logout')
        cdp.eval("""(async () => {
            const { openAccount } = await import('/assets/app/account-ui.js');
            const fetch = window.fetch;
            window.newAccount = { id: 'new-browser-account', emailMasked: 'ne***@example.org' };
            window.fetch = (url, init) => {
                if (url === '/api/account/logout') {
                    window.logoutBody = JSON.parse(init.body);
                    return new Promise(resolve => {
                        window.finishOldLogout = () => resolve(Response.json({ ok: true }));
                    });
                }
                if (url === '/api/account/me') return Promise.resolve(Response.json({ ok: true, user: newAccount }));
                if (init?.headers?.['x-expected-user-id'] === newAccount.id) {
                    const base = { ok: true, userId: newAccount.id };
                    if (url === '/api/sync/pull') return Promise.resolve(Response.json({
                        ...base, items: [], folders: [], memberships: [], generation: 1, cursor: 0, more: false,
                    }));
                    if (url === '/api/sync/push') return Promise.resolve(Response.json({ ...base, seq: 0, results: [] }));
                }
                return fetch(url, init);
            };
            openAccount('security');
        })()""")
        click('[data-logout-all]')
        click('[data-confirm-all]')
        wait_for(cdp, "window.logoutBody?.expectedUserId==='composer-account' && window.logoutBody.all", 'logout captured the initiating account')
        cdp.eval("""(async () => {
            const { CLOUD_MIRROR_KEY, emptyMirror } = await import('/assets/app/favorites-sync.js');
            localStorage.setItem(CLOUD_MIRROR_KEY, JSON.stringify(emptyMirror(window.newAccount.id)));
            const key = 'fadian-account-hint';
            const value = JSON.stringify(window.newAccount);
            localStorage.setItem(key, value);
            window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
        })()""")
        current_account = "(async()=>{const {submissionAccountState}=await import('/assets/app/account-slots.js');return submissionAccountState().user?.id==='new-browser-account'})()"
        wait_for(cdp, current_account, 'switch to new account while previous logout awaits')
        cdp.eval("window.finishOldLogout()")
        settle(cdp)
        assert cdp.eval(current_account) and cdp.eval("JSON.parse(localStorage.getItem('fadian-account-hint')).id==='new-browser-account' && JSON.parse(localStorage.getItem('fadian-favs-cloud')).userId==='new-browser-account'")

        navigate(cdp, base + '/review.html')
        wait_for(cdp, "!document.querySelector('#app').hidden", 'review login')
        cdp.eval("""(() => {
            const revoke = URL.revokeObjectURL;
            window.revokedReviewMedia = [];
            URL.revokeObjectURL = url => { revokedReviewMedia.push(url); revoke(url); };
        })()""")
        wait_for(cdp, "document.querySelector('[data-moderation-nav]').textContent.includes('中转站暂不可用')", 'show degraded provider independently of runner heartbeat')
        click('#communityTopicBtn')
        wait_for(cdp, "!document.querySelector('#communityTopicDialog [type=submit]').disabled", 'load editable topic')
        fill('#communityTopicDialog [name=title]', '雨夜光影')
        fill('#communityTopicDialog [name=tag]', '雨夜')
        click('#communityTopicDialog [type=submit]')
        wait_for(cdp, "!document.querySelector('#communityTopicDialog').open", 'save topic')
        assert TOPIC['tag'] == '雨夜'
        click('[data-view=content]')
        wait_for(cdp, "Boolean(document.querySelector('#editFeatured'))", 'review editor')
        assert '已验证原图参数' in cdp.eval("document.querySelector('.review-signals').innerText")
        assert '相同文件样例' in cdp.eval("document.querySelector('.review-signals').innerText")
        assert cdp.eval("document.querySelector('#editPrompt').value") == 'first image detail'
        wait_for(cdp, """[...document.querySelectorAll('[data-protected-image]')].filter(image => image.naturalWidth === 32).length === 3""",
                 'protected moderation thumbnails load in queue and editor')
        assert set(REVIEW_ASSETS) == {PROTECTED_PREFIX + 'thumb.png'}
        original_link = '[data-cover-preview]'
        click(original_link)
        wait_for(cdp, "document.querySelector('.review-image-preview img:not([hidden])')?.naturalWidth === 32",
                 'protected original opens in the image preview')
        assert REVIEW_ASSETS[-1] == PROTECTED_PREFIX + 'original.png'
        original_blob = cdp.eval("document.querySelector('.review-image-preview img').src")
        cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, key:'a'}))")
        assert ADMIN[0]['status'] == 'pending'
        cdp.command('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
        cdp.command('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
        wait_for(cdp, "!document.querySelector('.review-image-preview')", 'close protected original preview')
        assert original_blob in cdp.eval('revokedReviewMedia')
        assert cdp.eval("document.querySelector('#detail').dataset.open === 'true'")
        row_blob = cdp.eval("document.querySelector('#list [data-protected-image]').src")
        click('#reloadBtn')
        wait_for(cdp, """[...document.querySelectorAll('[data-protected-image]')].filter(image => image.naturalWidth === 32).length === 3""",
                 'reload protected review queue')
        assert row_blob in cdp.eval('revokedReviewMedia')
        cover_blob = cdp.eval("document.querySelector('[data-cover-preview-image]').src")
        click('input[name="coverIndex"][value="1"]')
        assert cdp.eval("document.querySelector('[data-cover-preview-image]').getAttribute('src')") == '/qa/2-b.svg'
        assert cdp.eval("document.querySelector('[data-cover-preview]').getAttribute('href')") == '/qa/2-b.svg'
        assert cover_blob in cdp.eval('revokedReviewMedia')
        assert cdp.eval("document.querySelector('#editNegative').value") == 'first image negative'
        fill('#editNegative', '')
        fill('#editTitle','仍在编辑的详情标题')
        click('.queue-review-card:nth-of-type(2) [data-queue-action=nsfw]')
        wait_for(cdp, "document.querySelector('.queue-review-card:nth-of-type(2) [data-queue-action=nsfw]').textContent.includes('常规级')", 'other pending card rating')
        assert cdp.eval("document.querySelector('#editTitle').value==='仍在编辑的详情标题'")
        assert REVIEWS[-1]['id'] == ADMIN[1]['id'] and REVIEWS[-1]['edits'] == {'nsfw': True}
        def key(k):
            cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:" + json.dumps(k) + "}))")
        key('n')
        assert cdp.eval("document.querySelector('#editNsfw').checked")
        key('f')
        wait_for(cdp, "document.querySelectorAll('.content-row').length===2", 'feature and approve')
        assert REVIEWS[-1]['edits']['featured'] and REVIEWS[-1]['edits']['nsfw']
        edits = REVIEWS[-1]['edits']
        assert edits['editFirstImagePrompts'] and edits['coverIndex'] == 1 and edits['negative'] == '' and 'prompt' not in edits
        assert ADMIN[0]['images'][0]['negative'] == '' and ADMIN[0]['images'][1]['rawTag'] == 'second image detail'
        key('r')
        wait_for(cdp, "document.querySelector('#reviewRejectBox').open", 'reject reason')
        fill('#reviewRejectReason', '请补全提示词后重投')
        click('#reviewRejectBox [data-action=reject]')
        wait_for(cdp, "document.querySelectorAll('.content-row').length===1", 'reason submitted')
        assert REVIEWS[-1]['publicReason'] == '请补全提示词后重投'
        view(390, 844)
        screenshot(cdp, out, 'mobile-review')
        assert cdp.eval("document.querySelector('[data-action=approve]').getBoundingClientRect().height>=44")
        assert cdp.eval("document.documentElement.scrollWidth<=innerWidth+1")
        click('#detail [data-detail-close]')
        wait_for(cdp, "!document.body.classList.contains('detail-open')", 'mobile list view')
        click('.queue-review-card [data-queue-action=nsfw]')
        wait_for(cdp, "document.querySelector('.queue-review-card [data-queue-action=nsfw]').textContent.includes('常规级')", 'in-card rating saved')
        assert cdp.eval("!document.body.classList.contains('detail-open')")
        click('.queue-review-card [data-queue-action=approve]')
        wait_for(cdp, "document.querySelectorAll('.content-row').length===0", 'mobile approve')
        ADMIN[0].update(publishedAt=100, moderation={'decision': 'approve', 'applied': 'approve', 'checkedAt': 100})
        ADMIN[2].update(publishedAt=200, moderation={'decision': 'reject', 'applied': 'reject', 'checkedAt': 100})
        click('#empty [data-open-published]')
        wait_for(cdp, """Boolean(document.querySelector('[data-pick-id="0"]'))""", 'historical work reachable from empty pending queue')
        auto = f"document.querySelector('[data-id={json.dumps(ADMIN[0]['id'])}]')"
        overturned = f"document.querySelector('[data-id={json.dumps(ADMIN[2]['id'])}]')"
        assert '机审自动通过' in cdp.eval(f'{auto}.textContent')
        assert '机审曾自动退回' in cdp.eval(f'{overturned}.textContent')

        def filter_moderation(value):
            cdp.eval(f"""(() => {{
                const filter = document.querySelector('#moderationFilter');
                filter.value = {json.dumps(value)};
                filter.dispatchEvent(new Event('change', {{bubbles: true}}));
            }})()""")

        filter_moderation('auto')
        assert cdp.eval(f'Boolean({auto}) && !{overturned}')
        filter_moderation('manual')
        assert cdp.eval(f'!{auto} && Boolean({overturned})')
        filter_moderation('')
        click('[data-pick-id="0"]')
        assert cdp.eval("document.querySelector('#detail [data-action]').dataset.action==='preview-feature' && document.querySelectorAll('#detail [data-action]').length===1")
        assert cdp.eval("!document.querySelector('#editTitle, #editNominate, #editNsfw, input[name=coverIndex]')")
        click('input[name=galleryIndex][value="0"]')
        assert cdp.eval("document.querySelector('#detail').dataset.dirty==='false'")
        click('#editFeatured')
        click('[data-action=preview-feature]')
        history_row = """document.querySelector('[data-id="0"]')"""
        wait_for(cdp, f"{history_row}.textContent.includes('预览精选')", 'preview feature badge after save')
        assert HISTORICAL['featured'] and REVIEWS[-1] == {'action': 'preview-feature', 'id': '0', 'featured': True}
        click('#reloadBtn')
        wait_for(cdp, f"{history_row}?.textContent.includes('预览精选') && document.querySelector('#editFeatured')?.checked", 'saved preview selection after refresh')
        click('#editFeatured')
        click('[data-action=preview-feature]')
        wait_for(cdp, f"!{history_row}.textContent.includes('预览精选')", 'clear the preview feature badge')
        assert not HISTORICAL['featured'] and REVIEWS[-1] == {'action': 'preview-feature', 'id': '0', 'featured': False}
        key(' ')
        assert cdp.eval("!document.querySelector('[data-batch-action]')")
        click('#detail [data-detail-close]')
        click('#selectAllVisible')
        assert cdp.eval("document.querySelectorAll('[data-select-id]:checked').length === 2")
        assert '已选 2 条' in cdp.eval("document.querySelector('#toolbar').innerText")
        assert not cdp.eval(f"{history_row}.querySelector('[data-select-id]') !== null")
        cdp.eval("document.querySelector('#batchCategory').value='整图分享'")
        click('[data-batch-action=moveCategory]')
        wait_for(cdp, "!document.querySelector('[data-batch-action]')", 'bulk edit includes only local approved submissions')
        assert REVIEWS[-1]['action'] == 'moveCategory' and '0' not in REVIEWS[-1]['ids']
        click('[data-view=dashboard]')
        wait_for(cdp, "Boolean(document.querySelector('#dashboardPanel [data-open-published]'))", 'dashboard feature shortcut')
        click('#dashboardPanel [data-open-published]')
        wait_for(cdp, f"{history_row} && !{history_row}.textContent.includes('预览精选')", 'dashboard opens the saved catalog')
        click(f'[data-pick-id="{ADMIN[0]["id"]}"]')
        click('input[name="coverIndex"][value="0"]')
        wait_for(cdp, "document.querySelector('[data-cover-preview-image]')?.naturalWidth === 32", 'preview the imported cover again')
        cdp.eval("window.confirm = () => true")
        active_blob = cdp.eval("document.querySelector('[data-cover-preview-image]').src")
        click('#logoutBtn')
        wait_for(cdp, "document.querySelector('#app').hidden", 'review logout')
        assert active_blob in cdp.eval('revokedReviewMedia')
        assert not cdp.eval("document.querySelector('img[data-protected-image][src]') !== null")
        check_no_errors(cdp)
        (out / 'composer-report.json').write_text(json.dumps({
            'status': 'PASS', 'atlasUnclaimedRequests': atlas_requests, 'inspectionSubmitRequests': 0,
            'unclaimed': ['search input', 'relay panel and textarea', 'settings dialog'],
            'galleryDrafts': ['drop', 'paste', 'removing definitively rejected work after partial success'], 'submittedFixtureWorks': len(JOB),
            'accountSubmissions': ['draft login and cancel preserve files and fields', 'claim only submitted work',
                                   'account and local receipts deduplicated', 'status filters and rejection reason',
                                   'session-only withdrawal', 'explicit claim with conflict', 'signed-in submission',
                                   'refresh active receipts', 'session recovery without local hint', 'preview formal deletion link',
                                   'ignore dismissed merge preview', 'late logout keeps newly signed in account'],
            'previewFeatured': ['dashboard', 'empty pending', 'feature', 'refresh', 'clear', 'excluded from batch'],
            'moderationReview': ['provider outage with live runner', 'automatic approval filter', 'manually overturned rejection',
                                 'restricted images in queue and editor', 'lazy original preview', 'revoke on close, switch and logout']
        }, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('PASS atlas and site search, local inspection, gallery drafts, batch retry, account login with draft, claim, filters, session withdrawal, topic, review hotkeys, mobile controls')
        return 0
    except Exception:
        if cdp:
            screenshot(cdp, out, 'failure')
            print('投稿状态', cdp.eval("document.querySelector('#subErr')?.textContent"), '已提交请求', len(POSTS))
        raise
    finally:
        if cdp: cdp.close()
        chrome.terminate()
        chrome.wait(timeout=10)
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out-dir', type=Path, default=OUT)
    raise SystemExit(main(parser.parse_args().out_dir.resolve()))

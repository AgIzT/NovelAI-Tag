"""Loopback-only browser regression for the community composer and review UI."""
import base64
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

from verify_community_codex import Handler, fixture_entry
from verify_ui import (CDP, ROOT, find_free_port, start_chrome, page_ws_url, navigate,
                       install_error_capture, disable_motion, wait_for, check_no_errors, screenshot)

OUT = ROOT / 'output' / 'playwright' / 'community-composer'
TOPIC = {'title': '', 'tag': '', 'revision': ''}
POSTS = []
JOB = {}
PRIVATE = {}
ADMIN = [dict(fixture_entry(n, f'快审样本 {n}'), status='pending', codexConsentVersion=1, codexConsentAt=123)
         for n in (2, 3, 4)]
REVIEWS = []
ADMIN[0]['images'][0]['params'] = {'source': 'NovelAI', 'verified': True, 'via': 'text'}
ADMIN[0]['duplicateImages'] = [{'index': 0, 'ids': ['相同文件样例']}]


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
        if path == '/api/admin/community/topic':
            return self.reply({'ok': True, 'topic': TOPIC})
        if path == '/api/admin/community/stats':
            return self.reply({'counts': {'pending': len(ADMIN)}, 'categories': {}, 'images': 3, 'total': 3})
        if path == '/api/admin/community':
            status = parse_qs(urlparse(self.path).query).get('status', ['pending'])[0]
            return self.reply({'ok': True, 'items': [row for row in ADMIN if row['status'] == status]})
        return super().do_GET()

    def do_POST(self):
        global TOPIC
        path = urlparse(self.path).path
        body = self.rfile.read(int(self.headers.get('content-length', 0)))
        if path == '/api/submit':
            mail = BytesParser(policy=policy.default).parsebytes(
                ('Content-Type: ' + self.headers['Content-Type'] + '\r\n\r\n').encode() + body)
            fields = {p.get_param('name', header='content-disposition'): p.get_payload(decode=True).decode()
                      for p in mail.iter_parts() if not p.get_filename()}
            key = fields['requestKey']
            POSTS.append(fields)
            if key not in JOB:
                JOB[key] = 'owned-' + str(len(JOB) + 1)
                PRIVATE[JOB[key]] = {'status': 'pending', 'comment': fields['comment'], 'title': fields['title']}
                if len(POSTS) == 2:
                    return self.reply({'error': '响应中断，请重试'}, status=503)
            return self.reply({'ok': True, 'id': JOB[key], 'ownerToken': 'local-' + JOB[key]})
        data = json.loads(body)
        if path == '/api/community-owner':
            assert self.headers.get('Authorization') == 'Bearer local-' + data['id']
            status = PRIVATE[data['id']]
            if data['action'] == 'withdraw':
                status['status'] = 'withdrawn'
            if data['action'] == 'edit':
                status.update(comment=data['comment'], status='pending')
            return self.reply(dict(ok=True, id=data['id'], **status))
        if path.startswith('/api/admin/community/'):
            action = path.rsplit('/', 1)[-1]
            if action == 'topic':
                if data['revision'] != TOPIC['revision']:
                    return self.reply({'error': '话题刚被修改'}, status=409)
                TOPIC = dict(data, revision='revision-1')
                return self.reply({'ok': True, 'topic': TOPIC})
            item = next(row for row in ADMIN if row['id'] == data['id'])
            item.update(data.get('edits', {}))
            item['status'] = {'approve': 'approved', 'reject': 'rejected'}.get(action, item['status'])
            REVIEWS.append(dict(data, action=action))
            return self.reply({'ok': True, 'item': item})
        return self.reply({'ok': False}, status=405)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(('127.0.0.1', 0), Server)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    port = find_free_port()
    chrome = start_chrome(OUT / f'run-{port}', port)
    cdp = None
    try:
        cdp = CDP(page_ws_url(port, chrome))
        cdp.command('Runtime.enable')
        disable_motion(cdp)
        install_error_capture(cdp)
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
            localStorage.setItem('fadian-motion','off');localStorage.setItem('fadian-onboarding-v1-done','1');
            sessionStorage.setItem('strings-admin-token','local-fixture');"""})
        navigate(cdp, base + '/?c=community')
        wait_for(cdp, "document.querySelectorAll('.card').length", 'community init')
        view = lambda w,h: cdp.command('Emulation.setDeviceMetricsOverride', {'width': w, 'height': h, 'deviceScaleFactor': 1, 'mobile': w < 600})
        view(1280, 900)
        def click(sel):
            cdp.eval(f"document.querySelector({json.dumps(sel)}).click()")
        def fill(sel, value):
            cdp.eval(f"(()=>{{const el=document.querySelector({json.dumps(sel)});el.value={json.dumps(value)};el.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
        encoded = [base64.b64encode(png(n)).decode() for n in (1, 2)]
        cdp.eval("window.fixtureFiles=" + json.dumps(encoded) + ".map((s,i)=>new File([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],'sample'+i+'.png',{type:'image/png'}))")
        cdp.eval("document.dispatchEvent(new CustomEvent('community:inspect',{detail:{files:fixtureFiles}}))")
        wait_for(cdp, "document.querySelector('#communityInspector [data-inspect-full]')?.textContent.includes('second uc')", 'local parse')
        assert cdp.eval("document.querySelector('#communityInspector b').textContent.includes('NAI v4.5')")
        assert not POSTS
        screenshot(cdp, OUT, 'local-inspector')
        click('#communityInspector [data-submit]')
        wait_for(cdp, "document.querySelectorAll('.sub-preview').length === 1", 'inspected image in composer')
        assert cdp.eval("document.querySelector('#subPrompt').value === 'landscape 1' && !document.querySelector('#subConsent').checked")
        assert cdp.eval("document.querySelector('#subCharacters [data-char-field=prompt]').offsetWidth>0 && document.querySelector('#subPromptSrc').textContent.includes('NAI v4.5')")
        cdp.eval("(()=>{const d=new DataTransfer();d.items.add(fixtureFiles[1]);window.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));})()")
        wait_for(cdp, "document.querySelectorAll('.sub-preview').length === 2", 'pasted image')
        click('[data-pick="1"]')
        assert cdp.eval("document.querySelector('#subPrompt').value === 'landscape 2' && document.querySelector('#subNegative').value === 'noise 2'")
        screenshot(cdp, OUT, 'set-editor')
        click('[data-mode="batch"]')
        assert cdp.eval("document.querySelectorAll('.compose-batch-row').length===2")
        assert cdp.eval("document.querySelector('.compose-main').hidden && [...document.querySelectorAll('[data-batch-field=prompt]')].every(el=>el.offsetWidth>0)")
        fill('[data-batch-index="1"] [data-batch-field=prompt]', 'landscape 2 edited')
        click('#subBatchNsfw')
        assert cdp.eval("[...document.querySelectorAll('[data-batch-field=nsfw]')].every(el=>el.checked)")
        click('#subBatchNsfw')
        cdp.eval("(()=>{const el=document.querySelector('[data-batch-index=\"1\"] [data-batch-field=category]');el.value='构图';el.dispatchEvent(new Event('change',{bubbles:true}));})()")
        click('#subGo')
        assert not POSTS and '授权' in cdp.eval("document.querySelector('#subErr').textContent")
        fill('#subName', '本机作者')
        fill('#subAuthorUrl', 'https://example.org/artist')
        click('#subConsent')
        click('#subGo')
        wait_for(cdp, "document.querySelector('#subErr').textContent.includes('响应中断')", 'recoverable response failure')
        click('#subGo')
        wait_for(cdp, "!document.querySelector('#subSuccess').hidden", 'batch retry success')
        assert len(POSTS) == 3 and len(JOB) == 2 and POSTS[1]['requestKey'] == POSTS[2]['requestKey'] != POSTS[0]['requestKey']
        assert not POSTS[0]['allowCodex'] and POSTS[0]['consent'] == '1'
        assert json.loads(POSTS[0]['imagesMeta'])[0]['characterPrompts'][1]['negative'] == 'second uc'
        assert POSTS[1]['prompt'] == 'landscape 2 edited' and POSTS[1]['category'] == '构图' and POSTS[0]['model'] == 'NAI v4.5'
        click('#subSuccess [data-my-submissions-open]')
        wait_for(cdp, "document.querySelectorAll('[data-owner-action=edit]').length===2", 'private status')
        assert cdp.eval("[...document.querySelectorAll('.compose-owner-thumb')].every(el=>el.tagName==='IMG' && el.src.startsWith('data:image/jpeg;base64,'))")
        click('[data-owner-action=edit]')
        fill('[data-owner-comment]', '改后的说明')
        click('[data-owner-action=confirm-edit]')
        wait_for(cdp, "document.querySelector('[data-owner-message]').textContent.includes('已更新')", 'private edit')
        click('[data-owner-action=withdraw]')
        click('[data-owner-action=confirm-withdraw]')
        wait_for(cdp, "document.querySelector('.my-submissions-list').textContent.includes('已撤回')", 'private withdraw')
        assert any(row['comment'] == '改后的说明' for row in PRIVATE.values())
        check_no_errors(cdp)

        navigate(cdp, base + '/review.html')
        wait_for(cdp, "!document.querySelector('#app').hidden", 'review login')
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
        key('r')
        wait_for(cdp, "document.querySelector('#reviewRejectBox').open", 'reject reason')
        fill('#reviewRejectReason', '请补全提示词后重投')
        click('#reviewRejectBox [data-action=reject]')
        wait_for(cdp, "document.querySelectorAll('.content-row').length===1", 'reason submitted')
        assert REVIEWS[-1]['publicReason'] == '请补全提示词后重投'
        view(390, 844)
        screenshot(cdp, OUT, 'mobile-review')
        assert cdp.eval("document.querySelector('[data-action=approve]').getBoundingClientRect().height>=44")
        assert cdp.eval("document.documentElement.scrollWidth<=innerWidth+1")
        click('#detail [data-detail-close]')
        wait_for(cdp, "!document.body.classList.contains('detail-open')", 'mobile list view')
        click('.queue-review-card [data-queue-action=nsfw]')
        wait_for(cdp, "document.querySelector('.queue-review-card [data-queue-action=nsfw]').textContent.includes('常规级')", 'in-card rating saved')
        assert cdp.eval("!document.body.classList.contains('detail-open')")
        click('.queue-review-card [data-queue-action=approve]')
        wait_for(cdp, "document.querySelectorAll('.content-row').length===0", 'mobile approve')
        check_no_errors(cdp)
        print('PASS local inspect, consent, per-image roles, batch retry, owner edit/withdraw, topic, review hotkeys, mobile controls')
        return 0
    finally:
        if cdp: cdp.close()
        chrome.terminate()
        chrome.wait(timeout=10)
        server.shutdown()
        server.server_close()


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    raise SystemExit(main())

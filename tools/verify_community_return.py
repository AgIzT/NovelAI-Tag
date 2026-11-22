"""Runs one actual local Pages-handler return/review lifecycle in isolated Chromium."""
import base64
import json
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

from verify_community_composer import png
from verify_ui import (CDP, ROOT, find_free_port, start_chrome, page_ws_url, navigate,
                       install_error_capture, disable_motion, wait_for, check_no_errors, screenshot)

OUT = ROOT / 'output' / 'playwright' / 'community-return'


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    port = find_free_port()
    base = f'http://127.0.0.1:{port}'
    server = subprocess.Popen(['node', str(ROOT / 'tools' / 'community_hub_preview.mjs'), '--port', str(port)],
                              cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    chrome = cdp = None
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
        chrome = start_chrome(OUT / f'run-{chrome_port}', chrome_port)
        cdp = CDP(page_ws_url(chrome_port, chrome)); cdp.command('Runtime.enable')
        disable_motion(cdp); install_error_capture(cdp)
        cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source': """
            localStorage.setItem('fadian-motion','off');localStorage.setItem('fadian-onboarding-v1-done','1');
            localStorage.setItem('fadian-dark-mode','light');"""})
        def click(selector):
            q = json.dumps(selector)
            wait_for(cdp, f'Boolean(document.querySelector({q}))', selector)
            cdp.eval(f'document.querySelector({q}).click()')
        def fill(selector, value):
            cdp.eval(f"(()=>{{const el=document.querySelector({json.dumps(selector)});el.value={json.dumps(value)};el.dispatchEvent(new Event('input',{{bubbles:true}}));}})()")
        def wait(expr, name): return wait_for(cdp, expr, name)
        def visit(path): navigate(cdp, base + path)
        source = '/?c=hub_demo&entry=hub-demo-empty'
        title = '双角色回环返图'
        visit(source)
        wait("!document.querySelector('#lightbox').hidden && Boolean(document.querySelector('#communityReturnAction'))", 'source lightbox')
        assert cdp.eval("!document.querySelector('#communityReturns').closest('.lightbox-column')"), 'Artist profiles hide their prompt columns'
        click('#communityReturnAction')
        wait("document.querySelector('#submitMask')?.classList.contains('show')", 'source return composer')
        assert '灵感来自' in cdp.eval("document.querySelector('#subContext').innerText")
        files = [base64.b64encode(png(index)).decode() for index in (1, 2)]
        cdp.eval("(()=>{const d=new DataTransfer();" + json.dumps(files) +
            ".forEach((s,i)=>d.items.add(new File([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],'roles'+i+'.png',{type:'image/png'})));"
            "document.querySelector('#subDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:d,bubbles:true,cancelable:true}));})()")
        wait("document.querySelectorAll('.sub-preview').length === 2", 'two source PNGs')
        fill('#subTitle', title); fill('#subName', '本机回环投稿人')
        click('#subConsent'); click('#subGo')
        wait("document.querySelector('#subSuccess')?.hidden===false", 'real submit')
        click('#subSuccess [data-my-submissions-open]')
        wait("document.querySelector('.my-submissions-list')?.innerText.includes('待审核')", 'owner sees pending')
        item_id = cdp.eval("document.querySelector('[data-my-submission-id]').dataset.mySubmissionId")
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
            assert '已验证原图参数 2/2' in cdp.eval("document.querySelector('.review-signals').innerText")
            cdp.eval("document.activeElement.blur();document.dispatchEvent(new KeyboardEvent('keydown',{key:" + json.dumps(key) + ",bubbles:true}))")
            wait('!document.querySelector(' + json.dumps(row) + ')','approval removes pending row')
            check_no_errors(cdp)
        def assert_return(visible):
            visit(source)
            wait("Boolean(document.querySelector('#communityReturnAction'))",'source reopened')
            selector = '#communityReturns [data-hub-open="' + item_id + '"]'
            if visible:
                wait('Boolean(document.querySelector(' + json.dumps(selector) + '))','published return in source')
            else:
                payload = cdp.eval("(async()=>await (await fetch('/api/community?view=returns&codexId=hub_demo&entryId=hub-demo-empty')).json())()")
                assert not any(row.get('id') == item_id for row in payload['entries'])
                assert not cdp.eval('Boolean(document.querySelector(' + json.dumps(selector) + '))')
            return selector
        def open_mine():
            visit('/?c=community')
            click('#communityCodexActions [data-my-submissions-open]')
            wait("Boolean(document.querySelector('[data-owner-action=withdraw]'))",'current owner credential')
        moderate('f')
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
        fill('[data-owner-comment]', '修改说明，回到待审。')
        click('[data-owner-action=confirm-edit]')
        wait("document.querySelector('.my-submissions-list').innerText.includes('待审核')",'approved edit goes pending')
        assert_return(False)
        moderate('a')
        assert_return(True)
        open_mine()
        click('[data-owner-action=withdraw]'); click('[data-owner-action=confirm-withdraw]')
        wait("document.querySelector('.my-submissions-list').innerText.includes('已撤回')",'owner withdraw')
        assert_return(False)
        check_no_errors(cdp)
        print('PASS real handlers: source return → two original PNGs → pending receipt → feature/publish → source return strip → second-image prompts → author edit → re-review → withdrawal')
    finally:
        if cdp: cdp.close()
        if chrome: chrome.terminate(); chrome.wait(timeout=10)
        server.terminate(); server.wait(timeout=10)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()

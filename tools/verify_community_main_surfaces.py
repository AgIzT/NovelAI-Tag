"""Check atlas navigation, updates, relay and empty search with real UI and loopback network requests."""
import argparse
import json
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

from verify_ui import (CDP, ROOT, check_no_errors, disable_motion, find_chrome, find_free_port,
                       install_error_capture, navigate, page_ws_url, screenshot, wait_for)

OUT = ROOT / 'output' / 'community-main-audit-20261123' / 'removals'


def start_preview():
    port = find_free_port()
    process = subprocess.Popen(['node', 'tools/community_hub_preview.mjs', '--atlas', '--port', str(port)],
                               cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    origin = f'http://127.0.0.1:{port}'
    for _ in range(100):
        try:
            with urlopen(origin + '/api/community?view=activity', timeout=2) as response:
                return process, origin, json.load(response)
        except OSError:
            if process.poll() is not None:
                break
            time.sleep(.15)
    process.terminate()
    raise RuntimeError('本机预览没有就绪')


def requests(cdp, start=0):
    observed = []
    for event in cdp.events[start:]:
        if event.get('method') == 'Network.requestWillBeSent':
            req = event['params']['request']
            url = urlsplit(req['url'])
            if url.path.startswith('/api/'):
                observed.append(req['method'] + ' ' + url.path + ('?' + url.query if url.query else ''))
    return observed


def community_callers(cdp, start):
    callers = []
    for event in cdp.events[start:]:
        params = event.get('params', {})
        if event.get('method') != 'Network.requestWillBeSent' or '/api/community' not in params['request']['url']:
            continue
        frames = params.get('initiator', {}).get('stack', {}).get('callFrames', [])
        callers.append([f"{frame['functionName']} {frame['url'].split('/')[-1]}:{frame['lineNumber'] + 1}" for frame in frames])
    return callers


def verify(cdp, origin, summary, mobile, output):
    name = 'mobile' if mobile else 'desktop'
    details = {}
    cdp.command('Emulation.setDeviceMetricsOverride', {
        'width': 390 if mobile else 1440, 'height': 844 if mobile else 900,
        'deviceScaleFactor': 1, 'mobile': mobile,
    })
    def wait(expr):
        return wait_for(cdp, expr, expr, timeout=35)
    def click(selector):
        node = 'document.querySelector(' + json.dumps(selector) + ')'
        wait(node + '?.getBoundingClientRect().width > 0')
        cdp.eval(node + '.click()')
    def shot(suffix):
        time.sleep(.45)
        screenshot(cdp, output, f'{name}-{suffix}')
    def on_atlas_surface(label, action):
        # 初次获得页面焦点与 idle 启动都可查询双态轨道。先结清前一次动作的 CDP 事件。
        time.sleep(.7)
        cdp.eval('document.readyState')
        start = len(cdp.events)
        action()
        cdp.eval('document.readyState')
        traffic = requests(cdp, start)
        assert not any('/api/community' in req or '/api/submit' in req for req in traffic), (label, traffic, community_callers(cdp,start))
        details[label + 'Api'] = traffic
    page_start = len(cdp.events)
    navigate(cdp, origin + '/?c=artist_nai5_personal')
    wait("document.querySelector('#communityModeRail')?.dataset.ready!==undefined && document.querySelector('#codexBtn')?.getAttribute('aria-pressed')==='true'")
    wait("document.querySelector('#communityHubEntry b')?.textContent==='+" + str(summary['dayCount']) + "'")
    assert cdp.eval("document.querySelector('header.topbar [data-open-submit],#communityTopSubmit')===null")
    assert cdp.eval("document.querySelector('#codexSelect option[value=community]')===null")
    details['initialCommunityApi'] = [req for req in requests(cdp, page_start) if '/api/community' in req]
    assert details['initialCommunityApi'] and set(details['initialCommunityApi']) == {'GET /api/community?view=activity'}
    details['railCount'] = cdp.eval("document.querySelector('#communityHubEntry b').textContent")
    details['visibleRailCount'] = cdp.eval("document.querySelector('#communityHubEntry b').getBoundingClientRect().width>0")
    details['visibleActivityDot'] = cdp.eval("document.querySelector('#communityHubEntry .hub-live-dot').getBoundingClientRect().width>0")
    assert details['visibleActivityDot'] and details['visibleRailCount'] == (not mobile)

    def picker():
        click('#codexBtn')
        wait("!document.querySelector('#codexMenu').hidden && document.querySelectorAll('#codexMenu .codex-item[data-id]').length>0")
        if not mobile:
            click('.codex-type[data-type=pack]')
        assert cdp.eval("!document.querySelector('#codexMenu [data-id=community],#codexMenu [data-open-submit],#codexMenu [href*=strings],#codexMenu .hub-picker')")
        assert not any(word in cdp.eval("document.querySelector('#codexMenu').innerText") for word in ['实时投稿', '随手投稿', '共创广场'])
        details['pickerLayout'] = cdp.eval("document.querySelector('#codexMenu').className")
        shot('picker')
        cdp.command('Input.dispatchKeyEvent', {'type':'keyDown','key':'Escape','code':'Escape','windowsVirtualKeyCode':27})
        wait("document.querySelector('#codexMenu').hidden")
    on_atlas_surface('picker', picker)

    def updates():
        click('#announcementsBtn')
        if mobile:
            wait("document.querySelector('#announcementsPanel')?.classList.contains('show')")
            click('#announcementsUpdatesTab')
            panel = '#announcementsUpdatesView'
        else:
            panel = '#updatesPopover'
            wait("!document.querySelector('#updatesPopover').hidden")
        wait(f"document.querySelector({json.dumps(panel)})?.querySelectorAll('[data-update-batch]').length>0")
        assert not cdp.eval("document.querySelector('.hub-activity,[data-community-activity]')!==null")
        assert '共创广场' not in cdp.eval(f'document.querySelector({json.dumps(panel)}).innerText')
        details['staticUpdateRows'] = cdp.eval(f"document.querySelector({json.dumps(panel)}).querySelectorAll('[data-update-batch]').length")
        shot('updates')
        click('#announcementsClose' if mobile else '#announcementsBtn')
        wait("!document.querySelector('#announcementsPanel.show') && document.querySelector('#updatesPopover').hidden")
    on_atlas_surface('updates', updates)

    def relay():
        click('#tagRelayBtn')
        editor = '#relayEditorSurface-positive textarea'
        wait("document.querySelector(" + json.dumps(editor) + ")?.getBoundingClientRect().width > 0")
        cdp.eval("(()=>{const box=document.querySelector(" + json.dumps(editor) + ");box.value='rain, street';box.dispatchEvent(new Event('input',{bubbles:true}));})()")
        wait("document.querySelector('#relayPositiveOutput')?.value.includes('street')")
        if mobile and cdp.eval("document.querySelector('#relayOutputMoreToggle').offsetWidth>0"):
            click('#relayOutputMoreToggle')
        assert cdp.eval("!document.querySelector('#communityRelaySubmit,#tagRelayRail [data-open-submit]')")
        assert '投稿' not in cdp.eval("document.querySelector('#tagRelayRail').innerText")
        details['relayOutput'] = cdp.eval("document.querySelector('#relayPositiveOutput').value")
        shot('relay')
        click('#tagRelayRailClose')
        wait("document.querySelector('#tagRelayRail')?.classList.contains('closed')")
    on_atlas_surface('relay', relay)

    if mobile:
        click('#mobileSearchBtn')
    query = 'unlistedrainfall'
    search_start = len(cdp.events)
    cdp.eval("(()=>{const s=document.querySelector('#search');s.value=" + json.dumps(query) + ";s.dispatchEvent(new Event('input',{bubbles:true}));})()")
    expected = '法典与共创里暂时没有「' + query + '」'
    wait("document.querySelector('#searchStatusTitle')?.textContent===" + json.dumps(expected))
    buttons = cdp.eval("[...document.querySelectorAll('#searchStatusActions button')].map(b=>b.textContent)")
    assert buttons == ['清空整个搜索'], buttons
    assert not cdp.eval("Boolean(document.querySelector('#submitMask.show'))")
    details['zeroResult'] = {'title':expected,'actions':buttons, 'communityApi':[req for req in requests(cdp,search_start) if '/api/community' in req]}
    shot('search')
    click('#searchStatusActions button')
    wait("document.querySelector('#search').value==='' && document.querySelector('#searchStatus').hidden")
    if mobile and cdp.eval("document.body.classList.contains('search-mode')"):
        click('#searchExit')
        wait("!document.body.classList.contains('search-mode')")
    click('#communityHubEntry')
    wait("document.querySelector('#communityHubEntry').getAttribute('aria-pressed')==='true' && document.querySelector('#communityCodexActions [data-open-submit]')?.offsetWidth>0")
    assert not cdp.eval("Boolean(document.querySelector('#submitMask.show'))")
    click('#communityCodexActions [data-open-submit]')
    wait("Boolean(document.querySelector('#submitMask.show'))")
    details['gallerySubmission'] = True
    assert not any(req.startswith('POST /api/submit') for req in requests(cdp,page_start))
    assert cdp.eval("document.documentElement.scrollWidth<=innerWidth+1")
    check_no_errors(cdp)
    return details


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--out-dir', type=Path, default=OUT)
    output = cli.parse_args().out_dir
    output.mkdir(parents=True, exist_ok=True)
    process, origin, activity = start_preview()
    report = {}
    try:
        for mobile in (False, True):
            with tempfile.TemporaryDirectory() as profile:
                port = find_free_port()
                chrome = subprocess.Popen([
                    find_chrome(), '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
                    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
                    '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
                    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
                    f'--remote-debugging-port={port}', f'--user-data-dir={profile}', 'about:blank',
                ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                cdp = None
                try:
                    cdp = CDP(page_ws_url(port, chrome))
                    cdp.command('Runtime.enable')
                    cdp.command('Network.enable')
                    disable_motion(cdp)
                    install_error_capture(cdp)
                    cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source':"""try{
                      localStorage.setItem('fadian-onboarding-v1-done','1');
                      localStorage.setItem('fadian-dark-mode','light');localStorage.setItem('fadian-search-scope','site');
                    }catch{}"""})
                    name = 'mobile' if mobile else 'desktop'
                    report[name] = verify(cdp, origin, activity, mobile, output)
                    print('PASS ' + name, flush=True)
                finally:
                    if cdp: cdp.close()
                    chrome.terminate()
                    chrome.wait(timeout=10)
        report['passed'] = True
    finally:
        process.terminate()
        process.wait(timeout=10)
        (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()

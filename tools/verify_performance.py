# -*- coding: utf-8 -*-
"""隔离的手机性能回放。用本机法典与线上格式的打包首页，不触碰用户浏览器、线上接口或凭据。"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import lru_cache
import gzip
import http.server
import json
import math
import mimetypes
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import sysconfig
import tempfile
import threading
import time
from urllib.parse import unquote, urlsplit

if __package__:
    from .performance_budget import BudgetExceeded, check_budget
    from .verify_ui import CDP, ROOT, browser_server, find_chrome, find_free_port, navigate, page_ws_url, wait_for
else:
    from performance_budget import BudgetExceeded, check_budget
    from verify_ui import CDP, ROOT, browser_server, find_chrome, find_free_port, navigate, page_ws_url, wait_for

SITE = ROOT / 'site'
PROBE = Path(__file__).with_name('performance_probe.js')
SCENARIOS = {
    'mobile': {'cpu': 6, 'mbps': 0, 'latency': 0},
    'weak': {'cpu': 4, 'mbps': 2, 'latency': 180},
}
# 同机同条件比较三个独立文档的中位数。同时超过相对与绝对门槛才拦截。
DELTA = {'boot_ready': 500, 'boot_image': 750, 'boot_full': 1000, 'switch_ready': 250, 'switch_image': 400,
         'switch_full': 1000, 'site_first': 180, 'site_full': 1000, 'site_warm': 180,
         'search_clear': 180, 'fav_ready': 250, 'scroll_p95': 8, 'peak': 150}
RATIO = .25


@lru_cache(maxsize=256)
def response_data(file):
    data = file.read_bytes()
    compress = file.suffix in ('.js', '.css', '.html', '.json', '.svg')
    return (gzip.compress(data, compresslevel=5, mtime=0) if compress else data), compress


class LocalSite(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = unquote(urlsplit(self.path).path).lstrip('/') or 'index.html'
        file = (SITE / name).resolve()
        if (not file.is_relative_to(SITE) or not file.is_file()
                or file.relative_to(SITE).parts[0] not in ('assets','cards','data','images','index.html','manifest.webmanifest','data-source.json','favicon.ico')):
            self.send_error(404)
            return
        data, compress = response_data(file)
        mime = {'.js': 'text/javascript', '.webp': 'image/webp', '.css': 'text/css'}.get(file.suffix)
        self.send_response(200)
        self.send_header('Content-Type', mime or mimetypes.guess_type(str(file))[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if compress:
            self.send_header('Content-Encoding', 'gzip')
        self.end_headers()
        try:
            self.wfile.write(data)
        except (ConnectionError, OSError):
            pass  # 浏览器切书时会主动取消旧图。

    def log_message(self, *args):
        pass


@contextmanager
def chrome(*, local_pin=None):
    port = find_free_port()
    with tempfile.TemporaryDirectory(prefix='atlas-perf-', ignore_cleanup_errors=True) as profile:
        flags = [find_chrome(), '--headless=new', '--no-first-run', '--no-default-browser-check',
                 '--no-proxy-server', '--disable-background-networking', '--disable-sync', '--disable-default-apps',
                 '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--hide-scrollbars',
                 '--remote-debugging-port=' + str(port), '--user-data-dir=' + profile, 'about:blank']
        if local_pin:
            # 两个 .localhost 测试源只允许回环。只信任本轮临时证书的公钥，不动系统证书。
            i = next(i for i, arg in enumerate(flags) if arg.startswith('--host-resolver-rules'))
            flags[i] = ('--host-resolver-rules=MAP atlas.localhost 127.0.0.1, MAP media.localhost 127.0.0.1, '
                        'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1')
            flags.insert(1, '--ignore-certificate-errors-spki-list=' + local_pin)
        proc = subprocess.Popen(flags, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cdp = None
        try:
            cdp = CDP(page_ws_url(port, proc))
            cdp.command('Page.enable')
            cdp.command('Network.enable')
            blocked = ['http://*', '*googleapis*', '*gstatic*', '*quicktagcloud*', '*cdnjs*', '*cloudflare*'] if local_pin else ['https://*']
            cdp.command('Network.setBlockedURLs', {'urls': [*blocked, 'ws://*', 'wss://*']})
            cdp.command('Network.setCacheDisabled', {'cacheDisabled': True})
            yield cdp
        finally:
            if cdp:
                try:
                    cdp.command('Browser.close', timeout=2)
                except Exception:
                    pass
                cdp.close()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=5)


def require(test, message):
    if not test:
        raise ValueError(message)


def probe_source(case):
    keys = []
    if case == 'mobile':
        for name in ('suozhang', 'raven_composition'):
            book = json.loads((SITE / 'data' / (name + '.json')).read_text('utf8'))
            keys.extend(name + ':' + entry['id'] for entry in book['entries'][:200])
        require(len(set(keys)) == 400, 'missing cross-book favorites fixture')
    return PROBE.read_text('utf8').replace('/* LOCAL_KEYS */[]', json.dumps(keys))


def run_case(cdp, url, case):
    cfg = SCENARIOS[case]
    cdp.command('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 2, 'mobile': True})
    cdp.command('Emulation.setTouchEmulationEnabled', {'enabled': True})
    cdp.command('Emulation.setCPUThrottlingRate', {'rate': cfg['cpu']})
    speed = cfg['mbps'] * 125000 or -1
    cdp.command('Network.emulateNetworkConditions', {'offline': False, 'latency': cfg['latency'],
                'downloadThroughput': speed, 'uploadThroughput': speed, 'connectionType': 'cellular3g' if speed > 0 else 'wifi'})
    navigate(cdp, url + '?codex=suozhang')

    def ready(kind):
        for key in ('ready', 'image', 'full'):
            metric = kind + '_' + key
            wait_for(cdp, 'window.__lab?.timings.' + metric, metric, timeout=90 if speed > 0 else 28)
        time.sleep(.4)

    ready('boot')
    cdp.eval("document.querySelector('#codexBtn').click()")
    time.sleep(.45)
    cdp.eval("document.querySelector('#codexMenu .codex-item[data-id=raven_composition]').scrollIntoView({block:'center',behavior:'instant'})")
    time.sleep(.4)
    cdp.eval('__lab.switchBook()')
    ready('switch')
    expected = ['boot_ready', 'boot_image', 'boot_full', 'switch_ready', 'switch_image', 'switch_full']
    if case == 'mobile':
        cdp.eval('__lab.scroll()', timeout=35)
        time.sleep(.5)
        cdp.eval("document.querySelector('#mobileSearchBtn').click()")
        time.sleep(.45)
        for event in ('keyDown','keyUp'):
            cdp.command('Input.dispatchKeyEvent', {'type':event,'key':'ArrowRight','code':'ArrowRight','windowsVirtualKeyCode':39})
        cdp.eval("__lab.query('blue eyes')")
        wait_for(cdp, '__lab.timings.site_first', 'first site matches', timeout=35)
        wait_for(cdp, '__lab.timings.site_full', 'all sources', timeout=60)
        time.sleep(.9)
        cdp.eval("__lab.query('blue hair',true)")
        wait_for(cdp, '__lab.timings.site_warm', 'warm site search', timeout=20)
        time.sleep(.9)
        cdp.eval("__lab.query('')")
        wait_for(cdp, '__lab.timings.search_clear', 'clear search', timeout=15)
        time.sleep(1)
        cdp.eval('__lab.favorites()')
        wait_for(cdp, '__lab.timings.fav_ready', 'cross-book favorites', timeout=30)
        time.sleep(1)
        expected += ['site_first', 'site_full', 'search_clear', 'compact_p95', 'input_wait', 'fav_ready', 'fav_full']
    cdp.eval('__lab.drain()')
    result = cdp.eval('__lab.summary()')
    require(not result['errors'], 'unexpected JavaScript error in browser')
    emitted = {name: detail.split('.')[-1] for name,detail in result['samples']}
    missing = [k for k in expected if not emitted.get(k, '').isdigit()]
    require(not missing, 'missing valid client samples: ' + ', '.join(missing))
    if case == 'mobile':
        require(result['distance'] > 7000 and result['columns'] >= 3, 'compact scroll was not exercised')
        require(0 < result['data'].get('fav', 0) <= 400, 'favorites did not load')
        for key in ('site_first','site_full'):
            require(sum(x[0] == key for x in result['samples']) == 2, 'incomplete cold or warm search timing')
    return result


def summarize(rows, case):
    keys = ['boot_' + k for k in ('ready', 'image', 'full')] + ['switch_' + k for k in ('ready', 'image', 'full')]
    if case == 'mobile':
        keys += ['site_first','site_full','site_warm','search_clear','scroll_p95','fav_ready']
    output = {}
    require(len(rows) >= 1, 'no runs')
    for key in keys + ['peak']:
        values = [r['peak'] if key == 'peak' else r['timings'][key] for r in rows]
        require(all(type(x) in (int,float) and math.isfinite(x) and (x >= 0 if key == 'peak' else x > 0)
                    for x in values), 'invalid result: ' + key)
        output[key] = round(statistics.median(values), 1)
    return output


def compare(report, reference):
    """不允许缺指标或环境不一致的结果被当作通过。"""
    require(report['version'] == reference['version'] == 1, 'performance protocol changed')
    require(report['environment'] == reference['environment'], 'environment changed; establish a matched local reference')
    require(reference['status'] in ('BASELINE','PASS'), 'unverified reference')
    regressions = []
    for case, item in report['cases'].items():
        previous = reference['cases'].get(case)
        require(previous and item['config'] == previous['config'] == SCENARIOS[case], 'profile mismatch: ' + case)
        for source in (previous,item):
            require(len(source['runs']) >= 3, 'at least three independent cold runs required')
            require(summarize(source['runs'], case) == source['median'], 'invalid median: ' + case)
        for key, value in item['median'].items():
            base = previous['median'][key]
            if value - base >= DELTA[key] and value >= base * (1 + RATIO):
                regressions.append({'case': case, 'metric': key, 'beforeMs': base, 'nowMs': value})
    return regressions


def environment(cdp):
    browser = cdp.command('Browser.getVersion')['product'].split('.')[0]
    # Windows 经 PYTHON_EXE、py、python 或精简环境启动时，platform.machine() 可能为空。
    # 用解释器构建平台，避免把同机同架构的两个入口误判为不同设备。
    return {'browser':browser, 'platform':platform.system(), 'machine':sysconfig.get_platform(),
            'cpuCount':os.cpu_count(), 'viewport':[390,844,2], 'probe':'compact-mobile-v1'}


def local_server(handler=LocalSite):
    return browser_server(http.server.ThreadingHTTPServer, handler)


def measure(args, report):
    server = local_server()
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        for case in ([args.case] if args.case != 'all' else list(SCENARIOS)):
            runs = []
            report['cases'][case] = {'config':SCENARIOS[case], 'runs':runs}
            for i in range(args.runs):
                print(f'  {case} {i+1}/{args.runs}', flush=True)
                with chrome() as cdp:
                    env = environment(cdp)
                    require(report.setdefault('environment',env) == env, 'browser changed during this run')
                    cdp.command('Page.addScriptToEvaluateOnNewDocument', {'source':probe_source(case)})
                    try:
                        run = run_case(cdp, 'http://127.0.0.1:%d/' % server.server_port, case)
                    except Exception:
                        try:
                            report['incomplete'] = cdp.eval('window.__lab?.summary()')
                        except Exception:
                            pass
                        raise
                    runs.append(run)
                    print('   ', json.dumps(run['timings']), 'peak',run['peak'],flush=True)
            report['cases'][case]['median'] = summarize(runs,case)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


LABELS = {
    'boot_ready': '首开可操作', 'boot_image': '首张可见图片', 'boot_full': '首本数据到齐',
    'switch_ready': '换法典可操作', 'switch_image': '换书首张可见图', 'switch_full': '换书数据到齐',
    'site_first': '全站搜索首批结果', 'site_full': '全站搜索完整结果', 'site_warm': '数据就绪后搜索',
    'search_clear': '清空搜索', 'fav_ready': '跨书收藏可操作', 'scroll_p95': '紧凑三列帧间隔 P95',
    'peak': '最长主线程任务',
}


def readable_result(report, reference=None):
    state = report['status']
    budget = report.get('budget')
    if budget and budget['status'] == 'FAIL':
        return '# 手机性能回归 · 首屏预算超限，未执行回放\n\n' + budget['message'] + '\n'
    verdict = {'BASELINE': '本机基线已建立', 'MEASURED': '试跑完成，未比较',
               'PASS': '未发现超过阈值的回退', 'FAIL': '发现性能回退', 'BLOCKED': '本次无法比较'}[state]
    lines = ['# 手机性能回归 · ' + verdict, '', '网页版本 ' + report.get('siteVersion','未知') +
             '　' + report['capturedAtUtc'][:19].replace('T',' ') + ' UTC']
    if budget:
        lines += ['', budget['message']]
    if state == 'BLOCKED':
        lines.extend(['', '请检查测试条件与 JSON 报告。没有可靠的比较结果。'])
        return '\n'.join(lines) + '\n'
    lines += ['', '使用本机数据、临时浏览器与模拟接口。下表为各轮中位数，单位为毫秒。实际手机和线上网络会有差异。']
    if reference:
        lines += ['', '对照版本 ' + reference['siteVersion'] + '。比对照慢至少 25%，且达到对应毫秒差值时标记回退。']
    for case, item in report['cases'].items():
        lines.extend(['', '## ' + ('CPU 降速 6 倍 · 本机网络' if case == 'mobile' else 'CPU 降速 4 倍 · 2 Mbps · 180 ms 延迟'),
                      '', '| 指标 | 本次 | 对照 | 变化 | 判定 |','|---|---:|---:|---:|---|'])
        for key, value in item['median'].items():
            old = change = status = '—'
            if reference:
                old = reference['cases'][case]['median'][key]
                change = f'{100 * (value / old - 1):+.1f}%' if old else f'+{value} ms'
                status = '回退' if any(r['case']==case and r['metric']==key for r in report['regressions']) else '通过'
            lines.append(f'| {LABELS[key]} | {value} | {old} | {change} | {status} |')
        blocks = '、'.join(str(run['blocks']) for run in item['runs'])
        lines += ['', '各轮观测到的超过 500 毫秒的主线程任务数依次为 ' + blocks + '。']
        heads = [run['transfer']['head'] for run in item['runs'] if 'head' in run.get('transfer', {})]
        if len(heads) == len(item['runs']):
            values = [statistics.median(row[key] for row in heads) for key in ('start','firstByte','end')]
            lines += ['', '选书后，开头分片请求发起、收到首字节与收完的中位时间分别为 ' +
                      '、'.join(str(n) for n in values) + ' 毫秒。']
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', choices=('mobile','weak','all'), default='all')
    parser.add_argument('--runs', type=int, choices=(1,3,5,7), default=3)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--create-baseline', action='store_true', help='只创建首次本机基线，不覆盖已有文件')
    modes.add_argument('--measure-only', action='store_true', help='试跑，不作回退判定')
    parser.add_argument('--reference', type=Path, help='指定本机历史报告文件作为对照，默认取本机基线')
    args = parser.parse_args()
    if not args.measure_only and args.runs < 3:
        parser.error('回退检查至少跑 3 轮。试跑请加 --measure-only')
    if args.create_baseline and (args.case != 'all' or args.reference):
        parser.error('首次基线必须包括全部场景，不可同时指定对照')
    folder = ROOT / 'output' / 'performance-lab'
    require(folder.resolve().is_relative_to(ROOT), 'performance results must remain local')
    folder.mkdir(parents=True, exist_ok=True)
    baseline = folder / 'baseline.json'
    out = folder / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S-%fZ.json')
    report = {'version':1, 'capturedAtUtc':datetime.now(timezone.utc).isoformat(), 'status':'BLOCKED','cases':{}}
    rc = 2
    try:
        reference = None
        if args.create_baseline:
            require(not baseline.exists(), '已有本机基线，请正常运行。不会覆盖基线。')
        elif not args.measure_only:
            ref = args.reference or baseline
            require(ref.resolve().is_relative_to((ROOT / 'output').resolve()) and ref.is_file(), '未找到有效的本机对照，请先建立本机基线。')
            reference = json.loads(ref.read_text('utf8'))
            report['reference'] = ref.name
        subprocess.run(['node','admin-ui/build-site.mjs','--check'], cwd=ROOT, check=True)
        report['siteVersion'] = json.loads((SITE/'assets/dist.json').read_text('utf8'))['version']
        check_budget(ROOT, report, report['siteVersion'])
        require((SITE/'data/codexes.json').is_file(), '本机法典数据不可用，未执行测量。')
        measure(args, report)
        for k,v in report['cases'].items():
            print(k + ' 中位数（毫秒）', json.dumps(v['median']), flush=True)
        if args.create_baseline:
            report['status'] = 'BASELINE'
            with baseline.open('x',encoding='utf8') as file:
                json.dump(report,file,ensure_ascii=False,indent=2)
            print('已建立本机基线，本次不作回退判定。', baseline)
            rc = 0
        elif args.measure_only:
            report['status'] = 'MEASURED'
            print('试跑完成，本次未作回退判定。')
            rc = 0
        else:
            report['regressions'] = compare(report, reference)
            rc = int(bool(report['regressions']))
            report['status'] = 'FAIL' if rc else 'PASS'
            for diff in report['regressions']:
                print('性能回退', diff['case'], diff['metric'], diff['beforeMs'], '→', diff['nowMs'], 'ms')
    except BudgetExceeded as exc:
        report.update(status='FAIL', reason=str(exc))
        rc = 1
    except Exception as exc:
        report['reason'] = str(exc)[:400]
        report['status'] = 'BLOCKED'
        print('无法完成比较',report['reason'],file=sys.stderr)
    with out.open('x',encoding='utf8') as file:
        json.dump(report,file,ensure_ascii=False,indent=2)
    summary = out.with_suffix('.md')
    summary.write_text(readable_result(report, reference), encoding='utf8')
    print(report['status'], summary)
    return rc


if __name__ == '__main__':
    raise SystemExit(main())

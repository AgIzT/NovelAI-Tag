"""本机专项回放：默认入口、双域 HTTP/2、预热、中文检索与断线恢复。绝不建立或更新标准基线。"""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import gzip
import hashlib
import http.server
import io
import json
import mimetypes
from pathlib import Path
import re
import statistics
import subprocess
import sys
import threading
import time
from urllib.parse import unquote, urlsplit
import zipfile

if __package__:
    from . import verify_performance as perf, r2_data_protocol as cas
else:
    import verify_performance as perf
    import r2_data_protocol as cas

ROOT, SITE = perf.ROOT, perf.SITE
HERE = Path(__file__).resolve().parent
ARTIST = 'artist_nai5_personal'
FUNCTIONAL = ('recovery', 'book_retry', 'retype')
GROUPS = ('cold', 'cached', 'artist', 'early', 'search', *FUNCTIONAL)
BUDGETS = {**perf.DELTA, 'allImages': 500, 'zh': 500}
LABELS = {**perf.LABELS, 'script': '主脚本收完', 'head': '开头包收完', 'bookStart': '整书开始',
          'allImages': '可见卡图全部收完', 'zh': '中文对照传输'}
JSON = lambda x: json.dumps(x, ensure_ascii=False, indent=2)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def tls_config():
    # 仅依赖本机已有库；密钥只在父子进程的内存管道中传递。
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'atlas.localhost')])
    now = datetime.now(timezone.utc)
    names = [x509.DNSName('atlas.localhost'), x509.DNSName('media.localhost')]
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(hours=8)).add_extension(x509.SubjectAlternativeName(names), False)
            .sign(key, hashes.SHA256()))
    pem = serialization.Encoding.PEM
    pin = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return {'cert': cert.public_bytes(pem).decode(),
            'key': key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()}, \
        base64.b64encode(hashlib.sha256(pin).digest()).decode('ascii')


def application(ref):
    def git(*args):
        return subprocess.check_output(['git', '-c', 'core.autocrlf=false', *args], cwd=ROOT)
    if ref:
        check(not ref.startswith('-'), 'Invalid Git ref')
        commit = git('rev-parse', '--verify', ref + '^{commit}').decode().strip()
        raw = git('archive', '--format=zip', '-0', commit, '--', 'site/index.html', 'site/assets',
                  'site/favicon.ico', 'site/manifest.webmanifest')
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            d = json.loads(z.read('site/assets/dist.json'))
            wanted = {'assets/dist/' + key for key in d['files']}
            files = {n[5:]: z.read(n) for n in z.namelist() if not n.endswith('/')
                     and ('/dist/' not in n or n[5:] in wanted)}
    else:
        subprocess.run(['node', 'admin-ui/build-site.mjs', '--check'], cwd=ROOT, check=True)
        commit = 'workspace'
        d = json.loads((SITE / 'assets/dist.json').read_bytes())
        files = {p.relative_to(SITE).as_posix(): p.read_bytes()
                 for p in [SITE / 'index.html', SITE / 'favicon.ico', SITE / 'manifest.webmanifest', *(SITE / 'assets').rglob('*')]
                 if p.is_file() and not p.is_symlink() and ('dist' not in p.parts or p.name in d['files'])}
    # Git on Windows can check out text with CRLF. Use the same wire bytes on both sides.
    for path, body in files.items():
        if path.endswith(('.js', '.css', '.html', '.json', '.svg')):
            files[path] = body.replace(b'\r\n', b'\n')
    digests = {k: cas.sha256(v) for k, v in files.items() if k == 'index.html' or k.startswith('assets/dist/')}
    check(all('assets/dist/' + k in files for k in d['files']), 'Incomplete application snapshot')
    return {'ref': commit, 'version': d['version'], 'main': d['main'], 'hashes': digests}, files


def data_snapshot():
    root = SITE / 'data'
    files = {}
    for file in sorted(root.rglob('*.json')):
        check(file.resolve().is_relative_to(root.resolve()), 'Data outside site/data')
        raw = file.read_bytes()
        files[file.relative_to(root).as_posix()] = {'size': len(raw), 'sha256': cas.sha256(raw)}
    return cas.make_manifest(files)


def release(snapshot, media_url):
    media = json.loads((SITE / 'data/media.json').read_bytes())
    media['baseUrl'] = media_url
    raw = cas.json_bytes(media)
    files = {**snapshot['files'], 'media.json': {'size': len(raw), 'sha256': cas.sha256(raw)}}
    manifest = cas.make_manifest(files)
    mp = cas.manifest_key(manifest['release'])
    pointer = cas.validate_pointer({'schemaVersion': 2, 'release': manifest['release'],
        'manifest': mp, 'contentHash': manifest['contentHash'], 'operationId': '1' * 32,
        'publishedAt': '2026-01-01T00:00:00Z'})
    paths = {}
    for k, f in files.items():
        paths[cas.object_key(f['sha256'])] = k
        paths[mp.rsplit('/', 1)[0] + '/' + k] = k
    return files, paths, {cas.current_key(): cas.json_bytes(pointer), mp: cas.json_bytes(manifest)}, raw


@lru_cache(maxsize=180)
def compress(body):
    return gzip.compress(body, compresslevel=5, mtime=0)


@contextmanager
def local_sites(snapshot):
    tls, pin = tls_config()
    images = {}
    class Local(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = unquote(urlsplit(self.path).path).lstrip('/') or 'index.html'
            run = self.server.run
            cold = 'no-store'
            try:
                if path == 'seed':
                    body = b'<!doctype html>'
                elif path in special:
                    body = special[path]
                elif path in paths:
                    key = paths[path]
                    body = media if key == 'media.json' else (SITE / 'data' / key).read_bytes()
                    check(cas.sha256(body) == files[key]['sha256'], 'Changed data during replay')
                elif path.startswith(('cards/', 'images/')):
                    f = (SITE / path).resolve()
                    if not f.is_relative_to((SITE / path.split('/')[0]).resolve()) or f.suffix.lower() not in ('.jpg', '.png', '.jpeg', '.webp', '.avif', '.gif'):
                        raise KeyError(path)
                    body = f.read_bytes()
                    check(images.setdefault(path, cas.sha256(body)) == cas.sha256(body), 'Changed media during replay')
                elif path == 'index.html':
                    body = run['html']
                elif path.startswith('assets/') or path in ('favicon.ico', 'manifest.webmanifest'):
                    body = run['assets'][path]
                    if path == 'assets/dist/' + run['main']:
                        cold = 'public, max-age=3600, immutable'
                else:
                    raise KeyError(path)
            except (FileNotFoundError, KeyError, ValueError):
                run['missing'].add(path)
                self.send_error(404)
                return
            ext = Path(path).suffix
            packed = ext in ['.html', '.js', '.css', '.json', '.svg']
            if packed:
                body = compress(body)
            self.send_response(200)
            self.send_header('Content-Type', {'.js':'text/javascript', '.json':'application/json', '.html':'text/html; charset=utf-8',
                                              '':'text/html'}.get(ext) or mimetypes.guess_type(path)[0] or 'application/octet-stream')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', cold)
            if packed:
                self.send_header('Content-Encoding', 'gzip')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (ConnectionError, OSError):
                pass

        def log_message(self, *args):
            pass

    class Server(http.server.ThreadingHTTPServer):
        request_queue_size = 64

    server = perf.browser_server(Server, Local)
    worker = subprocess.Popen(['node', str(HERE / 'weak_network_server.mjs')], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        worker.stdin.write(json.dumps({'tls': tls, 'port': server.server_port}) + '\n')
        worker.stdin.flush()
        main, cdn = json.loads(worker.stdout.readline())
        url, media_url = f'https://atlas.localhost:{main}/', f'https://media.localhost:{cdn}'
        files, paths, special, media = release(snapshot, media_url)
        # 预先压缩静态数据。打包费用不混入传输时间，不把真实关键词或响应正文写到报告。
        for key in files:
            if '/' not in key or key.startswith('heads/') and '.p1-' not in key:
                compress(media if key == 'media.json' else (SITE / 'data' / key).read_bytes())
        observed = {'/' + k: v for k, v in paths.items() if '/' not in v or v.startswith('tag_zh/search-v1/')
                    or (v.startswith('heads/') and '.p1-' not in v)}
        for path in special:
            observed['/' + path] = path.split('/')[-1]
        yield server, pin, url, media_url, observed, images
    finally:
        worker.stdin.close()
        try:
            worker.wait(timeout=5)
        except subprocess.TimeoutExpired:
            worker.terminate()
            worker.wait(timeout=5)
        worker.stdout.close()
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)
        compress.cache_clear()


def network(c, mbps):
    speed = int(mbps * 125000) or -1
    c.command('Network.emulateNetworkConditions', {'offline': False, 'latency': 180 if mbps else 0,
        'downloadThroughput': speed, 'uploadThroughput': speed, 'connectionType': 'cellular3g' if mbps else 'wifi'})


def open_search(c):
    c.eval("document.querySelector('#mobileSearchBtn').click()")
    time.sleep(.45)
    for action in ('keyDown', 'keyUp'):
        c.command('Input.dispatchKeyEvent', {'type': action, 'key': 'ArrowRight', 'code': 'ArrowRight',
                                             'windowsVirtualKeyCode': 39})


def exercise_recovery(c, case, fail_book):
    if case == 'retype':
        # 按真实输入防抖依次占满四个不同分片，第五片在队列里等两秒以上。
        c.eval("weak.fault('queue')")
        for i, query in enumerate(['白', '白发', '蓝眼', '光'], 1):
            c.eval('weak.type(' + json.dumps(query) + ')')
            perf.wait_for(c, f'weak.held()==={i}', 'four distinct shards', timeout=4, interval=.05)
        c.eval('weak.start()')
        time.sleep(2.6)
        check(c.eval('weak.held()') == 4, 'translation concurrency overflow')
        c.eval('weak.resume()')
        perf.wait_for(c, "weak.state()==='complete' && weak.requests().filter(t=>t==='zh').length===5",
                      'retyped query', timeout=35)
        check(c.eval("document.querySelector('#search').value==='女孩' && history.state.route.q==='女孩'"),
              'late translation overwrote new query')
        return {'shards': 5, 'held': 4}
    # 一次只阻断一个来源。取同一版代理的重试也必须失败，观察真正的缺来源状态。
    fault = 'zh' if case == 'recovery' else 'book'
    c.eval(f"weak.fault('{fault}');weak.start()")
    perf.wait_for(c, "weak.state()==='partial'", 'partial results and retry button', timeout=45)
    original = c.eval('weak.count()')
    prior = len(c.eval('weak.requests()'))
    c.eval("weak.fault('');" + ("window.dispatchEvent(new Event('online'))" if fault == 'zh' else 'weak.retry()'))
    perf.wait_for(c, "weak.state()==='complete'", 'missing source recovery', timeout=15)
    end = c.eval('weak.count()')
    retried = c.eval('weak.requests()')[prior:]
    check(retried == ['zh' if fault == 'zh' else fail_book], 'unexpected extra downloads during retry')
    check(end > original > 0, 'partial hit count did not increase after recovery')
    return {'partial': original, 'complete': end, 'retried': retried}


def replay(lab, package, case, speed, book):
    server, pin, url, media_url, objects, _ = lab
    build, assets = package
    html = assets['index.html'].replace(b'https://assets.quicktagcloud.com', media_url.encode()).replace(
        b'"remoteHosts":["novelai.quicktagcloud.com"]', b'"remoteHosts":["atlas.localhost"]')
    server.run = {'assets': assets, 'html': html, 'main': build['main'], 'missing': set()}
    cfg = {'objects': objects, 'media': media_url, 'version': build['version'], 'main': build['main'],
           'failBook': 'nai5_community_pack.json',
           'events': [], 'book': book}
    probe = ('window.__weakProfile=' + json.dumps(cfg, separators=(',', ':')) + ';\n' + perf.probe_source('weak')
             + '\n' + (HERE / 'weak_network_probe.js').read_text('utf8'))
    with perf.chrome(local_pin=pin) as c:
        c.command('Network.setCacheDisabled', {'cacheDisabled': False})
        perf.navigate(c, url + 'seed')
        if case == 'cached':
            c.eval("fetch('/assets/dist/" + build['main'] + "').then(r=>r.arrayBuffer()).then(b=>b.byteLength)")
        c.command('Page.addScriptToEvaluateOnNewDocument', {'source': probe})
        c.command('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 2, 'mobile': True})
        c.command('Emulation.setTouchEmulationEnabled', {'enabled': True})
        c.command('Emulation.setCPUThrottlingRate', {'rate': 4})
        network(c, 0 if case == 'search' else speed)
        perf.navigate(c, url + ('?c=' + ARTIST if case == 'artist' else ''))
        perf.wait_for(c, 'window.__lab?.timings.boot_image', 'visible first image', timeout=48)
        recovery = None
        if case == 'early':
            check(not c.eval('!!__lab.timings.boot_full'), 'first book already complete before early input')
        else:
            perf.wait_for(c, '__lab.timings.boot_full', 'whole book', timeout=95)
        if case in ('search', 'early', *FUNCTIONAL):
            open_search(c)
            if case in FUNCTIONAL:
                recovery = exercise_recovery(c, case, cfg['failBook'])
            else:
                if case == 'search':
                    network(c, speed)
                c.eval('weak.start()')
                perf.wait_for(c, 'window.__weakProfile.finished', 'terminal search status', timeout=126)
        time.sleep(.6)
        c.eval('__lab.drain()')
        r = c.eval('weak.summary()')
        r['env'] = perf.environment(c)
        r['env']['probe'] = 'weak-network-v1'
        if recovery:
            r['recovery'] = recovery
        external = [v for v in c.events if v['method'] == 'Network.responseReceived'
                    and urlsplit(v['params']['response']['url']).hostname not in ('atlas.localhost', 'media.localhost', None)]
        check(not external, 'unexpected external response')
        check(not server.run['missing'], 'missing local file: ' + ', '.join(sorted(server.run['missing'])[:4]))
    check(not r['errors'] and r['version'] == build['version'], 'wrong version or JavaScript error')
    check(r['nav'] == 'h2' and r['usedHead'], 'missing HTTP/2 or first-book head')
    for name in ('current.json', 'manifest.json', 'codexes.json', 'media.json', 'heads/' + book + '.json', build['main']):
        # 失败注入可能额外取同版代理清单，主链只计算静态域。
        rows = [t for t in r['rows'] if t['file'] == name and t['media'] == (name != build['main'])]
        check(len(rows) == 1 and rows[0]['bytes'] > 0 and (rows[0]['protocol'] == 'h2'
              or (case == 'cached' and name == build['main'] and r['cached'])), f'invalid critical resource: {name}: {rows}')
    check(r['cached'] == (case == 'cached'), 'wrong main script cache state')
    check(sum(t['file'] == book + '.json' for t in r['transfers']) == 1, 'duplicate or missing whole book')
    if case in ('early', 'search'):
        check(r['site'] and any(t['file'] == 'zh' for t in r['transfers']), 'did not exercise site search + translation')
        check(any(k == 'site_full' for k, _ in r['samples']), 'missing terminal performance sample')
    elif case not in FUNCTIONAL:
        check(r['visible']['count'] and r['visible']['count'] == r['visible']['recorded'], 'missing visible card timing')
    return r


def issues(result, case):
    if case in ('search', 'early'):
        full = [d.split('.')[-1] for k, d in result['samples'] if k == 'site_full']
        if result['outcome'] != 'complete' or not full or not full[-1].isdigit():
            return ['incomplete']
        if not result['hits'] or not all(result['metrics'].get(k) for k in ('site_first', 'site_full', 'zh')):
            return ['no matches or missing timing']
    if case in FUNCTIONAL:
        if result['outcome'] != 'complete' or not result['hits']:
            return ['lost results after recovery']
        if case in ('recovery', 'book_retry'):
            reason = 'search.zh_read' if case == 'recovery' else 'search.book_read'
            observed = [value for name, value in result['events'] if name == 'diag1']
            if observed.count(reason) != 1 or observed.count('search.partial') != 1:
                return ['missing or repeated failure diagnostics']
    return []


def hit_counts(groups):
    # 所有查询使用同一测试词、开放范围和静态快照。缺来源的旧版不能作为召回对照。
    return sorted({run['hits'] for group in groups.values() for side in ('before', 'after')
                   for run in group[side] if run['outcome'] == 'complete' and run['hits']})


def summarize(runs):
    common = set.intersection(*(set(r['metrics']) for r in runs))
    # UI 最终补齐时站内计时可能已经超时。保留逐轮原始读数，不给这样的组算成功耗时。
    if 'site_full' in common and any(issues(r, 'search') for r in runs):
        common.discard('site_full')
    return {k: statistics.median(r['metrics'][k] for r in runs) for k in sorted(common)
            if all(isinstance(r['metrics'][k], (float, int)) for r in runs)}


def compare(before, after):
    check(len(before) == len(after) and len(before) >= 3, 'at least three matched pairs required')
    check(all(r['env'] == before[0]['env'] for r in before + after), 'different environments')
    old, new = summarize(before), summarize(after)
    return [key for key, minimum in BUDGETS.items() if key in old and key in new
            and new[key] - old[key] >= minimum and new[key] >= old[key] * (1 + perf.RATIO)]


def readable(report):
    lines = ['# 弱网首开与全站搜索', '', report['status'] + '　' + report['at']]
    if report.get('budget'):
        lines += ['', report['budget']['message']]
        if report['budget']['status'] == 'FAIL':
            return '\n'.join(lines) + '\n\n首屏预算超限，未执行回放。\n'
    lines += ['', '隔离 Chrome，390 × 844，CPU 四倍降速，180 毫秒延迟。双域 HTTP/2 和本地 v2 清单。'
             '接口为模拟响应，时长为各轮中位数，单位毫秒。单轮只作功能复测。', '',
             'cold 是实际默认首页，cached 只预热主脚本，artist 指定画师册。early 在首张图出现后全站查询，'
             'search 在首书就绪后限速查询，recovery 验断线恢复，book_retry 验补书，retype 验快速改词。', '',
             '| 场景 | 项目 | 变更前 | 本次 | 差值 |', '|---|---|---:|---:|---:|']
    for key, group in report['cases'].items():
        if not group.get('after'):
            continue
        old = summarize(group['before']) if group.get('before') else {}
        timings = {} if group['case'] in FUNCTIONAL else summarize(group['after'])
        for metric, value in timings.items():
            base = old.get(metric)
            delta = f'{value - base:+g}' if base is not None else '—'
            lines.append(f"| {key} | {LABELS.get(metric, metric)} | {base if base is not None else '—'} | {value} | {delta} |")
        if group['after'][0].get('site'):
            line = []
            for side in ('before', 'after'):
                rows = group.get(side, [])
                line.append(f"{sum(not issues(r, group['case']) for r in rows)}/{len(rows)}" if rows else '—')
            lines.append(f'| {key} | 通过轮次 | {line[0]} | {line[1]} | — |')
            counts = [' / '.join(str(r['hits']) for r in group.get(side, [])) or '—' for side in ('before', 'after')]
            lines.append(f'| {key} | 逐轮最终命中 | {counts[0]} | {counts[1]} | — |')
            fault = group['after'][0].get('recovery', {})
            if 'partial' in fault:
                lines.append(f"| {key} | 缺来源 → 恢复 | — | {fault['partial']} → {fault['complete']} | — |")
    for item in report.get('failures', []):
        lines.append('\n- ' + item)
    if report.get('error'):
        lines.append('\n阻塞原因　' + report['error'])
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--case', nargs='+', choices=GROUPS, default=list(GROUPS))
    parser.add_argument('--mbps', nargs='+', type=float, choices=(2, .8), default=[2, .8])
    parser.add_argument('--runs', type=int, choices=(1, 3, 5), default=1)
    parser.add_argument('--before', help='本仓库的对照提交。三轮以上按相同输入交替检查回退。')
    args = parser.parse_args()
    start = datetime.now(timezone.utc)
    folder = ROOT / 'output' / 'weak-network' / start.strftime('%Y%m%dT%H%M%S-%fZ')
    check(folder.resolve().is_relative_to(ROOT), 'invalid output folder')
    folder.mkdir(parents=True, exist_ok=False)
    print(folder, flush=True)
    report = {'at': start.isoformat(), 'status': 'BLOCKED', 'options': vars(args), 'cases': {}, 'failures': []}
    try:
        packages = {'after': application(None)}
        perf.check_budget(ROOT, report, packages['after'][0]['version'])
        snapshot = data_snapshot()
        report['source'] = snapshot['release']
        report['dataFiles'] = len(snapshot['files'])
        books = json.loads((SITE / 'data/codexes.json').read_bytes())
        default = next(b['id'] for b in books if b.get('isDefault') and not b.get('nsfw'))
        report['default'] = default
        if args.before:
            packages['before'] = application(args.before)
        report['builds'] = {k: v[0] for k, v in packages.items()}
        report['tools'] = {p.name: cas.sha256(p.read_bytes()) for p in
                           (Path(__file__), perf.PROBE, HERE / 'weak_network_probe.js', HERE / 'weak_network_server.mjs',
                            HERE / 'verify_performance.py', HERE / 'performance_budget.py', HERE / 'test_performance_budget.mjs')}
        with local_sites(snapshot) as lab:
            for case in dict.fromkeys(args.case):
                for speed in ([0] if case in FUNCTIONAL else dict.fromkeys(args.mbps)):
                    name = case + (f'-{speed:g}M' if speed else '')
                    group = report['cases'][name] = {'case': case, 'after': [], 'before': []}
                    rounds = 1 if case in FUNCTIONAL else args.runs
                    pair = ['before', 'after'] if args.before and case not in FUNCTIONAL else ['after']
                    for i in range(rounds):
                        for side in (pair if i % 2 == 0 else pair[::-1]):
                            print(f'{name} {side} {i + 1}/{rounds}', flush=True)
                            run = replay(lab, packages[side], case, speed, ARTIST if case == 'artist' else default)
                            check(report.setdefault('env', run['env']) == run['env'], 'browser or machine changed')
                            group[side].append(run)
                            (folder / f'{name}-{side}-{i+1}.json').write_text(JSON(run), encoding='utf8')
                            print(run['metrics'], run.get('outcome'), run.get('hits'), flush=True)
                            if side == 'after':
                                report['failures'].extend(name + ': ' + msg for msg in issues(run, case))
                    if len(group['before']) >= 3:
                        regressions = compare(group['before'], group['after'])
                        report['failures'].extend(name + ': ' + k for k in regressions)
            report['images'] = lab[-1]
        counts = hit_counts(report['cases'])
        if len(counts) > 1:
            report['failures'].append(f'相同输入的完整结果命中数不一致 {counts}')
        check(data_snapshot() == snapshot and application(None)[0] == report['builds']['after'], 'inputs changed during benchmark')
        report['status'] = 'FAIL' if report['failures'] else (
            'PASS' if args.before and args.runs >= 3 and any(v['before'] for v in report['cases'].values()) else 'MEASURED')
    except perf.BudgetExceeded as exc:
        report['status'] = 'FAIL'
        report['failures'].append(str(exc))
    except Exception as exc:
        report['error'] = f'{type(exc).__name__}: {str(exc)[:320]}'
        print(report['error'], file=sys.stderr)
    report['finished'] = datetime.now(timezone.utc).isoformat()
    (folder / 'report.json').write_text(JSON(report), encoding='utf8')
    (folder / 'report.md').write_text(readable(report), encoding='utf8')
    print(report['status'], folder / 'report.md', flush=True)
    return {'BLOCKED': 2, 'FAIL': 1}.get(report['status'], 0)


if __name__ == '__main__':
    raise SystemExit(main())

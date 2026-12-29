"""Synthetic comparison and first-load budget fixtures, no browser or private site data."""
import base64
import contextlib
from copy import deepcopy
import errno
import io
import json
from pathlib import Path
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from tools.verify_performance import compare, environment, local_server, readable_result, summarize, SCENARIOS, DELTA
from tools import run_project_checks as runner, verify_performance as perf, verify_weak_network as weak


class BudgetTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.site = self.root / 'site'
        self.dist = self.site / 'assets/dist'
        self.dist.mkdir(parents=True)
        (self.site / 'index.html').write_text(
            '<link rel="stylesheet" href="assets/dist/base.css"><script src="assets/dist/main.js"></script>', 'utf8')
        (self.dist / 'base.css').write_text('body{}', 'utf8')
        (self.site / 'assets/dist.json').write_text(
            '{"version":"test","first":["main.js"],"main":"main.js"}', 'utf8')
        (self.root / 'tools').mkdir()
        self.script = self.root / 'tools/test_performance_budget.mjs'
        shutil.copyfile(Path(__file__).with_name(self.script.name), self.script)
        (self.root / 'admin-ui').mkdir()
        (self.root / 'admin-ui/build-site.mjs').write_text('// current fixture', 'utf8')

    def fixture(self, size, padding=0):
        # Use real per-file gzip. Compressible padding independently exercises the raw byte cap.
        body = base64.b64encode(random.Random(42).randbytes(size))
        (self.dist / 'main.js').write_bytes(b'/*' + body + b' ' * padding + b'*/\r\n')

    def test_real_budget_exit_status_and_project_report(self):
        check = next(c for c in runner.selected_checks('quick') if c.id == 'performance_budget')
        for size, padding, level, rc in [(270000, 0, 'PASS', 0), (316000, 0, 'WARN', 0),
                                         (340000, 0, 'FAIL', 1), (316000, 600000, 'FAIL', 1)]:
            with self.subTest(level=level, padding=padding):
                self.fixture(size, padding)
                p = subprocess.run(['node', str(self.script)], cwd=self.root, encoding='utf8',
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
                self.assertEqual(p.returncode, rc, p.stdout)
                result = runner.classify(check, dict(executed=True, timed_out=False, output=p.stdout,
                                                     returncode=p.returncode))
                self.assertEqual(result['status'], 'FAIL' if rc else 'PASS')
                budget = result['budget']
                self.assertEqual(budget['status'], level)
                self.assertEqual(budget['warnAt']['jsGzip'], 305 * 1024)
                self.assertEqual(budget['limits']['jsGzip'], 320 * 1024)
                self.assertEqual(budget['actual']['scripts'], 1)
                self.assertIn(budget['message'], result['reason'])
                if padding:
                    self.assertIn('jsBytes', result['reason'])
                if level == 'WARN':
                    self.assertIn('WARN', p.stdout)
                    self.assertIn('提醒', result['reason'])
                    self.assertIn('PASS initial page performance budget', p.stdout)
                if rc:
                    self.assertNotIn('PASS initial page performance budget', p.stdout)

    def test_warning_cannot_hide_missing_or_inconsistent_evidence(self):
        self.fixture(316000)
        check = next(c for c in runner.selected_checks('quick') if c.id == 'performance_budget')
        output = subprocess.check_output(['node', str(self.script)], cwd=self.root, encoding='utf8', timeout=20)
        marker = 'PASS initial page performance budget'
        for value, rc in [(marker, 0), (output.replace(marker, ''), 0), (output, 1),
                          (output + output, 0), (output.replace('"jsGzip"', '"missing"'), 0)]:
            verdict = runner.classify(check, dict(executed=True, timed_out=False, output=value, returncode=rc))
            self.assertEqual(verdict['status'], 'FAIL')
        with self.assertRaisesRegex(ValueError, 'version changed'):
            perf.check_budget(self.root, {}, 'different')

    def test_warning_continues_but_hard_failure_never_creates_baseline_or_starts_replay(self):
        (self.site / 'data').mkdir()
        (self.site / 'data/codexes.json').write_text('[{"id":"fixture","isDefault":true}]', 'utf8')
        with patch.object(perf, 'ROOT', self.root), patch.object(perf, 'SITE', self.site), \
                patch.object(weak, 'ROOT', self.root), patch.object(weak, 'SITE', self.site), \
                patch.object(perf, 'measure') as measure, patch.object(weak, 'local_sites') as sites, \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.fixture(316000)
            with patch.object(sys, 'argv', ['test', '--measure-only']):
                self.assertEqual(perf.main(), 0)
            measure.assert_called_once()
            reports = self.root / 'output/performance-lab'
            first, = reports.glob('*.json')
            result = json.loads(first.read_text('utf8'))
            self.assertEqual(result['status'], 'MEASURED')
            self.assertEqual(result['budget']['status'], 'WARN')
            self.assertIn('提醒', first.with_suffix('.md').read_text('utf8'))
            self.fixture(340000)
            with patch.object(sys, 'argv', ['test', '--create-baseline']):
                self.assertEqual(perf.main(), 1)
            self.assertFalse((reports / 'baseline.json').exists())
            measure.assert_called_once()
            with patch.object(sys, 'argv', ['test', '--case', 'cold']), \
                    patch.object(weak, 'application', return_value=({'version': 'test'}, {})):
                self.assertEqual(weak.main(), 1)
            sites.assert_not_called()
            weak_result, = (self.root / 'output/weak-network').glob('*/report.json')
            for path in [weak_result, next(p for p in reports.glob('*.json') if p != first)]:
                report = json.loads(path.read_text('utf8'))
                self.assertEqual((report['status'], report['budget']['status']), ('FAIL', 'FAIL'))
                self.assertIn('硬上限', path.with_suffix('.md').read_text('utf8'))


def example():
    runs = [{'timings': {key: 1000 if key != 'scroll_p95' else 32 for key in DELTA}, 'peak': 200} for _ in range(3)]
    case = {'config': dict(SCENARIOS['mobile']), 'runs': runs, 'median': summarize(runs, 'mobile')}
    return {'version': 1, 'environment': {'browser':'Chrome/test'}, 'status': 'BASELINE', 'cases': {'mobile': case}}


class ComparisonTests(unittest.TestCase):
    def test_local_port_collision_is_handled_before_the_browser_starts(self):
        server = Mock()
        with patch('tools.verify_performance.http.server.ThreadingHTTPServer',
                   side_effect=[OSError(errno.EADDRINUSE, 'busy'), server]) as bind:
            self.assertIs(local_server(), server)
            self.assertEqual(bind.call_count, 2)
            for call in bind.call_args_list:
                host, port = call.args[0]
                self.assertEqual(host, '127.0.0.1')
                self.assertTrue(20000 <= port < 60000)
        with patch('tools.verify_performance.http.server.ThreadingHTTPServer',
                   side_effect=OSError(errno.EMFILE, 'unrelated')) as bind:
            with self.assertRaises(OSError):
                local_server()
            self.assertEqual(bind.call_count, 1)

    def setUp(self):
        self.before = example()
        self.current = deepcopy(self.before)
        self.result = self.current['cases']['mobile']

    def judge(self):
        self.result['median'] = summarize(self.result['runs'], 'mobile')
        return [item['metric'] for item in compare(self.current, self.before)]

    def test_one_outlier_does_not_block_and_repeated_regressions_do(self):
        for run in self.result['runs'][:2]:
            run['timings']['site_warm'] = 1600
            run['timings']['switch_ready'] = 1410
            run['timings']['scroll_p95'] = 40
            run['peak'] = 520
            if run is self.result['runs'][0]:
                self.assertEqual(self.judge(), [])
        self.assertEqual(set(self.judge()), {'site_warm','switch_ready','scroll_p95','peak'})

    def test_both_thresholds_required(self):
        for run in self.result['runs']:
            run['timings']['boot_ready'] = 1300
            run['timings']['search_clear'] = 1249
        self.assertEqual(self.judge(), [])

    def test_one_machine_from_two_windows_entrypoints(self):
        cdp = Mock()
        cdp.command.return_value = {'product': 'Chrome/159.0'}
        with patch('platform.machine', return_value=''):
            first = environment(cdp)
        with patch('platform.machine', return_value='AMD64'):
            second = environment(cdp)
        self.assertTrue(first['machine'])
        self.assertEqual(first, second)

    def test_summary_shows_measurements_and_does_not_claim_success_on_incomplete_runs(self):
        for value in (self.before,self.current):
            value.update(capturedAtUtc='2026-12-24T06:00:00Z',siteVersion='mock')
            for row in value['cases']['mobile']['runs']:
                row.update(blocks=1,transfer={'head':{'start':8,'firstByte':800,'end':840}})
        self.current.update(status='PASS',regressions=[])
        output = readable_result(self.current,self.before)
        self.assertIn('8、800、840', output)
        self.assertIn('紧凑三列', output)
        self.current['status']='BLOCKED'
        self.assertNotIn('通过',readable_result(self.current,self.before))

    def test_reject_mismatch_and_incomplete_results(self):
        for change in ('environment','profile','missing','too_few','invalid','skipped','median'):
            with self.subTest(change=change), self.assertRaises((ValueError, KeyError)):
                other = deepcopy(self.before)
                c = other['cases']['mobile']
                if change == 'environment':
                    other['environment']['browser'] = 'different'
                if change == 'profile':
                    c['config']['cpu'] = 1
                if change == 'missing':
                    del c['runs'][0]['timings']['site_first']
                if change == 'too_few':
                    c['runs'].pop()
                if change == 'invalid':
                    c['runs'][1]['timings']['site_warm'] = float('nan')
                if change == 'skipped':
                    other['status'] = 'BLOCKED'
                if change == 'median':
                    c['median']['switch_ready'] = 4
                compare(self.current,other)


class WeakNetworkTests(unittest.TestCase):
    @staticmethod
    def trial(**metrics):
        return {'metrics': dict(boot_ready=1000, boot_image=1100, **metrics),
                'env': {'browser': 'fake'}, 'samples': [['site_full', 'pu.s.n.c.15']],
                'outcome': 'complete', 'hits': 7}

    def test_incomplete_search_is_not_success_even_with_results(self):
        r = self.trial(site_first=450, site_full=1234, zh=700)
        self.assertEqual(weak.issues(r, 'early'), [])
        r['samples'][0][1] = 'pu.s.n.c.failed'
        self.assertTrue(weak.issues(r, 'early'))
        self.assertNotIn('site_full', weak.summarize([r]))
        r['samples'][0][1] = 'pu.s.n.c.timeout'
        self.assertNotIn('site_full', weak.summarize([r]))
        self.assertIn('site_first', weak.summarize([r]))
        r['outcome'] = 'partial'
        r['metrics'].pop('site_full')
        self.assertTrue(weak.issues(r, 'search'))
        self.assertNotIn('site_full', weak.summarize([r, self.trial(site_full=1)]))

    def test_hit_counts_agree_for_recovered_and_complete_queries_only(self):
        old = self.trial()
        old.update(hits=2, outcome='partial')
        groups = {'early-0.8M': {'case': 'early', 'before': [old], 'after': [self.trial()]},
                  'search-2M': {'case': 'search', 'before': [self.trial()], 'after': [self.trial()]},
                  'book_retry': {'case': 'book_retry', 'before': [], 'after': [self.trial()]},
                  'cold-2M': {'case': 'cold', 'before': [], 'after': [{'hits': None, 'outcome': None}]}}
        self.assertEqual(weak.hit_counts(groups), [7])
        groups['book_retry']['after'][0]['hits'] = 6
        self.assertEqual(weak.hit_counts(groups), [6, 7])
        groups['early-0.8M']['after'][0]['hits'] = 2
        self.assertEqual(weak.hit_counts(groups), [2, 6, 7])

    def test_recovery_checks_live_results_and_one_diagnostic_for_each_fault(self):
        run = self.trial()
        run['events'] = [['diag1', 'search.partial'], ['diag1', 'search.zh_read']]
        self.assertEqual(weak.issues(run, 'recovery'), [])
        self.assertTrue(weak.issues(run, 'book_retry'))
        run['events'].append(['diag1', 'search.partial'])
        self.assertTrue(weak.issues(run, 'recovery'))
        run.update(outcome='partial')
        self.assertTrue(weak.issues(run, 'retype'))

    def test_paired_comparisons_use_both_thresholds_and_reject_unpaired_runs(self):
        before = [self.trial(zh=500, allImages=2000) for _ in range(3)]
        after = [self.trial(zh=999, allImages=2500) for _ in range(3)]
        self.assertEqual(weak.compare(before, after), ['allImages'])
        with self.assertRaises(ValueError):
            weak.compare(before[:2], after[:2])
        after[0]['env'] = {}
        with self.assertRaises(ValueError):
            weak.compare(before, after)


if __name__ == '__main__':
    unittest.main()

"""Validate benchmark comparisons with synthetic numbers only, no browser or site data."""
from copy import deepcopy
import errno
import unittest
from unittest.mock import Mock, patch
from tools.verify_performance import compare, environment, local_server, readable_result, summarize, SCENARIOS, DELTA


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


if __name__ == '__main__':
    unittest.main()

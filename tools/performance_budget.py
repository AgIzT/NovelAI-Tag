"""Read the shared Node first-load budget verdict without reimplementing its thresholds."""
import json
import subprocess


class BudgetExceeded(Exception):
    """A measured hard limit failed. Missing evidence is a separate execution error."""


def parse_budget(output, returncode):
    prefix = 'Local first-load budget '
    lines = output.splitlines()
    entries = [line[len(prefix):] for line in lines if line.startswith(prefix)]
    if len(entries) != 1:
        raise ValueError('missing or ambiguous first-load budget report')
    budget = json.loads(entries[0])
    if not isinstance(budget, dict) or budget.get('status') not in ('PASS', 'WARN', 'FAIL'):
        raise ValueError('invalid first-load budget status')
    failed = budget['status'] == 'FAIL'
    if (returncode != int(failed) or lines.count('PASS initial page performance budget') != int(not failed)
            or not isinstance(budget.get('errors'), list) or bool(budget['errors']) != failed
            or not isinstance(budget.get('message'), str) or not budget['message'].startswith(budget['status'] + ' ')
            or not budget.get('siteVersion')):
        raise ValueError('inconsistent first-load budget evidence')
    for key in ('actual', 'warnAt', 'limits'):
        if not isinstance(budget.get(key), dict) or type(budget[key].get('jsGzip')) is not int:
            raise ValueError('missing jsGzip in first-load budget ' + key)
    return budget


def check_budget(root, report, version):
    result = subprocess.run(['node', 'tools/test_performance_budget.mjs'], cwd=root,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding='utf8', timeout=30)
    budget = parse_budget(result.stdout, result.returncode)
    if budget['siteVersion'] != version:
        raise ValueError('site version changed during first-load budget check')
    report['budget'] = budget
    print(budget['message'], flush=True)
    if budget['status'] == 'FAIL':
        raise BudgetExceeded(budget['message'])

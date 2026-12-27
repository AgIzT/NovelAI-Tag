// 不装依赖、不改项目文件。在临时副本中验证登记表、独立后台与 --check 的失效条件。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readPanels } from '../admin-ui/panels.mjs';

const root = resolve(import.meta.dirname, '..');
const copy = mkdtempSync(join(tmpdir(), 'atlas-panels-'));
const registry = join(copy, 'admin-ui/panels.json');
const source = join(copy, 'submissions-ui/src');
const generated = join(copy, 'site/assets/community/generated');
const check = (status, admin = false) => {
  const result = spawnSync(process.execPath, ['admin-ui/build.mjs', '--check', ...(admin ? [] : ['--submissions'])],
    { cwd: copy, encoding: 'utf8' });
  assert.equal(result.status, status, result.stdout + result.stderr);
  if (!status) assert.match(result.stdout, admin ? /admin UI bundle: PASS/ : /submissions UI bundle: PASS/);
  return result.stderr;
};

try {
  for (const name of ['admin-ui/build.mjs', 'admin-ui/package.json', 'admin-ui/package-lock.json', 'admin-ui/src',
    'admin-ui/panels.mjs', 'admin-ui/panels.json', 'admin-ui/panels.generated.json', 'submissions-ui/src',
    'site/assets/admin2/generated', 'site/assets/community/generated']) {
    cpSync(join(root, name), join(copy, name), { recursive: true });
  }
  check(0);
  check(0, true);
  const original = readFileSync(registry, 'utf8');
  const { runtime, panels } = readPanels(registry, source);
  const [first, second] = panels;
  for (const [change, expected] of [
    [{ entry: '../admin-ui/src/entry.js' }, /entry 无效/],
    [{ entry: 'missing/entry.js' }, /入口不存在/],
    [{ entry: second.entry }, /entry 重复/],
    [{ file: 'C:/temp.js' }, /file 无效/],
    [{ file: '..\\outside.js' }, /file 无效/],
    [{ file: runtime }, /file 重复/],
    [{ file: second.file }, /file 重复/],
    [{ mount: 'invalid-name' }, /mount 无效/],
    [{ mount: second.mount }, /mount 重复/],
    [{ chunk: 'vue-runtime' }, /chunk 重复/],
    [{ chunk: '../bad' }, /chunk 无效/],
    [{ offline: 'false' }, /offline/],
    [{ offline: undefined }, /offline/],
    [{ offine: false }, /offline/],
  ]) {
    writeFileSync(registry, JSON.stringify({ runtime, panels: [{ ...first, ...change }, ...panels.slice(1)] }));
    assert.throws(() => readPanels(registry, source), expected, JSON.stringify(change));
  }
  writeFileSync(registry, JSON.stringify({ runtime, panels: panels.slice(1) }));
  assert.match(check(1), /未登记入口/);
  check(0, true); // 主站登记错误不影响独立后台。
  writeFileSync(registry, original + '\n');
  assert.match(check(1), /过期/);
  writeFileSync(registry, original);
  const file = join(generated, first.file);
  const originalScript = readFileSync(file);
  writeFileSync(file, '// invalid\n');
  assert.match(check(1), /过期/);
  renameSync(file, file + '.tmp');
  assert.match(check(1), /缺失/);
  writeFileSync(file, originalScript);
  check(0);
  writeFileSync(join(generated, 'undeclared.js'), '');
  assert.match(check(1), /未登记的生成脚本/);
  mkdirSync(join(source, 'new-panel'));
  writeFileSync(join(source, 'new-panel/entry.js'), '');
  assert.match(check(1), /未登记入口/);
} finally {
  rmSync(copy, { recursive: true, force: true });
}

console.log('panel registry: PASS');

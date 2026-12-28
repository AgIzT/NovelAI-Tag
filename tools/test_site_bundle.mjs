// 主站合并脚本的外围规则：node tools/test_site_bundle.mjs
// 产物与源码是否一致由 node admin-ui/build-site.mjs --check 核对，这里管还原首页、旧文件保留和版本号。全程不联网、不需要打包依赖。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceIndex } from './site-shell.mjs';
import { readPanels } from '../admin-ui/panels.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const html = readFileSync(join(SITE, 'index.html'), 'utf8');
const record = JSON.parse(readFileSync(join(SITE, 'assets/dist.json'), 'utf8'));

// 按需脚本和样式都与本页版本绑定。首屏预热与点击后的请求使用同一份映射。
for (const style of record.linked.filter(name => name.endsWith('.css'))) {
  const versioned = record.panelStyles?.[style];
  assert.ok(versioned && record.files[versioned], style + ' 没有随页面版本保留');
  assert.ok(html.includes(`content="assets/${style}" data-src="assets/dist/${versioned}"`), style + ' 版本映射缺失');
}

// 常驻账号入口和按需面板分开。只核对在用版本，旧标签页保留的历史产物不计入。
const { panels, runtime } = readPanels();
const generated = [runtime, ...panels.map(panel => panel.file)].map(file => 'community/generated/' + file);
assert.deepEqual(record.modules.filter(path => path.startsWith('community/generated/')).sort(), generated.sort(),
  '主站清单必须覆盖登记的每个面板与共享运行时');
const scripts = Object.keys(record.files).filter(file => file.endsWith('.js'));
const lazy = new Set(scripts.flatMap(file => [...readFileSync(join(SITE, 'assets/dist', file), 'utf8')
  .matchAll(/\bimport\(\s*["'`]\.\/([\w-]+\.js)["'`]\s*\)/g)].map(match => match[1])));
for (const { file, chunk } of [{ file: runtime }, ...panels]) {
  // 投稿编辑器沿用原生 submit.js 作为动态入口，面板编译到同一个按需脚本。
  const name = chunk ?? file.slice(0, -3);
  const matches = Object.keys(record.files).filter(file => new RegExp('^' + name + '-[0-9a-f]+\\.js$').test(file));
  assert.equal(matches.length, 1, name + ' 应为独立的按需脚本');
  assert.ok(!record.first.includes(matches[0]), name + ' 不应进入首屏预加载');
  assert.ok(lazy.has(matches[0]), file + ' 缺少动态加载入口');
}

// 还原首页：JS 与 Python 两份规则结果一致，且能认出线上写法。
const source = sourceIndex(html);
assert.ok(html.includes(`assets/dist/${record.main}`));
assert.ok(!source.includes('assets/dist/') && !source.includes('site-version'));
assert.ok(source.includes('<script type="module" async src="assets/first-screen-prewarm.js"></script>'));
assert.ok(source.includes('<script type="module" src="assets/app.js"></script>'));
assert.equal(sourceIndex(source), source);
const python = spawnSync(process.env.PYTHON || 'python', ['-B', join(ROOT, 'tools/site_shell.py')], { input: html, encoding: 'utf8' });
assert.equal(python.status, 0, python.stderr);
assert.equal(python.stdout, source, 'site_shell.py 与 site-shell.mjs 的结果不一致');

// 版本号带日期，念得出来；_headers 只给带指纹的目录长缓存。
assert.match(record.version, /^\d{4}\.\d{2}\.\d{2}-[0-9a-f]{4}$/);
assert.match(readFileSync(join(SITE, '_headers'), 'utf8').replaceAll('\r\n', '\n'),
  /^\/assets\/dist\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m);
for (const name of Object.keys(record.files)) assert.match(name, /(?:-[0-9a-f]{8}\.(?:js|css)$|^ui-ko-(?:base|help|account|compose|mine|relay|hub|tools|backup|library|blocking|events|report)-[0-9a-f]{8}\.json$)/);
for (const [group,file] of Object.entries(record.ui)) {
  assert.ok(record.files[file] && html.includes('assets/dist/' + file));
  assert.ok(source.includes('assets/ui-locales/ko/' + group + '.json'));
}

// 旧文件保留：在临时仓库里造一个「已推送的上一版」，改动首页后重新生成。
const tmp = mkdtempSync(join(tmpdir(), 'site-bundle-'));
try {
  const site = join(tmp, 'site');
  const dist = join(site, 'assets/dist');
  const day = offset => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const git = (...args) => {
    const done = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: tmp, encoding: 'utf8' });
    assert.equal(done.status, 0, done.stderr);
  };
  const build = (...args) => spawnSync(process.execPath, [join(ROOT, 'admin-ui/build-site.mjs'), '--site', site, ...args], { encoding: 'utf8' });
  mkdirSync(dist, { recursive: true });
  cpSync(join(SITE, 'index.html'), join(site, 'index.html'));
  const styles = [...source.matchAll(/<link rel="stylesheet" href="assets\/([^"]+)"/g)].map(match => match[1]);
  for (const path of [...record.modules, ...record.linked, ...styles, ...Object.keys(record.ui).map(name => 'ui-locales/ko/' + name + '.json'), ...Object.keys(record.files).map(name => 'dist/' + name)]) {
    cpSync(join(SITE, 'assets', path), join(site, 'assets', path));
  }
  const recordFile = join(site, 'assets/dist.json');
  const published = { ...record,
    files: { ...record.files, 'old-11111111.js': 'x' },
    retired: { 'week-22222222.js': day(6), 'gone-33333333.js': day(12) } };
  for (const name of ['old-11111111.js', 'week-22222222.js', 'gone-33333333.js']) writeFileSync(join(dist, name), '// ' + name + '\n');
  writeFileSync(recordFile, JSON.stringify(published));
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'published'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  // 手头这份：内容相同但没有保留旧文件，还有一份从没上过线的产物。
  for (const name of ['old-11111111.js', 'week-22222222.js', 'gone-33333333.js']) rmSync(join(dist, name));
  writeFileSync(join(dist, 'draft-44444444.js'), '// 本地试打包\n');
  writeFileSync(recordFile, JSON.stringify({ ...record, retired: {} }));
  assert.equal(build('--check').status, 1, '多出的产物应当报错');
  let done = build();
  assert.equal(done.status, 0, done.stderr);
  const next = JSON.parse(readFileSync(recordFile, 'utf8'));
  assert.deepEqual(Object.keys(next.retired), ['old-11111111.js', 'week-22222222.js'], '上一版和未满 7 天的要留，过期的不留');
  assert.equal(readFileSync(join(dist, 'old-11111111.js'), 'utf8'), '// old-11111111.js\n', '旧文件从已推送的版本取回');
  assert.ok(!existsSync(join(dist, 'draft-44444444.js')) && !existsSync(join(dist, 'gone-33333333.js')));
  assert.equal(next.version, record.version, '网页没变，版本号不变');
  assert.equal(build('--check').status, 0);

  // 只改样式也换版本号并更新合并样式，不需要重新打包脚本。
  writeFileSync(join(site, 'assets', styles[0]), '/* 改过 */\n');
  assert.match(build('--check').stderr, /版本号没有更新/);
  const beforeJs = readdirSync(dist).filter(name => name.endsWith('.js')).sort();
  done = build();
  assert.equal(done.status, 0, done.stderr);
  const restyled = JSON.parse(readFileSync(recordFile, 'utf8'));
  assert.notEqual(restyled.version, next.version);
  assert.notEqual(restyled.styleCore, next.styleCore);
  assert.ok(next.styleCore in restyled.retired);
  assert.ok(readFileSync(join(site, 'index.html'), 'utf8').includes(`content="${restyled.version}"`));
  assert.deepEqual(readdirSync(dist).filter(name => name.endsWith('.js')).sort(), beforeJs);
  assert.equal(build('--check').status, 0);

  // 只换懒加载样式时保留旧页面需要的文件，首屏不为此引入新脚本。
  const target = 'favorites-backup.css';
  const oldStyle = restyled.panelStyles[target];
  writeFileSync(join(site, 'assets', target), '.test-change{color:red}\n');
  assert.equal(build('--check').status, 1);
  done = build();
  assert.equal(done.status, 0, done.stderr);
  const lazy = JSON.parse(readFileSync(recordFile, 'utf8'));
  assert.notEqual(lazy.panelStyles[target], oldStyle);
  assert.ok(oldStyle in lazy.retired);
  assert.ok(existsSync(join(dist, oldStyle)));
  assert.equal(lazy.main, restyled.main);
  assert.equal(build('--check').status, 0);

  // 只修正一条韩语不重编脚本，不影响其它语言包，已经打开的旧页仍能取回旧词表。
  const accountFile = join(site, 'assets/ui-locales/ko/account.json');
  const accountWords = JSON.parse(readFileSync(accountFile, 'utf8'));
  const accountWord = '永久注销账号';
  assert.ok(accountWords[accountWord]);
  accountWords[accountWord] += ' (테스트)';
  writeFileSync(accountFile, JSON.stringify(accountWords, null, 2) + '\n');
  assert.match(build('--check').stderr, /界面译文已更新/);
  done = build();
  assert.equal(done.status, 0, done.stderr);
  const localized = JSON.parse(readFileSync(recordFile, 'utf8'));
  assert.notEqual(localized.version, lazy.version);
  assert.deepEqual(localized.first, lazy.first);
  assert.equal(localized.main, lazy.main);
  assert.equal(localized.styleCore, lazy.styleCore);
  assert.equal(localized.styleCommunity, lazy.styleCommunity);
  assert.deepEqual(localized.panelStyles, lazy.panelStyles);
  assert.deepEqual(Object.keys(lazy.ui).filter(k => lazy.ui[k] !== localized.ui[k]), ['account']);
  assert.deepEqual(Object.keys(lazy.files).filter(k => lazy.files[k] !== localized.files[k]), [lazy.ui.account]);
  assert.ok(lazy.ui.account in localized.retired);
  assert.ok(existsSync(join(dist, lazy.ui.account)));
  assert.equal(JSON.parse(readFileSync(join(dist, localized.ui.account), 'utf8'))[accountWord], accountWords[accountWord]);
  assert.ok(readFileSync(join(site, 'index.html'), 'utf8').includes('assets/dist/' + localized.ui.account));
  assert.equal(build('--check').status, 0);

  // 源码改了没重新打包，核对必须拦下。
  writeFileSync(join(site, 'assets', 'app.js'), '// 改过\n');
  assert.match(build('--check').stderr, /脚本源码改过/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`site bundle rules: PASS (${Object.keys(record.files).length} files)`);

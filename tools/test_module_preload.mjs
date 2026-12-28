// 首屏模块预加载完整性：node tools/test_module_preload.mjs
// 首屏静态依赖必须都在 index.html 的 modulepreload 里，否则漏掉的要等上一层下完、解析完才被发现，
// 慢线路上多等一整轮（2026-11-08 实测第二波晚了约 2 秒）。动态 import 不算首屏，不要求预加载。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'site');
const STATIC_IMPORT = /(?:^|[\s;])(?:import|export)\b\s*(?:[^'"();]*?\bfrom\s*)?['"]((?:\.{1,2}\/|\/assets\/)[^'"]+)['"]/gm;

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

export function staticGraph(entries, root = ROOT) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const rel = stack.pop();
    if (seen.has(rel)) continue;
    const file = join(root, rel);
    assert.ok(existsSync(file), `静态 import 指向不存在的文件：${rel}`);
    seen.add(rel);
    for (const match of stripComments(readFileSync(file, 'utf8')).matchAll(STATIC_IMPORT)) {
      const specifier = match[1].split(/[?#]/)[0];
      stack.push(posix.normalize(specifier.startsWith('/') ? specifier.slice(1) : posix.join(posix.dirname(rel), specifier)));
    }
  }
  return seen;
}

export function modulePreloads(html) {
  return [...html.matchAll(/<link rel="modulepreload"(?: fetchpriority="(?:low|high)")? href="([^"]+)">/g)].map(match => match[1]);
}

export function moduleEntries(html) {
  return [...html.matchAll(/<script type="module"(?: async)? src="([^"]+)"><\/script>/g)].map(match => match[1]);
}

const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const preloads = modulePreloads(html);
const entries = moduleEntries(html);
const bundle = JSON.parse(readFileSync(join(ROOT, 'assets/dist.json'), 'utf8'));

// 线上首页：合并后的首屏文件一次列全，浏览器不用等上一个解析完才发现下一个。
assert.deepEqual(entries, [bundle.core, bundle.main].map(name => 'assets/dist/' + name), 'index.html 的模块入口必须是合并脚本');
assert.deepEqual([...preloads].sort(), bundle.first.map(name => 'assets/dist/' + name).sort(), 'modulepreload 必须正好是首屏那几个文件');
const chunkImports = name => [...readFileSync(join(ROOT, 'assets/dist', name), 'utf8')
  .matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([\w-]+\.js)["']/g)].map(match => match[1]).filter(file => bundle.files[file]);
const firstScreen = new Set();
for (const stack = [bundle.core, bundle.main]; stack.length;) {
  const name = stack.pop();
  if (!firstScreen.has(name)) { firstScreen.add(name); stack.push(...chunkImports(name)); }
}
assert.deepEqual([...firstScreen].sort(), [...bundle.first].sort(), '首屏静态依赖和预加载清单不一致');

// 首屏要用的源码模块都打进去了，按需加载的面板没有混进首屏。
const graph = staticGraph(['assets/first-screen-prewarm.js', 'assets/app.js']);
const missing = [...graph].filter(rel => !bundle.modules.includes(rel.replace(/^assets\//, ''))).sort();
assert.deepEqual(missing, [], `这些首屏模块没有打进合并脚本：\n${missing.join('\n')}`);
// 未登记的新产物也不能混入首屏，覆盖管理后台与整棵 generated 目录。
for (const path of graph) assert.doesNotMatch(path, /(?:^|\/)generated\/|^assets\/admin2\//, path + ' 应当按需加载');
for (const lazy of ['assets/community/submit.js',
  'assets/app/feedback-progress.js', 'assets/app/favorites-backup-controller.js',
  'assets/app/account-ui.js', 'assets/app/account-ui-dialog.js', 'assets/app/edit.js']) {
  assert.ok(!graph.has(lazy), `${lazy} 应当按需加载`);
}

// 解析器自检：多行 import、re-export 与注释里的 import 字样
const sample = `import {\n  a,\n  b,\n} from './x.js';\nexport * from "../y.js";\n/* import z from './no.js' */\n// import w from './no2.js'\nconst lazy = () => import('./dyn.js');\nimport './side.js';`;
const found = [...stripComments(sample).matchAll(STATIC_IMPORT)].map(m => m[1]);
assert.deepEqual(found, ['./x.js', '../y.js', './side.js']);
assert.deepEqual([...('import{x}from"/assets/community/generated/x.js";export*from"./y.js"').matchAll(STATIC_IMPORT)].map(m => m[1]),
  ['/assets/community/generated/x.js', './y.js']);

// 主模块没到时，首个真实输入应能离开开场幕；正式接线后不能再拦截顶栏、覆盖换书提示。
for (const [readyEvent, failedEntry] of [
  ['atlas:controls-ready'], ['codex:loaded'],
  ['atlas:controls-ready', entries[1]], ['codex:loaded', 'assets/app.js'],
]) {
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find(match => match[1].includes('atlas:controls-ready'));
  assert.ok(code && code.index < html.indexOf(`src="assets/dist/${bundle.main}"`));
  const document = new EventTarget();
  document.baseURI = 'https://example.invalid/';
  let reloads = 0;
  const navType = readyEvent === 'atlas:controls-ready' ? 'navigate' : 'reload';
  const mismatch = () => Object.assign(new Event('error'), {
    filename: 'https://example.invalid/assets/app.js',
    message: "Uncaught SyntaxError: The requested module './app/data.js' does not provide an export named 'loadAboutData'",
  });
  document.defaultView = Object.assign(new EventTarget(), {
    location: { reload() { reloads++; } },
    performance: { getEntriesByType: () => [{ type: navType }] },
  });
  const classes = new Set(['intro-arm']);
  document.documentElement = { classList: {
    contains: key => classes.has(key), remove: key => classes.delete(key), add: key => classes.add(key),
  } };
  const nodes = new Map();
  document.getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, Object.assign(new EventTarget(), { hidden: true, textContent: '' }));
    return nodes.get(id);
  };
  const pending = document.getElementById('bookPending');
  const cancel = document.getElementById('bookPendingCancel');
  cancel.textContent = '取消';
  let timer;
  new Function('document', 'setTimeout', 'clearTimeout', code[1])(
    document, fn => (timer = fn), fn => { if (timer === fn) timer = null; });
  // 统计脚本也可能是非 async 模块。它加载失败时开场必须仍能正常结算并交接整书。
  const scriptError = src => {
    const event = new Event('error');
    const target = { matches: () => true, getAttribute: name => name === 'src' ? src : null };
    Object.defineProperty(event, 'target', { value: target });
    document.defaultView.dispatchEvent(event);
  };
  scriptError('https://metrics.invalid/beacon.js');
  scriptError('assets/other.js');
  document.defaultView.dispatchEvent(Object.assign(mismatch(), { filename: 'https://metrics.invalid/assets/beacon.js' }));
  assert.equal(reloads, 0, '第三方模块的导出错误不触发整页重载');
  assert.equal(classes.has('intro-arm'), true, '旁路模块失败不能提前拆掉开场');
  assert.equal(pending.hidden, true);
  if (failedEntry) {
    scriptError(failedEntry);
    assert.equal(classes.has('intro-arm'), false);
    assert.equal(pending.hidden, false);
    assert.match(document.getElementById('bookPendingText').textContent, /失败/);
    continue;
  }
  document.dispatchEvent(new Event('pointerdown'));
  assert.equal(classes.has('intro-arm'), false);
  assert.equal(pending.hidden, false);
  assert.equal(typeof cancel.onclick, 'function');
  const button = document.getElementById('codexBtn');
  assert.equal(button.dispatchEvent(new Event('click', { cancelable: true })), false);
  document.defaultView.dispatchEvent(new Event('error'));
  assert.equal(reloads, 0, '其它资源失败不能刷新');
  document.defaultView.dispatchEvent(mismatch());
  document.defaultView.dispatchEvent(mismatch());
  assert.equal(reloads, navType === 'navigate' ? 1 : 0, '仅首次导航检测到混版才自动重试一次');
  assert.match(document.getElementById('bookPendingText').textContent, /失败/);
  document.dispatchEvent(new Event(readyEvent));
  assert.equal(button.dispatchEvent(new Event('click', { cancelable: true })), true);
  assert.equal(pending.hidden, true);
  assert.equal(cancel.textContent, '取消');
  assert.equal(cancel.onclick, null);
  assert.equal(timer, null);
  // 后续正常换书仍需保留自己的提示条和取消按钮。
  pending.hidden = false;
  document.dispatchEvent(new Event('codex:loaded'));
  document.dispatchEvent(new Event('atlas:controls-ready'));
  assert.equal(pending.hidden, false);
}

console.log(`module preload completeness: PASS (${graph.size} modules, ${preloads.length} preloads)`);

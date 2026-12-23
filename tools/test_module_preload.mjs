// 首屏模块预加载完整性：node tools/test_module_preload.mjs
// 主入口的整张静态 import 图必须都在 index.html 的 modulepreload 里，否则漏掉的模块要等上一层下完、
// 解析完才被发现，慢线路上多等一整轮（2026-11-08 实测第二波晚了约 2 秒）。动态 import 不算首屏，不要求预加载。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'site');
const STATIC_IMPORT = /(?:^|[\s;])(?:import|export)\s+(?:[^'"();]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm;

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
      stack.push(posix.normalize(posix.join(posix.dirname(rel), match[1])));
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
assert.ok(entries.includes('assets/app.js'), 'index.html 必须以 assets/app.js 为模块入口');

const graph = staticGraph(entries);
const entrySet = new Set(entries);
const preloadSet = new Set(preloads);

assert.equal(preloads.length, preloadSet.size, 'modulepreload 不应重复');
const missing = [...graph].filter(rel => !entrySet.has(rel) && !preloadSet.has(rel)).sort();
assert.deepEqual(missing, [], `这些模块在首屏静态 import 图里，但 index.html 没有 modulepreload：\n${missing.join('\n')}`);
const stale = preloads.filter(rel => !graph.has(rel)).sort();
assert.deepEqual(stale, [], `这些 modulepreload 已不在首屏静态 import 图里，删掉或改成动态加载：\n${stale.join('\n')}`);

// 解析器自检：多行 import、re-export 与注释里的 import 字样
const sample = `import {\n  a,\n  b,\n} from './x.js';\nexport * from "../y.js";\n/* import z from './no.js' */\n// import w from './no2.js'\nconst lazy = () => import('./dyn.js');\nimport './side.js';`;
const found = [...stripComments(sample).matchAll(STATIC_IMPORT)].map(m => m[1]);
assert.deepEqual(found, ['./x.js', '../y.js', './side.js']);

// 主模块没到时，首个真实输入应能离开开场幕；正式接线后不能再拦截顶栏、覆盖换书提示。
for (const readyEvent of ['atlas:controls-ready', 'codex:loaded']) {
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find(match => match[1].includes('atlas:controls-ready'));
  assert.ok(code && code.index < html.indexOf('src="assets/app.js"'));
  const document = new EventTarget();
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

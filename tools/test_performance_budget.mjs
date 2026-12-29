// 公共工程自检。只读首页实际引用的文件，不需要私有词条、浏览器或服务端。
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = fileURLToPath(new URL('../site/', import.meta.url));
const read = name => {
  const file = resolve(site, name);
  if (isAbsolute(relative(site, file)) || relative(site, file).startsWith('..')) throw new Error('invalid site asset');
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
};
const html = read('index.html');
const bundle = JSON.parse(read('assets/dist.json'));
const scripts = new Set(bundle.first.map(name => 'assets/dist/' + name));
const styles = new Set();
for (const [tag] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:script|link)\b[^>]+>/gi)) {
  const name = tag.match(/\b(?:src|href)=["']([^"'?#]+)/i)?.[1]?.replace(/^\.?\//, '');
  if (!name || !name.startsWith('assets/')) continue;
  if (name.endsWith('.js')) scripts.add(name);
  if (name.endsWith('.css')) styles.add(name);
}
const cost = names => {
  let raw = 0, gzip = 0;
  for (const name of names) {
    const body = read(name);
    raw += Buffer.byteLength(body);
    gzip += gzipSync(body, { level: 9 }).length;
  }
  return { raw, gzip };
};
const js = cost(scripts);
const css = cost(styles);
const shell = cost(['index.html']);
// 所有入口共用这份预算。按整字节判定，显示时才舍入。调整前须复测弱网与低速 CPU。
const warnAt = { jsGzip: 305 * 1024 };
const limits = { firstChunks: 3, scripts: 4, styles: 15,
  jsBytes: 930 * 1024, jsGzip: 320 * 1024, cssGzip: 171 * 1024, shellGzip: 505 * 1024 };
const actual = { firstChunks: bundle.first.length, scripts: scripts.size, styles: styles.size,
  jsBytes: js.raw, jsGzip: js.gzip, cssGzip: css.gzip, shellGzip: js.gzip + css.gzip + shell.gzip };
function evaluate(values) {
  const errors = Object.keys(limits).filter(key => values[key] > limits[key])
    .map(key => key + ' ' + values[key] + ' > ' + limits[key] + ' (+' + (values[key] - limits[key]) + ')');
  const status = errors.length ? 'FAIL' : values.jsGzip >= warnAt.jsGzip ? 'WARN' : 'PASS';
  return { status, errors };
}
assert.ok(styles.size > 0 && scripts.has('assets/dist/' + bundle.main));
for (const [jsGzip, expected] of [[warnAt.jsGzip - 1, 'PASS'], [warnAt.jsGzip, 'WARN'],
  [warnAt.jsGzip + 1, 'WARN'], [limits.jsGzip, 'WARN'], [limits.jsGzip + 1, 'FAIL']]) {
  assert.equal(evaluate({ ...limits, jsGzip }).status, expected);
}
for (const key of Object.keys(limits)) {
  assert.equal(evaluate({ ...limits, [key]: limits[key] + 1 }).status, 'FAIL');
}

const { status, errors } = evaluate(actual);
const remaining = limits.jsGzip - js.gzip;
const message = [
  `${status} 首屏 JS gzip ${(js.gzip / 1024).toFixed(2)} KiB（${js.gzip} B）`,
  `${warnAt.jsGzip / 1024} KiB 提醒` + (js.gzip >= warnAt.jsGzip ? '已触发' : `还差 ${warnAt.jsGzip - js.gzip} B`),
  `${limits.jsGzip / 1024} KiB 硬上限` + (remaining >= 0 ? `剩余 ${remaining} B` : `超出 ${-remaining} B`),
  ...errors,
].join('，');
console.log('Local first-load budget', JSON.stringify({ siteVersion: bundle.version, actual, warnAt, limits, status, errors, message }));
if (errors.length) {
  console.error('First-load performance budget exceeded: ' + message);
  process.exitCode = 1;
} else {
  console.log(message);
  console.log('PASS initial page performance budget');
}

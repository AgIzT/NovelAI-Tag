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
// 以 2026-12-24 首轮实测为起点，保留约 5% 余量。修改上限前须复测弱网与低速 CPU。
const limits = { firstChunks: 3, scripts: 4, styles: 15,
  jsBytes: 930 * 1024, jsGzip: 305 * 1024, cssGzip: 171 * 1024, shellGzip: 505 * 1024 };
const actual = { firstChunks: bundle.first.length, scripts: scripts.size, styles: styles.size,
  jsBytes: js.raw, jsGzip: js.gzip, cssGzip: css.gzip, shellGzip: js.gzip + css.gzip + shell.gzip };
function exceeded(values) {
  return Object.keys(limits).filter(key => values[key] > limits[key])
    .map(key => key + ' ' + values[key] + ' > ' + limits[key] + ' (+' + (values[key] - limits[key]) + ')');
}
assert.ok(styles.size > 0 && scripts.has('assets/dist/' + bundle.main));
assert.deepEqual(exceeded(limits), []);
for (const key of Object.keys(limits)) assert.equal(exceeded({ ...limits, [key]: limits[key] + 1 }).length, 1);
console.log('Local first-load budget', JSON.stringify({ actual, limits }));
const errors = exceeded(actual);
if (errors.length) throw new Error('First-load performance budget exceeded: ' + errors.join(', '));
console.log('PASS initial page performance budget');

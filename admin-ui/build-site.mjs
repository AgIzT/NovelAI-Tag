// 主站脚本与首屏样式合并：site/assets/app.js 及其模块、首屏 CSS → site/assets/dist/<名字>-<内容指纹>.js/.css，并改写 site/index.html 引用。
// Pages 直接发布 site/，不跑构建，所以产物随源码一起提交。本地预览和编辑仍读原始模块与分拆样式（tools/site_shell.py）。
//   node admin-ui/build-site.mjs           源码变了才重新生成，必要时按锁文件装依赖
//   node admin-ui/build-site.mjs --force   源码没变也重建
//   node admin-ui/build-site.mjs --check   只核对，不写文件、不需要依赖
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { uiPacks } from './ui-packs.mjs';
import { sourceIndex } from '../tools/site-shell.mjs';

const tool = import.meta.dirname;
const siteArg = process.argv.indexOf('--site');
const site = resolve(siteArg > 0 ? process.argv[siteArg + 1] : join(tool, '../site'));
const assets = join(site, 'assets');
const dist = join(assets, 'dist');
const recordFile = join(assets, 'dist.json');
const indexFile = join(site, 'index.html');
const command = 'node admin-ui/build-site.mjs';
// 还开着旧页面的人点按需功能、或边缘节点 HTML 切换瞬间，仍会去取上一版指纹文件。
const KEEP_DAYS = 7;
const DAY = 86400000;

const CORE_STYLES = ['tokens.css', 'ui-kit.css', 'styles.css', 'artist-pick.css', 'account.css', 'icons.css'];
const COMMUNITY_STYLES = ['community-actions.css', 'community-hub.css', 'community-detail.css'];
const SOURCE_STYLE_LINKS = [
  '<link rel="stylesheet" href="assets/tokens.css">',
  '<link rel="stylesheet" href="assets/ui-kit.css">',
  '<link rel="stylesheet" href="assets/styles.css">',
  '<link rel="stylesheet" href="assets/community-actions.css">',
  '<link rel="stylesheet" href="assets/community-hub.css" data-community-online>',
  '<link rel="stylesheet" href="assets/community-detail.css" data-community-online>',
  '<link rel="stylesheet" href="assets/artist-pick.css">',
  '<link rel="stylesheet" href="assets/account.css">',
  '<link rel="stylesheet" href="assets/icons.css">',
];

const slash = path => path.replaceAll('\\', '/');
const text = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const readRecord = () => (existsSync(recordFile) ? JSON.parse(text(recordFile)) : null);
const toolHash = () => sha(JSON.stringify(['build-site.mjs', 'ui-packs.mjs', 'package-lock.json', '../tools/site-shell.mjs'].map(name => sha(text(join(tool, name))))));

/* 只认真正打进产物的模块。新模块要进来，必须先有一个已登记的模块去 import 它，所以这份清单不会漏。 */
function filesHash(paths) {
  return sha(JSON.stringify(paths.map(path => {
    const file = join(assets, path);
    return [path, existsSync(file) ? sha(text(file)) : ''];
  })));
}

/* 合并后的 CSS 落在 assets/dist/ 下，原来相对于 assets/ 的本地字体/图片 url(...) 统一补上一层 ../。 */
function relocateStyleUrls(css) {
  return css.replace(/url\((['"]?)(?!data:|https?:|\/|\.\.\/|#)([^)'"]+)\1\)/g, 'url($1../$2$1)');
}

function buildStyleGroup(prefix, names) {
  const body = names.map(name => relocateStyleUrls(text(join(assets, name)).trimEnd())).join('\n') + '\n';
  const fileName = `${prefix}-${sha(body).slice(0, 8)}.css`;
  return [fileName, body];
}

function bundleStyles(linked = []) {
  const [styleCore, coreBody] = buildStyleGroup('first-screen', CORE_STYLES);
  const [styleCommunity, communityBody] = buildStyleGroup('community-online', COMMUNITY_STYLES);
  const files = { [styleCore]: coreBody, [styleCommunity]: communityBody };
  const panelStyles = {};
  for (const name of linked.filter(path => path.endsWith('.css'))) {
    if (!/^[\w-]+\.css$/.test(name)) throw Error('按需样式应在 assets 目录内：' + name);
    const [versioned, body] = buildStyleGroup('lazy-' + name.slice(0, -4), [name]);
    files[versioned] = body;
    panelStyles[name] = versioned;
  }
  const packs = uiPacks(assets);
  return { styleCore, styleCommunity, panelStyles, files: { ...files, ...packs.files }, ui: packs.ui };
}

/* 版本号要跟着整个网页走，只改首页或样式也算一版。linked 是脚本里另外取用的样式和后台线程脚本。 */
function pageHash(linked) {
  const html = sourceIndex(text(indexFile));
  const styles = [...html.matchAll(/<link rel="stylesheet" href="assets\/([^"]+)"/g)].map(match => match[1]);
  return sha(html + filesHash([...new Set([...styles, ...linked])].sort()));
}

/* 已推送那一版的清单。旧文件只从这里留，本地反复试打包的产物没人用过，不必留。
   读不到 origin/main 时（没有 Git 的拷贝）按手头这份清单算。 */
function git(...args) {
  try { return execFileSync('git', args, { cwd: site, maxBuffer: 1 << 27, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
}
function publishedRecord(current) {
  if (!git('rev-parse', '--verify', 'origin/main')) return current;
  const raw = git('show', 'origin/main:./assets/dist.json');
  return raw && JSON.parse(raw.toString('utf8'));
}

/* 首页里的四处引用：版本号与预加载、数据预热脚本、首屏合并样式、主程序。先还原成源码写法再改，可以反复跑。 */
function rewriteIndex(html, record) {
  const url = name => `assets/dist/${name}`;
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  let out = sourceIndex(html).replace(/^[ \t]*<link rel="modulepreload"[^>]*href="assets\/[^"]+">[ \t]*\r?\n/gm, '');
  for (const [name, file] of Object.entries(record.ui)) {
    const from = 'assets/ui-locales/ko/' + name + '.json';
    if (!out.includes(from)) throw Error('缺少语言包引用 ' + name);
    out = out.replaceAll(from, url(file));
  }
  const swap = (pattern, value, what) => {
    let count = 0;
    out = out.replace(pattern, () => { count += 1; return value; });
    if (count !== 1) throw Error(`site/index.html 里${what}应当只有一处，找到 ${count} 处。`);
  };
  swap(/<script type="module" async src="assets\/first-screen-prewarm\.js"><\/script>/g, [
    `<meta name="site-version" content="${record.version}">`,
    ...Object.entries(record.panelStyles || {}).map(([name, file]) =>
      `<meta name="panel-css" content="assets/${name}" data-src="${url(file)}">`),
    ...record.first.map(name => `<link rel="modulepreload" href="${url(name)}">`),
    `<script type="module" async src="${url(record.core)}"></script>`,
  ].join(eol), '数据预热脚本');
  if (record.styleCore && record.styleCommunity) {
    const sourceStylesBlock = SOURCE_STYLE_LINKS.join(eol);
    const escaped = sourceStylesBlock.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    swap(new RegExp(escaped, 'g'), [
      `<link rel="stylesheet" href="${url(record.styleCore)}">`,
      `<link rel="stylesheet" href="${url(record.styleCommunity)}" data-community-online>`,
    ].join(eol), '首屏样式组');
  }
  swap(/<script type="module" src="assets\/app\.js"><\/script>/g,
    `<script type="module" src="${url(record.main)}"></script>`, '主程序入口');
  return out;
}

function problems(record) {
  if (!record) return Object.assign(['还没有生成过'], { rebuild: true });
  const found = [];
  if (record.tool !== toolHash()) found.push('打包脚本或依赖版本变了');
  if (record.source !== filesHash(record.modules)) found.push('脚本源码改过，产物没有重新生成');
  for (const [name, digest] of Object.entries(record.files)) {
    if (!name.endsWith('.js')) continue;
    const file = join(dist, name);
    if (!existsSync(file)) found.push(`缺少 ${name}`);
    else if (sha(text(file)) !== digest) found.push(`${name} 被改动过`);
  }
  // 到这里都没问题就不必调 rolldown 重编 JS；余下（含合并 CSS、换版本号、补旧文件或清多余项）只用原生 Node 即可完成。
  const rebuild = found.length > 0;
  for (const [name, digest] of Object.entries(record.files)) {
    if (!name.endsWith('.css') && !name.endsWith('.json')) continue;
    const file = join(dist, name);
    if (!existsSync(file)) found.push(`缺少 ${name}`);
    else if (sha(text(file)) !== digest) found.push(`${name} 被改动过`);
  }
  for (const name of Object.keys(record.retired)) if (!existsSync(join(dist, name))) found.push(`缺少旧文件 ${name}`);
  const known = new Set([...Object.keys(record.files), ...Object.keys(record.retired)]);
  if (existsSync(dist)) for (const name of readdirSync(dist)) if (!known.has(name)) found.push(`多出 ${name}`);
  try {
    const styles = bundleStyles(record.linked);
    if (JSON.stringify(styles.ui) !== JSON.stringify(record.ui) || Object.values(styles.ui).some(f => !record.files[f])) found.push('界面译文已更新');
    if (JSON.stringify(styles.panelStyles) !== JSON.stringify(record.panelStyles)) {
      found.push('按需样式版本映射已过期');
    }
    if (record.styleCore !== styles.styleCore || record.styleCommunity !== styles.styleCommunity) {
      found.push('首屏样式改过，合并样式与版本号没有更新');
    }
    const html = readFileSync(indexFile, 'utf8');
    if (rewriteIndex(html, record) !== html) found.push('首页引用的不是这一版');
  } catch (error) { found.push(error.message); }
  if (record.page !== pageHash(record.linked)) found.push('首页或样式改过，版本号没有更新');
  return Object.assign(found, { rebuild });
}

async function bundle() {
  const { rolldown } = await import('rolldown');
  const imports = new Map();
  const linked = new Set();
  const id = path => slash(path);
  const entry = name => id(join(assets, name));
  const closure = start => {
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const current = stack.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push(...(imports.get(current) || []));
    }
    return seen;
  };
  let core;
  let main;
  const build = await rolldown({
    input: { app: join(assets, 'app.js'), 'first-screen-prewarm': join(assets, 'first-screen-prewarm.js') },
    platform: 'browser',
    transform: { target: 'es2021' },
    // 几个模块既被首屏直接引用又被动态 import，合并后留在首屏那份，不算问题。
    onLog(level, log, next) { if (log.code !== 'INEFFECTIVE_DYNAMIC_IMPORT') next(level, log); },
    plugins: [{
      name: 'atlas-site',
      load: path => (path.endsWith('.js') && existsSync(path) ? { code: text(path) } : null),
      transform(code, path) {
        // 产物都在 assets/dist/，按模块原来的位置去找同目录的样式和后台线程脚本。
        if (!code.includes('import.meta.url')) return null;
        const from = slash(relative(dist, path));
        for (const [, target] of code.matchAll(/new URL\(['"](\.[^'"]+)['"], import\.meta\.url\)/g)) {
          linked.add(slash(relative(assets, resolve(path, '..', target))));
        }
        return { code: code.replaceAll('import.meta.url', `new URL(${JSON.stringify(from)}, import.meta.url).href`), map: null };
      },
      moduleParsed(module) { imports.set(id(module.id), module.importedIds.map(id)); },
      buildEnd() {
        core = closure(entry('first-screen-prewarm.js'));
        main = closure(entry('app.js'));
      },
    }],
  });
  /* core：预热脚本和它共用的数据源，先到先发数据请求；main：首屏要用的其余模块。
     数据源只能有一份，预热发出的请求才能被主程序认领。 */
  const { output } = await build.generate({
    format: 'es', minify: true, entryFileNames: '[name]-[hash].js', chunkFileNames: '[name]-[hash].js', hashCharacters: 'hex',
    codeSplitting: { groups: [
      { name: 'core', priority: 20, test: path => core.has(id(path)) },
      { name: 'main', priority: 10, test: path => main.has(id(path)) },
    ] },
  });
  await build.close();
  const chunks = output.filter(item => item.type === 'chunk');
  if (chunks.length !== output.length) throw Error('打包结果里出现了脚本以外的文件。');
  const holder = name => {
    const list = chunks.filter(chunk => chunk.moduleIds.some(path => id(path) === entry(name)));
    if (list.length !== 1) throw Error(`${name} 应当只打进一个文件，实际 ${list.length} 个。`);
    return list[0];
  };
  const coreChunk = holder('first-screen-prewarm.js');
  const mainChunk = holder('app.js');
  // 入口只剩一行转发时直接引用正文，少一次请求。
  const shells = new Set(chunks.filter(chunk => chunk.isEntry && chunk !== coreChunk && chunk !== mainChunk).map(chunk => chunk.fileName));
  for (const chunk of chunks) {
    if ([...chunk.imports, ...chunk.dynamicImports].some(name => shells.has(name))) throw Error(`${chunk.fileName} 引用了入口转发文件。`);
  }
  // rolldown 的公用函数固定单独成一个不到 1 KB 的文件，跟首屏一起预加载。
  const helpers = chunks.filter(chunk => chunk.moduleIds.length && chunk.moduleIds.every(path => path.includes('rolldown/runtime')));
  const first = [coreChunk, mainChunk, ...helpers].map(chunk => chunk.fileName);
  if (coreChunk.imports.some(name => name === mainChunk.fileName || !first.includes(name))) throw Error('数据预热不能依赖主程序：' + coreChunk.imports.join('、'));
  if (mainChunk.imports.some(name => !first.includes(name)) || helpers.length > 1) throw Error('首屏主程序还依赖别的文件：' + mainChunk.imports.join('、'));
  const seen = new Map();
  for (const chunk of chunks) for (const path of chunk.moduleIds) {
    if (seen.has(path)) throw Error(`${path} 被打进了两个文件。`);
    seen.set(path, chunk.fileName);
  }
  const files = Object.fromEntries(chunks.filter(chunk => !shells.has(chunk.fileName))
    .map(chunk => [chunk.fileName, chunk.code.trimEnd() + '\n']).sort(([a], [b]) => (a < b ? -1 : 1)));
  const modules = [...seen.keys()].filter(path => existsSync(path)).map(path => slash(relative(assets, path))).sort();
  if (modules.some(path => path.startsWith('..'))) throw Error('打进了 site/assets 以外的文件。');
  return { files, modules, linked: [...linked].sort(), first, core: coreChunk.fileName, main: mainChunk.fileName };
}

const dayOf = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(now);

function put(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { flag: 'wx' });
  renameSync(tmp, file);
}

/* 要继续留在线上的旧文件：上一版刚换下来的，加上换下来还没满 7 天的。 */
function retiredFiles(published, digests, today) {
  const kept = {};
  for (const [name, since] of [...Object.entries(published?.retired || {}), ...Object.keys(published?.files || {}).map(name => [name, today])]) {
    if (digests[name] || Date.parse(today) - Date.parse(since) > KEEP_DAYS * DAY) continue;
    kept[name] = since;
  }
  return Object.fromEntries(Object.entries(kept).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function write(previous, published, result) {
  const today = dayOf(new Date());
  const digests = Object.fromEntries(Object.entries(result.digests).sort(([a], [b]) => (a < b ? -1 : 1)));
  const page = pageHash(result.linked);
  const same = previous && previous.page === page && JSON.stringify(previous.files) === JSON.stringify(digests);
  const retired = retiredFiles(published, digests, today);
  const record = {
    // 日期加指纹：同一天发几次也分得开，跟用户对版本时念得出来。
    version: same ? previous.version : `${today.replaceAll('-', '.')}-${sha(JSON.stringify([Object.keys(digests), page])).slice(0, 4)}`,
    core: result.core, main: result.main,
    styleCore: result.styleCore, styleCommunity: result.styleCommunity, panelStyles: result.panelStyles, ui: result.ui,
    first: result.first, files: digests, retired,
    tool: toolHash(), source: filesHash(result.modules), page, modules: result.modules, linked: result.linked,
  };
  const html = readFileSync(indexFile, 'utf8');
  const nextHtml = rewriteIndex(html, record);
  // 先放好新文件，再换首页引用，最后清过期的，中途断掉首页也总能找到脚本与样式。
  mkdirSync(dist, { recursive: true });
  for (const [name, body] of Object.entries(result.files || {})) put(join(dist, name), body);
  for (const name of Object.keys(retired)) {
    if (existsSync(join(dist, name))) continue;
    const old = git('show', `origin/main:./assets/dist/${name}`);
    if (!old) throw Error(`找不到上一版的 ${name}，先拉取最新的 main 再试。`);
    put(join(dist, name), old);
  }
  if (nextHtml !== html) put(indexFile, nextHtml);
  put(recordFile, JSON.stringify(record, null, 1) + '\n');
  for (const name of readdirSync(dist)) if (!digests[name] && !retired[name]) unlinkSync(join(dist, name));
  const jsSize = record.first.reduce((sum, name) => sum + readFileSync(join(dist, name)).length, 0);
  const cssSize = [record.styleCore, record.styleCommunity].filter(Boolean)
    .reduce((sum, name) => sum + readFileSync(join(dist, name)).length, 0);
  console.log(`已更新主站产物，网页版本 ${record.version}：首屏脚本 ${record.first.length} 个共 ${Math.round(jsSize / 1024)} KB，`
    + `首屏样式 2 个共 ${Math.round(cssSize / 1024)} KB，保留旧文件 ${Object.keys(retired).length} 个。`);
}

/* 打包器版本与锁文件一致就不重装，日常发布不用联网。 */
function installed() {
  const file = join(tool, 'node_modules/rolldown/package.json');
  const locked = JSON.parse(text(join(tool, 'package-lock.json'))).packages['node_modules/rolldown'].version;
  return existsSync(file) && JSON.parse(text(file)).version === locked;
}

async function run() {
  const record = readRecord();
  const found = problems(record);
  if (process.argv.includes('--check')) {
    if (found.length) throw Error(`${found.slice(0, 6).join('；')}。请运行 ${command}。`);
    console.log(`site bundle: PASS (${record.version})`);
    return;
  }
  const force = process.argv.includes('--force');
  const published = publishedRecord(record);
  const lost = record && Object.keys(published?.files || {}).some(name => !record.files[name] && !record.retired[name]);
  if (!found.length && !lost && !force) {
    console.log(`主站产物已是最新，网页版本 ${record.version}。`);
    return;
  }
  if (!found.rebuild && !force) {
    const styles = bundleStyles(record.linked);
    const styleDigests = Object.fromEntries(Object.entries(styles.files).map(([name, body]) => [name, sha(body)]));
    const jsDigests = Object.fromEntries(Object.entries(record.files).filter(([name]) => name.endsWith('.js')));
    write(record, published, {
      ...record,
      styleCore: styles.styleCore,
      styleCommunity: styles.styleCommunity,
      panelStyles: styles.panelStyles,
      ui: styles.ui,
      files: styles.files,
      digests: { ...jsDigests, ...styleDigests },
    });
    return;
  }
  if (!force && !installed()) {
    execSync('npm ci --include=dev --ignore-scripts --no-fund --no-audit --prefer-offline', { cwd: tool, stdio: 'inherit' });
  }
  const result = await bundle();
  const styles = bundleStyles(result.linked);
  result.panelStyles = styles.panelStyles;
  result.ui = styles.ui;
  const allFiles = { ...result.files, ...styles.files };
  result.styleCore = styles.styleCore;
  result.styleCommunity = styles.styleCommunity;
  result.files = allFiles;
  result.digests = Object.fromEntries(Object.entries(allFiles).map(([name, body]) => [name, sha(body)]));
  write(record, published, result);
}

run().catch(error => {
  console.error('主站脚本合并失败：' + error.message);
  process.exitCode = 1;
});

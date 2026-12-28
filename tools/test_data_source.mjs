import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const original = {
  fetch: globalThis.fetch,
  location: globalThis.location,
  document: globalThis.document,
  warn: console.warn,
};

let caseNumber = 0;
const release = 'r-0123456789abcdefabcd';
const indexHtml = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

function extractInlineBootScript() {
  const marker = '/* 数据链提前起跑：';
  const markerIndex = indexHtml.indexOf(marker);
  assert.notEqual(markerIndex, -1, 'index.html should contain the data boot marker');
  const openTag = indexHtml.lastIndexOf('<script>', markerIndex);
  const closeTag = indexHtml.indexOf('</script>', markerIndex);
  assert.notEqual(openTag, -1, 'data boot should be inside a script tag');
  assert.notEqual(closeTag, -1, 'data boot script tag should be closed');
  return indexHtml.slice(openTag + '<script>'.length, closeTag);
}

const inlineBootScript = extractInlineBootScript();

function extractInlineConfigText() {
  const match = /<script type="application\/json" id="data-source-config">([\s\S]*?)<\/script>/.exec(indexHtml);
  assert.ok(match, 'index.html should inline the data source config before the boot script');
  assert.ok(indexHtml.indexOf(match[0]) < indexHtml.indexOf('/* 数据链提前起跑：'), 'inline config must be parsed before the boot script runs');
  return match[1];
}

const inlineConfigText = extractInlineConfigText();

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function config(remoteHosts = ['novelai.quicktagcloud.com']) {
  return jsonResponse({
    schemaVersion: 1,
    baseUrl: 'https://assets.quicktagcloud.com/data',
    pointer: 'current.json',
    remoteHosts,
  });
}

async function runInlineBootCase({ hostname, protocol = 'https:', responses, basePath = '/', inlineConfig = null }) {
  const href = protocol === 'file:'
    ? 'file:///index.html'
    : `${protocol}//${hostname}${basePath}`;
  const calls = [];
  const fetch = async (url, options = {}) => {
    const key = new URL(String(url), href).href;
    calls.push({ url: key, cache: options.cache, signal: options.signal });
    const response = responses[key];
    if (typeof response === 'function') return response(options);
    if (response instanceof Error) throw response;
    if (!response) throw new Error(`unexpected inline boot fetch ${key}`);
    return response;
  };
  const window = {};
  const document = {
    getElementById: id => (id === 'data-source-config' && inlineConfig !== null ? { textContent: inlineConfig } : null),
  };
  runInNewContext(inlineBootScript, {
    document,
    fetch,
    location: { href, hostname, protocol },
    window,
  }, { filename: 'site/index.html#data-boot' });
  const boot = window.__atlasBoot || null;
  if (boot) await Promise.allSettled([boot.config, boot.pointer]);
  return { boot, calls };
}

async function loadCase({ hostname, protocol = 'https:', responses, localEdition = false, basePath = '/', boot = null }) {
  caseNumber += 1;
  /* index.html 的内联脚本会把 data-source.json / current.json 提前发出去挂在这里；
     这里模拟"已经在飞的请求"，验证模块认领它、且认领失败能退回自己发。 */
  if (boot) globalThis.__atlasBoot = boot;
  else delete globalThis.__atlasBoot;
  const href = `${protocol}//${hostname}${basePath}`;
  globalThis.location = { href, hostname, protocol };
  globalThis.document = {
    baseURI: href,
    body: { classList: { contains: name => localEdition && name === 'local-edition' } },
  };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const key = String(url);
    calls.push({ url: key, cache: options.cache, signal: options.signal });
    const response = responses[key];
    if (typeof response === 'function') return response(options);
    if (response instanceof Error) throw response;
    if (!response) throw new Error(`unexpected fetch ${key}`);
    return response;
  };
  const mod = await import(`../site/assets/data-source.js?case=${caseNumber}`);
  return { mod, calls };
}

try {
  console.warn = () => {};

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://assets.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'remote' }]),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'r2');
    assert.equal(result.data[0].id, 'remote');
    assert.equal(calls[1].cache, 'no-store');
  }

  {
    const host = 'preview.novelai-tag.pages.dev';
    const { boot, calls: bootCalls } = await runInlineBootCase({
      hostname: host,
      responses: {
        [`https://${host}/data-source.json`]: config(),
      },
    });
    assert.ok(boot, 'Pages Preview should still prefetch the same-origin config');
    assert.equal(await boot.pointer, null, 'Pages Preview should not start the public R2 pointer request');
    assert.deepEqual(bootCalls.map(call => call.url), [`https://${host}/data-source.json`]);

    const responses = {
      [`https://${host}/data/current.json`]: jsonResponse({ release }),
      [`https://${host}/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'preview-proxy' }]),
    };
    const { mod, calls } = await loadCase({ hostname: host, responses, boot });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'proxy');
    assert.equal(result.data[0].id, 'preview-proxy');
    assert.equal(result.release, release);
    assert.equal([...bootCalls, ...calls].some(call => call.url.startsWith('https://assets.quicktagcloud.com/')), false);
    assert.equal(calls.some(call => call.url.endsWith('/data-source.json')), false, 'module should claim prefetched config');
  }

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': new Error('public R2 failed'),
      'https://novelai.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'proxy-init' }]),
    };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'proxy-fallback');
    assert.equal(result.data[0].id, 'proxy-init');
    assert.equal(mod.getDataSource().mode, 'proxy');
  }

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://assets.quicktagcloud.com/data/releases/${release}/demo.json`]: new Error('cors failed'),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/demo.json`]: jsonResponse({ id: 'proxy-fallback' }),
    };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.source, 'proxy-fallback');
    assert.equal(result.data.id, 'proxy-fallback');
    assert.equal(result.release, release);
  }

  /* 提前起跑：认领内联脚本发出的两跳，不应再重复请求 data-source.json 与 current.json */
  {
    const { boot, calls: bootCalls } = await runInlineBootCase({
      hostname: 'novelai.quicktagcloud.com',
      responses: {
        'https://novelai.quicktagcloud.com/data-source.json': config(),
        'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      },
    });
    assert.ok(boot, 'production should create the boot handoff');
    assert.deepEqual(bootCalls.map(call => call.url), [
      'https://novelai.quicktagcloud.com/data-source.json',
      'https://assets.quicktagcloud.com/data/current.json',
    ]);
    assert.equal(bootCalls.every(call => call.cache === 'no-store'), true);
    const responses = {
      [`https://assets.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'booted' }]),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses, boot });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'r2');
    assert.equal(result.data[0].id, 'booted');
    assert.equal(result.release, release);
    // 只剩取数据那一发；两跳都被认领掉了
    assert.equal(calls.length, 1);
    assert.equal(calls.some(call => call.url.endsWith('/data-source.json')), false);
    assert.equal(calls.some(call => call.url.endsWith('/current.json')), false);
    // 认领是一次性的，用过即作废，避免失败后被反复复用
    assert.equal(globalThis.__atlasBoot.config, null);
    assert.equal(globalThis.__atlasBoot.pointer, null);
  }

  /* 内联配置：与 data-source.json 逐字段相同，且解析到就直接发指针，省掉取配置那一跳 */
  {
    const fileConfig = JSON.parse(readFileSync(new URL('../site/data-source.json', import.meta.url), 'utf8'));
    assert.deepEqual(JSON.parse(inlineConfigText), fileConfig, 'index.html 内联的数据源配置必须与 site/data-source.json 一致');

    const pointerUrl = `${String(fileConfig.baseUrl).replace(/\/+$/, '')}/${fileConfig.v2Pointer || fileConfig.pointer}`;
    const { boot, calls } = await runInlineBootCase({
      hostname: 'novelai.quicktagcloud.com',
      inlineConfig: inlineConfigText,
      responses: { [pointerUrl]: jsonResponse({ release }) },
    });
    assert.deepEqual(calls.map(call => call.url), [pointerUrl], 'inline config should skip the data-source.json request');
    assert.equal(calls[0].cache, 'no-store');
    // vm 沙箱里建的对象原型不同，按 JSON 值比较
    assert.deepEqual(JSON.parse(JSON.stringify(await boot.config)), fileConfig);
    assert.equal(boot.pointerPath, fileConfig.v2Pointer || fileConfig.pointer);
  }
  {
    const { boot, calls } = await runInlineBootCase({
      hostname: 'preview.novelai-tag.pages.dev',
      inlineConfig: inlineConfigText,
      responses: {},
    });
    assert.equal(calls.length, 0, 'Pages Preview with inline config should not send any boot request');
    assert.equal(await boot.pointer, null);
  }
  {
    const { boot, calls } = await runInlineBootCase({
      hostname: 'novelai.quicktagcloud.com',
      inlineConfig: '{not json',
      responses: {
        'https://novelai.quicktagcloud.com/data-source.json': config(),
        'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      },
    });
    assert.deepEqual(calls.map(call => call.url), [
      'https://novelai.quicktagcloud.com/data-source.json',
      'https://assets.quicktagcloud.com/data/current.json',
    ], 'broken inline config should fall back to fetching data-source.json');
    assert.equal((await boot.pointer).release, release);
  }

  /* localhost 与 file: 保持零 boot 请求，避免本地/离线版意外触网 */
  for (const runtime of [
    { hostname: 'localhost', protocol: 'http:' },
    { hostname: '', protocol: 'file:' },
  ]) {
    const { boot, calls } = await runInlineBootCase({ ...runtime, responses: {} });
    assert.equal(boot, null);
    assert.equal(calls.length, 0);
  }

  /* 提前起跑失败（离线/超时/被拦）时必须退回正常流程，不能把整站带崩 */
  {
    const boot = {
      config: Promise.reject(new Error('boot config failed')),
      pointer: Promise.reject(new Error('boot pointer failed')),
    };
    boot.config.catch(() => {});
    boot.pointer.catch(() => {});
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://assets.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'boot-recovered' }]),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses, boot });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'r2');
    assert.equal(result.data[0].id, 'boot-recovered');
    assert.equal(calls.some(call => call.url.endsWith('/data-source.json')), true);
    assert.equal(calls.some(call => call.url.endsWith('/current.json')), true);
  }

  {
    const responses = {
      'http://localhost/data/demo.json': jsonResponse({ id: 'local' }),
    };
    const { mod, calls } = await loadCase({ hostname: 'localhost', protocol: 'http:', responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.source, 'local');
    assert.equal(result.data.id, 'local');
    assert.equal(calls.length, 1);
  }

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data/demo.json': jsonResponse({ id: 'local-edition' }),
    };
    const { mod, calls } = await loadCase({
      hostname: 'novelai.quicktagcloud.com',
      responses,
      localEdition: true,
    });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.source, 'local');
    assert.equal(result.data.id, 'local-edition');
    assert.equal(calls.length, 1);
  }

  {
    const host = 'agizt.github.io';
    const basePath = '/NovelAI-Tag/';
    const responses = {
      [`https://${host}${basePath}data-source.json`]: config(),
      [`https://${host}${basePath}data/current.json`]: new Error('no Pages Function'),
      [`https://${host}${basePath}data/codexes.json`]: jsonResponse([{ id: 'local-subpath' }]),
    };
    const { mod } = await loadCase({ hostname: host, basePath, responses });
    const result = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(result.source, 'local');
    assert.equal(result.data[0].id, 'local-subpath');
  }

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://assets.quicktagcloud.com/data/releases/${release}/codexes.json`]: new Error('index failed'),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'proxy-index' }]),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/demo.json`]: jsonResponse({ id: 'proxy-book' }),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const index = await mod.fetchDataJsonResult('codexes.json');
    assert.equal(index.source, 'proxy-fallback');
    assert.equal(mod.getDataSource().mode, 'proxy');
    const book = await mod.fetchDataJsonResult('demo.json');
    assert.equal(book.source, 'proxy-fallback');
    assert.equal(book.data.id, 'proxy-book');
    assert.equal(calls.some(call => call.url.startsWith('https://assets.quicktagcloud.com/') && call.url.endsWith('demo.json')), false);
  }

  {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': config(),
      'https://assets.quicktagcloud.com/data/current.json': jsonResponse({ release }),
      [`https://assets.quicktagcloud.com/data/releases/${release}/codexes.json`]: async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        return jsonResponse([{ id: 'r2-index-must-not-escape' }]);
      },
      [`https://assets.quicktagcloud.com/data/releases/${release}/media.json`]: new Error('media failed first'),
      [`https://assets.quicktagcloud.com/data/releases/${release}/about.json`]: jsonResponse({ intro: 'r2-about' }),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/codexes.json`]: jsonResponse([{ id: 'proxy-index' }]),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/media.json`]: jsonResponse({ baseUrl: 'proxy-media' }),
      [`https://novelai.quicktagcloud.com/data/releases/${release}/about.json`]: jsonResponse({ intro: 'proxy-about' }),
    };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const [index, media, about] = await mod.fetchDataJsonBatch([
      { path: 'codexes.json', cache: 'no-store' },
      { path: 'media.json', cache: 'no-store' },
      { path: 'about.json', cache: 'no-store' },
    ]);
    assert.equal(mod.getDataSource().mode, 'proxy');
    assert.deepEqual([index.source, media.source, about.source], [
      'proxy-fallback', 'proxy-fallback', 'proxy-fallback',
    ]);
    assert.equal(index.data[0].id, 'proxy-index');
    assert.equal(media.data.baseUrl, 'proxy-media');
    assert.equal(about.data.intro, 'proxy-about');
  }

  /* Explicit v2 uses content objects and one shared, identity-bound manifest. */
  const v2Fixture = data => {
    const files = {};
    const objects = {};
    for (const [path, value] of Object.entries(data)) {
      const body = Buffer.from(JSON.stringify(value));
      const sha256 = createHash('sha256').update(body).digest('hex');
      files[path] = { sha256, size: body.length };
      objects[path] = { key: `objects/sha256/${sha256.slice(0, 2)}/${sha256}.json`, body };
    }
    const contentHash = createHash('sha256').update('r2-cas-v2\n' + Object.keys(files).sort().map(path => `${path}\0${files[path].sha256}\0${files[path].size}\n`).join('')).digest('hex');
    const release = `r2-${contentHash}`;
    const manifestPath = `v2/releases/${release}/manifest.json`;
    const manifest = { contentHash, files: Object.fromEntries(Object.keys(files).sort().map(path => [path, files[path]])), release, schemaVersion: 2 };
    const manifestBody = JSON.stringify(manifest) + '\n';
    const pointer = { schemaVersion: 2, release, contentHash, manifest: `data/${manifestPath}`, publishedAt: '2026-10-20T00:00:00Z', operationId: 'a'.repeat(32) };
    return { release, pointer, manifestPath, manifestBody, objects };
  };
  const v2Config = (hosts = ['novelai.quicktagcloud.com']) => jsonResponse({ schemaVersion: 1, baseUrl: 'https://assets.quicktagcloud.com/data', pointer: 'current.json', v2Pointer: 'v2/current.json', remoteHosts: hosts });
  const direct = 'https://assets.quicktagcloud.com/data/';
  const proxy = 'https://novelai.quicktagcloud.com/data/';
  {
    const lab = v2Fixture({ 'codexes.json': [{ id: 'v2' }], 'media.json': { baseUrl: 'v2-media' }, 'about.json': { intro: 'v2-about' } });
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: () => new Response(lab.manifestBody),
      ...Object.fromEntries(Object.values(lab.objects).map(item => [direct + item.key, () => new Response(item.body)])),
    };
    // A v1 prefetch from an older HTML shell cannot be claimed as the v2 pointer.
    const boot = { pointer: Promise.resolve({ release }), pointerPath: 'current.json' };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses, boot });
    const results = await mod.fetchDataJsonBatch(['codexes.json', 'media.json', 'about.json']);
    assert.equal(results[0].data[0].id, 'v2');
    assert.equal(results.every(item => item.source === 'r2' && item.release === lab.release), true);
    assert.equal(results[0].url, direct + lab.objects['codexes.json'].key);
    const info = await mod.releaseFileInfo('codexes.json');
    assert.equal(info.size, lab.objects['codexes.json'].body.length);
    info.size = 0;
    assert.ok((await mod.releaseFileInfo('codexes.json')).size > 0, '不能通过分片查询改写同版清单');
    assert.equal(await mod.hasReleaseFile('not-here.json'), false);
    assert.equal(calls.filter(item => item.url === direct + lab.manifestPath).length, 1);
    assert.equal(calls.some(item => item.url === direct + 'current.json'), false);
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'same-release-proxy' } });
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: new Error('public manifest unavailable'),
      [proxy + lab.manifestPath]: () => new Response(lab.manifestBody),
      [proxy + `v2/releases/${lab.release}/demo.json`]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.data.id, 'same-release-proxy');
    assert.equal(result.release, lab.release);
    assert.equal(result.source, 'proxy-fallback');
    assert.equal(calls.some(item => item.url === proxy + 'current.json' || item.url === proxy + 'v2/current.json'), false);
  }
  {
    const lab = v2Fixture({ 'codexes.json': [{ id: 'safe' }], 'media.json': { baseUrl: 'safe' }, 'about.json': { intro: 'safe' } });
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: () => new Response(lab.manifestBody),
      [proxy + lab.manifestPath]: () => new Response(lab.manifestBody),
      ...Object.fromEntries(Object.entries(lab.objects).flatMap(([path, item]) => [
        [direct + item.key, () => new Response(path === 'media.json' ? Buffer.alloc(item.body.length, 32) : item.body)],
        [proxy + `v2/releases/${lab.release}/${path}`, () => new Response(item.body)],
      ])),
    };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const results = await mod.fetchDataJsonBatch(['codexes.json', 'media.json', { path: 'about.json', fallbackValue: {} }]);
    assert.equal(results.every(item => item.source === 'proxy-fallback' && item.release === lab.release), true);
    assert.equal(mod.getDataSource().mode, 'proxy');
    assert.equal(results[1].data.baseUrl, 'safe');
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'retry-manifest' } });
    let manifests = 0;
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: () => { manifests += 1; if (manifests === 1) throw new Error('transient'); return new Response(lab.manifestBody); },
      [proxy + lab.manifestPath]: new Error('proxy transient'),
      [direct + lab.objects['demo.json'].key]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    await assert.rejects(mod.fetchDataJsonResult('demo.json'));
    const retried = await mod.fetchDataJsonResult('demo.json');
    assert.equal(retried.data.id, 'retry-manifest');
    assert.equal(manifests, 2, 'manifest failures must not poison the shared cache');
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(mod.fetchDataJsonResult('demo.json', { signal: aborted.signal }), { name: 'AbortError' });
  }
  {
    const host = 'preview.novelai-tag.pages.dev';
    const lab = v2Fixture({ 'demo.json': { id: 'preview-v2' } });
    const root = `https://${host}/data/`;
    const responses = {
      [`https://${host}/data-source.json`]: v2Config(),
      [root + 'v2/current.json']: jsonResponse(lab.pointer),
      [root + lab.manifestPath]: () => new Response(lab.manifestBody),
      [root + lab.objects['demo.json'].key]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod, calls } = await loadCase({ hostname: host, responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.data.id, 'preview-v2');
    assert.equal(result.source, 'proxy');
    assert.equal(calls.some(item => item.url.startsWith(direct)), false);
  }
  /* 同源代理：发布新数据后，没变的书地址不变，浏览器缓存还能用；变了的书才换地址 */
  {
    const root = 'https://naitag.com/data/';
    const before = v2Fixture({ 'same.json': { id: 'same' }, 'book.json': { id: 'old' } });
    const after = v2Fixture({ 'same.json': { id: 'same' }, 'book.json': { id: 'new' }, 'heads/book.json': { id: 'head' } });
    assert.notEqual(before.release, after.release);
    const read = async lab => {
      const { mod, calls } = await loadCase({ hostname: 'naitag.com', responses: {
        'https://naitag.com/data-source.json': v2Config(),
        [root + 'v2/current.json']: jsonResponse(lab.pointer),
        [root + lab.manifestPath]: () => new Response(lab.manifestBody),
        ...Object.fromEntries(Object.values(lab.objects).map(item => [root + item.key, () => new Response(item.body)])),
      } });
      const results = await mod.fetchDataJsonBatch(['same.json', 'book.json']);
      assert.equal(results.every(item => item.source === 'proxy' && item.release === lab.release), true);
      assert.equal(calls.filter(item => item.url.includes('/objects/')).every(item => item.cache === 'default'), true);
      return results;
    };
    const [sameBefore, bookBefore] = await read(before);
    const [sameAfter, bookAfter] = await read(after);
    assert.equal(sameAfter.url, sameBefore.url);
    assert.notEqual(bookAfter.url, bookBefore.url);
    assert.equal(bookAfter.data.id, 'new');
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'v2-boot' } });
    const { boot, calls: bootCalls } = await runInlineBootCase({ hostname: 'novelai.quicktagcloud.com', responses: {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
    } });
    assert.equal(boot.pointerPath, 'v2/current.json');
    assert.equal(boot.baseUrl, direct.slice(0, -1));
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', boot, responses: {
      [direct + lab.manifestPath]: () => new Response(lab.manifestBody),
      [direct + lab.objects['demo.json'].key]: () => new Response(lab.objects['demo.json'].body),
    } });
    assert.equal((await mod.fetchDataJsonResult('demo.json')).data.id, 'v2-boot');
    assert.equal(bootCalls.length, 2);
    assert.equal(calls.length, 2, 'v2 adopts both boot requests without sending them again');
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'shared-after-cancel' } });
    let finishManifest;
    let manifestStarted;
    const started = new Promise(resolve => { manifestStarted = resolve; });
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: () => { manifestStarted(); return new Promise(resolve => { finishManifest = resolve; }); },
      [direct + lab.objects['demo.json'].key]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const controller = new AbortController();
    const canceled = mod.fetchDataJsonResult('demo.json', { signal: controller.signal });
    const survivor = mod.fetchDataJsonResult('demo.json');
    await started;
    controller.abort();
    let timer;
    await assert.rejects(Promise.race([canceled, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('canceled consumer hung on shared manifest')), 200); })]), { name: 'AbortError' });
    clearTimeout(timer);
    finishManifest(new Response(lab.manifestBody));
    assert.equal((await survivor).data.id, 'shared-after-cancel');
    assert.equal(calls.filter(item => item.url === direct + lab.manifestPath).length, 1);
    assert.equal(calls.filter(item => item.url === direct + lab.objects['demo.json'].key).length, 1);
    assert.equal(calls.some(item => item.url.startsWith(proxy)), false);
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'pointer-proxy' } });
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: new Error('public pointer unreachable'),
      [proxy + 'v2/current.json']: jsonResponse(lab.pointer),
      [proxy + lab.manifestPath]: () => new Response(lab.manifestBody),
      [proxy + `v2/releases/${lab.release}/demo.json`]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.data.id, 'pointer-proxy');
    assert.equal(result.source, 'proxy-fallback');
    assert.equal(calls.some(item => item.url.endsWith('/data/current.json')), false);
    const [optional] = await mod.fetchDataJsonBatch([{ path: 'absent.json', fallbackValue: { optional: true } }]);
    assert.deepEqual(optional.data, { optional: true });
    assert.equal(optional.release, lab.release);
  }
  {
    const lab = v2Fixture({ 'demo.json': { id: 'fresh-after-all-cancel' } });
    let manifestStarted;
    const started = new Promise(resolve => { manifestStarted = resolve; });
    let count = 0;
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses: {
      'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
      [direct + 'v2/current.json']: jsonResponse(lab.pointer),
      [direct + lab.manifestPath]: options => {
        count++;
        if (count > 1) return new Response(lab.manifestBody);
        manifestStarted();
        return new Promise((resolve, reject) => options.signal?.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
      },
      [direct + lab.objects['demo.json'].key]: () => new Response(lab.objects['demo.json'].body),
    } });
    const controller = new AbortController();
    const canceled = mod.fetchDataJsonResult('demo.json', { signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(canceled, { name: 'AbortError' });
    assert.equal(calls.find(item => item.url === direct + lab.manifestPath).signal?.aborted, true, 'all consumers gone aborts the underlying manifest request');
    assert.equal((await mod.fetchDataJsonResult('demo.json')).data.id, 'fresh-after-all-cancel');
    assert.equal(count, 2, 'next request starts a fresh manifest rather than inheriting a canceled promise');
  }
  for (const explicit of [false, true]) {
    const lab = v2Fixture({ 'demo.json': { id: 'custom-prefix' } });
    const base = explicit ? 'https://assets.quicktagcloud.com/mounted' : 'https://assets.quicktagcloud.com/archive/data';
    const pointer = { ...lab.pointer, manifest: `archive/data/${lab.manifestPath}` };
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': jsonResponse({ schemaVersion: 1, baseUrl: base,
        v2Pointer: 'v2/current.json', remoteHosts: ['novelai.quicktagcloud.com'], ...(explicit ? { dataPrefix: 'archive/data' } : {}) }),
      [base + '/v2/current.json']: jsonResponse(pointer),
      [base + '/' + lab.manifestPath]: new Error('direct transient'),
      [proxy + lab.manifestPath]: () => new Response(lab.manifestBody),
      [proxy + `v2/releases/${lab.release}/demo.json`]: () => new Response(lab.objects['demo.json'].body),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const result = await mod.fetchDataJsonResult('demo.json');
    assert.equal(result.data.id, 'custom-prefix');
    assert.equal(result.release, lab.release);
    assert.equal(result.source, 'proxy-fallback');
    assert.equal(calls.some(item => item.url.endsWith('/data/current.json')), false);
  }
  for (const broken of ['config', 'pointer']) {
    const responses = {
      'https://novelai.quicktagcloud.com/data-source.json': broken === 'config'
        ? jsonResponse({ schemaVersion: 1, baseUrl: 'http://invalid.test/data', v2Pointer: 'v2/current.json' })
        : v2Config(),
      [direct + 'v2/current.json']: new Error('v2 unavailable'),
      [proxy + 'v2/current.json']: () => { throw new Error('v2 proxy unavailable'); },
      [proxy + 'current.json']: () => jsonResponse({ release }),
      [proxy + `releases/${release}/demo.json`]: () => jsonResponse({ id: 'wrong-v1' }),
      [proxy + 'demo.json']: () => jsonResponse({ id: 'wrong-v1-logical' }),
    };
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    await assert.rejects(mod.fetchDataJsonResult('demo.json'), /v2 proxy unavailable/);
    assert.equal(calls.some(item => item.url === proxy + 'current.json' || item.url === proxy + 'demo.json'), false);
  }

  /* 首屏数据预热：提前发出的对象请求由应用认领一次，不重复下载；认领后照常校验 */
  const v2Responses = lab => ({
    'https://novelai.quicktagcloud.com/data-source.json': v2Config(),
    [direct + 'v2/current.json']: jsonResponse(lab.pointer),
    [direct + lab.manifestPath]: () => new Response(lab.manifestBody),
    ...Object.fromEntries(Object.values(lab.objects).map(item => [direct + item.key, () => new Response(item.body)])),
  });
  // 大书仍用真实 worker 入口与 release 校验。只替换线程之间的消息传递，覆盖跨批次、取消和降级。
  {
    const originalWorker = globalThis.Worker;
    const originalSelf = globalThis.self;
    const book = { id: 'large', other: ['元数据'], entries: Array.from({ length: 600 }, (_, i) => ({
      id: String(i), title: '书'.repeat(1800), path: [String(i % 3)],
    })) };
    const lab = v2Fixture({ 'large.json': book });
    const key = direct + lab.objects['large.json'].key;
    let mode = 'normal', stopped = 0, sends = 0, cancel;
    try {
      globalThis.self = {};
      await import('../site/assets/book-json-worker.js');
      globalThis.Worker = class {
        constructor() { if (mode === 'blocked') throw new Error('blocked'); }
        postMessage(message) {
          if (message === 'next') {
            if (mode === 'normal') queueMicrotask(() => self.onmessage({ data: message }));
            return;
          }
          sends++;
          if (mode === 'abort') return cancel.abort();
          if (mode === 'partial') {
            this.onmessage({ data: [{ id: 'incomplete' }] });
            this.onmessage({ data: { book: {}, total: 10 } });
            return;
          }
          self.postMessage = data => this.onmessage({ data: structuredClone(data) });
          void self.onmessage({ data: structuredClone(message) });
        }
        terminate() { stopped++; }
      };
      for (mode of ['normal', 'blocked', 'partial', 'abort', 'invalid']) {
        const responses = v2Responses(lab);
        if (mode === 'invalid') {
          const wrong = Buffer.from(lab.objects['large.json'].body);
          wrong[wrong.indexOf('large')] = 120;
          responses[key] = () => new Response(wrong);
        }
        const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
        cancel = new AbortController();
        let ready = 0;
        const pending = mod.fetchDataJsonResult('large.json', {
          allowFallback: false, signal: cancel.signal, ready: () => { ready++; },
        });
        if (mode === 'abort') await assert.rejects(pending, { name: 'AbortError' });
        else if (mode === 'invalid') await assert.rejects(pending, /SHA-256/);
        else {
          const result = await pending;
          assert.deepEqual(result.data, book);
          assert.equal(ready, 1, 'wait for the intro once, including fallback');
        }
        assert.equal(calls.filter(call => call.url === key).length, 1, 'keep bytes when the worker fails');
      }
      assert.equal(sends, 4);
      assert.equal(stopped, 4);
    } finally {
      if (originalWorker === undefined) delete globalThis.Worker;
      else globalThis.Worker = originalWorker;
      if (originalSelf === undefined) delete globalThis.self;
      else globalThis.self = originalSelf;
    }
  }
  {
    const lab = v2Fixture({ 'heads/demo.json': { id: 'demo' }, 'normal.json': { id: 'normal' } });
    const responses = v2Responses(lab);
    const priorities = [];
    for (const name of ['heads/demo.json', 'normal.json']) {
      const key = direct + lab.objects[name].key;
      responses[key] = options => { priorities.push(options.priority); return new Response(lab.objects[name].body); };
    }
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    assert.equal((await mod.fetchDataJsonResult('heads/demo.json', { priority: 'high' })).data.id, 'demo');
    assert.equal((await mod.fetchDataJsonResult('normal.json')).data.id, 'normal');
    assert.deepEqual(priorities, ['high', undefined], '优先级只随本次请求透传到 v2 对象');
  }
  {
    const lab = v2Fixture({ 'heads/slow.json': { id: 'slow' } });
    const key = direct + lab.objects['heads/slow.json'].key;
    const responses = v2Responses(lab);
    let upstream;
    responses[key] = ({ signal }) => new Promise((_, reject) => {
      upstream = signal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const started = await mod.prewarmDataFiles(['heads/slow.json']);
    const cancel = new AbortController();
    const claimed = mod.fetchDataJsonResult('heads/slow.json', { signal: cancel.signal });
    await new Promise(resolve => setImmediate(resolve));
    cancel.abort();
    await assert.rejects(claimed, { name: 'AbortError' });
    assert.equal(upstream.aborted, true, 'release a stalled prewarm after its only owner cancels');
    await assert.rejects(started['heads/slow.json'], { name: 'AbortError' });
    assert.equal(calls.filter(call => call.url === key).length, 1);
  }
  {
    const lab = v2Fixture({ 'codexes.json': [{ id: 'book' }], 'media.json': { baseUrl: 'm' }, 'book.json': { id: 'book-data' } });
    const { mod, calls } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses: v2Responses(lab) });
    const started = await mod.prewarmDataFiles(['codexes.json', 'book.json', 'absent.json']);
    assert.deepEqual(Object.keys(started).sort(), ['book.json', 'codexes.json'], 'absent logical files are skipped');
    await Promise.all(Object.values(started));
    const [index] = await mod.fetchDataJsonBatch(['codexes.json']);
    const book = await mod.fetchDataJsonResult('book.json');
    assert.equal(index.data[0].id, 'book');
    assert.equal(index.source, 'r2');
    assert.equal(book.data.id, 'book-data');
    const bookUrl = direct + lab.objects['book.json'].key;
    const countOf = url => calls.filter(item => item.url === url).length;
    assert.equal(countOf(direct + lab.objects['codexes.json'].key), 1, 'claimed prewarm must not download codexes.json again');
    assert.equal(countOf(bookUrl), 1, 'claimed prewarm must not download the book again');
    assert.equal(countOf(direct + lab.manifestPath), 1);
    // 认领只有一次：之后再读走普通请求
    await mod.fetchDataJsonResult('book.json');
    assert.equal(countOf(bookUrl), 2);
  }
  {
    const lab = v2Fixture({ 'book.json': { id: 'recovered' } });
    const bookUrl = direct + lab.objects['book.json'].key;
    let attempts = 0;
    const responses = { ...v2Responses(lab), [bookUrl]: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('prewarm network failure');
      return new Response(lab.objects['book.json'].body);
    } };
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses });
    const started = await mod.prewarmDataFiles(['book.json']);
    await assert.rejects(started['book.json']);
    const result = await mod.fetchDataJsonResult('book.json');
    assert.equal(result.data.id, 'recovered', 'a failed prewarm falls back to a normal request');
    assert.equal(result.source, 'r2');
    assert.equal(attempts, 2);
  }
  {
    const lab = v2Fixture({ 'book.json': { id: 'abort-claim' } });
    const { mod } = await loadCase({ hostname: 'novelai.quicktagcloud.com', responses: v2Responses(lab) });
    await mod.prewarmDataFiles(['book.json']);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(mod.fetchDataJsonResult('book.json', { signal: controller.signal }), { name: 'AbortError' });
    assert.equal((await mod.fetchDataJsonResult('book.json')).data.id, 'abort-claim', 'a canceled caller did not consume the prewarm');
  }
  for (const runtime of [
    { hostname: 'localhost', protocol: 'http:', responses: {} },
    { hostname: 'preview.novelai-tag.pages.dev', responses: (() => {
      const lab = v2Fixture({ 'codexes.json': [{ id: 'p' }] });
      const root = 'https://preview.novelai-tag.pages.dev/data/';
      return {
        'https://preview.novelai-tag.pages.dev/data-source.json': v2Config(),
        [root + 'v2/current.json']: jsonResponse(lab.pointer),
        [root + lab.manifestPath]: () => new Response(lab.manifestBody),
      };
    })() },
  ]) {
    const { mod, calls } = await loadCase(runtime);
    const before = calls.length;
    assert.deepEqual(await mod.prewarmDataFiles(['codexes.json']), {}, `${runtime.hostname} must not prewarm`);
    assert.equal(calls.slice(before).some(item => item.url.includes('/objects/')), false);
  }

  /* 预热模块端到端：选中与 init() 同一本书（别名、成人书锁定），只预热这一本，应用随后认领 */
  {
    const { bookPart, bookPartCount, bookPartPath, readBookSelection } = await import('../site/assets/app/codex-parts.js');
    assert.equal(bookPartCount(12 * 1024 * 1024), 32);
    const partFixture = {};
    const small = bookPartCount(1000);
    const rows = [{ id: 'first', path: ['A'], tags: 'one' }, { id: 'last', path: ['B'], tags: 'two', rating: 'r18' }];
    assert.notEqual(bookPart(rows[0].id, small), bookPart(rows[1].id, small));
    for (const id of ['parts', 'old', 'stale', 'missing', 'abort', 'broken', 'shared', 'orphan', 'proxy-parts']) {
      const header = { id, title: id, tree: [{ name: 'A' }, { name: 'B' }] };
      const path = id + '.json';
      partFixture[path] = { ...header, entries: rows };
      if (id === 'old') continue;
      const hash = createHash('sha256').update(JSON.stringify(partFixture[path])).digest('hex');
      rows.forEach((entry, i) => {
        const part = bookPart(entry.id, small);
        partFixture[bookPartPath(id, part)] = {
          partSchema: 1, id, part, book: header, source: { [path]: id === 'stale' ? '0'.repeat(64) : hash },
          rows: id === 'missing' && i === 0 ? [] : [[i, entry]],
        };
      });
    }
    const lab = v2Fixture({
      ...partFixture,
      'codexes.json': [{ id: 'adult', nsfw: true }, { id: 'b', aliases: ['alias-b'] }, { id: 'c', isDefault: true }],
      'heads/c.json': { id: 'c-head' },
      'artist_styles.json': { id: 'styles' },
      'media.json': { baseUrl: 'media' },
      'about.json': { intro: 'about' },
      'adult.json': { id: 'adult-data' },
      'b.json': { id: 'b-data' },
      'c.json': { id: 'c-data' },
    });
    const calls = [];
    const responses = v2Responses(lab);
    globalThis.fetch = async (url, options = {}) => {
      const key = String(url);
      calls.push({ url: key, cache: options.cache, priority: options.priority });
      const response = responses[key];
      if (typeof response === 'function') return response(options);
      if (!response) throw new Error(`unexpected fetch ${key}`);
      return response;
    };
    globalThis.location = { href: 'https://novelai.quicktagcloud.com/?c=alias-b', hostname: 'novelai.quicktagcloud.com', protocol: 'https:', pathname: '/', search: '?c=alias-b' };
    globalThis.document = { baseURI: globalThis.location.href, body: null };
    globalThis.localStorage = { getItem: () => null };
    globalThis.__atlasBoot = {
      config: Promise.resolve(JSON.parse(inlineConfigText)),
      pointer: Promise.resolve(lab.pointer),
      pointerPath: 'v2/current.json',
      baseUrl: direct.slice(0, -1),
    };
    await import('../site/assets/first-screen-prewarm.js');
    const objectUrl = path => direct + lab.objects[path].key;
    for (let waited = 0; waited < 2000 && !calls.some(item => item.url === objectUrl('b.json')); waited += 10) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(calls.some(item => item.url === objectUrl('b.json')), 'prewarm should fetch the requested book (resolved through its alias)');
    assert.equal(calls.some(item => item.url === objectUrl('adult.json') || item.url === objectUrl('c.json')), false, 'only the first-screen book is prewarmed');
    assert.equal(calls.some(item => item.url.endsWith('/v2/current.json')), false, 'the boot pointer is adopted, not fetched again');
    const shared = await import('../site/assets/data-source.js');
    const before = calls.length;
    const [index, media, about] = await shared.fetchDataJsonBatch(['codexes.json', 'media.json', 'about.json']);
    const book = await shared.fetchDataJsonResult('b.json');
    assert.equal(index.data.length, 3);
    assert.equal(media.data.baseUrl, 'media');
    assert.equal(about.data.intro, 'about');
    assert.equal(book.data.id, 'b-data');
    assert.equal(calls.length, before, 'the app claims every prewarmed object without new requests');

    const { state } = await import('../site/assets/app/state.js');
    const { buildFavoritesCodex } = await import('../site/assets/app/fav-codex.js');
    const { isEntryAccessBlocked } = await import('../site/assets/app/access.js');
    const wanted = new Set(['last', 'first']);
    const pathOf = (id, key) => bookPartPath(id, bookPart(key, small));
    const meta = { id: 'parts' };
    state.codexes = [meta, { id: 'adult', nsfw: true }];
    state.allowNsfw = false;
    state.favs = new Set(['parts:last', 'parts:first', 'adult:first']);
    const view = await buildFavoritesCodex();
    assert.deepEqual(view.entries.map(e => e.id), ['first', 'last'], '分片并行，返回顺序仍按原书');
    assert.equal(view._favoriteFailures.lockedCount, 1);
    assert.equal(isEntryAccessBlocked(view.entries[1]), true, '分片保留原分级');
    assert.equal(state.codexCache.size, 0, '零散词条不得冒充整本');
    assert.equal(calls.length, before + 2);
    assert.ok(calls.slice(before).every(({ url }) => [...wanted].some(k => url === objectUrl(pathOf('parts', k)))));
    await buildFavoritesCodex();
    assert.equal(calls.length, before + 2, '重试其它来源时不重下成功的同批词条');
    assert.equal(await readBookSelection({ id: 'parts', dataUrl: 'external' }, wanted), null);
    assert.equal(await readBookSelection(meta, new Set(Array.from({ length: 9 }, (_, i) => String(i)))), null);
    assert.equal(await readBookSelection({ id: 'old' }, wanted), null);
    assert.equal(calls.length, before + 2, '外部源、大收藏、旧发布都不探测分片 URL');
    for (const id of ['stale', 'missing', 'broken']) {
      if (id === 'broken') responses[objectUrl(pathOf(id, 'first'))] = () => new Response('{}');
      state.codexes = [{ id }];
      state.favs = new Set([id + ':last', id + ':first']);
      const result = await buildFavoritesCodex();
      assert.deepEqual(result.entries.map(e => e.id), ['first', 'last']);
      assert.ok(state.codexCache.has(id), id + ' 必须回退同版整本');
    }
    const abort = new AbortController();
    responses[objectUrl(pathOf('abort', 'first'))] = () => {
      abort.abort();
      throw abort.signal.reason;
    };
    await assert.rejects(readBookSelection({ id: 'abort' }, wanted, abort.signal), e => e.name === 'AbortError');
    assert.equal(calls.some(item => item.url === objectUrl('abort.json')), false, '取消后不再回退');
    const sharedBook = { id: 'shared' };
    const leave = new AbortController();
    const sharedA = readBookSelection(sharedBook, wanted, leave.signal);
    const sharedB = readBookSelection(sharedBook, new Set(['first', 'last']));
    const stopped = assert.rejects(sharedA, { name: 'AbortError' });
    leave.abort();
    await stopped;
    assert.deepEqual((await sharedB).entries.map(e => e.id), ['first', 'last']);
    for (const id of wanted) assert.equal(calls.filter(r => r.url === objectUrl(pathOf('shared', id))).length, 1);

    const orphan = { id: 'orphan' };
    const start = objectUrl(pathOf('orphan', 'first'));
    const restore = responses[start];
    let held;
    const opening = new Promise(resolve => {
      responses[start] = options => new Promise((_, reject) => {
        held = options.signal;
        held.addEventListener('abort', () => reject(held.reason), { once: true });
        resolve();
      });
    });
    const exits = [new AbortController(), new AbortController()];
    const left = exits.map(c => assert.rejects(readBookSelection(orphan, wanted, c.signal), { name: 'AbortError' }));
    await opening;
    exits[0].abort();
    assert.equal(held.aborted, false);
    exits[1].abort();
    await Promise.all(left);
    assert.equal(held.aborted, true);
    responses[start] = restore;
    assert.equal((await readBookSelection(orphan, wanted)).entries.length, 2);
    assert.equal(calls.filter(r => r.url === start).length, 2, '已取消的请求可重新发起');

    responses[proxy + lab.manifestPath] = () => new Response(lab.manifestBody);
    for (const id of wanted) {
      const path = pathOf('proxy-parts', id);
      responses[objectUrl(path)] = () => new Response('', { status: 503 });
      responses[proxy + 'v2/releases/' + lab.release + '/' + path] = () => new Response(lab.objects[path].body);
    }
    const proxyBefore = calls.filter(row => row.url === proxy + lab.manifestPath).length;
    assert.equal(proxyBefore, 1, '之前的损坏对象回退尝试过代理清单，但失败不能阻止下次重试');
    const fromProxy = await readBookSelection({ id: 'proxy-parts' }, wanted);
    assert.equal(fromProxy.entries.length, 2);
    assert.equal(calls.filter(row => row.url === proxy + lab.manifestPath).length, proxyBefore + 1);
    for (const id of wanted) {
      const path = pathOf('proxy-parts', id);
      const url = proxy + 'v2/releases/' + lab.release + '/' + path;
      assert.equal(calls.filter(row => row.url === url && row.cache === 'no-store').length, 1);
    }
    assert.equal(shared.getDataSource().mode, 'r2', '分片降级不应切换其它请求的通道');
    // 无参数进站即使保留了画师分法，也只预热当前默认册的开头和低优先级整本。
    globalThis.location.search = '';
    globalThis.location.href = globalThis.document.baseURI = 'https://novelai.quicktagcloud.com/';
    globalThis.localStorage = { getItem: key => key === 'fadian-artist-division' ? 'post' : null };
    const second = calls.length;
    await import('../site/assets/first-screen-prewarm.js#catalog-default');
    const boot = globalThis.__atlasBoot;
    for (let waited = 0; waited < 2000 && !boot.resumePrewarm; waited += 10) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(boot.resumePrewarm, '开头先到应为入口脚本保留带宽');
    assert.equal(calls.some(item => item.url === objectUrl('c.json')), false);
    boot.mainReady = true;
    boot.resumePrewarm();
    for (let waited = 0; waited < 2000 && !calls.slice(second).some(item => item.url === objectUrl('c.json')); waited += 10) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const paths = ['codexes.json', 'media.json', 'about.json', 'heads/c.json', 'c.json'];
    const warmed = calls.slice(second);
    assert.deepEqual(warmed.map(item => item.url), paths.map(objectUrl));
    assert.equal(warmed.at(-1).priority, 'low');
    await Promise.all(paths.map(path => shared.fetchDataJsonResult(path)));
    assert.equal(calls.length, second + paths.length, '主站接手预热对象，无重复下载');
    delete globalThis.__atlasBoot;
    delete globalThis.localStorage;
  }
  console.log('data-source tests passed');
} finally {
  globalThis.fetch = original.fetch;
  globalThis.location = original.location;
  globalThis.document = original.document;
  delete globalThis.__atlasBoot;
  console.warn = original.warn;
}

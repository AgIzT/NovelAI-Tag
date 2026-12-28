/* 数据源解析：正式域优先直连 R2；Pages Preview 与公网直连故障时，
   通过同源 /data Pages Function 读取同一个不可变 R2 release。
   localhost、file: 与独立本地版继续读取本机 site/data。 */
import {
  isV2Release, releaseManifestPath, parseReleaseManifest, objectPath, readV2Json, validateReleasePointer,
} from './data-release.js';

const LOCAL_DATA_BASE = 'data';
const CONFIG_URL = 'data-source.json';
const DEMOTING_PATHS = new Set(['codexes.json', 'media.json']);
const manifestPromises = new WeakMap();
const fallbackSources = new WeakMap();
/* 首屏数据预热（first-screen-prewarm.js）先发出的 v2 对象请求，键是 release 锁定、内容寻址的对象 URL。
   应用之后读同一对象时认领一次，省掉「等整张模块图下完才开始拉数据」那一段；认领后照常做大小与
   SHA-256 校验，预热失败就当没发过、回到普通请求。没人认领的条目到期清掉，只占一会儿内存。 */
const prewarmedObjects = new Map();
const PREWARM_TTL_MS = 60000;
let sourcePromise = null;
let activeSource = { mode: 'local', baseUrl: LOCAL_DATA_BASE, release: '', publishedAt: '', degraded: false };

function normalizeKey(value) {
  return String(value || '').replace(/^\/+/, '');
}

function cleanRelativePath(value) {
  const path = normalizeKey(value);
  if (!path || path.split('/').includes('..')) throw new Error(`Invalid data path: ${value}`);
  return path.split('/').map(encodeURIComponent).join('/');
}

function stripTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

function runtimeLocation() {
  return globalThis.location || { href: 'http://localhost/', hostname: 'localhost', protocol: 'http:' };
}

function isLocalRuntime() {
  const loc = runtimeLocation();
  const localHost = ['localhost', '127.0.0.1', '::1'].includes(loc.hostname);
  const localEdition = globalThis.document?.body?.classList?.contains('local-edition') === true;
  return localHost || loc.protocol === 'file:' || localEdition;
}

function documentBase() {
  return globalThis.document?.baseURI || runtimeLocation().href;
}

function absoluteSiteUrl(path) {
  const relative = normalizeKey(path);
  if (runtimeLocation().protocol === 'file:') return relative;
  return new URL(relative, documentBase()).href;
}

function joinBase(baseUrl, path) {
  const encoded = cleanRelativePath(path);
  if (baseUrl.startsWith('http://') || baseUrl.startsWith('https://')) return `${stripTrailingSlash(baseUrl)}/${encoded}`;
  return absoluteSiteUrl(`${stripTrailingSlash(baseUrl)}/${encoded}`);
}

async function fetchResponse(url, cache, signal, priority) {
  const response = await fetch(url, { cache, ...(signal ? { signal } : {}), ...(priority ? { priority } : {}) });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}: ${url}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

async function fetchJsonUrl(url, cache, signal) {
  return (await fetchResponse(url, cache, signal)).json();
}

// 只跟踪整书。流仍由浏览器消费一次，不累积第二份正文。所有等待者共用同一份进度。
export function bookBody(response, transfer) {
  if (!transfer || !response.body?.pipeThrough || typeof TransformStream !== 'function') return response;
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      if (chunk.byteLength) transfer.last = Date.now();
      controller.enqueue(chunk);
    },
    flush() { transfer.end = Date.now(); },
  })));
}

async function fetchBytesUrl(url, cache, signal, priority, transfer) {
  const response = await fetchResponse(url, cache, signal, priority);
  const bytes = await bookBody(response, transfer).arrayBuffer();
  if (transfer) transfer.end = Date.now(); // 不支持流观察的浏览器也区分解析阶段
  return new Uint8Array(bytes);
}

function remoteHostAllowed(config) {
  const hosts = Array.isArray(config?.remoteHosts) ? config.remoteHosts.map(String) : [];
  return hosts.includes('*') || hosts.includes(runtimeLocation().hostname);
}

function validateConfig(config) {
  if (!config || Number(config.schemaVersion) !== 1) throw new Error('Unsupported data source config');
  const baseUrl = stripTrailingSlash(config.baseUrl);
  if (new URL(baseUrl).protocol !== 'https:') throw new Error('R2 data baseUrl must use HTTPS');
  // v2 is an explicit program rollout switch. The legacy pointer remains independent.
  const v2 = Object.hasOwn(config, 'v2Pointer');
  const rawPointer = v2 ? config.v2Pointer : config.pointer || 'current.json';
  if (typeof rawPointer !== 'string' || (v2 && rawPointer !== 'v2/current.json')) throw new Error('Invalid data pointer path');
  const dataPrefix = config.dataPrefix ?? new URL(baseUrl).pathname.replace(/^\/+|\/+$/g, '');
  if (v2 && (typeof dataPrefix !== 'string' || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(dataPrefix)
      || /[\r\n]/.test(dataPrefix))) throw new Error('Invalid data storage prefix');
  return { baseUrl, pointer: cleanRelativePath(rawPointer), v2, dataPrefix };
}

/* 启动预取只认领一次；新模块不能把旧 HTML 提前发出的 v1 指针误当 v2。 */
function claimBoot(key) {
  const boot = globalThis.__atlasBoot;
  const promise = boot?.[key];
  if (!promise) return null;
  boot[key] = null;
  return promise;
}

function claimBootPointer(pointer, baseUrl) {
  const boot = globalThis.__atlasBoot;
  if (!boot || (boot.pointerPath || 'current.json') !== pointer
      || (boot.baseUrl && stripTrailingSlash(boot.baseUrl) !== baseUrl)) return null;
  return claimBoot('pointer');
}

function releaseSource(mode, root, current, { degraded = false, error = null } = {}) {
  const v2 = isV2Release(current.release);
  return {
    mode,
    dataBaseUrl: stripTrailingSlash(root),
    baseUrl: `${stripTrailingSlash(root)}/${v2 ? 'v2/' : ''}releases/${current.release}`,
    release: current.release,
    publishedAt: String(current.publishedAt || ''),
    v2,
    degraded,
    ...(error ? { error } : {}),
  };
}

async function selectReleaseSource(mode, root, pointer, { v2 = false, dataPrefix = 'data', degraded = false, error = null, prefetched = null } = {}) {
  const fetchPointer = () => fetchJsonUrl(joinBase(root, pointer), 'no-store');
  const raw = await (prefetched ? prefetched.catch(fetchPointer) : fetchPointer());
  // Legacy pointers historically require only a release field; keep that boundary unchanged.
  const current = v2 ? validateReleasePointer(raw, dataPrefix) : { release: String(raw?.release || ''), publishedAt: raw?.publishedAt };
  if (v2 ? !isV2Release(current.release) : !/^r-[0-9a-f]{20}$/.test(current.release) || /[\r\n]/.test(current.release)) throw new Error('Data pointer protocol mismatch');
  activeSource = releaseSource(mode, root, current, { degraded, error });
  return activeSource;
}

function localSource(error = null) {
  activeSource = { mode: 'local', baseUrl: LOCAL_DATA_BASE, release: '', publishedAt: '', degraded: false, ...(error ? { error } : {}) };
  return activeSource;
}

function sameReleaseProxy(source) {
  // 普通分片各自降级，共享同版代理清单，不切换整页通道。失败清单由 loadManifest 移除。
  if (!fallbackSources.has(source)) {
    fallbackSources.set(source, releaseSource('proxy', LOCAL_DATA_BASE, source, { degraded: true }));
  }
  return fallbackSources.get(source);
}

function proxySourceForRelease(source, error) {
  activeSource = releaseSource('proxy', LOCAL_DATA_BASE, source, { degraded: true, error });
  return activeSource;
}

export async function initializeDataSource() {
  if (!sourcePromise) {
    sourcePromise = (async () => {
      if (isLocalRuntime()) return localSource();
      let selection = { pointer: 'current.json', v2: false };
      try {
        const fetchConfig = () => fetchJsonUrl(absoluteSiteUrl(CONFIG_URL), 'no-store');
        const bootConfig = claimBoot('config');
        const config = await (bootConfig ? bootConfig.catch(fetchConfig) : fetchConfig());
        // A declared rollout must not silently switch protocol on invalid configuration.
        if (config && Object.hasOwn(config, 'v2Pointer')) selection = { pointer: 'v2/current.json', v2: true };
        selection = validateConfig(config);
        if (remoteHostAllowed(config)) {
          try {
            return await selectReleaseSource('r2', selection.baseUrl, selection.pointer, {
              v2: selection.v2, dataPrefix: selection.dataPrefix, prefetched: claimBootPointer(selection.pointer, selection.baseUrl),
            });
          } catch (error) {
            console.warn('Public R2 pointer unavailable; using the Pages data proxy.', error);
            try {
              return await selectReleaseSource('proxy', LOCAL_DATA_BASE, selection.pointer, { v2: selection.v2, dataPrefix: selection.dataPrefix, degraded: true, error });
            } catch (proxyError) {
              if (selection.v2) throw proxyError;
              console.warn('Pages data proxy unavailable; trying local site data.', proxyError);
              return localSource(proxyError);
            }
          }
        }
      } catch (error) {
        console.warn('Data source config unavailable; trying the Pages data proxy.', error);
      }
      try {
        return await selectReleaseSource('proxy', LOCAL_DATA_BASE, selection.pointer, { v2: selection.v2, dataPrefix: selection.dataPrefix });
      } catch (error) {
        if (selection.v2) throw error;
        console.warn('Pages data proxy unavailable; trying local site data.', error);
        return localSource(error);
      }
    })();
  }
  const pending = sourcePromise;
  try {
    await pending;
  } catch (error) {
    if (sourcePromise === pending) sourcePromise = null;
    throw error;
  }
  return activeSource;
}

export function getDataSource() {
  return activeSource;
}

function sourceLabel(source) {
  if (source.mode === 'r2') return 'r2';
  if (source.mode === 'proxy') return source.degraded ? 'proxy-fallback' : 'proxy';
  return 'local';
}

function loadManifest(source, signal) {
  let shared = manifestPromises.get(source);
  if (!shared) {
    const controller = new AbortController();
    shared = { controller, consumers: 0, settled: false, promise: null };
    const current = shared;
    current.promise = (async () => parseReleaseManifest(await fetchBytesUrl(
      joinBase(source.dataBaseUrl, releaseManifestPath(source.release)),
      source.degraded ? 'no-store' : 'default', controller.signal,
    ), source.release))();
    manifestPromises.set(source, current);
    current.promise.then(() => { current.settled = true; }, () => {
      current.settled = true;
      if (manifestPromises.get(source) === current) manifestPromises.delete(source);
    });
  }
  shared.consumers++;
  const current = shared;
  return awaitShared(current.promise, signal).finally(() => {
    current.consumers--;
    // Retain a successful immutable manifest. No consumer should inherit abandoned work.
    if (!current.settled && current.consumers === 0) {
      if (manifestPromises.get(source) === current) manifestPromises.delete(source);
      current.controller.abort();
    }
  });
}
/* 单个调用取消只结束自己的等待，不取消同页其它调用共享的指针或清单。 */
function awaitShared(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
  });
}
/* ready：字节到手后先等它，再占主线程校验和解析。 */
async function readSource(path, source, cache, signal, { ready, priority, progress } = {}) {
  signal?.throwIfAborted();
  if (progress) progress.transfer = {};
  if (!source.v2) {
    const url = joinBase(source.baseUrl, path);
    const response = await fetchResponse(url, cache, signal, priority);
    await ready?.();
    return { data: await bookBody(response, progress?.transfer).json(), url };
  }
  const manifest = await loadManifest(source, signal);
  signal?.throwIfAborted();
  const logical = normalizeKey(path);
  const meta = manifest.files[logical];
  // readV2Json checks path grammar, membership and actual bytes before returning data.
  /* 同源代理也按内容取对象：地址只随内容变，发布新数据后没变的书继续用浏览器缓存。
     降级重读走 no-store，仍按 release 路径取。 */
  const url = meta && !source.degraded
    ? joinBase(source.dataBaseUrl, objectPath(meta.sha256))
    : joinBase(source.baseUrl, logical);
  const load = () => loadObjectBytes(url, source, cache, signal, priority, progress);
  const whenReady = async value => {
    await ready?.();
    signal?.throwIfAborted();
    return value;
  };
  const data = meta?.size >= 3 * 1024 * 1024 && Object.hasOwn(manifest.files, logical) && typeof Worker === 'function'
    ? await readLargeBook(manifest, logical, load, whenReady, signal)
    : await readV2Json(manifest, logical, () => load().then(whenReady));
  signal?.throwIfAborted();
  return { data, url };
}

/* 大书在下载期间启动后台线程。两条路径都用同一个 readV2Json 校验清单和正文。
   保留原字节，线程加载失败或被浏览器拦截时不重新下载。 */
async function readLargeBook(manifest, logical, load, whenReady, signal) {
  let worker;
  try {
    worker = new Worker(new URL('./book-json-worker.js', import.meta.url), { type: 'module' });
    worker.onerror = event => { event.preventDefault(); worker?.terminate(); worker = null; };
  } catch {
    return readV2Json(manifest, logical, () => load().then(whenReady));
  }
  let bytes;
  try {
    bytes = await load();
    signal?.throwIfAborted();
    if (worker) {
      try {
        // 缓存命中时可在开场期间做后台计算，交给页面整理与渲染仍要等开场结束。
        const book = await readInWorker(worker, manifest, logical, bytes, signal);
        return whenReady(book);
      } catch (error) {
        signal?.throwIfAborted();
        console.warn('改用页面校验和解析法典', error);
      }
    }
  } finally {
    worker?.terminate();
  }
  return readV2Json(manifest, logical, () => whenReady(bytes));
}

/* 只在这里拼接批次，收到结束标记且条数齐全后才交给调用方。 */
async function readInWorker(worker, manifest, logical, bytes, signal) {
  let timer, cancel;
  try {
    return await new Promise((resolve, reject) => {
      const entries = [];
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => reject(new Error('法典后台解析超时')), 4000);
      worker.onerror = event => { event.preventDefault(); reject(new Error(event.message)); };
      worker.onmessageerror = reject;
      worker.onmessage = ({ data }) => {
        if (Array.isArray(data)) {
          entries.push(...data);
          worker.postMessage('next');
        } else if (data?.total === entries.length) {
          if (entries.length) data.book.entries = entries;
          resolve(data.book);
        } else reject(new Error('法典后台解析未完成'));
      };
      worker.postMessage({ manifest, logical, bytes });
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function loadObjectBytes(url, source, cache, signal, priority, progress) {
  signal?.throwIfAborted();
  if (source.mode === 'r2' && cache === 'default') {
    const warm = prewarmedObjects.get(url);
    if (warm) {
      prewarmedObjects.delete(url);
      clearTimeout(warm.timer);
      if (progress) progress.transfer = warm.transfer;
      // 已经归唯一认领者管理，切书、放弃迟到的开头时也要释放它占用的连接。
      return awaitShared(warm.promise, signal).catch(() => {
        if (signal?.aborted) warm.controller.abort();
        signal?.throwIfAborted();
        if (progress) progress.transfer = {};
        return fetchBytesUrl(url, cache, signal, priority, progress?.transfer);
      });
    }
  }
  return fetchBytesUrl(url, cache, signal, priority, progress?.transfer);
}

/* 只给首屏数据预热用：在公网 R2 的 v2 release 上提前发出这些逻辑文件的对象请求，不解析、不校验。
   返回 { 逻辑路径: Promise<Uint8Array> }，本地、代理、降级和旧格式 release 一律返回空对象。 */
export async function prewarmDataFiles(paths, { priority } = {}) {
  const source = await initializeDataSource();
  if (source.mode !== 'r2' || !source.v2 || source.degraded) return {};
  const manifest = await loadManifest(source);
  const started = {};
  for (const path of paths || []) {
    const logical = normalizeKey(path);
    const meta = Object.hasOwn(manifest.files, logical) ? manifest.files[logical] : null;
    if (!meta) continue;
    const url = joinBase(source.dataBaseUrl, objectPath(meta.sha256));
    if (!prewarmedObjects.has(url)) {
      const controller = new AbortController();
      const transfer = meta.size >= 1024 * 1024 ? {} : undefined;
      const promise = fetchBytesUrl(url, 'default', controller.signal, priority, transfer);
      promise.catch(() => {});
      const warm = { promise, controller, transfer, timer: 0 };
      prewarmedObjects.set(url, warm);
      warm.timer = setTimeout(() => {
        if (prewarmedObjects.get(url) !== warm) return;
        prewarmedObjects.delete(url);
        controller.abort();
      }, PREWARM_TTL_MS);
    }
    started[logical] = prewarmedObjects.get(url).promise;
  }
  return started;
}

function normalizeBatchRequest(request) {
  const spec = typeof request === 'string' ? { path: request } : { ...(request || {}) };
  return {
    path: normalizeKey(spec.path), cache: spec.cache || 'default',
    hasFallbackValue: Object.prototype.hasOwnProperty.call(spec, 'fallbackValue'), fallbackValue: spec.fallbackValue,
  };
}

async function fetchSourceResult(spec, source, primaryError = null, signal) {
  try {
    return {
      ...await readSource(spec.path, source, primaryError || source.degraded ? 'no-store' : spec.cache, signal),
      source: primaryError ? 'proxy-fallback' : sourceLabel(source), release: source.release,
      ...(primaryError ? { error: primaryError } : {}),
    };
  } catch (error) {
    if (signal?.aborted || !spec.hasFallbackValue) throw error;
    return { data: spec.fallbackValue, source: sourceLabel(source), url: joinBase(source.baseUrl, spec.path), release: source.release, error };
  }
}

/* 启动数据按批次决定通道：公网 codexes/media 失败时丢弃本批结果，
   再从同 release 的 Pages 代理完整重读，不能切回其它 current。 */
export async function fetchDataJsonBatch(requests, { signal } = {}) {
  const specs = Array.from(requests || [], normalizeBatchRequest);
  const source = await awaitShared(initializeDataSource(), signal);
  if (source.mode !== 'r2') return Promise.all(specs.map(spec => fetchSourceResult(spec, source, null, signal)));
  const primary = await Promise.allSettled(specs.map(spec => readSource(spec.path, source, spec.cache, signal)));
  signal?.throwIfAborted();
  const demotingFailure = primary.findIndex((result, index) => result.status === 'rejected' && DEMOTING_PATHS.has(specs[index].path));
  if (demotingFailure >= 0 || activeSource !== source) {
    const error = demotingFailure >= 0 ? primary[demotingFailure].reason : activeSource.error || new Error('R2 data source changed during batch loading');
    console.warn('R2 bootstrap data unavailable; reloading the same release through Pages.', error);
    const proxy = activeSource === source ? proxySourceForRelease(source, error) : activeSource;
    return Promise.all(specs.map(spec => fetchSourceResult(spec, proxy, error, signal)));
  }
  const proxy = sameReleaseProxy(source);
  return Promise.all(primary.map((result, index) => {
    if (result.status === 'fulfilled') return { ...result.value, source: 'r2', release: source.release };
    console.warn(`R2 data file unavailable; using the Pages proxy: ${specs[index].path}`, result.reason);
    return fetchSourceResult(specs[index], proxy, result.reason, signal);
  }));
}

/* 只给出当前版本的大小与指纹副本，不暴露校验过的清单本身。 */
export async function releaseFileInfo(path, { signal } = {}) {
  const source = await awaitShared(initializeDataSource(), signal);
  if (!source.v2) return null;
  const manifest = await loadManifest(source, signal);
  const key = normalizeKey(path);
  return Object.hasOwn(manifest.files, key) ? { ...manifest.files[key] } : false;
}

/* 这一版发布里有没有某个文件：true / false；本地和旧格式发布没有清单，返回 null（不知道）。 */
export async function hasReleaseFile(path, options) {
  const info = await releaseFileInfo(path, options);
  return info === null ? null : Boolean(info);
}

export async function fetchDataJsonResult(path, { cache = 'default', allowFallback = true, signal, ready, priority, progress } = {}) {
  signal?.throwIfAborted();
  const source = await awaitShared(initializeDataSource(), signal);
  signal?.throwIfAborted();
  try {
    return { ...await readSource(path, source, cache, signal, { ready, priority, progress }), source: sourceLabel(source), release: source.release };
  } catch (error) {
    signal?.throwIfAborted();
    if (source.mode !== 'r2' || !allowFallback || error.code === 'missing_logical_file') throw error;
    const proxy = DEMOTING_PATHS.has(normalizeKey(path)) ? proxySourceForRelease(source, error) : sameReleaseProxy(source);
    console.warn(`R2 data file unavailable; using the Pages proxy: ${path}`, error);
    return { ...await readSource(path, proxy, 'no-store', signal, { ready, priority, progress }), source: 'proxy-fallback', release: source.release, error };
  }
}

export async function fetchDataJson(path, options) {
  return (await fetchDataJsonResult(path, options)).data;
}

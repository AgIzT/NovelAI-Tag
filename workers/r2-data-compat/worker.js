import { handleAtlasDataRequest, IMMUTABLE_CACHE_CONTROL } from '../../functions/_atlas_data.js';

const EDGE_CACHE = 'atlas-r2-data-compat-v1';
const EDGE_CACHE_CONTROL = 'public, max-age=86400';
const IMMUTABLE_PATH = /^\/data\/(?:objects\/sha256\/[0-9a-f]{2}\/[0-9a-f]{64}|(?:releases\/r-[0-9a-f]{20}|(?:v2\/)?releases\/r2-[0-9a-f]{64})\/[A-Za-z0-9_./-]+)\.json$/;

function canUseCache(request, path) {
  return (request.method === 'GET' || request.method === 'HEAD') && IMMUTABLE_PATH.test(path)
    && !request.headers.has('range') && !request.headers.has('if-none-match')
    && !request.headers.has('authorization')
    && !/\b(?:no-cache|no-store|max-age\s*=\s*0)\b/i.test(request.headers.get('cache-control') || '')
    && !/\bno-cache\b/i.test(request.headers.get('pragma') || '');
}

function corsHeaders(request, env) {
  const headers = new Headers({ vary: 'Origin' });
  const origin = request.headers.get('origin');
  const origins = String(env?.ATLAS_DATA_CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (origin && origin !== '*' && origins.includes(origin)) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-expose-headers', 'Content-Type, Content-Length, ETag, Accept-Ranges, Content-Range, X-Atlas-Data-Release');
  }
  return headers;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/data/')) return new Response('not found', { status: 404 });
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      const requestedMethod = request.headers.get('access-control-request-method');
      const requestedHeaders = String(request.headers.get('access-control-request-headers') || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
      if (!cors.has('access-control-allow-origin') || !['GET', 'HEAD'].includes(requestedMethod) || requestedHeaders.some(value => value !== 'range')) return new Response('CORS request denied', { status: 403, headers: cors });
      cors.set('access-control-allow-methods', 'GET, HEAD');
      cors.set('access-control-allow-headers', 'Range');
      cors.set('access-control-max-age', '3600');
      return new Response(null, { status: 204, headers: cors });
    }
    let cache;
    let cacheKey;
    let response;
    if (ctx && canUseCache(request, path)) {
      // This handler ignores query strings. Store the response without request headers or CORS.
      cacheKey = new Request(url.origin + path);
      try {
        cache = await caches.open(EDGE_CACHE);
        response = await cache.match(cacheKey);
      } catch {
        // Cache availability must never block access to the R2 source.
        cache = undefined;
      }
    }
    const cacheHit = Boolean(response);
    if (!response) {
      response = await handleAtlasDataRequest(request, env, path.slice('/data/'.length).split('/'));
      if (cache && request.method === 'GET' && response.status === 200
          && response.headers.get('cache-control') === IMMUTABLE_CACHE_CONTROL) {
        const entry = response.clone();
        entry.headers.set('cache-control', EDGE_CACHE_CONTROL);
        ctx.waitUntil(cache.put(cacheKey, entry).catch(() => {}));
      }
    }
    const headers = new Headers(response.headers);
    if (cacheHit) headers.set('cache-control', IMMUTABLE_CACHE_CONTROL);
    headers.set('x-atlas-cache', cacheHit ? 'HIT' : cache ? 'MISS' : 'BYPASS');
    for (const [key, value] of cors) headers.set(key, value);
    const cachedHead = cacheHit && request.method === 'HEAD';
    if (cachedHead && response.body) ctx.waitUntil(response.body.cancel().catch(() => {}));
    return new Response(cachedHead ? null : response.body, { status: response.status, headers });
  },
};

// Copied into Pages archives that use media packs to stay below the static file limit.
const encoder = new TextEncoder();
const versionPattern = /^[0-9a-f]{12}-(?:git|r2?-[0-9a-f]{16})$/;
const packedFile = /\.(?:avif|bmp|gif|ico|jpe?g|json|png|webp)$/i;

async function shardFor(path) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(path));
  return new Uint8Array(digest)[0].toString(16).padStart(2, '0');
}

async function* readParts(assets, directory, parts) {
  for (const [number, offset, length] of parts) {
    const last = offset + length - 1;
    const url = new URL(`${number}.bin`, directory);
    const response = await assets.fetch(new Request(url, {
      headers: { Range: `bytes=${offset}-${last}` },
    }));
    if (!response.ok || !response.body) throw new Error('Archive media pack unavailable');
    const contentRange = response.headers.get('Content-Range');
    if (response.status === 206 && !contentRange?.startsWith(`bytes ${offset}-${last}/`)) {
      throw new Error('Unexpected archive media range');
    }
    let skip = response.status === 206 ? 0 : offset;
    let remaining = length;
    const reader = response.body.getReader();
    try {
      while (remaining > 0) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Truncated archive media pack');
        if (skip >= value.byteLength) {
          skip -= value.byteLength;
          continue;
        }
        const piece = value.subarray(skip, skip + remaining);
        skip = 0;
        remaining -= piece.byteLength;
        yield piece;
      }
    } finally {
      await reader.cancel();
    }
  }
}

function contents(assets, directory, parts) {
  const iterator = readParts(assets, directory, parts);
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() { return iterator.return(); },
  });
}

async function serveArchiveMedia(request, env) {
  const next = () => env.ASSETS.fetch(request);
  if (!['GET', 'HEAD'].includes(request.method)) return next();
  const url = new URL(request.url);
  const [, , version, ...components] = url.pathname.split('/');
  if (!versionPattern.test(version || '')) return next();
  let path;
  try {
    path = decodeURIComponent(components.join('/'));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (path.startsWith('share/')) {
    return env.ASSETS.fetch(new URL(`/versions/${version}/`, url));
  }
  if (!packedFile.test(path)) return next();
  const directory = new URL(`/_archive-packs/${version}/`, url);
  const shard = await shardFor(path);
  const index = await env.ASSETS.fetch(new URL(`index-${shard}.json`, directory));
  if (!index.ok) return next();
  const record = (await index.json())[path];
  if (!record) return next();
  const headers = {
    'Content-Type': record.type,
    'Content-Length': String(record.size),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
  };
  return new Response(request.method === 'HEAD' ? null : contents(env.ASSETS, directory, record.parts), { headers });
}

export default { fetch: serveArchiveMedia };

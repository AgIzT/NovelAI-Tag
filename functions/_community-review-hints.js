const PREFIX = 'community/review-hints/v1/';
const encoder = new TextEncoder();

function indexKey(revision) {
  return typeof revision === 'string' && /^[a-f0-9-]{36}$/.test(revision) ? PREFIX + revision + '.bin' : '';
}

async function reviewKey(secret) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode('community review hints v1\0' + secret));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// 摘要仅供审核员使用。即使图片桶的公网地址可用，也只保存加密后的索引。
export async function writeReviewHintIndex(env, revision, records) {
  if (!env.ADMIN_TOKEN) return '';
  const key = indexKey(revision);
  try {
    const byHash = Object.create(null);
    for (const record of records) {
      const hashes = new Set((record.images || []).map(image => image?.contentHash).filter(Boolean));
      for (const hash of hashes) (byHash[hash] ||= []).push(record.id);
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(revision) },
      await reviewKey(env.ADMIN_TOKEN), encoder.encode(JSON.stringify(byHash)));
    const object = new Uint8Array(iv.byteLength + cipher.byteLength);
    object.set(iv);
    object.set(new Uint8Array(cipher), iv.byteLength);
    const stored = await env.STRINGS_BUCKET.put(key, object, { httpMetadata: { contentType: 'application/octet-stream' } });
    return stored ? revision : '';
  } catch {
    return '';
  }
}

export async function readReviewHintIndex(env, hashes, pendingIds) {
  if (!env.ADMIN_TOKEN) return null;
  const bucket = env.STRINGS_BUCKET;
  try {
    const published = await bucket.head('community/community.json');
    const revision = published?.customMetadata?.reviewHints;
    const key = indexKey(revision);
    if (!key) return null;
    const index = await bucket.get(key);
    if (!index) return null;
    const bytes = new Uint8Array(await new Response(index.body).arrayBuffer());
    const decoded = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(revision),
    }, await reviewKey(env.ADMIN_TOKEN), bytes.slice(12));
    const byHash = JSON.parse(new TextDecoder().decode(decoded));
    const candidates = [];
    for (const contentHash of hashes) {
      if (!Object.hasOwn(byHash, contentHash)) continue;
      const ids = new Set();
      for (const id of byHash[contentHash]) {
        if (pendingIds.has(id) || ids.has(id)) continue;
        ids.add(id);
        candidates.push({ id, images: [{ contentHash }] });
        if (ids.size === 6) break;
      }
    }
    return candidates;
  } catch {
    // 旧聚合、换口令或索引损坏时，调用方仍可查原有记录。
    return null;
  }
}

export async function removeReviewHintIndex(bucket, revision) {
  const key = indexKey(revision);
  if (key) try { await bucket.delete(key); }
  catch { console.warn(JSON.stringify({ event: 'community_review_hints_cleanup_failed' })); }
}

import { fetchDataJsonResult, getDataSource } from '../data-source.js';
import { normalizeSearchMatchText } from './search.js';
import { recordSiteEvent } from './site-analytics.js';
import { state } from './state.js';
import { loadCommunityZh } from './community-tag-zh.js';

const ROOT = 'tag_zh/search-v1';
const HAN = /[\u3005\u3007\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u;
const BUCKETS = 64;
const COMMUNITY = 'community';
const DOWNLOAD_MS = 8000;
const QUEUE_MS = 12000;
const RETRY_MS = 10000;
const MAX_REQUESTS = 4;

let cachedRelease;
const buckets = new Map();
const queue = [];
let activeRequests = 0;

// CRC32 over UTF-8, identical to the build tool.
export function searchZhBucket(term) {
  let crc = -1;
  for (const byte of new TextEncoder().encode(term)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ((crc ^ -1) & (BUCKETS - 1)).toString(16).padStart(2, '0');
}

function isMissing(error, source) {
  // A v2 object returning HTTP 404 is a failed download, not a missing manifest entry.
  return error.code === 'missing_logical_file' || (!source.v2 && error.status === 404);
}

async function readBucket(bucket, source, signal) {
  let result;
  try {
    result = await fetchDataJsonResult(`${ROOT}/${bucket}.json`, { signal, priority: 'high' });
  } catch (error) {
    if (!isMissing(error, source)) throw error;
    // Old releases lack the marker too. A missing shard in a new release is retryable.
    try {
      await fetchDataJsonResult(`${ROOT}/meta.json`, { signal });
    } catch (markerError) {
      if (isMissing(markerError, source)) return null;
      throw markerError;
    }
    throw error;
  }
  const { data, release } = result;
  if (release !== source.release || data?.schema !== 1 || data.bucket !== bucket
      || !data.terms || typeof data.terms !== 'object' || Array.isArray(data.terms)) {
    throw new Error('Invalid Chinese search shard');
  }
  for (const originals of Object.values(data.terms)) {
    if (!Array.isArray(originals) || !originals.length
        || originals.some(tag => typeof tag !== 'string' || !tag.trim())) {
      throw new Error('Invalid Chinese search mapping');
    }
  }
  return data.terms;
}

// 绘集分片只有几百 KB，整份反查即可，不另建一套搜索分片。规则同 build_tag_zh.py 的 search_translation_key。
async function readCommunity() {
  const shard = await loadCommunityZh();
  if (!shard) return null;
  const terms = Object.create(null);
  for (const via of ['m', 'd', 'a']) {
    for (const [tag, zh] of Object.entries(shard[via] || {})) {
      const key = normalizeSearchMatchText(zh).replace(/\s+/g, ' ');
      if (HAN.test(key)) (terms[key] ??= []).push(tag);
    }
  }
  return terms;
}

function includesCommunity() {
  return state.codex?.id === COMMUNITY || Boolean(state.codex?.view);
}

function drainQueue() {
  while (activeRequests < MAX_REQUESTS && queue.length) {
    const request = queue.shift();
    if (request.signal.aborted) continue;
    activeRequests++;
    request.run().finally(() => {
      activeRequests--;
      drainQueue();
    });
  }
}

function loadBucket(bucket, source) {
  const record = { status: 'loading', terms: null, pending: null };
  const controller = new AbortController();
  record.pending = new Promise(resolve => {
    const finish = (status, terms = null, reason = 'read') => {
      if (record.status !== 'loading') return;
      record.status = status;
      record.terms = terms;
      if (status === 'failed') {
        record.retryAt = Date.now() + RETRY_MS;
        recordSiteEvent('diag1', 'search.zh_' + reason);
      }
      clearTimeout(deadline);
      resolve();
    };
    // 入队不消耗下载时间。两段都有上限，避免快速改词时被已过时的请求一直堵住。
    const expire = reason => {
      finish('failed', null, reason);
      controller.abort();
    };
    let deadline = setTimeout(() => expire('queue'), QUEUE_MS);
    queue.push({
      signal: controller.signal,
      run: async () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => expire('timeout'), DOWNLOAD_MS);
        try {
          const terms = bucket === COMMUNITY ? await readCommunity()
            : await readBucket(bucket, source, controller.signal);
          if (!controller.signal.aborted) finish(terms === null ? 'unavailable' : 'ready', terms);
        } catch {
          if (!controller.signal.aborted) finish('failed');
        }
      },
    });
    drainQueue();
  });
  buckets.set(bucket, record);
  return record;
}

export function prepareSearchZh(plan, { retry = false, inputAt = 0 } = {}) {
  if (plan.hasErrors) return null;
  const chinese = plan.positiveTerms.filter(term => HAN.test(term));
  if (!chinese.length) return null;
  const source = getDataSource();
  if (source.release !== cachedRelease) {
    cachedRelease = source.release;
    buckets.clear();
  }
  const translated = new Map();
  const pending = new Set();
  let failed = false;
  const community = includesCommunity() ? [COMMUNITY] : [];
  for (const term of chinese) {
    const originals = new Set();
    for (const bucket of [searchZhBucket(term), ...community]) {
      let record = buckets.get(bucket);
      // 只让下一次用户搜索或显式重试重开失败片。分批补书和译名回调不能形成自重试循环。
      if (!record || (record.status === 'failed' && (retry || inputAt >= record.retryAt))) {
        record = loadBucket(bucket, source);
      }
      if (record.status === 'loading') pending.add(record.pending);
      if (record.status === 'failed') failed = true;
      if (record.terms && Object.hasOwn(record.terms, term)) {
        for (const tag of record.terms[term]) originals.add(normalizeSearchMatchText(tag));
      }
    }
    originals.delete('');
    if (originals.size) translated.set(term, [...originals]);
  }
  return { translated, failed, pending: pending.size ? Promise.all(pending) : null };
}

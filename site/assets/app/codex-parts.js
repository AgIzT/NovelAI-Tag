/* 只读当前 v2 发布里的公共分片。每片覆盖整本的一组词条，请求不带收藏键。
   生成端和读取端共用分组算法。改算法时须换文件名中的版本，旧包仍走整本。 */
import { getDataSource, releaseFileInfo, hasReleaseFile, fetchDataJsonResult } from '../data-source.js';
import { normalizeCodex, releaseMeta } from './data.js';
import { waitForConsumer } from './view-work.js';

export const bookPartCount = size => size >= 12 * 1024 * 1024 ? 32 : 16;
export function bookPart(id, count) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash, 31) + id.charCodeAt(i) | 0;
  return (hash ^ (hash >>> 16)) & (count - 1);
}
export const bookPartPath = (id, part) => `heads/${id}.p1-${part}.json`;

// 每本只记最近一次成功核对的少量词条。重试失败来源时其余书不重下，不向整本缓存写残缺数据。
const recent = new WeakMap();
const inFlight = new WeakMap();

export async function readBookSelection(meta, wanted, signal) {
  const source = getDataSource();
  if (!source.v2 || meta.dataUrl || meta.id === 'community' || !wanted.size || wanted.size > 8) return null;
  signal?.throwIfAborted();
  const last = recent.get(meta);
  if (last?.release === source.release && last.codex.entries.length === wanted.size
      && last.codex.entries.every(entry => wanted.has(entry.id))) return last.codex;

  // 收藏墙与中转站可以同时打开。相同版本、来源和目标合并读取，最后一方离开才中止。
  const ids = [...wanted.keys()].sort();
  const key = JSON.stringify([source.release, ids]);
  let requests = inFlight.get(meta);
  if (!requests) inFlight.set(meta, requests = new Map());
  let request = requests.get(key);
  const clear = () => { if (requests.get(key) === request) requests.delete(key); };
  if (!request) {
    request = { controller: new AbortController(), consumers: 0, settled: false };
    requests.set(key, request);
    request.promise = loadSelection(meta, new Set(ids), source, request.controller.signal).finally(() => {
      request.settled = true;
      clear();
    });
  }
  return waitForConsumer(request.promise, request, signal, clear);
}

async function loadSelection(meta, wanted, source, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const options = { signal: controller.signal };
  let timeout;
  try {
    const key = meta.id + '.json';
    const whole = await releaseFileInfo(key, options);
    if (!whole) return null;
    const count = bookPartCount(whole.size);
    const parts = [...new Set([...wanted.keys()].map(id => bookPart(id, count)))];
    if (parts.length > 4) return null;
    const paths = parts.map(part => bookPartPath(meta.id, part));
    if (!(await Promise.all(paths.map(path => hasReleaseFile(path, options)))).every(Boolean)) return null;
    signal?.throwIfAborted();
    // 分片卡住仍给整本回退留出时间。任一片缺失、损坏、版本不符，都不拼接两条路径。
    timeout = setTimeout(cancel, 30000);
    const files = await Promise.all(paths.map(path => fetchDataJsonResult(path, options)));
    signal?.throwIfAborted();
    const first = files[0].data;
    if (first?.book?.id !== meta.id || !Array.isArray(first.book.tree)) return null;
    const rows = [];
    const found = new Set();
    for (const [index, { release, data }] of files.entries()) {
      if (release !== source.release || data?.id !== meta.id || data.partSchema !== 1
          || data.part !== parts[index] || data.source?.[key] !== whole.sha256 || !Array.isArray(data.rows)) return null;
      for (const [position, entry] of data.rows) {
        if (!wanted.has(entry.id)) continue;
        if (!Number.isSafeInteger(position) || position < 0 || found.has(entry.id) || bookPart(entry.id, count) !== data.part) return null;
        found.add(entry.id);
        rows.push([position, entry]);
      }
    }
    if (found.size !== wanted.size) return null;
    rows.sort((a, b) => a[0] - b[0]);
    const codex = normalizeCodex({ ...first.book, entries: rows.map(row => row[1]) }, releaseMeta(meta, files[0]));
    recent.set(meta, { release: source.release, codex });
    return codex;
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}

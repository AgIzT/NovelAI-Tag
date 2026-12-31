import { createAtlasDataReader, normalizedDataPrefix } from './_atlas_data.js';
import { shareBucketId, validBucketMeta } from './_share.js';

// 只缓存从不可变公开索引提取的编号和分片信息，不跨请求保存 R2 对象、Promise 或来包。
const catalogs = new WeakMap();
const MAX_SHARDS = 96;
const MAX_SHARD_IDS = 2048;
const full = item => item?.shareable === true && !item.titleOnly;
const record = item => item && typeof item === 'object' && !Array.isArray(item);

async function catalogFor(bucket, prefix, release, read) {
  const old = catalogs.get(bucket);
  if (old?.release === release && old.prefix === prefix) return old;
  const [books, index] = await Promise.all([read('codexes.json'), read('share-index.json')]);
  if (!Array.isArray(books) || index?.schema !== 1 || !record(index.codexes)) throw new Error('Card index unavailable');
  const allowed = new Set();
  for (const book of books) {
    if (!book?.id || book.dataUrl || book.nsfw != null && book.nsfw !== false) continue;
    const info = Object.hasOwn(index.codexes, book.id) && index.codexes[book.id];
    if (info?.id === book.id && full(info)) allowed.add(book.id);
  }
  const result = { prefix, release, allowed, books: new Map(), shards: new Map() };
  catalogs.set(bucket, result);
  return result;
}

function publicIds(data) {
  if (!record(data.entries)) throw new Error('Card entries unavailable');
  const keys = Object.keys(data.entries);
  if (keys.length > MAX_SHARD_IDS) throw new Error('Card shard too large');
  // 旧分享键也可能借出卡片，只认编号与原词条一致的当前条目。
  return new Set(keys.filter(id => full(data.entries[id]) && data.entries[id].id === id));
}

async function bookFor(catalog, book, read) {
  if (catalog.books.has(book)) return catalog.books.get(book);
  const data = await read('share/' + book + '.json');
  if (data?.id !== book || !full(data)) return null;
  let info;
  if (data.schema === 1 && data.buckets === undefined) info = { ids: publicIds(data) };
  else if (data.schema === 2 && validBucketMeta(data)) info = { buckets: data.buckets, keys: new Set(data.bucketIds) };
  else return null;
  catalog.books.set(book, info);
  return info;
}

async function bucketIds(catalog, book, shard, read) {
  const key = book + '/' + shard;
  if (catalog.shards.has(key)) return catalog.shards.get(key);
  const data = await read('share/' + key + '.json');
  if (data?.schema !== 2 || data.id !== book || data.bucket !== shard || !full(data)) return new Set();
  const ids = publicIds(data);
  if (catalog.shards.size >= MAX_SHARDS) catalog.shards.delete(catalog.shards.keys().next().value);
  catalog.shards.set(key, ids);
  return ids;
}

export async function publicCardRows(env, release, rows) {
  const bucket = env.ATLAS_DATA_BUCKET;
  const prefix = normalizedDataPrefix(env);
  const reader = createAtlasDataReader(bucket, prefix);
  // 每批重新锁定当前发布。旧标签页、回滚、切版或读失败都不能降级到其他版本。
  const current = await reader.pointer('v2/current.json');
  if (current.release !== release) return [];
  const read = async path => {
    const manifest = await reader.manifest(release);
    if (!Object.hasOwn(manifest.files, path) || manifest.files[path].size > 512 * 1024) throw new Error('Card index out of bounds');
    return reader.json(release, path);
  };
  const catalog = await catalogFor(bucket, prefix, release, read);
  const books = new Map(), shards = new Map();
  const checked = await Promise.all(rows.map(async row => {
    const [book, entry] = row;
    if (!catalog.allowed.has(book)) return null;
    if (!books.has(book)) books.set(book, bookFor(catalog, book, read));
    const info = await books.get(book);
    if (!info) return null;
    if (info.ids) return info.ids.has(entry) ? row : null;
    const shard = await shareBucketId(entry, info.buckets);
    if (!info.keys.has(shard)) return null;
    const key = book + '/' + shard;
    if (!shards.has(key)) shards.set(key, bucketIds(catalog, book, shard, read));
    return (await shards.get(key)).has(entry) ? row : null;
  }));
  return checked.filter(Boolean);
}

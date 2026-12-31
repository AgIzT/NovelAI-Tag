import { readZhShard } from '../_zh-words.js';

// 绘集的译名分片，格式同各书的 tag_zh/<id>.json。没有分片或已关闭展示时返回空表，前端照常显示原文。
const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' };

export async function onRequestGet({ request, env }) {
  const shard = env.STRINGS_BUCKET && await readZhShard(env);
  if (!shard) return new Response('{"schema":1,"m":{},"d":{},"a":{}}', { headers });
  const etag = `"${shard.etag}"`;
  const known = (request.headers.get('if-none-match') || '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
  return known.includes(etag) ? new Response(null, { status: 304, headers: { ...headers, etag } })
    : new Response(shard.body, { headers: { ...headers, etag } });
}

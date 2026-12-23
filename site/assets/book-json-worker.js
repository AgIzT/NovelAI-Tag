import { readV2Json } from './data-release.js';

/* 校验和解析都在独立线程中完成。一次只让一批词条在消息队列里，
   避免大量反序列化任务连在一起，单个都很短却让浏览器来不及绘制。 */
let received;
self.onmessage = async ({ data }) => {
  if (data === 'next') {
    received?.();
    return;
  }
  const { manifest, logical, bytes } = data;
  let book;
  try {
    book = await readV2Json(manifest, logical, () => bytes);
  } catch {
    self.postMessage(null);
    return;
  }
  const entries = Array.isArray(book?.entries) ? book.entries : [];
  const total = entries.length;
  if (total) book.entries = [];
  // 长提示词图包单条体积更大，按平均字节数缩小批次。
  const step = Math.max(1, Math.min(512, Math.floor(total * 512 * 1024 / bytes.length)));
  for (let i = 0; i < total; i += step) {
    const ack = new Promise(resolve => { received = resolve; });
    self.postMessage(entries.slice(i, i + step));
    await ack;
  }
  self.postMessage({ book, total });
};

import { uiServiceMessage } from '../app/ui-service-message.js';
import { t as uiText, uiMsg } from '../app/ui-language.js';
// 投稿图片逐张上传。先登记这篇有哪些图，再一个文件一个请求地传；断了以后再提交，只传还没传好的。
import { submissionBody } from './compose-core.js';
import { sniffImageKind } from './params-core.js';
import { SUBMISSION_LIMITS } from './submission-limits.js';

const ENDPOINT = '/api/submit-upload';
const CONCURRENCY = 2;
const RETRY_DELAYS = [1000, 3000];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function describe(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return { size: bytes.byteLength, ext: sniffImageKind(bytes), sha256: Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') };
}

// 超过单张上限时返回提示，没超返回空字符串。
export function oversizeMessage(file) {
  const mb = bytes => bytes / 1024 / 1024;
  return file.size > SUBMISSION_LIMITS.origBytes
    ? uiMsg('「{0}」有 {1} MB，单张最多 {2} MB，换一张或压缩后再选', file.name, Math.ceil(mb(file.size)), mb(SUBMISSION_LIMITS.origBytes)) : '';
}

// 选图时算好大小和摘要，提交时不用再读一遍文件。
export async function describeUpload(file, preview) {
  const parts = { preview: await describe(preview), original: await describe(file) };
  if (!parts.original.ext) throw new Error(uiMsg('「{0}」不是有效的 JPEG、PNG 或 WebP 图片，换一张再选', file.name));
  return parts;
}

// 提交时只带文字。图片位置放空文件，字段和逐图信息仍由 submissionBody 一处生成。
export function uploadedBody(group, details) {
  const empty = new File([''], '1.png', { type: 'image/png' });
  const body = submissionBody(group.map(item => ({ ...item, blob: empty, file: empty })), details);
  body.delete('images');
  body.delete('originals');
  body.set('uploaded', '1');
  return body;
}

async function send(request, retryLabel) {
  let response;
  try { response = await request(); } catch { return { retry: true, error: uiMsg('网络中断了，点「{0}」接着传', retryLabel) }; }
  const data = await response.json().catch(() => ({}));
  if (response.ok && data.ok) return { data };
  if (data.code === 'UPLOAD_EXPIRED') return { retry: false, error: uiMsg('这次上传已失效，点「{0}」重新上传', retryLabel) };
  return { retry: response.status >= 500 || response.status === 408, error: uiServiceMessage(data.error) || uiMsg('图片没传成功，点「{0}」接着传', retryLabel) };
}

async function sendWithRetry(request, retryLabel, beforeSend) {
  for (let attempt = 0; ; attempt++) {
    beforeSend?.();
    const result = await send(request, retryLabel);
    if (result.data) return result.data;
    if (!result.retry || attempt >= RETRY_DELAYS.length) throw new Error(result.error);
    await wait(RETRY_DELAYS[attempt]);
  }
}

// 传完一篇的所有图。onProgress(已传好的张数, 总张数)。
// check(today)：登记之后、传图之前调用，today 是当天的 { count, limit, remaining }，抛错就不传。
export async function uploadImages(group, { requestKey, expectedUserId, editing = false, beforeSend,
  retryLabel = editing ? uiText('保存修改') : uiText('提交投稿'), onProgress = () => {}, check = () => {} }) {
  const headers = { 'Idempotency-Key': requestKey, ...(editing && { 'X-Upload-Mode': 'edit' }) };
  const started = await sendWithRetry(() => fetch(ENDPOINT, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...(expectedUserId !== undefined && { expectedUserId }), images: group.map(item => item.upload) }),
  }), retryLabel, beforeSend);
  if (started.submitted) return;
  if (started.today) check(started.today);
  const left = group.map((_, index) => started.missing.filter(part => part.startsWith(index + '.')).length);
  const report = () => onProgress(left.filter(count => !count).length, group.length);
  report();
  const queue = started.missing.slice();
  let failed = null;
  async function work() {
    while (queue.length && !failed) {
      const part = queue.shift();
      const [index, kind] = part.split('.');
      const item = group[index];
      try {
        await sendWithRetry(() => fetch(ENDPOINT, {
          method: 'PUT', headers: { ...headers, 'X-Upload-Part': part }, body: kind === 'original' ? item.file : item.blob,
        }), retryLabel, beforeSend);
        left[index] -= 1;
        report();
      } catch (error) { failed ||= error; }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  if (failed) throw failed;
}

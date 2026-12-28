import { t as uiText, uiMsg } from '../app/ui-language.js';
// 选图、拖入和粘贴共用一个队列，按用户的选择顺序读参数、压缩并计算上传清单。
import { readImageParams } from './png-metadata.js';
import { encodeSubmissionPreview, imageDraft } from './compose-core.js';
import { SUBMISSION_LIMITS } from './submission-limits.js';
import { describeUpload, oversizeMessage } from './upload-client.js';

export function createImageQueue(p, prepare = prepareImage) {
  let tail = Promise.resolve();
  return function addFiles(list, { replace } = {}) {
    if (p.fixed || p.removing || p.pending) return Promise.resolve();
    const batch = Array.from(list || []), generation = p.generation, problems = [];
    const active = () => generation === p.generation;
    const refuse = message => { problems.push(message); p.error = problems.join('；'); };
    p.parsing++;
    const job = tail.then(async () => {
      for (const file of batch) {
        if (!active()) break;
        if (replace == null && p.files.length >= SUBMISSION_LIMITS.imageCount) {
          refuse((uiText('图片最多') + ' ') + SUBMISSION_LIMITS.imageCount + (' ' + uiText('张')));
          break;
        }
        if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '') && !/\.(png|jpe?g|webp)$/i.test(file.name || '')) {
          refuse(uiText('请选择 PNG、JPEG 或 WebP 图片'));
          continue;
        }
        const oversize = oversizeMessage(file);
        if (oversize) { refuse(oversize); continue; }
        try {
          const data = await prepare(file, active);
          if (!active() || !data) break;
          const item = { ...imageDraft(file, data.detected, p.context), ...data, file, url: URL.createObjectURL(data.blob) };
          if (!p.files.length) {
            p.shared = { title: item.title, category: item.category };
            p.negativeOpen = Boolean(p.context.prompt && p.context.prompt !== item.prompt);
          }
          if (p.editing) {
            item.editableModel = true;
            p.consent = false;
            if (replace != null) {
              const prior = p.files[replace];
              if (prior.url?.startsWith('blob:')) URL.revokeObjectURL(prior.url);
              p.files.splice(replace, 1, item);
              p.activeIndex = replace;
            } else {
              p.files.push(item);
              p.activeIndex = p.files.length - 1;
            }
          } else p.files.push(item);
          p.error = problems.join('；');
        } catch (error) {
          if (active()) refuse(error.message || uiText('图片处理失败'));
        }
      }
    });
    tail = job.catch(() => {});
    return job.finally(() => { p.parsing--; });
  };
}

async function prepareImage(file, active) {
  const detected = await readImageParams(file);
  if (!active()) return;
  const compressed = await compressImage(file);
  if (!active()) return;
  const upload = await describeUpload(file, compressed.blob);
  return { ...compressed, upload, detected };
}

async function compressImage(file) {
  const max = 1100;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(uiMsg('无法读取图片：{0}，改选 JPEG、PNG 或 WebP 文件', file.name || ''));
  }

  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  const scale = Math.min(1, max / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
  } finally { bitmap.close?.(); }

  const blob = await encodeSubmissionPreview(canvas);
  if (!blob) throw new Error(uiText('图片压缩失败，改选其他图片'));
  if (blob.size > SUBMISSION_LIMITS.previewBytes) throw new Error(uiMsg('图片压缩后仍超过 {0} MB，移除这张图或换用尺寸较小的图片', Math.round(SUBMISSION_LIMITS.previewBytes / 1024 / 1024)));
  // 本机管理凭据只留小缩略图，不依赖待审图片的临时地址。
  let receiptThumbnail = '';
  if (canvas.toDataURL) {
    try {
      const tiny = document.createElement('canvas');
      const ratio = Math.min(1, 120 / Math.max(width, height));
      tiny.width = Math.max(1, Math.round(width * ratio));
      tiny.height = Math.max(1, Math.round(height * ratio));
      tiny.getContext('2d').drawImage(canvas, 0, 0, tiny.width, tiny.height);
      const jpeg = tiny.toDataURL('image/jpeg', .66);
      if (jpeg.length <= 24000) receiptThumbnail = jpeg;
    } catch { /* 缩略图失败不影响管理凭据。 */ }
  }
  return { blob, width: sourceWidth, height: sourceHeight, receiptThumbnail };
}

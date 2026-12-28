import { t as uiText } from '../app/ui-language.js';
// 浏览器端图片参数读取：文本块/EXIF 直接走共享核心，PNG 无文本命中时再走隐写通道
//（隐写要全图像素，canvas 解码有成本，故放最后且只对 PNG 做）。核心口径见 params-core.js。
import { extractTextParams, readPngSize, readStealthParams, sniffImageKind } from './params-core.js';

const MAX_STEALTH_PIXELS = 32 * 1024 * 1024; // 超大图跳过隐写扫描，防卡顿

async function imagePixels(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  const width = bitmap.width;
  const height = bitmap.height;
  if (!(width > 0 && height > 0) || width * height > MAX_STEALTH_PIXELS) {
    bitmap.close?.();
    return null;
  }
  try {
    let canvas;
    if (typeof OffscreenCanvas === 'function') {
      canvas = new OffscreenCanvas(width, height);
    } else {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, width, height);
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}

// 审核时只有整张 PNG 复检完成且没有检出，才可移除隐写标注。读不到、超限或解码不完整时保留原值。
export async function inspectImageParams(file, { strict = true } = {}) {
  const incomplete = { status: 'incomplete' };
  try {
    const buffer = await file.arrayBuffer();
    const kind = sniffImageKind(new Uint8Array(buffer));
    if (!kind) return incomplete;
    const fromText = await extractTextParams(buffer, { strict }).catch(error => {
      if (strict) throw error;
      return null;
    });
    if (fromText) return { status: 'found', params: fromText };
    if (kind !== 'png') return incomplete;
    const size = readPngSize(buffer);
    if (strict && (!size || size.width * size.height > MAX_STEALTH_PIXELS)) return incomplete;
    const pixels = await imagePixels(file);
    if (!pixels || (strict && (pixels.width !== size.width || pixels.height !== size.height
      || pixels.data?.length !== size.width * size.height * 4))) return incomplete;
    const params = await readStealthParams(pixels, { strict });
    return params ? { status: 'found', params } : { status: 'empty' };
  } catch {
    return incomplete;
  }
}

// 投稿沿用原来的宽松识别，返回 { prompt, negative, source, via } 或 null。
export async function readImageParams(file, { strict = false } = {}) {
  const result = await inspectImageParams(file, { strict });
  if (strict && result.status === 'incomplete') throw Error(uiText('复检未完成，已保留原图标注'));
  return result.params || null;
}

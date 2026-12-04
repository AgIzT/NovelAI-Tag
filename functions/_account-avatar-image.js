const SIDE = 256;
export const AVATAR_BYTES = 72 * 1024;

function fourCC(bytes, offset) {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

// Chromium 会为 Canvas 补写 ICC。接受它的编码结构，保存时丢弃 ICC；拒绝动画、EXIF 和 XMP。
function isWebp(bytes, view, omit) {
  if (bytes.length < 25 || fourCC(bytes, 0) !== 'RIFF' || fourCC(bytes, 8) !== 'WEBP'
      || view.getUint32(4, true) !== bytes.length - 8) return false;
  let offset = 12;
  if (fourCC(bytes, offset) === 'VP8X') {
    if (view.getUint32(16, true) !== 10 || bytes.length < 38 || (bytes[20] & ~0x30)
        || view.getUint32(20, true) !== bytes[20]
        || view.getUint16(24, true) !== 255 || bytes[26]
        || view.getUint16(27, true) !== 255 || bytes[29]) return false;
    offset = 30;
    if (bytes[20] & 0x20) {
      if (fourCC(bytes, offset) !== 'ICCP') return false;
      const length = view.getUint32(offset + 4, true);
      const end = offset + 8 + length + (length % 2);
      if (!length || end + 8 > bytes.length) return false;
      omit.push([offset, end]);
      offset = end;
    }
    if (fourCC(bytes, offset) === 'ALPH') {
      const length = view.getUint32(offset + 4, true);
      if (!(bytes[20] & 0x10) || !length) return false;
      offset += 8 + length + (length % 2);
    }
  }
  if (offset + 13 > bytes.length) return false;
  const length = view.getUint32(offset + 4, true);
  const start = offset + 8;
  if (start + length + (length % 2) !== bytes.length) return false;
  if (fourCC(bytes, offset) === 'VP8L') {
    const sizeBits = view.getUint32(start + 1, true);
    return length > 5 && bytes[start] === 0x2f && (sizeBits & 0x3fff) === SIDE - 1
      && ((sizeBits >>> 14) & 0x3fff) === SIDE - 1 && (sizeBits >>> 29) === 0;
  }
  return fourCC(bytes, offset) === 'VP8 ' && length > 10 && !(bytes[start] & 1)
    && bytes[start + 3] === 0x9d && bytes[start + 4] === 1 && bytes[start + 5] === 0x2a
    && (view.getUint16(start + 6, true) & 0x3fff) === SIDE
    && (view.getUint16(start + 8, true) & 0x3fff) === SIDE;
}

function isJpeg(bytes, view, omit) {
  if (bytes.length < 14 || view.getUint16(0) !== 0xffd8) return false;
  let foundFrame = false;
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset] !== 0xff) return false;
    const marker = bytes[offset + 1];
    const length = view.getUint16(offset + 2);
    const next = offset + 2 + length;
    if (length < 2 || next > bytes.length) return false;
    if (marker === 0xc0) {
      if (foundFrame || length < 11 || bytes[offset + 4] !== 8
          || view.getUint16(offset + 5) !== SIDE || view.getUint16(offset + 7) !== SIDE) return false;
      foundFrame = true;
    } else if (marker === 0xda) {
      if (!foundFrame || length < 6 || next >= bytes.length - 2) return false;
      // Canvas 输出单扫描基线 JPEG。扫描中只允许转义字节、重启标记和最后的 EOI。
      for (let i = next; i + 1 < bytes.length; i++) {
        if (bytes[i] !== 0xff) continue;
        const code = bytes[++i];
        if (code === 0xd9) return i === bytes.length - 1;
        if (code !== 0 && (code < 0xd0 || code > 0xd7)) return false;
      }
      return false;
    } else if (marker === 0xe0) {
      if (length !== 16 || fourCC(bytes, offset + 4) !== 'JFIF' || bytes[offset + 8] !== 0
          || bytes[offset + 16] || bytes[offset + 17]) return false;
    } else if (marker === 0xe2 && length >= 16
        && String.fromCharCode(...bytes.subarray(offset + 4, offset + 16)) === 'ICC_PROFILE\0') {
      omit.push([offset, next]);
    } else if (marker !== 0xdb && marker !== 0xc4 && marker !== 0xdd) return false;
    offset = next;
  }
  return false;
}

export function readAvatarImage(bytes) {
  if (!bytes.length || bytes.length > AVATAR_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const omit = [];
  const webp = isWebp(bytes, view, omit);
  if (!webp && !isJpeg(bytes, view, omit)) return null;
  const mime = webp ? 'image/webp' : 'image/jpeg';
  if (!omit.length) return { bytes, mime };
  const removed = omit.reduce((sum, [start, end]) => sum + end - start, 0);
  const clean = new Uint8Array(bytes.length - removed);
  let read = 0;
  let write = 0;
  for (const [start, end] of omit) {
    clean.set(bytes.subarray(read, start), write);
    write += start - read;
    read = end;
  }
  clean.set(bytes.subarray(read), write);
  if (webp) {
    new DataView(clean.buffer).setUint32(4, clean.length - 8, true);
    clean[20] &= ~0x20;
  }
  return { bytes: clean, mime };
}

'use strict';

import { extractTextParams, readPngSize, sniffImageKind } from './_params_core.js';

// 边传边读生成参数：原图最大 50 MB，Worker 内存只有 128 MB，不能整张读进来。
// 图片流过时跳过像素数据，只留文件头、文本块和 EXIF，拼成一张没有像素的小图交给 extractTextParams，
// 识别规则只有 _params_core.js 一份。

// 留下来的块合计上限；真实生成参数远小于它，超出的块跳过。
const KEEP_BYTES = 8 * 1024 * 1024;
const PNG_KEEP = new Set(['IHDR', 'tEXt', 'zTXt', 'iTXt', 'eXIf']);

export class ImageStreamError extends Error {}

const ascii = (bytes, from, length) => String.fromCharCode(...bytes.subarray(from, from + length));
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export class ParamsScanner {
  constructor() {
    this.kind = null;
    this.size = 0;
    this.kept = [];
    this.budget = KEEP_BYTES;
    this.finished = false;
    this.error = null;
    this.read(12, head => this.start(head));
  }

  // 接下来要 length 个字节，够了就交给 next。
  read(length, next) { this.need = length; this.got = 0; this.buffer = new Uint8Array(length); this.next = next; }
  skip(length, next) { this.need = length; this.got = 0; this.buffer = null; this.next = next; }
  stop() { this.finished = true; this.buffer = null; }

  push(chunk) {
    this.size += chunk.byteLength;
    let offset = 0;
    while (!this.finished && (offset < chunk.byteLength || this.got === this.need)) {
      const take = Math.min(this.need - this.got, chunk.byteLength - offset);
      if (this.buffer && take) this.buffer.set(chunk.subarray(offset, offset + take), this.got);
      this.got += take;
      offset += take;
      if (this.got < this.need) return;
      this.next(this.buffer);
    }
  }

  // 整块（块头 + 内容）留下。超出合计上限的当作没有。
  keep(head, length, next) {
    if (head.byteLength + length > this.budget) { this.skip(length, next); return; }
    this.budget -= head.byteLength + length;
    this.read(length, body => { this.kept.push(head, body); next(); });
  }

  start(head) {
    this.kind = sniffImageKind(head);
    if (!this.kind) throw new ImageStreamError('not an image');
    if (this.kind === 'webp') { this.kept.push(head); this.webpChunk(); return; }
    // PNG 签名 8 字节、JPEG 开头 2 字节，多读的几个字节属于第一个块，还给后面。
    const used = this.kind === 'png' ? 8 : 2;
    this.kept.push(head.slice(0, used));
    if (this.kind === 'png') this.pngChunk(); else this.jpegSegment();
    const rest = head.slice(used);
    this.size -= rest.byteLength;
    this.push(rest);
  }

  pngChunk() {
    this.read(8, head => {
      const type = ascii(head, 4, 4);
      if (type === 'IEND') { this.stop(); return; }
      const length = view(head).getUint32(0, false) + 4; // 内容 + CRC
      if (PNG_KEEP.has(type)) this.keep(head, length, () => this.pngChunk());
      else this.skip(length, () => this.pngChunk());
    });
  }

  jpegSegment() {
    this.read(2, marker => {
      if (marker[0] !== 0xff || marker[1] === 0xda) { this.stop(); return; } // SOS 之后是压缩数据
      if (marker[1] === 0xd8 || marker[1] === 0x01 || (marker[1] >= 0xd0 && marker[1] <= 0xd7)) { this.jpegSegment(); return; }
      this.read(2, sizeBytes => {
        const length = view(sizeBytes).getUint16(0, false) - 2;
        if (length < 0) { this.stop(); return; }
        if (marker[1] !== 0xe1) { this.skip(length, () => this.jpegSegment()); return; }
        const head = new Uint8Array(4);
        head.set(marker);
        head.set(sizeBytes, 2);
        this.keep(head, length, () => this.jpegSegment());
      });
    });
  }

  webpChunk() {
    this.read(8, head => {
      const size = view(head).getUint32(4, true);
      const length = size + (size % 2);
      if (ascii(head, 0, 4) === 'EXIF') this.keep(head, length, () => this.webpChunk());
      else this.skip(length, () => this.webpChunk());
    });
  }

  // { kind, width, height, params }；params 和 extractTextParams 的返回相同，没有就是 null。
  async result() {
    if (!this.kind) throw new ImageStreamError('not an image');
    const bytes = new Uint8Array(await new Blob(this.kept).arrayBuffer());
    const size = this.kind === 'png' ? readPngSize(bytes.buffer) : null;
    const params = await extractTextParams(bytes.buffer).catch(() => null);
    return { kind: this.kind, width: size?.width || 0, height: size?.height || 0, params };
  }
}

// 读完一张已存好的图，只为认参数。
export async function readStreamParams(body) {
  const scanner = new ParamsScanner();
  for (const reader = new Response(body).body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    scanner.push(value);
  }
  return scanner.result();
}

// 一边原样放行、一边扫描。字节数必须正好是 size。
export function scanThrough(stream, size, scanner) {
  const scanned = stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      try {
        if (scanner.size + chunk.byteLength > size) throw new ImageStreamError('body too long');
        scanner.push(chunk);
      } catch (error) {
        scanner.error = error; // 经过 R2 写入后原来的错误可能被换掉，留一份给调用方判断
        throw error;
      }
      controller.enqueue(chunk);
    },
    flush() { if (scanner.size !== size) throw new ImageStreamError('body too short'); },
  }));
  // R2 只收知道长度的流。FixedLengthStream 是 Workers 才有的，Node 测试里直接用扫描后的流。
  return typeof FixedLengthStream === 'function' ? scanned.pipeThrough(new FixedLengthStream(size)) : scanned;
}

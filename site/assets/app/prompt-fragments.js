import { tagZhKey, splitPromptPieces } from './tag-zh-core.js';

/* 展示片段与可复制片段分开：每个 raw 都含完整的外层权重。
   不猜测调度、交替或损坏语法；保留已确认的前段，不能安全拆开的尾段作为整体。 */
const OPEN = { '{': '}', '[': ']', '(': ')' };
const CLOSE = new Set(Object.values(OPEN));
const NUMBER_OPEN = /^-?(?:\d+(?:\.\d+)?|\.\d+)::/;
const SEPARATOR = /[,，\r\n]/;

function scan(value, marks, offset = 0) {
  const source = String(value ?? '');
  const stack = [];
  const pieces = [];
  let start = 0;
  let invalid = false;
  let nestedNumeric = false;
  let quote = false;
  let boundary = true;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (marks && !invalid && !quote && !stack.length && marks.cuts.has(offset + i)) {
      const raw = source.slice(start, i).trim();
      if (raw) pieces.push(raw);
      start = i;
      boundary = true;
    }
    if (ch === '\\') { i += 1; boundary = false; continue; }
    if (ch === '"') { quote = !quote; boundary = false; continue; }
    if (quote) continue;
    const numeric = boundary ? source.slice(i).match(NUMBER_OPEN) : null;
    if (numeric) {
      if (stack.includes('::')) nestedNumeric = true;
      stack.push('::');
      i += numeric[0].length - 1;
      boundary = true;
      continue;
    }
    if (source.slice(i, i + 2) === '::') {
      if (stack.at(-1) !== '::') invalid = true;
      else stack.pop();
      i += 1;
      boundary = false;
      continue;
    }
    if (OPEN[ch]) { stack.push(OPEN[ch]); boundary = true; continue; }
    if (CLOSE.has(ch)) {
      if (stack.at(-1) !== ch) invalid = true;
      else stack.pop();
      boundary = false;
      continue;
    }
    if (SEPARATOR.test(ch)) {
      if (!stack.length && !invalid && !marks?.inside.has(offset + i)) {
        const raw = source.slice(start, i).trim();
        if (raw) pieces.push(raw);
        start = i + 1;
      }
      boundary = true;
    } else if (!/\s/.test(ch)) {
      boundary = false;
    }
  }
  return { pieces, tail: source.slice(start), valid: !invalid && !stack.length && !quote, nestedNumeric };
}

/* 输入框只提交已经结束的顶层片段。未确认尾段和未闭合语法原样保留。 */
export function splitDraft(value) {
  const result = scan(value);
  return { committed: result.pieces, tail: result.tail };
}

/* 找出覆盖整段的单层括号；词名内部的括号不会被当作权重拆开。 */
function outerBracket(raw) {
  const close = OPEN[raw[0]];
  if (!close || raw.at(-1) !== close) return null;
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\') { i += 1; continue; }
    if (raw[i] === raw[0]) depth += 1;
    if (raw[i] === close) depth -= 1;
    if (!depth && i < raw.length - 1) return null;
  }
  if (depth) return null;
  return { open: raw[0], close, body: raw.slice(1, -1) };
}

function flatten(raw, wrap = text => text, depth = 0, marks, offset = 0) {
  const text = raw.trim();
  offset += raw.length - raw.trimStart().length;
  if (!text) return [];
  const whole = (label, start = offset, opaque = true) => ({ raw: wrap(label), label, start, opaque });
  if (depth > 32) return [whole(text)];
  const scanned = scan(text, marks, offset);
  let cursor = 0;
  const child = part => {
    const at = text.indexOf(part, cursor);
    cursor = at + part.length;
    return flatten(part, wrap, depth + 1, marks, offset + at);
  };
  if (!scanned.valid) {
    // scan 只提交首个异常之前、所有权重与引号都闭合的顶层片段。
    // 尾段保持整体，不从错误后的逗号猜测权重范围或修补原文。
    const pieces = scanned.pieces.flatMap(child);
    const tail = scanned.tail.trim();
    if (tail) pieces.push(whole(tail, offset + text.length - tail.length));
    return pieces;
  }
  const parts = [...scanned.pieces, scanned.tail.trim()].filter(Boolean);
  if (!parts.length) return [];
  if (parts.length > 1 || parts[0] !== text) return parts.flatMap(child);
  if (scanned.nestedNumeric) return [whole(text)];

  const numeric = text.match(NUMBER_OPEN);
  if (numeric && text.endsWith('::')) {
    const body = text.slice(numeric[0].length, -2);
    if (body.trim() && scan(body).valid) return flatten(body, part => wrap(`${numeric[0]}${part}::`), depth + 1, marks, offset + numeric[0].length);
  }
  const bracket = outerBracket(text);
  if (bracket) {
    let body = bracket.body;
    let suffix = '';
    if (bracket.open === '(') {
      const weight = body.match(/:\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*$/);
      if (weight) { suffix = weight[0]; body = body.slice(0, -suffix.length); }
    }
    // 冒号调度与竖线交替的含义依赖整组，选择时保持原样。
    if (body.trim() && !/[|:]/.test(body.replace(/-?(?:\d+(?:\.\d+)?|\.\d+)::|::/g, ''))) {
      return flatten(body, part => wrap(`${bracket.open}${part}${suffix}${bracket.close}`), depth + 1, marks, offset + 1);
    }
  }
  const opaque = /[{}\[\]()|]/.test(text) || text.includes('::') || text.includes('"');
  return [whole(text, offset, opaque)];
}

// 只向原来的选词扫描器提供边界，嵌套权重、引号和损坏尾段仍由它统一处理。
function selectionMarks(source, ranges) {
  const cuts = new Set(), inside = new Set();
  for (const { start, end } of ranges) {
    cuts.add(start);
    cuts.add(end);
    for (let i = start; i < end; i++) if (SEPARATOR.test(source[i])) inside.add(i);
  }
  return { cuts, inside };
}

export function tokenizePrompt(value, field = null) {
  const source = String(value ?? '');
  const ranges = field?.text === source ? splitPromptPieces(source,field).filter(p=>p.hit) : null;
  const parts = flatten(source, undefined, 0, ranges && selectionMarks(source, ranges));
  let cursor = 0, next = 0;
  return parts.map((piece, index) => {
    const { start } = piece;
    const end = start + piece.label.length;
    const gap = source.slice(cursor, start);
    cursor = end;
    while (ranges?.[next]?.end <= start) next++;
    const range = ranges?.[next];
    const hit = range && range.start <= start && range.end >= end ? range.hit : null;
    // 外层语法不能拆时仍在这个选块里逐处显示中文。只投影既有范围，不修补残缺的语法。
    let group;
    if (!hit && range?.start < end) {
      const shift = piece.raw.indexOf(piece.label) - start;
      group = [];
      for (let j=next; ranges[j]?.start < end; j++) {
        const r = ranges[j];
        // 查词位置可含外面的权重符，选块已把外壳单独保存，只投影相交的正文。
        group.push({ start:Math.max(start,r.start)+shift, end:Math.min(end,r.end)+shift,
          hit:r.hit, sentence:r.sentence, weight:r.weight });
      }
    }
    // 对相邻的句子沿用原分隔符；拆过外壳的权重各自包好，不能拼入残留括号。
    const before = index && /^[\s,，]*$/.test(gap) ? gap : ', ';
    return {
      ...piece, id: 'p'+index, start, end, before, hit, group,
      key: piece.opaque && !hit ? '' : tagZhKey(piece.label),
      negative: hit ? range.weight < 0 : !piece.opaque && /-(?:\d+(?:\.\d+)?|\.\d+)::/.test(piece.raw),
    };
  });
}

export function serializeSelection(value, ids, pieces = tokenizePrompt(value)) {
  const source = String(value ?? '');
  const selected = new Set(ids || []);
  let count = 0, previous = -2, text = '';
  pieces.forEach((piece, index) => {
    if (!selected.has(piece.id)) return;
    if (count) text += previous + 1 === index ? (piece.before ?? ', ') : ', ';
    text += piece.raw;
    previous = index;
    count++;
  });
  return count && count === pieces.length ? source : text;
}

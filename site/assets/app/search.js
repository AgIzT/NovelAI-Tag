import { t as uiText, uiMsg } from './ui-language.js';
import { state } from './state.js';
import { entryImages, hasEntryImage } from './media.js';
import { favKeys, isFav } from './favorites.js';
import { encodePathCode } from './path-code.js';
import { inBatches } from './view-work.js';
import { communityPromptText } from './community-zh.js';

export const SEARCH_HAN = /[\u3005\u3007\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u;

export const SEARCH_TEXT_CONDITION_LIMIT = 10;

const searchFieldCache = new WeakMap();
const filterNeedleCache = new WeakMap();
const entryDirectoryCodesCache = new WeakMap();
const TEXT_FIELDS = new Set([
  'default',
  'title',
  'prompt',
  'negative',
  'note',
  'raw',
  'author',
  'codex',
  'type',
  'path',
]);
const FIELD_ALIASES = new Map(Object.entries({
  default: 'default',
  title: 'title',
  '标题': 'title',
  prompt: 'prompt',
  prompts: 'prompt',
  tag: 'prompt',
  tags: 'prompt',
  '标签': 'prompt',
  '正向': 'prompt',
  '提示词': 'prompt',
  negative: 'negative',
  neg: 'negative',
  '负面': 'negative',
  '负面词': 'negative',
  note: 'note',
  '备注': 'note',
  raw: 'raw',
  rawtag: 'raw',
  rawtags: 'raw',
  '原始': 'raw',
  '原始词': 'raw',
  author: 'author',
  '作者': 'author',
  codex: 'codex',
  book: 'codex',
  source: 'codex',
  '法典': 'codex',
  '书': 'codex',
  type: 'type',
  '类型': 'type',
  path: 'path',
  '路径': 'path',
  '目录': 'path',
  has: 'has',
  image: 'has',
  '图片': 'has',
  fav: 'fav',
  favorite: 'fav',
  favourite: 'fav',
  '收藏': 'fav',
  dir: 'directory',
  directory: 'directory',
}));
const HAS_VALUES = new Map([
  ['image', true], ['img', true], ['true', true], ['yes', true], ['1', true], ['有图', true], ['有', true], ['是', true],
  ['noimage', false], ['none', false], ['false', false], ['no', false], ['0', false], ['无图', false], ['无', false], ['否', false],
]);
const FAV_VALUES = new Map([
  ['true', true], ['yes', true], ['1', true], ['收藏', true], ['已收藏', true], ['是', true],
  ['false', false], ['no', false], ['0', false], ['未收藏', false], ['否', false],
]);
const TYPE_VALUES = new Map([
  ['codex', 'codex'], ['法典', 'codex'],
  ['string', 'string'], ['画风', 'string'], ['画风串', 'string'],
  ['composition', 'composition'], ['构图', 'composition'], ['服装', 'composition'], ['场景', 'composition'],
  ['pack', 'pack'], ['图包', 'pack'], ['精选图包', 'pack'],
]);

function normalizeInput(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
}

function normalizeSearchText(value) {
  return normalizeInput(value).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 保留换行边界；tag 下划线与空格等价。身份与 URL 值仍用原归一规则。 */
export function normalizeSearchMatchText(value) {
  // 多数提示词只有 ASCII，不涉及兼容字形和弯引号。保留换行作为标题、主提示词与角色的分界。
  if (typeof value === 'string' && !/[^\x00-\x7f]/.test(value)) {
    const text = /[_\t\f\v]|  /.test(value) ? value.replace(/[_ \t\f\v]+/g, ' ') : value;
    return text.trim().toLowerCase();
  }
  return normalizeInput(value).replace(/[_\t\f\v\p{Zs}]+/gu, ' ').trim().toLowerCase();
}

function normalizeSearchTerm(value) {
  return normalizeSearchMatchText(value).replace(/\s+/g, ' ');
}

function isEnglishWordCode(code) {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

function searchTextIndex(text, term, from = 0) {
  if (!term || term.length > text.length) return -1;
  let index = text.indexOf(term, from);
  if (index === -1) return -1;
  const leftBoundary = isEnglishWordCode(term.charCodeAt(0));
  const rightBoundary = isEnglishWordCode(term.charCodeAt(term.length - 1));
  if (!leftBoundary && !rightBoundary) return index;
  while (index !== -1) {
    const end = index + term.length;
    if ((!leftBoundary || !isEnglishWordCode(text.charCodeAt(index - 1)))
        && (!rightBoundary || !isEnglishWordCode(text.charCodeAt(end)))) return index;
    index = text.indexOf(term, index + 1);
  }
  return -1;
}

/** 参数已归一；匹配、排序、高亮共用英文边界。 */
export function searchTextIncludes(text, term) {
  return searchTextIndex(text, term) !== -1;
}

const PHRASE_FIELDS = new Set(['default', 'title', 'prompt', 'negative']);

function canonicalField(value) {
  return FIELD_ALIASES.get(normalizeSearchText(value)) || '';
}

function searchIssue(code, message, value = '') {
  return { code, message, value: String(value ?? '') };
}

function characterPromptText(entry) {
  return (entry?.characterPrompts || [])
    .map(item => item?.prompt)
    .filter(Boolean)
    .join('\n');
}

function characterNegativeText(entry) {
  return (entry?.characterPrompts || [])
    .map(item => item?.negative)
    .filter(Boolean)
    .join('\n');
}

function rawTagText(entry) {
  const imageRawTags = entryImages(entry || {}).flatMap(image => [image?.rawTag, image?.rawTags]);
  return [entry?.rawTags, entry?.rawTag, ...imageRawTags].filter(Boolean).join('\n');
}

function entryActualPath(entry) {
  return Array.isArray(entry?._srcPath) ? entry._srcPath : (entry?.path || []);
}

function searchFields(entry) {
  let cached = searchFieldCache.get(entry);
  if (!cached) {
    cached = { title: undefined, prompt: undefined, community: undefined };
    searchFieldCache.set(entry, cached);
  }
  return cached;
}

function promptText(entry) {
  const characters = entry?.characterPrompts?.length ? characterPromptText(entry) : '';
  return normalizeSearchMatchText(characters ? [entry?.tags, characters].filter(Boolean).join('\n') : entry?.tags || '');
}

function cachedSearchField(entry, field) {
  if (field === 'default') return searchableText(entry);
  const cached = searchFields(entry);
  if (field === 'title') return cached.title ??= normalizeSearchMatchText(entry?.title);
  if (field === 'prompt') return cached.prompt ??= promptText(entry);
  if (Object.prototype.hasOwnProperty.call(cached, field)) return cached[field];
  let value = '';
  if (field === 'negative') {
    value = normalizeSearchMatchText([entry?.negative, characterNegativeText(entry)].filter(Boolean).join('\n'));
  } else if (field === 'note') value = normalizeSearchText(entry?.note);
  else if (field === 'raw') value = normalizeSearchText(rawTagText(entry));
  else if (field === 'path') value = normalizeSearchText(entryActualPath(entry).join('/'));
  cached[field] = value;
  return value;
}

// 全站检索只保留一份字段。普通搜索词不会跨过换行，避免为每条再常驻一份拼接全文。
function defaultFields(entry) {
  const fields = searchFields(entry);
  fields.title ??= normalizeSearchMatchText(entry?.title);
  fields.prompt ??= promptText(entry);
  fields.community ??= entry?.communityId
    ? normalizeSearchMatchText([entry.author, entry.note, ...(entry.communityTags || [])].filter(Boolean).join('\n')) : '';
  return fields;
}

function joinedText(fields) {
  return [fields.title, fields.prompt, fields.community].filter(Boolean).join('\n');
}

function defaultIncludes(fields, term) {
  if (term?.includes('\n')) return searchTextIncludes(joinedText(fields), term);
  return searchTextIncludes(fields.title, term) || searchTextIncludes(fields.prompt, term)
    || (fields.community !== '' && searchTextIncludes(fields.community, term));
}

export function searchableText(entry) {
  return joinedText(defaultFields(entry));
}

export function invalidateSearchableText(entry) {
  if (!entry || (typeof entry !== 'object' && typeof entry !== 'function')) return false;
  const deletedFields = searchFieldCache.delete(entry);
  const deletedDirectories = entryDirectoryCodesCache.delete(entry);
  return deletedFields || deletedDirectories;
}

function scanQuery(input) {
  const source = normalizeInput(input);
  const tokens = [];
  let buf = '';
  let quote = '';
  let quoted = false;
  let quotedAtStart = false;
  let quotePrefix = '';
  let tokenStart = -1;
  let group = 0;
  for (let index = 0; index < source.length; index++) {
    const ch = source[index];
    if (tokenStart === -1 && !/[\s,，、;；]/.test(ch)) tokenStart = index;
    if (quote) {
      if (ch === '\\' && (source[index + 1] === quote || source[index + 1] === '\\')) buf += source[++index];
      else if (ch === quote) quote = '';
      else buf += ch;
      continue;
    }
    if ((ch === '"' || ch === "'") && (!buf || buf === '-' || buf.endsWith(':'))) {
      if (!quoted) {
        quotedAtStart = buf.length === 0;
        quotePrefix = buf;
      }
      quote = ch;
      quoted = true;
      continue;
    }
    if (/[\s,，、;；]/.test(ch)) {
      if (buf || quoted) {
        tokens.push({ value: buf, quoted, quotedAtStart, quotePrefix, group, raw: source.slice(tokenStart, index) });
        buf = '';
        quoted = false;
        quotedAtStart = false;
        quotePrefix = '';
      }
      tokenStart = -1;
      if (/[,，、;；\r\n]/.test(ch)) group += 1;
      continue;
    }
    buf += ch;
  }
  if (buf || quoted) tokens.push({ value: buf, quoted, quotedAtStart, quotePrefix, group, raw: source.slice(tokenStart), unclosed: Boolean(quote) });
  // 空格连接相邻普通词；引号、字段语法和逗号是明确的条件边界。
  const phrases = [];
  const isPlain = token => !token.quoted && !token.value.startsWith('-') && !token.unclosed
    && !(token.value.includes(':') && canonicalField(token.value.split(':')[0]));
  for (const token of tokens) {
    const previous = phrases.at(-1);
    if (previous && previous.group === token.group && isPlain(previous) && isPlain(token)) {
      previous.value += ' ' + token.value;
      previous.raw += ' ' + token.raw;
    } else {
      phrases.push({ ...token });
    }
  }
  return {
    tokens: phrases,
    issue: quote
      ? searchIssue('unclosed_quote', uiText('引号没有闭合，补全后再搜索'), source)
      : null,
  };
}

export function splitQueryTokens(input) {
  return scanQuery(input).tokens.map(token => token.value);
}

function cleanFilterValue(value) {
  const raw = normalizeInput(value).trim();
  if (!raw) return { value: '', issue: null };
  const first = raw[0];
  if (first !== '"' && first !== "'") return { value: raw, issue: null };
  if (raw.length < 2 || raw.at(-1) !== first) {
    return { value: '', issue: searchIssue('unclosed_quote', uiText('筛选值的引号没有闭合'), raw) };
  }
  return { value: raw.slice(1, -1).trim(), issue: null };
}

function normalizeFilterObject(filter) {
  if (!filter || typeof filter !== 'object') {
    return { filter: null, issue: searchIssue('invalid_filter', uiText('筛选条件格式无效')) };
  }
  const field = filter.field === 'directory' ? 'directory' : canonicalField(filter.field);
  if (!field) {
    return { filter: null, issue: searchIssue('unknown_filter', uiMsg('未知筛选字段：{0}', filter.field || ''), filter.field) };
  }
  if (field === 'directory') {
    if (filter.op && filter.op !== 'include') {
      return { filter: null, issue: searchIssue('invalid_operator', uiText('精确目录筛选只能使用包含操作')) };
    }
    const codexId = String(filter.codexId || '').trim();
    const pathCode = normalizeSearchText(filter.pathCode);
    if (!codexId || !pathCode) {
      return { filter: null, issue: searchIssue('empty_filter', uiText('精确目录筛选缺少法典或目录短码')) };
    }
    return {
      filter: { field: 'directory', op: 'include', value: '', codexId, pathCode },
      issue: null,
    };
  }
  const op = TEXT_FIELDS.has(field)
    ? (filter.op === 'exclude' ? 'exclude' : 'include')
    : 'is';
  if (field === 'has') {
    const key = typeof filter.value === 'boolean' ? filter.value : HAS_VALUES.get(normalizeSearchText(filter.value));
    if (typeof key !== 'boolean') {
      return { filter: null, issue: searchIssue('invalid_enum', uiText('图片筛选只能是“有图”或“无图”'), filter.value) };
    }
    return { filter: { field, op, value: key }, issue: null };
  }
  if (field === 'fav') {
    const key = typeof filter.value === 'boolean' ? filter.value : FAV_VALUES.get(normalizeSearchText(filter.value));
    if (typeof key !== 'boolean') {
      return { filter: null, issue: searchIssue('invalid_enum', uiText('收藏筛选只能是“已收藏”或“未收藏”'), filter.value) };
    }
    return { filter: { field, op, value: key }, issue: null };
  }
  const value = String(filter.value ?? '').trim();
  if (!value) {
    return { filter: null, issue: searchIssue('empty_filter', uiText('筛选条件缺少值'), filter.field) };
  }
  if (field === 'type') {
    const type = TYPE_VALUES.get(normalizeSearchText(value));
    if (!type) {
      return { filter: null, issue: searchIssue('invalid_enum', uiText('类型只能是法典、画风、构图或图包'), value) };
    }
    return { filter: { field, op, value: type }, issue: null };
  }
  return { filter: { field, op, value }, issue: null };
}

function parseFilterToken(rawValue, { unknownAsText = false, quoted = false } = {}) {
  const raw = normalizeInput(rawValue).trim();
  if (!raw) {
    return { filter: null, issue: searchIssue('empty_filter', uiText('筛选条件不能为空'), rawValue), unknown: false };
  }
  const excluded = raw.startsWith('-');
  const body = excluded ? raw.slice(1) : raw;
  const colon = body.indexOf(':');
  if (colon === -1) {
    if (unknownAsText && excluded) {
      const value = body.trim();
      return value
        ? { filter: { field: 'default', op: 'exclude', value }, issue: null, unknown: false }
        : { filter: null, issue: searchIssue('empty_filter', uiText('排除条件缺少值'), raw), unknown: false };
    }
    return unknownAsText
      ? { filter: null, issue: null, unknown: true }
      : { filter: null, issue: searchIssue('invalid_filter', uiText('筛选条件应为“字段:值”'), raw), unknown: false };
  }
  const rawField = body.slice(0, colon).trim();
  const field = canonicalField(rawField);
  if (!field) {
    return unknownAsText
      ? { filter: null, issue: null, unknown: true }
      : { filter: null, issue: searchIssue('unknown_filter', uiMsg('未知筛选字段：{0}', rawField), raw), unknown: false };
  }
  const remainder = body.slice(colon + 1);
  if (field === 'directory') {
    if (excluded) {
      return { filter: null, issue: searchIssue('invalid_operator', uiText('精确目录筛选不能使用排除操作'), raw), unknown: false };
    }
    const splitAt = remainder.indexOf(':');
    const codexId = splitAt === -1 ? '' : remainder.slice(0, splitAt).trim();
    const pathCode = splitAt === -1 ? '' : remainder.slice(splitAt + 1).trim();
    const result = normalizeFilterObject({ field, codexId, pathCode });
    return { ...result, unknown: false };
  }
  const cleaned = quoted ? { value: remainder.trim(), issue: null } : cleanFilterValue(remainder);
  if (cleaned.issue) return { filter: null, issue: cleaned.issue, unknown: false };
  if (!cleaned.value) {
    return { filter: null, issue: searchIssue('empty_filter', uiMsg('{0} 筛选缺少值', rawField), raw), unknown: false };
  }
  if ((field === 'has' || field === 'fav') && excluded) {
    return { filter: null, issue: searchIssue('invalid_operator', uiMsg('{0} 筛选不能使用排除操作', rawField), raw), unknown: false };
  }
  const result = normalizeFilterObject({
    field,
    op: excluded ? 'exclude' : 'include',
    value: cleaned.value,
  });
  return { ...result, unknown: false };
}

/** 解析单个 repeated `f` 值，并同时返回可展示的错误。 */
export function parseSearchFilter(value) {
  const parsed = typeof value === 'object' && value !== null
    ? normalizeFilterObject(value)
    : parseFilterToken(value);
  const issues = parsed.issue ? [parsed.issue] : [];
  return {
    filter: parsed.filter || null,
    issues,
    serialized: parsed.filter ? serializeSearchFilter(parsed.filter) : String(value ?? ''),
  };
}

export function serializeSearchFilter(filter) {
  const parsed = normalizeFilterObject(filter);
  if (!parsed.filter) return '';
  const normalized = parsed.filter;
  if (normalized.field === 'directory') {
    return `dir:${normalized.codexId}:${normalized.pathCode}`;
  }
  if (normalized.field === 'has') return `has:${normalized.value ? 'image' : 'noimage'}`;
  if (normalized.field === 'fav') return `fav:${normalized.value ? 'true' : 'false'}`;
  return `${normalized.op === 'exclude' ? '-' : ''}${normalized.field}:${normalized.value}`;
}

function filterIdentity(filter) {
  if (filter.field === 'directory') {
    return `directory\u0000${normalizeSearchText(filter.codexId)}\u0000${normalizeSearchText(filter.pathCode)}`;
  }
  return `${filter.field}\u0000${filter.op}\u0000${filterNeedle(filter)}`;
}

function filterConflictIdentity(filter) {
  if (!TEXT_FIELDS.has(filter.field)) return '';
  return `${filter.field}\u0000${filterNeedle(filter)}`;
}

function appendFilter(filter, filters, seen, conflicts, issues) {
  const identity = filterIdentity(filter);
  if (seen.has(identity)) return false;
  const conflictIdentity = filterConflictIdentity(filter);
  if (conflictIdentity) {
    const previous = conflicts.get(conflictIdentity);
    if (previous && previous !== filter.op) {
      issues.push(searchIssue('conflicting_filter', uiText('同一个条件不能同时包含和排除'), filter.value));
    } else {
      conflicts.set(conflictIdentity, filter.op);
    }
  }
  if (filter.field === 'has' || filter.field === 'fav' || filter.field === 'directory') {
    const previous = filters.find(candidate => candidate.field === filter.field);
    if (previous && filterIdentity(previous) !== identity) {
      issues.push(searchIssue('conflicting_filter', uiMsg('{0}筛选存在冲突', filter.field === 'has' ? uiText('图片') : filter.field === 'fav' ? uiText('收藏') : uiText('目录')), serializeSearchFilter(filter)));
    }
  }
  seen.add(identity);
  filters.push(filter);
  return true;
}

export function parseSearchFilters(values = []) {
  const inputs = values === null || values === undefined
    ? []
    : (Array.isArray(values) ? values : [values]);
  const filters = [];
  const issues = [];
  const filterValues = [];
  const seen = new Set();
  const conflicts = new Map();
  for (const input of inputs) {
    const parsed = parseSearchFilter(input);
    issues.push(...parsed.issues);
    if (!parsed.filter) {
      // 非法值必须留在地址栏/状态里，避免下一次同步悄悄变成宽泛搜索。
      filterValues.push(String(input ?? ''));
      continue;
    }
    if (appendFilter(parsed.filter, filters, seen, conflicts, issues)) {
      filterValues.push(serializeSearchFilter(parsed.filter));
    }
  }
  return { filters, issues, filterValues };
}

export function serializeSearchFilters(filters = []) {
  const out = [];
  const seen = new Set();
  for (const input of Array.isArray(filters) ? filters : [filters]) {
    const parsed = parseSearchFilter(input);
    if (!parsed.filter) continue;
    const serialized = serializeSearchFilter(parsed.filter);
    const identity = filterIdentity(parsed.filter);
    if (!serialized || seen.has(identity)) continue;
    seen.add(identity);
    out.push(serialized);
  }
  return out;
}

function queryTermsFromToken(token) {
  const value = normalizeSearchTerm(token.value);
  return value ? [value] : [];
}

function queryConditionsFromToken(token) {
  if (token.unclosed) return [];
  const value = normalizeSearchTerm(token.value);
  return value ? [{
    value,
    label: String(token.value).trim(),
    quoted: token.quoted || /\s/.test(value),
  }] : [];
}

function uniqueTerms(terms) {
  const seen = new Set();
  return terms.filter(term => {
    if (!term || seen.has(term)) return false;
    seen.add(term);
    return true;
  });
}

function highlightOrder(terms) {
  return [...new Set(terms)].sort((left, right) => right.length - left.length);
}

function formatQueryToken(token) {
  const value = String(token.value || '');
  return token.quoted
    ? `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : value;
}

function applyLegacyPlanFields(plan) {
  const last = field => [...plan.filters].reverse().find(filter => filter.field === field);
  const pathFilter = last('path');
  plan.path = pathFilter
    ? String(pathFilter.value).split('/').map(segment => segment.trim()).filter(Boolean)
    : null;
  plan.hasImage = last('has')?.value ?? null;
  plan.fav = last('fav')?.value ?? null;
  plan.author = normalizeSearchText(last('author')?.value);
  plan.codex = normalizeSearchText(last('codex')?.value);
  plan.type = normalizeSearchText(last('type')?.value);
  return plan;
}

/**
 * 把输入框 `q` 与 repeated `f` 编译成统一 SearchPlan。
 * SearchFilter: { field, op, value, codexId?, pathCode? }
 */
export function parseSearchQuery(raw, filterValues = []) {
  const rawInput = String(raw ?? '').trim();
  const input = normalizeInput(rawInput).trim();
  const filterInputs = filterValues === null || filterValues === undefined
    ? []
    : (Array.isArray(filterValues) ? filterValues : [filterValues]);
  const parsedFilters = parseSearchFilters(filterInputs);
  const filters = [...parsedFilters.filters];
  const issues = [...parsedFilters.issues];
  const normalizedFilterValues = [...parsedFilters.filterValues];
  const seen = new Set(filters.map(filterIdentity));
  const conflicts = new Map();
  filters.forEach(filter => {
    const identity = filterConflictIdentity(filter);
    if (identity) conflicts.set(identity, filter.op);
  });
  const { tokens, issue: quoteIssue } = scanQuery(input);
  if (quoteIssue) issues.push(quoteIssue);
  const positiveTerms = [];
  const queryConditions = [];
  const seenQueryConditions = new Set();
  const plainTokens = [];
  let extractedFilterCount = 0;
  let recognizedQuerySyntax = false;

  for (const token of tokens) {
    // 完整引用的 `"path:foo"` 是普通精确短语；`-"path:foo"` 是普通排除短语；
    // 只有 `path:"foo bar"` 才是字段语法。
    let parsed;
    if (token.quotedAtStart) {
      parsed = token.value
        ? { filter: null, issue: null, unknown: true }
        : { filter: null, issue: searchIssue('empty_text_condition', uiText('搜索短语不能为空')), unknown: false };
    } else if (token.quoted && token.quotePrefix === '-') {
      const value = token.value.slice(1).trim();
      parsed = value
        ? { filter: { field: 'default', op: 'exclude', value }, issue: null, unknown: false }
        : { filter: null, issue: searchIssue('empty_filter', uiText('排除条件缺少值')), unknown: false };
    } else {
      parsed = parseFilterToken(token.value, { unknownAsText: true, quoted: token.quoted });
    }
    if (parsed.issue) {
      if (!parsed.unknown) recognizedQuerySyntax = true;
      issues.push(parsed.issue);
      plainTokens.push(token);
      continue;
    }
    if (parsed.filter) {
      recognizedQuerySyntax = true;
      extractedFilterCount += 1;
      if (appendFilter(parsed.filter, filters, seen, conflicts, issues)) {
        normalizedFilterValues.push(serializeSearchFilter(parsed.filter));
      }
      continue;
    }
    plainTokens.push(token);
    positiveTerms.push(...queryTermsFromToken(token));
    for (const condition of queryConditionsFromToken(token)) {
      if (seenQueryConditions.has(condition.value)) continue;
      seenQueryConditions.add(condition.value);
      queryConditions.push(condition);
    }
  }

  const uniquePositiveTerms = uniqueTerms(positiveTerms);
  if (input && !uniquePositiveTerms.length && extractedFilterCount === 0 && !issues.length) {
    issues.push(searchIssue('empty_search', uiText('输入至少一个关键词或筛选条件'), rawInput));
  }
  const textConditionKeys = new Set(uniquePositiveTerms.map(term => `default\u0000include\u0000${term}`));
  for (const filter of filters) {
    if (!TEXT_FIELDS.has(filter.field)) continue;
    textConditionKeys.add(filterIdentity(filter));
  }
  if (textConditionKeys.size > SEARCH_TEXT_CONDITION_LIMIT) {
    issues.push(searchIssue(
      'too_many_text_conditions',
      uiMsg('最多添加 {0} 个文本条件，当前有 {1} 个', SEARCH_TEXT_CONDITION_LIMIT, textConditionKeys.size),
      textConditionKeys.size,
    ));
  }

  const includeFilterTerms = filters
    .filter(filter => TEXT_FIELDS.has(filter.field) && filter.op === 'include')
    .map(filterNeedle)
    .filter(Boolean);
  const terms = highlightOrder(uniquePositiveTerms);
  const plan = {
    raw: rawInput,
    isSyntax: filters.length > 0 || recognizedQuerySyntax || parsedFilters.issues.length > 0,
    text: uniquePositiveTerms.join(' '),
    terms,
    positiveTerms: uniquePositiveTerms,
    queryConditions,
    filters,
    filterValues: normalizedFilterValues,
    issues,
    hasErrors: issues.length > 0,
    hasActiveSearch: Boolean(input || filterInputs.length),
    highlightTerms: highlightOrder([...uniquePositiveTerms, ...includeFilterTerms]).slice(0, SEARCH_TEXT_CONDITION_LIMIT),
    canonicalQuery: plainTokens.map(token => token.unclosed ? token.raw : formatQueryToken(token)).join(', ').trim(),
    hasLegacyFilters: extractedFilterCount > 0,
    canCanonicalize: extractedFilterCount > 0 && issues.length === 0,
  };
  return applyLegacyPlanFields(plan);
}

/** 删除一个正向条件，保留其余原始字段语法与未完成输入，不能借删除 chip 放宽错误查询。 */
export function removeSearchQueryTerm(raw, value) {
  const needle = normalizeSearchTerm(value);
  const { tokens } = scanQuery(raw);
  return tokens.flatMap(token => {
    const plan = parseSearchQuery(token.raw);
    const syntaxError = plan.issues.some(issue => issue.code !== 'too_many_text_conditions');
    if (token.unclosed || syntaxError || !plan.positiveTerms.includes(needle)) return [token.raw];
    return queryConditionsFromToken(token)
      .filter(condition => condition.value !== needle)
      .map(condition => {
        const single = parseSearchQuery(condition.label);
        const needsQuotes = condition.quoted || single.hasErrors || single.filters.length
          || single.positiveTerms.length !== 1 || single.positiveTerms[0] !== condition.value;
        return formatQueryToken({ value: condition.label, quoted: needsQuotes });
      });
  }).join(', ').trim();
}

/** 零结果时显式拆词；调用方保留筛选，错误输入不提供降级。 */
export function splitSearchPhrases(plan) {
  if (!plan || plan.hasErrors || !plan.queryConditions?.length) return '';
  const words = plan.queryConditions.flatMap(condition => condition.value.split(/\s+/).filter(Boolean));
  if (words.length === plan.queryConditions.length) return '';
  const query = uniqueTerms(words).map(value => {
    const single = parseSearchQuery(value);
    const quoted = single.hasErrors || single.filters.length || single.positiveTerms.length !== 1
      || single.positiveTerms[0] !== value;
    return formatQueryToken({ value, quoted });
  }).join(', ');
  return parseSearchQuery(query, plan.filterValues).hasErrors ? '' : query;
}

function fieldText(entry, field, codex) {
  if (field === 'author') return normalizeSearchText(entryAuthorText(entry, codex));
  if (field === 'codex') return normalizeSearchText(entryCodexText(entry, codex));
  if (field === 'type') return normalizeSearchText(entryTypeText(entry, codex));
  return cachedSearchField(entry, field);
}

function filterNeedle(filter) {
  const cached = filterNeedleCache.get(filter);
  if (cached !== undefined) return cached;
  const value = PHRASE_FIELDS.has(filter.field)
    ? normalizeSearchTerm(filter.value) : normalizeSearchText(filter.value);
  filterNeedleCache.set(filter, value);
  return value;
}

function matchesDirectoryFilter(entry, filter, codex = state.codex) {
  const codexId = String(entry?._srcCodexId || codex?.id || '').trim().toLowerCase();
  if (codexId !== String(filter.codexId || '').trim().toLowerCase()) return false;
  let codes = entryDirectoryCodesCache.get(entry);
  if (!codes) {
    const path = entryActualPath(entry);
    codes = new Set(path.map((_segment, index) => encodePathCode(path.slice(0, index + 1))).filter(Boolean));
    entryDirectoryCodesCache.set(entry, codes);
  }
  return codes.has(normalizeSearchText(filter.pathCode));
}

function matchesFilter(entry, filter, context) {
  if (filter.field === 'has') return hasEntryImage(entry) === filter.value;
  if (filter.field === 'fav') {
    const saved = context?.favorites;
    if (!saved) return isFav(entry) === filter.value;
    const owner = entry._srcCodexId ? undefined : context.codex;
    return (saved.size > 0 && favKeys(entry, owner).some(key => saved.has(key))) === filter.value;
  }
  if (filter.field === 'directory') return matchesDirectoryFilter(entry, filter, context?.codex);
  const needle = filterNeedle(filter);
  if (filter.field === 'default') {
    const hit = defaultIncludes(defaultFields(entry), needle);
    return filter.op === 'exclude' ? !hit : hit;
  }
  const text = fieldText(entry, filter.field, context?.codex);
  const includes = PHRASE_FIELDS.has(filter.field) ? searchTextIncludes(text, needle) : text.includes(needle);
  return filter.op === 'exclude' ? !includes : includes;
}

// 静态反查表对所有法典生效；作品专属中文只在当前可见记录内查询，不能污染其它稿件。
// 以不可变的公开译文数组做弱键，改稿、撤下、切换展示无需维护第二个全站索引。
const publishedTerms = new WeakMap();
function localTranslation(entry, term) {
  const rows = entry?.zh;
  if (!entry?.communityId || !Array.isArray(rows) || !SEARCH_HAN.test(term)) return;
  let terms = publishedTerms.get(rows);
  if (!terms) {
    terms = new Map();
    for (const row of rows) {
      const slot = row?.[1];
      if (slot !== 'positive' && !/^character-positive-\d+$/.test(slot)) continue;
      if (!Array.isArray(row[0]) || !Array.isArray(row[2])) continue;
      for (const item of row[2]) {
        if (!Array.isArray(item) || !item[4]) continue;
        const key = normalizeSearchTerm(item[4]);
        if (!terms.has(key)) terms.set(key, []);
        terms.get(key).push({ images: row[0], slot, start: item[0], end: item[1] });
      }
    }
    publishedTerms.set(rows, terms);
  }
  return terms.get(term);
}

function translationMatch(entry, term, prompt, originals) {
  return !!localTranslation(entry, term) || !!originals?.some(original => searchTextIncludes(prompt, original));
}

export function matchSearchPlan(entry, plan, context) {
  if (!plan) return true;
  if (plan.hasErrors || plan.issues?.length) return false;
  const positiveTerms = plan.positiveTerms?.length
    ? plan.positiveTerms
    : (plan.terms?.length ? plan.terms : (plan.text ? [normalizeSearchText(plan.text)] : []));
  if (positiveTerms.length) {
    const fields = defaultFields(entry);
    const translated = plan.translatedTerms;
    if (!positiveTerms.every(term => defaultIncludes(fields, term) ||
        translationMatch(entry, term, fields.prompt, translated?.get(term)))) return false;
  }
  if (Array.isArray(plan.filters)) return !plan.filters.length || plan.filters.every(filter => matchesFilter(entry, filter, context));
  // 兼容尚未接入 filters 的旧调用者手工构造的 plan。
  if (!plan.isSyntax) return true;
  if (plan.path && !pathMatchesQuery(entryActualPath(entry), plan.path)) return false;
  if (plan.hasImage !== null && plan.hasImage !== undefined && hasEntryImage(entry) !== plan.hasImage) return false;
  if (plan.fav !== null && plan.fav !== undefined && isFav(entry) !== plan.fav) return false;
  if (plan.author && !entryAuthorText(entry).includes(plan.author)) return false;
  if (plan.codex && !entryCodexText(entry).includes(plan.codex)) return false;
  if (plan.type && !entryTypeText(entry).includes(plan.type)) return false;
  return true;
}

export function searchRelevanceTier(entry, plan) {
  const terms = plan?.positiveTerms || [];
  if (!terms.length) return null;
  const title = fieldText(entry, 'title');
  const prompt = fieldText(entry, 'prompt');
  const wholeQuery = plan.text || '';
  if (wholeQuery && title === wholeQuery) return 0;
  if (wholeQuery && searchTextIndex(title, wholeQuery) === 0) return 1;
  if (terms.every(term => searchTextIncludes(title, term))) return 2;
  const titleHits = terms.some(term => searchTextIncludes(title, term));
  const promptHits = terms.some(term => searchTextIncludes(prompt, term));
  if (titleHits && promptHits && terms.every(term => searchTextIncludes(title, term) || searchTextIncludes(prompt, term))) return 3;
  if (terms.every(term => searchTextIncludes(prompt, term))) return 4;
  if ((plan.translatedTerms?.size || entry.zh?.length) && !terms.every(term => defaultIncludes(defaultFields(entry), term))) return 6;
  return 5;
}

/** 返回新数组；同一相关性层级严格保持输入顺序。 */
export function rankSearchResults(entries, plan) {
  if (!plan?.positiveTerms?.length) return [...entries];
  const tiers = Array.from({ length: 7 }, () => []);
  for (const entry of entries) tiers[searchRelevanceTier(entry, plan)].push(entry);
  return [].concat(...tiers);
}

// 全站只搜一个词时，首次命中的字段就决定了相关性。与多词排序共用英文边界，
// 只有提示词可用中文对照补召回。单词不可能进入「标题和提示词各中一部分」的第 3 层。
function singleTermTier(entry, term, originals) {
  const { title, prompt, community } = defaultFields(entry);
  if (title === term) return 0;
  const at = searchTextIndex(title, term);
  if (at >= 0) return at === 0 ? 1 : 2;
  if (searchTextIncludes(prompt, term)) return 4;
  if (community && searchTextIncludes(community, term)) return 5;
  if (translationMatch(entry, term, prompt, originals)) return 6;
  return -1;
}

// 预处理时页面可能还在显示上一本书。匹配使用目标书和收藏快照，提交时核对可见集合与条件。
// 全站只剩按路径和屏蔽做减法，可提前按相关性分组；本书必须先选画师、排目录再排序。
export async function prepareSearchMatches(entries, plan, codex, signal) {
  if (!plan.hasActiveSearch || plan.hasErrors) return;
  const favorites = plan.fav == null ? null : new Set(state.favs);
  const context = { codex, favorites };
  const signature = value => JSON.stringify([value.positiveTerms, value.filterValues, [...(value.translatedTerms || [])]]);
  const expected = signature(plan);
  const watched = plan.positiveTerms.some(t => SEARCH_HAN.test(t)) ? new Map() : null;
  const trackTranslation = entry => {
    if (watched && entry.communityId) watched.set(entry, entry.zh);
  };
  const ranked = codex.view === 'site-search' && plan.positiveTerms.length > 0;
  const buckets = Array.from({ length: ranked ? 7 : 1 }, () => []);
  const term = ranked && plan.positiveTerms.length === 1 && plan.text === plan.positiveTerms[0]
    && Array.isArray(plan.filters) && !plan.issues?.length ? plan.text : '';
  if (term && !term.includes('\n')) {
    const originals = plan.translatedTerms?.get(term);
    await inBatches(entries, entry => {
      trackTranslation(entry);
      const tier = singleTermTier(entry, term, originals);
      if (tier < 0 || plan.filters.some(filter => !matchesFilter(entry, filter, context))) return;
      buckets[tier].push(entry);
    }, signal);
  } else {
    await inBatches(entries, entry => {
      trackTranslation(entry);
      if (matchSearchPlan(entry, plan, context)) buckets[ranked ? searchRelevanceTier(entry, plan) : 0].push(entry);
    }, signal);
  }
  const result = { list: ranked ? [].concat(...buckets) : buckets[0], ranked };
  return (visible, next) => {
    if (visible !== entries || next.hasErrors || signature(next) !== expected) return null;
    if (watched) for (const [entry, rows] of watched) if (entry.zh !== rows) return null;
    if (favorites && (favorites.size !== state.favs.size || [...favorites].some(key => !state.favs.has(key)))) return null;
    return result;
  };
}

export function pathMatchesQuery(path, queryPath) {
  if (!queryPath.length) return true;
  const joined = path.join('/').toLowerCase();
  const qJoined = queryPath.join('/').toLowerCase();
  if (joined.includes(qJoined)) return true;
  return queryPath.every(seg => path.some(part => String(part).toLowerCase().includes(seg.toLowerCase())));
}

export function entryAuthorText(entry, codex = state.codex) {
  const imageAuthors = entryImages(entry).flatMap(image => [image.author, image.credit]);
  const contributors = Array.isArray(entry._srcContributors)
    ? entry._srcContributors.map(person => typeof person === 'string' ? person : `${person.name || ''} ${person.role || ''}`)
    : (Array.isArray(codex?.contributors)
      ? codex.contributors.map(person => typeof person === 'string' ? person : `${person.name || ''} ${person.role || ''}`)
      : []);
  return [entry._srcAuthor, entry._srcSource, codex?.author, codex?.source, entry.author, entry.credit, ...imageAuthors, ...contributors]
    .join('\n')
    .toLowerCase();
}

export function entryCodexText(entry, codex = state.codex) {
  const source = [entry._srcCodexId, entry._srcCodexTitle].filter(Boolean);
  return (source.length ? source : [codex?.id, codex?.title])
    .join('\n')
    .toLowerCase();
}

export function entryTypeText(entry, codex = state.codex) {
  const type = entry._srcType || codex?.type || '';
  const labels = {
    codex: 'codex 法典',
    // 旧类型名保留为搜索别名，兼容用户已有习惯。
    string: 'string 画风 画风串',
    composition: 'composition 构图 服装 场景',
    pack: 'pack 图包 精选图包',
  };
  return [type, labels[type] || ''].join('\n').toLowerCase();
}

export function highlightTermsFromText(text) {
  return parseSearchQuery(text).highlightTerms;
}

export function currentHighlightTerms() {
  return state.searchPlan?.highlightTerms || [];
}

export function currentPromptHighlightTerms(entry, image) {
  const terms = state.searchPlan?.promptHighlightTerms || currentHighlightTerms();
  if (!entry?.zh || !terms.length) return terms;
  const extra = new Set(terms);
  for (const term of state.searchPlan?.positiveTerms || []) {
    for (const hit of localTranslation(entry, term) || []) {
      if (image != null && !hit.images.includes(image)) continue;
      const source = communityPromptText(entry, image ?? hit.images[0], hit.slot);
      const raw = Array.from(source).slice(hit.start, hit.end).join('');
      if (raw) extra.add(raw);
    }
  }
  return [...extra];
}

export function hiddenSearchMatch(entry, terms = currentHighlightTerms()) {
  const needles = uniqueTerms((terms || []).map(normalizeSearchTerm).filter(Boolean));
  if (!needles.length) return null;
  // 角色正向 prompt 会直接展示在卡片提示词区域，因此属于可见字段。
  const visible = searchableText(entry);
  const unresolved = needles.filter(term => !searchTextIncludes(visible, term));
  if (!unresolved.length) return null;
  const fields = [
    [uiText('负面提示词'), [entry?.negative, characterNegativeText(entry)].filter(Boolean).join('\n')],
    [uiText('备注'), entry?.note],
    [uiText('原始提示词'), rawTagText(entry)],
    [uiText('路径'), entryActualPath(entry).join(' › ')],
  ];
  for (const [label, value] of fields) {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    const lower = normalizeSearchText(raw);
    const term = unresolved.find(candidate => lower.includes(candidate));
    if (!term) continue;
    const index = lower.indexOf(term);
    const start = Math.max(0, index - 22);
    const end = Math.min(raw.length, index + term.length + 32);
    return {
      label,
      excerpt: `${start ? '…' : ''}${raw.slice(start, end)}${end < raw.length ? '…' : ''}`,
    };
  }
  return null;
}

export function renderHighlightedText(element, text, terms = []) {
  if (!element) return;
  const raw = String(text || '');
  const needles = highlightOrder((terms || []).map(normalizeSearchTerm).filter(Boolean));
  if (!needles.length) {
    element.textContent = raw;
    return;
  }
  const normalized = normalizedTextWithOffsets(raw);
  const fragment = document.createDocumentFragment();
  let normalizedPosition = 0;
  let rawPosition = 0;
  while (normalizedPosition < normalized.text.length) {
    let bestIndex = -1;
    let bestTerm = '';
    for (const term of needles) {
      const index = searchTextIndex(normalized.text, term, normalizedPosition);
      if (index === -1) continue;
      if (bestIndex === -1 || index < bestIndex || (index === bestIndex && term.length > bestTerm.length)) {
        bestIndex = index;
        bestTerm = term;
      }
    }
    if (bestIndex === -1) {
      fragment.appendChild(document.createTextNode(raw.slice(rawPosition)));
      break;
    }
    const rawStart = normalized.starts[bestIndex];
    const rawEnd = normalized.ends[bestIndex + bestTerm.length - 1];
    if (rawStart > rawPosition) fragment.appendChild(document.createTextNode(raw.slice(rawPosition, rawStart)));
    const mark = document.createElement('mark');
    mark.textContent = raw.slice(rawStart, rawEnd);
    fragment.appendChild(mark);
    normalizedPosition = bestIndex + bestTerm.length;
    rawPosition = rawEnd;
  }
  if (normalizedPosition >= normalized.text.length && rawPosition < raw.length) {
    fragment.appendChild(document.createTextNode(raw.slice(rawPosition)));
  }
  if (!normalized.text.length) fragment.appendChild(document.createTextNode(raw));
  element.replaceChildren(fragment);
}

function normalizedTextWithOffsets(raw) {
  let text = '';
  const starts = [];
  const ends = [];
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;
  for (let rawIndex = 0; rawIndex < raw.length;) {
    const codePoint = raw.codePointAt(rawIndex);
    const character = String.fromCodePoint(codePoint);
    const rawEnd = rawIndex + character.length;
    const normalized = normalizeInput(character).replace(/_/g, ' ').toLowerCase();
    for (let index = 0; index < normalized.length; index += 1) {
      const normalizedCharacter = normalized[index];
      if (/[^\S\r\n]/.test(normalizedCharacter)) {
        if (text) {
          if (pendingSpaceStart === -1) pendingSpaceStart = rawIndex;
          pendingSpaceEnd = rawEnd;
        }
        continue;
      }
      if (pendingSpaceStart !== -1) {
        text += ' ';
        starts.push(pendingSpaceStart);
        ends.push(pendingSpaceEnd);
        pendingSpaceStart = -1;
        pendingSpaceEnd = -1;
      }
      text += normalizedCharacter;
      starts.push(rawIndex);
      ends.push(rawEnd);
    }
    rawIndex = rawEnd;
  }
  return { text, starts, ends };
}

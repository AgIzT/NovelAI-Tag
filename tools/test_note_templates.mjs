// Note template decoding and today's-artist rule tests: node tools/test_note_templates.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Minimal browser globals for importing site/assets/app/*.js in Node.
globalThis.location = { href: 'http://localhost/', hostname: 'localhost', protocol: 'http:', pathname: '/', search: '', hash: '' };
globalThis.document = {
  baseURI: 'http://localhost/',
  body: { classList: { contains: () => false } },
  querySelector: () => null,
};

const { resolveEntryNote, normalizeCodex } = await import('../site/assets/app/data.js');
const { featuredOrder, featuredDayIndex, FEATURED_CODEX_ID, isPlainFeaturedVisit } = await import('../site/assets/app/featured.js');

// 未选书时不能靠空地址猜测。换默认书、旧数据回退、指定画师册都用实际选中的 ID。
assert.equal(isPlainFeaturedVisit(), false);
assert.equal(isPlainFeaturedVisit('suozhang'), false);
assert.equal(isPlainFeaturedVisit(FEATURED_CODEX_ID), true);
for (const key of ['c', 'codex']) {
  const loc = { ...location, search: '?' + key + '=' + FEATURED_CODEX_ID };
  assert.equal(isPlainFeaturedVisit(FEATURED_CODEX_ID, loc), true);
  assert.equal(isPlainFeaturedVisit('suozhang', loc), false);
  assert.equal(isPlainFeaturedVisit(FEATURED_CODEX_ID, { ...loc, search: loc.search + '&q=blue' }), false);
}
assert.equal(isPlainFeaturedVisit(FEATURED_CODEX_ID, { ...location, hash: '#entry=abc' }), false);
assert.equal(isPlainFeaturedVisit(FEATURED_CODEX_ID, { ...location, pathname: '/share/book/entry' }), false);
assert.equal(isPlainFeaturedVisit('suozhang_nai5', { ...location, search: '?birthday=1' }), false);

// 1. resolveEntryNote: plain, exact int, parameterized array, invalid/missing.
const templates = [
  '固定备注模板',
  ['前缀 ', ' 中间 ', ' 后缀'],
];
assert.equal(resolveEntryNote('', templates), '');
assert.equal(resolveEntryNote(null, templates), '');
assert.equal(resolveEntryNote('普通手写备注', templates), '普通手写备注');
assert.equal(resolveEntryNote(0, templates), '固定备注模板');
assert.equal(resolveEntryNote([1, 'A', 'B'], templates), '前缀 A 中间 B 后缀');
assert.equal(resolveEntryNote(99, templates), '');
assert.equal(resolveEntryNote([1, 'only_one_arg'], templates), '');
assert.equal(resolveEntryNote([0], null), '');

// 2. normalizeCodex expands noteTemplates and removes noteTemplates from in-memory codex.
const normalized = normalizeCodex({
  id: 'demo',
  title: 'Demo',
  noteTemplates: templates,
  entries: [
    { id: 'e1', title: 'One', tags: 'artist:a', path: ['A'], note: 0 },
    { id: 'e2', title: 'Two', tags: 'artist:b', path: ['A'], note: [1, '123', 'artist:b'] },
    { id: 'e3', title: 'Three', tags: 'artist:c', path: ['A'], note: 'plain' },
  ],
});
assert.equal(normalized.noteTemplates, undefined);
assert.equal(normalized.entries[0].note, '固定备注模板');
assert.equal(normalized.entries[1].note, '前缀 123 中间 artist:b 后缀');
assert.equal(normalized.entries[2].note, 'plain');

// 3. Cross-language parity: Python pack_codex_notes -> JS normalizeCodex restores identical strings.
const pyOut = execFileSync(
  'python',
  [
    '-c',
    `import json; from tools.codex_note_pack import pack_codex_notes
entries = [
  {"id": f"e{i}", "title": f"t{i}", "tags": f"artist:name_{i}", "path": ["单画师词典", "AgIzT"],
   "note": f"AgIzT 模板头\\nportrait（seed {10000+i}）：\\nartist:name_{i},\\n" + "x"*220}
  for i in range(15)
]
packed, _ = pack_codex_notes({"id": "demo", "entries": entries})
print(json.dumps({"orig": [e["note"] for e in entries], "packed": packed}, ensure_ascii=True))`,
  ],
  { cwd: ROOT, encoding: 'utf8' },
);
const parity = JSON.parse(pyOut);
const decoded = normalizeCodex(parity.packed);
assert.deepEqual(decoded.entries.map(e => e.note), parity.orig);

// 4. Today's-artist roster: 花枝鱼常规级竖图按编号排、同一画师去重；起点那天是第 0 天。
const card = (id, tags, source = '花枝鱼', extra = {}) => ({
  id: `artist_nai5_personal_${id}`, title: id, tags, path: ['单画师词典', source, '测试图'],
  rating: 'safe', image: `${id}.jpg`, imageWidth: 600, imageHeight: 900, ...extra,
});
const parityEntries = [
  card('huazhiyu_0010', 'artist:delta, year 2025'),
  card('huazhiyu_0002', 'artist:beta'),
  card('mayrain_0001', 'artist:zeta', 'MayRain'),
  card('huazhiyu_0007', 'artist:Beta, year 2025'), // 同一画师（大小写不同）只留编号小的 0002
  card('huazhiyu_0001', 'artist:alpha'),
  card('huazhiyu_0003', 'gamma'), // 没有 artist: 前缀
  card('huazhiyu_0004', 'artist:eta', '花枝鱼', { imageWidth: 1216, imageHeight: 832 }), // 横图
  card('huazhiyu_0005', 'artist:theta', '花枝鱼', { rating: 'nsfw' }),
  card('huazhiyu_0006', 'artist:iota', '花枝鱼', { image: '' }),
  card('huazhiyu_0011', 'artist:kappa', '花枝鱼(无原图)'),
  card('wwuumm_0001', 'artist:lambda', 'wwuumm'),
];
const parityDays = [[2026, 11, 26], [2026, 11, 27], [2026, 11, 28], [2026, 11, 29], [2026, 12, 31], [2027, 1, 1],
  [2027, 3, 14], [2027, 3, 28], [2027, 10, 31], [2027, 12, 12], [2027, 12, 13], [2028, 2, 29], [2030, 6, 1]];
const jsOrder = featuredOrder(parityEntries).map(e => e.id);
assert.deepEqual(jsOrder, ['huazhiyu_0001', 'huazhiyu_0002', 'huazhiyu_0010', 'huazhiyu_0011'].map(id => `artist_nai5_personal_${id}`),
  '只留花枝鱼常规级竖图、按编号排、同一画师去重');
const jsDays = parityDays.map(([y, m, d]) => featuredDayIndex(new Date(y, m - 1, d, 23, 59)));
assert.deepEqual(jsDays.slice(0, 4), [-1, 0, 1, 2], '起点 2026-11-27 是第 0 天');
assert.equal(featuredDayIndex(new Date(2026, 10, 27, 0, 0)), 0, '起点当天零点也算第 0 天');

console.log('note templates & featured roster: PASS (4 groups)');

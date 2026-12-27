// Real data-source loader with synthetic releases; no real data or external requests.
import assert from 'node:assert/strict';
import { atlasModule } from './atlas-module-fixture.mjs';
import { createHash } from 'node:crypto';

const book = () => ({
  id: 'artist_nai5_personal',
  entries: [{ id: 'artist_nai5_personal_one', path: ['单画师词典', 'MayRain'], image: 'one.webp' }],
  tree: [{ name: '单画师词典', children: [{ name: 'MayRain', children: [] }] }],
});
const fingerprint = createHash('sha256').update(JSON.stringify([
  ['artist_nai5_personal_one', ['单画师词典', 'MayRain'], 'one.webp', 'safe', ''],
])).digest('hex');
const raw = () => ({
  schema: 3, codexId: 'artist_nai5_personal', idPrefix: 'artist_nai5_personal_',
  sourceFingerprint: fingerprint, nearShard: 512, nearRevision: '0123456789abcdef',
  parents: [{ name: '平涂', groups: [0] }],
  groups: [{ name: '细线平涂', parent: 0 }],
  artists: [{ e: 'one', g: 0, p: 1 }],
});
let serial = 0;
const fresh = () => import(`../site/assets/app/artist-style.js?loading-case=${++serial}`);
const originalWarn = console.warn;
console.warn = () => {};
try {
  const urls = [];
  let fail = true;
  globalThis.fetch = async url => {
    urls.push(String(url));
    if (fail) throw new Error('temporary offline');
    return { ok: true, json: async () => raw() };
  };
  const retry = await fresh();
  assert.equal(await retry.attachArtistStyles(book()), false);
  fail = false;
  assert.equal(await retry.attachArtistStyles(book()), true, 'temporary root failure is retried');
  assert.ok(urls.every(url => url.endsWith('/data/artist_styles.json')), 'root uses the shared release data source');

  // 直接续读全站搜索时，画师书只作底书。冷启动也要先挂好展示树，才能恢复二级画风目录。
  const styles = await fresh();
  const target = book();
  const state = { codex: { id: 'other' } };
  const { prepareViewBaseCodex } = await atlasModule('view-state', {
    state, ...styles, findCodexMeta: () => target, fetchCodex: async () => target,
  }, ['./browse-state.js', './search-state.js', './access.js', './codex-route-compat.js']);
  const returned = await prepareViewBaseCodex({ browseCodexId: target.id });
  assert.strictEqual(returned, target);
  assert.ok(styles.styleActive(returned));
  assert.deepEqual(returned.entries[0].stylePath, ['单画师词典', '平涂', '细线平涂']);
  assert.equal(state.codex.id, 'other', '准备底书不应切换正在显示的列表');

  for (const [name, change] of [
    ['bad parent', data => { data.groups[0].parent = 99; }],
    ['bad artist group', data => { data.artists[0].g = 99; }],
    ['duplicate identity', data => { data.artists.push({ ...data.artists[0] }); }],
    ['unrelated canonical identity', data => { data.artists[0].c = 'not-owned'; }],
    ['bad tags', data => { data.groups[0].tags = '平涂'; }],
    ['bad description', data => { data.parents[0].desc = {}; }],
    ['wrong source', data => { data.sourceFingerprint = '0'.repeat(64); }],
  ]) {
    const data = raw();
    change(data);
    globalThis.fetch = async () => ({ ok: true, json: async () => data });
    const style = await fresh();
    const codex = book();
    assert.equal(await style.attachArtistStyles(codex), false, name);
    assert.equal(codex.styleTree, undefined, `${name}: leaves the source tree usable`);
    assert.equal(codex.entries[0].stylePath, undefined, `${name}: no partial mutation`);
  }

  // 跨过两个序列化边界，包含引号、换行和多字节字符。哈希仍须与整份 JSON 一次编码完全一致。
  {
    const codex = book();
    const data = raw();
    for (let i = 1030; i >= 0; i--) {
      codex.entries.push({ ...codex.entries[0], id: data.idPrefix + i, tags: '字"\n🌤' + i });
      data.artists.push({ e: String(i), g: 0, p: i });
    }
    data.sourceFingerprint = createHash('sha256').update(JSON.stringify(codex.entries.slice()
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(e => [e.id, e.path, e.image, 'safe', e.tags || '']))).digest('hex');
    globalThis.fetch = async () => ({ ok: true, json: async () => data });
    const style = await fresh();
    assert.equal(await style.attachArtistStyles(codex), true);
    await style.prepareArtistOrder(codex.entries, codex);
    const ordered = style.sortStyleEntries(style.deduplicateStyleEntries(codex.entries, codex), codex);
    assert.deepEqual(style.preparedArtistOrder(codex.entries, codex), ordered);
  }

  let nearCalls = 0;
  globalThis.fetch = async url => ({ ok: true, json: async () => {
    if (String(url).includes('artist_styles_near')) {
      nearCalls += 1;
      return nearCalls === 1 ? [[9]] : [[]];
    }
    return raw();
  } });
  const near = await fresh();
  assert.equal(await near.attachArtistStyles(book()), true);
  assert.deepEqual(await near.loadNearArtists(0), [], 'invalid neighbor indices are rejected');
  assert.deepEqual(await near.loadNearArtists(0), [], 'valid empty result succeeds on retry');
  assert.equal(nearCalls, 2, 'failed shard is not cached for the page lifetime');

  const oldSetTimeout = globalThis.setTimeout;
  const oldClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = callback => { queueMicrotask(callback); return 1; };
  globalThis.clearTimeout = () => {};
  globalThis.fetch = async (_url, { signal } = {}) => new Promise((_resolve, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    const timeout = await fresh();
    assert.equal(await timeout.attachArtistStyles(book()), false, 'a stalled root request releases book navigation');
  } finally {
    globalThis.setTimeout = oldSetTimeout;
    globalThis.clearTimeout = oldClearTimeout;
  }
} finally {
  console.warn = originalWarn;
}
console.log('artist style loading: PASS (13 cases)');

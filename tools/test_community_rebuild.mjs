// Deterministic aggregate interleavings; memory only, no credentials or network.
import assert from 'node:assert/strict';
import { requireRecordIndex } from '../functions/_record-index.js';
import { createHash } from 'node:crypto';
import { MemoryR2 } from './memory-r2-test-harness.mjs';
import { rebuildCommunity, moveCommunityRecord, writeCommunityRecord, emptyCollection, findCommunityRecord } from '../functions/_lib.js';
import { onRequestPost as adminPost } from '../functions/api/admin/community/[[path]].js';
import { onRequestGet as communityGet } from '../functions/api/community.js';
import { onRequestPost as ownerPost } from '../functions/api/community-owner.js';
import { digestHex } from '../functions/_community-owner.js';

const KEY = 'community/community.json';
const ID = 'a0000001';
const NEW_ID = 'b0000002';
const FIXED_TIME = 1_800_000_000_000;

class AggregateR2 extends MemoryR2 {
  aggregateAttempts = 0;
  beforeAggregatePut = null;
  pageSize = 1000;
  async put(key, value, options = {}) {
    if (key === KEY) {
      this.aggregateAttempts += 1;
      if (this.beforeAggregatePut) await this.beforeAggregatePut();
    }
    return super.put(key, value, options);
  }
  createEtag(raw) {
    // R2 ETags can repeat for identical bytes. Version counters hide this edge.
    return createHash('md5').update(raw).digest('hex');
  }
  async list({ prefix, cursor }) {
    this.listCalls += 1;
    const keys = [...this.objects.keys()].filter(key => key.startsWith(prefix)).sort();
    const start = Number(cursor || 0);
    const next = start + this.pageSize;
    return {
      objects: keys.slice(start, next).map(key => ({ key, etag: this.etags.get(key), customMetadata: this.customMetas.get(key) })),
      truncated: next < keys.length,
      cursor: next < keys.length ? String(next) : undefined,
    };
  }
}

function fixture() {
  const bucket = new AggregateR2();
  return { bucket, env: { STRINGS_BUCKET: bucket, STRINGS_PUBLIC_BASE: 'https://cdn.example.test', ADMIN_TOKEN: 'test-only-token' } };
}

function record(id = ID, status = 'approved') {
  return { id, status, title: `title-${id}`, prompt: 'test', category: ['画风'], images: [], createdAt: 100 };
}

async function seed(bucket, id = ID, status = 'approved') {
  await bucket.put(`community/${status}/${id}.json`, JSON.stringify(record(id, status)));
}

function admin(env, action, body) {
  return adminPost({
    env, params: { path: [action] },
    request: new Request(`https://example.test/api/admin/community/${action}`, {
      method: 'POST', headers: { authorization: 'Bearer test-only-token', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
}

async function publicIds(env, query = '') {
  const response = await communityGet({ env, request: new Request('https://example.test/api/community' + query) });
  assert.equal(response.status, 200);
  return (await response.json()).entries.map(entry => entry.id).sort();
}

const ownerToken = 'a'.repeat(64);
const returnsQuery = '?view=returns&codexId=book&entryId=entry';

function ownerRequest(env, action, fields = {}) {
  return ownerPost({ env, request: new Request('https://example.test/api/community-owner', {
    method: 'POST', headers: { authorization: 'Bearer ' + ownerToken }, body: JSON.stringify({ id: ID, action, ...fields }),
  }) });
}

const ownerEdit = (env, comment = 'revised') => ownerRequest(env, 'edit', { comment });

// 2026-12-06 起作者改公开稿不再退回待审（改成另存修改）。旧程序留下的「公开过又回到待审」的稿还在库里，
// 这里直接写出那种状态：权威记录已是待审、公开列表还没重建。
async function legacyReReview(env) {
  const before = await findCommunityRecord(env, ID);
  await writeCommunityRecord(env, 'pending', { ...before.record, comment: 'revised', wasPublished: true }, before);
}

async function ownerFixture(status = 'approved', fields = {}) {
  const { bucket, env } = fixture();
  const data = { ...record(ID, status), ownerDigest: await digestHex(ownerToken), comment: 'original',
    refEntry: { codexId: 'book', entryId: 'entry' }, ...fields };
  await bucket.put(`community/${status}/${ID}.json`, JSON.stringify(data));
  await rebuildCommunity(env);
  return { bucket, env };
}

async function undatedCanonical({ version = 2, listed = true, legacyFile = true, owned = true } = {}) {
  const source = listed ? 'approved' : 'pending';
  const { bucket, env } = await ownerFixture(source, owned ? {} : { ownerDigest: '' });
  const before = await findCommunityRecord(env, ID);
  await writeCommunityRecord(env, 'pending', { ...before.record, comment: 'revised' }, before);
  const key = `community/records/${ID}.json`;
  const object = await bucket.get(key);
  const canonical = await object.json();
  await bucket.put(key, JSON.stringify({ ...canonical, version }), { customMetadata: object.customMetadata });
  if (!legacyFile) await bucket.delete(`community/${source}/${ID}.json`);
  return { bucket, env };
}

async function assertListed(env, ids) {
  for (const query of ['', returnsQuery]) assert.deepEqual(await publicIds(env, query), ids, query || 'public collection');
}

function failAggregateWrites(bucket, remaining) {
  bucket.beforeAggregatePut = () => { if (remaining-- > 0) throw new Error('injected public write failure'); };
}

async function moderatedReReview(action, { failures = 1, retryAsOwner = false, fields = {}, batch = false } = {}) {
  const { bucket, env } = await ownerFixture('approved', fields);
  await assertListed(env, [ID]);
  failAggregateWrites(bucket, failures - 1);
  await legacyReReview(env);
  const attempts = bucket.aggregateAttempts;
  assert.equal((await (await ownerRequest(env, 'status')).json()).status, 'pending');
  assert.equal(bucket.aggregateAttempts, attempts, 'receipt polling must not rebuild the public collection');
  await assertListed(env, [ID]);
  const moderate = () => batch ? admin(env, 'batch', { ids: [ID], status: 'pending', action })
    : admin(env, action, { id: ID, status: 'pending' });
  const result = await moderate();
  assert.equal(result.status, failures === 1 ? 200 : 503, 'moderation cannot confirm a failed projection');
  if (failures > 1) {
    await assertListed(env, [ID]);
    const retry = retryAsOwner ? await ownerEdit(env, 'late author edit') : await moderate();
    assert.equal(retry.status, 409, 'repair after the state changed must not replay edits');
  }
  const found = await findCommunityRecord(env, ID);
  assert.equal(found.status, action === 'reject' ? 'rejected' : 'deleted');
  assert.equal(found.record.comment, 'revised');
  await assertListed(env, []);
}

function pauseOnce(bucket, phase) {
  let entered, release;
  let used = false;
  const arrived = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  const pause = async () => {
    if (used) return;
    used = true;
    entered();
    await wait;
  };
  if (phase === 'read') bucket.afterGet = key => key === `community/approved/${ID}.json` ? pause() : undefined;
  else bucket.beforeAggregatePut = pause;
  return { arrived, release };
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('controlled interleaving did not reach barrier')), 2000);
    })]);
  } finally { clearTimeout(timer); }
}

async function staleWriter({ initial = 'populated', phase = 'put', approve = false } = {}) {
  const { bucket, env } = fixture();
  if (initial === 'empty') await rebuildCommunity(env);
  await seed(bucket);
  if (initial === 'populated') await rebuildCommunity(env);
  if (approve) await seed(bucket, NEW_ID, 'pending');
  const gate = pauseOnce(bucket, phase);
  const older = (approve ? admin(env, 'approve', { id: NEW_ID }) : rebuildCommunity(env))
    .then(value => ({ value }), error => ({ error }));
  try {
    await bounded(gate.arrived);
    const hidden = await admin(env, 'unpublish', { id: ID });
    assert.equal(hidden.status, 200, JSON.stringify(await hidden.json()));
    assert.deepEqual(await publicIds(env), approve ? [NEW_ID] : [], 'unpublish must have completed first');
  } finally { gate.release(); }
  const completed = await bounded(older);
  if (completed.error) throw completed.error;
  if (approve) assert.equal(completed.value.status, 200);
  assert.deepEqual(await publicIds(env), approve ? [NEW_ID] : [], 'stale aggregate resurrected the hidden entry');
  assert.equal(!!await findCommunityRecord(env, ID, ['approved']), false);
  assert.equal(!!await findCommunityRecord(env, ID, ['hidden']), true);
}

function installConflicts(bucket, count = Infinity) {
  let conflicts = 0;
  bucket.beforeAggregatePut = async () => {
    if (conflicts++ >= count) return;
    // Another writer commits before the attempted conditional write.
    await MemoryR2.prototype.put.call(bucket, KEY, JSON.stringify({ ...emptyCollection(), revision: `rival-${conflicts}` }));
  };
}

const cases = [
  ['rejected re-review removes both public views after a failed author rebuild', () =>
    moderatedReReview('reject', { fields: { publishedAt: 123 } })],
  ['deleting a re-review of a legacy publication without timestamps removes both public views', () =>
    moderatedReReview('delete')],
  ['repeating admin rejection after two failed rebuilds repairs both public views', () =>
    moderatedReReview('reject', { failures: 2, fields: { publishedAt: 123 } })],
  ['late owner edit after two failed rebuilds repairs the projection without changing a deleted item', () =>
    moderatedReReview('delete', { failures: 2, retryAsOwner: true, fields: { publishedAt: 123 } })],
  ['batch rejection repairs re-review projections', () =>
    moderatedReReview('reject', { batch: true, fields: { publishedAt: 123 } })],
  ['an owner text edit on a public item stays an amendment and never touches the public collection', async () => {
    const { bucket, env } = await ownerFixture();
    const attempts = bucket.aggregateAttempts;
    assert.equal((await ownerEdit(env)).status, 200);
    assert.equal(bucket.aggregateAttempts, attempts, 'amendment alone does not rebuild');
    const found = await findCommunityRecord(env, ID);
    assert.equal(found.status, 'approved');
    assert.equal(found.record.comment, 'original');
    assert.deepEqual(found.record.amendment.fields, { comment: 'revised' });
    await assertListed(env, [ID]);
  }],
  ['an owner can retry an instant edit after a failed rebuild', async () => {
    const { bucket, env } = await ownerFixture();
    failAggregateWrites(bucket, 1);
    const move = () => ownerRequest(env, 'edit', { fields: { category: '场景氛围' } });
    assert.equal((await move()).status, 503);
    assert.equal((await findCommunityRecord(env, ID)).record.category[0], '场景氛围');
    const attempts = bucket.aggregateAttempts;
    assert.equal((await move()).status, 200);
    assert.equal(bucket.aggregateAttempts, attempts + 1, 'retry repairs the public collection');
    const response = await communityGet({ env, request: new Request('https://example.test/api/community') });
    assert.deepEqual((await response.json()).entries[0].category, ['场景氛围']);
  }],
  ['a pre-fix pending record without a history flag can be repaired from its publication date', async () => {
    const { env } = await ownerFixture('approved', { publishedAt: 123 });
    const before = await findCommunityRecord(env, ID);
    const saved = await writeCommunityRecord(env, 'pending', { ...before.record, comment: 'pre-fix re-review' }, before);
    assert.equal(saved.wasPublished, undefined);
    await assertListed(env, [ID]);
    assert.equal((await admin(env, 'delete', { id: ID, status: 'pending' })).status, 200);
    await assertListed(env, []);
  }],
  ['a late snapshot cannot republish an item rejected after a failed author re-review', async () => {
    const { bucket, env } = await ownerFixture();
    const gate = pauseOnce(bucket, 'put');
    const older = rebuildCommunity(env);
    try {
      await bounded(gate.arrived);
      await legacyReReview(env);
      assert.equal((await admin(env, 'reject', { id: ID })).status, 200);
      await assertListed(env, []);
    } finally { gate.release(); }
    await bounded(older);
    const latest = await findCommunityRecord(env, ID);
    assert.equal(latest.status, 'rejected');
    assert.equal(latest.record.comment, 'revised');
    await assertListed(env, []);
  }],
  ['mixed batch reports snapshot failure and repairs all rejected items with one rebuild on retry', async () => {
    const { bucket, env } = await ownerFixture();
    await seed(bucket, NEW_ID, 'pending');
    failAggregateWrites(bucket, 1);
    await legacyReReview(env);
    const beforeBatch = bucket.aggregateAttempts;
    const batch = () => admin(env, 'batch', { action: 'reject', ids: [ID, NEW_ID], status: 'pending' });
    const failed = await batch();
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /稿件状态已保存/);
    assert.equal(bucket.aggregateAttempts, beforeBatch + 1);
    await assertListed(env, [ID]);
    const response = await batch();
    assert.equal(response.status, 200);
    const repaired = await response.json();
    assert.equal(repaired.changed, 0);
    assert.deepEqual(repaired.failed.map(item => item.status), [409, 409]);
    assert.equal(bucket.aggregateAttempts, beforeBatch + 2);
    assert.equal((await findCommunityRecord(env, NEW_ID)).status, 'rejected');
    await assertListed(env, []);
  }],
  ['an old v2 author re-review with no publication date is removed on rejection and survives a failed rebuild', async () => {
    const { bucket, env } = await undatedCanonical();
    await assertListed(env, [ID]);
    failAggregateWrites(bucket, 1);
    assert.equal((await admin(env, 'reject', { id: ID })).status, 503);
    const migrated = await findCommunityRecord(env, ID);
    assert.equal(migrated.version, 3);
    assert.equal(migrated.record.wasPublished, true);
    assert.equal(migrated.status, 'rejected');
    assert.equal((await ownerEdit(env)).status, 409);
    await assertListed(env, []);
    assert.equal((await admin(env, 'publish', { id: ID, status: 'rejected' })).status, 200);
    assert.equal((await findCommunityRecord(env, ID)).record.firstPublishedAt, 0);
  }],
  ['owner and stale admin retries preserve snapshot-only evidence before removing it', async () => {
    for (const version of [1, 2]) {
      const { env } = await undatedCanonical({ version, legacyFile: false });
      const response = version === 1 ? await ownerEdit(env)
        : await admin(env, 'update', { id: ID, status: 'approved', edits: { comment: 'stale' } });
      assert.equal(response.status, version === 1 ? 200 : 409);
      await assertListed(env, []);
      const saved = await findCommunityRecord(env, ID);
      assert.equal(saved.version, 3);
      assert.equal(saved.record.wasPublished, true);
      assert.equal(saved.record.comment, 'revised');
      assert.equal((await admin(env, 'approve', { id: ID })).status, 200);
      assert.equal((await findCommunityRecord(env, ID)).record.firstPublishedAt, 0);
    }
  }],
  ['ordinary v2 and v3 records keep their real first approval and perform zero private rebuilds', async () => {
    for (const [version, owned] of [[2, false], [2, true], [3, true]]) {
      const { bucket, env } = await undatedCanonical({ version, listed: false, legacyFile: false, owned });
      const before = bucket.aggregateAttempts;
      let snapshotReads = 0;
      const get = bucket.get.bind(bucket);
      bucket.get = (key, ...args) => { if (key === KEY) snapshotReads++; return get(key, ...args); };
      assert.equal((await admin(env, 'update', { id: ID, status: 'pending', edits: { comment: 'ordinary edit' } })).status, 200);
      assert.equal(bucket.aggregateAttempts, before);
      assert.equal(snapshotReads, version === 2 && owned ? 1 : 0);
      assert.equal((await findCommunityRecord(env, ID)).record.wasPublished, undefined);
      assert.equal((await admin(env, 'approve', { id: ID })).status, 200);
      assert.ok((await findCommunityRecord(env, ID)).record.firstPublishedAt > 0);
    }
  }],
  ['a malformed snapshot cannot erase the history of an undated private v2 record', async () => {
    const { bucket, env } = await undatedCanonical({ legacyFile: false });
    await bucket.put(KEY, '{"unrecognized":true}');
    assert.equal((await admin(env, 'reject', { id: ID })).status, 503);
    const kept = await findCommunityRecord(env, ID);
    assert.equal(kept.status, 'pending');
    assert.equal(kept.version, 2);
  }],
  ['a delayed v2 history migration cannot replay a rejection over a newer approval', async () => {
    const { env, bucket } = await undatedCanonical({ legacyFile: false });
    const put = bucket.put.bind(bucket);
    let entered, release;
    const arrived = new Promise(resolve => { entered = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    bucket.put = async (key, value, options) => {
      if (key === `community/records/${ID}.json` && JSON.parse(value).record.wasPublished === true) {
        bucket.put = put;
        entered();
        await wait;
      }
      return put(key, value, options);
    };
    const delayed = admin(env, 'reject', { id: ID });
    try {
      await bounded(arrived);
      assert.equal((await admin(env, 'approve', { id: ID, edits: { comment: 'current approval' } })).status, 200);
    } finally { release(); }
    assert.equal((await bounded(delayed)).status, 409);
    const latest = await findCommunityRecord(env, ID);
    assert.equal(latest.status, 'approved');
    assert.equal(latest.record.comment, 'current approval');
    assert.equal(latest.record.firstPublishedAt, 0);
    await assertListed(env, [ID]);
  }],
  ['ordinary edits, rejection and deletion of a never-published item perform zero public rebuilds', async () => {
    const { bucket, env } = await ownerFixture('pending');
    const before = bucket.aggregateAttempts;
    assert.equal((await ownerEdit(env)).status, 200);
    assert.equal((await admin(env, 'reject', { id: ID })).status, 200);
    assert.equal((await ownerEdit(env)).status, 409);
    assert.equal((await admin(env, 'delete', { id: ID, status: 'rejected' })).status, 200);
    assert.equal(bucket.aggregateAttempts, before);
  }],
  ['one commit never exposes an intermediate ETag', async () => {
    const bucket = new AggregateR2();
    const [written, observed] = await Promise.all([
      bucket.put('etag-atomicity', 'content'),
      bucket.head('etag-atomicity'),
    ]);
    assert.equal(observed.etag, written.etag, 'head saw an intermediate ETag without another write');
    assert.equal((await bucket.head('etag-atomicity')).etag, written.etag);
  }],
  ['older aggregate cannot undo successful unpublish', () => staleWriter()],
  ['concurrent first creation cannot undo unpublish', () => staleWriter({ initial: 'absent' })],
  ['version must be read before record snapshot', () => staleWriter({ phase: 'read' })],
  ['concurrent approval survives while a different entry is hidden', () => staleWriter({ approve: true })],
  ['identical aggregate bytes at the same millisecond cannot bypass the guard', async () => {
    const originalNow = Date.now;
    Date.now = () => FIXED_TIME;
    try { await staleWriter({ initial: 'empty' }); }
    finally { Date.now = originalNow; }
  }],
  ['conflict retry reloads records and includes later changes', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    await rebuildCommunity(env);
    let conflicts = 0;
    bucket.beforeAggregatePut = async () => {
      if (conflicts++ >= 2) return;
      await bucket.delete(`community/approved/${ID}.json`);
      await seed(bucket, NEW_ID);
      await MemoryR2.prototype.put.call(bucket, KEY, JSON.stringify({ ...emptyCollection(), revision: `rival-${conflicts}` }));
    };
    bucket.aggregateAttempts = 0;
    const data = await rebuildCommunity(env);
    assert.deepEqual(data.entries.map(entry => entry.id), [NEW_ID]);
    assert.equal(bucket.aggregateAttempts, 3);
    assert.deepEqual(await publicIds(env), [NEW_ID]);
  }],
  ['exhausted conflicts reject and preserve the winning aggregate', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    installConflicts(bucket);
    await assert.rejects(rebuildCommunity(env), error => error.status === 503);
    assert.equal(bucket.aggregateAttempts, 3, 'retry work must be bounded');
    assert.deepEqual(await publicIds(env), []);
  }],
  ['single admin operation cannot report success after exhausted conflicts', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    installConflicts(bucket);
    const response = await admin(env, 'unpublish', { id: ID });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).ok, false);
    assert.equal(!!await findCommunityRecord(env, ID, ['hidden']), true, 'record move is not rolled back');
  }],
  ['batch final rebuild failure cannot return succeeded as success', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    installConflicts(bucket);
    const response = await admin(env, 'batch', { action: 'unpublish', ids: [ID] });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.succeeded, undefined);
    assert.equal(bucket.aggregateAttempts, 3, 'failure must come from exhausted aggregate conflicts');
  }],
  ['default move helper propagates exhausted rebuild conflicts', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    installConflicts(bucket);
    await assert.rejects(moveCommunityRecord(env, {
      status: 'approved', key: `community/approved/${ID}.json`, record: record(),
    }, 'hidden'), error => error.status === 503);
  }],
  ['real storage exceptions propagate without an unconditional fallback', async () => {
    const { bucket, env } = fixture();
    await seed(bucket);
    bucket.beforeAggregatePut = () => { throw new Error('injected storage failure'); };
    await assert.rejects(rebuildCommunity(env), /injected storage failure/);
    assert.equal(bucket.aggregateAttempts, 1);
    assert.equal(bucket.objects.has(KEY), false);
  }],
  ['normal paginated rebuild preserves all records and one aggregate write', async () => {
    const { bucket, env } = fixture();
    bucket.pageSize = 2;
    await requireRecordIndex(bucket, 'community');
    const listsBefore = bucket.listCalls;
    for (let i = 1; i <= 5; i++) await seed(bucket, `c000000${i}`);
    const data = await rebuildCommunity(env);
    assert.equal(data.entries.length, 5);
    assert.equal(bucket.listCalls - listsBefore, 4, '暖状态只扫描 approved 旧目录与状态索引');
    assert.equal(bucket.aggregateAttempts, 1);
    assert.deepEqual(data.categories, ['画风']);
  }],
];

let failures = 0;
for (const [name, run] of cases) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures += 1; console.error(`FAIL ${name}\n${error.stack}`); }
}
if (failures) {
  console.error(`community aggregate concurrency: FAIL (${failures}/${cases.length})`);
  process.exitCode = 1;
} else console.log(`community aggregate concurrency: PASS (${cases.length} cases)`);
